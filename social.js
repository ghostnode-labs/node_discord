'use strict';
/*
 * GhostNode-Bot – Social (2.11): /reddit und Feed-Auto-Posts (Reddit, Bluesky, Mastodon, YouTube) über die GhostNode Social API.
 * Eigener Code. Die Social-API ist ein eigener Dienst auf dem Root-Server (Webseiten-Repo, docs/social-api.md); Funktionsidee des
 * Befehls angelehnt an Lawliet (Clean-Room nach docs/plan-cleanroom-lawliet.md, kein Code übernommen).
 * - Schlüssel nur aus der Umgebung (SOCIALAPI_KEY; SOCIALAPI_OWNER_KEY nur für die Bot-Besitzerin OWNER_ID), nie im Protokoll.
 * - 🔞: nur über das Tor in adult.js (altersbeschränkter Kanal + Server-Schalter + Verified 18+ + Not-Aus/Safeword) → nsfw=1, sonst nsfw=0.
 * - Grauzonen-Quellen liefert die Social-API nur mit dem Besitzer-Schlüssel: der wird NUR genutzt, wenn die aufrufende Person
 *   OWNER_ID ist und der Ort stimmt (Direktnachricht oder ein von ihr im Dashboard freigegebener Server).
 * core = { rest, log, store, adult, fetch?, env? }
 */
const COLOR = 0xff6a3d, GOLD = 0xf3c262;
const O = { STR: 3 };
const opt = (type, name, description, required = false, extra = {}) => Object.assign({ type, name, description, required }, extra);
const SORTS = { neu: 'new', hot: 'hot', top: 'top' };
const SORT_BACK = { new: 'neu', hot: 'hot', top: 'top' };
const TIMES = { stunde: 'hour', tag: 'day', woche: 'week', monat: 'month', jahr: 'year', alle: 'all' };
const PLATFORMS = { reddit: 'Reddit', bluesky: 'Bluesky', mastodon: 'Mastodon', youtube: 'YouTube' };
const MIN_INTERVAL = 10;   // Minuten, Auto-Posts
const SUB = /^[A-Za-z0-9_]{2,21}$/;

const COMMANDS = [
    { name: 'reddit', description: 'Zufälliger Beitrag aus einem Subreddit', options: [
        opt(O.STR, 'subreddit', 'Name des Subreddits (z. B. VRChat)', true, { autocomplete: true, max_length: 40 }),
        opt(O.STR, 'sortierung', 'Reihenfolge (Standard: hot)', false, { choices: [{ name: 'neu', value: 'neu' }, { name: 'hot', value: 'hot' }, { name: 'top', value: 'top' }] }),
        opt(O.STR, 'zeitraum', 'Nur bei „top“ (Standard: Woche)', false, { choices: [{ name: 'Stunde', value: 'stunde' }, { name: 'Tag', value: 'tag' }, { name: 'Woche', value: 'woche' }, { name: 'Monat', value: 'monat' }, { name: 'Jahr', value: 'jahr' }, { name: 'Alle Zeit', value: 'alle' }] }),
    ] },
];

/** Quelle je Anbieter prüfen und in die Schreibweise der Social-API bringen; wirft bei Unsinn */
function normSource(platform, raw) {
    const s = String(raw || '').trim();
    if (platform === 'reddit') { const m = s.replace(/^https?:\/\/(www\.)?reddit\.com\//i, '').replace(/^\/?r\//i, '').replace(/\/.*$/, ''); if (!SUB.test(m)) throw new Error('Ungültiger Subreddit-Name.'); return m; }
    if (platform === 'bluesky') { const m = s.replace(/^@/, '').toLowerCase(); if (!/^(did:plc:[a-z0-9]{10,40}|[a-z0-9-]+(\.[a-z0-9-]+)+)$/.test(m)) throw new Error('Bluesky: Konto wie name.bsky.social angeben.'); return m; }
    if (platform === 'mastodon') { const m = s.replace(/^@/, ''); if (!/^(tag:)?[A-Za-z0-9_]{1,40}(@[A-Za-z0-9.-]{3,100})?$/.test(m)) throw new Error('Mastodon: name@instanz oder tag:name@instanz angeben.'); return m; }
    if (platform === 'youtube') { if (!/^(UC[\w-]{22}|@[\w.-]{3,40})$/.test(s)) throw new Error('YouTube: Kanal-ID (UC…) oder @handle angeben.'); return s; }
    throw new Error('Unbekannter Anbieter.');
}

function create(core) {
    const { rest, log, store } = core;
    const adult = () => core.adult;
    const fetchFn = core.fetch || ((u, o) => fetch(u, o));
    const env = () => core.env || process.env;
    const now = () => Date.now();
    const base = () => String(env().SOCIALAPI_URL || 'http://127.0.0.1:18094').replace(/\/+$/, '');
    const uErr = m => Object.assign(new Error(m), { user: true });
    const userOf = it => (it.member && it.member.user) || it.user || { id: '0', username: '?' };
    const configured = () => !!String(env().SOCIALAPI_KEY || '').trim();

    // ---------------- Client ----------------
    /** GET auf die Social-API; owner=true nutzt den Besitzer-Schlüssel (falls gesetzt). Liefert das JSON; Fehler = deutsche Nachricht (Fehler.user). */
    async function call(path, { owner = false } = {}) {
        const key = String((owner && env().SOCIALAPI_OWNER_KEY) || env().SOCIALAPI_KEY || '').trim();
        if (!key) throw uErr('Die Social-API ist auf diesem Bot nicht eingerichtet.');
        let r, j = null;
        try {
            r = await fetchFn(base() + path, { signal: AbortSignal.timeout(8000), headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'User-Agent': 'ghostnode-bot' } });
            try { j = await r.json(); } catch (e) { j = null; }
        } catch (e) { throw uErr(e && e.name === 'TimeoutError' ? 'Die Social-API antwortet nicht (Zeitüberschreitung).' : 'Die Social-API ist gerade nicht erreichbar.'); }
        if (r.ok && j && j.ok !== false) return j;
        const code = j && j.error && (j.error.code || j.error) || '', st = r.status;
        if (code === 'grauzone_only' || (st === 403 && /grauzone/i.test(String(code)))) throw uErr('Diese Quelle ist hier nicht freigegeben.');
        if (code === 'adult_scope' || code === 'adult_required' || code === 'adult_paused') throw uErr('18+-Inhalte sind gerade nicht verfügbar.');
        if (st === 404 || code === 'no_post') throw uErr('Keine passenden Beiträge gefunden.');
        if (st === 429) throw uErr('Die Social-API ist gerade ausgelastet – bitte gleich nochmal versuchen.');
        if (st === 503 || code === 'provider_not_configured') throw uErr('Diese Quelle ist auf dem Server gerade nicht eingerichtet oder pausiert.');
        if (st === 400) throw uErr(String(j && j.error && j.error.message || 'Ungültige Eingabe.').slice(0, 200));
        throw uErr('Die Social-API meldet einen Fehler (HTTP ' + st + ').');
    }
    const flag = n => (n ? '1' : '0');
    const q = o => Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
    const single = (sub, sort, t, guild, nsfw, owner) => call('/v1/reddit/single/' + encodeURIComponent(sub) + '/' + sort + '?' + q({ guild, nsfw: flag(nsfw), t: sort === 'top' ? t : '' }), { owner });
    const suggest = (text, nsfw, owner) => call('/v1/reddit/autocomplete?' + q({ q: text, nsfw: flag(nsfw) }), { owner });
    /** Beiträge einer Quelle (neueste zuerst, soweit der Anbieter es liefert) */
    async function feed(platform, source, sort, nsfw) {
        const src = normSource(platform, source);
        const j = platform === 'reddit'
            ? await call('/v1/reddit/bulk/' + encodeURIComponent(src) + '/' + (SORT_BACK[sort] ? sort : 'new') + '?' + q({ nsfw: flag(nsfw), adult: flag(nsfw), limit: 25 }))
            : await call('/v1/' + platform + '/feed/' + src.split('/').map(encodeURIComponent).join('/') + '?' + q({ limit: 20, adult: flag(nsfw), nsfw: flag(nsfw) }));
        return (j.items || []).filter(p => p && p.id && (nsfw || !p.nsfw));
    }

    // ---------------- Darstellung ----------------
    const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
    const authorName = p => { const a = p.author || {}; return a.name || a.handle || ''; };
    function embedOf(p, footer) {
        const media = Array.isArray(p.media) ? p.media : [];
        const imgM = media.find(m => m && (m.type === 'image' || m.type === 'gif') && /^https:\/\//.test(m.url)), prevM = media.find(m => m && /^https:\/\//.test(m.preview || ''));
        const img = imgM ? imgM.url : prevM ? prevM.preview : '';
        const e = { title: clip(p.title || clip(p.description, 80) || 'Beitrag', 256), color: p.provider === 'reddit' ? COLOR : GOLD, footer: { text: clip(footer, 200) } };
        if (/^https:\/\//.test(p.url || '')) e.url = p.url;
        const desc = p.title ? clip(p.description, 600) : '';
        if (desc) e.description = desc;
        if (authorName(p)) e.author = Object.assign({ name: clip((p.provider === 'reddit' ? 'u/' : '') + authorName(p), 256) }, /^https:\/\//.test((p.author || {}).url || '') ? { url: p.author.url } : {});
        if (img) e.image = { url: img };
        const vid = media.find(m => m && m.type === 'video' && /^https:\/\//.test(m.url));
        if (vid) e.fields = [{ name: '🎬 Video', value: clip(vid.url, 1000) }];
        if (p.created_at) e.timestamp = p.created_at;
        return e;
    }
    const statLine = p => { const s = p.statistics || {}, a = []; if (s.likes != null) a.push('▲ ' + s.likes); if (s.comments != null) a.push('💬 ' + s.comments); return a.join(' · '); };
    function postMessage(p, sub, sort, t) {
        const e = embedOf(p, [p.provider === 'reddit' ? 'r/' + sub : PLATFORMS[p.provider] || p.provider, SORT_BACK[sort] || sort, statLine(p)].filter(Boolean).join(' · '));
        const cid = ('sr|' + (SORT_BACK[sort] ? sort : 'hot') + '|' + (t || '') + '|' + sub).slice(0, 100);
        return { embeds: [e], components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Noch einer', emoji: { name: '🔁' }, custom_id: cid }] }], allowed_mentions: { parse: [] } };
    }

    // ---------------- Rechte ----------------
    /** 18+ nur durch das Tor in adult.js; ohne Server (Direktnachricht) nie */
    async function nsfwOk(it) {
        if (!it.guild_id || !adult()) return false;
        try { return !(await adult().check(it.guild_id, { channel: it.channel_id, chHint: it.channel, user: userOf(it).id })); } catch (e) { return false; }
    }
    /** Besitzer-Schlüssel nur für die Bot-Besitzerin (OWNER_ID), in Direktnachrichten oder auf von ihr freigegebenen Servern */
    function isOwner(it) {
        const id = String(env().OWNER_ID || '').trim(), uid = String(userOf(it).id || '');
        if (!id || uid !== id || !String(env().SOCIALAPI_OWNER_KEY || '').trim()) return false;
        return !it.guild_id || !!(store.get(it.guild_id).social || {}).owner_ok;
    }

    // ---------------- Befehl + Knopf ----------------
    async function pick(it, sub, sort, t) {
        if (!SUB.test(sub)) return { content: '⚠ Ungültiger Subreddit-Name.', flags: 64 };
        const A = adult(), still = it.guild_id && A && A.sendGate ? A.sendGate(it.guild_id, userOf(it).id) : null;
        try {
            const nsfw = await nsfwOk(it);
            const j = await single(sub, sort, t, it.guild_id || userOf(it).id, nsfw, isOwner(it));
            if (!j.item || (j.item.nsfw && !nsfw)) return { content: '🔍 Keine passenden Beiträge in r/' + sub + '.', flags: 64 };
            const out = postMessage(j.item, sub, sort, t);
            return j.item.nsfw && still ? Object.defineProperty(out, 'still', { value: still, configurable: true }) : out;
        } catch (e) { return { content: '⚠ ' + (e.user ? e.message : 'Reddit gerade nicht möglich.'), flags: 64 }; }
    }
    const H = {
        async reddit(it, o) {
            const sub = String(o.subreddit || '').replace(/^\/?r\//i, '').trim();
            const sort = SORTS[o.sortierung] || 'hot', t = sort === 'top' ? (TIMES[o.zeitraum] || 'week') : '';
            if (!it.guild_id && !isOwner(it)) return { content: 'Dieser Befehl geht nur auf Servern.', flags: 64 };
            return pick(it, sub, sort, t);
        },
    };
    const EPH = new Set();
    async function onComponent(it) {
        const m = /^sr\|(new|hot|top)\|(|hour|day|week|month|year|all)\|([A-Za-z0-9_]{2,21})$/.exec(String(it.data.custom_id || ''));
        if (!m) return { type: 4, data: { content: 'Unbekannter Knopf.', flags: 64 } };
        return { type: 4, data: await pick(it, m[3], m[1], m[2]) };
    }
    async function autocomplete(it) {
        const raw = it.data.options || [], focused = String((raw.find(x => x.focused) || {}).value || '').replace(/^\/?r\//i, '').trim();
        if (focused.length < 2) return [];
        try {
            const A = adult(), still = it.guild_id && A && A.sendGate ? A.sendGate(it.guild_id, userOf(it).id) : null;
            const nsfw = await nsfwOk(it), j = await suggest(focused, nsfw, isOwner(it));
            if (nsfw && still && still()) return [];
            return (j.items || []).filter(s => s && s.value && (nsfw || !s.nsfw)).slice(0, 25).map(s => ({ name: clip(s.label || 'r/' + s.value, 90) + (s.followers ? ' (' + s.followers + ')' : ''), value: String(s.value).slice(0, 100) }));
        } catch (e) { return []; }
    }

    // ---------------- Auto-Posts (kind 'social', läuft in website.js runAutoposts) ----------------
    /** Eingaben des Dashboards prüfen → Felder des Auto-Posts (wirft bei Unsinn) */
    function validate(b) {
        const platform = PLATFORMS[b.platform] ? String(b.platform) : '';
        if (!platform) throw uErr('Unbekannter Anbieter.');
        const source = normSource(platform, b.source), sort = platform === 'reddit' ? (['new', 'hot', 'top'].includes(b.sort) ? b.sort : 'new') : 'new';
        return { platform, source, sort, template: String(b.template || '').trim().slice(0, 500), rating: b.nsfw ? 'nsfw' : 'safe' };
    }
    const fill = (tpl, p) => String(tpl).replace(/\{(title|url|author)\}/g, (_, k) => k === 'title' ? String(p.title || clip(p.description, 120) || '') : k === 'url' ? String(p.url || '') : authorName(p)).slice(0, 2000);
    /** Ein Durchlauf für einen Auto-Post; gibt die Zahl gesendeter Beiträge zurück, wirft bei Fehlern (website.js trägt sie ein). */
    async function autopost(gid, a) {
        const n18 = a.rating && a.rating !== 'safe';
        const still = n18 && adult().sendGate ? adult().sendGate(gid) : null;
        if (n18) { const why = await adult().check(gid, { channel: a.channel }); if (why) { a.paused = true; throw new Error(why.replace(/^🔞 /, '') + ' – 18+-Auto-Post pausiert.'); } }
        const items = await feed(a.platform, a.source, a.sort, !!n18), seen = a.seen || [];
        let fresh = items.filter(x => !seen.includes(x.id)); if (!seen.length) fresh = fresh.slice(0, 1);
        let sent = 0;
        for (const p of fresh.slice(0, 3).reverse()) {
            const body = a.template ? { content: fill(a.template, p), allowed_mentions: { parse: [] } } : { embeds: [embedOf(p, '📡 ' + clip(a.name, 100))], allowed_mentions: { parse: [] } };
            const late = still && still();   // Not-Aus oder 18+ aus, während geholt oder gesendet wurde
            if (late) { a.paused = true; throw new Error(late.replace(/^(🔞|⏸) /, '') + ' – 18+-Auto-Post pausiert.'); }
            if (still) Object.defineProperty(body, 'still', { value: still });
            const m = await rest('POST', '/channels/' + a.channel + '/messages', body);
            if (n18) adult().remember(gid, a.channel, m && m.id);
            sent++;
        }
        a.seen = [...new Set([...items.map(x => x.id), ...seen])].slice(0, 300);
        return sent;
    }

    // ---------------- Dashboard: Besitzerin gibt Server frei ----------------
    function actions(hp) {
        const { bad } = hp;
        return {
            async social_owner({ w, b, s }) {
                const id = String(env().OWNER_ID || '').trim(), mine = !!id && String(s.user.id) === id;
                const d = store.get(w.gid); d.social = d.social || {};
                if (b.set !== undefined) { if (!mine) bad('Nur die Bot-Besitzerin darf das ändern.'); d.social.owner_ok = !!b.set; store.save(w.gid); log('Social: Besitzer-Quellen', w.gid, d.social.owner_ok ? 'an' : 'aus'); }
                return { owner: mine, on: !!d.social.owner_ok, configured: configured() };
            },
        };
    }

    return { COMMANDS, H, EPH, onComponent, autocomplete, actions, validate, feed, autopost, configured, MIN_INTERVAL, PLATFORMS, normSource,
        _test: { call, single, suggest, isOwner, nsfwOk, embedOf, fill } };
}

module.exports = { create, COMMANDS, normSource, PLATFORMS, MIN_INTERVAL };
