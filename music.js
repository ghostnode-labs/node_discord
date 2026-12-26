'use strict';
/*
 * GhostNode-Bot – Musik über Lavalink (v4, ab 4.2 mit DAVE-Verschlüsselung, die Discord für Sprachkanäle verlangt).
 * Ohne npm-Pakete: Lavalink ist ein eigener Dienst (Java) auf dem Server; der Bot spricht nur per fetch + WebSocket mit ihm.
 *  - Der Bot meldet sich per Gateway (op 4) im Sprachkanal an und reicht Sitzung/Token/Endpunkt an Lavalink weiter.
 *  - Warteschlange, Wiederholen, Mischen, Lautstärke, Effekte, „Jetzt läuft“-Nachricht mit Knöpfen, DJ-Rolle, 24/7.
 *  - Verlässt den Kanal von selbst, wenn niemand mehr zuhört oder nichts mehr läuft (außer 24/7 ist an).
 *  - Frei angegebene Links holt der Bot selbst und reicht sie über 127.0.0.1 an Lavalink weiter (relay.js); die bekannten Dienste
 *    (YouTube, SoundCloud, Bandcamp, Twitch, Vimeo) öffnet Lavalink wie bisher. HLS-Sender gibt es nicht.
 *  - Vorlesen (vorlesen.js) nutzt dieselbe Sprachverbindung: acquire/release halten den Kanal, announce() pausiert die Musik für eine
 *    Ansage und setzt sie an derselben Stelle fort. Solange eine Ansage läuft, warten die Musik-Befehle.
 * core = { rest, log, store, voice(gid, channelId|null), botId(), url, password, search }
 */
const COLOR = 0x38d5e6, GOLD = 0xf3c262;
const { execFile } = require('child_process');
const netsafe = require('./netsafe');
const relays = require('./relay');
const localaudio = require('./localaudio');
/** yt-dlp: nur die direkte Audio-Adresse holen (Streamen über Lavalink, es wird nichts gespeichert). bin/cookies kommen aus der Umgebung. */
function ytdlpResolver(bin, cookies) {
    if (!bin) return null;
    return url => new Promise((res, rej) => {
        if (!/^https:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(url)) return rej(new Error('Keine YouTube-Adresse.'));
        const args = ['--no-playlist', '--no-cache-dir', '--no-warnings', '--no-progress', '-f', 'bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio',
            '--print', 'urls', '--print', 'title', '--print', 'uploader', '--print', 'duration'];
        if (cookies) args.push('--cookies', cookies);
        args.push('--', url);
        execFile(bin, args, { timeout: 30000, maxBuffer: 1 << 20, env: Object.assign({}, process.env, { HOME: process.env.BOT_DATA || process.env.HOME || '/tmp' }) }, (e, out, err) => {
            if (e) return rej(new Error(String(err || e.message).split('\n').find(x => /ERROR/.test(x)) || 'yt-dlp fehlgeschlagen'));
            const [u, title, author, dur] = String(out).trim().split('\n');
            if (!/^https:\/\//.test(u || '')) return rej(new Error('yt-dlp lieferte keine Adresse.'));
            res({ url: u, title: title || '', author: author || '', length: Math.round(Number(dur) * 1000) || 0 });
        });
    });
}
const O = { SUB: 1, STR: 3, INT: 4, BOOL: 5 };
const opt = (type, name, description, required = false, extra = {}) => Object.assign({ type, name, description, required }, extra);
const sub = (name, description, options = []) => ({ type: O.SUB, name, description, options });
const MANAGE_GUILD = 1n << 5n, ADMIN = 1n << 3n;
const MAX_QUEUE = 500, MAX_PLAYLIST = 200, IDLE_MS = 3 * 60000, ALONE_MS = 2 * 60000;

/** Effekte = Lavalink-Filter */
const EFFECTS = {
    aus: { label: 'Aus', f: {} },
    bass: { label: 'Bass-Boost', f: { equalizer: [0.25, 0.2, 0.15, 0.1, 0.05].map((gain, band) => ({ band, gain })) } },
    nightcore: { label: 'Nightcore', f: { timescale: { speed: 1.2, pitch: 1.2, rate: 1 } } },
    vaporwave: { label: 'Vaporwave', f: { timescale: { speed: 0.82, pitch: 0.82, rate: 1 } } },
    '8d': { label: '8D', f: { rotation: { rotationHz: 0.2 } } },
    karaoke: { label: 'Karaoke', f: { karaoke: { level: 1, monoLevel: 1, filterBand: 220, filterWidth: 100 } } },
    langsam: { label: 'Langsam', f: { timescale: { speed: 0.85, pitch: 1, rate: 1 } } },
};

const COMMANDS = [
    { name: 'play', description: '🎵 Musik abspielen – Titel, Suchbegriff oder Link (YouTube, SoundCloud, Bandcamp, Twitch, Radio …)', options: [
        opt(O.STR, 'suche', 'Titel, Suchbegriff oder Link', true, { max_length: 300 }), opt(O.BOOL, 'vorne', 'Als Nächstes spielen statt hinten anstellen')] },
    { name: 'musik', description: '🎵 Musik steuern', options: [
        sub('jetzt', 'Was gerade läuft'),
        sub('warteschlange', 'Die nächsten Titel', [opt(O.INT, 'seite', 'Seite', false, { min_value: 1, max_value: 50 })]),
        sub('pause', 'Pause / weiter'),
        sub('skip', 'Titel überspringen', [opt(O.INT, 'bis', 'Bis zu diesem Platz in der Warteschlange springen', false, { min_value: 1, max_value: MAX_QUEUE })]),
        sub('stopp', 'Stoppen und Warteschlange leeren'),
        sub('lautstaerke', 'Lautstärke 1–150', [opt(O.INT, 'wert', 'Prozent', true, { min_value: 1, max_value: 150 })]),
        sub('wiederholen', 'Wiederholen: aus, Titel, Warteschlange', [opt(O.STR, 'modus', 'Modus', true, { choices: [{ name: 'aus', value: 'off' }, { name: 'Titel', value: 'track' }, { name: 'Warteschlange', value: 'queue' }] })]),
        sub('mischen', 'Warteschlange mischen'),
        sub('entfernen', 'Titel aus der Warteschlange nehmen', [opt(O.INT, 'platz', 'Platz in der Warteschlange', true, { min_value: 1, max_value: MAX_QUEUE })]),
        sub('springen', 'Im Titel springen (z. B. 1:30)', [opt(O.STR, 'zeit', 'mm:ss oder Sekunden', true, { max_length: 10 })]),
        sub('effekt', 'Klang-Effekt', [opt(O.STR, 'name', 'Effekt', true, { choices: Object.entries(EFFECTS).map(([value, e]) => ({ name: e.label, value })) })]),
        sub('verlassen', 'Bot verlässt den Sprachkanal'),
    ] },
];

const fmt = ms => { if (!ms || ms < 0 || ms > 1e12) return 'LIVE'; const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? h + ':' + String(m).padStart(2, '0') + ':' + x : m + ':' + x; };
const parseTime = t => { t = String(t || '').trim(); if (/^\d+$/.test(t)) return Number(t) * 1000; const p = t.split(':').map(Number); if (p.some(n => !Number.isFinite(n) || n < 0)) return -1; return p.reduce((a, n) => a * 60 + n, 0) * 1000; };
const isUrl = s => /^https?:\/\/\S+$/i.test(s);
/** Links, die Lavalink sicher mit der eigenen Quelle des Dienstes öffnet: nur diese Pfade gehen ohne Prüfung durch, alles andere wird geprüft */
const KNOWN = [/^https?:\/\/((www|m|music)\.)?youtube\.com\/(watch\?(\S*&)?(v=[\w-]{11}|list=[\w-]+)|playlist\?(\S*&)?list=[\w-]+|(shorts|live|embed)\/[\w-]{11}([/?#]|$))/, /^https?:\/\/(www\.)?youtu\.be\/[\w-]{11}([/?#]|$)/,
    /^https?:\/\/((www|m)\.)?soundcloud\.com\/[\w-]+\/(sets\/)?[\w:-]+(\/s-[\w-]+)?\/?(\?\S*)?$/, /^https:\/\/on\.soundcloud\.com\/[\w-]+\/?(\?\S*)?$/,
    /^https?:\/\/([\w-]+\.)?bandcamp\.com\/(track|album)\/[\w-]+\/?(\?\S*)?$/, /^https:\/\/((www|go|m)\.)?twitch\.tv\/\w+$/, /^https?:\/\/vimeo\.com\/\d+(\?\S*)?$/];
const known = q => { try { const u = new URL(q); return !u.port && !u.username && !u.password && KNOWN.some(r => r.test(u.href)); } catch (e) { return false; } };
const NO_LINK = 'Dieser Link lässt sich nicht abspielen. Erlaubt sind öffentlich erreichbare http- und https-Adressen.';
const NO_HLS = 'HLS-Sender (m3u8) werden nicht unterstützt. Bitte nimm den direkten Stream-Link des Senders (MP3, AAC oder Ogg).';
const NO_LOCAL = 'Eigene Links gehen nur, wenn der Musik-Dienst auf demselben Server läuft wie der Bot.';
/** Die interne Adresse steht nie in Protokollen (Lavalink nennt sie in Fehlermeldungen) */
const hide = v => (typeof v === 'string' ? v.replace(/https?:\/\/127\.0\.0\.1:\d+\/r\/[0-9a-f]*/g, '(eigener Link)').replace(/\/r\/[0-9a-f]{16,}/g, '/r/…') : v);
/** Was nach einem Titel oder Namen aussieht? (Lavalink liefert sonst „Unknown title“ oder die abgerufene Adresse) */
const real = v => !!v && !/^unknown( title| artist)?$/i.test(v) && !/127\.0\.0\.1|\/r\/[0-9a-f]{16}/.test(v);
const fileName = u => { try { return decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '').replace(/[@<>`*_~|[\]()\\]/g, ' ').trim(); } catch (e) { return ''; } };
const cut = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const bar = (pos, len, n = 18) => { if (!len || len > 1e12) return '🔴 LIVE'; const k = Math.max(0, Math.min(n - 1, Math.round(pos / len * (n - 1)))); return '▬'.repeat(k) + '🔘' + '▬'.repeat(n - 1 - k); };

function create(core) {
    const { rest, store } = core;
    const log = (...a) => core.log(...a.map(hide));
    const ytdlp = core.ytdlp || ytdlpResolver(core.ytdlpBin, core.ytdlpCookies);
    const net = Object.assign({ target: netsafe.safeTarget, check: netsafe.checkTarget }, core.netsafe);   // Prüfung fremder Adressen (Tests: Attrappe)
    const base = String(core.url || '').replace(/\/+$/, '');
    const enabled = () => !!(base && core.password);
    const local = () => { try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname); } catch (e) { return false; } };
    const S = new Map();   // guildId → Zustand
    const VS = new Map();  // guildId → Map(userId → { ch, bot })
    let ws = null, sid = '', wsOk = false, retry = 1000, stopped = false, stats = null, annNo = 0;
    const hooks = {};   // gone(gid): die Sprachverbindung eines Servers wurde beendet (vorlesen.js)
    // Weiterreichung freier Links: eine Adresse gilt nur, solange ihr Titel läuft oder wartet
    const ownServer = core.audioServer ? null : localaudio.create();
    const relay = relays.create(Object.assign({ server: core.audioServer || ownServer, log, live: token => [...S.values()].some(s => (s.cur && s.cur.relay === token) || s.queue.some(t => t.relay === token)) }, core.relay));

    const st = gid => {
        if (!S.has(gid)) S.set(gid, { gid, vc: '', text: '', queue: [], cur: null, loop: 'off', paused: false, pos: 0, posAt: 0, volume: 0, effect: 'aus', voice: {}, np: null, idle: null, alone: null, joined: false, hold: false, ann: null, resume: false, joinNo: 0, chain: Promise.resolve() });
        return S.get(gid);
    };
    const cfg = gid => { const d = store.get(gid); d.music = Object.assign({ dj: '', volume: 80, stay: false, announce: true, channel: '' }, d.music || {}); return d.music; };

    // ---------------- Lavalink ----------------
    async function ll(method, path, body) {
        if (!enabled()) throw new Error('Musik ist auf diesem Bot nicht eingerichtet (Lavalink fehlt).');
        let r;
        try { r = await fetch(base + '/v4' + path, { method, headers: { Authorization: core.password, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) }); }
        catch (e) { throw new Error('Musik-Server (Lavalink) nicht erreichbar.'); }
        if (r.status === 204) return null;
        const j = await r.json().catch(() => null);
        if (!r.ok) { log('Lavalink:', 'HTTP ' + r.status, cut(j && (j.message || j.error), 200)); throw new Error('Der Musik-Server meldet einen Fehler – bitte gleich nochmal.'); }
        return j;
    }
    const player = (gid, body, noReplace) => { if (!sid) throw new Error('Musik-Server verbindet gerade – bitte gleich nochmal.'); return ll('PATCH', '/sessions/' + sid + '/players/' + gid + (noReplace ? '?noReplace=true' : ''), body); };

    function connect() {
        if (!enabled() || stopped) return;
        const u = base.replace(/^http/, 'ws') + '/v4/websocket';
        const headers = { Authorization: core.password, 'User-Id': String(core.botId() || ''), 'Client-Name': 'GhostNode-Bot/' + require('./package.json').version };
        if (sid) headers['Session-Id'] = sid;
        if (!headers['User-Id']) { setTimeout(connect, 2000); return; }   // erst nach READY bekannt
        let w;
        try { w = ws = new WebSocket(u, { headers }); } catch (e) { log('Lavalink:', e.message); return setTimeout(connect, retry); }
        w.onmessage = ev => { let m; try { m = JSON.parse(String(ev.data)); } catch (e) { return; } onLL(m).catch(e => log('Lavalink-Ereignis:', e.message)); };
        w.onclose = () => { if (ws !== w) return; wsOk = false; if (stopped) return; setTimeout(connect, retry); retry = Math.min(retry * 2, 60000); };
        w.onerror = () => { /* onclose folgt */ };
    }
    async function onLL(m) {
        if (m.op === 'ready') {
            const resumed = !!m.resumed; sid = m.sessionId; wsOk = true; retry = 1000;
            log('Lavalink verbunden' + (resumed ? ' (fortgesetzt)' : ''));
            await ll('PATCH', '/sessions/' + sid, { resuming: true, timeout: 90 }).catch(() => {});
            // neuer Lavalink: Sprachverbindung neu übergeben – auch ohne Titel (Vorlesen, 24/7, Leerlauf)
            if (!resumed) for (const s of S.values()) {
                if (s.ann) s.ann.end('abgebrochen');
                if (s.joined && s.voice.token) await (s.cur ? restore(s) : player(s.gid, { voice: voiceData(s) })).catch(e => log('Musik wiederherstellen:', e.message));
            }
            return;
        }
        if (m.op === 'stats') { stats = { players: m.players, playing: m.playingPlayers, uptime: m.uptime, cpu: m.cpu && m.cpu.lavalinkLoad }; return; }
        if (m.op === 'playerUpdate') { const s = S.get(m.guildId); if (s && m.state && !s.ann) { s.pos = m.state.position || 0; s.posAt = Date.now(); if (s.pos > 3000) s.fails = s.skips = 0; } return; }
        if (m.op !== 'event') return;
        const s = S.get(m.guildId); if (!s) return;
        // Ansage: ihre Ereignisse beenden nur die Ansage und rühren die Warteschlange nie an (Fehlermeldungen nicht protokollieren)
        const ann = m.track && m.track.userData && m.track.userData.gnTts;
        if (ann) {
            if (s.ann && s.ann.id === ann) {
                if (m.type === 'TrackEndEvent' && m.reason !== 'replaced') s.ann.end(m.reason === 'finished' ? 'ok' : 'fehler');
                else if (m.type === 'TrackExceptionEvent' || m.type === 'TrackStuckEvent') { log('Vorlesen: Wiedergabe fehlgeschlagen', s.gid); s.ann.end('fehler'); }
            }
            return;
        }
        // Ende nur einmal und nur für den Titel, der wirklich noch läuft: sonst überspringt ein zweites oder spätes Ereignis den nächsten
        const over = () => {
            const no = m.track && m.track.userData && m.track.userData.gnNo;
            if (!s.cur || (s.live !== undefined && s.live !== s.cur) || (no && no !== s.playNo)) return false;   // null = schon beendet oder noch in Prüfung
            s.live = null; return true;
        };
        if (m.type === 'TrackStartEvent' && s.resume) { s.resume = false; return; }   // fortgesetzter Titel: keine neue „Jetzt läuft“-Nachricht
        switch (m.type) {
            case 'TrackStartEvent': s.pos = 0; s.posAt = Date.now(); s.paused = false; clearTimeout(s.idle); s.idle = null; if (cfg(s.gid).announce) await nowPlaying(s).catch(() => {}); return;
            case 'TrackEndEvent':
                if (m.reason === 'replaced' || m.reason === 'cleanup') return;
                if (!over()) return;
                if (m.reason === 'loadFailed') return failed(s);
                return next(s, false);
            case 'TrackExceptionEvent': {
                const msg = String(m.exception && m.exception.message || '?');
                log('Musik-Fehler', s.gid, msg.split('\n')[0]);
                s.fails = (s.fails || 0) + 1; s.lastErr = msg;
                return;
            }
            case 'TrackStuckEvent': return over() ? next(s, true) : undefined;
            case 'WebSocketClosedEvent':
                if ([4014, 4006, 4009].includes(m.code)) { log('Musik: Sprachverbindung getrennt (' + m.code + ')', s.gid); if (m.code === 4014) await cleanup(s, false); }
                return;
        }
    }
    /** Titel ließ sich nicht abspielen: YouTube → gleicher Titel über SoundCloud; Meldungen gebündelt statt eine pro Titel */
    const LOGIN = /requires login|sign in|confirm you.?re not a bot|login required/i;
    function shortErr(e) {
        if (LOGIN.test(e || '')) return 'YouTube verlangt eine Anmeldung';
        return 'nicht abspielbar';   // Einzelheiten stehen nur im Protokoll
    }
    async function failed(s) {
        const prev = s.cur, err = s.lastErr || ''; s.lastErr = '';
        if (prev && !prev.alt && prev.src === 'youtube' && prev.uri && ytdlp) {
            const y = await ytdlp(prev.uri).then(async v => { await net.check(v.url); return v; }).catch(e => { log('yt-dlp:', e.message); return null; });
            const r = y && await ll('GET', '/loadtracks?identifier=' + encodeURIComponent(y.url)).catch(() => null);
            const t = r && r.loadType === 'track' && r.data;
            if (t) {
                s.queue.unshift(Object.assign({}, prev, { encoded: t.encoded, src: 'youtube (yt-dlp)', alt: true, viaYtdlp: true, seek: !!t.info.isSeekable }));
                if (!s.ytNote && s.text) { s.ytNote = true; send(s.text, { content: '↪ ' + shortErr(err) + ' – ich spiele YouTube-Titel jetzt über yt-dlp.' }); }
                return next(s, true);
            }
        }
        if (prev && !(prev.alt && !prev.viaYtdlp) && /^youtube/.test(prev.src) && prev.title) {
            const q = (prev.author && !/ - Topic$/.test(prev.author) ? prev.author + ' ' : prev.author ? prev.author.replace(/ - Topic$/, '') + ' ' : '') + prev.title;
            const r = await ll('GET', '/loadtracks?identifier=' + encodeURIComponent('scsearch:' + cut(q, 150))).catch(() => null);
            const t = r && r.loadType === 'search' && r.data && r.data[0];
            if (t) {
                const alt = { encoded: t.encoded, title: cut(t.info.title, 200), author: cut(t.info.author, 100), length: t.info.isStream ? 0 : t.info.length, uri: t.info.uri || '', art: t.info.artworkUrl || '', src: t.info.sourceName || 'soundcloud', seek: !!t.info.isSeekable, by: prev.by, alt: true, viaSc: true };
                s.queue.unshift(alt);
                if (!s.altNote && s.text) { s.altNote = true; send(s.text, { content: '↪ ' + shortErr(err) + ' – ich spiele solche Titel ersatzweise über SoundCloud.' }); }
                return next(s, true);
            }
        }
        const n = s.skips = (s.skips || 0) + 1;
        if (s.text) {
            if (n <= 1) send(s.text, { content: '⚠ Übersprungen: **' + cut(prev ? prev.title : '?', 80) + '** – ' + shortErr(err) + '.' });
            else if (n === 3) send(s.text, { content: '⚠ Mehrere Titel nicht abspielbar (' + shortErr(err) + '). Ich überspringe sie ab jetzt still.' + (LOGIN.test(err) ? '\nServer-Admin: `ghostnode musik-login` meldet den Musik-Dienst bei YouTube an.' : '') });
        }
        if (n >= 8) {
            s.queue = []; s.fails = s.skips = 0;
            if (s.text) send(s.text, { content: '⏹ 8 Titel hintereinander nicht abspielbar – Warteschlange gestoppt.' + (LOGIN.test(err) ? ' YouTube blockiert gerade (Anmeldung nötig).' : '') });
        }
        return next(s, true);
    }
    /** Frei angegebene Adressen unmittelbar vor dem Abspielen noch einmal prüfen (sie können inzwischen woandershin zeigen) */
    async function trackOk(t) {
        if (t.src !== 'http') return true;
        for (let i = 0; ; i++) {
            try { await net.check(t.uri); return true; }
            catch (e) {
                if (!e.blocked && i < 1) { await new Promise(r => setTimeout(r, 1000)); continue; }   // Namensauflösung kurz gestört: ein zweiter Versuch
                log('Musik: Adresse nicht erlaubt:', e.message); return false;
            }
        }
    }
    /** gehört der Titel nach einer Wartezeit noch hierher? (Stopp, Überspringen, Verlassen inzwischen) */
    const still = (s, t) => s.cur === t && s.joined;
    function skipped(s, t, go) {   // go: in der Titelwechsel-Kette „advance“, sonst „next“ (sonst wartet die Kette auf sich selbst)
        s.skips = (s.skips || 0) + 1;
        if (s.text && s.skips <= 1) send(s.text, { content: '⚠ Übersprungen: **' + cut(t.title, 80) + '** – gerade nicht abspielbar.' });
        return go(s, true);
    }
    /** höchstens 1 Link-Prüfung je Person, 2 je Server, 4 insgesamt */
    const busy = new Map();
    async function limited(gid, uid, fn) {
        const keys = [['u' + uid, 1], ['g' + gid, 2], ['alle', 4]];
        if (keys.some(([k, max]) => (busy.get(k) || 0) >= max)) throw new Error('Gerade werden schon Links geprüft – bitte gleich nochmal.');
        for (const [k] of keys) busy.set(k, (busy.get(k) || 0) + 1);
        try { return await fn(); } finally { for (const [k] of keys) { const n = busy.get(k) - 1; if (n > 0) busy.set(k, n); else busy.delete(k); } }
    }
    const voiceData = s => ({ token: s.voice.token, endpoint: s.voice.endpoint, sessionId: s.voice.sessionId, channelId: s.voice.channelId });
    /** Titel-Angabe an Lavalink mit laufender Nummer: die Ereignisse tragen sie zurück (over) */
    const playing = (s, t) => ({ encoded: t.encoded, userData: { gnNo: s.playNo = (s.playNo || 0) + 1 } });
    async function restore(s) {
        const t = s.cur;
        await player(s.gid, { voice: voiceData(s) });   // zuerst die Sprachverbindung: auch der nächste Titel braucht sie
        const ok = await trackOk(t);
        await quiet(s);   // eine während der Prüfung begonnene Ansage zu Ende sprechen lassen
        if (!still(s, t)) return;
        if (!ok) return skipped(s, t, next);
        s.live = t;
        await player(s.gid, { track: playing(s, s.cur), position: s.pos, paused: s.paused, volume: s.volume || cfg(s.gid).volume, filters: EFFECTS[s.effect] ? EFFECTS[s.effect].f : {} });
    }

    // ---------------- Sprachkanal ----------------
    function onVoiceState(v) {
        if (!v.guild_id) return;
        const m = VS.get(v.guild_id) || new Map(); VS.set(v.guild_id, m);
        if (v.channel_id) m.set(v.user_id, { ch: v.channel_id, bot: !!(v.member && v.member.user && v.member.user.bot) }); else m.delete(v.user_id);
        const s = S.get(v.guild_id);
        if (v.user_id === String(core.botId())) {
            if (!s) return;
            if (!v.channel_id) {
                // Solange für diesen Beitritt noch kein eigener Kanal-Zustand da ist, gehört „verlassen“ zum vorigen Kanal; danach ist es echt (Rauswurf)
                if (s.joined && !(s.joining && !s.arrived)) { if (s.joinFail) s.joinFail(); cleanup(s, false).catch(() => {}); }
                return;
            }
            if (v.channel_id === s.vc) s.arrived = true;
            s.vc = v.channel_id; s.voice.sessionId = v.session_id; s.voice.channelId = v.channel_id; pushVoice(s);
        }
        if (s && s.vc) checkAlone(s);
    }
    function onVoiceServer(v) {
        const s = S.get(v.guild_id); if (!s || !v.endpoint) return;
        s.voice.token = v.token; s.voice.endpoint = v.endpoint; pushVoice(s);
    }
    function onGuild(g) {   // GUILD_CREATE: wer ist gerade in Sprachkanälen?
        const m = new Map();
        for (const v of g.voice_states || []) m.set(v.user_id, { ch: v.channel_id, bot: false });
        for (const mem of g.members || []) if (mem.user && mem.user.bot && m.has(mem.user.id)) m.get(mem.user.id).bot = true;
        VS.set(g.id, m);
    }
    const voiceOf = (gid, uid) => { const m = VS.get(gid); const x = m && m.get(uid); return x ? x.ch : ''; };
    const listeners = (gid, ch) => { const m = VS.get(gid); if (!m) return 0; let n = 0; for (const [uid, x] of m) if (x.ch === ch && !x.bot && uid !== String(core.botId())) n++; return n; };
    function pushVoice(s) {
        const v = s.voice;
        if (!v.token || !v.endpoint || !v.sessionId || !v.channelId) return;
        if (v.pushed === v.token + v.sessionId + v.channelId) return;
        v.pushed = v.token + v.sessionId + v.channelId;
        player(s.gid, { voice: { token: v.token, endpoint: v.endpoint, sessionId: v.sessionId, channelId: v.channelId } })
            .then(() => { if (s.waitVoice) { const w = s.waitVoice; s.waitVoice = null; w(); } })
            .catch(e => log('Musik Sprachverbindung:', e.message));
    }
    function join(s, ch) {
        if (s.joining && s.vc === ch) return s.joining;   // gleichzeitig: auf denselben Beitritt warten
        if (s.vc === ch && s.joined && s.voice.pushed) return Promise.resolve();
        if (s.joinFail) s.joinFail();
        s.joinNo++; s.joined = true; s.vc = ch; s.arrived = false;
        const no = () => new Error('Sprachkanal: keine Antwort von Discord (Rechte „Verbinden“/„Sprechen“?).');
        const p = new Promise((res, rej) => {
            const done = () => { clearTimeout(timer); s.joining = s.joinFail = null; };
            const ok = () => { done(); res(); };
            const fail = () => { if (s.waitVoice === ok) s.waitVoice = null; done(); rej(no()); };
            const timer = setTimeout(fail, 12000);
            s.waitVoice = ok; s.joinFail = fail;
        });
        s.joining = p;
        core.voice(s.gid, ch);
        return p;
    }
    function checkAlone(s) {
        if (cfg(s.gid).stay) { clearTimeout(s.alone); s.alone = null; return; }
        if (listeners(s.gid, s.vc) > 0) { clearTimeout(s.alone); s.alone = null; return; }
        if (s.alone) return;
        s.alone = setTimeout(() => { s.alone = null; if (listeners(s.gid, s.vc) === 0) { if (s.text) send(s.text, { content: '👋 Niemand mehr im Sprachkanal – ich mache Pause.' }); cleanup(s, true).catch(() => {}); } }, ALONE_MS);
    }
    async function cleanup(s, leave) {
        clearTimeout(s.idle); clearTimeout(s.alone); s.idle = s.alone = null;
        s.queue = []; s.cur = null; s.paused = false; s.joined = false; s.hold = false; s.resume = false; s.joining = null;
        if (s.ann) s.ann.end('weg');
        if (hooks.gone) hooks.gone(s.gid);
        // alles bis hierher ohne Warten: ein neuer Beitritt während des DELETE wird nicht mehr überschrieben oder getrennt
        const gone = sid ? ll('DELETE', '/sessions/' + sid + '/players/' + s.gid).catch(() => {}) : null;
        if (leave) core.voice(s.gid, null);
        s.voice = {}; s.vc = '';
        await gone;
        await dropNp(s);
    }

    // ---------------- Vorlesen (gleiche Sprachverbindung) ----------------
    const quiet = async s => { while (s.ann) await s.ann.done; };
    /** Kanal, in dem der Bot gerade gebraucht wird, falls nicht ch (sonst '') – Musik, Warteschlange, 24/7 oder Vorlesen */
    function busyElsewhere(gid, ch) {
        const s = S.get(gid);
        return s && s.joined && s.vc && s.vc !== ch && (s.cur || s.queue.length || s.hold || s.joining || cfg(gid).stay) ? s.vc : '';
    }
    /** Fürs Vorlesen in ch beitreten und den Kanal halten */
    async function acquire(gid, ch) {
        if (!enabled() || !sid) throw new Error('Der Musik-Dienst (Lavalink) ist gerade nicht bereit.');
        const other = busyElsewhere(gid, ch);
        if (other) throw Object.assign(new Error('Ich bin gerade in <#' + other + '>.'), { busy: other });
        const s = st(gid);
        clearTimeout(s.idle); s.idle = null; s.hold = true;
        const joined = join(s, ch), no = s.joinNo;
        try { await joined; }
        catch (e) { if (s.joinNo === no && !s.cur && !s.queue.length) await cleanup(s, true); throw e; }   // nur den eigenen Beitritt aufräumen
    }
    /** Vorlesen braucht den Kanal nicht mehr: ohne Musik verlässt der Bot ihn (außer 24/7) */
    async function release(gid) {
        const s = S.get(gid); if (!s || !s.hold) return;
        await quiet(s);
        if (!s.hold) return;
        s.hold = false;
        if (s.joined && !s.cur && !s.queue.length && !cfg(gid).stay) await cleanup(s, true);
    }
    /** Ansage von einer kurzlebigen Adresse abspielen; stillWanted() wird direkt vor dem Abspielen gefragt. Rückgabe 'ok' | 'fehler' | 'zeit' | 'abgebrochen' | 'weg'. */
    async function announce(gid, url, volume, maxMs = 60000, stillWanted = null) {
        const s = S.get(gid);
        if (!s || !s.joined) return 'weg';
        const r = await ll('GET', '/loadtracks?identifier=' + encodeURIComponent(url));
        if (!r || r.loadType !== 'track') return 'fehler';
        await quiet(s);
        if (stillWanted && !(await stillWanted())) return 'abgebrochen';   // gelöscht, übersprungen, verlassen … während des Ladens
        if (!s.joined) return 'weg';
        const had = s.cur && s.live === s.cur ? { track: s.cur, pos: position(s), paused: s.paused } : null;
        const id = 'a' + (++annNo);
        let finish, finished;
        const result = new Promise(res => { finish = res; });
        const done = new Promise(res => { finished = res; });
        const timer = setTimeout(() => finish('zeit'), maxMs);
        s.ann = { id, done, end: finish };
        clearTimeout(s.idle); s.idle = null;
        let out = 'fehler';
        try {
            await player(gid, { track: { encoded: r.data.encoded, userData: { gnTts: id } }, paused: false, volume, filters: {} });
            out = await result;
        } finally {
            clearTimeout(timer);
            try {
                if (out !== 'weg' && s.joined && sid) {
                    const vol = s.volume || cfg(gid).volume, filters = EFFECTS[s.effect] ? EFFECTS[s.effect].f : {};
                    if (had && s.cur === had.track && s.live === had.track) {   // Musik an derselben Stelle fortsetzen (Live-Streams ohne Sprung)
                        s.resume = true; s.pos = had.pos; s.posAt = Date.now(); s.paused = had.paused;
                        await player(gid, Object.assign({ track: playing(s, s.cur), paused: had.paused, volume: vol, filters }, s.cur.length && s.cur.seek ? { position: Math.round(had.pos) } : {}));
                    } else await player(gid, { track: { encoded: null }, volume: vol, filters });
                }
            } catch (e) { log('Musik fortsetzen:', e.message); s.resume = false; }
            s.ann = null; finished();
        }
        return out;
    }
    const abortAnnounce = gid => { const s = S.get(gid); if (s && s.ann) s.ann.end('abgebrochen'); };
    const channelOf = gid => { const s = S.get(gid); return s && s.joined ? s.vc : ''; };

    // ---------------- Abspielen ----------------
    async function resolve(q, uid, gid) {
        const tryLoad = async id => { const r = await ll('GET', '/loadtracks?identifier=' + encodeURIComponent(id)); return r; };
        let r;
        if (isUrl(q) && known(q)) r = await tryLoad(new URL(q).href);
        else if (isUrl(q)) r = await limited(gid, uid, () => relayed(q, gid, tryLoad));
        else {
            const order = [...new Set([core.search || 'ytsearch', 'ytmsearch', 'scsearch'])];
            for (const src of order) { r = await tryLoad(src + ':' + q).catch(() => null); if (r && r.loadType === 'search' && r.data && r.data.length) break; }
        }
        if (!r) throw new Error('Suche fehlgeschlagen.');
        const mk = t => ({ relay: t.relay, encoded: t.encoded, title: cut(t.info.title, 200), author: cut(t.info.author, 100), length: t.info.isStream ? 0 : t.info.length, uri: t.info.uri || '', art: t.info.artworkUrl || '', src: t.info.sourceName || '', seek: !!t.info.isSeekable, by: uid });
        switch (r.loadType) {
            case 'track': return { tracks: [mk(r.data)] };
            case 'search': return { tracks: r.data.length ? [mk(r.data[0])] : [] };
            case 'playlist': return { tracks: r.data.tracks.slice(0, MAX_PLAYLIST).map(mk), playlist: r.data.info && r.data.info.name, total: r.data.tracks.length };
            case 'error': log('Musik nicht ladbar:', cut(r.data && r.data.message || '?', 200)); throw new Error(isUrl(q) ? NO_LINK : 'Das ließ sich nicht laden – bitte anders suchen.');
            default: return { tracks: [] };
        }
    }
    /** freier Link: prüfen, Endadresse merken und Lavalink nur die Weiterreichung laden lassen; Anzeige mit dem ursprünglichen Link */
    async function relayed(q, gid, tryLoad) {
        if (!local()) throw new Error(NO_LOCAL);
        let target, shown;
        try { shown = new URL(q); target = await net.target(q, { noHls: true }); }
        catch (e) { if (e.hls) throw new Error(NO_HLS); log('Musik: Adresse abgelehnt:', e.blocked ? 'gesperrt' : 'nicht erreichbar'); throw new Error(NO_LINK); }
        const token = relay.add(gid, target);
        const r = await tryLoad(await relay.url(token)).catch(e => { relay.drop(token); throw e; });
        const e = relay.info(token);
        if (!r || r.loadType !== 'track') {
            relay.drop(token);
            if (e && e.why === 'Liste') throw new Error(NO_HLS);
            throw new Error(NO_LINK);
        }
        const i = r.data.info, host = shown.hostname;
        const title = real(i.title) ? i.title : (e && e.icyName) || fileName(shown) || host;
        return { loadType: 'track', data: { relay: token, encoded: r.data.encoded, info: { title, author: real(i.author) ? i.author : host, length: i.length, isStream: i.isStream, isSeekable: i.isSeekable, uri: shown.href, sourceName: 'http', artworkUrl: '' } } };
    }
    async function start(s, t) {
        await quiet(s);
        s.resume = false; s.live = null;
        s.cur = t; s.pos = 0; s.posAt = Date.now(); s.paused = false;
        const no = s.no = (s.no || 0) + 1, ok = await trackOk(t);
        await quiet(s);
        if (!still(s, t) || s.no !== no) return;
        if (!ok) return skipped(s, t, advance);
        s.live = t;   // ab hier darf eine Ansage diesen Titel fortsetzen (vorher ist er nicht geprüft bzw. nicht gestartet)
        await player(s.gid, { track: playing(s, t), paused: false, volume: s.volume || cfg(s.gid).volume, filters: EFFECTS[s.effect] ? EFFECTS[s.effect].f : {} });
    }
    // Titelwechsel je Server nacheinander: sonst starten zwei gleichzeitige Aufrufe zwei Titel und einer geht verloren
    const serial = (s, fn) => { const run = s.chain.then(fn); s.chain = run.then(() => {}, () => {}); return run; };
    const next = (s, failed) => serial(s, () => advance(s, failed));
    async function advance(s, failed) {
        await quiet(s);
        const prev = s.cur;
        if (prev && !failed) { if (s.loop === 'track') return start(s, prev); if (s.loop === 'queue') s.queue.push(prev); }
        const t = s.queue.shift();
        if (!t) {
            s.cur = null; await dropNp(s);
            if (!cfg(s.gid).stay) { clearTimeout(s.idle); s.idle = setTimeout(() => { if (!s.cur && !s.hold) { if (s.text) send(s.text, { content: '⏹ Warteschlange leer – bis später!' }); cleanup(s, true).catch(() => {}); } }, IDLE_MS); }
            return;
        }
        return start(s, t);
    }
    async function play(gid, uid, ch, q, textCh, front) {
        const s = st(gid);
        const free = () => { if (s.vc && s.joined && s.vc !== ch && (s.cur || s.queue.length || s.hold || s.joining)) throw new Error('Ich bin gerade in <#' + s.vc + '> – komm dorthin.'); };
        free();
        const r = await resolve(q, uid, gid);
        free();   // die Suche dauert: inzwischen kann der Bot anderswo gebraucht werden
        if (!r.tracks.length) throw new Error('Nichts gefunden für „' + cut(q, 80) + '“.');
        if (s.queue.length + r.tracks.length > MAX_QUEUE) for (const t of r.tracks) if (t.relay) relay.drop(t.relay);
        if (s.queue.length + r.tracks.length > MAX_QUEUE) throw new Error('Warteschlange voll (höchstens ' + MAX_QUEUE + ').');
        if (textCh) s.text = textCh;
        if (!s.volume) s.volume = cfg(gid).volume;
        try {
            await join(s, ch);
            if (front) s.queue.unshift(...r.tracks); else s.queue.push(...r.tracks);
        } finally { for (const t of r.tracks) if (t.relay) relay.settle(t.relay); }   // ab jetzt zählt allein die Warteschlange
        await quiet(s);
        const started = await serial(s, async () => { if (s.cur) return false; await advance(s); return true; });
        return { r, started, s };
    }

    // ---------------- Nachrichten ----------------
    const send = (ch, d) => rest('POST', '/channels/' + ch + '/messages', Object.assign({ allowed_mentions: { parse: [] } }, d)).catch(e => { log('Musik-Nachricht:', e.message); return null; });
    const position = s => s.cur ? Math.min(s.cur.length || Infinity, s.pos + (s.paused ? 0 : Date.now() - s.posAt)) : 0;
    function npEmbed(s) {
        const t = s.cur; if (!t) return { embeds: [{ color: COLOR, description: '⏹ Gerade läuft nichts.' }] };
        const p = position(s);
        return { embeds: [{ color: COLOR, author: { name: s.paused ? '⏸ Pausiert' : '🎵 Jetzt läuft' }, title: cut(t.title, 250), url: t.uri || undefined,
            description: '**' + cut(t.author, 100) + '**\n\n' + bar(p, t.length) + '\n`' + fmt(p) + ' / ' + fmt(t.length) + '`',
            thumbnail: t.art ? { url: t.art } : undefined,
            fields: [{ name: 'Gewünscht von', value: '<@' + t.by + '>', inline: true }, { name: 'Warteschlange', value: s.queue.length + ' Titel', inline: true },
                { name: 'Modus', value: ({ off: '➡ normal', track: '🔂 Titel', queue: '🔁 Warteschlange' })[s.loop] + ' · 🔊 ' + (s.volume || 80) + ' %' + (s.effect !== 'aus' ? ' · ✨ ' + EFFECTS[s.effect].label : ''), inline: true }],
            footer: { text: 'GhostBot · ' + (t.src || 'Musik') } }], components: buttons(s) };
    }
    const buttons = s => [{ type: 1, components: [
        { type: 2, style: 2, emoji: { name: s.paused ? '▶️' : '⏸️' }, custom_id: 'mu:pause' },
        { type: 2, style: 2, emoji: { name: '⏭️' }, custom_id: 'mu:skip' },
        { type: 2, style: 4, emoji: { name: '⏹️' }, custom_id: 'mu:stop' },
        { type: 2, style: s.loop === 'off' ? 2 : 1, emoji: { name: s.loop === 'track' ? '🔂' : '🔁' }, custom_id: 'mu:loop' },
        { type: 2, style: 2, emoji: { name: '🔀' }, custom_id: 'mu:shuffle' },
    ] }, { type: 1, components: [
        { type: 2, style: 2, emoji: { name: '🔉' }, custom_id: 'mu:voldown' },
        { type: 2, style: 2, emoji: { name: '🔊' }, custom_id: 'mu:volup' },
        { type: 2, style: 2, label: 'Warteschlange', emoji: { name: '📜' }, custom_id: 'mu:queue' },
    ] }];
    async function nowPlaying(s) {
        if (!s.text || !s.cur) return;
        await dropNp(s);
        const m = await send(s.text, npEmbed(s));
        s.np = m ? { ch: s.text, id: m.id } : null;
    }
    async function dropNp(s) { if (s.np) { const n = s.np; s.np = null; await rest('DELETE', '/channels/' + n.ch + '/messages/' + n.id).catch(() => {}); } }
    function queueEmbed(s, page = 1) {
        const per = 10, pages = Math.max(1, Math.ceil(s.queue.length / per)); page = Math.min(Math.max(1, page), pages);
        const total = s.queue.reduce((a, t) => a + (t.length || 0), 0);
        const lines = s.queue.slice((page - 1) * per, page * per).map((t, i) => '`' + String((page - 1) * per + i + 1).padStart(2, ' ') + '.` ' + (t.uri ? '[' + cut(t.title, 60).replace(/[[\]]/g, '') + '](' + t.uri + ')' : cut(t.title, 60)) + ' · `' + fmt(t.length) + '`');
        return { embeds: [{ color: GOLD, title: '📜 Warteschlange', description: (s.cur ? '**Jetzt:** ' + cut(s.cur.title, 80) + '\n\n' : '') + (lines.join('\n') || '_leer_'),
            footer: { text: 'Seite ' + page + '/' + pages + ' · ' + s.queue.length + ' Titel · ' + fmt(total) } }] };
    }

    // ---------------- Rechte ----------------
    function isDj(gid, member) {
        const c = cfg(gid);
        if (!c.dj) return true;
        try { const p = BigInt(member.permissions || 0); if ((p & ADMIN) === ADMIN || (p & MANAGE_GUILD) === MANAGE_GUILD) return true; } catch (e) { /* egal */ }
        return (member.roles || []).includes(c.dj);
    }
    function guard(it, needDj) {
        const gid = it.guild_id, uid = it.member.user.id, s = st(gid), ch = voiceOf(gid, uid);
        if (!enabled()) throw new Error('Musik ist auf diesem Bot nicht eingerichtet – der Server-Betreiber muss Lavalink starten (ghostnode-root.sh bot).');
        const c = cfg(gid);
        if (c.channel && it.channel_id !== c.channel) throw new Error('Musikbefehle bitte in <#' + c.channel + '>.');
        if (!ch) throw new Error('Geh zuerst in einen Sprachkanal.');
        if (s.vc && s.joined && s.vc !== ch) throw new Error('Ich bin gerade in <#' + s.vc + '>.');
        if (needDj && !isDj(gid, it.member)) throw new Error('Dafür brauchst du die DJ-Rolle <@&' + c.dj + '>.');
        return { s, ch, uid };
    }

    // ---------------- Steuerung (Befehle, Knöpfe, Dashboard) ----------------
    async function control(gid, act, arg) {
        const s = st(gid);
        const need = () => { if (!s.cur) throw new Error('Gerade läuft nichts.'); };
        if (act === 'stop') abortAnnounce(gid);   // Stopp beendet auch die laufende Ansage
        if (act !== 'leave') await quiet(s);
        switch (act) {
            case 'pause': need(); s.pos = position(s); s.posAt = Date.now(); s.paused = !s.paused; await player(gid, { paused: s.paused }); return s.paused ? '⏸ Pausiert.' : '▶ Weiter geht’s.';
            case 'skip': {
                need();
                const to = Number(arg) || 0;
                if (to > 1) { if (to > s.queue.length) throw new Error('So viele Titel sind nicht in der Warteschlange.'); s.queue.splice(0, to - 1); }
                const was = s.cur.title; const loop = s.loop; if (loop === 'track') s.loop = 'off';
                if (loop === 'queue') s.queue.push(s.cur);
                s.cur = null;
                if (!s.queue.length) await player(gid, { track: { encoded: null } });   // nichts mehr da → Titel anhalten
                await next(s); if (loop === 'track') s.loop = loop;
                return '⏭ Übersprungen: ' + cut(was, 80);
            }
            case 'stop':   // Warteschlange leeren, im Kanal bleiben (geht nach der Leerlaufzeit von selbst, außer 24/7)
                s.queue = []; s.cur = null; s.paused = false;
                if (sid) await player(gid, { track: { encoded: null } }).catch(() => {});
                await next(s);
                return '⏹ Gestoppt – Warteschlange geleert.';
            case 'leave': await cleanup(s, true); return '👋 Tschüss!';
            case 'volume': { const v = Math.max(1, Math.min(150, Number(arg) || 80)); s.volume = v; if (s.cur) await player(gid, { volume: v }); return '🔊 Lautstärke ' + v + ' %'; }
            case 'volup': return control(gid, 'volume', Math.min(150, (s.volume || 80) + 10));
            case 'voldown': return control(gid, 'volume', Math.max(1, (s.volume || 80) - 10));
            case 'loop': s.loop = ['off', 'track', 'queue'].includes(arg) ? arg : ({ off: 'track', track: 'queue', queue: 'off' })[s.loop]; return ({ off: '➡ Wiederholen aus', track: '🔂 Titel wird wiederholt', queue: '🔁 Warteschlange wird wiederholt' })[s.loop];
            case 'shuffle': for (let i = s.queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [s.queue[i], s.queue[j]] = [s.queue[j], s.queue[i]]; } return '🔀 ' + s.queue.length + ' Titel gemischt.';
            case 'remove': { const i = Number(arg) - 1; if (!(i >= 0 && i < s.queue.length)) throw new Error('Diesen Platz gibt es nicht.'); const [t] = s.queue.splice(i, 1); return '🗑 Entfernt: ' + cut(t.title, 80); }
            case 'move': { const [a, b] = String(arg).split(',').map(n => Number(n) - 1); if (!(a >= 0 && a < s.queue.length && b >= 0 && b < s.queue.length)) throw new Error('Ungültiger Platz.'); const [t] = s.queue.splice(a, 1); s.queue.splice(b, 0, t); return '↕ Verschoben.'; }
            case 'clear': s.queue = []; return '🧹 Warteschlange geleert.';
            case 'seek': { need(); const ms = parseTime(arg); if (!s.cur.seek) throw new Error('In diesem Titel kann man nicht springen.'); if (ms < 0 || ms > s.cur.length) throw new Error('Ungültige Zeit.'); await player(gid, { position: ms }); s.pos = ms; s.posAt = Date.now(); return '⏩ Springe zu ' + fmt(ms); }
            case 'effect': { if (!EFFECTS[arg]) throw new Error('Unbekannter Effekt.'); s.effect = arg; if (s.cur) await player(gid, { filters: EFFECTS[arg].f }); return '✨ Effekt: ' + EFFECTS[arg].label; }
            default: throw new Error('Unbekannte Aktion.');
        }
    }
    const refreshNp = s => { if (s.np && s.cur) rest('PATCH', '/channels/' + s.np.ch + '/messages/' + s.np.id, npEmbed(s)).catch(() => {}); };

    const H = {
        async play(it, o) {
            const { ch, uid } = guard(it, false);
            const front = !!o.vorne;
            if (front && !isDj(it.guild_id, it.member)) throw new Error('„Als Nächstes“ geht nur mit DJ-Rolle.');
            const { r, started, s } = await play(it.guild_id, uid, ch, String(o.suche), it.channel_id, front);
            const t = r.tracks[0];
            if (r.playlist) return { embeds: [{ color: COLOR, description: '📃 Playlist **' + cut(r.playlist, 100) + '**: ' + r.tracks.length + ' Titel ' + (front ? 'vorne eingereiht' : 'angehängt') + (r.total > r.tracks.length ? ' (von ' + r.total + ')' : '') + '.' }] };
            if (started) return { content: '🎵 Los geht’s: **' + cut(t.title, 100) + '**' };
            return { embeds: [{ color: COLOR, description: '➕ **' + cut(t.title, 100) + '** · `' + fmt(t.length) + '` – Platz ' + (front ? 1 : s.queue.length) + ' in der Warteschlange' }] };
        },
        async musik(it, o, _r, subName) {
            const gid = it.guild_id, s = st(gid);
            if (subName === 'jetzt') return npEmbed(s);
            if (subName === 'warteschlange') return queueEmbed(s, o.seite || 1);
            // Pause darf jeder, den eigenen Titel überspringen auch – alles andere braucht die DJ-Rolle (wenn eine gesetzt ist)
            const needDj = subName === 'pause' ? false : subName === 'skip' ? !(s.cur && s.cur.by === it.member.user.id) : true;
            guard(it, needDj);
            const map = { pause: ['pause'], skip: ['skip', o.bis], stopp: ['stop'], lautstaerke: ['volume', o.wert], wiederholen: ['loop', o.modus], mischen: ['shuffle'], entfernen: ['remove', o.platz], springen: ['seek', o.zeit], effekt: ['effect', o.name], verlassen: ['leave'] };
            if (!map[subName]) throw new Error('Unbekannt.');
            const msg = await control(gid, ...map[subName]);
            refreshNp(s);
            return { content: msg };
        },
    };
    const EPH = new Set(['musik']);

    async function onComponent(it) {
        const act = String(it.data.custom_id).slice(3), gid = it.guild_id, s = st(gid);
        const eph = c => ({ type: 4, data: { content: c, flags: 64 } });
        if (act === 'queue') return { type: 4, data: Object.assign(queueEmbed(s, 1), { flags: 64 }) };
        try {
            const uid = it.member.user.id;
            if (voiceOf(gid, uid) !== s.vc) return eph('Komm in <#' + s.vc + '>, um die Musik zu steuern.');
            const needDj = !['pause', 'volup', 'voldown'].includes(act) && !(act === 'skip' && s.cur && s.cur.by === uid);
            if (needDj && !isDj(gid, it.member)) return eph('Dafür brauchst du die DJ-Rolle.');
            const msg = await control(gid, act);
            if (['stop'].includes(act) || !s.cur) return eph(msg);
            return { type: 7, data: npEmbed(s) };   // Nachricht mit neuem Stand aktualisieren
        } catch (e) { return eph('⚠ ' + e.message); }
    }

    /** für das Dashboard */
    function status(gid) {
        const s = S.get(gid), c = cfg(gid);
        return { enabled: enabled(), online: wsOk, settings: c, effects: Object.fromEntries(Object.entries(EFFECTS).map(([k, e]) => [k, e.label])),
            channel: s && s.vc || '', listeners: s && s.vc ? listeners(gid, s.vc) : 0, paused: !!(s && s.paused), loop: s ? s.loop : 'off', volume: s && s.volume || c.volume, effect: s ? s.effect : 'aus',
            current: s && s.cur ? { title: s.cur.title, author: s.cur.author, uri: s.cur.uri, art: s.cur.art, length: s.cur.length, position: position(s), by: s.cur.by } : null,
            queue: s ? s.queue.slice(0, 50).map(t => ({ title: t.title, author: t.author, length: t.length, uri: t.uri, by: t.by })) : [], total: s ? s.queue.length : 0 };
    }
    async function dashPlay(gid, uid, q) {
        const ch = voiceOf(gid, uid);
        if (!ch) throw new Error('Geh in Discord in einen Sprachkanal dieses Servers – dann spielt der Bot dort.');
        const { r } = await play(gid, uid, ch, q, (S.get(gid) || {}).text || cfg(gid).channel || '', false);
        return r.playlist ? '📃 ' + r.tracks.length + ' Titel angehängt.' : '🎵 ' + cut(r.tracks[0].title, 100);
    }
    async function dashControl(gid, act, arg) { const s = st(gid); const m = await control(gid, act, arg); refreshNp(s); return m; }

    function stop() { stopped = true; for (const s of S.values()) { clearTimeout(s.idle); clearTimeout(s.alone); if (s.joinFail) s.joinFail(); } relay.close(); if (ownServer) ownServer.close(); try { if (ws) ws.close(1000); } catch (e) { /* egal */ } }
    function health() { return { enabled: enabled(), online: wsOk, players: stats ? stats.players : 0, playing: stats ? stats.playing : 0, ytdlp: !!ytdlp }; }

    return { hooks, acquire, release, announce, abortAnnounce, busyElsewhere, channelOf, enabled, local,
        COMMANDS, H, EPH, onComponent, onVoiceState, onVoiceServer, onGuild, connect, stop, status, dashPlay, dashControl, health, EFFECTS,
        _test: { st, onLL, resolve, relay, fmt, parseTime, setSid: v => { sid = v; } } };
}

/** Knopf-Antwort: dauert sie länger (laufende Ansage), erst bestätigen (Typ 6) und dann nachreichen – Discord wartet nur 3 s */
async function answerComponent(rest, app, it, run, quickMs = 1500) {
    const cb = '/interactions/' + it.id + '/' + it.token + '/callback';
    const job = Promise.resolve().then(run);
    let timer;
    const quick = await Promise.race([job, new Promise(r => { timer = setTimeout(() => r(null), quickMs); })]);
    clearTimeout(timer);
    if (quick) return rest('POST', cb, quick);
    await rest('POST', cb, { type: 6 });
    const res = await job, data = Object.assign({ allowed_mentions: { parse: [] } }, res.data);
    if (res.type === 7) return rest('PATCH', '/webhooks/' + app + '/' + it.token + '/messages/@original', data);
    return rest('POST', '/webhooks/' + app + '/' + it.token, data);
}

module.exports = { ytdlpResolver, answerComponent, create, EFFECTS, fmt, parseTime };
