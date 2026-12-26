'use strict';
/*
 * Plattform-Schicht für GhostChat (Matrix) und Telegram – derselbe Bot, dieselben Befehle (README „Matrix & Telegram“).
 * Kapselt die Befehlslogik ohne Discord-Objekte: nur eine feste Liste „Info/Nützlich“-Befehle (Weißliste) und die eigenen
 * Befehle je Raum/Chat. Alles Discord-Spezifische (Moderation, Server-Verwaltung, Layouts, Musik, Rollenmenüs, 🔞) ist hier
 * NICHT erreichbar: was nicht in TABLE steht, wird nie ausgeführt.
 * Die vorhandenen Befehle (bot.js HANDLERS, website.js H) liefern Discord-Nachrichten (Text + Embeds); render() macht daraus Text.
 */
const fs = require('fs');
const path = require('path');

const DAY = 86400000;
const NAME_RE = /^[a-z0-9_]{1,30}$/;       // Telegram erkennt Befehle nur mit [a-z0-9_]
const MAX_CUSTOM = 100;
const MAX_ROOMS = 2000;                  // Räume/Chats mit eigenen Befehlen insgesamt (Telegram-Direktnachrichten: jede Person ist dort „Admin“)
const RATE_MAX = 120;                    // Befehle je Minute insgesamt (alle Räume/Chats) – schützt Webseite und externe Dienste

// ---------------- Discord-Text → Klartext / HTML ----------------
function fmtDate(ts, f) {
    const d = new Date(Number(ts) * 1000);
    const o = { timeZone: 'Europe/Berlin' };
    const date = d.toLocaleDateString('de-DE', Object.assign({ day: '2-digit', month: '2-digit', year: 'numeric' }, o));
    const time = d.toLocaleTimeString('de-DE', Object.assign({ hour: '2-digit', minute: '2-digit' }, o));
    if (f === 'D' || f === 'd') return date;
    if (f === 't' || f === 'T') return time + ' Uhr';
    return date + ' ' + time + ' Uhr';
}
function rel(ts, nowMs = Date.now()) {
    const s = Math.round((Number(ts) * 1000 - nowMs) / 1000), a = Math.abs(s);
    const [n, one, many] = a < 90 ? [a, 'Sekunde', 'Sekunden'] : a < 5400 ? [Math.round(a / 60), 'Minute', 'Minuten'] : a < 129600 ? [Math.round(a / 3600), 'Stunde', 'Stunden'] : [Math.round(a / 86400), 'Tag', 'Tagen'];
    return (s >= 0 ? 'in ' : 'vor ') + n + ' ' + (n === 1 ? one : many);
}
function plainDiscord(s) {
    return String(s || '')
        .replace(/<t:(-?\d+)(?::([a-zA-Z]))?>/g, (m, ts, f) => (f === 'R' ? rel(ts) : fmtDate(ts, f)))
        .replace(/<@[!&]?\d+>/g, 'jemand').replace(/<#\d+>/g, 'Kanal').replace(/<a?:(\w+):\d+>/g, ':$1:')
        .replace(/@(everyone|here)/g, '$1');
}
/** Discord-Nachricht ({content, embeds}) → Zeilen (Markdown-Reste ** und ` bleiben für html()) */
function lines(msg) {
    const out = [];
    if (!msg) return out;
    if (msg.content) out.push(plainDiscord(msg.content));
    for (const e of msg.embeds || []) {
        if (e.title) out.push('**' + plainDiscord(e.title) + '**');
        if (e.description) out.push(plainDiscord(e.description));
        for (const f of e.fields || []) out.push('**' + plainDiscord(f.name) + '**: ' + plainDiscord(f.value).replace(/\n+/g, ' · '));
        if (e.url) out.push(String(e.url));
        if (e.image && e.image.url) out.push(String(e.image.url));
        if (e.footer && e.footer.text) out.push(plainDiscord(e.footer.text));
    }
    return out.filter(Boolean);
}
const strip = t => String(t).replace(/\*\*/g, '').replace(/~~/g, '').replace(/`/g, '');
const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = t => esc(t).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
/** → { text (Klartext), html (nur <b>, <code>, <br> bzw. \n) } */
function render(msg, max = 3800) {
    const l = lines(msg).join('\n\n').slice(0, max);
    return { text: strip(l), html: html(l) };
}

// ---------------- Befehle ----------------
const num = s => { const m = /-?\d+(?:[.,]\d+)?/.exec(String(s || '')); return m ? Number(m[0].replace(',', '.')) : NaN; };
/** Weißliste: Name → { desc, run(text, ctx) → Discord-Nachricht | { text } }; H = HANDLERS (bot.js), WH = website.js H */
function table(H, WH) {
    const it = ctx => ({ guild_id: undefined, channel_id: '0', user: { id: '0', username: ctx.user.name }, data: { name: '' } });
    return {
        status: { desc: 'Status von VRC Nexus und den GhostNode-Diensten', run: () => H.status() },
        release: { desc: 'Neueste VRC-Nexus-Version', run: () => H.release() },
        termine: { desc: 'Nächste Termine aus dem Kalender (optional Anzahl)', run: (t, c) => WH.termine(it(c), { anzahl: num(t) || 5 }) },
        countdown: { desc: 'Die nächsten Countdowns', run: (t, c) => WH.countdown(it(c)) },
        rechne: { desc: 'Taschenrechner, z. B. (12+8)*1,19', usage: 'Ausdruck', need: true, run: (t, c) => WH.rechne(it(c), { ausdruck: t }) },
        wetter: { desc: 'Wetter und Vorhersage für einen Ort', usage: 'Ort', need: true, run: (t, c) => WH.wetter(it(c), { ort: t }) },
        waehrung: { desc: 'Währung umrechnen, z. B. 100 EUR USD', usage: 'Betrag VON NACH', need: true, run: (t, c) => {
            const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*([A-Za-z]{3})\s*(?:in|nach|to|->|→)?\s*([A-Za-z]{3})\s*$/i.exec(t);
            if (!m) return { content: '💱 So geht es: `waehrung 100 EUR USD`' };
            return WH.waehrung(it(c), { betrag: Number(m[1].replace(',', '.')), von: m[2], nach: m[3] });
        } },
        // Aufenthaltsorte freigegebener VRChat-Freunde: nie in Telegram-Direktnachrichten (dort kann jede Person der Welt fragen) – nur in geprüften Räumen/Gruppen
        online: { desc: 'Welche freigegebenen VRChat-Freunde gerade im Spiel sind', group: true, run: (t, c) => WH.online(it(c)) },
        wo: { desc: 'Wo ist ein (freigegebener) VRChat-Freund?', usage: 'Name', need: true, group: true, run: (t, c) => WH.wo(it(c), { name: t }) },
        marktplatz: { desc: 'Plugins aus dem VRC-Nexus-Marktplatz', usage: '[Suche]', run: t => H.marktplatz({ suche: t }) },
        poster: { desc: 'Aktuelles Bild eines VRChat-Posters', usage: 'Name', need: true, run: t => H.poster({ name: t }) },
        puls: { desc: 'Live-Puls über HypeRate', usage: 'Device-ID', need: true, run: t => H.puls({ id: t }) },
    };
}
// Namen, die adult.js auf Telegram selbst behandelt (🔞 *** / Ampel / Safeword) – nie als eigener Befehl anlegbar
const RESERVED = new Set(['nsfw', 'ampel', 'safeword']);
const ALIAS = { hilfe: 'hilfe', help: 'hilfe', start: 'hilfe', wechselkurs: 'waehrung', währung: 'waehrung' };

function create({ H, WH, file, log = () => {}, now = () => Date.now() }) {
    const T = table(H, WH);
    const names = () => Object.keys(T).filter(n => !T[n].when || T[n].when());
    // ---- eigene Befehle je Raum/Chat (Datei, atomar geschrieben; nie 18+, nie Geheimnisse) ----
    let data = { rooms: {} };
    try { if (file) data = Object.assign({ rooms: {} }, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { /* neu */ }
    let timer = null;
    const flush = () => { if (!file) return; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); } catch (e) { log('Plattformdaten nicht speicherbar:', e.message); } };
    const save = () => { clearTimeout(timer); timer = setTimeout(flush, 1000); if (timer.unref) timer.unref(); };
    const EMPTY = Object.freeze({});
    /** eigene Befehle eines Raums lesen (legt nichts an) bzw. zum Schreiben holen (legt an, höchstens MAX_ROOMS Räume) */
    const cmds = room => (Object.prototype.hasOwnProperty.call(data.rooms, room) && data.rooms[room].cmds) || EMPTY;
    const cmdsW = room => {
        if (!Object.prototype.hasOwnProperty.call(data.rooms, room)) { if (Object.keys(data.rooms).length >= MAX_ROOMS) return null; data.rooms[room] = { cmds: {} }; }
        return data.rooms[room].cmds;
    };
    const own = (room, name) => { const c = cmds(room); return Object.prototype.hasOwnProperty.call(c, name) ? c[name] : undefined; };
    const seen = new Map();   // Abklingzeit je Person/Raum (2 s)
    let win = 0, used = 0;    // gemeinsames Minuten-Kontingent

    const roomOf = room => (Object.prototype.hasOwnProperty.call(data.rooms, room) ? data.rooms[room] : EMPTY);
    const roomW = room => (cmdsW(room) ? data.rooms[room] : null);
    // Zusätze der Raum-Verwaltung (Regeln, abgeschaltete Befehle, Befehle aus rooms.js/moderation.js) gelten nur, wenn sie eingerichtet ist
    let gate = () => true;
    const isOff = (room, name) => gate() && Array.isArray(roomOf(room).off) && roomOf(room).off.includes(name);
    const builtin = n => Object.prototype.hasOwnProperty.call(T, n) && (!T[n].when || !!T[n].when());
    const roomHas = (n, room) => builtin(n) && (!T[n].roomOn || !!T[n].roomOn(room));
    const rulesOf = room => (gate() ? roomOf(room).rules : '');
    const canon = n => { n = String(n || '').toLowerCase(); return Object.prototype.hasOwnProperty.call(ALIAS, n) ? ALIAS[n] : n; };
    /** kennt der Bot den Befehl (eingebaut oder eigener des Raums)? – steuert, ob überhaupt geantwortet/geprüft wird */
    function knows(room, name) {
        name = canon(name);
        if (name === 'hilfe' || name === 'befehl') return true;
        if (roomHas(name, room)) return !isOff(room, name);
        return typeof name === 'string' && ((name === 'regeln' && !!rulesOf(room)) || own(room, name) !== undefined);
    }

    function help(ctx) {
        const p = ctx.prefix || '!';
        const on = names().filter(n => roomHas(n, ctx.room) && !isOff(ctx.room, n));
        const l = ['**GhostBot**', ...['hilfe', ...on].map(n => '`' + p + n + (n === 'hilfe' ? '' : T[n].usage ? ' ' + T[n].usage : '') + '` – ' + (n === 'hilfe' ? 'Diese Übersicht' : T[n].desc)),
            '`' + p + 'befehl liste|neu|entfernen` – eigene Befehle dieses Raums'];
        if (rulesOf(ctx.room)) l.push('`' + p + 'regeln` – Regeln dieses Raums');
        const own = Object.keys(cmds(ctx.room)).sort();
        if (own.length) l.push('Eigene: ' + own.map(n => '`' + p + n + '`').join(' '));
        return { content: l.join('\n') };
    }
    async function manage(text, ctx) {
        const p = ctx.prefix || '!', m = /^\s*(\S+)(?:\s+(\S+))?(?:\s+([\s\S]+))?$/.exec(text) || [], sub = String(m[1] || 'liste').toLowerCase();
        let c = cmds(ctx.room);
        if (sub === 'liste') { const k = Object.keys(c).sort(); return { content: k.length ? 'Eigene Befehle: ' + k.map(x => '`' + p + x + '`').join(' ') : 'Noch keine eigenen Befehle. Anlegen: `' + p + 'befehl neu name Antworttext`' }; }
        if (!['neu', 'entfernen'].includes(sub)) return { content: 'Benutzung: `' + p + 'befehl liste` · `' + p + 'befehl neu name Antwort` · `' + p + 'befehl entfernen name`' };
        if (!(await ctx.isAdmin())) return { content: '⚠ Eigene Befehle ändern dürfen nur Admins/Moderation dieses Raums.' };
        const name = String(m[2] || '').toLowerCase().replace(/^[!/]/, '');
        const r = sub === 'entfernen' ? delCmd(ctx.room, name) : setCmd(ctx.room, name, m[3]);
        if (r) return { content: r };
        return { content: '`' + p + name + '` ' + (sub === 'entfernen' ? 'entfernt.' : 'gespeichert.') };
    }
    const nameError = name => (!NAME_RE.test(name) ? '⚠ Name: 1–30 Zeichen, nur a–z, 0–9 und _.'
        : canon(name) !== name || builtin(name) || name === 'hilfe' || name === 'befehl' || RESERVED.has(name) ? '⚠ Der Name ist ein eingebauter Befehl.' : '');
    /** eigenen Befehl anlegen/ändern → Fehlertext oder '' (gleiche Grenzen im Raum und im Dashboard) */
    function setCmd(room, name, text) {
        const bad = nameError(name); if (bad) return bad;
        const body = String(text || '').trim();
        if (!body) return '⚠ Antworttext fehlt.';
        if (body.length > 1000) return '⚠ Maximal 1000 Zeichen.';
        let c = cmds(room);
        if (Object.keys(c).length >= MAX_CUSTOM && own(room, name) === undefined) return '⚠ Maximal ' + MAX_CUSTOM + ' eigene Befehle.';
        if (!(c = cmdsW(room))) return '⚠ Gerade können keine weiteren Räume eigene Befehle anlegen.';
        c[name] = body; save();
        return '';
    }
    function delCmd(room, name) {
        const bad = nameError(name); if (bad) return bad;
        if (own(room, name) === undefined) return 'Den Befehl gibt es nicht.';
        delete cmds(room)[name]; save();
        return '';
    }
    /** Verwaltung eines Raums durch das Dashboard */
    const admin = {
        get: room => ({ cmds: Object.assign({}, cmds(room)), off: (roomOf(room).off || []).slice(), rules: roomOf(room).rules || '' }),
        setCmd, delCmd,
        setOff(room, name, off) {
            if (!builtin(name) || !roomW(room)) return false;
            const r = data.rooms[room]; r.off = (r.off || []).filter(x => x !== name); if (off) r.off.push(name); save(); return true;
        },
        setRules(room, text) { if (!roomW(room)) return false; data.rooms[room].rules = String(text || '').trim().slice(0, 2000); save(); return true; },
        /** Gruppe wurde umgewandelt (neue ID): alles mitnehmen */
        move(from, to) { if (Object.prototype.hasOwnProperty.call(data.rooms, from)) { data.rooms[to] = data.rooms[from]; delete data.rooms[from]; save(); } },
        forget(room) { if (Object.prototype.hasOwnProperty.call(data.rooms, room)) { delete data.rooms[room]; save(); } },
        info: () => names().map(n => [n, T[n].desc]),
    };
    const fillCustom = (t, ctx) => String(t).replace(/\{random:([^}]+)\}/g, (m, l) => { const o = l.split('|').map(s => s.trim()); return o[Math.floor(Math.random() * o.length)]; })
        .replace(/\{(user|name|room)\}/g, (m, k) => ({ user: ctx.user.name, name: ctx.user.name, room: ctx.roomName || '' })[k] || '');

    /**
     * ctx = { platform, room (eindeutiger Schlüssel), roomName?, user: {id, name}, prefix, isAdmin: async () => bool }
     * → { text, html } oder null (unbekannt / Abklingzeit – dann bleibt der Bot still)
     */
    async function dispatch(ctx, rawName, text) {
        const name = canon(rawName), arg = String(text || '').trim().slice(0, 500);
        if (!knows(ctx.room, name)) return null;
        const k = ctx.room + '|' + (ctx.user && ctx.user.id), t = now();
        if (seen.get(k) > t - 2000) return null;
        seen.set(k, t);
        if (seen.size > 2000) for (const [x, v] of seen) if (v < t - 60000) seen.delete(x);
        if (t - win >= 60000) { win = t; used = 0; }
        if (++used > RATE_MAX) { if (used === RATE_MAX + 1) log('Plattform-Befehle: Minuten-Kontingent erreicht – weitere werden übersprungen'); return null; }
        const bi = roomHas(name, ctx.room) ? T[name] : null;
        try {
            let msg;
            if (name === 'hilfe') msg = help(ctx);
            else if (name === 'befehl') msg = await manage(arg, ctx);
            else if (bi && bi.group && ctx.private) msg = { content: '🔒 `' + (ctx.prefix || '!') + name + '` gibt es nur in freigegebenen Gruppen, nicht in Direktnachrichten.' };
            else if (name === 'regeln' && !bi && rulesOf(ctx.room)) msg = { content: '**Regeln**\n' + rulesOf(ctx.room) };
            else if (bi) msg = (bi.need && !arg) ? { content: 'Benutzung: `' + (ctx.prefix || '!') + name + ' ' + (bi.usage || '…') + '`' } : await bi.run(arg, ctx);
            else msg = { content: fillCustom(own(ctx.room, name), ctx) };
            const r = render(msg);
            return r.text ? r : null;
        } catch (e) {
            log('Plattform-Befehl', name, 'Fehler:', e.message);
            return render({ content: '⚠ ' + String(e.message || 'Fehler').replace(/^Discord \S+ \S+: /, '').slice(0, 200) });
        }
    }
    /** weitere eingebaute Befehle (rooms.js): { desc, usage?, need?, run(text, ctx) } */
    const register = (name, def) => { T[name] = def; };
    return { dispatch, knows, admin, register, setGate: fn => { gate = fn; }, names: () => ['hilfe', ...names(), 'befehl'], describe: () => ['hilfe', ...names()].map(n => [n, n === 'hilfe' ? 'Übersicht der Befehle' : T[n].desc]), flush, canon, _data: () => data };
}

/** Zeit-Hilfen für die Plattformen */
const MAX_AGE = 10 * 60 * 1000;
const split = list => String(list || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
/** gemeinsame Zwischenspeicher-Zeiten für Prüfungen: erlaubt 5 min, eindeutig nein 10 min, unklar 30 s (dann neu prüfen) */
const TTL = { ok: 5 * 60000, no: 10 * 60000, unknown: 30000 };

module.exports = { create, render, plainDiscord, rel, split, TTL, MAX_AGE, NAME_RE, DAY };
