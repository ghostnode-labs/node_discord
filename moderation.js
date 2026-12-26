'use strict';
/*
 * Moderation und AutoMod für GhostChat (Matrix) und Telegram – gemeinsame Regeln, die Aufrufe macht telegram.js bzw. matrix.js.
 * Jede Aktion prüft live beim Anbieter: Raum freigegeben, wer handelt (nur Raum-Admins), wen es trifft (nie Admins/Moderation,
 * nie der Bot), ob der Bot das Recht hat. Im Zweifel passiert nichts. AutoMod löscht, verwarnt oder schaltet befristet stumm – nie Bann.
 * Gespeichert werden nie Nachrichteninhalte; Protokoll und Verwarnungen 90 Tage, „zuletzt gesehen“ (Telegram) ebenso.
 */
const { wordHit } = require('./features');
const { parseIn } = require('./extras');

const KEEP = 90 * 86400000, MAX_LOG = 300, MAX_SEEN = 500, MAX_WARNS = 20, FLOOD_N = 6, FLOOD_MS = 5000;
const MIN_MUTE = 60000, MAX_MUTE = 28 * 86400000;
const ACTIONS = { warn: 'Verwarnung', unwarn: 'Verwarnungen gelöscht', mute: 'Stumm', unmute: 'Stumm aufgehoben', kick: 'Entfernt', ban: 'Gebannt', unban: 'Bann aufgehoben', delete: 'Nachricht gelöscht' };
/** was der Bot je Funktion braucht (Anzeige im Dashboard und Doku) */
const NEEDS = {
    telegram: [['warn', 'Verwarnen', null], ['delete', 'AutoMod: Nachricht löschen', 'Admin-Recht „Nachrichten löschen“'], ['mute', 'Stumm (nur Supergruppen)', 'Admin-Recht „Nutzer sperren“'], ['kick', 'Entfernen', 'Admin-Recht „Nutzer sperren“'], ['ban', 'Bannen / Bann aufheben', 'Admin-Recht „Nutzer sperren“']],
    matrix: [['warn', 'Verwarnen', null], ['delete', 'AutoMod: Nachricht löschen', 'redact'], ['mute', 'Stumm', 'm.room.power_levels ändern'], ['kick', 'Entfernen', 'kick'], ['ban', 'Bannen / Bann aufheben', 'ban']],
};
const clean = (v, max) => String(v === undefined || v === null ? '' : v).replace(/\p{C}/gu, ' ').replace(/[@<>*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const bad = m => { throw new Error(m); };
const DEFAULT = () => ({ on: false, words: [], links: false, domains: [], flood: false, action: 'delete', mute: 10 });

/** Domains aus Text und versteckten Links; erlaubt sind die Domain und ihre Unterdomains */
function linkHit(text, links, allowed) {
    const found = (String(text).match(/\b(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:t\.me|discord\.gg|matrix\.to)\/[^\s<>"']+/gi) || []).concat(links || []);
    return found.some(u => {
        let host = '';
        try { host = new URL(/^[a-z]+:/i.test(u) ? u : 'https://' + u).hostname.toLowerCase().replace(/\.$/, ''); } catch (e) { return true; }
        return !allowed.some(d => host === d || host.endsWith('.' + d));
    });
}
const domain = d => { const s = String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*?\./, ''); return /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(s) ? s : ''; };

/** core = { data() (rooms.json), save, adapters(plat), active(), homeId(), now, log, roomCfg(key), roomW(key), platform } */
function create(core) {
    const { save, log = () => {}, now, platform } = core;
    const d = () => { const x = core.data(); for (const k of ['modlog', 'warns', 'members']) x[k] = x[k] || {}; x.unmutes = x.unmutes || []; return x; };
    const parts = key => { const i = key.indexOf(':'); return { plat: key.slice(0, i), id: key.slice(i + 1) }; };
    const api = plat => { const a = core.adapters(plat); return a && a.mod; };
    const cfg = key => Object.assign(DEFAULT(), core.roomCfg(key).automod);

    function record(key, action, target, name, by, reason) {
        const x = d(), l = x.modlog[key] = x.modlog[key] || [];
        l.unshift({ at: now(), action, target: String(target), name: clean(name, 40), by: clean(by, 40), reason: clean(reason, 200) });
        x.modlog[key] = l.filter(e => e.at > now() - KEEP).slice(0, MAX_LOG); save();
    }
    const warnsOf = (key, uid) => ((d().warns[key] || {})[uid] || []).filter(w => w.at > now() - KEEP);
    function addWarn(key, uid, by, reason) {
        const x = d(), r = x.warns[key] = x.warns[key] || {};
        r[uid] = warnsOf(key, uid).concat({ at: now(), by: clean(by, 40), reason: clean(reason, 200) }).slice(-MAX_WARNS); save();
        return r[uid].length;
    }

    /** freigegebener Raum (🔞/verschlüsselt/nicht erlaubt → Fehler) */
    async function ready(key) {
        const { plat, id } = parts(key), a = api(plat), ref = plat === 'telegram' ? core.data().chats[id] || { id } : id;
        if (!a) bad('Nicht verfügbar.');
        if (core.blocked && core.blocked(plat)) bad('Unbekannter Raum');
        const r = await a.ready(ref);
        if (!r.ok) bad(r.error);
        return { plat, id, a, room: r.room };
    }
    /**
     * Stand von Ziel und Bot (live). → { name, protected, bot: { warn, delete, mute, kick, ban, unban } }
     * actor (Befehl im Raum) → zusätzlich may(action)
     */
    async function look(c, uid, actor) {
        if (c.plat === 'telegram') {
            const self = await c.a.self(c.room), t = await c.a.member(c.room, uid);
            const me = actor ? await c.a.member(c.room, actor) : null;
            return { name: t.name, isBot: t.bot || uid === c.a.botId(), protected: t.admin,
                bot: { warn: true, delete: self.delete, mute: self.restrict, unmute: self.restrict, kick: self.restrict, ban: self.restrict, unban: self.restrict, unwarn: true },
                may: act => !!me && me.admin && (act === 'warn' || act === 'unwarn' || me.restrict) };
        }
        const l = await c.a.levels(c.room), mine = l.of(c.a.botId()), theirs = l.of(uid), his = actor ? l.of(actor) : 0;
        const can = need => mine >= need;
        return { name: '', isBot: uid === c.a.botId(), protected: theirs >= 50 || theirs >= mine, level: theirs,
            bot: { warn: true, delete: can(l.need.delete), mute: can(l.need.mute), unmute: can(l.need.mute), kick: can(l.need.kick), ban: can(l.need.ban), unban: can(l.need.ban), unwarn: true },
            may: act => !!actor && his >= 50 && (act === 'warn' || act === 'unwarn' || (his >= (act === 'unban' ? l.need.ban : act === 'unmute' ? l.need.mute : l.need[act]))) };
    }
    const missing = (plat, action) => { const k = action === 'unmute' ? 'mute' : action === 'unban' ? 'ban' : action; const n = NEEDS[plat].find(x => x[0] === k); return n && n[2] ? (plat === 'telegram' ? n[2] : 'Power-Level für „' + n[2] + '“') : 'ein Recht'; };

    /** o = { action, user, ms, reason, by (Anzeigename), actor (ID bei Befehlen im Raum) } → Meldung */
    async function act(key, o) {
        const action = String(o.action), uid = String(o.user || '');
        if (!Object.prototype.hasOwnProperty.call(ACTIONS, action) || action === 'delete') bad('Unbekannte Aktion.');
        const c = await ready(key);
        if (!(c.plat === 'telegram' ? /^\d{1,20}$/ : /^@[^\s:]{1,120}:[A-Za-z0-9.\-:]{1,120}$/).test(uid)) bad('Unbekannte Person.');
        let t;
        try { t = await look(c, uid, o.actor); } catch (e) { log('Moderation: Prüfung fehlgeschlagen:', e.message); bad('Rechte konnten nicht geprüft werden – nichts ausgeführt.'); }
        if (o.actor && !t.may(action)) bad('Das dürfen nur Admins/Moderation dieses Raums.');
        const undo = action === 'unwarn' || action === 'unmute' || action === 'unban';
        if (t.isBot) bad('Das geht nicht gegen den Bot.');
        if (!undo && o.actor && uid === String(o.actor)) bad('Das geht nicht bei dir selbst.');
        if (!undo && t.protected) bad('Gegen Admins/Moderation dieses Raums geht das nicht.');
        if (!t.bot[action]) bad('Dem Bot fehlt: ' + missing(c.plat, action) + '.');
        const reason = clean(o.reason, 200), name = t.name || o.name || uid;
        let ms = 0, note = '';
        if (action === 'warn') note = ' (' + addWarn(key, uid, o.by, reason) + '. Verwarnung)';
        else if (action === 'unwarn') { const r = d().warns[key]; if (r) delete r[uid]; }
        else if (action === 'mute') {
            ms = Math.min(MAX_MUTE, Math.max(MIN_MUTE, Number(o.ms) || 600000));
            if (c.plat === 'telegram') await c.a.mute(c.room, uid, ms);
            else {
                const l = await c.a.levels(c.room), x = d(), i = x.unmutes.findIndex(u => u.key === key && u.user === uid), before = i >= 0 ? x.unmutes[i].prev : undefined;
                const prev = await c.a.setLevel(c.room, uid, Math.min(-1, l.need.send - 1));
                if (i >= 0) x.unmutes.splice(i, 1);
                x.unmutes.push({ key, user: uid, at: now() + ms, prev: before === undefined ? prev : before });
            }
            note = ' für ' + Math.round(ms / 60000) + ' Minuten';
        } else if (action === 'unmute') {
            if (c.plat === 'telegram') await c.a.unmute(c.room, uid);
            else if (!(t.level < (await c.a.levels(c.room)).need.send)) bad('Diese Person ist nicht stumm.');
            else { const x = d(), i = x.unmutes.findIndex(u => u.key === key && u.user === uid); await c.a.setLevel(c.room, uid, i >= 0 ? x.unmutes[i].prev : null); if (i >= 0) x.unmutes.splice(i, 1); }
        } else await c.a[action](c.room, uid, reason);
        record(key, action, uid, name, o.by, reason + (ms ? ' · ' + Math.round(ms / 60000) + ' min' : ''));
        return ACTIONS[action] + ': ' + (clean(name, 40) || uid) + note + '.';
    }

    // ---------------- Befehle im Raum ----------------
    const COMMANDS = { warnen: 'warn', entwarnen: 'unwarn', stumm: 'mute', entstummen: 'unmute', kick: 'kick', bann: 'ban', entbannen: 'unban' };
    async function command(action, text, ctx) {
        if (ctx.private) return { content: 'Das geht nur in Gruppen und Räumen.' };
        if (ctx.adult) return { content: 'Hier nicht verfügbar.' };
        const words = String(text || '').split(/\s+/).filter(Boolean), key = ctx.room, plat = key.split(':')[0];
        let user = '', name = '';
        const first = words[0] || '';
        if (plat === 'matrix' && /^@[^\s:]+:\S+$/.test(first)) user = words.shift();
        else if (plat === 'telegram' && /^\d{4,20}$/.test(first)) user = words.shift();
        else if (plat === 'telegram' && /^@[A-Za-z0-9_]{3,64}$/.test(first)) {
            const u = words.shift().slice(1).toLowerCase(), hit = Object.entries(d().members[key] || {}).find(([, m]) => String(m.username || '').toLowerCase() === u);
            if (!hit) return { content: '⚠ Diese Person kennt der Bot noch nicht – antworte auf eine ihrer Nachrichten.' };
            [user] = hit; name = hit[1].name;
        } else {
            const r = ctx.reply ? await ctx.reply() : null;
            if (r) { user = r.id; name = r.name; }
        }
        if (!user) return { content: 'So geht es: auf eine Nachricht antworten oder die Person angeben' + (plat === 'matrix' ? ' (`@name:server`)' : ' (`@name` oder ID)') + (action === 'mute' ? ', z. B. `stumm 10m Grund`' : ', danach der Grund') + '.' };
        let ms = 0;
        if (action === 'mute' && parseIn(words[0] || '') > 0) ms = parseIn(words.shift());
        try { return { content: await act(key, { action, user, name, ms, reason: words.join(' '), by: ctx.user.name, actor: ctx.user.id }) }; }
        catch (e) { return { content: '⚠ ' + e.message }; }
    }
    const DESC = { warnen: 'Verwarnen', entwarnen: 'Verwarnungen löschen', stumm: 'Befristet stumm (z. B. 10m)', entstummen: 'Stumm aufheben', kick: 'Aus dem Raum entfernen', bann: 'Bannen', entbannen: 'Bann aufheben' };
    for (const [cmd, action] of Object.entries(COMMANDS)) platform.register(cmd, { desc: DESC[cmd] + ' (nur Raum-Admins)', run: (t, c) => command(action, t, c) });

    // ---------------- AutoMod und gesehene Personen ----------------
    const flood = new Map();
    function see(key, u) {
        if (!key.startsWith('telegram:') || !core.homeId() || u.bot) return;
        const x = d(), r = x.members[key] = x.members[key] || {}, old = r[u.id];
        if (old && now() - old.last < 3600000) return;
        if (!old && Object.keys(r).length >= MAX_SEEN) return;
        r[u.id] = { name: clean(u.name, 40), username: clean(u.username, 64), last: now() }; save();
    }
    /** eine eingegangene Nachricht; true = gelöscht. m = { id, user, text, links, edited, anonymous } */
    async function message(key, m) {
        if (m.anonymous) return false;
        see(key, m.user);
        const a = cfg(key);
        if (!a.on || !core.active()) return false;
        let why = '';
        if (wordHit(a.words, m.text.toLowerCase())) why = 'verbotenes Wort';
        else if (a.links && linkHit(m.text, m.links, a.domains)) why = 'Link';
        if (a.flood && !m.edited) {
            const k = key + '|' + m.user.id, list = (flood.get(k) || []).filter(t => now() - t < FLOOD_MS); list.push(now()); flood.set(k, list);
            if (flood.size > 2000) for (const [x, v] of flood) if (now() - v[v.length - 1] > FLOOD_MS) flood.delete(x);
            if (!why && list.length >= FLOOD_N) why = 'Flut';
        }
        if (!why) return false;
        try {
            const c = await ready(key), t = await look(c, m.user.id);
            if (t.isBot || t.protected) return false;
            if (!t.bot.delete) { log('AutoMod: dem Bot fehlt das Recht zum Löschen'); return false; }
            await c.a.remove(c.room, m.id);
            record(key, 'delete', m.user.id, m.user.name, 'AutoMod', why);
            if (a.action === 'warn') { addWarn(key, m.user.id, 'AutoMod', why); record(key, 'warn', m.user.id, m.user.name, 'AutoMod', why); }
            else if (a.action === 'mute' && t.bot.mute) await act(key, { action: 'mute', user: m.user.id, name: m.user.name, ms: a.mute * 60000, reason: why, by: 'AutoMod' }).catch(e => log('AutoMod:', e.message));
            return true;
        } catch (e) { log('AutoMod:', e.message); return false; }
    }

    // ---------------- Dashboard ----------------
    async function rights(key) {
        const c = await ready(key);
        let t;
        if (c.plat === 'telegram') { const s = await c.a.self(c.room); t = { warn: true, delete: s.delete, mute: s.restrict && c.room.type === 'supergroup', kick: s.restrict, ban: s.restrict }; }
        else { const l = await c.a.levels(c.room), mine = l.of(c.a.botId()); t = { warn: true, delete: mine >= l.need.delete, mute: mine >= l.need.mute, kick: mine >= l.need.kick, ban: mine >= l.need.ban };
            return NEEDS.matrix.map(([k, label, need]) => ({ label, need: need ? 'Power-Level ' + l.need[k] + ' (' + need + '), Bot hat ' + (mine === Infinity ? 'Ersteller' : mine) : 'keines', ok: !!t[k], missing: t[k] ? '' : 'Power-Level ' + l.need[k] })); }
        return NEEDS.telegram.map(([k, label, need]) => ({ label, need: need || 'keines', ok: !!t[k], missing: t[k] ? '' : k === 'mute' && c.room.type !== 'supergroup' ? 'Supergruppe' : need.replace(/^Admin-Recht /, '').replace(/[„“]/g, '') }));
    }
    async function members(key) {
        const c = await ready(key), warns = uid => warnsOf(key, uid).length;
        if (c.plat === 'matrix') {
            const [list, l] = [await c.a.members(c.room), await c.a.levels(c.room)];
            return { complete: true, members: list.slice(0, 500).map(m => { const lv = l.of(m.id); return { id: m.id, name: m.name, role: lv === Infinity ? 'Ersteller' : lv >= 100 ? 'Admin (100)' : lv >= 50 ? 'Moderation (' + lv + ')' : lv < 0 ? 'stumm' : 'Mitglied', protected: lv >= 50 || m.id === c.a.botId(), warns: warns(m.id), last: 0 }; }) };
        }
        const admins = await c.a.admins(c.room), seen = d().members[key] || {}, ids = new Set(admins.map(a => a.id));
        return { complete: false, members: admins.map(a => ({ id: a.id, name: a.name, role: a.bot ? 'Bot (Admin)' : a.role, protected: true, warns: warns(a.id), last: (seen[a.id] || {}).last || 0 }))
            .concat(Object.entries(seen).filter(([id]) => !ids.has(id) && seen[id].last > now() - KEEP).map(([id, m]) => ({ id, name: m.name || m.username || id, role: 'gesehen', protected: false, warns: warns(id), last: m.last })).sort((a, b) => b.last - a.last)) };
    }
    function history(key) {
        const x = d();
        return { log: (x.modlog[key] || []).filter(e => e.at > now() - KEEP).map(e => Object.assign({ label: ACTIONS[e.action] || e.action }, e)),
            warns: Object.keys(x.warns[key] || {}).map(id => ({ id, list: warnsOf(key, id) })).filter(w => w.list.length) };
    }
    function setAutomod(key, b) {
        const words = (Array.isArray(b.words) ? b.words : []).map(w => String(w).trim().toLowerCase().slice(0, 40)).filter(Boolean).slice(0, 100);
        const domains = (Array.isArray(b.domains) ? b.domains : []).map(v => domain(v) || bad('Keine gültige Domain: ' + String(v).slice(0, 60))).slice(0, 50);
        const action = ['delete', 'warn', 'mute'].includes(b.action) ? b.action : 'delete';
        core.roomW(key).automod = { on: !!b.on, words, links: !!b.links, domains, flood: !!b.flood, action, mute: Math.max(1, Math.min(1440, Math.round(Number(b.mute)) || 10)) };
        save(); return cfg(key);
    }

    // ---------------- Fristen und befristetes Stumm (GhostChat) ----------------
    async function tick() {
        const x = d();
        for (const u of x.unmutes.filter(y => y.at <= now())) {
            try { const c = await ready(u.key); await c.a.setLevel(c.room, u.user, u.prev); record(u.key, 'unmute', u.user, u.user, 'Zeit abgelaufen', ''); }
            catch (e) { log('Stumm aufheben fehlgeschlagen:', e.message); if (now() - u.at < 86400000) { continue; } }   // bis zu einem Tag lang erneut versuchen
            const i = x.unmutes.indexOf(u); if (i >= 0) x.unmutes.splice(i, 1); save();
        }
        let n = 0;
        const cut = now() - KEEP;
        for (const [k, l] of Object.entries(x.modlog)) { const f = l.filter(e => e.at > cut); if (f.length !== l.length) { n++; if (f.length) x.modlog[k] = f; else delete x.modlog[k]; } }
        for (const [k, r] of Object.entries(x.warns)) for (const [uid, l] of Object.entries(r)) { const f = l.filter(e => e.at > cut); if (f.length !== l.length) { n++; if (f.length) r[uid] = f; else delete r[uid]; } if (!Object.keys(r).length) delete x.warns[k]; }
        for (const [k, r] of Object.entries(x.members)) { for (const [uid, m] of Object.entries(r)) if (m.last <= cut) { delete r[uid]; n++; } if (!Object.keys(r).length) delete x.members[k]; }
        if (n) save();
    }
    /** Raum endgültig gelöscht */
    function purge(key) { const x = d(); delete x.modlog[key]; delete x.warns[key]; delete x.members[key]; x.unmutes = x.unmutes.filter(u => u.key !== key); }
    /** Gruppe wurde umgewandelt (neue ID) */
    function move(from, to) {
        const x = d();
        for (const k of ['modlog', 'warns', 'members']) if (x[k][from]) { x[k][to] = x[k][from]; delete x[k][from]; }
        for (const u of x.unmutes) if (u.key === from) u.key = to;
    }
    /** Selbstauskunft/-löschung (meinedaten): „zuletzt gesehen“ ist löschbar, Verwarnungen verfallen nach 90 Tagen */
    function personal(key, uid, erase) {
        const x = d(), seen = !!(x.members[key] || {})[uid];
        if (erase && seen) { delete x.members[key][uid]; save(); }
        return { seen, warns: warnsOf(key, uid).length };
    }

    return { act, message, rights, members, history, setAutomod, automod: cfg, tick, purge, move, personal };
}

module.exports = { create, NEEDS, linkHit };
