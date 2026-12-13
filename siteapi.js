'use strict';
/*
 * Schnittstelle zur GhostNode-Webseite (botapi.php) für Dinge, die auf der Webseite bleiben: Kalender, Countdowns,
 * Übernahme der geplanten Nachrichten aus der alten Discord-Zentrale.
 * Kein neues Geheimnis: der Schlüssel wird aus BOT_SSO_SECRET abgeleitet (HMAC-SHA256(secret, "botapi-v1")), damit
 * ein Anmelde-Ticket nie als API-Aufruf taugt und umgekehrt. Jede Anfrage ist signiert, hat Zeitstempel und Einmal-Nummer.
 * Rechte prüft die Webseite selbst anhand des verknüpften Kontos (Discord-ID → GhostNode-Konto).
 */
const crypto = require('crypto');

function createSiteApi({ base, secret, fetchFn, log }) {
    base = String(base || '').replace(/\/+$/, '');
    if (!base || String(secret || '').length < 32) return null;
    const key = crypto.createHmac('sha256', String(secret)).update('botapi-v1').digest();
    const f = fetchFn || ((u, o) => fetch(u, o));
    async function call(action, data = {}) {
        const body = JSON.stringify(Object.assign({}, data, { a: action, ts: Math.floor(Date.now() / 1000), n: crypto.randomBytes(16).toString('hex') }));
        const sig = crypto.createHmac('sha256', key).update(body).digest('base64url');
        let r;
        try { r = await f(base + '/botapi.php', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GN-Sig': sig, 'User-Agent': 'ghostnode-bot' }, body, signal: AbortSignal.timeout(10000) }); }
        catch (e) { throw new Error('Webseite nicht erreichbar.'); }
        const j = await r.json().catch(() => null);
        if (!r.ok || !j || j.error) { const msg = (j && j.error) || 'Webseite antwortet mit HTTP ' + r.status; if (log && r.status !== 403) log('Webseite:', action, msg); throw new Error(msg); }
        return j;
    }
    return { call, base };
}

/**
 * 2.8: Gegenrichtung Webseite → Bot (POST /siteapi): die Webseite fragt den Bot (Standard-Kanal, Kanäle, Server-Infos,
 * Nachricht senden, Übernahme der Website-Bot-Einstellungen, 18+-Not-Aus). Eigener abgeleiteter Schlüssel
 * HMAC-SHA256(BOT_SSO_SECRET, "siteapi-v1") – taugt weder als Anmelde-Ticket noch als botapi-Aufruf. Signatur über den rohen
 * JSON-Text (X-GN-Sig, base64url), Zeitstempel ±120 s, Einmal-Nummer (10 min gemerkt).
 */
function createSiteListener({ secret, handle, log }) {
    if (String(secret || '').length < 32) return null;
    const key = crypto.createHmac('sha256', String(secret)).update('siteapi-v1').digest();
    const seen = new Map();
    function verify(raw, sig, nowS = Math.floor(Date.now() / 1000)) {
        if (!raw || raw.length > 200000) throw Object.assign(new Error('Ungültige Anfrage.'), { code: 400 });
        const want = crypto.createHmac('sha256', key).update(raw).digest(), got = Buffer.from(String(sig || ''), 'base64url');
        if (!/^[A-Za-z0-9_-]{43}$/.test(String(sig || '')) || got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw Object.assign(new Error('Signatur falsch.'), { code: 403 });
        let j; try { j = JSON.parse(raw); } catch (e) { throw Object.assign(new Error('Ungültiges JSON.'), { code: 400 }); }
        if (!j || Math.abs(nowS - Number(j.ts || 0)) > 120) throw Object.assign(new Error('Zeitstempel abgelaufen.'), { code: 403 });
        for (const [k, t] of seen) if (t < nowS) seen.delete(k);
        if (!/^[0-9a-f]{32}$/.test(String(j.n || '')) || seen.has(j.n)) throw Object.assign(new Error('Anfrage schon benutzt.'), { code: 403 });
        seen.set(j.n, nowS + 600);
        return j;
    }
    async function serve(raw, sig) {
        let j;
        try { j = verify(raw, sig); } catch (e) { return [e.code || 400, { error: e.message }]; }
        try { return [200, (await handle(String(j.a || ''), j)) || { ok: true }]; }
        catch (e) { if (log) log('Webseite → Bot:', j.a, e.message); return [400, { error: String(e.message).replace(/^Discord \S+ \S+: /, '') }]; }
    }
    return { verify, serve };
}

/**
 * 🔞 *** (Details: CHANGELOG-NSFW.md) – geschlossene Schnittstelle stripapi.php der Webseite. Eigener Schlüssel GN_STRIP_KEY (nicht aus
 * BOT_SSO_SECRET abgeleitet, nur für diesen einen Weg; liegt nur in der Umgebung, nie im Code/Git/Protokoll). Signatur HMAC-SHA256 über
 * „gn-strip-v1|“ + rohen JSON-Text (Kopfzeile X-GN-Strip, base64url), Zeitstempel, Einmal-Nummer. Ohne gültigen Schlüssel: null (aus).
 */
function createStripApi({ base, key, fetchFn, log }) {
    base = String(base || '').replace(/\/+$/, '');
    key = String(key || '');
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(base) || !/^[A-Za-z0-9]{48,256}$/.test(key)) return null;
    const f = fetchFn || ((u, o) => fetch(u, o));
    async function call(action, data = {}) {
        const body = JSON.stringify(Object.assign({}, data, { a: action, ts: Math.floor(Date.now() / 1000), n: crypto.randomBytes(16).toString('hex') }));
        const sig = crypto.createHmac('sha256', key).update('gn-strip-v1|' + body).digest('base64url');
        let r;
        try { r = await f(base + '/stripapi.php', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GN-Strip': sig, 'User-Agent': 'ghostnode-bot' }, body, signal: AbortSignal.timeout(15000) }); }
        catch (e) { throw new Error('Webseite nicht erreichbar.'); }
        const j = await r.json().catch(() => null);
        if (!r.ok || !j || j.error) { const msg = (j && j.error) || 'Webseite antwortet mit HTTP ' + r.status; if (log) log('Webseite (🔞):', action, msg); throw new Error(msg); }
        return j;
    }
    return { call, base };
}

module.exports = { createSiteApi, createSiteListener, createStripApi };
