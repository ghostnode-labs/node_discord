'use strict';
/*
 * 2.14 (VRC Nexus 9.9) – Discord ↔ Nexus/GhostNode. Eigene Umsetzung für GhostNode.
 *
 *  - Supporter-Rolle automatisch: wer ein GhostNode-Konto mit verknüpftem Discord hat und laut Webseite Supporter ist (Ko-fi bzw.
 *    Supporter-Rolle der Webseite), bekommt die eingestellte Rolle; der Bot nimmt nur Rollen weg, die er selbst vergeben hat.
 *    18+ läuft NIE hierüber – dafür gibt es nur das eine Tor adult.js (/verifizieren, Verified 18+ der Webseite).
 *  - „DC × VRChat Sync“: Discord-Server ↔ VRChat-Gruppe des GhostNode-Gruppenkontos. Nur Personen, deren GhostNode-Konto Discord UND
 *    VRChat verknüpft hat (Zuordnung nur von der Webseite, nie aus Namen) und die den Abgleich nicht abgeschaltet haben.
 *    Der Bot setzt nur Discord-Rollen (VRChat → Discord, Standard), meldet für Discord → VRChat nur, welche abgebildeten Rollen
 *    jemand hat – VRChat-Rollen schreibt ausschließlich die Webseite (Gruppenkonto, Budget, Not-Aus). Nie Kicken/Bannen.
 *    Gefährliche Discord-Rollen (Admin, „… verwalten“, Bannen usw.) und 18+-Rollen werden nie per Abgleich vergeben – auch nicht mit
 *    Inhaber-Freigabe (strenger als rolesafe). Entfernt wird nur, was der Abgleich selbst vergeben hat. Probelauf vor dem Einschalten,
 *    Protokoll jeder Änderung (Dashboard + optional Mod-Kanal), höchstens 10 Rollen-Änderungen je Server und Minute.
 *  - Mod-Kanal (cfg.modlog_channel): /melden (Mitglied meldet jemanden still ans Team) und optional ein Hinweis, wenn jemand beitritt,
 *    dessen verknüpftes VRChat-Konto auf der Nexus-Warnliste sichtbar ist (ohne Melder, ohne Beweis).
 *  - /wer-online: wer von diesem Server gerade in VRChat ist – nur Mitglieder, die das auf der Webseite freigegeben haben (ja/nein).
 *  - /welt: VRChat-Welt per ID, Link oder Name (Welten-Speicher der Webseite; 18+-Namen werden nie gezeigt).
 * Prüfung 2026-12-12: Gruppen-Abgleich, Supporter-Rolle und Warnlisten-Hinweis nur auf Servern der Allowlist der Besitzerin (prüft die
 * Webseite); der Bot schickt immer die IDs der Mitglieder SEINES Servers mit und bekommt nur zu diesen Daten. Supporter-Rolle nur mit
 * Einwilligung (Webseite), entzogen nur bei bestätigtem „kein Supporter“. Abklingzeiten für /wer-online und den Beitritts-Hinweis.
 * core = { rest, log, store, site, roleGuard, adult, botId() }
 */
const { dangerous } = require('./rolesafe');

const COLOR = 0x38d5e6, RED = 0xe5484d, GOLD = 0xf3c262;
const SNOW = /^\d{15,22}$/;
const ADULT_RX = /(^|[^\p{L}])(nsfw|18\s*\+|adult|erotik|erotic|porn|hentai|lewd|explicit|fetisch|fetish|kink)([^\p{L}]|$)/iu;
const MEMBER_TTL = 5 * 60000, LIST_TTL = 10 * 60000, LIST_PAGES = 10, IDS_MAX = 1000;
const ONLINE_COOLDOWN = 30000, WARN_COOLDOWN = 10 * 60000;
/** zusätzlich zu rolesafe.dangerous: @everyone erwähnen (17) und Audit-Log ansehen (7) gelten beim Abgleich als gefährlich */
const EXTRA_DANGER = (1n << 17n) | (1n << 7n);
const risky = r => { let b = 0n; try { b = BigInt(r.permissions || 0); } catch (e) { return true; } return dangerous(r) || (b & EXTRA_DANGER) !== 0n; };
const SUP_EVERY = 10 * 60000, SYNC_EVERY = 3 * 60000;
const WRITES = 10;                             // je Server und Lauf: Rollen ändern
const DIRS = { v2d: 'VRChat → Discord', d2v: 'Discord → VRChat', both: 'beide Richtungen' };
const MAP_MAX = 25;
const REPORT_MAX = 3, REPORT_WINDOW = 10 * 60000;

const O = { STR: 3, USER: 6 };
const COMMANDS = [
    { name: 'welt', description: 'VRChat-Welt anzeigen (Welt-ID, vrchat.com-Link oder Name)', options: [{ type: O.STR, name: 'welt', description: 'wrld_…, Link oder Name', required: true, max_length: 200 }] },
    { name: 'wer-online', description: 'Wer von diesem Server ist gerade in VRChat? (nur mit Freigabe auf der GhostNode-Webseite)' },
    { name: 'melden', description: 'Jemanden still beim Team melden (geht in den Mod-Kanal)', options: [
        { type: O.USER, name: 'nutzer', description: 'Wen meldest du?', required: true },
        { type: O.STR, name: 'grund', description: 'Was ist passiert? (nur das Team sieht es)', required: true, max_length: 500 },
        { type: O.STR, name: 'link', description: 'Link zur Nachricht (optional)', required: false, max_length: 200 }] },
];
const EPH = new Set(['melden']);
const B_VIEW = 1n << 10n, B_SEND = 1n << 11n, B_HISTORY = 1n << 16n;

const DEF = () => ({ supporter_role: '', supporter_channel: '', sup_granted: {}, sup_at: 0, sup_cursor: 0, warn_join: false,
    vs: { linked: false, granted: {}, log: [], at: 0, cursor: 0, last_err: '', backoff: 0 } });
const clip = (v, n) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const noPing = s => String(s).replace(/@(everyone|here)/gi, '@​$1').replace(/<@([!&]?)(\d+)>/g, '<@​$1$2>');

function create(core) {
    const { rest, log, store } = core;
    const site = () => core.site || null;
    const now = () => (core.now ? core.now() : Date.now());
    /** Einstellungen des Servers – immer dasselbe Objekt (es wird über await hinweg gehalten), nur fehlende Vorgaben kommen dazu */
    const cfg = gid => {
        const d = store.get(gid), v = DEF(), fill = (o, def) => { for (const k of Object.keys(def)) if (o[k] === undefined) o[k] = def[k]; return o; };
        d.nexus = fill(d.nexus || {}, v); if (!d.nexus.vs) d.nexus.vs = v.vs; fill(d.nexus.vs, v.vs);
        return d.nexus;
    };
    const mcache = new Map();   // gid:uid → { at, m (Mitglied oder null) }
    const lists = new Map();    // gid → { at, ids: [uid] } – Mitgliederliste des Servers (ohne Bots)
    const reports = new Map();  // gid:uid → [Zeitpunkte] (/melden)
    const cool = new Map();     // Abklingzeiten: 'on:'+gid → { at, r } (/wer-online), 'w:'+gid+':'+uid → at (Warnlisten-Hinweis)
    const prune = (m, max, keep) => { if (m.size <= max) return; for (const [k, v] of m) if (!keep(v)) m.delete(k); if (m.size > max) for (const k of [...m.keys()].slice(0, m.size - max)) m.delete(k); };

    // ---------- Hilfen ----------
    async function memberOf(gid, uid, fresh) {
        const k = gid + ':' + uid, c = mcache.get(k);
        if (!fresh && c && now() - c.at < MEMBER_TTL) return c.m;
        let m = null;
        try { m = await rest('GET', '/guilds/' + gid + '/members/' + uid); }
        catch (e) { if (e.status !== 404) throw e; m = null; }
        mcache.set(k, { at: now(), m });
        return m;
    }
    const setRoles = (gid, uid, fn) => { const c = mcache.get(gid + ':' + uid); if (c && c.m) c.m.roles = fn((c.m.roles || []).map(String)); };
    /**
     * Mitglieder des Servers (Discord-REST, seitenweise, höchstens 10 000, 10 min zwischengespeichert; füllt den Mitglieder-Speicher).
     * → [uid] ohne Bots oder null (Liste nicht lesbar, z. B. „Server Members Intent“ aus → dann passiert nichts).
     */
    async function memberIds(gid, fresh) {
        const c = lists.get(gid);
        if (!fresh && c && now() - c.at < LIST_TTL) return c.ids;
        const ids = []; let after = '0';
        try {
            for (let p = 0; p < LIST_PAGES; p++) {
                const page = await rest('GET', '/guilds/' + gid + '/members?limit=1000&after=' + after);
                if (!Array.isArray(page) || !page.length) break;
                for (const m of page) {
                    const id = String((m && m.user && m.user.id) || '');
                    if (!SNOW.test(id)) continue;
                    mcache.set(gid + ':' + id, { at: now(), m });
                    if (!m.user.bot) ids.push(id);
                }
                after = String(page[page.length - 1].user.id);
                if (page.length < 1000) break;
            }
        } catch (e) { log('Mitgliederliste:', gid, e.message); return null; }
        lists.set(gid, { at: now(), ids });
        return ids;
    }
    /** Teilstück der Mitglieder-IDs (höchstens 1000 je Aufruf an die Webseite), reihum über cursor */
    const chunk = (ids, cursor) => { if (ids.length <= IDS_MAX) return [ids, 0]; const start = (cursor || 0) % ids.length; const part = ids.slice(start, start + IDS_MAX); return [part, (start + part.length) % ids.length]; };
    const adultRoles = gid => { try { const a = core.adult && core.adult.cfg(gid); return a ? [a.role].concat(a.pings || []).filter(Boolean).map(String) : []; } catch (e) { return []; } };
    const adultName = r => !!(r && (String(r.name || '').includes('🔞') || ADULT_RX.test(String(r.name || ''))));
    /**
     * Darf der Abgleich diese Discord-Rolle VERGEBEN? '' oder Grund. Strenger als rolesafe: gefährliche Rollen nie (auch nicht mit
     * Inhaber-Freigabe), nie 18+ (Rolle des 18+-Tors, Ping-Rollen, 18+-Name).
     */
    async function grantProblem(gid, roleId) {
        let g; try { g = await core.roleGuard.guild(gid); } catch (e) { return 'Rollen nicht lesbar.'; }
        const r = g.roles.get(String(roleId));
        if (!r || String(r.id) === String(gid) || r.managed) return 'Rolle nicht (mehr) vorhanden oder nicht vergebbar.';
        if (risky(r)) return 'Rolle „' + r.name + '“ hat Verwaltungs- oder Moderationsrechte (oder @everyone/Audit-Log) – nur von Hand.';
        if (adultRoles(gid).includes(String(r.id)) || adultName(r)) return 'Rolle „' + r.name + '“ ist eine 18+-Rolle – nur über /verifizieren.';
        const top = await core.roleGuard.botTop(gid);
        if (!(Number(r.position) < top)) return 'Rolle „' + r.name + '“ steht über der Bot-Rolle.';
        return '';
    }
    const reason = t => ({ 'X-Audit-Log-Reason': encodeURIComponent(t) });
    async function modPost(gid, payload) {
        const ch = store.get(gid).cfg.modlog_channel;
        if (!ch) return false;
        await rest('POST', '/channels/' + ch + '/messages', Object.assign({ allowed_mentions: { parse: [] } }, payload)).catch(e => log('Mod-Kanal:', gid, e.message));
        return true;
    }
    function vsLog(gid, what) { const v = cfg(gid).vs; v.log.unshift({ at: now(), what: clip(what, 200) }); v.log = v.log.slice(0, 100); store.save(gid); }

    // ---------- Supporter-Rolle ----------
    /**
     * Nur auf Servern der Allowlist (Webseite antwortet sonst allowed:false) und nur mit Einwilligung der Person (Webseite).
     * Für jede mitgeschickte ID kommt {d, sup}; zurückgenommen wird nur bei bestätigtem sup:false und nur, was der Bot vergeben hat.
     */
    async function supporterTick(gid, t) {
        const n = cfg(gid), s = site();
        if (!n.supporter_role || !s || t - (n.sup_at || 0) < SUP_EVERY) return;
        n.sup_at = t; store.save(gid);
        const all = await memberIds(gid, true);
        if (!all) return;
        const [ids, next] = chunk(all, n.sup_cursor); n.sup_cursor = next;
        let r; try { r = await s.call('dc_members', { guild: gid, ids }); } catch (e) { return; }   // Webseite weg → nichts ändern
        if (!r || r.allowed !== true || !Array.isArray(r.members)) return;
        const why = await grantProblem(gid, n.supporter_role);
        const inGuild = new Set(all);
        for (const uid of Object.keys(n.sup_granted)) if (!inGuild.has(uid)) delete n.sup_granted[uid];   // nicht mehr auf dem Server
        let writes = 0;
        for (const m of r.members) {
            if (writes >= WRITES) break;
            const uid = String(m && m.d || ''); if (!inGuild.has(uid)) continue;
            const c = mcache.get(gid + ':' + uid), mem = c && c.m; if (!mem) continue;
            const holds = (mem.roles || []).map(String).includes(n.supporter_role), has = !!n.sup_granted[uid];
            if (m.sup === true && !holds && !why) {
                await rest('PUT', '/guilds/' + gid + '/members/' + uid + '/roles/' + n.supporter_role, undefined, 0, reason('GhostNode-Supporter (Webseite, mit Einwilligung)'));
                n.sup_granted[uid] = now(); setRoles(gid, uid, x => x.concat(n.supporter_role)); writes++;
            } else if (m.sup === false && has && holds) {
                await rest('DELETE', '/guilds/' + gid + '/members/' + uid + '/roles/' + n.supporter_role, undefined, 0, reason('kein GhostNode-Supporter (mehr) oder Einwilligung zurückgenommen'));
                delete n.sup_granted[uid]; setRoles(gid, uid, x => x.filter(y => y !== n.supporter_role)); writes++;
            } else if (m.sup === false && has && !holds) delete n.sup_granted[uid];
        }
        store.save(gid);
    }

    // ---------- DC × VRChat Sync ----------
    /**
     * Plan für Discord aus dem Stand der Webseite (rein, ohne Netz): st.conf, st.members ([{d, in, roles}]), members = Map(uid → Mitglied|null),
     * granted = { uid: { rolle: ts } }. → { add: [[uid, rolle]], remove: [[uid, rolle]], held: { uid: [dc-Rollen für Discord → VRChat] } }
     */
    function plan(st, members, granted) {
        const conf = st.conf || {}, map = Array.isArray(conf.map) ? conf.map : [];
        const out = { add: [], remove: [], held: {} };
        const d2v = map.filter(m => m.dir === 'd2v' || m.dir === 'both').map(m => String(m.dc));
        for (const p of st.members || []) {
            const mem = members.get(String(p.d));
            if (!mem) continue;
            const has = (mem.roles || []).map(String), mine = granted[p.d] || {};
            if (d2v.length) out.held[p.d] = has.filter(r => d2v.includes(r));
            if (p.in !== true && p.in !== false) continue;   // Stand unbekannt → nichts ändern
            const want = new Set(), maybeDrop = new Set();
            if (conf.member_role) (p.in ? want : maybeDrop).add(String(conf.member_role));
            for (const m of map) {
                if (m.dir !== 'v2d' && m.dir !== 'both') continue;
                (p.in && (p.roles || []).includes(m.vrc) ? want : maybeDrop).add(String(m.dc));
            }
            for (const r of want) if (!has.includes(r)) out.add.push([String(p.d), r]);
            for (const r of maybeDrop) if (!want.has(r) && has.includes(r) && mine[r]) out.remove.push([String(p.d), r]);
        }
        return out;
    }
    async function syncTick(gid, t) {
        const n = cfg(gid), v = n.vs, s = site();
        if (!v.linked || !s || t - (v.at || 0) < SYNC_EVERY || (v.backoff || 0) > t) return;
        v.at = t; store.save(gid);
        const ids0 = await memberIds(gid);   // Liste 10 min zwischengespeichert
        if (!ids0) { v.last_err = 'Mitgliederliste nicht lesbar („Server Members Intent“ im Developer Portal an?)'; store.save(gid); return; }
        const [ids, next] = chunk(ids0, v.cursor); v.cursor = next;
        let st;
        try { st = await s.call('dcsync.state', { guild: gid, ids }); } catch (e) { v.last_err = 'Webseite: ' + e.message; return; }
        if (!st || st.paused || !Array.isArray(st.members)) { v.last_err = (st && st.paused) || 'kein Stand'; store.save(gid); return; }
        v.last_err = '';
        const sent = new Set(ids);
        const all = st.members.filter(m => m && SNOW.test(String(m.d)) && sent.has(String(m.d)));
        const members = new Map();
        for (const p of all) { const c = mcache.get(gid + ':' + p.d); if (c && c.m) members.set(String(p.d), c.m); }
        const pl = plan({ conf: st.conf, members: all }, members, v.granted);
        const done = [];
        let writes = 0;
        for (const [uid, rid] of pl.add) {
            if (writes >= WRITES) break;
            const why = await grantProblem(gid, rid);
            if (why) { vsLog(gid, 'nicht vergeben an ' + uid + ': ' + why); continue; }
            try { await rest('PUT', '/guilds/' + gid + '/members/' + uid + '/roles/' + rid, undefined, 0, reason('Discord × VRChat (Gruppe)')); }
            catch (e) { if (e.status === 429) { v.backoff = t + (e.retryAfter || 60) * 1000; break; } vsLog(gid, 'Fehler bei ' + uid + ': ' + e.message); continue; }
            writes++; (v.granted[uid] = v.granted[uid] || {})[rid] = now(); setRoles(gid, uid, r => r.concat(rid));
            done.push('➕ <@' + uid + '> <@&' + rid + '>'); vsLog(gid, 'Rolle ' + rid + ' an ' + uid + ' vergeben');
        }
        for (const [uid, rid] of pl.remove) {
            if (writes >= WRITES) break;
            try { await rest('DELETE', '/guilds/' + gid + '/members/' + uid + '/roles/' + rid, undefined, 0, reason('Discord × VRChat (Gruppe)')); }
            catch (e) { if (e.status === 429) { v.backoff = t + (e.retryAfter || 60) * 1000; break; } vsLog(gid, 'Fehler bei ' + uid + ': ' + e.message); continue; }
            writes++; if (v.granted[uid]) { delete v.granted[uid][rid]; if (!Object.keys(v.granted[uid]).length) delete v.granted[uid]; } setRoles(gid, uid, r => r.filter(x => x !== rid));
            done.push('➖ <@' + uid + '> <@&' + rid + '>'); vsLog(gid, 'Rolle ' + rid + ' bei ' + uid + ' entfernt');
        }
        // nicht mehr im Stand (Verknüpfung weg / Abgleich abgeschaltet): Vermerke vergessen – nichts entfernen (die Person will, dass nichts angefasst wird)
        const inState = new Set(all.map(p => String(p.d)));
        for (const uid of Object.keys(v.granted)) if (sent.has(uid) && !inState.has(uid)) delete v.granted[uid];
        const inGuild = new Set(ids0);
        for (const uid of Object.keys(v.granted)) if (!inGuild.has(uid)) delete v.granted[uid];
        store.save(gid);
        if (st.write && Object.keys(pl.held).length) await s.call('dcsync.report', { guild: gid, held: pl.held }).catch(e => { v.last_err = 'Meldung an die Webseite: ' + e.message; });
        if (done.length && st.conf && st.conf.notify) await modPost(gid, { embeds: [{ title: '🔁 Discord × VRChat', color: COLOR, description: done.slice(0, 20).join('\n') + (done.length > 20 ? '\n… und ' + (done.length - 20) + ' weitere' : ''), timestamp: new Date(now()).toISOString() }] });
    }

    async function tick(t = now()) {
        for (const gid of store.guilds()) {
            const m = store.get(gid).meta; if (!m.name || m.left) continue;
            const d = store.get(gid); if (!d.nexus) continue;
            await supporterTick(gid, t).catch(e => log('Supporter-Rolle:', gid, e.message));
            await syncTick(gid, t).catch(e => log('Discord × VRChat:', gid, e.message));
        }
    }

    // ---------- Beitritt: Warnliste → Mod-Kanal ----------
    async function onMemberAdd(mb) {
        const gid = String(mb.guild_id || ''), uid = String((mb.user && mb.user.id) || '');
        if (!SNOW.test(gid) || !SNOW.test(uid) || (mb.user && mb.user.bot)) return;
        const d = store.get(gid); if (!d.nexus || !d.nexus.warn_join || !d.cfg.modlog_channel || !site()) return;
        const ck = 'w:' + gid + ':' + uid;
        if (now() - (cool.get(ck) || 0) < WARN_COOLDOWN) return;   // erneutes Beitreten/Verlassen löst nicht jedes Mal eine Abfrage aus
        cool.set(ck, now()); prune(cool, 5000, x => typeof x === 'number' ? now() - x < WARN_COOLDOWN : now() - x.at < ONLINE_COOLDOWN);
        let r; try { r = await site().call('dc_warn', { guild: gid, ids: [uid] }); } catch (e) { return; }
        const h = r && Array.isArray(r.hits) ? r.hits.find(x => String(x.d) === uid) : null;
        if (!h) return;
        await modPost(gid, { embeds: [{ title: '🚩 Nexus-Warnliste: Beitritt', color: GOLD, description: '<@' + uid + '> ist beigetreten. Das verknüpfte VRChat-Konto steht auf der Nexus-Warnliste: **' + clip(h.icon + ' ' + h.reason, 60) + '** (' + (Number(h.count) || 0) + ' unabhängige Melder).',
            footer: { text: 'Nur ein Hinweis – der Bot unternimmt nichts. Details in der Zentrale der Webseite.' }, timestamp: new Date(now()).toISOString() }] });
    }

    // ---------- Befehle ----------
    const eph = content => ({ content, flags: 64, allowed_mentions: { parse: [] } });
    const uidOf = it => String((it.member && it.member.user && it.member.user.id) || '');
    const H = {
        async welt(it, o) {
            const s = site(); if (!s) return eph('Die Verbindung zur GhostNode-Webseite ist nicht eingerichtet.');
            const r = await s.call('svc_world', { q: clip(o.welt, 200), guild: String(it.guild_id || '') });
            const items = Array.isArray(r && r.items) ? r.items.slice(0, 5) : [];
            if (!items.length) return eph('🌍 ' + clip((r && r.notice) || 'Keine Welt gefunden.', 300));
            return { embeds: items.map(w => ({ title: '🌍 ' + clip(w.name, 200), url: /^https:\/\/vrchat\.com\//.test(w.url) ? w.url : undefined, color: COLOR,
                fields: [{ name: 'Von', value: clip(w.author, 100) || '–', inline: true }, { name: 'Plätze', value: String(Number(w.capacity) || '–'), inline: true }],
                thumbnail: /^https:\/\//.test(w.thumb || '') ? { url: w.thumb } : undefined, footer: { text: String(w.id) } })), allowed_mentions: { parse: [] } };
        },
        async 'wer-online'(it) {
            const s = site(), gid = it.guild_id; if (!s) return eph('Die Verbindung zur GhostNode-Webseite ist nicht eingerichtet.');
            const c = cool.get('on:' + gid);
            if (c && now() - c.at < ONLINE_COOLDOWN) return c.r;   // Abklingzeit je Server: dieselbe Antwort, keine neue Abfrage
            const all = await memberIds(gid);
            if (!all) return eph('Die Mitgliederliste dieses Servers ist für den Bot nicht lesbar.');
            const online = [];
            for (let i = 0; i < all.length && i < IDS_MAX * 3; i += IDS_MAX) {
                const r = await s.call('dc_online', { guild: gid, ids: all.slice(i, i + IDS_MAX) }).catch(() => null);
                if (!r) return eph('Die GhostNode-Webseite antwortet gerade nicht.');
                for (const id of r.online || []) if (online.length < 100) online.push(String(id));
            }
            const names = online.map(id => { const m = (mcache.get(gid + ':' + id) || {}).m; return '🟢 ' + noPing(clip((m && (m.nick || (m.user && (m.user.global_name || m.user.username)))) || id, 40)); });
            const res = { embeds: [{ title: '🥽 Gerade in VRChat', color: COLOR, description: names.length ? names.join('\n').slice(0, 3900) : 'Gerade ist niemand (mit Freigabe) in VRChat.',
                footer: { text: 'Nur wer es auf der GhostNode-Webseite freigegeben hat (Datenschutz-Center) – nur ja/nein, nie Welt oder Instanz.' } }], allowed_mentions: { parse: [] } };
            cool.set('on:' + gid, { at: now(), r: res }); prune(cool, 5000, x => typeof x === 'number' ? now() - x < WARN_COOLDOWN : now() - x.at < ONLINE_COOLDOWN);
            return res;
        },
        async melden(it, o) {
            const gid = it.guild_id, uid = uidOf(it), target = String(o.nutzer || '');
            if (!SNOW.test(target)) return eph('Bitte eine Person auswählen.');
            if (target === uid) return eph('Dich selbst kannst du nicht melden.');
            if (!store.get(gid).cfg.modlog_channel) return eph('Auf diesem Server ist kein Mod-Kanal eingestellt – bitte direkt ans Team wenden.');
            const k = gid + ':' + uid, l = (reports.get(k) || []).filter(x => now() - x < REPORT_WINDOW);
            if (l.length >= REPORT_MAX) return eph('Du hast gerade schon mehrere Meldungen geschickt – bitte kurz warten.');
            l.push(now()); reports.set(k, l); prune(reports, 2000, x => x.some(y => now() - y < REPORT_WINDOW));
            const link = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/\d+\/\d+\/\d+$/.test(String(o.link || '').trim()) ? String(o.link).trim() : '';
            await modPost(gid, { embeds: [{ title: '🚩 Meldung', color: RED, fields: [{ name: 'Gemeldet', value: '<@' + target + '> (' + target + ')', inline: true }, { name: 'Von', value: '<@' + uid + '>', inline: true },
                { name: 'Grund', value: noPing(clip(o.grund, 1000)) || '–' }].concat(link ? [{ name: 'Nachricht', value: link }] : []), timestamp: new Date(now()).toISOString() }] });
            return eph('✅ Danke – deine Meldung ist beim Team. Die gemeldete Person erfährt nichts davon.');
        },
    };

    // ---------- Dashboard ----------
    const setupBusy = new Set();   // Server, auf denen gerade eingerichtet wird (Doppelklick → sonst zwei Rollen)
    function actions(hp) {
        const { need, P, bad, str } = hp;
        const s = () => site() || bad('Die Verbindung zur GhostNode-Webseite ist nicht eingerichtet (BOT_SSO_SECRET).');
        /** Discord-Seite der Zuordnung prüfen: Rolle da, unter Bot und Person, nicht gefährlich (außer als reine Quelle d2v), nie 18+ */
        async function checkDc(w, rid, asSource) {
            if (!SNOW.test(String(rid))) bad('Ungültige Discord-Rolle.');
            const r = w.roles.get(String(rid));
            if (!r || String(r.id) === w.gid || r.managed) bad('Discord-Rolle nicht gefunden oder nicht vergebbar (Integration/@everyone).');
            if (adultRoles(w.gid).includes(String(r.id)) || adultName(r)) bad('„' + r.name + '“ ist eine 18+-Rolle – 18+ läuft nie über den Gruppen-Abgleich, nur über /verifizieren.');
            if (asSource) return;
            if (risky(r)) bad('„' + r.name + '“ hat Verwaltungs- oder Moderationsrechte (oder @everyone/Audit-Log) – solche Rollen vergibt der Abgleich nie (nur von Hand). Als reine Quelle (Discord → VRChat) geht es.');
            if (!w.owner && !(Number(r.position) < w.top)) bad('„' + r.name + '“ steht über oder gleich deiner höchsten Rolle.');
            if (!(Number(r.position) < await core.roleGuard.botTop(w.gid, true))) bad('„' + r.name + '“ steht über der Bot-Rolle – zieh die Bot-Rolle höher.');
        }
        return {
            async nexus({ w }) {
                const n = cfg(w.gid);
                return { supporter_role: n.supporter_role, supporter_channel: n.supporter_channel || '', supporter_count: Object.keys(n.sup_granted).length, warn_join: !!n.warn_join, modlog: store.get(w.gid).cfg.modlog_channel || '', site: !!site() };
            },
            async nexus_cfg({ w, b, s: sess }) {
                need(w, P.ROLES);
                const n = cfg(w.gid);
                if (b.supporter_role !== undefined) {
                    const rid = str(b.supporter_role, 22);
                    if (rid) { const why = await grantProblem(w.gid, rid); if (why) bad(why); const r = w.roles.get(rid); if (r && !w.owner && !(Number(r.position) < w.top)) bad('Die Rolle steht über oder gleich deiner höchsten Rolle.'); }
                    if (rid !== n.supporter_role) { n.supporter_role = rid; n.sup_granted = {}; n.sup_at = 0; }
                }
                if (b.warn_join !== undefined) n.warn_join = b.warn_join === true;
                store.save(w.gid); log('Dashboard', sess && sess.user && sess.user.name, w.gid, 'Nexus-Einstellungen gespeichert');
                return { msg: 'Gespeichert.' };
            },
            /**
             * Supporter-Bereich einrichten (Besitzerin 2026-12-25: Vorteile für Supporter nur auf Discord – eigene Rolle und eigener Kanal):
             * legt an, was fehlt – Rolle ohne Rechte, Textkanal nur für diese Rolle und den Bot. Vorhandenes wird nicht verändert.
             */
            async nexus_sup_setup({ w, b, who }) {
                need(w, P.ROLES | P.CHANNELS);
                if (setupBusy.has(w.gid)) bad('Wird gerade eingerichtet – bitte kurz warten.');
                setupBusy.add(w.gid);
                try {
                    const bot = String(core.botId() || ''); if (!SNOW.test(bot)) bad('Der Bot ist noch nicht mit Discord verbunden – bitte gleich nochmal.');
                    const a = await s().call('dc_members', { guild: w.gid, ids: [] });
                    if (!a || a.allowed !== true) bad(a && a.paused ? 'Zurzeit pausiert (Not-Aus auf der Webseite).' : 'Dieser Server ist auf der GhostNode-Webseite nicht für die Supporter-Rolle freigegeben.');
                    const n = cfg(w.gid), hdr = reason('Supporter-Bereich eingerichtet von ' + clip(who, 60)), neu = [];
                    let roles = (await core.roleGuard.guild(w.gid, true)).roles, role = roles.get(String(n.supporter_role));
                    if (role) { const why = await grantProblem(w.gid, role.id); if (why) bad(why); if (!w.owner && !(Number(role.position) < w.top)) bad('Die Rolle steht über oder gleich deiner höchsten Rolle.'); }
                    else {
                        const r = await rest('POST', '/guilds/' + w.gid + '/roles', { name: 'Supporter', permissions: '0', color: 0xf3c262, hoist: true, mentionable: false }, 0, hdr);
                        if (!r || !SNOW.test(String(r.id))) bad('Discord hat die Rolle nicht angelegt.');
                        role = r; n.supporter_role = String(r.id); n.sup_granted = {}; n.sup_at = 0; neu.push('Rolle „Supporter“'); store.save(w.gid);   // sofort merken: scheitert der Kanal, entsteht beim nächsten Mal keine zweite Rolle
                        if (core.roleGuard.clear) core.roleGuard.clear(w.gid);
                    }
                    const chans = await hp.channels(w.gid, true);
                    const sicht = B_VIEW | B_SEND | B_HISTORY, da = chans.find(c => String(c.id) === n.supporter_channel);
                    let hinweis = '';
                    if (da) {   // Rolle inzwischen gewechselt: der neuen Rolle den Kanal öffnen, sonst nichts ändern
                        const eintrag = (da.permission_overwrites || []).find(o => String(o.id) === String(role.id));
                        if (eintrag) { if (!(BigInt(eintrag.allow || 0) & B_VIEW)) hinweis = ' Achtung: Die Rolle hat im Kanal einen Eintrag ohne „Kanal ansehen“ – bitte in Discord prüfen.'; }
                        else {
                            if (da.nsfw) bad('Der gespeicherte Supporter-Kanal ist altersbeschränkt – er wird nicht über diesen Knopf geöffnet.');
                            // wie in Discord selbst: wer den Kanal nicht sieht oder dort keine Rechte verwalten darf, öffnet ihn auch hier nicht
                            const { perm } = await hp.chPerm(w, String(da.id)), nötig = sicht | P.ROLES;
                            if ((perm & nötig) !== nötig) bad('Im Supporter-Kanal fehlen dir dafür die Rechte (ansehen, schreiben, Verlauf und Rechte verwalten).');
                            hinweis = ' Rollen, die vorher Zugang hatten, behalten ihn – bei Bedarf in Discord entfernen.'; await rest('PUT', '/channels/' + da.id + '/permissions/' + role.id, { type: 0, allow: String(sicht), deny: '0' }, 0, hdr); neu.push('Zugang für „' + clip(role.name, 60) + '“ zu #' + clip(da.name, 60)); }
                    } else {
                        const c = await rest('POST', '/guilds/' + w.gid + '/channels', { name: str(b.name, 100) || 'supporter', type: 0, topic: 'Danke für eure Unterstützung! Diesen Kanal sehen nur Supporter und das Team.',
                            permission_overwrites: [{ id: w.gid, type: 0, allow: '0', deny: String(B_VIEW) }, { id: String(role.id), type: 0, allow: String(sicht), deny: '0' }, { id: bot, type: 1, allow: String(sicht), deny: '0' }] }, 0, hdr);
                        if (!c || !SNOW.test(String(c.id))) bad('Discord hat den Kanal nicht angelegt.');
                        n.supporter_channel = String(c.id); neu.push('Kanal #' + (c.name || 'supporter')); store.save(w.gid);
                        await hp.channels(w.gid, true).catch(() => null);
                    }
                    const why = await grantProblem(w.gid, role.id); if (why) hinweis += ' Der Bot kann die Rolle noch nicht vergeben: ' + why;
                    log('Dashboard', clip(who, 60), w.gid, 'Supporter-Bereich eingerichtet');
                    return { msg: (neu.length ? 'Eingerichtet: ' + neu.join(' und ') + '.' : 'Rolle und Kanal sind schon eingerichtet.') + hinweis };
                } finally { setupBusy.delete(w.gid); }
            },
            async vrcsync({ w }) {
                const n = cfg(w.gid);
                const r = await s().call('dcsync.get', { uid: w.uid, guild: w.gid }).catch(e => ({ error: e.message }));
                return { site: r, local: { linked: !!n.vs.linked, last_err: n.vs.last_err || '', granted: Object.values(n.vs.granted).reduce((a, x) => a + Object.keys(x).length, 0), log: n.vs.log.slice(0, 50) },
                    canRoles: (w.perm & P.ROLES) === P.ROLES, dirs: DIRS };
            },
            async vrcsync_save({ w, b, who }) {
                need(w, P.ROLES);
                let conf = b.conf && typeof b.conf === 'object' ? b.conf : null;
                if (!conf && b.refresh_roles === true) {   // nur Rollen neu laden – Schalter bleibt, wie er ist
                    const r = await s().call('dcsync.save', { uid: w.uid, guild: w.gid, refresh_roles: true });
                    return { msg: (r && r.msg) || 'Neu geladen.' };
                }
                if (!conf && b.enabled === true) {   // Einschalten ohne neue Zuordnung: die gespeicherte Discord-Seite jetzt erneut prüfen
                    const g = await s().call('dcsync.get', { uid: w.uid, guild: w.gid });
                    const c = g && g.link && g.link.conf;
                    if (!c) bad('Noch keine Zuordnung gespeichert.');
                    for (const m of c.map || []) await checkDc(w, m.dc, m.dir === 'd2v');
                    if (c.member_role) await checkDc(w, c.member_role, false);
                }
                if (conf) {
                    const map = (Array.isArray(conf.map) ? conf.map : []).slice(0, MAP_MAX + 1).filter(m => m && (m.vrc || m.dc));
                    if (map.length > MAP_MAX) bad('Höchstens ' + MAP_MAX + ' Zuordnungen.');
                    for (const m of map) { if (!DIRS[m.dir]) m.dir = 'v2d'; await checkDc(w, m.dc, m.dir === 'd2v'); }
                    if (conf.member_role) await checkDc(w, conf.member_role, false);
                    conf.map = map.map(m => ({ vrc: str(m.vrc, 60), dc: String(m.dc), dir: m.dir }));
                    conf.member_role = conf.member_role ? String(conf.member_role) : '';
                    conf.notify = conf.notify !== false;
                }
                const r = await s().call('dcsync.save', { uid: w.uid, guild: w.gid, conf: conf || undefined, enabled: b.enabled === true });
                const n = cfg(w.gid); n.vs.linked = true; if (b.enabled === true) n.vs.at = 0;
                vsLog(w.gid, (b.enabled === true ? 'eingeschaltet' : 'Einstellungen gespeichert') + ' von ' + clip(who, 60));
                return { msg: (r && r.msg) || 'Gespeichert.' };
            },
            async vrcsync_off({ w, who }) {
                const r = await s().call('dcsync.off', { guild: w.gid, by: clip(who, 60) });
                const n = cfg(w.gid); n.vs.linked = false; vsLog(w.gid, 'ausgeschaltet von ' + clip(who, 60));
                return { msg: (r && r.msg) || 'Aus.' };
            },
            /** Probelauf: was würde sich auf Discord UND in VRChat ändern? (ändert nichts; Webseite merkt sich den Probelauf 30 min) */
            async vrcsync_dry({ w }) {
                need(w, P.ROLES);
                const ids = await memberIds(w.gid, true);
                if (!ids) bad('Die Mitgliederliste dieses Servers ist für den Bot nicht lesbar („Server Members Intent“ im Developer Portal an?).');
                const st = await s().call('dcsync.state', { guild: w.gid, dry: true, ids: ids.slice(0, IDS_MAX) });
                if (!st || st.paused) bad((st && st.paused) || 'Kein Stand von der Webseite.');
                const all = (st.members || []).filter(m => m && SNOW.test(String(m.d))), members = new Map();
                for (const p of all) { const c = mcache.get(w.gid + ':' + p.d); members.set(String(p.d), (c && c.m) || null); }
                const n = cfg(w.gid), pl = plan({ conf: st.conf, members: all }, members, n.vs.granted);
                const blocked = [];
                for (const rid of new Set(pl.add.map(a => a[1]))) { const why = await grantProblem(w.gid, rid); if (why) blocked.push(why); }
                const dry = await s().call('dcsync.dry', { uid: w.uid, guild: w.gid, held: pl.held });
                const nm = id => { const m = members.get(id); return m ? clip(m.nick || (m.user && (m.user.global_name || m.user.username)) || id, 40) : id; };
                const rn = id => { const r = w.roles.get(String(id)); return r ? r.name : id; };
                vsLog(w.gid, 'Probelauf: ' + pl.add.length + ' hinzufügen, ' + pl.remove.length + ' entfernen (Discord), ' + ((dry && dry.vrchat) || []).length + ' VRChat');
                return { linked: all.length, here: [...members.values()].filter(Boolean).length, unknown: all.filter(p => p.in !== true && p.in !== false).length, blocked,
                    discord: pl.add.map(([u, r]) => ({ who: nm(u), role: rn(r), op: 'add' })).concat(pl.remove.map(([u, r]) => ({ who: nm(u), role: rn(r), op: 'remove' }))).slice(0, 200),
                    vrchat: ((dry && dry.vrchat) || []).map(c => ({ who: nm(String(c.d)), role: String(c.role_name || c.role), op: c.op })).slice(0, 200), write: !!(dry && dry.write) };
            },
        };
    }

    return { COMMANDS, H, EPH, tick, onMemberAdd, actions, plan, grantProblem, memberOf, cfg, _test: { mcache, lists, cool, reports, reset: () => { mcache.clear(); lists.clear(); reports.clear(); cool.clear(); } } };
}

module.exports = { create, COMMANDS, DIRS, ADULT_RX };
