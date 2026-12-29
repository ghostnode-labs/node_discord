'use strict';
/*
 * Moderation und AutoMod für GhostChat (Matrix) und Telegram – gemeinsame Regeln, die Aufrufe macht telegram.js bzw. matrix.js.
 * Jede Aktion prüft live beim Anbieter: Raum freigegeben, wer handelt (nur Raum-Admins), wen es trifft (nie Admins/Moderation,
 * nie der Bot), ob der Bot das Recht hat. Im Zweifel passiert nichts. AutoMod löscht, verwarnt oder schaltet befristet stumm – nie Bann.
 * Gespeichert werden nie Nachrichteninhalte; Protokoll und Verwarnungen 90 Tage, „zuletzt gesehen“ (Telegram) ebenso.
 */
const { wordHit } = require('./features');
const { parseIn } = require('./extras');

const KEEP = 90 * 86400000, MAX_LOG = 300, MAX_SEEN = 500, MAX_SEEN_ROOMS = 200, MAX_WARNS = 20, FLOOD_N = 6, FLOOD_MS = 5000;
const MIN_MUTE = 60000, MAX_MUTE = 28 * 86400000;
const MUTED = -4213;   // eigener, ungewöhnlicher Wert: an ihm erkennt der Bot sein Stumm wieder (ein von Hand gesetztes -1 bleibt unberührt)
const ACTIONS = { warn: 'Verwarnung', unwarn: 'Verwarnungen gelöscht', mute: 'Stumm', unmute: 'Stumm aufgehoben', kick: 'Entfernt', ban: 'Gebannt', unban: 'Bann aufgehoben', delete: 'Nachricht gelöscht' };
/** was der Bot je Funktion braucht (Anzeige im Dashboard und Doku) */
const NEEDS = {
    telegram: [['warn', 'Verwarnen', null], ['delete', 'AutoMod: Nachricht löschen', 'Admin-Recht „Nachrichten löschen“'], ['mute', 'Stumm (nur Supergruppen)', 'Admin-Recht „Nutzer sperren“'], ['kick', 'Entfernen', 'Admin-Recht „Nutzer sperren“'], ['ban', 'Bannen / Bann aufheben', 'Admin-Recht „Nutzer sperren“']],
    matrix: [['warn', 'Verwarnen', null], ['delete', 'AutoMod: Nachricht löschen', 'redact'], ['mute', 'Stumm', 'm.room.power_levels ändern'], ['kick', 'Entfernen', 'kick'], ['ban', 'Bannen / Bann aufheben', 'ban']],
};
const clean = (v, max) => String(v === undefined || v === null ? '' : v).replace(/\p{C}/gu, ' ').replace(/[@<>*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const bad = m => { throw new Error(m); };
const DEFAULT = () => ({ on: false, words: [], links: false, domains: [], flood: false, action: 'delete', mute: 10 });

// Vergleichsform: NFKC, unsichtbare Zeichen weg (wie vorlesen.js), klein
const HIDDEN = /[\p{Cf}\u034F\u115F\u1160\u3164\uFFA0\uFE00-\uFE0F]/gu;
const fold = s => String(s || '').slice(0, 65536).normalize('NFKC').replace(HIDDEN, '').normalize('NFKC').toLowerCase();
const URLS = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:t\.me|discord\.gg|matrix\.to)\/[^\s<>"']+/gi;
// Domains ohne https:// – nur gängige Endungen, damit „z.B.“ oder „bild.jpg“ keine Links sind
const BARE = /(?<![\p{L}\p{N}@._-])(?:[\p{L}\p{N}-]{1,63}\.)+(?:com|net|org|de|at|ch|io|gg|me|info|biz|eu|uk|us|ru|cn|xyz|top|app|dev|tv|cc|ly|to|co|shop|online|site|club|fr|nl|pl|it|es|be|se|no|dk|cz|link|live|fun|icu|pro|store|tech|space|website)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])/giu;
/** Domains aus Text und versteckten Links; erlaubt sind die Domain und ihre Unterdomains */
function linkHit(text, links, allowed) {
    const t = fold(text);
    const rest = t.replace(URLS, ' ').replace(/[@#!+][^\s:@#!+]+:[^\s]+/g, ' ').replace(/(?<![^\s@])[^\s@]+@[^\s@]+/g, ' ');   // ohne Matrix-Kennungen und E-Mail-Adressen
    const found = (t.match(URLS) || []).concat(rest.match(BARE) || [], links || []);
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
    const warnsOf = (key, uid) => ((d().warns[key] || {})[uid] || []).filter(w => w && w.at > now() - KEEP);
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
            return { name: t.name, status: t.status, until: t.until, isBot: t.bot || uid === c.a.botId(), protected: t.admin,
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
        if ((action === 'kick' || action === 'mute') && (c.plat === 'telegram' ? t.status === 'kicked' : (await c.a.membership(c.room, uid)) === 'ban')) bad('Diese Person ist gebannt – nur „entbannen“ ändert das.');
        // eine dauerhafte Einschränkung ginge beim Entfernen verloren (die Person käme ohne sie zurück)
        if (action === 'kick' && c.plat === 'telegram' && c.room.type === 'supergroup' && t.status === 'restricted' && (!t.until || t.until * 1000 > now() + 366 * 86400000)) bad('Diese Person ist dauerhaft eingeschränkt – „kick“ würde das aufheben. Nimm „bann“ oder ändere es in Telegram.');
        let ms = 0, note = '';
        if (action === 'warn') note = ' (' + addWarn(key, uid, o.by, reason) + '. Verwarnung)';
        else if (action === 'unwarn') { const r = d().warns[key]; if (r) delete r[uid]; }
        else if (action === 'mute') {
            ms = Math.min(MAX_MUTE, Math.max(MIN_MUTE, Number(o.ms) || 600000));
            if (c.plat === 'telegram') await muteTelegram(c, key, uid, ms, t); else await locked(key, () => muteMatrix(c, key, uid, ms));
            note = ' für ' + Math.round(ms / 60000) + ' Minuten';
        } else if (action === 'unmute') {
            if (c.plat === 'telegram') await unmuteTelegram(c, key, uid, t); else await locked(key, () => unmuteMatrix(c, key, uid));
        } else if (action === 'kick') {
            const r = await c.a.kick(c.room, uid, reason);
            if (r && r.stillBanned) { record(key, 'ban', uid, name, o.by, reason); return 'Entfernt, aber der Bann ließ sich nicht aufheben: ' + (clean(name, 40) || uid) + '. „entbannen“ erlaubt die Rückkehr.'; }
        } else await c.a[action](c.room, uid, reason);
        record(key, action, uid, name, o.by, reason + (ms ? ' · ' + Math.round(ms / 60000) + ' min' : ''));
        return ACTIONS[action] + ': ' + (clean(name, 40) || uid) + note + '.';
    }

    // ---------------- Befristetes Stumm ----------------
    // Gemerkt wird, was der Bot selbst gesetzt hat. Geändert wird nur, solange genau das noch gilt – nie wird jemand hochgestuft,
    // den inzwischen jemand anders eingeschränkt oder umgestellt hat.
    const chains = new Map();   // Power-Level-Änderungen je Raum nacheinander (die Liste wird als Ganzes geschrieben)
    function locked(key, fn) {
        const run = (chains.get(key) || Promise.resolve()).then(fn);
        chains.set(key, run.catch(() => {}));
        return run;
    }
    const noteOf = (key, uid) => d().unmutes.find(u => u && u.key === key && u.user === uid);
    const forget = u => { const l = d().unmutes, i = l.indexOf(u); if (i >= 0) l.splice(i, 1); save(); };
    /** Vermerk VOR dem Aufruf sichern; schlägt der sicher fehl, wird er zurückgenommen */
    async function noted(key, uid, data, call) {
        const old = noteOf(key, uid), n = Object.assign({ key, user: uid }, data);
        if (old) forget(old);
        d().unmutes.push(n); core.flush();
        try { await call(); }
        catch (e) { if (!e.unclear) { forget(n); if (old) d().unmutes.push(old); core.flush(); } throw e; }
    }
    const NOT_OURS = 'Diese Einschränkung stammt nicht vom Bot (oder wurde inzwischen geändert) – bitte direkt im Raum ändern.';
    const ALREADY = 'Diese Person ist schon eingeschränkt – der Bot ändert daran nichts.';
    async function muteTelegram(c, key, uid, ms, t) {
        const old = noteOf(key, uid);
        if (t.status === 'restricted' && !(old && old.at > now() && old.until === t.until)) bad(ALREADY);
        const until = Math.floor((now() + ms) / 1000);
        await noted(key, uid, { at: now() + ms, tg: true, until }, () => c.a.mute(c.room, uid, until));
    }
    async function unmuteTelegram(c, key, uid, t) {
        const n = noteOf(key, uid);
        if (t.status !== 'restricted') { if (n) forget(n); bad('Diese Person ist nicht stumm.'); }
        if (!n || n.until !== t.until) { if (n) forget(n); bad(NOT_OURS); }
        await c.a.unmute(c.room, uid); forget(n);
    }
    async function levelNow(c, uid) {
        const l = await c.a.levels(c.room);
        return { cur: Object.prototype.hasOwnProperty.call(l.users, uid) ? l.users[uid] : null, muted: l.of(uid) < l.need.send, send: l.need.send, level: l.of(uid), bot: l.of(c.a.botId()) };
    }
    /** auf dem frisch gelesenen Stand: Bot höher als die Person, und bei ihr steht noch, was geprüft wurde */
    const still = (c, uid, cur) => l => {
        if (l.of(uid) >= l.of(c.a.botId())) bad('Gegen Admins/Moderation dieses Raums geht das nicht.');
        if ((Object.prototype.hasOwnProperty.call(l.users, uid) ? l.users[uid] : null) !== cur) bad(NOT_OURS);
    };
    async function muteMatrix(c, key, uid, ms) {
        const s = await levelNow(c, uid), old = noteOf(key, uid), ours = !!old && old.set === s.cur;
        if (s.level >= 50 || s.level >= s.bot) bad('Gegen Admins/Moderation dieses Raums geht das nicht.');
        if (s.muted && !ours) bad(ALREADY);
        const set = Math.min(MUTED, s.send - 1);
        await noted(key, uid, { at: now() + ms, prev: ours ? old.prev : s.cur, set }, () => c.a.setLevel(c.room, uid, set, still(c, uid, s.cur)));
    }
    async function unmuteMatrix(c, key, uid) {
        const s = await levelNow(c, uid), n = noteOf(key, uid);
        if (!s.muted) { if (n) forget(n); bad('Diese Person ist nicht stumm.'); }
        if (!n || n.set !== s.cur) { if (n) forget(n); bad(NOT_OURS); }
        await c.a.setLevel(c.room, uid, n.prev, still(c, uid, n.set)); forget(n);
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
            // @Namen wechseln den Besitzer: die Merkliste liefert nur den Kandidaten, gültig ist allein, was Telegram jetzt dazu sagt
            const u = words.shift().slice(1).toLowerCase(), hits = Object.entries(d().members[key] || {}).filter(([, m]) => m && String(m.username || '').toLowerCase() === u);
            if (!hits.length) return { content: '⚠ Diese Person kennt der Bot noch nicht – antworte auf eine ihrer Nachrichten.' };
            let live = null;
            if (hits.length === 1) { try { const c = await ready(key); live = await c.a.member(c.room, hits[0][0]); } catch (e) { log('Moderation: @Name nicht prüfbar:', e.message); } }
            if (!live || String(live.username || '').toLowerCase() !== u) return { content: '⚠ Der @Name ist nicht eindeutig prüfbar – bitte auf eine Nachricht der Person antworten.' };
            user = hits[0][0]; name = live.name || hits[0][1].name;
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
    for (const [cmd, action] of Object.entries(COMMANDS)) platform.register(cmd, { desc: DESC[cmd] + ' (nur Raum-Admins)', when: () => !!core.homeId(), run: (t, c) => command(action, t, c) });

    // ---------------- AutoMod und gesehene Personen ----------------
    const flood = new Map();
    function see(key, u) {
        if (!key.startsWith('telegram:') || !core.homeId() || u.bot) return;
        const x = d(), r = x.members[key] = x.members[key] || {}, old = r[u.id];
        if (old && now() - old.last < 3600000) return;
        if (!old && Object.keys(r).length >= MAX_SEEN) return;
        if (!old && !Object.keys(r).length && Object.keys(x.members).length > MAX_SEEN_ROOMS) { delete x.members[key]; return; }
        r[u.id] = { name: clean(u.name, 40), username: clean(u.username, 64), last: now() }; save();
    }
    // Nach dem ersten Eingreifen gegen eine Flut: weitere Nachrichten nur noch gesammelt löschen, nichts erneut protokollieren
    const burst = new Map(), batches = new Map();
    function sweep(key, c, id) {
        let b = batches.get(key);
        if (!b) {
            batches.set(key, b = { c, ids: [] });
            setTimeout(async () => {
                batches.delete(key);
                try { if (b.c.plat === 'telegram') while (b.ids.length) await b.c.a.removeMany(b.c.room, b.ids.splice(0, 100)); else for (const x of b.ids) await b.c.a.remove(b.c.room, x); }
                catch (e) { log('AutoMod:', e.message); }
            }, core.batchMs || 300);
        }
        b.ids.push(id);
    }
    /** eine eingegangene Nachricht; true = gelöscht. m = { id, user, text, html? (Funktion), links, edited, anonymous, channel, approved (Versprechen) } */
    async function message(key, m) {
        if (m.anonymous) return false;
        if (!m.channel) Promise.resolve(m.approved).then(ok => { if (ok) see(key, m.user); }).catch(() => {});   // nicht abwarten: eine langsame Webseite darf andere Gruppen nicht aufhalten
        const a = cfg(key);
        if (!a.on || !core.active()) return false;
        const k = key + '|' + m.user.id;
        if (a.flood && !m.edited && burst.has(k)) {
            const s = burst.get(k);
            if (s.until > now()) { s.until = now() + FLOOD_MS; sweep(key, s.c, m.id); return true; }
            burst.delete(k);
        }
        let why = '';
        if (m.channel) why = 'fremder Kanal als Absender';
        else {
            const text = fold(m.text) + (m.html ? '\n' + fold(m.html()) : '');
            if (wordHit(a.words.map(fold).filter(w => text.includes(w)), text)) why = 'verbotenes Wort';   // Vorauswahl: hält auch lange Nachrichten schnell
            else if (a.links && linkHit(text, m.links, a.domains)) why = 'Link';
            if (a.flood && !m.edited) {
                const list = (flood.get(k) || []).filter(t => now() - t < FLOOD_MS); list.push(now()); flood.set(k, list);
                if (flood.size > 2000) for (const [x, v] of flood) if (now() - v[v.length - 1] > FLOOD_MS) flood.delete(x);
                if (!why && list.length >= FLOOD_N) why = 'Flut';
            }
        }
        if (!why) return false;
        try {
            const c = await ready(key);
            if (m.channel) {   // fremder Kanal: nur löschen (der verknüpfte Kanal der Gruppe ist ausgenommen)
                if (String(c.room.linked_chat_id || '') === m.user.id || !(await c.a.self(c.room)).delete) return false;
                await c.a.remove(c.room, m.id); record(key, 'delete', m.user.id, m.user.name, 'AutoMod', why); return true;
            }
            const t = await look(c, m.user.id);
            if (t.isBot || t.protected) return false;
            if (!t.bot.delete) { log('AutoMod: dem Bot fehlt das Recht zum Löschen'); return false; }
            await c.a.remove(c.room, m.id);
            if (why === 'Flut') { if (burst.size > 2000) burst.clear(); burst.set(k, { until: now() + FLOOD_MS, c }); }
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
        return { log: (x.modlog[key] || []).filter(e => e && e.at > now() - KEEP).map(e => Object.assign({ label: ACTIONS[e.action] || e.action }, e)),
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
        x.unmutes = x.unmutes.filter(u => u && typeof u.key === 'string' && typeof u.user === 'string');
        for (const u of x.unmutes.filter(y => y.at <= now() && !(y.next > now()))) {
            try {
                if (u.tg) { forget(u); continue; }   // Telegram hebt selbst auf
                await locked(u.key, async () => {
                    if (!d().unmutes.includes(u)) return;
                    const c = await ready(u.key);   // Raum (noch) nicht erreichbar → Vermerk bleibt, später erneut
                    const s = await levelNow(c, u.user);
                    if (s.cur === u.set) { await c.a.setLevel(c.room, u.user, u.prev, still(c, u.user, u.set)); record(u.key, 'unmute', u.user, u.user, 'Zeit abgelaufen', ''); }
                    forget(u);
                });
            } catch (e) {   // z. B. Recht entzogen: mit wachsendem Abstand erneut (30 s … 6 h), nicht alle 15 s
                u.tries = (u.tries || 0) + 1; u.next = now() + Math.min(15000 * 2 ** u.tries, 6 * 3600000); save();
                log('Stumm aufheben wartet (Versuch ' + u.tries + '):', e.message);
            }
        }
        let n = 0;
        const cut = now() - KEEP;
        const young = l => (Array.isArray(l) ? l.filter(e => e && e.at > cut) : []);
        for (const [k, l] of Object.entries(x.modlog)) { const f = young(l); if (f.length !== (l || []).length) { n++; if (f.length) x.modlog[k] = f; else delete x.modlog[k]; } }
        for (const [k, r] of Object.entries(x.warns)) { for (const [uid, l] of Object.entries(r || {})) { const f = young(l); if (f.length !== (l || []).length) { n++; if (f.length) r[uid] = f; else delete r[uid]; } } if (!r || !Object.keys(r).length) delete x.warns[k]; }
        for (const [k, r] of Object.entries(x.members)) { for (const [uid, m] of Object.entries(r || {})) if (!m || !(m.last > cut)) { delete r[uid]; n++; } if (!r || !Object.keys(r).length) delete x.members[k]; }
        if (n) save();
    }
    /** Verbindung wieder da: Wartezeiten zurücksetzen */
    function online() { for (const u of d().unmutes) if (u && u.next) { delete u.next; delete u.tries; } save(); }
    /** Raum endgültig gelöscht */
    function purge(key) { const x = d(); delete x.modlog[key]; delete x.warns[key]; delete x.members[key]; x.unmutes = x.unmutes.filter(u => u.key !== key); }
    /** Gruppe wurde umgewandelt (neue ID) */
    function move(from, to) {
        const x = d();
        if (from === to) return;
        // zusammenführen: unter der neuen ID kann schon etwas stehen
        if (x.modlog[from]) { x.modlog[to] = (x.modlog[to] || []).concat(x.modlog[from]).sort((a, b) => b.at - a.at).slice(0, MAX_LOG); delete x.modlog[from]; }
        if (x.warns[from]) {
            const t = x.warns[to] = x.warns[to] || {};
            for (const [uid, l] of Object.entries(x.warns[from])) t[uid] = (t[uid] || []).concat(l || []).sort((a, b) => a.at - b.at).slice(-MAX_WARNS);
            delete x.warns[from];
        }
        if (x.members[from]) {
            const t = x.members[to] = x.members[to] || {};
            for (const [uid, m] of Object.entries(x.members[from])) if (!t[uid] || !(t[uid].last > (m && m.last))) t[uid] = m;
            delete x.members[from];
        }
        for (const u of x.unmutes) if (u.key === from) u.key = to;
    }
    /** Selbstauskunft/-löschung (meinedaten): „zuletzt gesehen“ ist löschbar, Verwarnungen verfallen nach 90 Tagen */
    function personal(key, uid, erase) {
        const x = d(), seen = !!(x.members[key] || {})[uid];
        if (erase && seen) { delete x.members[key][uid]; save(); }
        const about = history(key).log.filter(e => e.target === uid).map(e => ({ at: e.at, label: e.label, reason: e.reason }));
        return { seen, warns: warnsOf(key, uid).length, about };
    }
    /** Gruppe nicht (mehr) freigegeben: gesehene Personen sofort weg */
    const unsee = key => { const x = d(); if (x.members[key]) { delete x.members[key]; save(); } };

    return { act, message, rights, members, history, setAutomod, automod: cfg, tick, purge, move, personal, unsee, online, ready, locked };
}

module.exports = { create, NEEDS, linkHit };
