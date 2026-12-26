'use strict';
/*
 * Gemeinschaft in GhostChat-Räumen und Telegram-Gruppen: Termine (Erinnerung, Absage), Gewinnspiele, Level/Rangliste, Vorschläge,
 * Spaß-Befehle, Entwickler-Feeds. Eingerichtet nur aus dem Dashboard des Heim-Servers (rooms.js), je Raum standardmäßig AUS.
 * Keine Rollen, keine Raum-Änderungen. Gespeichert werden nie Nachrichteninhalte – nur Zähler und was jemand ausdrücklich einreicht.
 */
const crypto = require('crypto');
const { render } = require('./platform');
const { levelOf } = require('./features');
const { BALL } = require('./extras');

const DAY = 86400000;
const XP_PAUSE = 60000, XP_KEEP = 180 * DAY, GW_KEEP = 30 * DAY, SG_KEEP = 90 * DAY;
const MAX_XP = 2000, MAX_GW = 50, MAX_ENTRANTS = 5000, MAX_SG = 100, MAX_SG_DAY = 3, REPO = /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/;
const bad = m => { throw new Error(m); };
const clean = (v, max) => String(v === undefined || v === null ? '' : v).replace(/\p{C}/gu, ' ').replace(/[@<>*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanName = v => clean(v, 40).replace(/[.:\/\\。．｡]+/g, ' ').trim() || 'jemand';   // Namen nie als Link
const when = ms => new Date(ms).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' });
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
/** nachvollziehbare Reihenfolge: jede Person nach SHA-256(Zufallszahl|Kennung) – die Zufallszahl steht erst nach dem Ende dabei */
const order = g => Object.keys(g.entrants).map(id => [sha(g.seed + '|' + id), id]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(x => x[1]);

const DEFAULTS = () => ({ events: { remind: false, minutes: 60, cancel: false }, levels: { on: false, announce: false }, fun: false, suggest: false, repos: [] });

/** core = { data(), save, flush, now, log, platform, adapters(plat), ref(key), deliver(key, content), homeId, active, roomCfg, roomW, sources } */
function create(core) {
    const { save, log = () => {}, now, platform } = core;
    const d = () => core.data();
    const parts = key => { const i = key.indexOf(':'); return { plat: key.slice(0, i), id: key.slice(i + 1) }; };
    const cfg = key => { const e = core.roomCfg(key).e3 || {}, def = DEFAULTS(); return { events: Object.assign(def.events, e.events), levels: Object.assign(def.levels, e.levels), fun: !!e.fun, suggest: !!e.suggest, repos: Array.isArray(e.repos) ? e.repos : [] }; };
    const setCfg = (key, patch) => { core.roomW(key).e3 = Object.assign(cfg(key), patch); save(); return cfg(key); };
    const say = async (key, text) => { const r = await core.deliver(key, { kind: 'msg', text }); if (!r.ok) log('Raum-Meldung nicht zugestellt:', r.error); return r; };
    const api = key => { const a = core.adapters(parts(key).plat); if (!a || !core.ref(key)) bad('Unbekannter Raum.'); return a; };

    // ---------------- Level ----------------
    const table = key => d().xp[key] || {};
    const ranking = key => Object.entries(table(key)).filter(([, u]) => u && u.xp >= 0).sort((a, b) => b[1].xp - a[1].xp).map(([id, u], i) => ({ rank: i + 1, id, name: u.name, xp: u.xp, msgs: u.msgs, level: levelOf(u.xp).level, last: u.last }));
    /** eine Nachricht (nicht gelöscht) – nur der Zähler, nie der Inhalt. m = wie bei AutoMod */
    async function message(key, m) {
        if (!cfg(key).levels.on || !core.active() || m.anonymous || m.channel || m.edited || !m.user || m.user.bot) return;
        const recent = () => { const u = table(key)[m.user.id]; return !!u && now() - u.last < XP_PAUSE; };
        if (recent() || !(await m.approved) || recent()) return;
        const t = d().xp[key] = d().xp[key] || {};
        if (!t[m.user.id] && Object.keys(t).length >= MAX_XP) return;
        const u = t[m.user.id] = t[m.user.id] || { xp: 0, msgs: 0, last: 0 }, before = levelOf(u.xp).level;
        u.xp += 15 + Math.floor(Math.random() * 11); u.msgs++; u.last = now(); u.name = cleanName(m.user.name); save();
        const after = levelOf(u.xp).level;
        if (after > before && cfg(key).levels.announce) await say(key, '🎉 ' + u.name + ' ist jetzt Level ' + after + '!');
    }
    const levelsOn = room => !!cfg(room).levels.on;
    platform.register('rang', { desc: 'Dein Level in diesem Raum', when: () => !!core.homeId(), roomOn: levelsOn, run: (t, c) => {
        const r = ranking(c.room).find(x => x.id === c.user.id);
        return { content: r ? '📈 ' + cleanName(c.user.name) + ': Level ' + r.level + ' · ' + r.xp + ' XP · Platz ' + r.rank : 'Noch keine Punkte – schreib etwas!' };
    } });
    platform.register('rangliste', { desc: 'Die aktivsten in diesem Raum', when: () => !!core.homeId(), roomOn: levelsOn, run: (t, c) => {
        const top = ranking(c.room).slice(0, 10);
        return { content: top.length ? '🏆 Rangliste\n' + top.map(x => x.rank + '. ' + x.name + ' – Level ' + x.level + ' (' + x.xp + ' XP)').join('\n') : 'Noch keine Punkte.' };
    } });

    // ---------------- Gewinnspiele ----------------
    const open = key => d().giveaways.filter(g => g.key === key && !g.done);
    const joinButtons = g => [[{ text: '🎉 Teilnehmen (' + Object.keys(g.entrants).length + ')', data: 'gw:' + g.id }]];
    async function start(key, b) {
        if (!core.active()) bad('Der Bot ist gerade nicht auf dem Heim-Server.');
        const prize = clean(b.prize, 150), winners = Math.max(1, Math.min(20, Math.round(Number(b.winners)) || 1)), minutes = Math.round(Number(b.minutes));
        if (!prize) bad('Was gibt es zu gewinnen?');
        if (!(minutes >= 1 && minutes <= 43200)) bad('Dauer: 1 Minute bis 30 Tage.');
        if (d().giveaways.length >= MAX_GW) bad('Zu viele Gewinnspiele – erst alte löschen.');
        const a = api(key), plat = parts(key).plat, g = { id: crypto.randomBytes(5).toString('hex'), key, prize, winners, end: now() + minutes * 60000, seed: crypto.randomBytes(16).toString('hex'), entrants: {}, drawn: [], done: false, msg: '' };
        const msg = render({ content: '🎁 **Gewinnspiel: ' + prize + '**\nBis ' + when(g.end) + ' · ' + winners + ' Gewinn(e)\nMitmachen: ' + (plat === 'telegram' ? 'Knopf drücken' : 'mit 🎉 reagieren oder `!teilnehmen` schreiben') + '\nPrüfzahl: ' + sha(g.seed).slice(0, 16) });
        const r = plat === 'telegram' ? await a.post(core.ref(key), msg, joinButtons(g)) : await a.send(core.ref(key), msg);
        if (!r.ok) bad(r.error);
        g.msg = r.id; d().giveaways.push(g); core.flush();
        if (plat === 'matrix' && r.id) await a.react(core.ref(key), r.id, '🎉');
        return g;
    }
    function join(g, uid, name) {
        if (!g || g.done || now() >= g.end) return 'Dieses Gewinnspiel ist vorbei.';
        if (!core.active()) return 'Gerade pausiert.';
        if (g.entrants[uid]) return 'Du bist schon dabei.';
        if (Object.keys(g.entrants).length >= MAX_ENTRANTS) return 'Das Gewinnspiel ist voll.';
        g.entrants[uid] = cleanName(name); save();
        return 'Du bist dabei. Viel Glück!';
    }
    async function draw(g) {
        const names = [], list = order(g).filter(id => !g.drawn.includes(id)).slice(0, g.winners);
        g.done = true; g.drawn.push(...list); g.round = (g.round || 0) + 1; g.endedAt = g.endedAt || now(); core.flush();   // erst merken, dann melden: nie doppelt
        for (const id of list) names.push(g.entrants[id]);
        await say(g.key, '🎁 **' + g.prize + '** – ' + (g.round > 1 ? 'neu gezogen' : 'Auslosung') + ': ' + (names.length ? names.join(', ') : 'niemand (keine weiteren Teilnehmenden)')
            + '\n' + Object.keys(g.entrants).length + ' dabei · Zufallszahl ' + g.seed + ' (Reihenfolge = SHA-256 aus „Zufallszahl|Kennung“)');
    }
    const byId = id => d().giveaways.find(g => g.id === String(id)) || bad('Gewinnspiel nicht gefunden.');
    const gwView = g => ({ id: g.id, prize: g.prize, winners: g.winners, end: g.end, done: g.done, count: Object.keys(g.entrants).length, drawn: g.drawn.map(id => g.entrants[id] || '?'), round: g.round || 0 });
    platform.register('teilnehmen', { desc: 'Beim laufenden Gewinnspiel mitmachen („zurueck“ = austreten)', when: () => !!core.homeId(), roomOn: room => open(room).length > 0, run: (t, c) => {
        const g = open(c.room).at(-1);
        if (/^zur(ü|ue)ck$/i.test(t)) { if (g.entrants[c.user.id]) { delete g.entrants[c.user.id]; save(); } return { content: 'Du bist nicht mehr dabei.' }; }
        return { content: join(g, c.user.id, c.user.name) };
    } });

    // ---------------- Vorschläge ----------------
    const votes = s => [[{ text: '👍 ' + s.up.length, data: 'sg:' + s.id + ':up' }, { text: '👎 ' + s.down.length, data: 'sg:' + s.id + ':down' }]];
    async function suggest(text, c) {
        const key = c.room, body = clean(text, 500);
        if (!body) return { content: 'So geht es: `' + c.prefix + 'vorschlag Deine Idee`' };
        const mine = d().suggestions.filter(s => s.key === key);
        if (mine.filter(s => s.user === c.user.id && now() - s.at < DAY).length >= MAX_SG_DAY) return { content: '⚠ Höchstens ' + MAX_SG_DAY + ' Vorschläge am Tag.' };
        if (mine.length >= MAX_SG) d().suggestions.splice(d().suggestions.indexOf(mine[0]), 1);
        const s = { id: crypto.randomBytes(5).toString('hex'), key, n: mine.reduce((m, x) => Math.max(m, x.n), 0) + 1, user: c.user.id, name: cleanName(c.user.name), text: body, at: now(), state: '', up: [], down: [], msg: '' };
        d().suggestions.push(s); save();
        const a = api(key), msg = render({ content: '💡 **Vorschlag #' + s.n + '** von ' + s.name + '\n' + s.text });
        const r = parts(key).plat === 'telegram' ? await a.post(core.ref(key), msg, votes(s)) : await a.send(core.ref(key), msg);
        if (!r.ok) { d().suggestions.splice(d().suggestions.indexOf(s), 1); save(); return { content: '⚠ Konnte den Vorschlag nicht posten.' }; }
        s.msg = r.id; save();
        if (parts(key).plat === 'matrix' && r.id) for (const e of ['👍', '👎']) await a.react(core.ref(key), r.id, e);
        return { content: '' };
    }
    platform.register('vorschlag', { desc: 'Vorschlag einreichen – alle stimmen ab', usage: 'Text', when: () => !!core.homeId(), roomOn: room => cfg(room).suggest, run: (t, c) => suggest(t, c) });

    // ---------------- Spaß ----------------
    const fun = (name, desc, usage, run) => platform.register(name, { desc, usage, when: () => !!core.homeId(), roomOn: room => cfg(room).fun, run });
    const pick = l => l[crypto.randomInt(l.length)];
    fun('8ball', 'Die magische Kugel antwortet', 'Frage', () => ({ content: '🎱 ' + pick(BALL) }));
    fun('auswahl', 'Der Bot entscheidet (mit Komma getrennt)', 'A, B, C', t => {
        const o = t.split(/[,;|\n]/).map(x => clean(x, 200)).filter(Boolean).slice(0, 25);
        return { content: o.length < 2 ? 'Mindestens zwei Möglichkeiten, mit Komma getrennt.' : '🎯 ' + pick(o) };
    });
    fun('zufall', 'Zufallszahl', '[von bis]', t => {
        const n = (t.match(/-?\d{1,9}/g) || []).map(Number), [a, b] = [n.length > 1 ? Math.min(n[0], n[1]) : 1, n.length > 1 ? Math.max(n[0], n[1]) : n.length ? Math.max(1, n[0]) : 100];
        return { content: '🔢 Zwischen ' + a + ' und ' + b + ': **' + crypto.randomInt(a, b + 1) + '**' };
    });

    // ---------------- Knöpfe (Telegram) und Reaktionen (GhostChat) ----------------
    async function callback(key, q) {
        const [kind, id, way] = q.data.split(':');
        if (kind === 'gw') {
            const g = d().giveaways.find(x => x.id === id && x.key === key);
            const before = g ? Object.keys(g.entrants).length : 0, text = join(g, q.user.id, q.user.name);
            if (g && Object.keys(g.entrants).length !== before) await api(key).buttons(core.ref(key), g.msg, joinButtons(g));
            return text;
        }
        const s = kind === 'sg' && d().suggestions.find(x => x.id === id && x.key === key);
        if (!s || !['up', 'down'].includes(way)) return 'Das gibt es nicht mehr.';
        if (s.state) return 'Schon entschieden.';
        const had = s[way].includes(q.user.id);
        s.up = s.up.filter(u => u !== q.user.id); s.down = s.down.filter(u => u !== q.user.id);
        if (!had && s.up.length + s.down.length < MAX_ENTRANTS) s[way].push(q.user.id);
        save();
        await api(key).buttons(core.ref(key), s.msg, votes(s));
        return had ? 'Stimme zurückgenommen.' : 'Danke für deine Stimme.';
    }
    /** GhostChat: 🎉 auf die Gewinnspiel-Nachricht = dabei; 👍/👎 zählt der Raum selbst */
    function reaction(key, r) {
        if (r.key.replace(/️/g, '') !== '🎉') return;
        const g = open(key).find(x => x.msg === r.target);
        if (g) join(g, r.user.id, r.user.name);
    }

    // ---------------- Termine ----------------
    const eventId = x => x.title + '|' + x.start;
    async function events() {
        const keys = Object.keys(d().rooms).filter(k => !d().gone[k] && (cfg(k).events.remind || cfg(k).events.cancel));
        for (const k of Object.keys(d().marks)) if (!keys.includes(k)) delete d().marks[k];
        if (!keys.length || !core.sources.events) return;
        let list;
        try { list = (await core.sources.events()) || []; } catch (e) { log('Termine:', e.message); return; }   // Quelle nicht erreichbar: nichts als abgesagt werten
        const ids = new Set(list.map(eventId)), lastStart = list.length ? Math.max(...list.map(x => x.start)) : 0, t = now() / 1000;
        for (const key of keys) {
            const c = cfg(key).events, m = d().marks[key] = d().marks[key] || { known: {}, reminded: {} };
            for (const [id, x] of Object.entries(m.known)) {
                if (x.start < t - 86400) { delete m.known[id]; delete m.reminded[id]; continue; }
                // die Quelle zeigt nur die nächsten 10: „fehlt“ heißt nur dann abgesagt, wenn er noch in diesem Fenster liegen müsste
                if (c.cancel && x.start > t && !ids.has(id) && (list.length < 10 || x.start < lastStart)) { delete m.known[id]; core.flush(); await say(key, '❌ Abgesagt oder verschoben: **' + x.title + '** – ' + when(x.start * 1000)); }
            }
            for (const x of list) {
                const id = eventId(x);
                if (x.start <= t) continue;
                m.known[id] = { title: clean(x.title, 200), start: x.start };
                if (c.remind && !m.reminded[id] && x.start - t <= c.minutes * 60) { m.reminded[id] = true; core.flush(); await say(key, '⏰ Gleich: **' + clean(x.title, 200) + '** – ' + when(x.start * 1000) + (x.location ? ' · ' + clean(x.location, 100) : '')); }
            }
        }
        save();
    }

    // ---------------- Entwickler-Feeds ----------------
    const seen = new Map();   // Repo → bekannte Release-IDs (nur im Speicher: nach dem Start wird nichts nachgeholt)
    async function feeds() {
        const repos = new Map();
        for (const k of Object.keys(d().rooms)) if (!d().gone[k]) for (const r of cfg(k).repos) repos.set(r, (repos.get(r) || []).concat(k));
        for (const r of seen.keys()) if (!repos.has(r)) seen.delete(r);
        for (const [repo, keys] of repos) {
            try {
                const list = (await core.sources.releases(repo)) || [], old = seen.get(repo);
                if (old) for (const x of list.filter(y => !old.has(y.id)).slice(0, 3).reverse()) for (const key of keys) await say(key, '🚀 **' + clean(repo.split('/')[1] + ' ' + x.name, 200) + '**\n' + x.url);
                seen.set(repo, new Set([...list.map(x => x.id), ...(old || [])].slice(0, 100)));
            } catch (e) { log('Entwickler-Feed:', e.message); }
        }
    }

    // ---------------- Takt, Fristen, Auskunft ----------------
    let lastEvents = 0, lastFeeds = 0;
    async function tick() {
        const x = d();
        let changed = false;
        for (const [k, t] of Object.entries(x.xp)) { for (const [id, u] of Object.entries(t || {})) if (!u || !(u.last > now() - XP_KEEP)) { delete t[id]; changed = true; } if (!t || !Object.keys(t).length) delete x.xp[k]; }
        const gw = x.giveaways.filter(g => g && g.entrants && !(g.done && now() - (g.endedAt || g.end) > GW_KEEP));
        const sg = x.suggestions.filter(s => s && s.at > now() - SG_KEEP);
        if (gw.length !== x.giveaways.length || sg.length !== x.suggestions.length) { x.giveaways = gw; x.suggestions = sg; changed = true; }
        if (changed) save();
        if (!core.active()) { seen.clear(); return; }
        for (const g of x.giveaways.filter(y => !y.done && y.end <= now())) await draw(g);
        if (now() - lastEvents >= 5 * 60000) { lastEvents = now(); await events(); }
        if (now() - lastFeeds >= 10 * 60000) { lastFeeds = now(); await feeds(); }
    }
    function purge(key) { const x = d(); delete x.xp[key]; delete x.marks[key]; x.giveaways = x.giveaways.filter(g => g.key !== key); x.suggestions = x.suggestions.filter(s => s.key !== key); }
    function move(from, to) {
        const x = d();
        for (const k of ['xp', 'marks']) if (x[k][from]) { x[k][to] = x[k][from]; delete x[k][from]; }
        for (const l of [x.giveaways, x.suggestions]) for (const e of l) if (e.key === from) e.key = to;
    }
    /** meinedaten: was über die Person hier gespeichert ist; erase löscht Punkte, Teilnahmen (laufend und beendet), Vorschläge und Stimmen */
    function personal(key, uid, erase) {
        const x = d(), u = table(key)[uid], gws = x.giveaways.filter(g => g.key === key && g.entrants[uid]), own = x.suggestions.filter(s => s.key === key && s.user === uid);
        const out = { xp: u ? u.xp : 0, level: u ? levelOf(u.xp).level : 0, has: !!u, giveaways: gws.length, suggestions: own.length };
        if (erase) {
            if (u) delete x.xp[key][uid];
            for (const g of gws) { delete g.entrants[uid]; g.drawn = g.drawn.filter(i => i !== uid); }
            x.suggestions = x.suggestions.filter(s => !own.includes(s));
            for (const s of x.suggestions) if (s.key === key) { s.up = s.up.filter(i => i !== uid); s.down = s.down.filter(i => i !== uid); }
            save();
        }
        return out;
    }

    // ---------------- Dashboard ----------------
    const OPS = {
        async events(key) { const list = core.sources.events ? await core.sources.events().catch(() => null) : null; return { cfg: cfg(key).events, events: list, error: list ? '' : 'Der Kalender der Webseite ist gerade nicht erreichbar.' }; },
        events_set(key, b) { return { cfg: setCfg(key, { events: { remind: !!b.remind, cancel: !!b.cancel, minutes: Math.max(10, Math.min(10080, Math.round(Number(b.minutes)) || 60)) } }).events }; },
        levels(key) { return { cfg: cfg(key).levels, ranking: ranking(key).slice(0, 100) }; },
        levels_set(key, b) { return { cfg: setCfg(key, { levels: { on: !!b.on, announce: !!b.announce } }).levels, ranking: ranking(key).slice(0, 100) }; },
        xp_reset(key, b) {
            if (b.confirm !== true) bad('Bitte bestätigen.');
            if (b.user) { if (d().xp[key]) delete d().xp[key][String(b.user)]; } else delete d().xp[key];
            save(); return { cfg: cfg(key).levels, ranking: ranking(key).slice(0, 100) };
        },
        giveaways(key) { return { giveaways: d().giveaways.filter(g => g.key === key).map(gwView).reverse() }; },
        async gw_start(key, b) { await start(key, b); return OPS.giveaways(key); },
        async gw_end(key, b) { const g = byId(b.id); if (g.key !== key || g.done) bad('Schon beendet.'); g.end = now(); await draw(g); return OPS.giveaways(key); },
        async gw_redraw(key, b) { const g = byId(b.id); if (g.key !== key || !g.done) bad('Erst nach dem Ende.'); if (order(g).every(id => g.drawn.includes(id))) bad('Alle Teilnehmenden wurden schon gezogen.'); await draw(g); return OPS.giveaways(key); },
        gw_delete(key, b) { const g = byId(b.id); if (g.key !== key) bad('Gewinnspiel nicht gefunden.'); d().giveaways.splice(d().giveaways.indexOf(g), 1); save(); return OPS.giveaways(key); },
        extras(key) { const c = cfg(key); return { fun: c.fun, suggest: c.suggest, suggestions: d().suggestions.filter(s => s.key === key).map(s => ({ id: s.id, n: s.n, name: s.name, text: s.text, state: s.state, up: s.up.length, down: s.down.length, at: s.at })).reverse() }; },
        extras_set(key, b) { setCfg(key, { fun: !!b.fun, suggest: !!b.suggest }); return OPS.extras(key); },
        async sg_do(key, b) {
            const s = d().suggestions.find(x => x.id === String(b.id) && x.key === key) || bad('Vorschlag nicht gefunden.');
            if (b.what === 'delete') d().suggestions.splice(d().suggestions.indexOf(s), 1);
            else if (['yes', 'no'].includes(b.what)) { s.state = b.what; core.flush(); await say(key, '💡 Vorschlag #' + s.n + (b.what === 'yes' ? ' angenommen ✅' : ' abgelehnt ❌') + '\n' + s.text); }
            else bad('Unbekannte Aktion.');
            save(); return OPS.extras(key);
        },
        devfeed(key) { return { repos: cfg(key).repos }; },
        devfeed_set(key, b) {
            const repos = (Array.isArray(b.repos) ? b.repos : []).map(r => String(r).trim()).filter(Boolean);
            if (repos.length > 3) bad('Höchstens 3 Repositorys je Raum.');
            for (const r of repos) if (!REPO.test(r) || r.includes('..')) bad('So geht es: besitzer/name');
            setCfg(key, { repos }); return { repos };
        },
    };

    return { message, callback, reaction, tick, purge, move, personal, OPS, _t: { events, feeds, order } };
}

module.exports = { create };
