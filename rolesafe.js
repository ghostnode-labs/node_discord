'use strict';
/*
 * Rollen-Schutz (9.4) – welche Rollen der Bot AUTOMATISCH vergeben darf (Auto-Rollen, Level-Belohnungen, Rollen-Knöpfe,
 * /rollenmenue, 18+-Rolle und 18+-Ping-Rollen).
 *
 * Beim Einstellen (Dashboard oder Slash-Befehl):
 *  - die Rolle existiert, ist nicht @everyone und gehört keiner Integration
 *  - sie steht UNTER der höchsten Rolle der einstellenden Person (Server-Inhaber ausgenommen)
 *  - sie steht UNTER der höchsten Rolle des Bots
 *  - sie hat keine Verwaltungs-/Moderationsrechte (Administrator, „… verwalten“, Kicken, Bannen, Timeout, Sprach-Moderation) –
 *    solche Rollen darf nur der Server-Inhaber freigeben; die Freigabe merkt sich genau die Rechte der Rolle zu diesem Zeitpunkt
 * Beim Vergeben (Beitritt, Level-Up, Knopf, /verifizieren) prüft der Bot erneut: Rolle noch da, unter der Bot-Rolle und –
 * falls sie Verwaltungsrechte hat – vom Inhaber mit genau diesen (oder weniger) Rechten freigegeben. Sonst wird nichts vergeben.
 * Eigene Umsetzung für GhostNode (Rechte-Bits laut Discord-API-Dokumentation).
 */
const B = n => 1n << BigInt(n);
const ADMIN = B(3);
/** Rechte, die eine automatisch vergebene Rolle nie ohne Freigabe des Inhabers haben darf */
const DANGER = [3, 1, 2, 4, 5, 13, 22, 23, 24, 27, 28, 29, 30, 33, 34, 40].reduce((a, n) => a | B(n), 0n);
const CACHE_MS = 60000;

const bits = v => { try { return BigInt(v || 0); } catch (e) { return DANGER; } };
const dangerous = role => (bits(role && role.permissions) & DANGER) !== 0n;
const pos = role => Number(role && role.position) || 0;
const topOf = (roles, memberRoles) => { let t = 0; for (const r of memberRoles || []) { const x = roles.get(String(r)); if (x) t = Math.max(t, pos(x)); } return t; };

/** Reine Prüfung beim Einstellen → '' (erlaubt) oder ein deutscher Grund */
function problem({ role, gid, userTop, owner, botTop }) {
    if (!role || String(role.id) === String(gid)) return 'Rolle nicht gefunden.';
    const n = '„' + String(role.name || role.id) + '“';
    if (role.managed) return 'Die Rolle ' + n + ' gehört zu einer Integration und kann nicht vergeben werden.';
    if (!owner && !(pos(role) < Number(userTop || 0))) return 'Die Rolle ' + n + ' steht über oder gleich deiner höchsten Rolle.';
    if (!(pos(role) < Number(botTop))) return 'Die Rolle ' + n + ' steht über oder gleich der höchsten Rolle des Bots – der Bot kann sie nicht vergeben. Zieh die Bot-Rolle in den Server-Einstellungen höher.';
    if (!owner && dangerous(role)) return 'Die Rolle ' + n + ' hat Verwaltungs- oder Moderationsrechte (z. B. Administrator, „… verwalten“, Kicken, Bannen, Timeout). Solche Rollen darf nur der Server-Inhaber zur automatischen Vergabe freigeben.';
    return '';
}

/** Reine Prüfung beim Vergeben → '' oder Grund (approved = { rollenId: Rechte-Text zum Zeitpunkt der Inhaber-Freigabe }) */
function applyProblem({ role, gid, botTop, approved }) {
    if (!role || String(role.id) === String(gid) || role.managed) return 'Rolle nicht (mehr) vorhanden oder nicht vergebbar.';
    if (!(pos(role) < Number(botTop))) return 'Rolle „' + role.name + '“ steht über der Bot-Rolle.';
    if (dangerous(role)) {
        const ok = approved && Object.prototype.hasOwnProperty.call(approved, String(role.id)) ? approved[String(role.id)] : null;
        if (ok === null || (bits(role.permissions) & ~bits(ok)) !== 0n) return 'Rolle „' + role.name + '“ hat Verwaltungsrechte und ist nicht (mehr) vom Server-Inhaber freigegeben – bitte im Dashboard als Inhaber neu speichern.';
    }
    return '';
}

function createRoleGuard({ rest, botId, log } = {}) {
    const gcache = new Map(), bcache = new Map();
    let me = '';
    async function guild(gid, fresh) {
        gid = String(gid);
        const c = gcache.get(gid);
        if (!fresh && c && Date.now() - c.at < CACHE_MS) return c;
        const g = await rest('GET', '/guilds/' + gid);
        if (!g || !Array.isArray(g.roles)) throw new Error('Server-Rollen nicht lesbar.');
        const x = { at: Date.now(), gid, owner_id: String(g.owner_id || ''), roles: new Map(g.roles.map(r => [String(r.id), r])), raw: g };
        gcache.set(gid, x);
        return x;
    }
    async function botUid() {
        const id = typeof botId === 'function' ? botId() : botId;
        if (id) return String(id);
        if (!me) { const u = await rest('GET', '/users/@me').catch(() => null); me = u && u.id ? String(u.id) : ''; }
        return me;
    }
    /** höchste Rollen-Position des Bots (−1, wenn unbekannt: dann vergibt/erlaubt der Bot nichts) */
    async function botTop(gid, fresh) {
        gid = String(gid);
        const c = bcache.get(gid);
        if (!fresh && c && Date.now() - c.at < CACHE_MS) return c.top;
        let top = -1;
        try {
            const uid = await botUid();
            if (uid) { const [g, mem] = await Promise.all([guild(gid, fresh), rest('GET', '/guilds/' + gid + '/members/' + uid)]); if (mem && Array.isArray(mem.roles)) top = topOf(g.roles, mem.roles); }
        } catch (e) { top = -1; }
        bcache.set(gid, { at: Date.now(), top });
        return top;
    }
    const approvals = (store, gid) => { const d = store.get(gid); if (!d.roleok || typeof d.roleok !== 'object') d.roleok = {}; return d.roleok; };
    /** Inhaber gibt eine Rolle mit Verwaltungsrechten frei: genau die jetzigen Rechte werden gemerkt */
    function approve(store, gid, role) { if (!store || !role || !dangerous(role)) return; approvals(store, gid)[String(role.id)] = String(bits(role.permissions)); store.save(gid); }
    /**
     * Einstellen per Slash-Befehl/Dashboard: darf uid (mit Rollen memberRoles) roleId als automatisch vergebene Rolle eintragen?
     * Rückgabe '' oder Grund. Immer frisch von Discord geprüft.
     */
    async function canConfigure(gid, uid, roleId, { memberRoles, store } = {}) {
        let g; try { g = await guild(gid, true); } catch (e) { return 'Rollen des Servers nicht lesbar – bitte später nochmal.'; }
        let mine = memberRoles;
        if (!Array.isArray(mine)) { const mem = await rest('GET', '/guilds/' + gid + '/members/' + uid).catch(() => null); if (!mem) return 'Du bist auf diesem Server kein Mitglied (mehr).'; mine = mem.roles || []; }
        const owner = g.owner_id === String(uid), role = g.roles.get(String(roleId));
        const why = problem({ role, gid, userTop: topOf(g.roles, mine), owner, botTop: await botTop(gid, true) });
        if (!why && owner) approve(store, gid, role);
        return why;
    }
    /** Vergeben: darf der Bot roleId jetzt automatisch vergeben? '' oder Grund (wird geloggt) */
    async function canApply(gid, roleId, store) {
        try {
            const g = await guild(gid), why = applyProblem({ role: g.roles.get(String(roleId)), gid, botTop: await botTop(gid), approved: store ? approvals(store, gid) : {} });
            if (why && log) log('Rollen-Schutz:', gid, why);
            return why;
        } catch (e) { return 'Rollen nicht prüfbar (' + e.message + ').'; }
    }
    const clear = gid => { if (gid) { gcache.delete(String(gid)); bcache.delete(String(gid)); } else { gcache.clear(); bcache.clear(); } };
    return { guild, botTop, canConfigure, canApply, approve, clear };
}

module.exports = { createRoleGuard, problem, applyProblem, dangerous, topOf, DANGER, ADMIN };
