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
// Grenze: Lavalink löst den Namen selbst noch einmal auf, ruft die Adresse selbst ab und lädt HLS-Listen beim Abspielen immer wieder neu. Wer uns und
// Lavalink verschieden antwortet (DNS oder Inhalt), kommt an dieser Prüfung vorbei – ganz schließen lässt sich das nur im Netz des Dienstes.
// Listenformate gelesen in lavalink-devs/lavaplayer (Apache-2.0, container/playlists/*Probe.java), nichts übernommen.
const PORT_NO = new Set([2049, 2375, 2376, 3306, 3389, 5432, 5672, 5900, 5984, 6000, 6379, 6443, 6667, 9042, 9200, 9300, 10250, 11211, 27017]);
const portOk = p => p === 443 || (p >= 80 && p <= 90) || (p >= 1024 && !PORT_NO.has(p));
const defPort = url => Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
const ownIps = () => new Set(Object.values(os.networkInterfaces()).flat().map(a => String(a.address).split('%')[0].toLowerCase()));
const LIST_BYTES = 16384, LIST_LINES = 200, LIST_HOSTS = 10, HOPS = 5;

/** Versprechen mit Zeitgrenze; was danach noch eintrifft, zählt nicht mehr */
const within = (p, ms) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('Zeitüberschreitung.')), Math.max(1, ms)); p.then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); }); });
/**
 * Auflösung direkt über den Nameserver statt dns.lookup: das belegt keinen der wenigen Arbeitsfäden, langsame Namen bremsen also nicht die übrigen
 * Verbindungen des Bots. A und AAAA müssen beide klar beantwortet sein („gibt es nicht“ zählt als Antwort), sonst wird abgelehnt.
 */
let pending = 0;
function dnsResolver(servers) {
    return (host, cb) => {
        if (pending >= 32) return cb(new Error('Namensauflösung ausgelastet.'));
        pending++;
        const r = new dns.promises.Resolver({ timeout: 2000, tries: 1 });
        const ask = (fn, family) => r[fn](host).then(l => l.map(address => ({ address, family })), e => { if (e && (e.code === 'ENODATA' || e.code === 'ENOTFOUND')) return []; throw e; });
        Promise.resolve().then(() => { if (servers) r.setServers(servers); return Promise.all([ask('resolve4', 4), ask('resolve6', 6)]); })
            .then(([a, b]) => { pending--; r.cancel(); return [null, [...a, ...b]]; }, e => { pending--; r.cancel(); return [e]; })
            .then(x => cb(...x));
    };
}
const sysResolver = dnsResolver();

/** Nur prüfen, nichts abrufen: Schema, Zugangsdaten, Port, alle A/AAAA öffentlich; eigene Adresse des Servers nur über 80/443. → URL */
async function checkTarget(u, o = {}) { return (await pinTarget(u, o)).url; }
/** Wie checkTarget, dazu EINE der geprüften Adressen: genau mit ihr muss die Verbindung aufgebaut werden (keine zweite Auflösung). */
async function pinTarget(u, o = {}) {
    const url = checkUrl(u), port = defPort(url), host = url.hostname.replace(/^\[|\]$/g, '');
    if (!portOk(port)) throw blocked('Dieser Port ist nicht erlaubt.');
    const list = net.isIP(host) ? [{ address: host }]
        : await within(new Promise((res, rej) => makeLookup(o.resolver || sysResolver)(host, { all: true }, (e, l) => (e ? rej(e) : res(l)))), o.timeout || 5000);
    const own = o.ownIps || ownIps();
    if (port !== 80 && port !== 443 && list.some(a => own.has(String(a.address).toLowerCase()))) throw blocked();
    const a = list.find(x => net.isIP(x.address) === 4) || list[0];
    return { url, port, address: a.address, family: net.isIP(a.address) };
}
const isList = s => /^\uFEFF?\s{0,20}(#EXTM3U|#EXTINF|\[.laylist\]|(https?|icy):\/\/)/i.test(s);
/** Kopf und, bei Listen, den Anfang der Antwort holen (auch von Endlos-Streams), dann trennen. → { status, headers, list (Text oder ''), full } */
function peek(url, { lookup, timeout, transport }) {
    return new Promise((resolve, reject) => {
        const mod = transport || (url.protocol === 'https:' ? https : http);
        let done = false, n = 0, kind = null, soft = null; const chunks = [];
        const end = (err, v) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(soft); req.destroy(); if (err) reject(err); else resolve(v); };
        const timer = setTimeout(() => end(new Error('Zeitüberschreitung.')), timeout);
        const req = mod.request(url, { method: 'GET', headers: { Accept: '*/*', 'User-Agent': 'GhostNode-Bot' }, lookup, agent: false }, res => {
            const text = () => Buffer.concat(chunks).toString('utf8', 0, LIST_BYTES);
            const out = full => { if (kind === null) kind = isList(text()); end(null, { status: res.statusCode || 0, headers: res.headers || {}, list: kind ? text() : '', full }); };
            if (res.statusCode >= 300 && res.statusCode < 400) { kind = false; return out(true); }
            res.on('data', c => {
                if (done) return;
                chunks.push(c); n += c.length;
                if (kind === null && n >= 40) { kind = isList(text()); if (kind) soft = setTimeout(() => out(false), 1500); }   // nur einmal, am Anfang
                if (kind === false) out(false); else if (n > LIST_BYTES) out(false);
            });
            res.on('end', () => out(true));
            res.on('error', e => end(e));
        });
        // Ältere Radio-Server antworten mit „ICY 200 OK“ statt HTTP – das ist schon der Stream, eine Weiterleitung gibt es dort nicht
        req.on('error', e => {
            const raw = e && /^HPE_/.test(e.code || '') ? String(e.rawPacket || '').slice(0, 4096) : '';
            if (!/^ICY 200/.test(raw)) return end(e);
            const at = raw.indexOf('\r\n\r\n');
            if (at >= 0 && isList(raw.slice(at + 4))) return end(blocked('Liste in unerwarteter Form.'));
            end(null, { status: 200, headers: {}, list: '', full: true });
        });
        req.end();
    });
}
/** Liste zeilenweise lesen: { hls, variant (Hauptliste), urls (alle Einträge, aufgelöst), first (erster Eintrag), cut (nicht vollständig gelesen) } */
function readList(text, base, full) {
    const all = text.replace(/^\uFEFF/, '').split(/\r?\n|\r/, LIST_LINES + 1), cut = !full || all.length > LIST_LINES;
    if (!full && all.length <= LIST_LINES) all.pop();   // letzte Zeile ist vielleicht nur halb da
    const abs = s => { try { return new URL(s.replace(/^icy:/i, 'http:'), base).toString(); } catch (e) { return ''; } };
    const out = { hls: false, variant: false, urls: [], first: '', cut }, pls = /^\s*\[/.test(all[0] || ''); let rel = '';
    for (const line of all.slice(0, LIST_LINES)) {
        const l = line.trim(); if (!l) continue;
        if (l[0] === '#') {
            if (/^#EXT-X-/i.test(l)) { out.hls = true; if (/^#EXT-X-STREAM-INF/i.test(l)) out.variant = true; }
            const m = /URI=(?:"([^"]*)"|'([^']*)')/i.exec(l); if (m) out.urls.push(abs(m[1] || m[2] || ''));
            continue;
        }
        const m = pls ? /^File\d+\s*=\s*(\S.*)$/i.exec(l) : [l, l]; if (!m) continue;
        const u = abs(m[1]); out.urls.push(u);
        if (/^(https?|icy):\/\//i.test(m[1])) out.first = out.first || u; else rel = rel || u;
    }
    out.first = out.first || (pls ? '' : rel);
    return out;
}
/**
 * Endadresse für einen fremden Abrufer: Weiterleitungen und einfache Sender-Listen (M3U/PLS) einzeln verfolgen (zusammen höchstens 5), jede Station
 * mit checkTarget prüfen. HLS-Listen bleiben, wie sie sind: vollständig gelesen, alle Einträge erlaubt, höchstens 10 verschiedene Hosts, bei einer
 * Hauptliste dazu die erste Unterliste (die nimmt Lavalink). o.timeout gilt für alles zusammen, auch für die Namensauflösung. → Adresse (Text)
 */
async function safeTarget(u, o = {}) {
    const until = Date.now() + (o.timeout || 10000), opt = Object.assign({}, o, { resolver: o.resolver || sysResolver });
    const left = () => { const ms = until - Date.now(); if (ms <= 0) throw new Error('Zeitüberschreitung.'); return ms; };
    const check = x => checkTarget(x, Object.assign({}, opt, { timeout: left() }));
    const look = x => peek(x, { lookup: makeLookup(opt.resolver), transport: o.transport, timeout: left() });
    const hosts = async l => {
        if (l.cut) throw blocked('Liste zu lang oder unvollständig.');
        const o1 = new Map(); for (const x of l.urls) { const url = checkUrl(x); o1.set(url.origin, url); }
        if (new Set([...o1.values()].map(x => x.hostname)).size > LIST_HOSTS) throw blocked('Liste mit zu vielen verschiedenen Adressen.');
        for (const x of o1.values()) await check(x);
    };
    let url = await check(u);
    for (let hop = 0; ; hop++) {
        const r = await look(url);
        let to = [301, 302, 303, 307, 308].includes(r.status) && r.headers.location;
        if (!to && r.list) {
            const l = readList(r.list, url, r.full);
            if (l.hls) {
                if (o.noHls) throw Object.assign(blocked('HLS-Liste.'), { hls: true });   // die Weiterreichung (relay.js) spielt keine HLS-Sender
                await hosts(l);
                if (l.variant) {
                    const s = l.first ? await look(new URL(l.first)) : null, sub = s && s.status === 200 && s.list ? readList(s.list, new URL(l.first), s.full) : null;
                    if (!sub || sub.variant) throw blocked('Unterliste nicht prüfbar.');
                    await hosts(sub);
                }
                return url.toString();
            }
            to = l.first;
            if (!to) throw blocked('Liste ohne brauchbare Adresse.');
        }
        if (!to) return url.toString();
        if (hop >= HOPS) throw new Error('Zu viele Weiterleitungen.');
        url = await check(new URL(String(to), url).toString());
    }
}

module.exports = { safeFetch, isBlockedIp, makeLookup, checkUrl, checkTarget, pinTarget, safeTarget, dnsResolver, isList };
