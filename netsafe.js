'use strict';
/*
 * Sicherer Abruf fremder Adressen (9.4) – für alles, was eine Person im Dashboard als URL eintragen kann (RSS/Atom-Feeds).
 *  - nur http/https, keine Zugangsdaten in der URL
 *  - JEDE aufgelöste Adresse (A und AAAA) muss öffentlich sein: gesperrt sind u. a. Loopback, private Netze, CGNAT,
 *    Link-Local, Multicast, Dokumentations-/Test-Netze, IPv6 ULA/Link-Local, IPv4-mapped/NAT64/6to4/Teredo
 *  - die geprüfte Adresse wird für die Verbindung festgehalten (eigener lookup → kein DNS-Rebinding zwischen Prüfung und Abruf)
 *  - Weiterleitungen werden NICHT automatisch verfolgt, sondern einzeln geprüft (höchstens 5)
 *  - Zeitlimit und Größenlimit für die Antwort
 * Eigene Umsetzung (nur eingebaute Module); Adressbereiche nach IANA Special-Purpose Address Registry (RFC 6890).
 */
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const os = require('os');

const blocked = msg => Object.assign(new Error(msg || 'Diese Adresse zeigt auf ein internes oder privates Netz und ist nicht erlaubt.'), { blocked: true });

const V4_BLOCK = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const v4num = ip => ip.split('.').reduce((a, x) => (a * 256) + Number(x), 0);
function v4Blocked(ip) {
    const n = v4num(ip);
    return V4_BLOCK.some(([base, bitsN]) => { const size = 2 ** (32 - bitsN), b = v4num(base); return n >= b && n < b + size; });
}
/** IPv6 → 8 Gruppen (Zahlen); eingebettetes IPv4 am Ende wird umgerechnet */
function v6groups(ip) {
    let s = String(ip).toLowerCase().split('%')[0];
    const m = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (m) { const n = v4num(m[2]); s = m[1] + (Math.floor(n / 65536)).toString(16) + ':' + (n % 65536).toString(16); }
    const [head, tail] = s.split('::');
    const h = head ? head.split(':') : [], t = tail !== undefined ? (tail ? tail.split(':') : []) : null;
    const g = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
    return g.map(x => parseInt(x || '0', 16));
}
function v6Blocked(ip) {
    const g = v6groups(ip);
    if (g.length !== 8 || g.some(x => !(x >= 0 && x <= 0xffff))) return true;
    const v4of = (a, b) => [a >> 8, a & 255, b >> 8, b & 255].join('.');
    if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) return v4Blocked(v4of(g[6], g[7]));   // ::ffff:a.b.c.d
    if (g.slice(0, 6).every(x => x === 0)) return true;                                               // ::, ::1, ::a.b.c.d
    if ((g[0] & 0xe000) !== 0x2000) return true;                                                      // nur globales Unicast 2000::/3
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;                                              // Dokumentation
    if (g[0] === 0x2001 && g[1] < 0x0200) return true;                                                // 2001::/23 (Teredo, Benchmark, ORCHID …)
    if (g[0] === 0x2002) return true;                                                                 // 6to4
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true;                                              // NAT64 (liegt ohnehin außerhalb 2000::/3)
    return false;
}
/** true = gesperrt (auch bei allem, was keine gültige IP ist) */
function isBlockedIp(ip) {
    const s = String(ip || '').replace(/^\[|\]$/g, '');
    const f = net.isIP(s);
    if (f === 4) return v4Blocked(s);
    if (f === 6) return v6Blocked(s);
    return true;
}

/** lookup für http/https: alle Adressen prüfen, nur geprüfte Adressen zurückgeben */
function makeLookup(resolver) {
    const res = resolver || ((host, cb) => dns.lookup(host, { all: true, verbatim: true }, cb));
    return (hostname, options, cb) => {
        if (typeof options === 'function') { cb = options; options = {}; }
        res(hostname, (err, list) => {
            if (err) return cb(err);
            list = (Array.isArray(list) ? list : []).filter(a => a && a.address);
            if (!list.length) return cb(blocked('Adresse nicht auflösbar.'));
            if (list.some(a => isBlockedIp(a.address))) return cb(blocked());
            if (options && options.family) { const f = list.filter(a => a.family === options.family); if (f.length) list = f; }
            if (options && options.all) return cb(null, list);
            return cb(null, list[0].address, list[0].family);
        });
    };
}

function checkUrl(u) {
    let url;
    try { url = new URL(String(u)); } catch (e) { throw blocked('Ungültige Adresse.'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw blocked('Nur http- und https-Adressen sind erlaubt.');
    if (url.username || url.password) throw blocked('Adressen mit Zugangsdaten sind nicht erlaubt.');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!host || /^localhost$/i.test(host) || /\.(localhost|local|internal|lan|home\.arpa)$/i.test(host)) throw blocked();
    if (net.isIP(host) && isBlockedIp(host)) throw blocked();
    return url;
}

/**
 * Abruf mit Schutz. Rückgabe ähnlich fetch: { ok, status, url, headers, text(), json() }.
 * o = { headers, timeout (ms, Standard 15000), maxBytes (Standard 2 MB), maxRedirects (Standard 5), resolver (nur Tests) }
 */
async function safeFetch(u, o = {}) {
    const timeout = o.timeout || 15000, maxBytes = o.maxBytes || 2 * 1024 * 1024, maxRedirects = o.maxRedirects === undefined ? 5 : o.maxRedirects;
    const lookup = makeLookup(o.resolver), until = Date.now() + timeout;
    let url = checkUrl(u);
    for (let hop = 0; ; hop++) {
        const r = await once(url, { headers: o.headers || {}, lookup, maxBytes, timeout: Math.max(1, until - Date.now()), transport: o.transport });
        if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location) {
            if (hop >= maxRedirects) throw new Error('Zu viele Weiterleitungen.');
            url = checkUrl(new URL(String(r.headers.location), url).toString());   // jede Weiterleitung neu prüfen
            continue;
        }
        const body = r.body;
        return { ok: r.status >= 200 && r.status < 300, status: r.status, url: url.toString(), headers: r.headers, text: async () => body.toString('utf8'), json: async () => JSON.parse(body.toString('utf8')) };
    }
}

function once(url, { headers, lookup, maxBytes, timeout, transport }) {
    return new Promise((resolve, reject) => {
        const mod = transport || (url.protocol === 'https:' ? https : http);
        const req = mod.request(url, { method: 'GET', headers: Object.assign({ Accept: '*/*' }, headers), lookup, timeout, agent: false }, res => {
            const chunks = []; let n = 0;
            res.on('data', c => { n += c.length; if (n > maxBytes) { req.destroy(new Error('Antwort zu groß.')); return; } chunks.push(c); });
            res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers || {}, body: Buffer.concat(chunks) }));
            res.on('error', reject);
        });
        req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung.')));
        req.on('error', reject);
        req.end();
    });
}

// ---------------- Adressen, die ein anderer Dienst abruft (Musik über Lavalink) ----------------
const PORT_NO = new Set([2049, 2375, 2376, 3306, 3389, 5432, 5672, 5900, 5984, 6000, 6379, 6443, 6667, 9042, 9200, 9300, 10250, 11211, 27017]);
const portOk = p => p === 443 || (p >= 80 && p <= 90) || (p >= 1024 && !PORT_NO.has(p));
const defPort = url => Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
const ownIps = () => new Set(Object.values(os.networkInterfaces()).flat().map(a => String(a.address).split('%')[0].toLowerCase()));

/** Nur prüfen, nichts abrufen: Schema, Zugangsdaten, Port, alle A/AAAA öffentlich; eigene Adresse des Servers nur über 80/443. → URL */
async function checkTarget(u, o = {}) {
    const url = checkUrl(u), port = defPort(url), host = url.hostname.replace(/^\[|\]$/g, '');
    if (!portOk(port)) throw blocked('Dieser Port ist nicht erlaubt.');
    const list = net.isIP(host) ? [{ address: host }]
        : await new Promise((res, rej) => makeLookup(o.resolver)(host, { all: true }, (e, l) => (e ? rej(e) : res(l))));
    const own = o.ownIps || ownIps();
    if (port !== 80 && port !== 443 && list.some(a => own.has(String(a.address).toLowerCase()))) throw blocked();
    return url;
}
/** Kopf und Anfang der Antwort holen (auch von Endlos-Streams), dann trennen */
function peek(url, { lookup, timeout, transport, max = 65536 }) {
    return new Promise((resolve, reject) => {
        const mod = transport || (url.protocol === 'https:' ? https : http);
        let done = false, n = 0; const chunks = [];
        const end = (err, v) => { if (done) return; done = true; clearTimeout(timer); req.destroy(); if (err) reject(err); else resolve(v); };
        const timer = setTimeout(() => end(new Error('Zeitüberschreitung.')), timeout);
        const req = mod.request(url, { method: 'GET', headers: { Accept: '*/*', 'User-Agent': 'GhostNode-Bot' }, lookup, agent: false }, res => {
            const out = () => ({ status: res.statusCode || 0, headers: res.headers || {}, start: Buffer.concat(chunks).toString('utf8') });
            if (res.statusCode >= 300 && res.statusCode < 400) return end(null, out());
            const kurz = setTimeout(() => end(null, out()), Math.min(1500, timeout));
            res.on('data', c => { chunks.push(c); n += c.length; if (n >= max || (n >= 16 && !isList(Buffer.concat(chunks).toString('utf8')))) { clearTimeout(kurz); end(null, out()); } });
            res.on('end', () => { clearTimeout(kurz); end(null, out()); });
            res.on('error', e => { clearTimeout(kurz); end(e); });
        });
        // Ältere Radio-Server antworten mit „ICY 200 OK“ statt HTTP – das ist schon der Stream, eine Weiterleitung gibt es dort nicht
        req.on('error', e => (e && /^HPE_/.test(e.code || '') && /^ICY 200/.test(String(e.rawPacket || '')) ? end(null, { status: 200, headers: {}, start: '' }) : end(e)));
        req.end();
    });
}
const isList = s => /^\uFEFF?\s*(#EXTM3U|#EXTINF|\[playlist\]|https?:\/\/)/i.test(s);
/**
 * Endadresse für einen fremden Abrufer: Weiterleitungen und einfache Sender-Listen (M3U/PLS) einzeln verfolgen (zusammen höchstens 5), jede Station
 * mit checkTarget prüfen. HLS-Listen bleiben, wie sie sind; ihre Adressen müssen alle erlaubt sein. → Adresse (Text)
 */
async function safeTarget(u, o = {}) {
    const until = Date.now() + (o.timeout || 10000), lookup = makeLookup(o.resolver);
    let url = await checkTarget(u, o);
    for (let hop = 0; ; hop++) {
        const r = await peek(url, { lookup, transport: o.transport, timeout: Math.max(1, until - Date.now()) });
        let to = [301, 302, 303, 307, 308].includes(r.status) && r.headers.location;
        if (!to && isList(r.start)) {
            const ziele = [...r.start.matchAll(/(?:^|\n)\s*(?:File\d+=)?(https?:\/\/[^\s"']+)|URI="(https?:\/\/[^"]+)"/gi)].map(m => m[1] || m[2]);
            if (/#EXT-X-/i.test(r.start)) { for (const z of new Set(ziele)) await checkTarget(z, o); return url.toString(); }
            if (!ziele.length) return url.toString();
            to = ziele[0];
        }
        if (!to) return url.toString();
        if (hop >= 5) throw new Error('Zu viele Weiterleitungen.');
        url = await checkTarget(new URL(String(to), url).toString(), o);
    }
}

module.exports = { safeFetch, isBlockedIp, makeLookup, checkUrl, checkTarget, safeTarget };
