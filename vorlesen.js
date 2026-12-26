'use strict';
/*
 * GhostNode-Bot – Vorlese-Übersetzer: /ttts, /vorlesen
 *  Textnachrichten einer Person, die es selbst eingeschaltet hat, werden übersetzt und in ihrem Sprachkanal vorgelesen.
 *  Übersetzt wird mit dem eigenen LibreTranslate (GhostTranslate), gesprochen mit dem eigenen Sprach-Dienst (GhostTTS, piper-tts) –
 *  beide nur auf dem GhostNode-Server, keine fremde Schnittstelle. Wiedergabe über Lavalink (music.js).
 *  Gelesen, nichts übernommen: LibreTranslate-Doku „API usage“, Discord-Doku (Voice State, Message Create, Autocomplete),
 *  lavaplayer HttpAudioSourceManager/WavFileLoader (Laden und Abspielen holen die Adresse mehrmals; WAV PCM 16 Bit geht).
 *
 *  Datenschutz: Texte und Übersetzungen stehen in KEINEM Protokoll und in keiner Datei. Protokolliert werden nur Schritt und
 *  HTTP-Status. Audio liegt nur im Arbeitsspeicher und wird nach dem Abspielen überschrieben. Gespeichert wird allein die
 *  Einstellung des Servers (d.tts); wer es eingeschaltet hat, weiß nur der laufende Bot.
 *  Die Funktion ist jugendfrei: altersbeschränkte Kanäle (Text und Sprache) sind immer ausgeschlossen.
 *
 * core = { rest, log, store, music, botId(), contentIntent(), automodWhy(gid, text, roles), translateUrl, translateKey, ttsUrl, ttsKey, now? }
 */
const http = require('http');
const crypto = require('crypto');

const COLOR = 0x38d5e6;
const ADMIN = 1n << 3n, SEND_MESSAGES = 1n << 11n, MUTE_MEMBERS = 1n << 22n;
const MAX_CHARS = 300;            // je Nachricht; länger wird gekürzt und angesagt
const MAX_QUEUE = 10;             // wartende und laufende Ansagen je Server
const MAX_OWN = 3;                // davon je Person
const RATE_USER = [6, 30000];     // höchstens 6 Nachrichten in 30 s je Person
const RATE_GUILD = [15, 30000];   // und 15 je Server
const MAX_AGE = 90000;            // was länger wartet, entfällt
const T_TRANSLATE = 20000, T_SPEAK = 20000, T_PLAY = 60000;   // inklusive Kaltstart (Dienste starten bei Bedarf)
const T_LIST = 2500, T_LIST_WAIT = 15000;   // Sprachlisten: Vorschläge müssen schnell antworten, Befehle dürfen auf den Start warten
const MAX_AUDIO = 8 * 1024 * 1024, RETRY_MS = 1500;
const AUDIO_TTL = 60000, AUDIO_USES = 6;   // Lavalink holt die Adresse beim Laden und beim Abspielen (ggf. mit Range)
const CACHE_MS = 60000, CHANNEL_MS = 30000;
const THREADS = [10, 11, 12], STAGE = 13;
const O = { STR: 3, USER: 6 };
const MARK_MS = 3600000, MARK_WAIT = 60000, MARK_AGAIN = 600000, MARK_NO = 6 * 3600000;   // andere Person vormerken: gilt 1 h; eine Vormerkung pro min; dieselbe Person höchstens alle 10 min ansprechen; nach „Nein“ oder „aus“ 6 h Ruhe

/** Sprachen mit Stimme: Name, „sagt“, „gekürzt“, Ersatzwörter für Erwähnungen (in der Eingangssprache, werden mit übersetzt) */
const LANGS = {
    de: { name: 'Deutsch', says: 'sagt', cut: 'gekürzt', someone: 'jemand', role: 'eine Rolle', channel: 'ein Kanal' },
    en: { name: 'Englisch', says: 'says', cut: 'shortened', someone: 'someone', role: 'a role', channel: 'a channel' },
    fr: { name: 'Französisch', says: 'dit', cut: 'abrégé', someone: 'quelqu’un', role: 'un rôle', channel: 'un salon' },
    es: { name: 'Spanisch', says: 'dice', cut: 'abreviado', someone: 'alguien', role: 'un rol', channel: 'un canal' },
    it: { name: 'Italienisch', says: 'dice', cut: 'abbreviato', someone: 'qualcuno', role: 'un ruolo', channel: 'un canale' },
    pl: { name: 'Polnisch', says: 'mówi', cut: 'skrócone', someone: 'ktoś', role: 'rola', channel: 'kanał' },
    nl: { name: 'Niederländisch', says: 'zegt', cut: 'ingekort', someone: 'iemand', role: 'een rol', channel: 'een kanaal' },
    pt: { name: 'Portugiesisch', says: 'diz', cut: 'abreviado', someone: 'alguém', role: 'um cargo', channel: 'um canal' },
    ru: { name: 'Russisch', says: 'говорит', cut: 'сокращено', someone: 'кто-то', role: 'роль', channel: 'канал' },
    uk: { name: 'Ukrainisch', says: 'каже', cut: 'скорочено', someone: 'хтось', role: 'роль', channel: 'канал' },
};
const CODES = Object.keys(LANGS);

const COMMANDS = [
    { name: 'ttts', description: 'Vorlese-Übersetzer: deine Nachrichten übersetzt im Sprachkanal vorlesen lassen', dm_permission: false, options: [
        { type: O.STR, name: 'sprachen', description: 'z. B. de-en (deine Sprache – vorgelesene Sprache), aus, status, skip, stopp', required: true, max_length: 10, autocomplete: true },
        { type: O.USER, name: 'person', description: 'Nachrichten dieser Person vorlesen (an, sobald sie in den Text-Chat des Sprachkanals schreibt)' }] },
    { name: 'vorlesen', description: 'Einen Text übersetzt in deinem Sprachkanal vorlesen', dm_permission: false, options: [
        { type: O.STR, name: 'text', description: 'Der Text (höchstens 300 Zeichen werden vorgelesen)', required: true, max_length: 1000 },
        { type: O.STR, name: 'sprachen', description: 'z. B. de-en oder de-de (ohne Übersetzung)', required: true, max_length: 10, autocomplete: true }] },
];
const EPH = new Set(['ttts', 'vorlesen']);
const DEF = () => ({ on: false, channels: [], voicechat: false, langs: [], names: true, volume: 100 });

// ---------------- Text säubern ----------------
const NOISE = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\uFE0E\uFE0F\u20E3]/gu;
/** Anzeigename ohne Emojis, Steuerzeichen und Zeichensalat */
function cleanName(n, fallback) {
    const s = String(n || '').normalize('NFKC').replace(NOISE, '').replace(/\p{C}/gu, '').replace(/[^\p{L}\p{N} ._'-]/gu, ' ').replace(/(.)\1{3,}/gu, '$1$1$1').replace(/\s+/g, ' ').trim().slice(0, 32).trim();
    return /[\p{L}\p{N}]/u.test(s) ? s : fallback;
}
/** Nachricht für die Sprachausgabe: { text, cut }. text ist leer, wenn nichts Vorlesbares bleibt. */
function sanitize(raw, { lang = 'de', names = new Map() } = {}) {
    const w = LANGS[lang] || LANGS.de;
    let s = String(raw || '').slice(0, 6000).normalize('NFKC');
    s = s.replace(/\p{Cf}/gu, '');   // unsichtbare Zeichen ganz weg (sonst zerlegen sie gesperrte Wörter)
    s = s.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/\|\|[\s\S]*?\|\|/g, x => (x.length === 4 ? '' : ' ')).replace(/`([^`\n]*)`/g, '$1');
    s = s.replace(/<a?:(\w{1,40}):\d+>/g, (m, n) => ' ' + n.replace(/_/g, ' ') + ' ').replace(/<t:-?\d+(:\w)?>/g, ' ').replace(/<\/([\w -]{1,100}):\d+>/g, ' $1 ');
    s = s.replace(/<@!?(\d+)>/g, (m, id) => names.get(id) || w.someone).replace(/<@&\d+>/g, ' ' + w.role + ' ').replace(/<#\d+>/g, ' ' + w.channel + ' ');
    s = s.replace(/\[([^\]\n]{1,200})\]\(<?https?:\/\/[^)\s]+>?\)/g, '$1').replace(/<?\b(?:https?:\/\/|www\.|discord\.gg\/)[^\s<>]+>?/gi, ' Link ');
    s = s.replace(/@(everyone|here)\b/g, '$1').replace(/^\s*(>{1,3}|#{1,3}|-#)\s+/gm, ' ');
    // Markierungen wie Discord sie anzeigt: **fett**, __unterstrichen__, ~~durch~~ verschwinden ohne Lücke
    s = s.replace(/(\d)\*(?=\d)/g, '$1 ').replace(/\*|~~|__|\|\||`/g, '').replace(/[~|<>\\^]+/g, ' ').replace(/_+/g, ' ');
    s = s.replace(NOISE, '').replace(/\p{C}/gu, ' ').replace(/\p{M}{3,}/gu, '');
    s = s.replace(/(.)\1{3,}/gu, '$1$1$1').replace(/(.{2,12}?)\1{3,}/gu, '$1$1$1').replace(/(^|\s)(\S+)(?:\s+\2(?=\s|$)){3,}/gu, '$1$2 $2 $2');
    s = s.replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(s)) return { text: '', cut: false };
    const chars = Array.from(s);
    if (chars.length <= MAX_CHARS) return { text: s, cut: false };
    let t = chars.slice(0, MAX_CHARS).join('');
    const sp = t.lastIndexOf(' ');
    if (sp > MAX_CHARS * 0.7) t = t.slice(0, sp);
    return { text: t.trim(), cut: true };
}

const parsePair = s => { const m = /^([a-z]{2})-([a-z]{2})$/.exec(String(s || '').trim().toLowerCase()); return m ? { from: m[1], to: m[2] } : null; };
const pairLabel = p => (p.from === p.to ? LANGS[p.to].name + ' (ohne Übersetzung)' : LANGS[p.from].name + ' → ' + LANGS[p.to].name);

function create(core) {
    const { rest, log, store, music } = core;
    const now = core.now || (() => Date.now());
    const cfg = gid => { const d = store.get(gid); d.tts = Object.assign(DEF(), d.tts || {}); return d.tts; };
    const VS = new Map();      // guildId → Map(userId → { ch, mute, suppress })
    const G = new Map();       // guildId → { people: Map(userId → {from,to,ch}), queue: [], cur, running, speaker, times }
    const deleted = new Map(); // Nachrichten-ID → Zeit (gelöscht, während sie noch nicht in der Warteschlange war)
    const chCache = new Map();
    const markTimes = new Map(), noticed = new Map(), refused = new Map();   // guildId:userId → Zeit: hat vorgemerkt, wurde angesprochen, „Nein“
    let langCache = null, server = null, serverReady = null;
    const audio = new Map();   // Token → { buf, uses, timer }

    const guild = gid => { if (!G.has(gid)) G.set(gid, { gid, people: new Map(), queue: [], cur: null, running: false, marks: new Map(), speaker: '', times: [], userTimes: new Map() }); return G.get(gid); };
    const stateOf = (gid, uid) => { const m = VS.get(gid); return (m && m.get(uid)) || null; };

    // ---------------- Dienste ----------------
    const configured = () => !!(core.ttsUrl && core.ttsKey);
    const translator = () => !!(core.translateUrl && core.translateKey);
    const trim = u => String(u || '').replace(/\/+$/, '');
    async function getJson(url, headers, ms) {
        const r = await fetch(url, { headers: headers || {}, signal: AbortSignal.timeout(ms), redirect: 'error' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    }
    /** Welche Stimmen und Übersetzungssprachen gibt es? 1 min gemerkt; antwortet ein Dienst gerade nicht, gilt die letzte Liste. */
    async function available(ms = T_LIST) {
        const c = langCache;
        if (c && now() - c.at < (c.ok ? CACHE_MS : 10000) && (c.ok || ms <= c.ms)) return c;
        const [v, t] = await Promise.all([
            configured() ? getJson(trim(core.ttsUrl) + '/stimmen', { 'X-Api-Key': core.ttsKey }, ms).then(j => (j.sprachen || []).filter(x => LANGS[x]), () => null) : null,
            translator() ? getJson(trim(core.translateUrl) + '/languages', null, ms).then(j => j.map(x => x.code).filter(x => LANGS[x]), () => null) : null]);
        langCache = { at: now(), ms, ok: v !== null && (!translator() || t !== null), voices: v || (c && c.voices) || [], translate: t || (c && c.translate) || [] };
        return langCache;
    }
    /** Alle Paare, die es auf diesem Server gerade gibt */
    async function pairs(gid, ms) {
        const a = await available(ms), c = cfg(gid), allow = x => !c.langs.length || c.langs.includes(x), out = [];
        for (const to of a.voices.filter(allow)) {
            out.push({ from: to, to });
            for (const from of a.translate.filter(allow)) if (from !== to && a.translate.includes(to)) out.push({ from, to });
        }
        const order = x => CODES.indexOf(x);
        return out.sort((x, y) => order(x.from) - order(y.from) || order(x.to) - order(y.to));
    }
    const examples = list => list.filter(p => p.from !== p.to).concat(list).slice(0, 4).map(p => '`' + p.from + '-' + p.to + '`').join(', ');
    /** '' oder deutscher Grund, warum gerade nichts gesprochen werden kann */
    function missing() {
        if (!music || !music.enabled()) return 'Vorlesen ist auf diesem Bot nicht eingerichtet: Der Musik-Dienst (Lavalink) fehlt.';
        if (!music.local()) return 'Vorlesen braucht den Musik-Dienst (Lavalink) auf demselben Server wie den Bot.';
        if (!configured()) return 'Vorlesen ist auf diesem Bot nicht eingerichtet: Der Sprach-Dienst fehlt (Betreiber: `ghostnode tts install`).';
        return '';
    }
    async function checkPair(gid, value) {
        const p = parsePair(value), list = await pairs(gid, T_LIST_WAIT), a = await available(T_LIST_WAIT);
        if (!a.voices.length) throw new Error('Der Sprach-Dienst antwortet gerade nicht – bitte gleich nochmal.');
        if (p && list.some(x => x.from === p.from && x.to === p.to)) return p;
        if (p && p.from !== p.to && LANGS[p.from] && a.voices.includes(p.to)) {
            if (!translator()) throw new Error('Der Übersetzer fehlt auf diesem Bot (Betreiber: `ghostnode translate install`). Ohne ihn geht nur Vorlesen ohne Übersetzung, z. B. `' + p.to + '-' + p.to + '`.');
            if (!a.translate.length) throw new Error('Der Übersetzer antwortet gerade nicht – bitte gleich nochmal.');
        }
        throw new Error('Dieses Sprachpaar gibt es hier nicht. Schreib „deine Sprache - vorgelesene Sprache“, zum Beispiel ' + examples(list) + ' (`de-de` liest nur vor).');
    }

    // ---------------- Kanäle ----------------
    async function channel(id) {
        const c = chCache.get(id);
        if (c && now() - c.at < CHANNEL_MS) return c.ch;
        const ch = await rest('GET', '/channels/' + id);
        chCache.set(id, { at: now(), ch });
        return ch;
    }
    /** Darf dort gelesen bzw. gesprochen werden? Altersbeschränkt nie; unbekannt ⇒ nein. */
    async function channelOk(id) {
        try {
            let ch = await channel(id);
            if (ch && THREADS.includes(ch.type) && ch.parent_id) ch = await channel(ch.parent_id);
            return !!ch && !ch.nsfw && ch.type !== STAGE;
        } catch (e) { return false; }
    }
    /** Gesperrte Wörter und Einladungen auch dort, wo sie erst beim Säubern, Übersetzen oder im Namen entstehen */
    const blocked = (gid, text, roles) => { const why = core.automodWhy ? core.automodWhy(gid, text, roles) : ''; return why === 'verbotenes Wort' || why === 'Discord-Einladung'; };
    const speakable = (gid, name, roles) => (blocked(gid, name, roles) ? '' : name);
    const listed = (c, textCh, voiceCh) => c.channels.includes(textCh) || (c.voicechat && textCh === voiceCh);
    const timedOut = member => !!member && Date.parse(member.communication_disabled_until || '') > now();
    const allowedText = c => c.channels.map(x => '<#' + x + '>').concat(c.voicechat ? ['der Text-Chat deines Sprachkanals'] : []).join(', ');

    /** Voraussetzungen der Person selbst; wirft mit deutschem Grund, sonst { ch } */
    async function precheck(it) {
        const gid = it.guild_id, uid = it.member.user.id, c = cfg(gid);
        if (!c.on) throw new Error('Vorlesen ist auf diesem Server ausgeschaltet. Die Verwaltung schaltet es im Dashboard unter „Vorlesen“ ein.');
        const why = missing(); if (why) throw new Error(why);
        const v = stateOf(gid, uid);
        if (!v || !v.ch) throw new Error('Tritt erst einem Sprachkanal bei.');
        if (v.mute || v.suppress || timedOut(it.member)) throw new Error('Du bist stummgeschaltet – Vorlesen geht dann nicht.');
        if (!(await channelOk(v.ch))) throw new Error('In diesem Sprachkanal geht Vorlesen nicht (altersbeschränkt oder Bühne).');
        const other = music.busyElsewhere(gid, v.ch);
        if (other) throw new Error('Ich bin gerade in <#' + other + '> – komm dorthin oder warte, bis ich frei bin.');
        return { gid, uid, ch: v.ch, c };
    }

    // ---------------- Warteschlange ----------------
    function limit(g, uid) {
        const t = now(), own = (g.userTimes.get(uid) || []).filter(x => t - x < RATE_USER[1]);
        g.times = g.times.filter(x => t - x < RATE_GUILD[1]);
        const all = g.queue.concat(g.cur ? [g.cur] : []);
        if (own.length >= RATE_USER[0] || g.times.length >= RATE_GUILD[0]) return 'Zu schnell – bitte kurz warten.';
        if (all.length >= MAX_QUEUE) return 'Die Warteschlange ist voll.';
        if (all.filter(x => x.uid === uid).length >= MAX_OWN) return 'Von dir warten schon ' + MAX_OWN + ' Ansagen.';
        own.push(t); g.userTimes.set(uid, own); g.times.push(t);
        return '';
    }
    function dropItems(g, match) {
        g.queue = g.queue.filter(x => !match(x));
        if (g.cur && match(g.cur)) { g.cur.gone = true; music.abortAnnounce(g.gid); return 1; }
        return 0;
    }
    function personOff(gid, uid) {
        const g = G.get(gid); if (!g || !g.people.delete(uid)) return false;
        dropItems(g, x => x.uid === uid);
        idle(g);
        return true;
    }
    /** Niemand mehr aktiv und nichts mehr zu sagen: Kanal freigeben (Musik läuft weiter) */
    function idle(g) {
        if (g.people.size || g.queue.length || g.cur) return;
        g.speaker = '';
        Promise.resolve(music.release(g.gid)).catch(() => log('Vorlesen: Kanal ließ sich nicht verlassen.'));
    }
    function stopGuild(gid) {
        const g = G.get(gid); if (!g) return;
        g.people.clear(); g.marks.clear(); g.queue = []; g.speaker = '';
        if (g.cur) { g.cur.gone = true; music.abortAnnounce(gid); }
        idle(g);
    }
    // Sprachverbindung weg (Verlassen, Rauswurf, /musik verlassen): für diesen Server ist alles aus
    if (music && music.hooks) music.hooks.gone = gid => { const g = G.get(gid); if (g) { g.people.clear(); g.marks.clear(); g.queue = []; g.speaker = ''; if (g.cur) g.cur.gone = true; } };

    async function pump(g) {
        if (g.running) return;
        g.running = true;
        try {
            while (g.queue.length) {
                g.cur = g.queue.shift();
                try { await speak(g, g.cur); }
                catch (e) { log('Vorlesen:', g.gid, 'Schritt', e.step || '?', 'fehlgeschlagen' + (e.code ? ' (' + e.code + ')' : '')); }   // nie e.message: könnte Text enthalten
                g.cur = null;
            }
        } finally { g.running = false; g.cur = null; idle(g); }
    }
    /** Anfrage an einen eigenen Dienst; bei „beschäftigt“ (503) einmal kurz warten und noch einmal */
    async function post(url, opts, ms) {
        const go = () => fetch(url, Object.assign({}, opts, { signal: AbortSignal.timeout(ms) }));
        const r = await go();
        if (r.status !== 503) return r;
        await new Promise(res => setTimeout(res, RETRY_MS));
        return go();
    }
    const step = async (name, fn) => { try { return await fn(); } catch (e) { throw Object.assign(new Error(name), { step: name, code: Number(e && e.status) || (e && e.name === 'TimeoutError' ? 'Zeitlimit' : '') }); } };

    /** Darf diese Ansage (noch) gesprochen werden? Unmittelbar vor dem Abspielen noch einmal. */
    async function stillOk(g, item) {
        const c = cfg(g.gid);
        if (item.gone || (item.id && deleted.has(item.id)) || now() - item.at > MAX_AGE || !c.on) return false;
        if (item.live && !g.people.has(item.uid)) return false;
        if (!listed(c, item.text_ch, item.vc)) return false;
        const v = stateOf(g.gid, item.uid);
        if (!v || v.ch !== item.vc || v.mute || v.suppress) return false;
        if (!(await channelOk(item.text_ch)) || !(await channelOk(item.vc))) return false;
        // Mitglied noch da (nicht gebannt/entfernt) und nicht im Timeout; keine Antwort ⇒ nicht vorlesen
        try { const m = await rest('GET', '/guilds/' + g.gid + '/members/' + item.uid); return !!m && !timedOut(m); } catch (e) { return false; }
    }
    async function speak(g, item) {
        if (!(await stillOk(g, item))) return;
        const c = cfg(g.gid), w = LANGS[item.to];
        let text = item.body;
        if (item.from !== item.to) {
            text = await step('Übersetzen', async () => {
                const r = await post(trim(core.translateUrl) + '/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
                    body: JSON.stringify({ q: item.body, source: item.from, target: item.to, format: 'text', api_key: core.translateKey }) }, T_TRANSLATE);
                if (!r.ok) throw Object.assign(new Error('x'), { status: r.status });
                const t = String((await r.json()).translatedText || '').trim();
                if (!t) throw new Error('x');
                return t;
            });
        }
        if (item.gone || deleted.has(item.id)) return;   // inzwischen gelöscht oder angehalten
        if (blocked(g.gid, text, item.roles)) return;
        text = Array.from(text).slice(0, 520).join('');
        if (item.cut) text += ' … ' + w.cut + '.';
        if (c.names && g.speaker !== item.uid) text = (item.name || w.someone) + ' ' + w.says + ': ' + text;
        const buf = await step('Sprechen', async () => {
            const r = await post(trim(core.ttsUrl) + '/sprechen', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': core.ttsKey }, redirect: 'error',
                body: JSON.stringify({ lang: item.to, text: Array.from(text).slice(0, 600).join('') }) }, T_SPEAK);
            if (!r.ok) throw Object.assign(new Error('x'), { status: r.status });
            const b = Buffer.from(await r.arrayBuffer());
            if (b.length < 45 || b.length > MAX_AUDIO || b.toString('latin1', 0, 4) !== 'RIFF') throw new Error('x');
            return b;
        });
        let token = '';
        try {
            if (!(await stillOk(g, item))) return;
            await step('Sprachkanal', () => music.acquire(g.gid, item.vc));
            const port = await step('Audio-Adresse', listen);
            token = publish(buf);
            if (item.gone) return;
            const wanted = async () => (await stillOk(g, item)) && !item.gone && !(item.id && deleted.has(item.id));
            const out = await step('Abspielen', () => music.announce(g.gid, 'http://127.0.0.1:' + port + '/v/' + token + '.wav', c.volume, T_PLAY, wanted));
            if (out === 'ok') g.speaker = item.uid;
        } finally { if (token) unpublish(token); buf.fill(0); }
    }

    // ---------------- Audio-Adresse (nur 127.0.0.1, zufällig, kurzlebig) ----------------
    function serve(req, res) {
        const m = /^\/v\/([0-9a-f]{64})\.wav$/.exec(req.url || ''), a = m && audio.get(m[1]);
        if (!a || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404); return res.end(); }
        if (++a.uses > AUDIO_USES) { unpublish(m[1]); res.writeHead(404); return res.end(); }
        const size = a.buf.length, r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        let from = 0, to = size - 1, code = 200;
        if (r && (r[1] || r[2])) {
            if (r[1]) { from = Number(r[1]); if (r[2]) to = Math.min(to, Number(r[2])); } else from = Math.max(0, size - Number(r[2]));
            if (from > to || from >= size) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end(); }
            code = 206;
        }
        const head = { 'Content-Type': 'audio/wav', 'Content-Length': to - from + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
        if (code === 206) head['Content-Range'] = 'bytes ' + from + '-' + to + '/' + size;
        res.writeHead(code, head);
        res.end(req.method === 'HEAD' ? undefined : Buffer.from(a.buf.subarray(from, to + 1)));   // Kopie: das Original wird danach überschrieben
    }
    function listen() {
        if (!serverReady) {
            serverReady = new Promise((ok, bad) => {
                server = http.createServer(serve);
                server.on('error', e => { serverReady = null; bad(e); });
                server.listen(0, '127.0.0.1', () => { if (server.unref) server.unref(); ok(server.address().port); });
            });
        }
        return serverReady;
    }
    function publish(buf) {
        const token = crypto.randomBytes(32).toString('hex');
        const timer = setTimeout(() => unpublish(token), AUDIO_TTL); if (timer.unref) timer.unref();
        audio.set(token, { buf, uses: 0, timer });
        return token;
    }
    function unpublish(token) { const a = audio.get(token); if (a) { clearTimeout(a.timer); audio.delete(token); } }

    // ---------------- Ereignisse ----------------
    function onGuild(gd) {
        const m = new Map();
        for (const v of gd.voice_states || []) m.set(v.user_id, { ch: v.channel_id, mute: !!v.mute, suppress: !!v.suppress });
        VS.set(gd.id, m);
        stopGuild(gd.id);
    }
    function onVoiceState(v) {
        if (!v.guild_id) return;
        const m = VS.get(v.guild_id) || new Map(); VS.set(v.guild_id, m);
        if (v.channel_id) m.set(v.user_id, { ch: v.channel_id, mute: !!v.mute, suppress: !!v.suppress }); else m.delete(v.user_id);
        const g = G.get(v.guild_id); if (!g) return;
        if (v.user_id === String(core.botId())) {   // verschoben: wer nicht im neuen Kanal ist, ist aus
            if (v.channel_id) { for (const [uid, p] of [...g.people]) if (p.ch !== v.channel_id) personOff(v.guild_id, uid); dropItems(g, x => x.vc !== v.channel_id); }
            return;
        }
        const k = g.marks.get(v.user_id); if (k && k.ch !== v.channel_id) g.marks.delete(v.user_id);
        const p = g.people.get(v.user_id);
        if (p && p.ch !== v.channel_id) personOff(v.guild_id, v.user_id);
        else if (g.queue.concat(g.cur || []).some(x => x.uid === v.user_id && (x.vc !== v.channel_id || v.mute || v.suppress))) { dropItems(g, x => x.uid === v.user_id); idle(g); }
    }
    function authorName(m) { return cleanName((m.member && m.member.nick) || (m.author && (m.author.global_name || m.author.username)), 'jemand'); }
    /** Nur für Nachrichten, die AutoMod durchgelassen hat (features.js) */
    function onMessage(m) {
        if (!m.guild_id || !m.author || m.author.bot || m.webhook_id || (m.type && m.type !== 19)) return false;
        const g = G.get(m.guild_id), k = g && g.marks.get(m.author.id), p = g && (g.people.get(m.author.id) || k);
        if (!p || deleted.has(m.id)) return false;
        const c = cfg(m.guild_id), v = stateOf(m.guild_id, m.author.id);
        if (p.by && m.channel_id !== p.ch) return false;   // von jemand anderem vorgemerkt: nur der Text-Chat des Sprachkanals, um den es im Hinweis ging
        if (!c.on || !listed(c, m.channel_id, p.ch) || !v || v.ch !== p.ch || v.mute || v.suppress || timedOut(m.member)) return false;
        if (p === k) {
            // nur Nachrichten NACH dem Hinweis (Discord-IDs sind nach Zeit geordnet), auch wenn das Ereignis einer älteren später ankommt
            if (!k.notice || !/^\d+$/.test(m.id) || BigInt(m.id) <= BigInt(k.notice)) return false;
            if (now() > k.until) { g.marks.delete(m.author.id); return false; }
            if (missing() || music.busyElsewhere(m.guild_id, k.ch)) return false;
        }
        const roles = (m.member && m.member.roles) || [];
        const names = new Map((m.mentions || []).map(u => [u.id, speakable(m.guild_id, cleanName((u.member && u.member.nick) || u.global_name || u.username, ''), roles)]).filter(x => x[1]));
        const s = sanitize(m.content, { lang: p.from, names });
        if (!s.text || blocked(m.guild_id, s.text, roles) || limit(g, m.author.id)) return false;
        if (p === k) { g.marks.delete(m.author.id); g.people.set(m.author.id, { from: k.from, to: k.to, ch: k.ch, by: k.by }); }   // erste eigene Nachricht nach dem Hinweis: an
        g.queue.push({ id: m.id, uid: m.author.id, roles, text_ch: m.channel_id, vc: p.ch, from: p.from, to: p.to, body: s.text, cut: s.cut, raw: m.content, name: speakable(m.guild_id, authorName(m), roles), live: true, at: now() });
        pump(g);
        return true;
    }
    function onDelete(ev) {
        if (!ev.guild_id || !G.has(ev.guild_id)) return;
        const g = G.get(ev.guild_id), ids = ev.ids || [ev.id], t = now();
        for (const [id, at] of deleted) if (t - at > 2 * MAX_AGE) deleted.delete(id);
        for (const id of ids) deleted.set(id, t);
        dropItems(g, x => ids.includes(x.id));
    }
    /** Bearbeitet, bevor vorgelesen: entfällt (Discord schickt das Ereignis auch für Link-Vorschauen – dann ohne neuen Text) */
    function onUpdate(m) {
        const g = G.get(m.guild_id);
        if (g && typeof m.content === 'string') dropItems(g, x => x.id === m.id && x.raw !== m.content);
    }
    /** Timeout während des Wartens (GUILD_MEMBER_UPDATE) */
    function onMemberUpdate(m) {
        const g = G.get(m.guild_id), uid = m.user && m.user.id;
        if (g && uid && timedOut(m)) { dropItems(g, x => x.uid === uid); idle(g); }
    }

    // ---------------- Befehle ----------------
    const say = content => ({ content, flags: 64 });
    const isMod = member => { try { const p = BigInt(member.permissions || 0); return (p & ADMIN) === ADMIN || (p & MUTE_MEMBERS) === MUTE_MEMBERS; } catch (e) { return false; } };

    async function control(it, what) {
        const gid = it.guild_id, uid = it.member.user.id, g = guild(gid), mod = isMod(it.member);
        if (what === 'aus') {
            const was = refuse(gid, uid);
            if (dropItems(g, x => x.uid === uid)) idle(g);
            return say(was ? 'Vorlesen ist für dich aus.' : 'Vorlesen war für dich nicht eingeschaltet. Vormerken kann dich in den nächsten Stunden auch niemand.');
        }
        if (what === 'status') {
            const c = cfg(gid), p = g.people.get(uid), why = missing();
            return { flags: 64, embeds: [{ color: COLOR, title: 'Vorlese-Übersetzer', description: [
                'Server: ' + (c.on ? 'an' : 'aus'), 'Du: ' + (p ? pairLabel(p) + ' in <#' + p.ch + '>' : 'aus'),
                'Aktive Personen: ' + g.people.size + ' · Warteschlange: ' + (g.queue.length + (g.cur ? 1 : 0)) + '/' + MAX_QUEUE,
                'Textkanäle: ' + (allowedText(c) || 'keine'), 'Übersetzer: ' + (translator() ? 'eingerichtet' : 'fehlt'), why ? 'Hinweis: ' + why : ''].filter(Boolean).join('\n') }] };
        }
        if (what === 'skip') {
            if (!g.cur) return say('Gerade wird nichts vorgelesen.');
            if (!mod && g.cur.uid !== uid) return say('Überspringen darfst du nur deine eigene Ansage (oder mit dem Recht „Mitglieder stummschalten“).');
            g.cur.gone = true; music.abortAnnounce(gid);
            return say('Übersprungen.');
        }
        // stopp: Moderation beendet alles, sonst nur die eigenen Ansagen
        if (mod) { stopGuild(gid); return say('Vorlesen auf diesem Server angehalten – alle müssen es neu einschalten.'); }
        const had = g.queue.some(x => x.uid === uid) || !!(g.cur && g.cur.uid === uid);
        dropItems(g, x => x.uid === uid); idle(g);
        return say(had ? 'Deine wartenden Ansagen sind gestoppt.' : 'Von dir wartet nichts. Alles anhalten geht nur mit dem Recht „Mitglieder stummschalten“.');
    }

    /** Was auf dem Server fehlt, damit Nachrichten vorgelesen werden können */
    function serverReason(c) {
        if (core.contentIntent && !core.contentIntent()) throw new Error('Der Bot darf Nachrichtentexte nicht lesen („Message Content Intent“ im Discord-Portal ist aus). `/vorlesen` geht trotzdem.');
        if (!c.channels.length && !c.voicechat) throw new Error('Auf diesem Server ist kein Textkanal freigegeben.');
    }
    /** Für die Person einschalten, von der dieser Befehl bzw. Knopfdruck kommt */
    async function turnOn(it, p, ch) {
        const gid = it.guild_id, uid = it.member.user.id, g = guild(gid), before = g.people.get(uid), mine = { from: p.from, to: p.to, ch };
        g.marks.delete(uid); refused.delete(gid + ':' + uid); g.people.set(uid, mine);
        try { await music.acquire(gid, ch); }
        catch (e) { if (g.people.get(uid) === mine) { if (before) g.people.set(uid, before); else g.people.delete(uid); } throw e; }
    }

    // ---------------- /ttts … person: vormerken ----------------
    // An ist es erst, wenn die Person NACH dem sichtbaren Hinweis selbst in den Text-Chat des Sprachkanals schreibt; gelesen wird dann nur von dort.
    // Ohne zugestellten Hinweis gibt es keine Vormerkung. Ausschalten kann sie es jederzeit (Knopf, /ttts aus, Kanal verlassen).
    async function mark(it, p, ch, who) {
        const gid = it.guild_id, uid = it.member.user.id, t = now(), g = guild(gid), key = gid + ':' + uid;
        const user = ((it.data && it.data.resolved && it.data.resolved.users) || {})[who];
        if (!user || user.bot) throw new Error('Das geht nur mit Personen, nicht mit Bots.');
        if (!cfg(gid).voicechat) throw new Error('Dafür muss der Text-Chat des Sprachkanals freigegeben sein (Dashboard → „Vorlesen“).');
        const v = stateOf(gid, who);
        if (!v || v.ch !== ch) throw new Error('<@' + who + '> ist nicht in deinem Sprachkanal.');
        if (v.mute || v.suppress) throw new Error('<@' + who + '> ist stummgeschaltet – Vorlesen geht dann nicht.');
        if (g.people.has(who)) throw new Error('Für <@' + who + '> ist Vorlesen schon an. Ändern kann es nur die Person selbst.');
        for (const m of [markTimes, noticed, refused]) for (const [k, x] of m) if (x <= t) m.delete(k);
        if (refused.has(gid + ':' + who)) throw new Error('<@' + who + '> möchte gerade nicht vorgelesen werden.');
        if (g.marks.has(who)) throw new Error('<@' + who + '> ist schon vorgemerkt.');
        if (markTimes.has(key)) throw new Error('Du hast gerade erst jemanden vorgemerkt – bitte kurz warten.');
        if (noticed.has(gid + ':' + who)) throw new Error('<@' + who + '> wurde gerade erst angesprochen – bitte einige Minuten warten.');
        markTimes.set(key, t + MARK_WAIT); noticed.set(gid + ':' + who, t + MARK_AGAIN);
        const a = { from: p.from, to: p.to, ch, by: uid, notice: '', until: t + MARK_MS };
        g.marks.set(who, a);   // schon vor dem Senden: zwei Hinweise zugleich gibt es nicht
        try {
            const sent = await rest('POST', '/channels/' + ch + '/messages', {
                content: '<@' + who + '>, <@' + uid + '> hat Vorlesen für dich vorgemerkt: **' + pairLabel(p) + '**.\n**Sobald du hier in diesen Chat schreibst, ist es an** und deine Nachrichten von hier werden im Sprachkanal vorgelesen. '
                    + 'Gespeichert wird nichts. Du möchtest das nicht? Drück „Nein“ oder nimm `/ttts aus`.',
                allowed_mentions: { parse: [], users: [who] },
                components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Nein, nicht vorlesen', custom_id: 'tt:n:' + who }] }] });
            if (!/^\d+$/.test(String((sent && sent.id) || ''))) throw new Error('ohne ID');
            a.notice = String(sent.id);
        } catch (e) { if (g.marks.get(who) === a) g.marks.delete(who); throw new Error('Ich kann im Text-Chat dieses Sprachkanals nicht schreiben. Ohne Hinweis an die Person geht es nicht.'); }
        if (g.marks.get(who) !== a) throw new Error('<@' + who + '> hat den Sprachkanal verlassen oder abgelehnt.');
        return say('<@' + who + '> ist vorgemerkt: **' + pairLabel(p) + '**. Vorgelesen wird, sobald die Person in den Text-Chat von <#' + ch + '> schreibt.');
    }
    /** Die gefragte Person will nicht (mehr): Vormerkung und Vorlesen aus, eine Weile keine neue Vormerkung */
    function refuse(gid, uid) {
        const had = guild(gid).marks.delete(uid);
        refused.set(gid + ':' + uid, now() + MARK_NO);
        return personOff(gid, uid) || had;
    }
    async function onComponent(it) {
        const m = /^tt:n:(\d{1,20})$/.exec(it.data.custom_id || ''), uid = it.member && it.member.user.id;
        if (!m || !it.guild_id || uid !== m[1]) return { type: 4, data: say('Das kann nur die angesprochene Person entscheiden.') };
        refuse(it.guild_id, uid);
        return { type: 7, data: { content: 'Vorlesen ist für <@' + uid + '> aus.', components: [], allowed_mentions: { parse: [] } } };
    }

    const H = {
        async ttts(it, o) {
            const v = String(o.sprachen || '').trim().toLowerCase();
            const who = o.person && String(o.person) !== it.member.user.id ? String(o.person) : '';
            if (who && v === 'aus') {
                const g = guild(it.guild_id), x = g.marks.get(who) || g.people.get(who);
                if (!isMod(it.member) && !(x && x.by === it.member.user.id)) throw new Error('Für andere ausschalten geht nur, wenn du sie vorgemerkt hast, oder mit dem Recht „Mitglieder stummschalten“.');
                const had = g.marks.delete(who);
                return say(personOff(it.guild_id, who) || had ? 'Vorlesen ist für <@' + who + '> aus.' : 'Für <@' + who + '> war Vorlesen nicht eingeschaltet.');
            }
            if (['aus', 'status', 'skip', 'stopp'].includes(v)) return control(it, v);
            const { gid, ch, c } = await precheck(it);
            const p = await checkPair(gid, v);
            serverReason(c);
            if (who) return mark(it, p, ch, who);
            await turnOn(it, p, ch);
            return say('Vorlesen ist für dich an: **' + pairLabel(p) + '** in <#' + ch + '>.\nGelesen wird aus: ' + allowedText(c) + '.\n'
                + 'Deine Texte werden auf dem GhostNode-Server ' + (p.from === p.to ? '' : 'übersetzt und ') + 'vorgelesen, nichts wird gespeichert. Aus: `/ttts aus`.');
        },
        async vorlesen(it, o) {
            const { gid, uid, ch, c } = await precheck(it);
            // wer in diesem Kanal nicht schreiben darf, lässt auch nichts daraus vorlesen
            let perm = 0n; try { perm = BigInt(it.member.permissions || 0); } catch (e) { /* keine Rechte */ }
            if (!(perm & (ADMIN | SEND_MESSAGES))) throw new Error('Dafür brauchst du in diesem Kanal das Recht „Nachrichten senden“.');
            const p = await checkPair(gid, o.sprachen);
            if (!listed(c, it.channel_id, ch)) throw new Error('In diesem Kanal geht Vorlesen nicht. Erlaubt: ' + (allowedText(c) || 'keiner') + '.');
            if (!(await channelOk(it.channel_id))) throw new Error('In altersbeschränkten Kanälen wird nichts vorgelesen.');
            const why = core.automodWhy ? core.automodWhy(gid, o.text, it.member.roles) : '';
            if (why) throw new Error('AutoMod lässt diesen Text nicht zu (' + why + ').');
            const s = sanitize(o.text, { lang: p.from });
            if (!s.text) throw new Error('In diesem Text ist nichts zum Vorlesen.');
            if (blocked(gid, s.text, it.member.roles)) throw new Error('AutoMod lässt diesen Text nicht zu (verbotenes Wort oder Einladung).');
            const g = guild(gid), full = limit(g, uid);
            if (full) throw new Error(full);
            const u = it.member.user;
            g.queue.push({ id: '', uid, roles: it.member.roles || [], text_ch: it.channel_id, vc: ch, from: p.from, to: p.to, body: s.text, cut: s.cut, name: speakable(gid, cleanName(it.member.nick || u.global_name || u.username, ''), it.member.roles), live: false, at: now() });
            pump(g);
            return say('Wird in <#' + ch + '> vorgelesen (' + pairLabel(p) + ').' + (s.cut ? ' Der Text wurde auf ' + MAX_CHARS + ' Zeichen gekürzt.' : ''));
        },
    };

    // Absagen als normale Antwort (bot.js hängt an geworfene Fehler einen Hinweis auf Bot-Rechte); Discord-Fehler gehen weiter
    for (const k of Object.keys(H)) { const run = H[k]; H[k] = async (it, o) => { try { return await run(it, o); } catch (e) { if (e.status) throw e; return say('⚠ ' + e.message); } }; }

    async function autocomplete(it) {
        const gid = it.guild_id, f = (it.data.options || []).find(o => o.focused) || {};
        if (!gid || f.name !== 'sprachen') return [];
        const q = String(f.value || '').toLowerCase().trim();
        const special = it.data.name === 'ttts' ? [['aus', 'aus – für dich ausschalten'], ['status', 'status – was läuft gerade'], ['skip', 'skip – laufende Ansage überspringen'], ['stopp', 'stopp – Ansagen anhalten']] : [];
        // ausgeschaltet: keine Dienste wecken (sie starten erst bei Bedarf)
        const list = (cfg(gid).on ? await pairs(gid) : []).map(p => [p.from + '-' + p.to, p.from + '-' + p.to + ' · ' + pairLabel(p)]);
        // übliche Paare zuerst
        const top = ['de-en', 'en-de', 'de-de'], rank = v => { const i = top.indexOf(v); return i < 0 ? top.length : i; };
        list.sort((a, b) => rank(a[0]) - rank(b[0]));
        return special.concat(list).filter(([v, l]) => !q || v.startsWith(q) || l.toLowerCase().includes(q)).slice(0, 25).map(([value, name]) => ({ name, value }));
    }

    // ---------------- Dashboard ----------------
    async function status(gid) {
        const a = await available(), g = G.get(gid);
        return { settings: cfg(gid), ready: !missing(), hint: missing(), translator: translator(), voices: a.voices, translate: a.translate,
            names: Object.fromEntries(CODES.map(c => [c, LANGS[c].name])), active: g ? g.people.size : 0, queue: g ? g.queue.length + (g.cur ? 1 : 0) : 0 };
    }
    /** textIds: Kanäle dieses Servers, die es wirklich gibt (ohne altersbeschränkte) */
    function saveSettings(gid, b, textIds) {
        const c = cfg(gid), next = Object.assign({}, c);
        if ('channels' in b) {
            const l = [...new Set((Array.isArray(b.channels) ? b.channels : []).map(String))];
            if (!l.every(x => textIds.includes(x))) throw new Error('Unbekannter oder altersbeschränkter Kanal.');
            next.channels = l.slice(0, 25);
        }
        if ('voicechat' in b) next.voicechat = !!b.voicechat;
        if ('langs' in b) next.langs = [...new Set((Array.isArray(b.langs) ? b.langs : []).map(String))].filter(x => LANGS[x]);
        if ('names' in b) next.names = !!b.names;
        if ('volume' in b) next.volume = Math.max(10, Math.min(150, Math.round(Number(b.volume)) || 100));
        if ('on' in b) next.on = !!b.on;
        if (next.on && !next.channels.length && !next.voicechat) throw new Error('Wähle mindestens einen Textkanal (oder den Text-Chat des Sprachkanals).');
        Object.assign(c, next);
        store.save(gid);
        if (!c.on) stopGuild(gid);
        return c;
    }
    function stop() { for (const t of [...audio.keys()]) unpublish(t); if (server) server.close(); server = null; serverReady = null; }

    return { COMMANDS, H, EPH, autocomplete, onComponent, onGuild, onVoiceState, onMessage, onDelete, onUpdate, onMemberUpdate, status, saveSettings, stop,
        _test: { guild, available, pairs, listen, publish, unpublish, audio } };
}

module.exports = { create, sanitize, cleanName, parsePair, COMMANDS, LANGS, MAX_CHARS };
