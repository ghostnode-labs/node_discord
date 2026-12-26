'use strict';
/*
 * GhostNode-Discord-Bot für VRC Nexus – ohne Pakete (Node ≥ 22: eingebauter WebSocket-Client und fetch).
 *  - Gateway (WebSocket) mit Heartbeat, Wiederaufnahme (RESUME) und Neuverbindung mit Wartezeit
 *  - Slash-Befehle: /status, /release, /poster, /marktplatz, /puls, /hilfe (+ Module: features, extras, clubs, music, website, adult, nexuslink: /welt, /wer-online, /melden; vorlesen: /ttts, /vorlesen)
 *  - 2.8: einziger GhostNode-Bot – die Funktionen des früheren Website-Bots laufen hier über das Gateway (website.js)
 *  - Neue VRC-Nexus-Releases automatisch in einen Kanal posten
 * Das Token steht nur in der Umgebungsvariable DISCORD_TOKEN (nie im Repo). Siehe README.md.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

// Notlösung, falls die Umgebung des Hosters nicht ankommt: KEY=WERT-Zeilen aus .env neben bot.js (nie ins Git, siehe .gitignore)
try {
    for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
} catch (e) { /* keine .env */ }
const env = (k, d = '') => String(process.env[k] || d).trim();
const CFG = {
    token: env('DISCORD_TOKEN'), app: env('DISCORD_APP_ID'), guild: env('DISCORD_GUILD_ID'),
    api: env('DISCORD_API', 'https://discord.com/api/v10').replace(/\/+$/, ''), gateway: env('DISCORD_GATEWAY', 'wss://gateway.discord.gg'),
    nexus: env('NEXUS_BASE', 'https://ghostnode-labs.dev').replace(/\/+$/, ''), relay: env('HYPERATE_RELAY', 'https://hr.ghostnode-labs.dev').replace(/\/+$/, ''),
    repo: env('GITHUB_REPO', 'ghostnode-labs/vrc_nexus'), github: env('GITHUB_API', 'https://api.github.com').replace(/\/+$/, ''),
    releaseChannel: env('RELEASE_CHANNEL_ID'), state: env('BOT_STATE', path.join(__dirname, 'bot-state.json')), port: Number(env('PORT') || env('SERVER_PORT')) || 0,   // SERVER_PORT = Pterodactyl
    data: env('BOT_DATA', path.join(__dirname, 'data')), privileged: env('BOT_PRIVILEGED_INTENTS', '1') !== '0',
};
// GUILDS + GUILD_MESSAGES (Levels, !Befehle) – privilegiert: GUILD_MEMBERS (Willkommen, Autorollen), MESSAGE_CONTENT (AutoMod, !Befehle, Logs)
// + VOICE_STATES (Musik, Temp-Sprachkanäle) und REACTIONS (Starboard) – beide nicht privilegiert
const I = { GUILDS: 1 << 0, MEMBERS: 1 << 1, VOICE: 1 << 7, MESSAGES: 1 << 9, REACTIONS: 1 << 10, CONTENT: 1 << 15 };
const BASE_INTENTS = I.GUILDS | I.MESSAGES | I.VOICE | I.REACTIONS;
let INTENTS = BASE_INTENTS | (CFG.privileged ? I.MEMBERS | I.CONTENT : 0);
let BOT_ID = '';
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------------- REST ----------------
// Discord meldet bei 400 die betroffenen Felder unter „errors“ (verschachtelt, Blätter mit „_errors“) – das erste Feld kurz anhängen
function discordErrDetail(j) {
    const walk = (o, path) => {
        if (!o || typeof o !== 'object') return '';
        if (Array.isArray(o._errors) && o._errors[0]) return path + ': ' + String(o._errors[0].message || o._errors[0].code || '').slice(0, 160);
        for (const k of Object.keys(o)) { const r = walk(o[k], path ? path + '.' + k : k); if (r) return r; }
        return '';
    };
    const d = j && j.errors ? walk(j.errors, '') : '';
    return d ? ' (' + d + ')' : '';
}
const CLOCK = require('./zeit').uhr;   // gesicherte Zeit für Löschfristen (privacy.js)
async function rest(method, route, body, tries = 0, extra) {
    const halt = body && typeof body.still === 'function' && body.still();   // 🔞: vor jedem Versuch (auch nach Rate-Limit-Wartezeit)
    if (halt) throw Object.assign(new Error(halt), { user: true, halted: true });
    const r = await fetch(CFG.api + route, { method, headers: Object.assign({ Authorization: 'Bot ' + CFG.token, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (ghostnode, 1.0)' }, extra || {}),
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    if (r.headers && r.headers.get) CLOCK.note(r.headers.get('date'));
    if (r.status === 429) {   // Rate-Limit: kurze Wartezeiten hier abwarten; lange (z. B. Kanal-Umbenennen: 2× je 10 min) gibt der Fehler mit retryAfter an den Aufrufer
        let wait = 1; try { wait = Number((await r.json()).retry_after) || 1; } catch (e) { /* egal */ }
        if (tries < 3 && wait <= 30) { await new Promise(res => setTimeout(res, wait * 1000 + 250)); return rest(method, route, body, tries + 1, extra); }
        throw Object.assign(new Error('Discord ' + method + ' ' + route.split('?')[0] + ': HTTP 429 – The resource is being rate limited.'), { status: 429, retryAfter: wait });
    }
    if (r.status === 204) return null;
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error('Discord ' + method + ' ' + route.split('?')[0] + ': HTTP ' + r.status + (j && j.message ? ' – ' + j.message : '') + discordErrDetail(j)), { status: r.status, code: j && j.code });
    return j;
}

// ---------------- Befehle ----------------
const COMMANDS = [
    { name: 'status', description: 'Status von VRC Nexus und den GhostNode-Diensten' },
    { name: 'release', description: 'Neueste VRC-Nexus-Version mit Download' },
    { name: 'poster', description: 'Aktuelles Bild eines VRChat-Posters', options: [{ type: 3, name: 'name', description: 'Poster-Adresse (Slug), z. B. club-banner', required: true, max_length: 64 }] },
    { name: 'marktplatz', description: 'Plugins aus dem VRC-Nexus-Marktplatz', options: [{ type: 3, name: 'suche', description: 'Suchbegriff (optional)', required: false, max_length: 60 }] },
    { name: 'puls', description: 'Live-Puls über HypeRate (Device-ID aus der HypeRate-App)', options: [{ type: 3, name: 'id', description: 'HypeRate-Device-ID', required: true, max_length: 40 }] },
    { name: 'hilfe', description: 'Was GhostBot kann' },
];
const COLOR = 0x38d5e6;
const { Store } = require('./store');
const store = new Store(CFG.data);
/** Server, auf denen der Bot gerade ist */
const botGuilds = () => store.guilds().filter(g => { const m = store.get(g).meta; return m.name && !m.left; });
// 9.4: ein gemeinsamer Rollen-Schutz für alles, was der Bot automatisch vergibt (rolesafe.js)
const RG = require('./rolesafe').createRoleGuard({ rest: (...a) => rest(...a), log: (...a) => log(...a), botId: () => BOT_ID });
const F = require('./features').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, roleGuard: RG, botId: () => BOT_ID });
COMMANDS.push(...F.COMMANDS);
// Club-Abgleich mit VRC Nexus (Events & Erinnerungen)
const C = require('./clubs').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, nexus: CFG.nexus });
COMMANDS.push(...C.COMMANDS); Object.assign(F.H, C.H); F.EPH.add('club');
// Musik über Lavalink (eigener Dienst; ohne LAVALINK_URL/LAVALINK_PASSWORD sagen die Befehle, dass Musik nicht eingerichtet ist)
let GW = null;
const AUDIO = require('./localaudio').create();   // nur 127.0.0.1: Ansagen (vorlesen.js) und Weiterreichung freier Links (relay.js)
const M = require('./music').create({ audioServer: AUDIO, rest: (...a) => rest(...a), log: (...a) => log(...a), store, botId: () => BOT_ID,
    url: env('LAVALINK_URL'), password: env('LAVALINK_PASSWORD'), search: env('MUSIC_SEARCH', 'ytsearch'), ytdlpBin: env('YTDLP'), ytdlpCookies: env('YTDLP_COOKIES'),
    voice: (gid, ch) => { if (GW) GW.send(4, { guild_id: gid, channel_id: ch, self_mute: false, self_deaf: true }); } });
COMMANDS.push(...M.COMMANDS); Object.assign(F.H, M.H); for (const n of M.EPH) F.EPH.add(n);
// Vorlese-Übersetzer (vorlesen.js): eigener LibreTranslate und eigener Sprach-Dienst nur auf diesem Server; ohne sie sagen die Befehle, was fehlt
const T = require('./vorlesen').create({ audioServer: AUDIO, rest: (...a) => rest(...a), log: (...a) => log(...a), store, music: M, botId: () => BOT_ID, now: () => Date.now(),
    contentIntent: () => !!(INTENTS & I.CONTENT), automodWhy: (g, t, r) => F.automodWhy(g, t, r),
    translateUrl: env('LIBRETRANSLATE_URL'), translateKey: env('LIBRETRANSLATE_KEY'), ttsUrl: env('TTS_URL'), ttsKey: env('TTS_KEY') });
COMMANDS.push(...T.COMMANDS); Object.assign(F.H, T.H); for (const n of T.EPH) F.EPH.add(n);
F.hooks.allowed = m => T.onMessage(m);
// Extras: Info, Erinnerungen, Vorschläge, Starboard, Temp-Sprachkanäle, Spaß
const X = require('./extras').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, botId: () => BOT_ID });
COMMANDS.push(...X.COMMANDS); Object.assign(F.H, X.H); for (const n of X.EPH) F.EPH.add(n);
// Server-Verwaltung im Dashboard (Nachrichten, Mitglieder, Rollen, Kanäle, Events, geplante Nachrichten) + Webseiten-Schnittstelle (Kalender)
const SITE = require('./siteapi').createSiteApi({ base: CFG.nexus, secret: env('BOT_SSO_SECRET'), log: (...a) => log(...a) });
const S = require('./server').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, site: SITE, roleGuard: RG });
// 2.8: ein Bot für alles – Funktionen des früheren Website-Bots (website.js) und der 🔞-Bereich (adult.js, ein Tor für alles 18+)
let W = null;
// 🔞 *** (CHANGELOG-NSFW.md): eigener Schlüssel GN_STRIP_KEY, nur über adult.js (ein Tor für alles 18+)
const STRIP = require('./siteapi').createStripApi({ base: CFG.nexus, key: env('GN_STRIP_KEY'), log: (...a) => log(...a) });
const A = require('./adult').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, site: SITE, strip: STRIP, telegramAdultChats: env('TELEGRAM_ADULT_CHATS'), tgFile: path.join(CFG.data, 'telegram18.json'), appId: () => CFG.app, roleGuard: RG, botId: () => BOT_ID, onPanic: gid => W && W.pauseAdult(gid) });
// 2.11: Social-API (/reddit, Feed-Auto-Posts) – Tor für 18+ bleibt adult.js
const SO = require('./social').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, adult: A });
W = require('./website').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, site: SITE, adult: A, social: SO, roleGuard: RG, botId: () => BOT_ID,
    commandNames: () => COMMANDS.map(c => c.name), registerGuild: gid => registerGuild(gid) });
COMMANDS.push(...W.COMMANDS, ...A.COMMANDS); Object.assign(F.H, W.H, A.H); for (const n of A.EPH) F.EPH.add(n);
F.hooks.quickPanel = W.quickPanel;
// Datenschutz: /meine-daten, Daten Ausgetretener, Verfall von Verwarnungen (privacy.js)
const PV = require('./privacy').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, adult: A, now: () => CLOCK.now() });
COMMANDS.push(...PV.COMMANDS);
S.extend(W.actions(S.helpers)); S.extend(A.actions(S.helpers));
// 2.10: Check-in (Embed mit Knöpfen, Thread, Schließzeit) – /checkin öffnet nur das Formular, alles Weitere im Dashboard
const CK = require('./checkin').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store });
COMMANDS.push(...CK.COMMANDS); S.extend(CK.actions(S.helpers));
COMMANDS.push(...SO.COMMANDS); S.extend(SO.actions(S.helpers));
// 2.12: Server-Layouts (/layout, Dashboard-Reiter „🧱 Layout“): JSON-Layouts prüfen, Vorschau, anwenden mit Sicherung, rückgängig
async function restForm(method, route, payload, files) {   // Antwort mit Dateianhang (multipart)
    const halt = payload && typeof payload.still === 'function' && payload.still();
    if (halt) throw Object.assign(new Error(halt), { user: true, halted: true });
    const fd = new FormData();
    fd.append('payload_json', JSON.stringify(payload));
    (files || []).forEach((f, i) => fd.append('files[' + i + ']', new Blob([f.data], { type: f.type || 'application/octet-stream' }), f.name));
    const r = await fetch(CFG.api + route, { method, headers: { Authorization: 'Bot ' + CFG.token, 'User-Agent': 'DiscordBot (ghostnode, 1.0)' }, body: fd, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error('Discord ' + method + ' ' + route.split('?')[0] + ': HTTP ' + r.status + (j && j.message ? ' – ' + j.message : '') + discordErrDetail(j));
    return j;
}
const DF = require('./devfeed').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store });   // 🤖 Automatik-Kanäle (Releases, GitHub, CI, Status)
S.extend(DF.actions(S.helpers));
const RULES = require('./rules').create({ rest, log, store, site: SITE, base: CFG.nexus });
COMMANDS.push(RULES.command);
F.H.regeln = (it, opts) => RULES.show(opts.dienst);
F.EPH.add('regeln');
S.extend(RULES.actions(S.helpers));
const LY = require('./layout').create({ rest: (...a) => rest(...a), form: restForm, log: (...a) => log(...a), store, site: SITE, adult: A, roleGuard: RG, server: S, botId: () => BOT_ID, app: CFG.app, voiceCount: (g, c) => X.voiceCount(g, c) });
COMMANDS.push(...LY.COMMANDS); S.extend(LY.actions(S.helpers));
// 2.14: Discord ↔ Nexus – Supporter-Rolle, DC × VRChat Sync (Gruppe ↔ Server), /welt, /wer-online, /melden (nexuslink.js); 18+ bleibt allein bei adult.js
const NL = require('./nexuslink').create({ rest: (...a) => rest(...a), log: (...a) => log(...a), store, site: SITE, roleGuard: RG, adult: A, botId: () => BOT_ID });
COMMANDS.push(...NL.COMMANDS); Object.assign(F.H, NL.H); for (const n of NL.EPH) F.EPH.add(n); S.extend(NL.actions(S.helpers));
const SITE_IN = require('./siteapi').createSiteListener({ secret: env('BOT_SSO_SECRET'), handle: (a, b) => W.siteHandle(a, b), log: (...a) => log(...a) });
const getJson = async (url, ms = 8000) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'ghostnode-bot' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
/** Versionsnummer aus dem Tag – ab VRC Nexus „10“ als Datum angezeigt (intern 2026.1127.1 → v2026.11.27.1) */
const tagVer = t => {
    const v = String(t || '').replace(/^vrc-nexus-/, '').replace(/^v/, ''), m = /^(20\d\d)\.([1-9]\d{2,3})\.([1-9]\d?)$/.exec(v);
    return m ? 'v' + m[1] + '.' + String(Math.floor(m[2] / 100)).padStart(2, '0') + '.' + String(m[2] % 100).padStart(2, '0') + '.' + m[3] : v;
};

const memo = new Map();   // kurzer Zwischenspeicher für externe Abfragen (GitHub, Marktplatz)
async function cached(key, ms, fn) { const c = memo.get(key); if (c && Date.now() - c.at < ms) return c.v; const v = await fn(); memo.set(key, { v, at: Date.now() }); return v; }
async function latestRelease(fresh) {
    const j = fresh ? await getJson(CFG.github + '/repos/' + CFG.repo + '/releases/latest') : await cached('release', 300000, () => getJson(CFG.github + '/repos/' + CFG.repo + '/releases/latest'));
    return { tag: String(j.tag_name || ''), version: tagVer(j.tag_name), url: String(j.html_url || ''), date: String(j.published_at || ''), body: String(j.body || '') };
}
async function up(url) { try { const r = await fetch(url, { signal: AbortSignal.timeout(6000) }); return r.status < 500; } catch (e) { return false; } }

const HANDLERS = {
    async status() {
        const [rel, site, hr] = await Promise.all([latestRelease().catch(() => null), up(CFG.nexus + '/'), getJson(CFG.relay + '/health', 6000).catch(() => null)]);
        return { embeds: [{ title: '📡 GhostNode-Status', color: COLOR, fields: [
            { name: 'VRC Nexus', value: rel ? '**' + rel.version + '**' : '–', inline: true },
            { name: 'Website & Dienste', value: site ? '🟢 erreichbar' : '🔴 nicht erreichbar', inline: true },
            { name: 'HypeRate-Weiterleitung', value: hr && hr.ok ? '🟢 läuft (' + (hr.clients || 0) + ' verbunden)' : hr ? '🟡 ohne Schlüssel' : '🔴 nicht erreichbar', inline: true }] }] };
    },
    async release() {
        const rel = await latestRelease();
        const notes = rel.body.replace(/\r/g, '').split('\n').filter(l => l.trim()).slice(0, 12).join('\n').slice(0, 1500);
        return { embeds: [{ title: '🥽 VRC Nexus ' + rel.version, url: rel.url, color: COLOR, description: notes || 'Neue Version verfügbar.', footer: { text: 'Die App aktualisiert sich automatisch.' } }] };
    },
    async poster(o) {
        const slug = String(o.name || '').trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) return { content: '⚠ Ungültiger Poster-Name.', flags: 64 };
        const url = CFG.nexus + '/p.php/' + slug + '.png';
        const r = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) }).catch(() => null);
        if (!r || !r.ok) return { content: '⚠ Poster „' + slug + '“ nicht gefunden oder nicht öffentlich.', flags: 64 };
        return { embeds: [{ title: '🖼 ' + slug, url, color: COLOR, image: { url: url + '?t=' + Math.floor(Date.now() / 60000) } }] };
    },
    async marktplatz(o) {
        const j = await cached('market', 120000, () => getJson(CFG.nexus + '/market.php?api=index'));
        const idx = JSON.parse(j.index), q = String(o.suche || '').toLowerCase();
        const list = idx.plugins.filter(p => !q || (p.name + ' ' + p.description).toLowerCase().includes(q)).slice(0, 10);
        if (!list.length) return { content: q ? 'Kein Plugin zu „' + q + '“ gefunden.' : 'Im Marktplatz sind noch keine Plugins.', flags: 64 };
        return { embeds: [{ title: '🧩 Plugin-Marktplatz', url: CFG.nexus + '/market.php', color: COLOR,
            description: list.map(p => (p.icon || '🧩') + ' **' + p.name + '** ' + p.version + (p.author ? ' – ' + p.author : '') + '\n' + String(p.description || '').slice(0, 120)).join('\n\n').slice(0, 3800),
            footer: { text: 'Installieren in der App: Plugins → Marktplatz' } }] };
    },
    async puls(o) {
        const id = String(o.id || '').trim();
        if (!/^[A-Za-z0-9_-]{2,40}$/.test(id)) return { content: '⚠ Ungültige Device-ID.', flags: 64 };
        const hr = await firstHeartRate(id, 8000);
        return hr ? { content: '💓 **' + hr + ' bpm**' } : { content: 'Kein aktueller Puls – läuft die Messung in der HypeRate-App?', flags: 64 };
    },
    async hilfe() {
        return { embeds: [{ title: '🤖 GhostBot', color: COLOR, description: COMMANDS.filter(c => !c.nsfw).map(c => '`/' + c.name + '` – ' + c.description).join('\n').slice(0, 4000) }], flags: 64 };
    },
};
/** erster Pulswert aus der HypeRate-Weiterleitung (Server-Sent Events) */
async function firstHeartRate(id, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    try {
        const r = await fetch(CFG.relay + '/hr/' + encodeURIComponent(id), { signal: ctl.signal, headers: { Accept: 'text/event-stream' } });
        if (!r.ok || !r.body) return 0;
        const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
        for (;;) {
            const { value, done } = await rd.read(); if (done) return 0;
            buf += dec.decode(value, { stream: true });
            const m = /data:\s*(\{[^\n]*"hr":\s*(\d+)[^\n]*\})/.exec(buf);
            if (m) return Number(m[2]);
        }
    } catch (e) { return 0; } finally { clearTimeout(t); ctl.abort(); }
}

// 2.16 (unveröffentlicht): derselbe Bot auf GhostChat (Matrix) und Telegram – gemeinsame Befehlsschicht (platform.js), jede Plattform nur mit eigener Umgebung
const PL = require('./platform').create({ H: HANDLERS, WH: W.H, file: path.join(CFG.data, 'platforms.json'), log: (...a) => log(...a) });
const MX = require('./matrix').create({ cfg: { homeserver: env('MATRIX_HOMESERVER'), token: env('MATRIX_TOKEN'), allowedRooms: env('MATRIX_ALLOWED_ROOMS') }, site: SITE, platform: PL, log: (...a) => log(...a) });
const TG = require('./telegram').create({ cfg: { token: env('TELEGRAM_BOT_TOKEN'), allowedChats: env('TELEGRAM_ALLOWED_CHATS'), api: env('TELEGRAM_API') }, site: SITE, platform: PL, adult: A, log: (...a) => log(...a) });
// Verwaltung von GhostChat-Räumen und Telegram-Gruppen: nur im Dashboard des Heim-Servers, nur für die Besitzerin (rooms.js)
const R = require('./rooms').create({ platform: PL, tg: TG, mx: MX, log: (...a) => log(...a), file: path.join(CFG.data, 'rooms.json'), botGuilds,
    status: () => platformStatus(), adminUrl: CFG.nexus + '/admin.php?tab=ghostchat',
    sources: {
        release: () => latestRelease(),
        releases: repo => DF.releases(repo),
        events: async () => { if (!SITE) return []; const r = await SITE.call('svc_calendar', { count: 10 }); if (!Array.isArray(r.items)) throw new Error('Kalender: keine Terminliste'); return r.items; },
        status: async () => { const r = await fetch(CFG.nexus + '/status.php?format=json', { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'ghostnode-bot' } }); const j = r.ok ? await r.json() : null; return j && !j.stale ? j.services || [] : []; },
        rss: async u => { const r = await require('./netsafe').safeFetch(u, { timeout: 15000, headers: { 'User-Agent': 'ghostnode-bot (RSS)' } }); if (!r.ok) throw new Error('Feed nicht erreichbar (HTTP ' + r.status + ').'); return require('./website').rssParse(await r.text()); },
    } });
/** Stand der Plattformen für Dashboard und /health: jede Plattform getrennt, ein Fehler dort betrifft die anderen nicht */
const platformStatus = () => {
    const mx = MX.status(), tg = TG.status(), dc = GW;
    const state = (on, conn) => (!on ? 'aus' : conn ? 'verbunden' : 'getrennt');
    return { discord: { enabled: !!CFG.token, connected: !!(dc && dc.ready), state: state(!!CFG.token, !!(dc && dc.ready)), detail: botGuilds().length + ' Server' },
        matrix: { enabled: mx.enabled, connected: mx.connected, state: state(mx.enabled, mx.connected), detail: mx.enabled ? (mx.user || '') + (mx.rooms ? ' · ' + mx.rooms + ' Räume' : '') : mx.reason, error: mx.lastError || '' },
        telegram: { enabled: tg.enabled, connected: tg.connected, state: state(tg.enabled, tg.connected), detail: tg.enabled ? tg.user : tg.reason, error: tg.lastError || '' } };
};

/** Antwort auf einen Slash-Befehl: ist sie in 1,5 s fertig, direkt (ein Schritt) – sonst „denkt nach …“ und später nachreichen */
const errData = (name, e) => { log('Befehl', name, 'Fehler:', e.message); return { content: '⚠ ' + e.message.replace(/^Discord \S+ \S+: /, '') + ' – fehlen dem Bot Rechte oder steht seine Rolle zu tief?', flags: 64 }; };
async function answer(it, name, run, eph) {
    const cb = '/interactions/' + it.id + '/' + it.token + '/callback';
    const fix = d => Object.assign({ allowed_mentions: { parse: [] } }, d, eph && d.flags === undefined ? { flags: 64 } : {});
    const job = Promise.resolve().then(run).then(d => d, e => errData(name, e));
    // 18+-Antworten bringen still() mit: direkt vor dem Senden noch einmal prüfen (Ampel, Safeword, Not-Aus)
    const halted = d => d && typeof d.still === 'function' ? d.still() : '';
    const note = why => ({ content: why, flags: 64, allowed_mentions: { parse: [] } });
    const keep = (body, d) => d && d.still ? Object.defineProperty(body, 'still', { value: d.still }) : body;
    const quick = await Promise.race([job, new Promise(r => setTimeout(() => r(null), 1500))]);
    if (quick) {
        const why = halted(quick);
        if (why) return rest('POST', cb, { type: 4, data: note(why) });
        return rest('POST', cb, keep({ type: 4, data: fix(quick) }, quick)).catch(e => { if (!e.halted) throw e; return rest('POST', cb, { type: 4, data: note(e.message) }); });
    }
    await rest('POST', cb, { type: 5, data: { flags: eph ? 64 : 0 } });
    const raw = await job, d = fix(raw); delete d.flags;   // Sichtbarkeit steht nach dem Aufschieben fest
    const hook = '/webhooks/' + CFG.app + '/' + it.token, why = halted(raw);
    if (!why) return rest('PATCH', hook + '/messages/@original', keep(d, raw));
    if (eph) return rest('PATCH', hook + '/messages/@original', { content: why, embeds: [], components: [], allowed_mentions: { parse: [] } });
    await rest('DELETE', hook + '/messages/@original').catch(() => {});   // nichts Persönliches öffentlich in den Kanal
    return rest('POST', hook, note(why));
}

/** Antwort mit möglichem Dateianhang: sofort aufschieben (nur für dich sichtbar), dann nachreichen – run() liefert { data, files } */
async function answerFiles(it, name, run) {
    await rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', { type: 5, data: { flags: 64 } });
    let d;
    try { d = await run(); } catch (e) { d = { data: errData(name, e) }; }
    const why = d && typeof d.still === 'function' ? d.still() : '';
    if (why) d = { data: { content: why } };
    const data = Object.assign({ allowed_mentions: { parse: [] } }, d && d.data); delete data.flags;
    if (d && d.still) Object.defineProperty(data, 'still', { value: d.still });
    const route = '/webhooks/' + CFG.app + '/' + it.token + '/messages/@original';
    const files = (d && Array.isArray(d.files)) ? d.files : [];
    if (files.length) return restForm('PATCH', route, Object.assign(data, { attachments: files.map((f, i) => ({ id: i, filename: f.name })) }), files);
    return rest('PATCH', route, data);
}

async function onInteraction(it) {
    if (it.type === 4 && it.data) {   // 2.8: Tag-Vorschläge (/bild, /nsfw)
        const choices = await (it.data.name === 'reddit' ? SO : T.EPH.has(it.data.name) ? T : W).autocomplete(it).catch(() => []);
        return rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', { type: 8, data: { choices } });
    }
    if (it.type === 3 && it.data) {   // Knöpfe
        let res;
        const cid = String(it.data.custom_id || '');
        if (cid.startsWith('rules:')) {
            const page = /^rules:(?:([a-z]{1,20}):)?(\d+)$/.exec(cid);
            const run = () => RULES.show(page && page[1], page ? Number(page[2]) : NaN);
            // Die öffentliche Kanalnachricht bleibt auf Seite eins. Privat im selben Embed blättern.
            if (!(it.message?.flags & 64)) return answer(it, 'regeln', run, true);
            await rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', { type: 6 });
            const data = await run();
            if (data.content) return rest('POST', '/webhooks/' + CFG.app + '/' + it.token, data);
            return rest('PATCH', '/webhooks/' + CFG.app + '/' + it.token + '/messages/@original', data);
        }
        if (cid.startsWith('pv:')) return rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', await PV.onComponent(it));
        if (cid.startsWith('m|')) return answer(it, 'noch-eins', async () => (await W.onComponent(it)).data, false);   // Bild holen kann dauern → ggf. aufschieben
        if (cid.startsWith('sr|')) return answer(it, 'reddit', async () => (await SO.onComponent(it)).data, false);
        if (cid.startsWith('ly:')) return LY.onComponent(it).catch(e => log('Layout:', e.message));   // antwortet selbst (aufgeschoben)
        if (cid.startsWith('tt:')) return rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', await T.onComponent(it));
        if (cid.startsWith('ck:')) { try { res = await CK.onComponent(it); } catch (e) { log('Check-in:', e.message); res = { type: 4, data: { content: '⚠ Check-in gerade nicht möglich.', flags: 64 } }; } return rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', res); }
        if (cid.startsWith('mu:')) return require('./music').answerComponent((...a) => rest(...a), CFG.app, it, () => M.onComponent(it)).catch(e => log('Knopf:', e.message));
        try { res = cid.startsWith('gx:') ? await X.onComponent(it) : cid.startsWith('rp:') ? await W.onComponent(it) : cid.startsWith('ad:') ? await A.onComponent(it) : await F.onComponent(it); } catch (e) { log('Knopf:', e.message); res = { type: 4, data: { content: '⚠ ' + e.message.replace(/^Discord \S+ \S+: /, ''), flags: 64 } }; }
        const cb = '/interactions/' + it.id + '/' + it.token + '/callback';
        return rest('POST', cb, res).catch(e => { if (!e.halted || !res.undo) throw e; return rest('POST', cb, res.undo()); });
    }
    if (it.type === 5 && it.data && String(it.data.custom_id || '').startsWith('ck:')) {   // Formular-Antworten des Check-ins
        let res; try { res = await CK.onModal(it); } catch (e) { log('Check-in:', e.message); res = { type: 4, data: { content: '⚠ Check-in gerade nicht möglich.', flags: 64 } }; }
        return rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', res);
    }
    if (it.type !== 2 || !it.data) return;   // nur Slash-Befehle
    if (it.data.name === 'checkin') return rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', CK.onCommand(it));   // Formular muss in 3 s direkt antworten
    const name = it.data.name;
    let raw = it.data.options || [], subName = '';
    if (raw[0] && raw[0].type === 1) { subName = raw[0].name; raw = raw[0].options || []; }
    const opts = Object.fromEntries(raw.map(o => [o.name, o.value]));
    if (name === 'layout') return LY.onCommand(it, subName, opts, it.data.resolved).catch(e => log('Layout:', e.message));   // antwortet selbst (Datei-Antwort, immer aufgeschoben + nur für dich sichtbar)
    if (name === 'reddit') return answer(it, name, () => SO.H.reddit(it, opts), false);   // auch in Direktnachrichten (nur Besitzerin)
    if (name === 'meine-daten') return answerFiles(it, name, () => PV.command(it, subName));   // immer nur für die Person selbst sichtbar
    if (name === 'ghoststrip') return answerFiles(it, name, () => A.strip(it, opts));   // 🔞 *** immer aufgeschoben + nur für dich sichtbar (ggf. mit Bild)
    if (F.H[name]) {
        if (!it.guild_id) return rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', { type: 4, data: { content: 'Dieser Befehl geht nur auf Servern.', flags: 64 } });
        return answer(it, name, () => F.H[name](it, opts, it.data.resolved, subName), F.EPH.has(name));
    }
    const h = HANDLERS[name];
    if (!h && it.guild_id && (store.get(it.guild_id).slash || []).some(c => c.name === name)) return answer(it, name, async () => (await W.custom(it)) || { content: 'Unbekannter Befehl.', flags: 64 }, false);   // eigene Slash-Befehle
    if (!h) return rest('POST', '/interactions/' + it.id + '/' + it.token + '/callback', { type: 4, data: { content: 'Unbekannter Befehl.', flags: 64 } });
    return answer(it, name, () => h(opts), name === 'hilfe');
}

// ---------------- Release-Ankündigungen ----------------
const loadState = () => { try { return JSON.parse(fs.readFileSync(CFG.state, 'utf8')) || {}; } catch (e) { return {}; } };
const saveState = s => { try { fs.writeFileSync(CFG.state, JSON.stringify(s)); } catch (e) { log('Status nicht speicherbar:', e.message); } };
async function checkRelease() {
    if (!CFG.releaseChannel) return false;
    const rel = await latestRelease(true);
    memo.set('release', { v: null, at: 0 });
    const st = loadState();
    if (!rel.tag || st.lastRelease === rel.tag) return false;
    const first = !st.lastRelease;
    st.lastRelease = rel.tag; saveState(st);
    if (first) return false;   // beim allerersten Start nichts nachholen
    const msg = await HANDLERS.release();
    await rest('POST', '/channels/' + CFG.releaseChannel + '/messages', Object.assign({ content: '🎉 Neue VRC-Nexus-Version!', allowed_mentions: { parse: [] } }, msg));
    return true;
}

// ---------------- Gateway ----------------
class Gateway {
    constructor() { this.started = Date.now(); this.closes = 0; this.lastClose = null; this.readyAt = 0; this.ws = null; this.seq = null; this.session = ''; this.resumeUrl = ''; this.hb = null; this.acked = true; this.backoff = 1000; this.stopped = false; this.ready = false; }
    connect() {
        if (this.stopped) return;
        const url = (this.session && this.resumeUrl ? this.resumeUrl : CFG.gateway) + '/?v=10&encoding=json';
        const ws = this.ws = new WebSocket(url);
        ws.onmessage = ev => { let m; try { m = JSON.parse(String(ev.data)); } catch (e) { return; } this.onMessage(m).catch(e => log('Gateway-Fehler:', e.message)); };
        ws.onclose = ev => {
            clearInterval(this.hb); this.ready = false; this.closes++; this.lastClose = { code: ev.code, at: new Date().toISOString() };
            if (this.ws !== ws || this.stopped) return;
            if (ev.code === 4014 && INTENTS & (I.MEMBERS | I.CONTENT)) {   // privilegierte Intents nicht freigeschaltet → ohne weiter
                log('⚠ „Server Members Intent“ / „Message Content Intent“ sind im Developer Portal nicht an – Begrüßung, Autorollen, AutoMod und !Befehle bleiben aus.');
                INTENTS = BASE_INTENTS; this.session = ''; this.seq = null; setTimeout(() => this.connect(), 1000); return;
            }
            if ([4004, 4010, 4011, 4012, 4013, 4014].includes(ev.code)) { log('Gateway abgelehnt (Code ' + ev.code + ') – Token/Intents prüfen. Kein Neustart.'); return; }
            if ([4007, 4009].includes(ev.code)) { this.session = ''; this.seq = null; }
            setTimeout(() => this.connect(), this.backoff); this.backoff = Math.min(this.backoff * 2, 60000);
        };
        ws.onerror = () => { /* onclose folgt */ };
    }
    send(op, d) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ op, d })); }
    async onMessage(m) {
        if (m.s !== null && m.s !== undefined) this.seq = m.s;
        switch (m.op) {
            case 10: {   // HELLO
                clearInterval(this.hb); this.acked = true;
                const iv = m.d.heartbeat_interval;
                setTimeout(() => this.send(1, this.seq), Math.floor(Math.random() * iv));
                this.hb = setInterval(() => { if (!this.acked) { try { this.ws.close(4000); } catch (e) { /* egal */ } return; } this.acked = false; this.send(1, this.seq); }, iv);
                if (this.session) this.send(6, { token: CFG.token, session_id: this.session, seq: this.seq });
                else this.send(2, { token: CFG.token, intents: INTENTS, properties: { os: process.platform, browser: 'ghostnode', device: 'ghostnode' } });
                return;
            }
            case 11: this.acked = true; return;   // Heartbeat-Antwort
            case 1: this.send(1, this.seq); return;
            case 7: try { this.ws.close(4000); } catch (e) { /* egal */ } return;   // Neu verbinden
            case 9: if (!m.d) { this.session = ''; this.seq = null; } setTimeout(() => { try { this.ws.close(4000); } catch (e) { /* egal */ } }, 1000 + Math.random() * 4000); return;
            case 0:
                if (m.t === 'READY') { if (m.d.user && m.d.user.id && !BOT_ID) { BOT_ID = String(m.d.user.id); M.connect(); } this.session = m.d.session_id; this.resumeUrl = m.d.resume_gateway_url || ''; this.ready = true; this.readyAt = Date.now(); this.backoff = 1000; log('Bot bereit als', m.d.user && m.d.user.username); }
                else if (m.t === 'RESUMED') { this.ready = true; this.backoff = 1000; log('Verbindung wieder aufgenommen'); }
                else if (m.t === 'INTERACTION_CREATE') await onInteraction(m.d);
                else if (m.t === 'MESSAGE_CREATE') await F.onMessage(m.d);
                else if (m.t === 'GUILD_MEMBER_ADD') { PV.onMemberAdd(m.d); await F.onMemberAdd(m.d); await NL.onMemberAdd(m.d).catch(e => log('Warnliste:', e.message)); }
                else if (m.t === 'GUILD_MEMBER_REMOVE') { PV.onMemberRemove(m.d); await F.onMemberRemove(m.d); }
                else if (m.t === 'GUILD_CREATE') { F.onGuild(m.d); M.onGuild(m.d); X.onGuild(m.d); T.onGuild(m.d); }
                else if (m.t === 'VOICE_STATE_UPDATE') { M.onVoiceState(m.d); T.onVoiceState(m.d); await X.onVoiceState(m.d); }
                else if (m.t === 'VOICE_SERVER_UPDATE') M.onVoiceServer(m.d);
                else if (m.t === 'MESSAGE_REACTION_ADD' || m.t === 'MESSAGE_REACTION_REMOVE') await X.onReaction(m.d, m.t === 'MESSAGE_REACTION_ADD');
                else if (m.t === 'GUILD_DELETE' && !m.d.unavailable) { const d = store.get(m.d.id); d.meta.left = true; d.meta.left_at = CLOCK.now() || 0; store.save(m.d.id); }
                else if (m.t === 'MESSAGE_DELETE') { T.onDelete(m.d); F.onMessageDelete(m.d); }
                else if (m.t === 'MESSAGE_DELETE_BULK') T.onDelete(m.d);
                else if (m.t === 'MESSAGE_UPDATE') { T.onUpdate(m.d); F.onMessageUpdate(m.d); }
                else if (m.t === 'GUILD_MEMBER_UPDATE') T.onMemberUpdate(m.d);
        }
    }
    stop() { this.stopped = true; clearInterval(this.hb); try { if (this.ws) this.ws.close(1000); } catch (e) { /* egal */ } }
}

async function registerCommands() {
    const route = CFG.guild ? '/applications/' + CFG.app + '/guilds/' + CFG.guild + '/commands' : '/applications/' + CFG.app + '/commands';
    await rest('PUT', route, CFG.guild ? COMMANDS.concat(W.customDefs(CFG.guild)) : COMMANDS);
    log('Befehle registriert (' + (CFG.guild ? 'Server ' + CFG.guild : 'global') + ')');
}

/** 2.8: eigene Slash-Befehle eines Servers als Server-Befehle registrieren (bei DISCORD_GUILD_ID samt allen Bot-Befehlen) */
async function registerGuild(gid) {
    if (!/^\d{15,22}$/.test(String(gid)) || !CFG.app) return;
    await rest('PUT', '/applications/' + CFG.app + '/guilds/' + gid + '/commands', (CFG.guild === String(gid) ? COMMANDS : []).concat(W.customDefs(gid)));
}

/** /health ist ohne Anmeldung erreichbar: kein Stand von GhostChat/Telegram */
const health = gw => ({ ok: gw.ready, service: 'ghostnode-discord-bot', version: require('./package.json').version, uptime_s: Math.round((Date.now() - gw.started) / 1000), connected_s: gw.ready ? Math.round((Date.now() - gw.readyAt) / 1000) : 0, reconnects: gw.closes, last_close: gw.lastClose, privileged_intents: !!(INTENTS & I.CONTENT), music: M.health(), servers: botGuilds().length });

async function start() {
    const missing = ['DISCORD_TOKEN', 'DISCORD_APP_ID'].filter(k => !env(k));
    if (missing.length) {
        const msg = 'Es fehlen: ' + missing.join(', ') + ' (Umgebungsvariablen/Secrets der App – nach dem Speichern „App neu starten“; nicht über „Node.js-Befehle ausführen“ starten).';
        console.error(msg);
        const port = CFG.port || (process.env.IN_PASSENGER === '1' || typeof PhusionPassenger !== 'undefined' ? 3000 : 0);
        if (!port) process.exit(1);
        // unter Plesk nicht beenden, sondern anzeigen, was fehlt (nur Namen, nie Werte)
        const seen = Object.keys(process.env).filter(k => /^(DISCORD_|DASHBOARD_|RELEASE_|NEXUS_|HYPERATE_|BOT_)/.test(k)).sort();
        http.createServer((q, s) => { s.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' }); s.end(JSON.stringify({ ok: false, error: msg, variables_seen: seen, node: process.version }, null, 2)); }).listen(...listenArgs(port), () => log('Hinweisseite (fehlende Einstellungen) auf Port', port));
        return null;
    }
    if (typeof WebSocket === 'undefined') { console.error('Node ≥ 22 nötig.'); process.exit(1); }
    await registerCommands().catch(e => log('Befehle nicht registriert:', e.message));
    const gw = GW = new Gateway(); gw.connect();
    MX.start(); TG.start();   // laufen unabhängig voneinander (Fehler stoppen die anderen nicht); ohne Umgebung sind sie aus
    const rel = () => checkRelease().catch(e => log('Release-Prüfung:', e.message));
    setTimeout(rel, 15000); setInterval(rel, 10 * 60000);
    setInterval(() => F.tick().catch(e => log('Zeitsteuerung:', e.message)), 30000);
    setInterval(() => X.tick().catch(e => log('Erinnerungen:', e.message)), 20000);
    setInterval(() => C.tick().catch(e => log('Club-Abgleich:', e.message)), 60000);
    setInterval(() => CK.tick().catch(e => log('Check-in:', e.message)), 30000);
    setInterval(() => S.tick().catch(e => log('Geplante Nachrichten:', e.message)), 30000);
    setInterval(() => W.tick().catch(e => log('Auto-Posts:', e.message)), 60000);
    setInterval(() => A.tick().catch(e => log('18+-Prüfung:', e.message)), 60000);
    const privacy = () => PV.tick().catch(e => log('Datenschutz-Fristen:', e.message));
    setTimeout(privacy, 60000); setInterval(privacy, 10 * 60000);
    setInterval(() => NL.tick().catch(e => log('Nexus-Abgleich:', e.message)), 60000);
    setInterval(() => R.tick().catch(e => log('Plattformen:', e.message)), 15000);
    const syncRules = () => RULES.tick().catch(() => log('Regelabgleich fehlgeschlagen.'));
    setTimeout(syncRules, 30000); setInterval(syncRules, 5 * 60000);
    setTimeout(() => DF.tick().catch(e => log('Automatik-Kanäle:', e.message)), 45000); setInterval(() => DF.tick().catch(e => log('Automatik-Kanäle:', e.message)), 60000);
    // Plesk/Passenger beendet Apps ohne Besuch nach einigen Minuten – sich selbst über die öffentliche Adresse wach halten
    const selfUrl = env('KEEPALIVE_URL', env('DASHBOARD_URL') ? env('DASHBOARD_URL').replace(/\/+$/, '') + '/health?keepalive=1' : '');
    if (selfUrl && (process.env.IN_PASSENGER === '1' || typeof PhusionPassenger !== 'undefined') && env('KEEPALIVE', '1') !== '0') {
        setInterval(() => fetch(selfUrl, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'ghostnode-bot-keepalive' } }).catch(() => {}), 60000);
        log('Wachhalten aktiv:', selfUrl);
    }
    // Web-Dashboard + /health (Plesk/Passenger erwartet ohnehin einen HTTP-Dienst – dort immer lauschen)
    const port = CFG.port || (process.env.IN_PASSENGER === '1' || typeof PhusionPassenger !== 'undefined' ? 3000 : 0);
    if (port) {
        const dash = require('./dashboard').createDashboard({ CFG, rest, store, log, botGuilds, music: M, tts: T, extras: X, server: S, siteListener: SITE_IN, roleGuard: RG, rooms: R, privacy: PV });
        http.createServer((q, s) => { if (q.url === '/health' || q.url.startsWith('/health?')) { s.writeHead(200, { 'Content-Type': 'application/json' }); return s.end(JSON.stringify(health(gw))); }
            dash.handle(q, s).catch(e => { log('Dashboard:', e.message); try { s.writeHead(500); s.end(); } catch (x) { /* schon gesendet */ } }); }).listen(...listenArgs(port), () => log('Web-Dashboard und /health auf Port', port));
    }
    const bye = () => { gw.stop(); T.stop(); M.stop(); AUDIO.close(); MX.stop(); TG.stop(); PL.flush(); R.flush(); store.flushAll(); process.exit(0); };
    process.on('SIGTERM', bye); process.on('SIGINT', bye);
    return gw;
}

if (process.env.BOT_NO_AUTOSTART !== '1') start();
module.exports = { CFG, COMMANDS, HANDLERS, PL, R, MX, TG, platformStatus, health, F, C, M, T, X, S, A, W, CK, SO, LY, NL, PV, SITE_IN, registerGuild, store, botGuilds, Gateway, onInteraction, checkRelease, registerCommands, firstHeartRate, start };

/** HOST (optional): z. B. 127.0.0.1 hinter einem Reverse-Proxy (ghostnode-root.sh); ohne HOST wie bisher auf allen Adressen (Plesk/Passenger) */
function listenArgs(port) { return process.env.HOST ? [port, process.env.HOST] : [port]; }
