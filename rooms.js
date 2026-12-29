'use strict';
/*
 * Verwaltung der GhostChat-Räume und Telegram-Gruppen aus dem Dashboard – nur im Server der Besitzerin (Heim-Server) und nur für sie
 * (OWNER_ID). Hier liegen: gemerkte Telegram-Gruppen, Einstellungen je Raum (Begrüßung, automatische Posts), geplante Nachrichten,
 * Erinnerungen (/erinnere auf beiden Plattformen) und ein Protokoll ohne Nachrichtentexte. Datei data/rooms.json, atomar geschrieben.
 * Gesendet wird ausschließlich über die Verwaltungs-Schnittstellen von telegram.js und matrix.js; dort stehen die Prüfungen
 * (Freigabe der Webseite, 🔞, verschlüsselt – im Zweifel nein). Hier wird nichts daran vorbei gesendet.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { render } = require('./platform');
const { parseIn } = require('./extras');
const { parseWhen } = require('./website');
const { statusStep } = require('./devfeed');
const moderation = require('./moderation');
const community = require('./community');
const struktur = require('./struktur');
const tickets = require('./tickets');
const vorlagen = require('./vorlagen');
const netsafe = require('./netsafe');

const SNOWFLAKE = /^\d{17,20}$/;
const LIMIT = { telegram: 4000, matrix: 8000 };
const KEEP_GONE = 30 * 86400000;   // Raum verlassen/entfernt: Befehle und Einstellungen so lange für einen Wiederbeitritt aufheben
const UNCLEAR = 'unklar, ob angekommen';
const MAX_CHATS = 200, MAX_SCHED = 100, MAX_TARGETS = 30, MAX_REM = 25, MAX_REM_ALL = 2000, AUDIT_DAYS = 90, DAY = 86400000;
const REPEAT = { daily: DAY, weekly: 7 * DAY, monthly: 30 * DAY };
const AUTO = ['release', 'events', 'status'];
const bad = m => { throw new Error(m); };
const str = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
/** Namen neuer Mitglieder: keine Erwähnungen, keine Formatierung */
const cleanName = n => String(n || '').replace(/\p{C}/gu, '').replace(/[@<>*`]/g, '').replace(/[.:\/\\。．｡]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'neu';   // ohne Punkte/Schrägstriche: nie ein Link
const when = at => new Date(at).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' });

function create(core) {
    const { platform, log = () => {}, file } = core;
    const tg = () => core.tg && core.tg.admin, mx = () => core.mx && core.mx.admin;
    const now = core.now || (() => Date.now());
    const env = core.env || (() => process.env);

    // Datei mit falschem Aufbau (auch gültiges JSON mit falschen Typen) darf den Bot nicht am Start hindern: je Feld Typ prüfen, sonst Vorgabe
    const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
    const SHAPE = { tpl: 'a', tickets: 'o', links: 'o', topics: 'o', chats: 'o', rooms: 'o', seen: 'o', gone: 'o', modlog: 'o', warns: 'o', members: 'o', sched: 'a', reminders: 'a', audit: 'a', unmutes: 'a', hadAdult: 'b', xp: 'o', giveaways: 'a', suggestions: 'a', marks: 'o' };
    const data = Object.fromEntries(Object.entries(SHAPE).map(([k, t]) => [k, t === 'a' ? [] : t === 'b' ? false : {}]));
    const keepCopy = why => { mainBroken = true; log('Raumdaten unlesbar, Kopie wird behalten:', why); try { const to = file + '.defekt-' + now(); fs.copyFileSync(file, to); fs.chmodSync(to, 0o600); } catch (x) { /* nichts zu kopieren */ } };
    let oldAdult = [];
    // Ticket-Zähler und Sperrliste zusätzlich in eigener Datei: sie überstehen eine beschädigte rooms.json
    const ticketFile = file ? path.join(path.dirname(file), 'rooms-tickets.json') : '';
    let mainBroken = false;
    try {
        if (file) {
            const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (!isObj(raw)) throw new Error('kein Objekt');
            let wrong = false;
            for (const [k, t] of Object.entries(SHAPE)) if (raw[k] !== undefined) { if (t === 'a' ? Array.isArray(raw[k]) : t === 'b' ? typeof raw[k] === 'boolean' : isObj(raw[k])) data[k] = raw[k]; else wrong = true; }
            if (Array.isArray(raw.adultIds)) oldAdult = raw.adultIds.map(String);   // früher in derselben Datei
            data.sched = data.sched.filter(x => isObj(x) && Array.isArray(x.targets) && isObj(x.content));
            data.reminders = data.reminders.filter(r => isObj(r) && typeof r.key === 'string');
            data.audit = data.audit.filter(isObj); data.unmutes = data.unmutes.filter(isObj);
            data.giveaways = data.giveaways.filter(g => isObj(g) && typeof g.key === 'string' && isObj(g.entrants) && Array.isArray(g.drawn));
            data.suggestions = data.suggestions.filter(s => isObj(s) && typeof s.key === 'string' && Array.isArray(s.up) && Array.isArray(s.down));
            for (const [k, r] of Object.entries(data.rooms)) if (!isObj(r) || !isObj(r.welcome) || !isObj(r.auto)) delete data.rooms[k];
            for (const k of ['modlog', 'warns', 'members']) for (const [key, v] of Object.entries(data[k])) if (k === 'modlog' ? !Array.isArray(v) : !isObj(v)) delete data[k][key];
            if (wrong) keepCopy('falscher Aufbau');
        }
    } catch (e) { if (e.code !== 'ENOENT') keepCopy(e.message); }

    let ticketSaved = '';
    try {
        const b = ticketFile && JSON.parse(fs.readFileSync(ticketFile, 'utf8'));
        if (b && isObj(b.blocked)) {
            const t = isObj(data.tickets) ? data.tickets : (data.tickets = {});
            const lost = mainBroken || !isObj(t.blocked);
            t.seq = Math.max(Number(t.seq) || 0, Number(b.seq) || 0);
            if (lost) t.blocked = Object.assign({}, b.blocked, t.blocked);
        }
    } catch (e) { if (e.code !== 'ENOENT') log('Ticket-Sicherung unlesbar (rooms-tickets.json):', e.message); }
    /** atomar und nur für den Bot lesbar (auch wenn eine alte .tmp mit anderen Rechten herumliegt) */
    const writePrivate = (to, text) => { fs.writeFileSync(to + '.tmp', text, { mode: 0o600 }); fs.chmodSync(to + '.tmp', 0o600); fs.renameSync(to + '.tmp', to); };

    // 18+-Merkliste (nur Chat-IDs) in eigener kleiner Datei. Ist sie beschädigt: im Zweifel nein – keine Telegram-Gruppe zeigen oder bedienen.
    const adultFile = file ? path.join(path.dirname(file), 'rooms-adult.json') : '';
    const adultIds = new Set();
    let adultBroken = false;
    try {
        if (adultFile) {
            const l = JSON.parse(fs.readFileSync(adultFile, 'utf8'));
            if (!Array.isArray(l) || l.some(x => typeof x !== 'string')) throw new Error('falscher Aufbau');
            for (const id of l) adultIds.add(id);
        }
    } catch (e) {   // fehlt sie, obwohl es sie schon gab, ist das wie beschädigt
        if (e.code !== 'ENOENT' || data.hadAdult) { adultBroken = true; log('18+-Merkliste beschädigt oder verschwunden (rooms-adult.json) – Telegram-Gruppen werden nicht gezeigt, bitte reparieren:', e.message); }
    }
    const writeAdult = () => { if (!adultFile || adultBroken) return; try { fs.mkdirSync(path.dirname(adultFile), { recursive: true }); writePrivate(adultFile, JSON.stringify([...adultIds])); if (!data.hadAdult) { data.hadAdult = true; save(); } } catch (e) { log('18+-Merkliste nicht speicherbar:', e.message); } };
    if (oldAdult.length) { for (const id of oldAdult) adultIds.add(id); writeAdult(); }
    /** Sicherungskopien unlesbarer Dateien enthalten Personendaten: nach 30 Tagen weg */
    function cleanBroken() {
        if (!file) return;
        try { for (const f of fs.readdirSync(path.dirname(file))) { const m = f.startsWith(path.basename(file) + '.defekt-') && /-(\d{10,})$/.exec(f); if (m && now() - Number(m[1]) > 30 * DAY) fs.unlinkSync(path.join(path.dirname(file), f)); } } catch (e) { /* Ordner noch nicht da */ }
    }
    let timer = null;
    const flush = () => {
        clearTimeout(timer); timer = null;
        if (!file) return;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const tk = data.tickets, copy = tk && (tk.seq || Object.keys(tk.blocked || {}).length || ticketSaved) ? JSON.stringify({ seq: tk.seq || 0, blocked: tk.blocked || {} }) : '';
            if (copy && copy !== ticketSaved) { try { writePrivate(ticketFile, copy); ticketSaved = copy; } catch (e) { log('Ticket-Sicherung nicht speicherbar:', e.message); } }
            writePrivate(file, JSON.stringify(data));
        } catch (e) { log('Raumdaten nicht speicherbar:', e.message); }
    };
    const save = () => { if (timer) return; timer = setTimeout(flush, 1000); if (timer.unref) timer.unref(); };
    data.reminders = data.reminders.filter(r => !r.busy);   // beim Absturz unterwegs: unklar, nie wiederholen
    for (const id of adultIds) delete data.chats[id];
    if (adultIds.size && !adultBroken) data.hadAdult = true;

    // ---------------- Wer und wo ----------------
    /** Heim-Server nur über HOME_GUILD_ID (bewusst kein Rückgriff auf andere Einstellungen). Ungültig/leer → nirgends */
    function homeId() { const id = str(env().HOME_GUILD_ID, 40); return SNOWFLAKE.test(id) ? id : ''; }
    function allowed(userId, gid) {
        const owner = str(env().OWNER_ID, 40);
        return SNOWFLAKE.test(owner) && !!homeId() && String(gid) === homeId() && String(userId) === owner;
    }
    /** automatische Posts, Begrüßung und Geplantes laufen nur, solange der Bot auf dem Heim-Server ist */
    const active = () => !!homeId() && core.botGuilds().includes(homeId());
    platform.setGate(() => !!homeId());

    function audit(who, what, key) {   // nie Raumtitel speichern – nur den Schlüssel; der Titel wird erst beim Anzeigen geprüft nachgeschlagen
        data.audit.unshift({ at: now(), who: str(who, 40), what: str(what, 200), key: key || undefined });
        data.audit = data.audit.filter(a => a.at > now() - AUDIT_DAYS * DAY).slice(0, 200);
        log('Dashboard', who, 'Plattformen:', what); save();
    }
    const roomCfg = key => data.rooms[key] || { welcome: { on: false, text: '' }, auto: { release: false, events: false, status: false, rss: [] } };
    const roomW = key => (data.rooms[key] = data.rooms[key] || { welcome: { on: false, text: '' }, auto: { release: false, events: false, status: false, rss: [] } });

    // ---------------- Meldungen der Plattformen ----------------
    /** Raum aus Plänen, Fehlern und Protokollbezug nehmen; secret (18+): auch die Protokollzeilen selbst */
    function dropTargets(key, secret) {
        delete data.seen[key]; cache.delete(key);
        for (const x of data.sched) {
            x.targets = x.targets.filter(t => t !== key); x.errors = (x.errors || []).filter(e => e.key !== key);
            if (x.left) x.left = x.left.filter(t => t !== key);
        }
        for (let i = data.sched.length - 1; i >= 0; i--) if (!data.sched[i].targets.length && !data.sched[i].errors.length && !running.has(data.sched[i].id)) data.sched.splice(i, 1);
        if (secret) data.audit = data.audit.filter(a => a.key !== key); else for (const a of data.audit) if (a.key === key) delete a.key;
        save();
    }
    /** endgültig: Einstellungen, eigene Befehle und Erinnerungen eines Raums */
    function purge(key) {
        delete data.rooms[key]; delete data.gone[key]; delete data.seen[key]; delete data.links[key]; delete data.topics[key];
        data.reminders = data.reminders.filter(r => r.key !== key);
        mod.purge(key); com.purge(key); tic.purge(key); platform.admin.forget(key); save();
    }
    const back = key => { if (data.gone[key]) { delete data.gone[key]; save(); } };
    const hooks = plat => ({
        wanted: () => !!homeId(),
        async message(id, m) {
            const gone = await mod.message(plat + ':' + id, m);
            if (!gone) com.message(plat + ':' + id, m).catch(e => log('Level:', e.message));
            return gone;
        },
        callback: (id, q) => com.callback(plat + ':' + id, q),
        reaction: (id, r) => com.reaction(plat + ':' + id, r),
        unreact: (id, event, by) => com.unreact(plat + ':' + id, event, by),
        online: () => mod.online(),
        /** die Webseite lehnt die Gruppe ab: Gemerktes sofort weg */
        refused(id) { const key = plat + ':' + id; tic.purge(key); if (plat === 'telegram') delete data.chats[id]; delete data.seen[key]; mod.unsee(key); com.purge(key); cache.delete(key); save(); },
        /** Bot ist (wieder) im Raum */
        here(id) { back(plat + ':' + id); },
        seen(c) {
            back(plat + ':' + (plat === 'telegram' ? c.id : c));
            if (!homeId()) return;   // ohne Heim-Server wird nichts gemerkt
            const id = String(plat === 'telegram' ? c.id : c);
            if (plat === 'telegram') {
                if (!data.chats[id] && Object.keys(data.chats).length >= MAX_CHATS) return;
                data.chats[id] = { id, type: c.type, title: str(c.title, 128), username: str(c.username, 64) };
            }
            data.seen[plat + ':' + id] = now(); save();
        },
        // Tickets
        ticket: (...a) => (plat === 'telegram' ? tic.telegramMessage(...a) : tic.matrixMessage(...a)),
        /** gesperrt, 18+ oder verschlüsselt: Ticket-Einstellung gleich mit löschen */
        locked: id => { if (plat === 'matrix') tic.purge('matrix:' + id); save(); },
        parted: (id, user, at) => { if (plat === 'matrix') tic.events.parted(id, user, at).catch(e => log('Ticket:', e.message)); },
        activity: id => { if (plat === 'matrix') tic.events.activity(id); },
        /** Forum-Thema gesehen (Name, geschlossen, benutzt) */
        topic(id, t) {
            const key = plat + ':' + id;
            if (!homeId() || !data.chats[id]) return;
            const patch = Object.assign({}, t); delete patch.id; if (patch.name === undefined) delete patch.name; else patch.name = str(patch.name, 128);
            str_.remember(key, t.id, patch);
        },
        /** aus der Oberfläche nehmen (18+) – Befehle und Erinnerungen der Gruppe bleiben */
        hide(id) { if (plat === 'telegram') { delete data.chats[id]; tic.events.hidden(String(id)); } tic.purge(plat + ':' + id); delete data.links[plat + ':' + id]; delete data.topics[plat + ':' + id]; delete data.rooms[plat + ':' + id]; mod.purge(plat + ':' + id); com.purge(plat + ':' + id); dropTargets(plat + ':' + id, true); },
        mark(id) { if (!adultIds.has(String(id))) { adultIds.add(String(id)); delete data.chats[id]; writeAdult(); save(); } },
        isAdult: id => adultIds.has(String(id)),
        /** Gruppe wurde zur Supergruppe (neue ID): Befehle, Einstellungen, Erinnerungen und Pläne mitnehmen */
        moved(from, to) {
            const a = plat + ':' + from, b = plat + ':' + to;
            platform.admin.move(a, b); mod.move(a, b); com.move(a, b);
            if (plat === 'telegram') tic.events.moved(String(from), String(to));
            for (const m of [data.rooms, data.topics]) if (m[a]) { m[b] = m[a]; delete m[a]; }
            delete data.links[a];   // Links gehören zur alten Gruppe
            for (const r of data.reminders) if (r.key === a) r.key = b;
            for (const x of data.sched) { x.targets = x.targets.map(t => (t === a ? b : t)); if (x.left) x.left = x.left.map(t => (t === a ? b : t)); for (const e of x.errors || []) if (e.key === a) e.key = b; }
            for (const e of data.audit) if (e.key === a) e.key = b;
            delete data.chats[from]; delete data.seen[a]; cache.delete(a); save();
        },
        /** Bot ist nicht mehr drin: Raum verschwindet, Befehle/Einstellungen bleiben 30 Tage (versehentlicher Rauswurf) */
        gone(id) {
            const key = plat + ':' + id;
            if (plat === 'matrix') tic.events.gone(id);
            if (plat === 'telegram') delete data.chats[id];
            // ohne Heim-Server und ohne früher Gemerktes: nichts vormerken – eigene Befehle bleiben dann wie bisher erhalten
            if (homeId() || data.rooms[key] || (data.members || {})[key] || (data.modlog || {})[key] || (data.warns || {})[key]) data.gone[key] = data.gone[key] || now();
            dropTargets(key);
        },
        joined(id, users) {
            const key = plat + ':' + id;
            if (!active() || !roomCfg(key).welcome.on) return;
            const w = welcomes.get(key) || { names: [], last: 0 };
            for (const u of users) if (w.names.length < 200) w.names.push(cleanName(u.name));
            welcomes.set(key, w);
        },
    });
    const welcomes = new Map();
    const mod = moderation.create({ platform, data: () => data, save, flush, now, log, homeId, active, roomCfg, roomW, batchMs: core.batchMs, blocked: plat => plat === 'telegram' && adultBroken,
        adapters: plat => (plat === 'telegram' ? tg() : mx()) });
    const com = community.create({ platform, data: () => data, save, flush, now, log, homeId, active, roomCfg, roomW, sources: core.sources || {},
        adapters: plat => (plat === 'telegram' ? tg() : mx()), deliver: (key, c) => deliver(key, c), redrawMs: core.redrawMs, drawWaitMs: core.drawWaitMs,
        ref: key => { const t = split(key); return t.plat === 'telegram' ? (adultBroken ? null : data.chats[t.id]) : t.id; } });
    // Etappe 4: Kanäle & Rollen, Tickets, Emotes und Vorlagen
    const str_ = struktur.create({ data: () => data, save, flush, now, log, sleep: core.sleep, audit: (...a) => audit(...a), mod, need: key => need(key),
        adapters: plat => (plat === 'telegram' ? tg() : mx()), ticketTopics: key => tic.topics(key) });
    const tic = tickets.create({ platform, data: () => data, save, flush, now, log, homeId, active, mod, str: str_, audit: (...a) => audit(...a),
        adapters: plat => (plat === 'telegram' ? tg() : mx()), ref: id => (adultBroken ? null : data.chats[id]) });
    const tpl = vorlagen.create({ data: () => data, save, flush, now, log, sleep: core.sleep, audit: (...a) => audit(...a), homeId, active, mod, str: str_, need: key => need(key),
        adapters: plat => (plat === 'telegram' ? tg() : mx()), ticketTopics: key => tic.topics(key) });
    const MODS = [str_, tic, tpl];
    if (tg()) tg().bind(hooks('telegram'));
    if (mx()) mx().bind(hooks('matrix'));

    // ---------------- Räume ----------------
    const split = key => { const m = /^(telegram|matrix):(.{1,255})$/.exec(String(key || '')); return m ? { plat: m[1], id: m[2], key: m[0] } : bad('Unbekannter Raum.'); };
    const cache = new Map();
    /** frischer Stand eines Raums oder null (nicht sichtbar: unbekannt, nicht freigegeben, 🔞, verschlüsselt) */
    async function info(key, fresh) {
        const t = split(key), c = cache.get(key);
        if (!fresh && c && c.until > now()) return c.v;
        let v = null;
        const a = t.plat === 'telegram' ? tg() : mx();
        if (a && (t.plat !== 'telegram' || (data.chats[t.id] && !adultBroken))) v = await a.info(t.plat === 'telegram' ? data.chats[t.id] : t.id);
        if (v && t.plat === 'telegram' && data.chats[t.id]) { Object.assign(data.chats[t.id], { title: str(v.title, 128), username: str(v.username, 64), type: v.type }); save(); }
        if (v) {
            back(key);
            const warn = [];
            if (!v.admin) warn.push(t.plat === 'telegram' ? 'Bot ist kein Admin der Gruppe' : 'Bot ist kein Moderator des Raums (Machtstufe unter 50)');
            if (t.plat === 'telegram' && v.admin && !v.rights.delete) warn.push('Recht „Nachrichten löschen“ fehlt');
            if (t.plat === 'telegram' && v.admin && !v.rights.restrict) warn.push('Recht „Mitglieder sperren“ fehlt');
            if (t.plat === 'matrix' && v.rights.send === false) warn.push('Bot darf in diesem Raum nicht schreiben');
            v = { key, platform: t.plat, title: v.title, kind: t.plat === 'telegram' ? (v.forum ? 'Forum-Gruppe' : v.type === 'supergroup' ? 'Supergruppe' : 'Gruppe') : v.space ? 'Space' : 'Raum', members: v.members, admin: !!v.admin, warnings: warn, last: data.seen[key] || 0 };
        }
        cache.set(key, { v, until: now() + (v ? 60000 : 15000) });
        return v;
    }
    const need = async key => (await info(key, true)) || bad('Unbekannter Raum.');
    async function rooms() {
        const out = { telegram: [], matrix: [] };
        for (const id of Object.keys(data.chats)) { const v = await info('telegram:' + id); if (v) out.telegram.push(v); }
        for (const id of mx() ? await mx().list() : []) { const v = await info('matrix:' + id); if (v) out.matrix.push(v); }
        for (const l of Object.values(out)) l.sort((a, b) => a.title.localeCompare(b.title, 'de'));
        return out;
    }

    // ---------------- Senden ----------------
    function content(b) {
        if (b.kind === 'poll') {
            const question = str(b.question, 301), options = (Array.isArray(b.options) ? b.options : []).map(o => str(o, 101)).filter(Boolean);
            if (!question || question.length > 300) bad('Die Frage braucht 1 bis 300 Zeichen.');
            if (options.length < 2 || options.length > 10 || options.some(o => o.length > 100)) bad('2 bis 10 Antworten mit je höchstens 100 Zeichen.');
            return { kind: 'poll', question, options, multi: !!b.multi, anonymous: !!b.anonymous };
        }
        const text = String(b.text || '').trim();
        if (!text) bad('Die Nachricht ist leer.');
        return { kind: 'msg', text };
    }
    const fits = (plat, c) => (c.kind === 'msg' && Math.max(c.text.length, render({ content: c.text }, 1e6).text.length) > LIMIT[plat] ? bad('Zu lang: höchstens ' + LIMIT[plat] + ' Zeichen für ' + (plat === 'telegram' ? 'Telegram' : 'GhostChat') + '.') : true);
    /** an einen Raum; Ergebnis { ok, error } – alle Prüfungen stecken in der Schnittstelle der Plattform */
    async function deliver(key, c) {
        try {
            const t = split(key), a = t.plat === 'telegram' ? tg() : mx(), ref = t.plat === 'telegram' ? data.chats[t.id] : t.id;
            if (!a || !ref || (t.plat === 'telegram' && adultBroken)) return { ok: false, error: 'Unbekannter Raum' };
            fits(t.plat, c);
            return c.kind === 'poll' ? await a.poll(ref, c) : await a.send(ref, render({ content: c.text }, LIMIT[t.plat]));
        } catch (e) { return { ok: false, error: e.message }; }
    }
    /** Nachricht/Umfrage an ausgewählte Ziele, jetzt oder geplant; discord = Funktion für Discord-Kanäle (mit den Discord-Rechten der Person) */
    async function post(b, who, discord) {
        const targets = [...new Set((Array.isArray(b.targets) ? b.targets : []).map(String))];
        if (!targets.length) bad('Kein Ziel gewählt.');
        if (targets.length > MAX_TARGETS) bad('Höchstens ' + MAX_TARGETS + ' Ziele auf einmal.');
        if (targets.length > 1 && b.confirm !== true) bad('Bitte die Liste der Ziele bestätigen.');
        const c = content(b), at = b.at ? Number(b.at) || Date.parse(b.at) || 0 : 0;
        if (b.at && at < now() - 60000) bad('Bitte einen Zeitpunkt in der Zukunft wählen.');
        const repeat = REPEAT[b.repeat] ? b.repeat : 'none';
        const results = [], later = [], titles = {};
        // Grenzen je Plattform vorher melden, bevor irgendetwas gesendet wird
        if (c.kind === 'poll' && targets.some(t => t.startsWith('discord:')) && c.options.some(o => o.length > 55)) bad('Discord erlaubt höchstens 55 Zeichen je Antwort.');
        for (const key of targets) {
            if (key.startsWith('discord:')) {
                if (!discord) { results.push({ key, ok: false, error: 'Nicht verfügbar' }); continue; }
                try { await discord(key.slice(8), c, at, repeat); results.push({ key, ok: true, planned: !!at }); } catch (e) { results.push({ key, ok: false, error: e.message.replace(/^Discord \S+ \S+: /, '') }); }
                continue;
            }
            const v = await info(key, true).catch(() => null);
            if (!v) { results.push({ key, ok: false, error: 'Unbekannter Raum' }); continue; }
            titles[key] = v.title;
            try { fits(v.platform, c); } catch (e) { results.push({ key, ok: false, error: e.message }); continue; }
            if (at) { later.push(key); results.push({ key, ok: true, planned: true }); continue; }
            const r = await deliver(key, c);
            results.push(Object.assign({ key }, r, r.unclear ? { error: UNCLEAR } : {}));
        }
        if (later.length) {
            if (data.sched.length >= MAX_SCHED) bad('Maximal ' + MAX_SCHED + ' geplante Nachrichten.');
            data.sched.push({ id: crypto.randomBytes(6).toString('hex'), targets: later, content: c, at, repeat, paused: false, errors: [], left: null, busy: null });
            data.sched.sort((x, y) => x.at - y.at);
        }
        const good = results.filter(r => r.ok).length;
        audit(who, (c.kind === 'poll' ? 'Umfrage' : 'Nachricht') + (at ? ' geplant' : ' gesendet') + ': ' + good + ' von ' + results.length + ' Zielen');
        return { results: results.map(r => Object.assign({ title: titles[r.key] || '' }, r)) };
    }
    const running = new Set();   // Einträge, die gerade senden (Doppelklick, Takt)
    const dropSched = x => { const i = data.sched.indexOf(x); if (i >= 0) data.sched.splice(i, 1); };
    /**
     * je Ziel: „in Arbeit“ sofort speichern, senden, streichen – so wird nichts doppelt gesendet. „done“ schließt den Eintrag ab,
     * solange er noch gesperrt ist (kein Zwischenraum für einen zweiten Aufruf). → Kopie der Fehler, oder null wenn er gerade sendet
     */
    async function runSched(x, done) {
        if (running.has(x.id)) return null;
        running.add(x.id);
        try {
            if (!x.left) { x.left = x.targets.slice(); x.errors = []; }
            while (x.left.length) {
                const key = x.left[0];
                x.busy = key; flush();
                const r = await deliver(key, x.content);
                x.left = x.left.filter(k => k !== key); x.busy = null;
                if (!r.ok && x.targets.includes(key)) x.errors.push(r.unclear ? { key, error: UNCLEAR, unclear: true } : { key, error: str(r.error, 200) });   // inzwischen entfernt (18+, verlassen): keine Spur
                flush();
            }
            x.left = null;
            const errors = x.errors.slice();
            done(x); flush();
            return errors;
        } finally { running.delete(x.id); }
    }
    const advance = x => { if (x.repeat !== 'none') while (x.at <= now()) x.at += REPEAT[x.repeat]; };
    /** einmalig: ohne Fehler weg; sonst pausiert, mit nur den sicher fehlgeschlagenen Zielen (nie die unklaren) */
    function finish(x) {
        if (x.repeat !== 'none') return;
        if (!x.errors.length) return dropSched(x);
        x.targets = x.errors.filter(e => !e.unclear).map(e => e.key); x.paused = true;
    }
    // Beim Start: was beim Absturz gerade unterwegs war, ist unklar und wird nicht wiederholt; war es das letzte Ziel, ist der Lauf abgeschlossen
    for (const x of data.sched.slice()) {
        x.errors = Array.isArray(x.errors) ? x.errors : [];
        if (x.busy) { x.errors.push({ key: x.busy, error: UNCLEAR, unclear: true }); x.left = (x.left || []).filter(k => k !== x.busy); x.busy = null; }
        if (x.left && !x.left.length) { x.left = null; advance(x); finish(x); }
    }
    async function problems(x) {
        const out = [];
        for (const e of x.errors || []) { const v = await info(e.key).catch(() => null); if (v) out.push(v.title + ': ' + e.error); }
        return out.join(' · ').slice(0, 300);
    }

    // ---------------- Erinnerungen (/erinnere) ----------------
    const mine = ctx => data.reminders.filter(r => r.key === ctx.room && r.user === ctx.user.id).sort((a, b) => a.at - b.at);
    function parseTime(words) {
        for (const n of [2, 1]) {
            if (words.length <= n) continue;
            const t = words.slice(0, n).join(' ');
            let ms = n === 1 ? parseIn(t) : -1;
            if (ms < 0) { const at = parseWhen(t, now()); if (at > 0) ms = at - now(); }
            if (ms >= 0) return { ms, rest: words.slice(n).join(' ') };
        }
        return null;
    }
    function remind(text, ctx) {
        const p = ctx.prefix, words = String(text || '').split(/\s+/).filter(Boolean), sub = String(words[0] || 'liste').toLowerCase(), list = mine(ctx);
        if (sub === 'liste') return { content: list.length ? '⏰ Deine Erinnerungen hier:\n' + list.map((r, i) => (i + 1) + '. ' + when(r.at) + ' – ' + r.text.slice(0, 60)).join('\n') : 'Keine offenen Erinnerungen. Neu: `' + p + 'erinnere 2h Text` · löschen: `' + p + 'erinnere loeschen 1`' };
        if (sub === 'loeschen' || sub === 'löschen') {
            const r = list[Number(words[1]) - 1];
            if (!r) return { content: 'Diese Nummer gibt es nicht.' };
            data.reminders.splice(data.reminders.indexOf(r), 1); save(); return { content: '⏰ Gelöscht.' };
        }
        const t = parseTime(words);
        if (!t) return { content: '⚠ Zeit nicht verstanden – z. B. 10m, 2h, 1d12h, 18:30, morgen 9:00 oder 24.12. 18:00, danach der Text.' };
        if (t.ms < 30000 || t.ms > 366 * DAY) return { content: '⚠ Zwischen 30 Sekunden und einem Jahr, bitte.' };
        if (list.length >= MAX_REM || data.reminders.length >= MAX_REM_ALL) return { content: '⚠ Höchstens ' + MAX_REM + ' offene Erinnerungen.' };
        data.reminders.push({ key: ctx.room, user: ctx.user.id, type: ctx.private ? 'private' : 'supergroup', title: str(ctx.roomName, 128), at: now() + t.ms, text: t.rest.slice(0, 400) });
        save();
        return { content: '⏰ Ich erinnere dich hier am ' + when(now() + t.ms) + '.' };
    }
    platform.register('erinnere', { desc: 'Erinnerung in diesem Raum: 2h Text · liste · loeschen Nr.', usage: 'Zeit Text', when: () => !!homeId(), run: (t, c) => remind(t, c) });
    /** Ticket-Angaben nur in Direktnachricht (Telegram) oder im Ticket-Raum (GhostChat) */
    async function ticketData(t, c) {
        const plat = c.room.split(':')[0], erase = /^(loeschen|löschen)$/i.test(t);
        if (plat === 'telegram') return c.private ? tic.personal(plat, c.user.id, erase) : '';
        const here = tic.isRoom(c.room.slice(7)), out = here || erase ? await tic.personal(plat, c.user.id, erase) : '';
        return here ? out : '';
    }
    platform.register('meinedaten', { desc: 'Was der Bot über dich gespeichert hat (hier) – „loeschen“ entfernt es', usage: '[loeschen]', when: () => !!homeId(), run: async (t, c) => {
        const tix = await ticketData(t, c);
        const list = mine(c), erase = /^(loeschen|löschen)$/i.test(t), p = mod.personal(c.room, c.user.id, erase), q = com.personal(c.room, c.user.id, erase);
        const more = (q.has ? ', Level ' + q.level + ' (' + q.xp + ' XP)' : '') + (q.giveaways ? ', ' + q.giveaways + ' Gewinnspiel-Teilnahmen' : '') + (q.suggestions.length ? ', ' + q.suggestions.length + ' Vorschläge' : '') + (q.votes.length ? ', ' + q.votes.length + ' Stimmen' : '');
        const texts = (q.suggestions.length ? '\nDeine Vorschläge:\n' + q.suggestions.slice(-5).map(s => '• #' + s.n + ': ' + s.text.slice(0, 300)).join('\n') : '') + (q.votes.length ? '\nDeine Stimmen: ' + q.votes.slice(-20).map(v => '#' + v.n + ' ' + v.way).join(', ') : '');
        if (erase) { data.reminders = data.reminders.filter(r => !list.includes(r)); save(); return { content: 'Gelöscht: ' + list.length + ' Erinnerungen in diesem Raum' + (p.seen ? ' und „zuletzt gesehen“' : '') + (more ? ', außerdem gelöscht: ' + more.slice(2) : '') + '.' + (p.warns ? ' Verwarnungen verfallen nach 90 Tagen.' : '') + tix }; }
        return { content: 'In diesem Raum gespeichert: ' + list.length + ' offene Erinnerungen (`' + c.prefix + 'erinnere liste`), ' + p.warns + ' Verwarnungen' + (p.seen ? ', Name und „zuletzt gesehen“' : '') + more + '. Nachrichteninhalte speichert der Bot nicht, außer Vorschlägen, die du selbst einreichst.' + texts
            + (p.about.length ? '\nModerations-Protokoll über dich:\n' + p.about.slice(0, 10).map(e => '• ' + when(e.at) + ' – ' + e.label + (e.reason ? ': ' + e.reason : '')).join('\n') : '') + tix };
    } });
    async function runReminders() {
        for (const r of data.reminders.filter(x => x.at <= now())) {
            if (!homeId()) { if (now() - r.at > 3600000) { data.reminders.splice(data.reminders.indexOf(r), 1); save(); } continue; }   // ausgeschaltet: nicht senden, Frist läuft
            const t = split(r.key), a = t.plat === 'telegram' ? tg() : mx();
            let ok = false;
            r.busy = true; flush();
            try { ok = !!a && await a.deliver({ id: t.id, type: r.type, title: r.title }, render({ content: '⏰ Erinnerung: ' + r.text }), r.user); }
            catch (e) { ok = !!e.unclear; log('Erinnerung nicht zustellbar:', e.message); }   // unklar, ob angekommen: nicht wiederholen
            r.busy = false;
            if (ok || now() - r.at > 3600000) { const i = data.reminders.indexOf(r); if (i >= 0) data.reminders.splice(i, 1); save(); }   // nach einer Stunde aufgeben
        }
    }

    // ---------------- Automatische Posts ----------------
    // Stände nur im Speicher: der erste Abruf nach dem Start (oder nach dem Einschalten) merkt sich nur, gemeldet wird erst, was danach neu ist.
    let cursor = { release: null, events: null, status: {}, rss: new Map() }, lastAuto = 0;
    const wants = f => Object.keys(data.rooms).filter(k => !data.gone[k] && f(data.rooms[k].auto));
    async function broadcast(keys, text) { for (const key of keys) { const r = await deliver(key, { kind: 'msg', text }); if (!r.ok) log('Automatischer Post nicht zugestellt:', r.error); } }
    async function auto() {
        const src = core.sources || {};
        for (const what of AUTO) {
            const keys = wants(a => a[what]);
            if (!keys.length) { cursor[what] = what === 'status' ? {} : null; continue; }
            try {
                if (what === 'release') {
                    const r = await src.release();
                    if (r && r.tag && cursor.release !== null && cursor.release !== r.tag) await broadcast(keys, '🎉 Neue VRC-Nexus-Version ' + r.version + '\n' + r.url);
                    if (r && r.tag) cursor.release = r.tag;
                } else if (what === 'events') {
                    const items = ((await src.events()) || []).filter(x => x.cancelled !== true), id = x => x.title + '|' + x.start;   // abgesagte nie ankündigen
                    if (cursor.events) for (const x of items.filter(y => !cursor.events.has(id(y))).slice(0, 3)) await broadcast(keys, '📅 Neuer Termin: **' + x.title + '** – ' + when(x.start * 1000) + (x.location ? ' · ' + x.location : ''));
                    cursor.events = new Set([...(cursor.events || []), ...items.map(id)].slice(-200));
                } else {
                    for (const { svc, state } of statusStep(cursor.status, (await src.status()) || [])) await broadcast(keys, (state === 'up' ? '🟢 Wieder erreichbar: ' : state === 'degraded' ? '🟡 Eingeschränkt: ' : '🔴 Ausgefallen: ') + svc.name);
                }
            } catch (e) { log('Automatische Posts (' + what + '):', e.message); }
        }
        const urls = new Map();
        for (const key of Object.keys(data.rooms)) if (!data.gone[key]) for (const u of data.rooms[key].auto.rss || []) urls.set(u, (urls.get(u) || []).concat(key));
        for (const u of cursor.rss.keys()) if (!urls.has(u)) cursor.rss.delete(u);
        for (const [u, keys] of urls) {
            try {
                const items = (await src.rss(u)) || [], seen = cursor.rss.get(u);
                if (seen) for (const x of items.filter(y => !seen.has(y.id)).slice(0, 3).reverse()) await broadcast(keys, '📡 **' + str(x.title, 200) + '**\n' + x.link);
                cursor.rss.set(u, new Set([...items.map(x => x.id), ...(seen || [])].slice(0, 300)));
            } catch (e) { log('Automatische Posts (RSS):', e.message); }
        }
    }
    async function runWelcomes() {
        for (const [key, w] of welcomes) {
            const cfg = roomCfg(key).welcome;
            if (!cfg.on) { welcomes.delete(key); continue; }
            if (!w.names.length || now() - w.last < 60000) continue;
            const names = w.names.splice(0), list = names.slice(0, 20).join(', ') + (names.length > 20 ? ' und ' + (names.length - 20) + ' weitere' : '');
            w.last = now();
            const v = await info(key, true).catch(() => null);
            if (!v) continue;
            const text = (cfg.text || 'Willkommen {user} in **{room}**! 👋').replace(/\{random:([^}]+)\}/g, (m, l) => { const o = l.split('|'); return o[Math.floor(Math.random() * o.length)].trim(); })
                .replace(/\{(user|name|room|server|count)\}/g, (m, k) => ({ user: list, name: list, room: v.title, server: v.title, count: String(v.members || '') })[k]);
            const r = await deliver(key, { kind: 'msg', text: text.slice(0, 2000) });
            if (!r.ok) log('Begrüßung nicht zugestellt:', r.error);
        }
    }
    let busy = false;
    async function tick() {
        if (busy) return;
        busy = true;
        try {
            cleanBroken();
            const young = data.audit.filter(a => a.at > now() - AUDIT_DAYS * DAY);
            if (young.length !== data.audit.length) { data.audit = young; save(); }
            for (const [key, at] of Object.entries(data.gone)) if (now() - at > KEEP_GONE) purge(key);
            // jeder Teil einzeln abgesichert; Tickets laufen nebenher (eigene Sperre)
            tic.tick().catch(e => log('Tickets:', e.message));
            for (const [name, step] of [['Erinnerungen', runReminders], ['Moderation', mod.tick], ['Gemeinschaft', com.tick]]) {
                try { await step(); } catch (e) { log(name + ':', e.message); }
            }
            if (!active()) { cursor = { release: null, events: null, status: {}, rss: new Map() }; welcomes.clear(); return; }
            for (const x of data.sched.filter(s => !s.paused && s.at <= now())) {
                if (!data.sched.includes(x) || x.paused || x.at > now() || running.has(x.id)) continue;   // inzwischen von Hand gesendet
                if (now() - x.at > 3600000) {
                    x.errors = (x.left ? x.errors : []).concat((x.left || x.targets).map(key => ({ key, error: 'Zeitpunkt verpasst (Bot war nicht erreichbar) – nicht nachgeholt' })));
                    x.left = null; advance(x); finish(x); save();
                } else await runSched(x, y => { advance(y); finish(y); });
            }
            await runWelcomes();
            if (now() - lastAuto >= 5 * 60000) { lastAuto = now(); await auto(); }
        } finally { busy = false; }
    }

    // ---------------- Aktionen des Dashboards (Rechte prüft dashboard.js über allowed()) ----------------
    const OPS = {
        async home() {
            const l = await rooms(), st = core.status ? core.status() : {};
            const warnings = [];
            if (adultBroken) warnings.push('Telegram: die 18+-Merkliste (rooms-adult.json) ist beschädigt – Telegram-Gruppen werden bis zur Reparatur nicht gezeigt.');
            for (const [k, name] of [['discord', 'Discord'], ['matrix', 'GhostChat'], ['telegram', 'Telegram']]) if (st[k] && st[k].state !== 'verbunden') warnings.push(name + ': ' + (st[k].state === 'aus' ? 'ausgeschaltet' : 'getrennt') + (st[k].detail && k !== 'discord' ? ' – ' + String(st[k].detail).split(' · ')[0] : ''));
            for (const r of l.matrix.concat(l.telegram)) for (const w of r.warnings) warnings.push(r.title + ': ' + w);
            const state = k => (st[k] ? { state: st[k].state, detail: k === 'matrix' ? String(st[k].detail || '').split(' · ')[0] : st[k].detail || '', error: st[k].error || '' } : { state: 'aus', detail: '' });
            warnings.push(...tic.warnings());
            const titles = new Map(l.matrix.concat(l.telegram).map(r => [r.key, r.title]));
            const modlog = l.matrix.concat(l.telegram).flatMap(r => mod.history(r.key).log.slice(0, 5).map(e => Object.assign({ room: r.title }, e))).sort((a, b) => b.at - a.at).slice(0, 10);
            return { platforms: { discord: state('discord'), matrix: state('matrix'), telegram: state('telegram') }, rooms: l, warnings, modlog, adminUrl: core.adminUrl || '',
                audit: data.audit.slice(0, 15).map(a => ({ at: a.at, who: a.who, what: a.what + (titles.has(a.key) ? ' (' + titles.get(a.key) + ')' : '') })) };
        },
        async room(b) {
            const v = await need(b.key), c = roomCfg(v.key);
            return Object.assign({ room: v, welcome: c.welcome, auto: c.auto, info: platform.admin.info() }, platform.admin.get(v.key));
        },
        async members(b) { const v = await need(b.key); return Object.assign(await mod.members(v.key), { room: v }); },
        async mod_info(b) { const v = await need(b.key); return Object.assign({ room: v, rights: await mod.rights(v.key), automod: mod.automod(v.key) }, mod.history(v.key)); },
        async mod_do(b, who) {
            const v = await need(b.key);
            if (['kick', 'ban'].includes(b.action) && b.confirm !== true) bad('Bitte bestätigen.');
            const msg = await mod.act(v.key, { action: b.action, user: b.user, ms: Number(b.minutes) * 60000 || 0, reason: b.reason, by: who });
            audit(who, 'Moderation: ' + str(b.action, 10), v.key);
            return { msg };
        },
        async automod_set(b, who) { const v = await need(b.key), a = mod.setAutomod(v.key, b); audit(who, 'AutoMod ' + (a.on ? 'an' : 'aus'), v.key); return { automod: a }; },
        send: (b, who, discord) => post(Object.assign({}, b, { kind: 'msg' }), who, discord),
        poll: (b, who, discord) => post(Object.assign({}, b, { kind: 'poll' }), who, discord),
        async sched() {
            const out = [];
            for (const x of data.sched.slice()) {
                const targets = [];
                for (const key of x.targets) { const v = await info(key).catch(() => null); if (v) targets.push({ key, title: v.title }); }
                const error = await problems(x);
                if (data.sched.includes(x) && (targets.length || error)) out.push({ id: x.id, at: x.at, repeat: x.repeat, paused: x.paused, error, targets, kind: x.content.kind, text: (x.content.text || x.content.question).slice(0, 200) });
            }
            return { sched: out };
        },
        async sched_do(b, who) {
            const x = data.sched.find(y => y.id === String(b.id)) || bad('Nicht gefunden.');
            if (running.has(x.id)) bad('Wird gerade gesendet.');
            const act = String(b.act);
            if (act !== 'delete' && !x.targets.length && !x.left) bad('Nichts mehr offen: was unklar ist, wird nicht wiederholt. Eintrag bei Bedarf löschen.');
            if (act === 'delete') dropSched(x);
            else if (act === 'toggle') { x.paused = !x.paused; if (!x.paused) { x.errors = []; if (x.at < now()) x.at = now() + 60000; } }
            else if (act === 'now') {
                if (x.left && !x.left.length) x.left = null;   // ein unterbrochener Lauf wird mit dem Rest fortgesetzt, nie von vorn
                const errors = await runSched(x, finish);
                if (!errors) bad('Wird gerade gesendet.');
                const error = await problems({ errors });
                if (error) bad(error);
            } else bad('Unbekannte Aktion.');
            flush(); audit(who, 'Geplante Nachricht: ' + act);
            return {};
        },
        async cmd_set(b, who) {
            const v = await need(b.key), name = str(b.name, 40).toLowerCase().replace(/^[!/]/, '');
            const err = b.remove ? platform.admin.delCmd(v.key, name) : platform.admin.setCmd(v.key, name, b.text);
            if (err) bad(err.replace(/^⚠ /, ''));
            audit(who, 'Befehl ' + name + (b.remove ? ' gelöscht' : ' gespeichert'), v.key);
            return platform.admin.get(v.key);
        },
        async info_set(b, who) {
            const v = await need(b.key);
            if (!platform.admin.setOff(v.key, String(b.name || ''), !!b.off)) bad('Unbekannter Befehl.');
            audit(who, 'Info-Befehl ' + str(b.name, 30) + (b.off ? ' aus' : ' an'), v.key);
            return platform.admin.get(v.key);
        },
        async welcome_set(b, who) {
            const v = await need(b.key), rules = String(b.rules || ''), text = String(b.text || '');
            if (text.length > 1000 || rules.length > 2000) bad('Begrüßung höchstens 1000, Regeln höchstens 2000 Zeichen.');
            roomW(v.key).welcome = { on: !!b.on, text: text.trim() };
            if (!platform.admin.setRules(v.key, rules)) bad('Gerade können keine weiteren Räume Regeln speichern.');
            save(); audit(who, 'Begrüßung/Regeln', v.key);
            return { welcome: roomCfg(v.key).welcome, rules: platform.admin.get(v.key).rules };
        },
        async auto_set(b, who) {
            const v = await need(b.key);
            const rss = (Array.isArray(b.rss) ? b.rss : []).map(u => str(u, 500)).filter(Boolean);
            if (rss.length > 3) bad('Höchstens 3 Feeds je Raum.');
            for (const u of rss) { try { netsafe.checkUrl(u); } catch (e) { bad('Feed-Adresse nicht erlaubt: ' + e.message); } }
            roomW(v.key).auto = { release: !!b.release, events: !!b.events, status: !!b.status, rss };
            save(); audit(who, 'Automatische Posts', v.key);
            return { auto: roomCfg(v.key).auto };
        },
        async leave(b, who) {
            const v = await need(b.key), t = split(v.key);
            if (b.confirm !== true) bad('Bitte bestätigen.');
            const r = await (t.plat === 'telegram' ? tg().leave(data.chats[t.id]) : mx().leave(t.id));
            if (!r.ok) bad(r.error);
            if (b.purge === true) purge(v.key);
            cache.delete(v.key); audit(who, 'Raum verlassen' + (b.purge === true ? ' und Einstellungen gelöscht' : ''));
            return {};
        },
    };
    async function handle(b, who, discord) {
        const op = String((b && b.op) || '');
        if (Object.prototype.hasOwnProperty.call(com.OPS, op)) {   // Termine, Level, Gewinnspiele, Extras: immer nur für sichtbare Räume
            const v = await need(b.key), r = await com.OPS[op](v.key, b);
            if (/_set$|_do$|^gw_|^xp_/.test(op)) audit(who, 'Gemeinschaft: ' + op, v.key);
            return Object.assign({ room: v }, r);
        }
        for (const m of MODS) {   // Raum-Aktionen nur für sichtbare Räume; sie protokollieren selbst
            if (!Object.prototype.hasOwnProperty.call(m.OPS, op)) continue;
            const keyless = (m.keyless || []).includes(op) && !b.key, v = keyless ? null : await need(b.key);
            const r = await m.OPS[op](v ? v.key : '', b, who);
            if (v) cache.delete(v.key);
            return Object.assign(v ? { room: v } : {}, r);
        }
        if (!Object.prototype.hasOwnProperty.call(OPS, op)) bad('Unbekannte Aktion.');
        return OPS[op](b, who, discord);
    }

    cleanBroken();
    return { handle, allowed, homeId, active, tick, flush, hooks, _data: () => data, _adult: () => [...adultIds] };
}

module.exports = { create, LIMIT };
