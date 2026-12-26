'use strict';
/*
 * GhostNode-Bot – Weiterreichung für frei angegebene Links (Radio, einzelne Audio-Dateien).
 * Lavalink bekommt nur http://127.0.0.1:<Port>/r/<Zufallswert>; den Ton holt der Bot selbst:
 *  - vor JEDEM Abruf Name auflösen, alle Adressen prüfen (netsafe.pinTarget) und genau die geprüfte Adresse verbinden;
 *    HTTPS mit Zertifikatsprüfung; jede Weiterleitung neu geprüft, höchstens 5
 *  - nur Audio/Video; Antworten, die wie eine Liste beginnen (M3U, PLS, HLS), werden abgelehnt – HLS-Sender gibt es damit nicht
 *  - Range wird durchgereicht, nur wenige Kopfzeilen; alte Radio-Server mit „ICY 200 OK“ werden verstanden
 *  - Grenzen je Server und gesamt, Leerlauf-Zeitlimit, Gegendruck (nichts wird gesammelt), Abbruch in beide Richtungen
 *  - eine Adresse gilt nur, solange ihr Titel läuft oder wartet; weder sie noch das Ziel stehen in Protokollen
 * core = { server (localaudio.js), log, live(token), resolver?, transport?, dial?, ownIps?, sweepMs?, idleMs?, pausedMs?, maxGuild?, maxAll? }
 */
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const { PassThrough } = require('stream');
const netsafe = require('./netsafe');

const HOPS = 5, HEAD_MS = 10000, SNIFF = 64, ICY_HEAD = 16384;
const TYPES = /^(audio\/|video\/|application\/(octet-stream|ogg)\b)/i;
const LIST_TYPES = /mpegurl|scpls|x-pls|vnd\.apple|xspf|x-ms-asf|x-ms-wax/i;
const printable = (v, max) => Buffer.from(String(v || ''), 'latin1').toString('utf8').replace(/\p{C}/gu, '').replace(/[@<>`*_~|[\]()\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const fail = why => Object.assign(new Error('Weiterreichung: ' + why), { why });

function create(core) {
    const log = core.log || (() => {});
    const resolver = core.resolver || netsafe.dnsResolver();
    const MAX_GUILD = core.maxGuild || 4, MAX_ALL = core.maxAll || 24;
    const IDLE = core.idleMs || 30000, PAUSED = core.pausedMs || 15 * 60000, SWEEP = core.sweepMs || 5000, PENDING = 60000, GRACE = 60000;
    const entries = new Map();   // Token → { gid, url, pending (bis), seen, icyName, why }
    const streams = new Set();   // laufende Abrufe
    let timer = null;

    const wanted = (token, e) => Date.now() < e.pending || !!core.live(token);
    function add(gid, url) {
        const token = crypto.randomBytes(32).toString('hex');
        entries.set(token, { gid, url, pending: Date.now() + PENDING, seen: Date.now(), icyName: '', why: '' });
        watch();
        return token;
    }
    /** Der Titel steht jetzt in der Warteschlange (oder wurde verworfen): ab hier zählt allein live() */
    const settle = token => { const e = entries.get(token); if (e) e.pending = 0; };
    function drop(token) { entries.delete(token); for (const s of streams) if (s.token === token) s.abort(); }
    const info = token => entries.get(token) || null;
    const url = async token => 'http://127.0.0.1:' + (await core.server.listen()) + '/r/' + token;

    function watch() {
        if (timer) return;
        timer = setInterval(sweep, SWEEP);
        if (timer.unref) timer.unref();
    }
    function sweep() {
        const now = Date.now();
        for (const s of streams) {
            const e = entries.get(s.token), quiet = now - s.last;
            if (!e || !wanted(s.token, e) || quiet > (s.waiting() ? PAUSED : IDLE)) s.abort();
        }
        for (const [token, e] of entries) {
            if (wanted(token, e)) e.seen = now;
            else if (now - e.seen >= GRACE) entries.delete(token);
        }
        if (!entries.size && !streams.size) { clearInterval(timer); timer = null; }
    }

    // ---------------- Abruf beim Sender ----------------
    /** eine Anfrage an die geprüfte Adresse → { status, headers, body, abort } */
    function request(pin, method, headers, signal) {
        return new Promise((resolve, reject) => {
            const lookup = (h, o, cb) => { if (typeof o === 'function') cb = o; if (o && o.all) return cb(null, [{ address: pin.address, family: pin.family }]); cb(null, pin.address, pin.family); };
            const mod = core.transport || (pin.url.protocol === 'https:' ? https : http);
            let done = false;
            const req = mod.request(pin.url, { method, headers, lookup, agent: false }, res => {
                done = true; clearTimeout(limit);
                resolve({ status: res.statusCode || 0, headers: res.headers || {}, body: res, abort: () => req.destroy() });
            });
            const limit = setTimeout(() => req.destroy(fail('Zeitüberschreitung')), HEAD_MS);
            const stop = () => req.destroy(fail('abgebrochen'));
            signal.addEventListener('abort', stop, { once: true });
            req.on('error', e => {
                clearTimeout(limit);
                if (done) return;
                // „ICY 200 OK“ statt HTTP: älterer Radio-Server, mit eigener kleiner Leseroutine noch einmal
                if (/^HPE_/.test(e.code || '') && /^ICY 200/.test(String(e.rawPacket || '').slice(0, 16)) && method === 'GET') return icy(pin, headers, signal).then(resolve, reject);
                reject(e);
            });
            req.end();
        });
    }
    function icy(pin, headers, signal) {
        return new Promise((resolve, reject) => {
            const secure = pin.url.protocol === 'https:', host = pin.url.hostname.replace(/^\[|\]$/g, '');
            const to = { host: pin.address, port: pin.port, servername: net.isIP(host) ? undefined : host };
            const sock = core.dial ? core.dial(to, secure) : secure ? tls.connect(to) : net.connect(to.port, to.host);
            let head = Buffer.alloc(0);
            const limit = setTimeout(() => end(fail('Zeitüberschreitung')), HEAD_MS);
            const end = e => { clearTimeout(limit); sock.destroy(); reject(e); };
            signal.addEventListener('abort', () => end(fail('abgebrochen')), { once: true });
            sock.on('error', end);
            sock.once(secure && !core.dial ? 'secureConnect' : 'connect', () => {
                sock.write('GET ' + pin.url.pathname + pin.url.search + ' HTTP/1.0\r\nHost: ' + pin.url.host + '\r\n' + Object.entries(headers).map(([k, v]) => k + ': ' + v + '\r\n').join('') + '\r\n');
            });
            const read = c => {
                head = Buffer.concat([head, c]);
                const at = head.indexOf('\r\n\r\n');
                if (at < 0) { if (head.length > ICY_HEAD) end(fail('Kopf zu groß')); return; }
                clearTimeout(limit);
                sock.removeListener('data', read); sock.pause();
                const lines = head.toString('latin1', 0, at).split('\r\n'), h = {};
                if (!/^(ICY|HTTP\/1\.\d) 200\b/.test(lines.shift() || '')) return end(fail('Antwort'));
                for (const l of lines) { const i = l.indexOf(':'); if (i > 0) h[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
                const body = new PassThrough();
                body.write(head.subarray(at + 4));
                sock.removeListener('error', end); sock.on('error', e => body.destroy(e));
                sock.pipe(body);
                resolve({ status: 200, headers: Object.assign({ 'content-type': 'audio/mpeg' }, h), body, abort: () => { sock.destroy(); body.destroy(); } });
            };
            sock.on('data', read);
        });
    }
    /** Weiterleitungen selbst verfolgen, jede Station neu prüfen */
    async function open(target, method, headers, signal) {
        let next = target;
        for (let hop = 0; ; hop++) {
            const pin = await netsafe.pinTarget(next, { resolver, ownIps: core.ownIps, timeout: 5000 });
            if (signal.aborted) throw fail('abgebrochen');
            const r = await request(pin, method, headers, signal);
            if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location) {
                r.abort();
                if (hop >= HOPS) throw fail('zu viele Weiterleitungen');
                next = new URL(String(r.headers.location), pin.url).toString();
                continue;
            }
            return r;
        }
    }
    /** die ersten Bytes lesen (für die Listen-Erkennung); der Rest bleibt im angehaltenen Strom */
    function first(body) {
        return new Promise((resolve, reject) => {
            const got = []; let n = 0;
            const limit = setTimeout(() => done(fail('Zeitüberschreitung')), HEAD_MS);
            const done = e => { clearTimeout(limit); body.removeListener('data', data); body.removeListener('end', done); body.removeListener('error', done); body.removeListener('close', done); body.pause(); if (e) reject(e); else resolve(Buffer.concat(got)); };
            const data = c => { got.push(c); n += c.length; if (n >= SNIFF) done(); };
            body.on('data', data); body.once('end', done); body.once('error', done); body.once('close', done);
        });
    }

    // ---------------- Abruf durch Lavalink ----------------
    async function serve(req, res) {
        const m = /^\/r\/([0-9a-f]{64})$/.exec(req.url || ''), e = m && entries.get(m[1]);
        const plain = code => { if (!res.headersSent) { res.writeHead(code, { 'Content-Length': 0, Connection: 'close' }); res.end(); } else res.destroy(); };
        if (!e || (req.method !== 'GET' && req.method !== 'HEAD') || !wanted(m[1], e)) return plain(404);
        if (streams.size >= MAX_ALL || [...streams].filter(s => s.gid === e.gid).length >= MAX_GUILD) { log('Musik-Weiterreichung: zu viele gleichzeitige Abrufe'); return plain(503); }
        const ctl = new AbortController();
        let up = null;
        const s = { token: m[1], gid: e.gid, last: Date.now(), waiting: () => res.writableNeedDrain || res.writableLength > 0, abort: () => { ctl.abort(); if (up) up.abort(); res.destroy(); streams.delete(s); } };
        streams.add(s); watch();
        res.on('close', () => { ctl.abort(); if (up) up.abort(); streams.delete(s); });
        try {
            const range = /^bytes=\d*-\d*$/.test(req.headers.range || '') ? req.headers.range : '';
            const meta = req.headers['icy-metadata'] === '1';
            const headers = Object.assign({ Accept: '*/*', 'Accept-Encoding': 'identity', 'User-Agent': 'GhostNode-Bot' }, range ? { Range: range } : {}, meta ? { 'Icy-MetaData': '1' } : {});
            up = await open(e.url, req.method, headers, ctl.signal);
            if (ctl.signal.aborted) throw fail('abgebrochen');
            if (up.status === 416) { up.abort(); return plain(416); }
            if (up.status !== 200 && up.status !== 206) throw fail('HTTP ' + up.status);
            const type = String(up.headers['content-type'] || '').trim();
            if (LIST_TYPES.test(type)) throw fail('Liste');
            if (!TYPES.test(type)) throw fail('kein Ton');
            if (up.headers['content-encoding'] && up.headers['content-encoding'] !== 'identity') throw fail('gepackt');
            let start = Buffer.alloc(0);
            if (req.method === 'GET') {
                start = await first(up.body);
                if (netsafe.isList(start.toString('utf8', 0, 256))) throw fail('Liste');
            }
            const out = { 'Content-Type': type.replace(/[^\x20-\x7e]/g, ''), Connection: 'close' };
            for (const [k, name] of [['content-length', 'Content-Length'], ['content-range', 'Content-Range'], ['accept-ranges', 'Accept-Ranges']]) if (/^[\x20-\x7e]{1,80}$/.test(up.headers[k] || '')) out[name] = up.headers[k];
            e.icyName = printable(up.headers['icy-name'], 100) || e.icyName;
            for (const k of ['icy-name', 'icy-description'].concat(meta ? ['icy-metaint'] : [])) if (/^[\x20-\x7e]{1,200}$/.test(up.headers[k] || '')) out[k] = up.headers[k];
            res.writeHead(up.status, out);
            if (req.method === 'HEAD') { up.abort(); return res.end(); }
            res.write(start);
            if (up.body.readableEnded) return res.end();
            const body = up.body;
            body.on('error', () => res.destroy());
            body.on('aborted', () => res.destroy());
            body.pipe(res);
            body.on('data', () => { s.last = Date.now(); });
        } catch (x) {
            e.why = x.why || (x.blocked ? 'gesperrt' : 'nicht erreichbar');
            if (e.why !== 'abgebrochen') log('Musik-Weiterreichung abgelehnt:', e.why);   // nie Adresse oder Token
            if (up) up.abort();
            plain(502);
        }
    }

    function close() { for (const s of [...streams]) s.abort(); entries.clear(); clearInterval(timer); timer = null; }

    core.server.route('/r/', (req, res) => { serve(req, res).catch(() => res.destroy()); });
    return { add, settle, drop, info, url, close, _test: { entries, streams, sweep } };
}

module.exports = { create };
