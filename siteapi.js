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

module.exports = { createSiteApi };
