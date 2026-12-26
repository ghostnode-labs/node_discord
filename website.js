'use strict';
/*
 * GhostNode-Bot – Funktionen des früheren „Website-Bots“ der GhostNode-Webseite (2.8, ein Bot für alles):
 *  /countdown · /termine · /online · /wo (Daten der Webseite über botapi.php) · /rechne · /wetter · /waehrung · /bild · 🔞 ***
 *  eigene Slash-Befehle je Server · Rollen-Knöpfe (zusammengeführt mit /rollenmenue) · Auto-Posts (RSS + Bilder-Quellen) ·
 *  Standard-Kanal der Webseite („In Discord teilen“) · Schnittstelle Webseite → Bot (siteapi, signiert) · einmalige Übernahme.
 * Früher liefen diese Dinge über den HTTP-Interactions-Endpunkt der Webseite (discord.php?interactions); jetzt über das Gateway.
 * Alles 18+ läuft durch das eine Tor in adult.js (Webseiten-Not-Aus, Server-Schalter, altersbeschränkter Kanal, Verified 18+).
 * core = { rest, log, store, site, adult, botId(), appId, registerGuild(gid) }
 */
const crypto = require('crypto');
const { createRoleGuard } = require('./rolesafe');
const { safeFetch } = require('./netsafe');
const COLOR = 0x38d5e6, GOLD = 0xf3c262, BLURPLE = 0x5865f2;
const ID = /^\d{15,22}$/;
const O = { SUB: 1, STR: 3, INT: 4, BOOL: 5, USER: 6, CHANNEL: 7, ROLE: 8, NUM: 10 };
const opt = (type, name, description, required = false, extra = {}) => Object.assign({ type, name, description, required }, extra);
const SRC = { e621: 'e621', e926: 'e926 (jugendfrei)', danbooru: 'Danbooru', gelbooru: 'Gelbooru', rule34: 'Rule34', yandere: 'Yande.re', konachan: 'Konachan', waifuim: 'waifu.im', waifupics: 'waifu.pics' };
const SFW = ['e926', 'danbooru', 'yandere', 'konachan', 'waifupics', 'waifuim'];
const NSFW = ['e621', 'rule34', 'gelbooru', 'danbooru', 'yandere', 'konachan', 'waifuim', 'waifupics'];
const RATINGS = ['safe', 'nsfw', 'questionable', 'explicit', 'all'];
const R2C = { safe: 's', nsfw: 'n', questionable: 'q', explicit: 'e', all: 'a' }, C2R = { s: 'safe', n: 'nsfw', q: 'questionable', e: 'explicit', a: 'all' };
const choices = l => l.map(v => ({ name: SRC[v], value: v }));

const COMMANDS = [
    { name: 'countdown', description: 'Die nächsten Countdowns (Cons, Urlaub, Geburtstage …)' },
    { name: 'termine', description: 'Die nächsten Termine aus dem Kalender der Webseite', options: [opt(O.INT, 'anzahl', 'Wie viele (1–10)', false, { min_value: 1, max_value: 10 })] },
    { name: 'online', description: 'Welche (freigegebenen) VRChat-Freunde gerade im Spiel sind' },
    { name: 'wo', description: 'Wo ist ein (freigegebener) VRChat-Freund gerade?', options: [opt(O.STR, 'name', 'Name oder Teil davon', true, { max_length: 64 })] },
    { name: 'rechne', description: 'Taschenrechner, z. B. (12+8)*1,19 oder 2^10', options: [opt(O.STR, 'ausdruck', 'Rechenausdruck', true, { max_length: 200 })] },
    { name: 'wetter', description: 'Aktuelles Wetter und Vorhersage für einen Ort', options: [opt(O.STR, 'ort', 'z. B. Hamburg', true, { max_length: 80 })] },
    { name: 'waehrung', description: 'Währung umrechnen (Tageskurse der EZB)', options: [opt(O.NUM, 'betrag', 'Betrag', true), opt(O.STR, 'von', 'z. B. EUR', true, { max_length: 3 }), opt(O.STR, 'nach', 'z. B. USD', true, { max_length: 3 })] },
    { name: 'bild', description: 'Zufälliges jugendfreies Bild (e926, Danbooru, waifu.pics …)', options: [opt(O.STR, 'tags', 'Tags bzw. Kategorie', false, { autocomplete: true }), opt(O.STR, 'quelle', 'Bilder-Seite', false, { choices: choices(SFW) })] },
    { name: 'nsfw', description: '🔞 Zufälliges NSFW-Bild (nur altersbeschränkte Kanäle, Verified 18+)', nsfw: true, options: [opt(O.STR, 'tags', 'Tags bzw. Kategorie', false, { autocomplete: true }),
        opt(O.STR, 'quelle', 'Bilder-Seite', false, { choices: choices(NSFW) }), opt(O.STR, 'inhalt', 'Fragwürdig oder explizit', false, { choices: [{ name: 'beides', value: 'nsfw' }, { name: 'fragwürdig', value: 'questionable' }, { name: 'explizit', value: 'explicit' }] })] },
];
const BUILTINS = COMMANDS.map(c => c.name);
const RESERVED_NOTE = 'eingebaut';
const NAME_RE = /^[-_\p{Ll}\p{Lo}\p{N}]{1,32}$/u;

// ---------------- Rechner (ohne eval) ----------------
function calc(expr) {
    const s = String(expr || '').replace(/,/g, '.').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/:/g, '/').replace(/\s+/g, '');
    if (!s || !/^[\d.+\-*/^%()]+$/.test(s)) throw new Error('Erlaubt sind Zahlen, + − × ÷ ^ % und Klammern.');
    if (s.length > 200) throw new Error('Zu lang.');
    let p = 0, depth = 0;
    const peek = () => s[p] || '';
    const expr0 = () => { let v = term(); while (peek() === '+' || peek() === '-') { const op = s[p++], r = term(); v = op === '+' ? v + r : v - r; } return v; };
    const term = () => { let v = pow(); while ('*/%'.includes(peek()) && peek()) { const op = s[p++], r = pow(); if (op === '*') v *= r; else if (r === 0) throw new Error('Division durch null.'); else v = op === '/' ? v / r : v % r; } return v; };
    const pow = () => { const b = unary(); if (peek() === '^') { p++; return b ** pow(); } return b; };
    const unary = () => { if (peek() === '-') { p++; return -unary(); } if (peek() === '+') { p++; return unary(); } return atom(); };
    const atom = () => {
        if (peek() === '(') { if (++depth > 50) throw new Error('Zu tief verschachtelt.'); p++; const v = expr0(); if (peek() !== ')') throw new Error('Klammer fehlt.'); p++; depth--; return v; }
        const m = /^\d+(\.\d+)?/.exec(s.slice(p)); if (!m) throw new Error('Ungültiger Ausdruck.'); p += m[0].length; return Number(m[0]);
    };
    const v = expr0();
    if (p !== s.length) throw new Error('Ungültiger Ausdruck.');
    if (!Number.isFinite(v)) throw new Error('Ergebnis zu groß.');
    return v;
}
const de = (n, d = 2) => Number(n).toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: d });

/** „18:30“, „morgen 9:00“, „24.12.“, „24.12.2026 18:00“ → ms (für /erinnerung, zusätzlich zu 10m/2h/1d) */
function parseWhen(t, nowMs = Date.now()) {
    const s = String(t || '').trim().toLowerCase(), n = new Date(nowMs);
    let m = /^(morgen\s+)?(\d{1,2})[:.](\d{2})$/.exec(s);
    if (m) { const d = new Date(n); d.setHours(+m[2], +m[3], 0, 0); if (m[1] || d.getTime() <= nowMs) d.setDate(d.getDate() + 1); return +m[2] < 24 && +m[3] < 60 ? d.getTime() : -1; }
    m = /^(\d{1,2})\.(\d{1,2})\.(\d{2,4})?\s*(?:(\d{1,2})[:.](\d{2}))?$/.exec(s);
    if (m) {
        let y = m[3] ? +m[3] : n.getFullYear(); if (y < 100) y += 2000;
        const d = new Date(y, +m[2] - 1, +m[1], m[4] ? +m[4] : 9, m[5] ? +m[5] : 0, 0, 0);
        if (!m[3] && d.getTime() <= nowMs) d.setFullYear(d.getFullYear() + 1);
        return d.getTime();
    }
    return -1;
}

// ---------------- RSS/Atom (einfacher eigener Leser, ohne Pakete) ----------------
function rssParse(xml) {
    const dec = t => String(t || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (x, c) => String.fromCodePoint(+c)).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const tag = (blk, name) => { const m = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i').exec(blk); return m ? m[1] : ''; };
    const attr = (blk, name, a) => { const m = new RegExp('<' + name + '\\b[^>]*\\b' + a + '=["\']([^"\']+)["\']', 'i').exec(blk); return m ? m[1] : ''; };
    const img = html => { const m = /<img[^>]+src=["'](https:\/\/[^"']+)/i.exec(String(html || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')); return m ? m[1] : ''; };
    const out = [];
    const items = String(xml).match(/<item[\s>][\s\S]*?<\/item>/gi);
    if (items) for (const b of items) {
        const link = dec(tag(b, 'link')), enc = attr(b, 'enclosure', 'url'), media = attr(b, 'media:content', 'url') || attr(b, 'media:thumbnail', 'url');
        out.push({ id: dec(tag(b, 'guid')) || link, title: dec(tag(b, 'title')), link, desc: dec(tag(b, 'description')).slice(0, 600),
            image: /^https:\/\//.test(enc) && /\.(jpe?g|png|gif|webp)/i.test(enc) ? enc : /^https:\/\//.test(media) ? media : img(tag(b, 'description')), ts: Date.parse(dec(tag(b, 'pubDate'))) || 0 });
    } else for (const b of String(xml).match(/<entry[\s>][\s\S]*?<\/entry>/gi) || []) {
        let link = ''; for (const l of b.match(/<link\b[^>]*>/gi) || []) { const rel = /rel=["']([^"']+)/i.exec(l), h = /href=["']([^"']+)/i.exec(l); if (h && (!rel || rel[1] === 'alternate')) link = h[1]; }
        out.push({ id: dec(tag(b, 'id')) || link, title: dec(tag(b, 'title')), link, desc: dec(tag(b, 'summary') || tag(b, 'content')).slice(0, 600), image: img(tag(b, 'content') || tag(b, 'summary')), ts: Date.parse(dec(tag(b, 'updated') || tag(b, 'published'))) || 0 });
    }
    if (!items && !out.length && !/<(rss|feed|rdf)/i.test(String(xml))) throw new Error('Das ist kein RSS- oder Atom-Feed.');
    return out.filter(x => x.id && /^https?:\/\//.test(x.link)).slice(0, 30);
}

function create(core) {
    const { rest, log, store } = core;
    const site = () => core.site || null;
    const adult = () => core.adult;
    const fetchFn = core.fetch || ((u, o) => fetch(u, o));
    const feedFetch = core.feedFetch || safeFetch;   // 9.4: Feeds nur über öffentliche Adressen (netsafe.js)
    const guard = core.roleGuard || createRoleGuard({ rest, log, botId: core.botId });
    const now = () => Date.now();
    const eph = (content, extra) => Object.assign({ content, flags: 64, allowed_mentions: { parse: [] } }, extra || {});
    const W = gid => { const d = store.get(gid); d.wsite = Object.assign({ disabled: [], nsfw_default: 'e621', sfw_default: 'e926', log: [], stats: {} }, d.wsite || {}); return d.wsite; };
    const panels = gid => { const d = store.get(gid); if (!Array.isArray(d.panels)) d.panels = []; return d.panels; };
    const slash = gid => { const d = store.get(gid); if (!Array.isArray(d.slash)) d.slash = []; return d.slash; };
    const aposts = gid => { const d = store.get(gid); if (!Array.isArray(d.autoposts)) d.autoposts = []; return d.autoposts; };
    const uname = u => (u && (u.global_name || u.username)) || '?';
    const userOf = it => (it.member && it.member.user) || it.user || { id: '0', username: '?' };
    function wlog(gid, it, what, ok, note) {
        if (!gid) return;
        const w = W(gid); w.log.unshift({ at: require('./zeit').stamp(), user: uname(userOf(it)), uid: String(userOf(it).id || ''), what, ok: !!ok, note: String(note || '').slice(0, 160) }); w.log = w.log.slice(0, 80);
        if (ok) w.stats[what] = (w.stats[what] || 0) + 1;
        store.save(gid);
    }
    const getJson = async (url, ms = 10000) => { const r = await fetchFn(url, { signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'ghostnode-bot' } }); if (!r.ok) throw new Error('Dienst nicht erreichbar (HTTP ' + r.status + ').'); return r.json(); };
    const off = (gid, name) => gid && W(gid).disabled.includes(name);
    // 2.11: Banne und Protokoll von der Webseite (sitemod.js)
    const SM = require('./sitemod').create({ rest, log, store, guard, botId: core.botId, now: core.now, siteGuild: w => siteGuild(w),
        adultOn: async () => { const a = adult(); return !!(a && (await a.siteState()).on); } });   // 🔞 Log-Klartext nur ohne Not-Aus
    const siteCall = async (a, data) => { if (!site()) throw new Error('Die Verbindung zur GhostNode-Webseite ist nicht eingerichtet.'); return site().call(a, data || {}); };

    // ---------------- Bilder (Quelle: Webseite, dort Filter & Schlüssel) ----------------
    /** prov, tags, rating → Nachricht mit „Noch eins“; 18+ nur durch das Tor */
    async function imageMessage(gid, it, prov, tags, rating, what) {
        try {
            const r = await siteCall('img_random', { provider: prov, q: tags, rating, more: 'm|' + prov + '|' + R2C[rating] + '|' + String(tags).slice(0, 80) });
            if (!r || !r.payload) { wlog(gid, it, what, false, 'nichts gefunden: ' + tags); return { content: '🔍 Nichts gefunden für `' + (tags || '–') + '` bei ' + (SRC[prov] || prov) + '.' }; }
            wlog(gid, it, what, true, prov + ' ' + tags);
            return sanitize(r.payload, true);
        } catch (e) { wlog(gid, it, what, false, e.message); return { content: '⚠ ' + e.message }; }
    }
    /** Nachricht der Webseite entschärfen: nur Text, Embeds, Link-Knöpfe und unsere „Noch eins“-Knöpfe */
    function sanitize(p, allowMore) {
        const out = { allowed_mentions: { parse: [] } };
        if (p.content) out.content = String(p.content).slice(0, 2000);
        if (Array.isArray(p.embeds)) out.embeds = p.embeds.slice(0, 10).filter(e => e && typeof e === 'object');
        if (Array.isArray(p.components)) { const rows = p.components.slice(0, 5).map(r => ({ type: 1, components: (r.components || []).filter(b => b && b.type === 2 && ((b.style === 5 && /^https:\/\//.test(String(b.url || ''))) || (allowMore && /^m\|/.test(String(b.custom_id || ''))))).slice(0, 5) })).filter(r => r.components.length); if (rows.length) out.components = rows; }
        if (p.poll && typeof p.poll === 'object') out.poll = p.poll;
        return out;
    }

    /** 18+-Antwort mit Prüfung „direkt vor dem Senden“ (bot.js fragt data.still() ab) */
    const gated = (data, still) => still ? Object.defineProperty(data, 'still', { value: still, configurable: true }) : data;
    const gateFor = (gid, uid) => { const A = adult(); return A && A.sendGate ? A.sendGate(gid, uid) : null; };

    // ---------------- Befehle ----------------
    const H = {
        async countdown(it) {
            if (off(it.guild_id, 'countdown')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            const r = await siteCall('svc_countdowns');
            const up = (r.items || []).slice(0, 6);
            if (!up.length) return { content: 'Gerade keine Countdowns. ⏳' };
            return { embeds: [{ title: '⏳ Countdowns', color: GOLD, description: up.map(e => (e.icon || '⏳') + ' **' + e.title + '** – <t:' + e.ts + ':R> (<t:' + e.ts + ':D>)').join('\n') }] };
        },
        async termine(it, o) {
            if (off(it.guild_id, 'termine')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            const r = await siteCall('svc_calendar', { count: Math.max(1, Math.min(10, Number(o.anzahl) || 5)) });
            const items = r.items || [];
            if (!items.length) return { content: 'Keine Termine in den nächsten 90 Tagen. 📅' };
            return { embeds: [{ title: '📅 Nächste Termine', color: COLOR, description: items.map(x => '📅 ' + (x.cancelled === true ? '~~' + x.title + '~~ (abgesagt)' : '**' + x.title + '**') + ' – ' + (x.all_day ? '<t:' + x.start + ':D>' : '<t:' + x.start + ':f>') + ' (<t:' + x.start + ':R>)' + (x.location ? ' · 📍 ' + x.location : '')).join('\n').slice(0, 4000) }] };
        },
        async online(it) {
            if (off(it.guild_id, 'online')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            const r = await siteCall('svc_online');
            if (r.notice) return eph(r.notice);
            const on = r.online || [];
            if (!on.length) return { embeds: [{ title: '🟢 Gerade im Spiel', color: COLOR, description: 'Niemand von den freigegebenen Freunden ist gerade in VRChat.' + (r.active ? '\n🟡 ' + r.active + ' online, aber nicht im Spiel.' : '') }] };
            return { embeds: [{ title: '🟢 Gerade im Spiel (' + on.length + ')', color: COLOR, description: (on.slice(0, 40).map(f => '• **' + f.name + '** – ' + f.where).join('\n') + (r.active ? '\n\n🟡 ' + r.active + ' weitere online, nicht im Spiel' : '')).slice(0, 4000), footer: { text: 'VRC Nexus' + (r.synced ? ' · Stand ' + new Date(r.synced * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) : '') } }] };
        },
        async wo(it, o) {
            if (off(it.guild_id, 'wo')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            const r = await siteCall('svc_online', { q: String(o.name || '').slice(0, 64) });
            if (r.notice) return eph(r.notice);
            const hits = r.hits || [];
            if (!hits.length) return eph('🔎 Keinen freigegebenen Freund mit „' + String(o.name || '') + '“ gefunden.');
            return { embeds: [{ title: '📍 Wo?', color: COLOR, description: hits.slice(0, 10).map(f => '**' + f.name + '** – ' + f.where + (f.status ? ' · „' + f.status + '“' : '')).join('\n') }] };
        },
        async rechne(it, o) {
            if (off(it.guild_id, 'rechne')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            let v; try { v = calc(o.ausdruck); } catch (e) { return eph('🧮 ' + e.message); }
            return { content: '🧮 `' + String(o.ausdruck).replace(/`/g, '').slice(0, 200) + '` = **' + de(v, 6) + '**' };
        },
        async wetter(it, o) {
            if (off(it.guild_id, 'wetter')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            const city = String(o.ort || '').trim().slice(0, 80), base = (process.env.WX_BASE || '').replace(/\/+$/, '');
            const geo = await getJson((base || 'https://geocoding-api.open-meteo.com') + '/v1/search?' + new URLSearchParams({ name: city, count: '1', language: 'de' }));
            const p = geo.results && geo.results[0];
            if (!p) return { content: '🌍 Ort „' + city + '“ nicht gefunden.' };
            const d = await getJson((base || 'https://api.open-meteo.com') + '/v1/forecast?' + new URLSearchParams({ latitude: p.latitude, longitude: p.longitude, timezone: 'auto', forecast_days: '3',
                current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m', daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' }));
            const codes = { 0: '☀️ klar', 1: '🌤️ überwiegend klar', 2: '⛅ teils bewölkt', 3: '☁️ bedeckt', 45: '🌫️ Nebel', 48: '🌫️ Nebel', 51: '🌦️ Niesel', 53: '🌦️ Niesel', 55: '🌧️ Niesel', 61: '🌦️ leichter Regen', 63: '🌧️ Regen', 65: '🌧️ starker Regen',
                71: '🌨️ leichter Schnee', 73: '🌨️ Schnee', 75: '❄️ starker Schnee', 80: '🌦️ Schauer', 81: '🌧️ Schauer', 82: '⛈️ heftige Schauer', 95: '⛈️ Gewitter', 96: '⛈️ Gewitter', 99: '⛈️ Gewitter' };
            const c = d.current || {}, dy = d.daily || {};
            const fields = (dy.time || []).map((day, i) => ({ name: i === 0 ? 'Heute' : new Date(day).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }), inline: true,
                value: (codes[dy.weather_code[i]] || '🌡️') + '\n' + Math.round(dy.temperature_2m_min[i]) + '° / ' + Math.round(dy.temperature_2m_max[i]) + '°' + ((dy.precipitation_probability_max || [])[i] >= 30 ? ' · ☔ ' + dy.precipitation_probability_max[i] + ' %' : '') }));
            wlog(it.guild_id, it, 'wetter', true, p.name);
            return { embeds: [{ title: '📍 ' + p.name + (p.admin1 ? ', ' + p.admin1 : ''), color: COLOR, description: '**' + Math.round(c.temperature_2m || 0) + ' °C** · ' + (codes[c.weather_code] || '') + '\ngefühlt ' + Math.round(c.apparent_temperature || 0) + ' °C · 💧 ' + (c.relative_humidity_2m || 0) + ' % · 💨 ' + Math.round(c.wind_speed_10m || 0) + ' km/h', fields, footer: { text: 'Daten: Open-Meteo' } }] };
        },
        async waehrung(it, o) {
            if (off(it.guild_id, 'waehrung')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            const amt = Number(o.betrag) || 0, from = String(o.von || '').replace(/[^a-z]/gi, '').toUpperCase(), to = String(o.nach || '').replace(/[^a-z]/gi, '').toUpperCase();
            if (from.length !== 3 || to.length !== 3) return eph('💱 Bitte Währungscodes mit drei Buchstaben angeben, z. B. EUR, USD, GBP, JPY.');
            if (from === to) return { content: '💱 ' + de(amt) + ' ' + from + ' = ' + de(amt) + ' ' + to };
            const base = (process.env.FX_BASE || 'https://api.frankfurter.app').replace(/\/+$/, '');
            const j = await getJson(base + '/latest?' + new URLSearchParams({ amount: String(amt), from, to }));
            if (!j.rates || j.rates[to] === undefined) return eph('💱 Diese Währung kenne ich nicht.');
            wlog(it.guild_id, it, 'waehrung', true, from + '→' + to);
            return { content: '💱 **' + de(amt) + ' ' + from + '** = **' + de(j.rates[to]) + ' ' + to + '**  _(Kurs vom ' + new Date(j.date || Date.now()).toLocaleDateString('de-DE') + ', EZB)_' };
        },
        async bild(it, o) {
            if (off(it.guild_id, 'bild')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            const w = W(it.guild_id), prov = SFW.includes(o.quelle) ? o.quelle : (SFW.includes(w.sfw_default) ? w.sfw_default : 'e926');
            return imageMessage(it.guild_id, it, prov, String(o.tags || '').trim().slice(0, 200), 'safe', 'bild');
        },
        async nsfw(it, o) {
            if (off(it.guild_id, 'nsfw')) return eph('Dieser Befehl ist auf diesem Server ausgeschaltet.');
            const still = gateFor(it.guild_id, userOf(it).id);
            const why = await adult().check(it.guild_id, { channel: it.channel_id, chHint: it.channel, user: userOf(it).id });
            if (why) return eph(why);
            const w = W(it.guild_id), prov = NSFW.includes(o.quelle) ? o.quelle : (NSFW.includes(w.nsfw_default) ? w.nsfw_default : 'e621');
            const rating = ['questionable', 'explicit'].includes(o.inhalt) ? o.inhalt : 'nsfw';
            return gated(await imageMessage(it.guild_id, it, prov, String(o.tags || '').trim().slice(0, 200), rating, 'nsfw'), still);
        },
    };
    const EPH = new Set();

    /** eigene Slash-Befehle (je Server, bei Discord als Server-Befehle registriert) */
    async function custom(it) {
        const gid = it.guild_id, name = String(it.data.name || ''), c = slash(gid).find(x => x.name === name);
        if (!c) return null;
        const u = userOf(it), raw = it.data.options || [], text = String((raw.find(x => x.name === 'text') || {}).value || '').slice(0, 500);
        const still = c.nsfw ? gateFor(gid, u.id) : null;
        if (c.nsfw) { const why = await adult().check(gid, { channel: it.channel_id, chHint: it.channel, user: u.id }); if (why) return eph(why); }
        const fill = t => String(t || '').replace(/\{random:([^}]+)\}/g, (m, l) => { const o = l.split('|').map(s => s.trim()); return o[Math.floor(Math.random() * o.length)]; })
            .replace(/\{(user|name|channel|text|date|time|server)\}/g, (m, k) => ({ user: '<@' + u.id + '>', name: uname(u), channel: '<#' + it.channel_id + '>', text,
                date: new Date().toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' }), time: new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }), server: store.get(gid).meta.name || 'dem Server' })[k]);
        c.uses = (c.uses || 0) + 1; store.save(gid);
        const img = /^https:\/\//.test(c.image || '') ? c.image : '';
        const out = c.embed ? { embeds: [Object.assign({ description: fill(c.response).slice(0, 4000), color: c.color || BLURPLE }, c.title ? { title: fill(c.title).slice(0, 256) } : {}, img ? { image: { url: img } } : {})] }
            : { content: (fill(c.response) + (img ? '\n' + img : '')).slice(0, 2000) };
        out.allowed_mentions = { parse: ['users'] };
        if (c.ephemeral) out.flags = 64;
        return gated(out, still);
    }
    const customDefs = gid => slash(gid).map(c => Object.assign({ name: c.name, type: 1, description: String(c.desc || 'Eigener Befehl').slice(0, 100), options: [opt(O.STR, 'text', 'Zusatz-Text (für {text})')] }, c.nsfw ? { nsfw: true } : {}));

    /** Tag-Vorschläge für /bild und /nsfw (Typ 4) */
    async function autocomplete(it) {
        const raw = it.data.options || [], o = Object.fromEntries(raw.map(x => [x.name, x.value])), focused = String((raw.find(x => x.focused) || {}).value || '');
        const isN = it.data.name === 'nsfw', w = W(it.guild_id || '0');
        const still = isN ? gateFor(it.guild_id, userOf(it).id) : null;
        if (isN && (await adult().check(it.guild_id, { channel: it.channel_id, chHint: it.channel, user: userOf(it).id }))) return [];
        const prov = String(o.quelle || (isN ? w.nsfw_default : w.sfw_default));
        if (!(isN ? NSFW : SFW).includes(prov)) return [];
        const words = focused.split(/\s+/), last = words.pop(), prefix = words.length ? words.join(' ') + ' ' : '';
        try {
            const r = await siteCall('img_tags', { provider: prov, term: last, nsfw: isN });
            if (still && still()) return [];   // inzwischen Pause oder Not-Aus
            return (r.tags || []).slice(0, 25).map(t => { const v = (prefix + t.tag).slice(0, 100); return { name: (v + (t.count ? ' (' + t.count + ')' : '')).slice(0, 100), value: v }; });
        } catch (e) { return []; }
    }

    // ---------------- Rollen-Knöpfe (zusammengeführt mit /rollenmenue) ----------------
    function panelMessage(p) {
        const rows = [];
        const btns = p.buttons.slice(0, 25);
        for (let i = 0; i < btns.length; i += 5) rows.push({ type: 1, components: btns.slice(i, i + 5).map(b => {
            const x = { type: 2, style: [1, 2, 3, 4].includes(Number(b.style)) ? Number(b.style) : 2, label: String(b.label || 'Rolle').slice(0, 80), custom_id: 'rp:' + p.id + ':' + b.role };
            if (b.emoji) { const m = /^<a?:(\w+):(\d+)>$/.exec(b.emoji); x.emoji = m ? { name: m[1], id: m[2] } : { name: String(b.emoji).slice(0, 8) }; }
            return x; }) });
        const mode = { toggle: 'Klicken = Rolle nehmen oder abgeben.', unique: 'Du kannst nur **eine** dieser Rollen haben.', add: 'Klicken, um die Rolle zu erhalten.' }[p.mode] || '';
        return { embeds: [{ title: p.title, description: (String(p.desc || '') + '\n\n*' + mode + '*').trim(), color: Number(p.color) || BLURPLE }], components: rows, allowed_mentions: { parse: [] } };
    }
    /** von /rollenmenue: Panel anlegen und posten */
    async function quickPanel(gid, channel, title, roles, rmap) {
        const p = { id: crypto.randomBytes(4).toString('hex'), channel, title: String(title).slice(0, 256), desc: 'Klick auf einen Knopf, um dir die Rolle zu geben – nochmal klicken nimmt sie wieder weg.', color: COLOR, mode: 'toggle',
            buttons: roles.map(r => ({ role: r, label: ((rmap[r] && rmap[r].name) || 'Rolle').slice(0, 80), emoji: '', style: 2 })), message: '' };
        const m = await rest('POST', '/channels/' + channel + '/messages', panelMessage(p));
        p.message = String(m && m.id || ''); panels(gid).push(p); store.save(gid);
        return p;
    }
    async function onComponent(it) {
        const cid = String(it.data.custom_id || ''), gid = it.guild_id, u = userOf(it);
        if (cid.startsWith('m|')) {
            const [, prov, r, tags = ''] = cid.split('|');
            const rating = C2R[r] || 'safe';
            if (!SRC[prov]) return { type: 4, data: eph('Unbekannte Quelle.') };
            const still = rating !== 'safe' ? gateFor(gid, u.id) : null;
            if (rating !== 'safe') { const why = await adult().check(gid, { channel: it.channel_id, chHint: it.channel, user: u.id }); if (why) return { type: 4, data: eph(why) }; }
            return { type: 4, data: gated(await imageMessage(gid, it, prov, tags, rating, rating === 'safe' ? 'bild' : 'nsfw'), still) };
        }
        const m = /^rp:(\w{1,20}):(\d{15,22})$/.exec(cid);
        if (!m || !gid) return { type: 4, data: eph('Unbekannter Knopf.') };
        const p = panels(gid).find(x => x.id === m[1]);
        if (!p || !p.buttons.some(b => b.role === m[2])) return { type: 4, data: eph('Dieser Knopf ist veraltet.') };
        const mine = (it.member.roles || []).map(String), has = mine.includes(m[2]), label = (p.buttons.find(b => b.role === m[2]) || {}).label || 'Rolle';
        const base = '/guilds/' + gid + '/members/' + u.id + '/roles/', why = { 'X-Audit-Log-Reason': encodeURIComponent('Rollen-Knopf') };
        if (has && p.mode === 'add') return { type: 4, data: eph('✅ Du hast **' + label + '** schon.') };
        if (has) { await rest('DELETE', base + m[2], undefined, 0, why); wlog(gid, it, 'rolle', true, '− ' + label); return { type: 4, data: eph('➖ Rolle **' + label + '** entfernt.') }; }
        const no = await guard.canApply(gid, m[2], store);   // 9.4: auch beim Vergeben prüfen (Rolle kann inzwischen Verwaltungsrechte haben)
        if (no) { wlog(gid, it, 'rolle', false, no); return { type: 4, data: eph('⛔ Diese Rolle vergibt der Bot nicht (mehr): ' + no) }; }
        const removed = [];
        if (p.mode === 'unique') for (const b of p.buttons) if (b.role !== m[2] && mine.includes(b.role)) { await rest('DELETE', base + b.role, undefined, 0, why); removed.push(b.label); }
        await rest('PUT', base + m[2], undefined, 0, why);
        wlog(gid, it, 'rolle', true, '+ ' + label);
        return { type: 4, data: eph('✅ Rolle **' + label + '** erhalten.' + (removed.length ? ' (entfernt: ' + removed.join(', ') + ')' : '')) };
    }

    // ---------------- Auto-Posts ----------------
    async function runAutoposts(t = now(), only) {
        let sent = 0;
        for (const gid of store.guilds()) {
            const d = store.get(gid); if (!Array.isArray(d.autoposts) || !d.autoposts.length) continue;
            let changed = false;
            for (const a of d.autoposts) {
                if (only && a.id !== only) continue;
                if (a.paused || (a.next_at || 0) > t) continue;
                changed = true; a.next_at = t + Math.max(a.kind === 'social' ? 10 : 30, a.interval || 240) * 60000;
                try {
                    if (a.kind === 'social') {   // 2.11: Reddit/Bluesky/Mastodon/YouTube über die Social-API (social.js)
                        if (!core.social) throw new Error('Social-Auto-Posts sind nicht eingerichtet.');
                        sent += await core.social.autopost(gid, a);
                    } else if (a.kind === 'rss') {
                        const r = await feedFetch(a.url, { timeout: 15000, headers: { 'User-Agent': 'ghostnode-bot (RSS)' } });
                        if (!r.ok) throw new Error('Feed nicht erreichbar (HTTP ' + r.status + ').');
                        const items = rssParse(await r.text()), seen = a.seen || [];
                        let fresh = items.filter(x => !seen.includes(x.id)); if (!seen.length) fresh = fresh.slice(0, 1);
                        for (const x of fresh.slice(0, 3).reverse()) {
                            const e = { title: x.title.slice(0, 256), url: x.link, description: x.desc.slice(0, 600), color: GOLD, footer: { text: '📡 ' + String(a.name).slice(0, 100) } };
                            if (x.image) e.image = { url: x.image }; if (x.ts) e.timestamp = new Date(x.ts).toISOString();
                            await rest('POST', '/channels/' + a.channel + '/messages', { embeds: [e], allowed_mentions: { parse: [] } }); sent++;
                        }
                        a.seen = [...new Set([...items.map(x => x.id), ...seen])].slice(0, 300);
                    } else {
                        const n18 = a.rating !== 'safe';
                        const still = n18 ? gateFor(gid) : null;
                        if (n18) { const why = await adult().check(gid, { channel: a.channel }); if (why) { a.paused = true; throw new Error(why.replace(/^🔞 /, '') + ' – 18+-Auto-Post pausiert.'); } }
                        const r = await siteCall('img_random', { provider: a.provider, q: a.q || '', rating: a.rating, exclude: (a.seen || []).slice(0, 150), note: a.note || '' });
                        if (!r || !r.payload) throw new Error('Nichts gefunden.');
                        const late = still && still();   // Not-Aus oder 18+ aus, während das Bild geholt wurde
                        if (late) { a.paused = true; throw new Error(late.replace(/^(🔞|⏸) /, '') + ' – 18+-Auto-Post pausiert.'); }
                        const m = await rest('POST', '/channels/' + a.channel + '/messages', gated(sanitize(r.payload, false), still));
                        if (n18) adult().remember(gid, a.channel, m && m.id);
                        a.seen = [String(r.key || ''), ...(a.seen || [])].filter(Boolean).slice(0, 300); sent++;
                    }
                    a.last_post = t; a.last_error = ''; a.count = (a.count || 0) + 1;
                } catch (e) { a.last_error = String(e.message).replace(/^Discord \S+ \S+: /, '').slice(0, 300); }
            }
            if (changed) store.save(gid);
        }
        return sent;
    }
    /** 18+-Auto-Posts eines Servers (oder aller) anhalten – Not-Aus */
    function pauseAdult(gid) { let n = 0; for (const g of gid ? [gid] : store.guilds()) { const d = store.get(g); for (const a of d.autoposts || []) if (a.rating && a.rating !== 'safe' && !a.paused) { a.paused = true; a.last_error = '18+ abgeschaltet (Not-Aus).'; n++; } store.save(g); } return n; }
    let lastState = null;
    async function tick(t = now()) {
        await SM.tick(t).catch(e => log('GhostNode-Banne:', e.message));   // 2.11: befristete Banne aufheben
        const st = await adult().siteState();
        if (lastState !== false && !st.on) pauseAdult();   // Not-Aus der Webseite → alle 18+-Auto-Posts sofort anhalten
        lastState = st.on;
        return runAutoposts(t);
    }

    // ---------------- Standard-Kanal der Webseite ----------------
    function siteGuild(want) {
        const ids = store.guilds().filter(g => { const m = store.get(g).meta; return m.name && !m.left; });
        if (want && ids.includes(String(want))) return String(want);
        return ids.find(g => store.get(g).meta.site_default) || (ids.length === 1 ? ids[0] : '');
    }

    // ---------------- Übernahme der Website-Bot-Einstellungen (einmalig, wiederholbar ohne Doppelte) ----------------
    async function importSite(data, by) {
        const gid = siteGuild(data.guild);
        if (!gid) throw new Error('Der Bot ist nicht auf dem Server der Webseite (Server-ID ' + (data.guild || '–') + ').');
        const d = store.get(gid), chans = await rest('GET', '/guilds/' + gid + '/channels'), ids = new Set(chans.map(c => String(c.id)));
        const roles = new Set((await rest('GET', '/guilds/' + gid + '/roles')).map(r => String(r.id)));
        const same = data.old_bot && core.botId && String(data.old_bot) === String(core.botId());
        const res = { guild: gid, panels: 0, autoposts: 0, commands: 0, welcome: false, channel: false, scheduled: 0, skipped: [] };
        for (const g of store.guilds()) if (g !== gid && store.get(g).meta.site_default) { store.get(g).meta.site_default = false; store.save(g); }
        d.meta.site_default = true;
        if (data.channel && ids.has(String(data.channel)) && !d.cfg.site_channel) { d.cfg.site_channel = String(data.channel); res.channel = true; }
        // Begrüßung, Abschied und Auto-Rolle: zusammengeführt mit der Begrüßung des Bots – vorhandene Bot-Werte bleiben
        const wl = data.welcome || {};
        if (wl.on && ids.has(String(wl.channel)) && !d.cfg.welcome_channel) { d.cfg.welcome_channel = String(wl.channel); d.cfg.welcome_text = String(wl.text || d.cfg.welcome_text).slice(0, 1000); d.cfg.welcome_embed = !!wl.embed; d.cfg.welcome_color = /^#[0-9a-f]{6}$/i.test(wl.color || '') ? wl.color : '#38d5e6'; res.welcome = true; }
        if (wl.bye_on && ids.has(String(wl.bye_channel)) && !d.cfg.goodbye_channel) { d.cfg.goodbye_channel = String(wl.bye_channel); d.cfg.goodbye_text = String(wl.bye_text || d.cfg.goodbye_text).slice(0, 1000); res.welcome = true; }
        if (wl.autorole && roles.has(String(wl.autorole)) && !d.cfg.autoroles.includes(String(wl.autorole)) && d.cfg.autoroles.length < 10) { d.cfg.autoroles.push(String(wl.autorole)); res.welcome = true; }
        // Rollen-Knöpfe: gleicher custom_id-Aufbau (rp:<id>:<rolle>) – alte Nachrichten funktionieren weiter, wenn es dieselbe Bot-Anwendung war
        const pl = panels(gid);
        for (const p of Array.isArray(data.panels) ? data.panels : []) {
            const pid = String(p.id || '').replace(/\W/g, '').slice(0, 20); if (!pid || pl.some(x => x.id === pid || x.site_id === pid)) continue;
            if (!ids.has(String(p.channel))) { res.skipped.push('Rollen-Knöpfe „' + String(p.title || pid).slice(0, 40) + '“ (Kanal fehlt)'); continue; }
            const buttons = (p.buttons || []).filter(b => roles.has(String(b.role))).slice(0, 25).map(b => ({ role: String(b.role), label: String(b.label || 'Rolle').slice(0, 80), emoji: String(b.emoji || '').slice(0, 64), style: Number(b.style) || 2 }));
            if (!buttons.length) continue;
            pl.push({ id: pid, site_id: pid, channel: String(p.channel), title: String(p.title || 'Rollen auswählen').slice(0, 256), desc: String(p.desc || '').slice(0, 2000), color: Number(p.color) || BLURPLE,
                mode: ['toggle', 'unique', 'add'].includes(p.mode) ? p.mode : 'toggle', buttons, message: same ? String(p.message || '') : '', repost: !same });
            res.panels++;
        }
        // Auto-Posts: 18+ kommen IMMER pausiert an und laufen erst, wenn 18+ auf dem Server an ist (Tor in adult.js)
        const al = aposts(gid);
        for (const a of Array.isArray(data.autoposts) ? data.autoposts : []) {
            const aid = String(a.id || '').replace(/\W/g, '').slice(0, 20); if (!aid || al.some(x => x.id === aid || x.site_id === aid)) continue;
            if (!ids.has(String(a.channel))) { res.skipped.push('Auto-Post „' + String(a.name || aid).slice(0, 40) + '“ (Kanal fehlt)'); continue; }
            const kind = a.kind === 'rss' ? 'rss' : 'images', rating = kind === 'images' && RATINGS.includes(a.rating) ? a.rating : 'safe';
            const x = { id: aid, site_id: aid, name: String(a.name || '').slice(0, 80), kind, channel: String(a.channel), interval: Math.max(30, Math.min(10080, Number(a.interval) || 240)), paused: !!a.paused || rating !== 'safe',
                last_error: rating !== 'safe' ? 'Übernommen – 18+ startet erst, wenn 18+ auf dem Server eingeschaltet ist.' : '', last_post: 0, count: Number(a.count) || 0, seen: (a.seen || []).slice(0, 300).map(String), note: String(a.note || '').slice(0, 300), next_at: now() + 60000 };
            if (kind === 'rss') { if (!/^https?:\/\//.test(String(a.url || ''))) continue; x.url = String(a.url); }
            else { x.provider = SRC[a.provider] ? a.provider : 'e926'; x.rating = rating; x.q = String(a.q || '').slice(0, 200); }
            al.push(x); res.autoposts++;
        }
        // eigene Slash-Befehle + Einstellungen der eingebauten
        const sl = slash(gid), taken = new Set(core.commandNames ? core.commandNames() : []);
        const cmds = data.cmds || {};
        for (const c of Array.isArray(cmds.custom) ? cmds.custom : []) {
            const n = String(c.name || '').toLowerCase(); if (!NAME_RE.test(n) || sl.some(x => x.name === n)) continue;
            if (taken.has(n)) { res.skipped.push('/' + n + ' (Name gibt es im Bot schon)'); continue; }
            sl.push({ name: n, desc: String(c.desc || '').slice(0, 100), response: String(c.response || '').slice(0, 2000), title: String(c.title || '').slice(0, 256), embed: !!c.embed, color: Number(c.color) || BLURPLE,
                image: /^https:\/\/\S+$/.test(String(c.image || '')) ? String(c.image) : '', ephemeral: !!c.ephemeral, nsfw: !!c.nsfw, uses: Number(c.uses) || 0 });
            res.commands++;
        }
        const w = W(gid), map = { würfel: 'wuerfel', münze: 'muenze', wähle: 'auswahl', währung: 'waehrung', zufallszahl: 'zufall' };
        for (const n of Array.isArray(cmds.disabled) ? cmds.disabled : []) { const b = map[n] || n; if (BUILTINS.includes(b) && !w.disabled.includes(b)) w.disabled.push(b); }
        if (SFW.includes(cmds.sfw_default)) w.sfw_default = cmds.sfw_default;
        if (NSFW.includes(cmds.nsfw_default)) w.nsfw_default = cmds.nsfw_default;
        // geplante Nachrichten der alten Zentrale (gleiches Format wie server.js importSite)
        if (!Array.isArray(d.sched)) d.sched = [];
        const have = new Set(d.sched.map(s => s.site_id).filter(Boolean)), taken2 = [];
        for (const s of Array.isArray(data.scheduled) ? data.scheduled : []) {
            const sid = String(s.id || ''); if (!/^[\w-]{1,40}$/.test(sid)) continue;
            if (!ids.has(String(s.channel)) || !s.payload || typeof s.payload !== 'object') { res.skipped.push('geplante Nachricht ' + sid + ' (Kanal fehlt)'); continue; }
            taken2.push(sid); if (have.has(sid)) continue;
            const payload = Object.assign({}, s.payload); if (payload.content === '') delete payload.content;
            d.sched.push({ id: 's' + sid, site_id: sid, channel: String(s.channel), channel_name: String(s.channel_name || '').slice(0, 100), payload, at: Number(s.at) * 1000 || now(),
                repeat: ['daily', 'weekly', 'monthly'].includes(s.repeat) ? s.repeat : 'none', paused: !!s.paused, by: String(s.created_by || '').slice(0, 64) + ' (Webseite)', last_sent: (Number(s.last_sent) || 0) * 1000, last_error: '' });
            res.scheduled++;
        }
        d.sched.sort((a, b) => a.at - b.at);
        res.scheduled_ids = taken2;
        d.meta.site_import = { at: now(), by: String(by || '').slice(0, 64) };
        store.save(gid); store.flush(gid);
        if (res.commands && core.registerGuild) await core.registerGuild(gid).catch(e => res.skipped.push('Registrieren der eigenen Befehle: ' + e.message));
        if (core.adult) core.adult.audit(gid, 'Webseite', 'Übernahme der Website-Bot-Einstellungen (' + res.autoposts + ' Auto-Posts, 18+ pausiert)');
        log('Website-Bot übernommen:', gid, JSON.stringify({ p: res.panels, a: res.autoposts, c: res.commands, s: res.scheduled }));
        return res;
    }

    // ---------------- Schnittstelle Webseite → Bot ----------------
    async function siteHandle(a, b) {
        switch (a) {
            case 'status': { const gid = siteGuild(b.guild); return { ok: true, guild: gid, name: gid ? store.get(gid).meta.name || '' : '', channel: gid ? store.get(gid).cfg.site_channel || '' : '', imported: gid ? store.get(gid).meta.site_import || null : null, version: require('./package.json').version }; }
            case 'guild_info': {
                const gid = siteGuild(b.guild); if (!gid) throw new Error('Kein Server für die Webseite gewählt.');
                const g = await rest('GET', '/guilds/' + gid + '?with_counts=true');
                const ev = await rest('GET', '/guilds/' + gid + '/scheduled-events?with_user_count=true').catch(() => []);
                const next = (ev || []).sort((x, y) => String(x.scheduled_start_time).localeCompare(String(y.scheduled_start_time)))[0];
                return { name: g.name, icon: g.icon ? 'https://cdn.discordapp.com/icons/' + gid + '/' + g.icon + '.png?size=128' : '', members: g.approximate_member_count || 0, online: g.approximate_presence_count || 0,
                    boosts: g.premium_subscription_count || 0, tier: g.premium_tier || 0, event: next ? { name: next.name, ts: Math.floor(Date.parse(next.scheduled_start_time) / 1000), users: next.user_count || 0 } : null };
            }
            case 'channels': {
                const gid = siteGuild(b.guild); if (!gid) throw new Error('Kein Server für die Webseite gewählt.');
                const list = await rest('GET', '/guilds/' + gid + '/channels');
                return { channels: list.filter(c => [0, 5].includes(c.type)).sort((x, y) => x.position - y.position).map(c => ({ id: String(c.id), name: c.name, nsfw: !!c.nsfw })) };
            }
            case 'send': {
                const gid = siteGuild(b.guild); if (!gid) throw new Error('Kein Server für die Webseite gewählt.');
                const d = store.get(gid), ch = String(b.channel || d.cfg.site_channel || '');
                if (!ID.test(ch)) throw new Error('Im Bot-Dashboard ist kein Standard-Kanal für die Webseite eingestellt.');
                const list = await rest('GET', '/guilds/' + gid + '/channels'), c = list.find(x => String(x.id) === ch && [0, 5].includes(x.type));
                if (!c) throw new Error('Der Kanal gehört nicht zum Server der Webseite.');
                const still = b.nsfw ? gateFor(gid) : null;
                if (b.nsfw) { const why = await adult().check(gid, { channel: ch }); if (why) throw new Error(why.replace(/^🔞 /, '🔞 ')); }
                const p = sanitize(b.payload || {}, false);
                if (!p.content && !(p.embeds && p.embeds.length)) throw new Error('Leere Nachricht.');
                const m = await rest('POST', '/channels/' + ch + '/messages', gated(p, still));
                if (b.nsfw) adult().remember(gid, ch, m && m.id);
                return { ok: true, channel: c.name };
            }
            case 'import': return importSite(b.data || {}, b.by);
            case 'ban': return SM.siteBan(b);     // 2.11: Bann/Entbannen von der Webseite (nur GhostNode-Banne)
            case 'log': return SM.siteLog(b);     // 2.11: Audit/Ereignisse in einen Kanal (18+ nur maskiert, nur altersbeschränkt)
            case 'tg18_sync': { const r = await adult().tgReconcile('Webseite'); return Object.assign({ ok: true }, r); }   // 🔞 *** Telegram: sofort abgleichen
            case 'nsfw_off': { const n = await adult().sitePanic(); const p = pauseAdult(); return { ok: true, roles: n, paused: p }; }
        }
        throw new Error('Unbekannte Aktion.');
    }

    // ---------------- Dashboard ----------------
    function actions(hp) {
        const { need, needCh, assignable, P, bad } = hp;
        const cmdNames = () => new Set(core.commandNames ? core.commandNames() : []);
        return Object.assign(SM.actions(hp), {
            async wsite({ w, s }) {
                const x = W(w.gid), d = store.get(w.gid), n18 = await adult().mayConfigure(s);
                return { builtins: COMMANDS.map(c => ({ name: c.name, desc: c.description, nsfw: !!c.nsfw, on: !x.disabled.includes(c.name), uses: x.stats[c.name] || 0 })).filter(c => n18 || !c.nsfw),
                    custom: slash(w.gid).filter(c => n18 || !c.nsfw), sfw_default: x.sfw_default, nsfw_default: n18 ? x.nsfw_default : '', sources_sfw: SFW.map(v => [v, SRC[v]]), sources_nsfw: n18 ? NSFW.map(v => [v, SRC[v]]) : [],
                    log: x.log.filter(l => n18 || l.what !== 'nsfw').slice(0, 40), site_channel: d.cfg.site_channel || '', site_default: !!d.meta.site_default, imported: d.meta.site_import || null, n18 };
            },
            async wsite_cfg({ w, b, s }) {
                const x = W(w.gid);
                if (b.toggle) { const n = String(b.toggle); if (!BUILTINS.includes(n)) bad('Unbekannter Befehl.'); if (n === 'nsfw' && !(await adult().mayConfigure(s))) bad('🔞 Nur mit 18+-Recht.'); x.disabled = x.disabled.filter(y => y !== n); if (!b.on) x.disabled.push(n); }
                if (b.sfw_default !== undefined) { if (!SFW.includes(b.sfw_default)) bad('Unbekannte Quelle.'); x.sfw_default = b.sfw_default; }
                if (b.nsfw_default !== undefined) { if (!(await adult().mayConfigure(s))) bad('🔞 Nur mit 18+-Recht.'); if (!NSFW.includes(b.nsfw_default)) bad('Unbekannte Quelle.'); x.nsfw_default = b.nsfw_default; }
                if (b.site_channel !== undefined) {
                    const d = store.get(w.gid);
                    // Standard-Server der Webseite wechseln: nur die Bot-Besitzerin (OWNER_ID); ohne OWNER_ID nur, wer den bisherigen verwaltet
                    if (b.site_default && !d.meta.site_default) {
                        const owner = String(process.env.OWNER_ID || '').trim(), prev = store.guilds().find(g => store.get(g).meta.site_default);
                        if (owner) { if (String(s.user.id) !== owner) bad('Den Standard-Server der Webseite kann nur die Bot-Besitzerin ändern.'); }
                        else if (!prev) bad('Es ist noch kein Standard-Server gesetzt und keine Bot-Besitzerin eingetragen (OWNER_ID) – bitte OWNER_ID setzen.');
                        else if (!(s.guilds || []).some(g => g.id === prev)) bad('Den Standard-Server der Webseite kann nur ändern, wer den bisherigen verwaltet.');
                    }
                    if (b.site_channel) await needCh(w, b.site_channel, P.SEND | P.EMBED);
                    d.cfg.site_channel = ID.test(String(b.site_channel || '')) ? String(b.site_channel) : '';
                    if (b.site_default) { for (const g of store.guilds()) if (g !== w.gid && store.get(g).meta.site_default) { store.get(g).meta.site_default = false; store.save(g); } d.meta.site_default = true; }
                }
                store.save(w.gid); return { msg: 'Gespeichert.' };
            },
            async wcmd_save({ w, b, s, who }) {
                const n = String(b.name || '').trim().toLowerCase();
                if (!NAME_RE.test(n)) bad('Befehlsname: 1–32 Kleinbuchstaben, Zahlen, - oder _ (keine Leerzeichen).');
                const l = slash(w.gid), old = String(b.old || '');
                if (cmdNames().has(n)) bad('/' + n + ' ist im Bot schon ' + RESERVED_NOTE + '.');
                if (!String(b.response || '').trim()) bad('Bitte eine Antwort eingeben.');
                const wasN = (l.find(c => c.name === (old || n)) || {}).nsfw;
                if ((b.nsfw || wasN) && !(await adult().mayConfigure(s))) bad('🔞 18+-Befehle anlegen oder ändern geht nur mit 18+-Recht.');
                const m = /^#?([0-9a-f]{6})$/i.exec(String(b.color || ''));
                const c = { name: n, desc: String(b.desc || '').trim().slice(0, 100), response: String(b.response).trim().slice(0, 2000), title: String(b.title || '').trim().slice(0, 256), embed: !!b.embed, color: m ? parseInt(m[1], 16) : BLURPLE,
                    image: /^https:\/\/\S+$/.test(String(b.image || '').trim()) ? String(b.image).trim() : '', ephemeral: !!b.ephemeral, nsfw: !!b.nsfw, uses: 0 };
                const i = l.findIndex(x => x.name === (old || n));
                if (i >= 0) { c.uses = l[i].uses || 0; l[i] = c; } else { if (l.some(x => x.name === n)) bad('/' + n + ' gibt es schon.'); if (l.length >= 80) bad('Maximal 80 eigene Befehle.'); l.push(c); }
                store.save(w.gid);
                if (c.nsfw) adult().audit(w.gid, who, '18+-Befehl /' + n + ' gespeichert');
                let reg = ''; if (core.registerGuild) await core.registerGuild(w.gid).catch(e => { reg = ' (Registrieren bei Discord fehlgeschlagen: ' + e.message + ')'; });
                return { msg: '/' + n + ' gespeichert' + (reg || ' und bei Discord registriert.') };
            },
            async wcmd_delete({ w, b, s }) {
                const l = slash(w.gid), c = l.find(x => x.name === String(b.name || ''));
                if (!c) bad('Nicht gefunden.');
                if (c.nsfw && !(await adult().mayConfigure(s))) bad('🔞 Nur mit 18+-Recht.');
                l.splice(l.indexOf(c), 1); store.save(w.gid);
                if (core.registerGuild) await core.registerGuild(w.gid).catch(() => {});
                return { msg: 'Gelöscht.' };
            },
            /** Befehl im Dashboard ausprobieren – ohne Discord-Nachricht, ohne Seiteneffekte (nur rechnende/zufällige Befehle) */
            async wcmd_test({ w, b }) {
                const n = String(b.name || ''), o = b.options && typeof b.options === 'object' ? b.options : {};
                const fake = { guild_id: w.gid, channel_id: '0', member: { user: { id: w.uid, username: 'du' }, roles: [] }, data: { name: n, options: Object.entries(o).map(([k, v]) => ({ name: k, value: v })) } };
                if (['rechne', 'waehrung', 'wetter', 'countdown', 'termine'].includes(n)) return { response: await H[n](fake, o) };
                const c = slash(w.gid).find(x => x.name === n);
                if (c && !c.nsfw) { const u = c.uses; const r = await custom(fake); c.uses = u; return { response: r }; }
                bad('Testen geht für /rechne, /waehrung, /wetter, /countdown, /termine und eigene (nicht-18+) Befehle.');
            },
            // ----- Rollen-Knöpfe -----
            async panels({ w }) { return { panels: panels(w.gid) }; },
            async panel_save({ w, b, who }) {
                need(w, P.ROLES);
                const ch = await needCh(w, b.channel, P.SEND | P.EMBED);
                const btns = (Array.isArray(b.buttons) ? b.buttons : []).filter(x => x && ID.test(String(x.role))).slice(0, 26)
                    .map(x => ({ role: String(x.role), label: String(x.label || '').trim().slice(0, 80) || 'Rolle', emoji: String(x.emoji || '').trim().slice(0, 64), style: [1, 2, 3, 4].includes(Number(x.style)) ? Number(x.style) : 2 }));
                if (!btns.length) bad('Bitte mindestens eine Rolle hinzufügen.');
                if (btns.length > 25) bad('Höchstens 25 Knöpfe pro Nachricht.');
                for (const x of btns) await assignable(w, x.role);   // 9.4: unter der eigenen und der Bot-Rolle, ohne Verwaltungsrechte (außer Inhaber)
                const l = panels(w.gid), pid = String(b.id || '').replace(/\W/g, '').slice(0, 20), old = l.find(x => x.id === pid);
                const m = /^#?([0-9a-f]{6})$/i.exec(String(b.color || ''));
                const p = { id: old ? old.id : crypto.randomBytes(4).toString('hex'), channel: ch.id, title: String(b.title || '').trim().slice(0, 256) || 'Rollen auswählen', desc: String(b.desc || '').trim().slice(0, 2000),
                    color: m ? parseInt(m[1], 16) : BLURPLE, mode: ['toggle', 'unique', 'add'].includes(b.mode) ? b.mode : 'toggle', buttons: btns, message: '' };
                if (old && old.site_id) p.site_id = old.site_id;
                if (old && old.message && old.channel === p.channel) { try { await rest('PATCH', '/channels/' + p.channel + '/messages/' + old.message, panelMessage(p)); p.message = old.message; } catch (e) { /* neu posten */ } }
                if (!p.message) {
                    if (old && old.message) await rest('DELETE', '/channels/' + old.channel + '/messages/' + old.message).catch(() => {});
                    const r = await rest('POST', '/channels/' + p.channel + '/messages', panelMessage(p)); p.message = String(r && r.id || '');
                }
                if (old) l[l.indexOf(old)] = p; else l.push(p);
                store.save(w.gid); log('Dashboard', who, w.gid, 'Rollen-Knöpfe ' + p.title);
                return { msg: old ? 'Rollen-Knöpfe aktualisiert.' : 'Rollen-Knöpfe gepostet.' };
            },
            async panel_delete({ w, b }) {
                need(w, P.ROLES);
                const l = panels(w.gid), p = l.find(x => x.id === String(b.id || ''));
                if (!p) bad('Nicht gefunden.');
                if (b.message && p.message) { await needCh(w, p.channel, P.MESSAGES).catch(() => {}); await rest('DELETE', '/channels/' + p.channel + '/messages/' + p.message).catch(() => {}); }
                l.splice(l.indexOf(p), 1); store.save(w.gid);
                return { msg: 'Entfernt.' };
            },
            // ----- Auto-Posts -----
            async autoposts({ w, s }) {
                const n18 = await adult().mayConfigure(s);
                return { n18, items: aposts(w.gid).filter(a => n18 || !a.rating || a.rating === 'safe').map(a => Object.assign({}, a, { seen: undefined, seen_count: (a.seen || []).length })), hidden: n18 ? 0 : aposts(w.gid).filter(a => a.rating && a.rating !== 'safe').length,
                    social: core.social && core.social.configured() ? core.social.PLATFORMS : null, sources: (n18 ? Object.keys(SRC) : SFW.concat(['e926'])).filter((v, i, a) => a.indexOf(v) === i).map(v => [v, SRC[v]]), ratings: n18 ? RATINGS : ['safe'] };
            },
            async autopost_save({ w, b, s, who }) {
                const l = aposts(w.gid), kind = b.kind === 'rss' ? 'rss' : b.kind === 'social' ? 'social' : 'images';
                const since = adult().watch ? adult().watch(w.gid, '') : null;
                const ch = await needCh(w, b.channel, P.SEND | P.EMBED);
                const aid = String(b.id || '').replace(/\W/g, '').slice(0, 20), old = l.find(x => x.id === aid);
                const a = { id: old ? old.id : crypto.randomBytes(4).toString('hex'), name: String(b.name || '').trim().slice(0, 80), kind, channel: ch.id, interval: Math.max(kind === 'social' ? 10 : 30, Math.min(10080, Math.round(Number(b.interval)) || 240)),
                    paused: false, last_error: '', last_post: old ? old.last_post || 0 : 0, count: old ? old.count || 0 : 0, seen: [], note: String(b.note || '').trim().slice(0, 300) };
                if (old && old.site_id) a.site_id = old.site_id;
                if (kind === 'social') {
                    if (!core.social) bad('Social-Auto-Posts sind nicht eingerichtet.');
                    let v; try { v = core.social.validate(b); } catch (e) { bad(e.message); }
                    Object.assign(a, v);
                    const n18 = a.rating !== 'safe' || (old && old.rating && old.rating !== 'safe');
                    if (n18) {   // 18+: Recht (live), Server an, Kanal altersbeschränkt – sonst abgelehnt (Tor in adult.js)
                        if (!(await adult().mayConfigure(s))) bad('🔞 18+-Auto-Posts einstellen geht nur mit Verified 18+ und dem NSFW-Recht der Webseite.');
                        if (a.rating !== 'safe') { const why = await adult().check(w.gid, { channel: ch.id }); if (why) bad(why); }
                        adult().audit(w.gid, who, '18+-Auto-Post „' + (a.name || a.source) + '“ gespeichert');
                    }
                    let items; try { items = await core.social.feed(a.platform, a.source, a.sort, a.rating !== 'safe'); } catch (e) { bad(e.message); }
                    if (!a.name) a.name = core.social.PLATFORMS[a.platform] + ': ' + a.source;
                    a.seen = items.slice(1).map(x => x.id);
                } else if (kind === 'rss') {
                    a.url = String(b.url || '').trim();
                    if (!/^https?:\/\/[^\s]+$/.test(a.url)) bad('Ungültige Feed-Adresse.');
                    let fe = '';
                    const r = await feedFetch(a.url, { timeout: 15000, headers: { 'User-Agent': 'ghostnode-bot (RSS)' } }).catch(e => { fe = e.blocked ? e.message : ''; return null; });
                    if (fe) bad(fe);
                    if (!r || !r.ok) bad('Feed nicht erreichbar.');
                    let items; try { items = rssParse(await r.text()); } catch (e) { bad(e.message); }
                    if (!a.name) { try { a.name = new URL(a.url).host; } catch (e) { a.name = 'Feed'; } }
                    a.seen = items.slice(1).map(x => x.id);
                } else {
                    a.provider = SRC[b.provider] ? b.provider : 'e926';
                    a.rating = RATINGS.includes(b.rating) ? b.rating : 'safe';
                    if (a.provider === 'e926') a.rating = 'safe';
                    a.q = String(b.q || '').trim().replace(/\s+/g, ' ').slice(0, 200);
                    const n18 = a.rating !== 'safe' || (old && old.rating && old.rating !== 'safe');
                    if (n18) {   // 18+: Recht (live), Server an, Kanal altersbeschränkt – sonst abgelehnt
                        if (!(await adult().mayConfigure(s))) bad('🔞 18+-Auto-Posts einstellen geht nur mit Verified 18+ und dem NSFW-Recht der Webseite.');
                        if (a.rating !== 'safe') { const why = await adult().check(w.gid, { channel: ch.id }); if (why) bad(why); }
                        adult().audit(w.gid, who, '18+-Auto-Post „' + (a.name || a.provider) + '“ gespeichert');
                    }
                    if (!a.name) a.name = SRC[a.provider] + (a.q ? ': ' + a.q : '');
                    if (old && old.kind === 'images') a.seen = old.seen || [];
                }
                if (since && since.stopped() && a.rating && a.rating !== 'safe') a.paused = true;   // Not-Aus während des Speicherns
                a.next_at = b.now ? 0 : now() + a.interval * 60000;
                if (old) l[l.indexOf(old)] = a; else { if (l.length >= 30) bad('Maximal 30 Auto-Posts.'); l.push(a); }
                store.save(w.gid);
                const sent = b.now ? await runAutoposts(now(), a.id) : 0;
                if (b.now && !sent && a.last_error) bad('Gespeichert, aber der erste Post klappte nicht: ' + a.last_error);
                return { msg: 'Auto-Post gespeichert' + (sent ? ' und ersten Beitrag gesendet.' : '.') };
            },
            async autopost_do({ w, b, s, who }) {
                const l = aposts(w.gid), a = l.find(x => x.id === String(b.id || ''));
                if (!a) bad('Nicht gefunden.');
                const op = String(b.op || ''), n18 = a.rating && a.rating !== 'safe';
                const since = n18 && adult().watch ? adult().watch(w.gid, '') : null;
                // Pausieren und Löschen geht immer (Abschalten braucht kein 18+-Recht); Fortsetzen/Jetzt bei 18+ nur mit Recht und offenem Tor
                if (n18 && (op === 'now' || (op === 'toggle' && a.paused))) {
                    if (!(await adult().mayConfigure(s))) bad('🔞 Nur mit 18+-Recht.');
                    const why = await adult().check(w.gid, { channel: a.channel }); if (why) bad(why);
                }
                if (since && since.stopped() && (op === 'now' || (op === 'toggle' && a.paused))) bad('🛑 Während der Prüfung wurde 18+ abgeschaltet – bleibt pausiert.');
                if (op === 'delete') l.splice(l.indexOf(a), 1);
                else if (op === 'toggle') { a.paused = !a.paused; a.last_error = ''; }
                else if (op === 'now') { a.next_at = 0; a.paused = false; }
                else bad('Unbekannte Aktion.');
                store.save(w.gid);
                if (n18) adult().audit(w.gid, who, '18+-Auto-Post „' + a.name + '“: ' + op);
                if (op === 'now') { const n = await runAutoposts(now(), a.id); if (!n && a.last_error) bad(a.last_error); return { msg: n + ' Beitrag gesendet.' }; }
                return { msg: op === 'delete' ? 'Gelöscht.' : 'Geändert.' };
            },
        });
    }

    return { SM, COMMANDS, H, EPH, BUILTINS, custom, customDefs, autocomplete, onComponent, quickPanel, panelMessage, tick, runAutoposts, pauseAdult, siteHandle, siteGuild, importSite, actions, sanitize,
        _test: { calc, parseWhen, rssParse } };
}

module.exports = { create, COMMANDS, calc, parseWhen, rssParse, SFW, NSFW };
