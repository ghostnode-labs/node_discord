'use strict';
// Weiterreichung freier Radio-Links (relay.js). Nur Attrappen: „Sender“ ist ein kleiner Server auf 127.0.0.1, DNS und Verbindungsaufbau sind ersetzt.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const http = require('http'), net = require('net');
const { Store } = require('../store');
const netsafe = require('../netsafe');
const localaudio = require('../localaudio');
const relays = require('../relay');
const music = require('../music');

const TON = 'ID3' + 'x'.repeat(200);
const warte = ms => new Promise(r => setTimeout(r, ms));
async function bis(f, ms = 3000) { const ende = Date.now() + ms; while (!f()) { assert.ok(Date.now() < ende, 'Zeit abgelaufen'); await warte(10); } }

/** „Sender“: handler bekommt (req, res); dns: Name → Adressen (änderbar) */
async function sender(handler) {
    const offen = new Set(), anfragen = [], ziele = [];
    const server = http.createServer((q, s) => { anfragen.push(q); handler(q, s); });
    server.on('connection', c => { offen.add(c); c.on('close', () => offen.delete(c)); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port, dns = { 'radio.example': ['93.184.216.34'], 'zwei.example': ['93.184.216.35'] };
    const resolver = (h, cb) => (dns[h] ? cb(null, dns[h].map(address => ({ address, family: 4 }))) : cb(new Error('unbekannt')));
    const transport = { request(url, o, cb) {
        o.lookup(url.hostname, {}, (e, address) => ziele.push({ url: url.toString(), address, tls: url.protocol === 'https:', pruefung: o.rejectUnauthorized }));
        return http.request({ host: '127.0.0.1', port, path: url.pathname + url.search, method: o.method, headers: Object.assign({ Host: url.host }, o.headers), agent: false }, cb);
    } };
    return { port, dns, resolver, transport, anfragen, ziele, offen, dial: () => net.connect(port, '127.0.0.1'),
        o: { resolver, transport, ownIps: new Set() },
        close: () => { server.closeAllConnections(); server.close(); } };
}
async function mit(handler, core, f) {
    const s = await sender(handler), server = localaudio.create(), logs = [];
    const relay = relays.create(Object.assign({ server, log: (...x) => logs.push(x.join(' ')), live: () => true, resolver: s.resolver, transport: s.transport, dial: s.dial, ownIps: new Set() }, core));
    try { await f({ s, relay, server, logs, neu: async (u = 'http://radio.example/live', gid = 'G') => { const token = relay.add(gid, u); return { token, url: await relay.url(token) }; } }); }
    finally { relay.close(); server.close(); s.close(); }
}
/** Abruf wie durch Lavalink */
function hole(url, o = {}) {
    return new Promise((ok, bad) => {
        const req = http.request(url, Object.assign({ agent: false }, o), res => {
            const c = []; const fertig = () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString('latin1'), ganz: res.complete });
            res.on('data', x => c.push(x)); res.on('end', fertig); res.on('error', fertig); res.on('aborted', fertig);
        });
        req.on('error', bad); req.end();
    });
}
const ton = (q, s) => { s.writeHead(200, { 'Content-Type': 'audio/mpeg' }); s.end(TON); };
const umleitung = ziel => (q, s) => { if (q.url === '/live') { s.writeHead(302, { Location: ziel }); return s.end(); } ton(q, s); };

test('1: geprüfte Adresse wird festgehalten, HTTPS mit Zertifikatsprüfung, jede Weiterleitung neu', async () => {
    await mit((q, s) => { if (q.url === '/live') { s.writeHead(302, { Location: 'https://zwei.example/c.mp3' }); return s.end(); } ton(q, s); }, {}, async ({ s, neu }) => {
        const r = await hole((await neu()).url);
        assert.strictEqual(r.status, 200); assert.strictEqual(r.body, TON);
        assert.deepStrictEqual(s.ziele, [{ url: 'http://radio.example/live', address: '93.184.216.34', tls: false, pruefung: undefined }, { url: 'https://zwei.example/c.mp3', address: '93.184.216.35', tls: true, pruefung: undefined }], 'Prüfung bleibt an');
    });
    await mit((q, s) => { s.writeHead(302, { Location: '/live' }); s.end(); }, {}, async ({ s, neu }) => {
        assert.strictEqual((await hole((await neu()).url)).status, 502);
        assert.strictEqual(s.anfragen.length, 6, 'höchstens 5 Weiterleitungen');
    });
});

test('1: Weiterleitung auf 127.0.0.1 oder ins interne Netz wird nie abgerufen', async () => {
    for (const ziel of ['http://127.0.0.1:2333/version', 'http://localhost/x', 'http://[::1]/x', 'http://169.254.169.254/', 'file:///etc/passwd'])
        await mit(umleitung(ziel), {}, async ({ s, neu, logs }) => {
            assert.strictEqual((await hole((await neu()).url)).status, 502, ziel);
            assert.strictEqual(s.ziele.length, 1, ziel);
            assert.ok(logs.length && logs.every(l => !/radio\.example|127\.0|2333|169\.254|passwd/.test(l)), logs.join());
        });
});

test('1: DNS zeigt zwischen Prüfung und Abruf auf ein internes Netz', async () => {
    await mit(ton, {}, async ({ s, neu }) => {
        await netsafe.safeTarget('http://radio.example/live', s.o);
        const { url } = await neu();
        assert.strictEqual((await hole(url)).status, 200);
        s.dns['radio.example'] = ['127.0.0.1']; s.ziele.length = 0; s.anfragen.length = 0;
        assert.strictEqual((await hole(url)).status, 502);
        assert.deepStrictEqual([s.ziele.length, s.anfragen.length], [0, 0]);
        s.dns['radio.example'] = ['93.184.216.34', '10.0.0.1'];
        assert.strictEqual((await hole(url)).status, 502, 'eine interne unter mehreren genügt');
    });
});

test('2: Listen beim Abspielen werden abgelehnt', async () => {
    const listen = [['audio/x-mpegurl', 'http://127.0.0.1/a\n'], ['application/vnd.apple.mpegurl', '#EXTM3U\n'], ['audio/x-scpls', '[playlist]\n'],
        ['audio/mpeg', '#EXTM3U\n#EXT-X-VERSION:3\n1.ts\n'], ['application/octet-stream', '[playlist]\nFile1=http://10.0.0.1/\n'], ['audio/mpeg', 'http://127.0.0.1/x\n']];
    for (const [typ, inhalt] of listen)
        await mit((q, s) => { s.writeHead(200, { 'Content-Type': typ }); s.end(inhalt); }, {}, async ({ relay, neu }) => {
            const { token, url } = await neu(); const r = await hole(url);
            assert.deepStrictEqual([r.status, r.body, relay.info(token).why], [502, '', 'Liste'], typ + ' ' + inhalt);
        });
});

test('3: Range wird durchgereicht, nur nötige Kopfzeilen, nur Audio/Video', async () => {
    await mit((q, s) => { s.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 100-299/900', 'Content-Length': 200, 'Accept-Ranges': 'bytes', 'Set-Cookie': 'a=1', Server: 'x', 'X-Geheim': '1' }); s.end('y'.repeat(200)); }, {}, async ({ s, neu }) => {
        const r = await hole((await neu()).url, { headers: { Range: 'bytes=100-299', Cookie: 'b=2', Authorization: 'c', Referer: 'http://d' } });
        const q = s.anfragen[0].headers;
        assert.strictEqual(q.range, 'bytes=100-299');
        assert.deepStrictEqual(Object.keys(q).sort(), ['accept', 'accept-encoding', 'connection', 'host', 'range', 'user-agent']);
        assert.deepStrictEqual([r.status, r.headers['content-range'], r.headers['content-length'], r.headers['accept-ranges'], r.body.length], [206, 'bytes 100-299/900', '200', 'bytes', 200]);
        assert.ok(!r.headers['set-cookie'] && !r.headers.server && !r.headers['x-geheim']);
        await hole((await neu()).url, { headers: { Range: 'bytes=0-1,5-6' } });
        assert.strictEqual(s.anfragen[1].headers.range, undefined, 'Mehrfachbereiche nicht');
    });
    for (const [status, kopf] of [[200, { 'Content-Type': 'text/html' }], [200, {}], [200, { 'Content-Type': 'audio/mpeg', 'Content-Encoding': 'gzip' }], [404, { 'Content-Type': 'audio/mpeg' }]])
        await mit((q, s) => { s.writeHead(status, kopf); s.end(TON); }, {}, async ({ neu }) => { const r = await hole((await neu()).url); assert.deepStrictEqual([r.status, r.body], [502, '']); });
});

test('3: alter Radio-Server („ICY 200 OK“) mit Sendername und Titel-Abstand', async () => {
    const offen = new Set(), koepfe = [];
    const server = net.createServer(c => { offen.add(c); c.on('error', () => {}); c.once('data', d => { koepfe.push(d.toString()); c.end('ICY 200 OK\r\nicy-name: Testwelle\r\nicy-metaint: 8192\r\ncontent-type: audio/mpeg\r\nset-cookie: a=1\r\n\r\n' + TON); }); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const transport = { request: (url, o, cb) => http.request({ host: '127.0.0.1', port, path: url.pathname, method: o.method, headers: o.headers, agent: false }, cb) };
    try {
        await mit(ton, { transport, dial: () => net.connect(port, '127.0.0.1') }, async ({ relay, neu }) => {
            const { token, url } = await neu(); const r = await hole(url, { headers: { 'Icy-MetaData': '1' } });
            assert.deepStrictEqual([r.status, r.body, r.headers['icy-name'], r.headers['icy-metaint'], relay.info(token).icyName, r.headers['set-cookie']], [200, TON, 'Testwelle', '8192', 'Testwelle', undefined]);
            assert.match(koepfe[1], /Icy-MetaData: 1/i);
            assert.strictEqual((await hole(url)).headers['icy-metaint'], undefined, 'ohne Wunsch keine Titel-Blöcke ankündigen');
        });
    } finally { for (const c of offen) c.destroy(); server.close(); }
});

const endlos = (q, s) => { s.writeHead(200, { 'Content-Type': 'audio/mpeg' }); s.write(TON); };
function oeffne(url) {
    return new Promise((ok, bad) => { const req = http.request(url, { agent: false }, res => { res.on('error', () => {}); const z = { req, res, status: res.statusCode, zu: false }; res.on('close', () => { z.zu = true; }); ok(z); }); req.on('error', bad); req.end(); });
}

test('4: Grenzen je Server und gesamt', async () => {
    await mit(endlos, { maxGuild: 1, maxAll: 2 }, async ({ neu, relay }) => {
        const a = await oeffne((await neu()).url);
        assert.strictEqual((await hole((await neu()).url)).status, 503, 'je Server');
        const b = await oeffne((await neu(undefined, 'H')).url);
        assert.strictEqual((await hole((await neu(undefined, 'I')).url)).status, 503, 'gesamt');
        a.req.destroy(); b.req.destroy();
        await bis(() => relay._test.streams.size === 0);
    });
});

test('4: Leerlauf-Zeitlimit und Abbruch in beide Richtungen', async () => {
    await mit(endlos, { idleMs: 80, sweepMs: 20 }, async ({ s, neu }) => {
        const a = await oeffne((await neu()).url); a.res.resume();
        await bis(() => a.zu && s.offen.size === 0);
    });
    await mit(endlos, {}, async ({ s, neu, relay }) => {
        const a = await oeffne((await neu()).url); a.res.resume();
        a.req.destroy();                                                  // Lavalink bricht ab → Sender-Verbindung zu
        await bis(() => s.offen.size === 0 && relay._test.streams.size === 0);
        const b = await oeffne((await neu()).url); b.res.resume();
        for (const c of s.offen) c.destroy();                             // Sender bricht ab → Lavalink merkt es
        await bis(() => b.zu && relay._test.streams.size === 0);
    });
});

test('4: Gegendruck – liest Lavalink nicht, wird beim Sender nicht weiter abgeholt', async () => {
    let geschrieben = 0;
    const flut = (q, s) => { s.writeHead(200, { 'Content-Type': 'audio/mpeg' }); const stueck = Buffer.alloc(65536, 1); const los = () => { while (geschrieben < 200e6) { geschrieben += stueck.length; if (!s.write(stueck)) return s.once('drain', los); } s.end(); }; los(); };
    await mit(flut, { idleMs: 100, pausedMs: 60000, sweepMs: 20 }, async ({ neu, relay }) => {
        const a = await oeffne((await neu()).url); a.res.pause();
        await warte(500);
        assert.ok(geschrieben < 40e6, 'nur die Puffer der Verbindungen: ' + geschrieben);
        assert.strictEqual(relay._test.streams.size, 1, 'angehalten ist kein Leerlauf');
        a.req.destroy();
    });
});

test('5: nur gültige, laufende oder wartende Adressen; nur von 127.0.0.1; nichts in Protokollen', async () => {
    const an = new Set();
    await mit(ton, { live: t => an.has(t), sweepMs: 20 }, async ({ s, relay, server, neu, logs }) => {
        const { token, url } = await neu();
        assert.match(token, /^[0-9a-f]{64}$/);
        assert.strictEqual((await hole(url)).status, 200, 'während der Prüfung durch Lavalink');
        relay.settle(token);
        assert.strictEqual((await hole(url)).status, 404, 'weder Warteschlange noch laufend');
        an.add(token); assert.strictEqual((await hole(url)).status, 200);
        an.delete(token); assert.strictEqual((await hole(url)).status, 404);
        an.add(token);
        assert.strictEqual((await hole(url.slice(0, -1) + (url.endsWith('0') ? '1' : '0'))).status, 404);
        assert.strictEqual((await hole(url, { method: 'POST' })).status, 404);
        let zu = 0; const n = s.anfragen.length;
        server.handle({ url: '/r/' + token, method: 'GET', headers: {}, socket: { remoteAddress: '192.168.1.5', destroy: () => zu++ } }, {});
        assert.deepStrictEqual([zu, s.anfragen.length], [1, n]);
        s.dns['radio.example'] = ['10.0.0.1']; await hole(url);
        assert.ok(logs.length && !logs.join().includes(token) && !/radio\.example|\/r\//.test(logs.join()), logs.join());
        relay.drop(token); assert.strictEqual((await hole(url)).status, 404);
    });
});

/** Bot mit Attrappen-Lavalink: lädt die Adresse wie Lavalink selbst einmal an */
async function bot(handler, f) {
    const s = await sender(handler), alt = global.fetch, ids = [], patches = [], logs = [], sent = [];
    global.fetch = async (u, o) => {
        const x = new URL(u), a = j => ({ ok: true, status: 200, json: async () => j });
        if (x.pathname === '/v4/loadtracks') {
            const id = x.searchParams.get('identifier'); ids.push(id);
            const r = await hole(id, { method: 'GET' }).catch(() => ({ status: 0 }));
            if (r.status !== 200) return a({ loadType: 'error', data: { message: 'Fehler bei ' + id } });
            return a({ loadType: 'track', data: { encoded: 'E' + ids.length, info: { title: 'Unknown title', author: 'Unknown artist', length: 0, isStream: true, isSeekable: false, uri: id, sourceName: 'http' } } });
        }
        if (o.method === 'PATCH') patches.push(JSON.parse(o.body));
        return a({});
    };
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-rl-'))); let M;
    M = music.create({ rest: async (m, r, b) => { sent.push(b); return { id: '1' }; }, log: (...x) => logs.push(x.join(' ')), store, botId: () => '42', url: 'http://127.0.0.1:1', password: 'pw',
        netsafe: { target: (u, o) => netsafe.safeTarget(u, Object.assign({}, s.o, o)), check: u => netsafe.checkTarget(u, s.o) }, relay: { resolver: s.resolver, transport: s.transport, ownIps: new Set(), sweepMs: 20 },
        voice: (g, ch) => { if (ch) setImmediate(() => { M.onVoiceState({ guild_id: g, user_id: '42', channel_id: ch, session_id: 's' }); M.onVoiceServer({ guild_id: g, token: 't', endpoint: 'e' }); }); } });
    M._test.setSid('S'); M.onGuild({ id: 'G', voice_states: [{ user_id: '7', channel_id: 'V' }] });
    const it = { guild_id: 'G', channel_id: 'T', member: { user: { id: '7' }, roles: [], permissions: '8' } };
    try { await f({ M, it, ids, patches, logs, sent, s }); }
    finally { const x = M._test.st('G'); clearTimeout(x.idle); clearTimeout(x.alone); clearTimeout(x.npTimer); M.stop(); global.fetch = alt; s.close(); }
}
const sender1 = (q, s) => { if (q.url.startsWith('/h.m3u8')) { s.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); return s.end('#EXTM3U\n#EXT-X-VERSION:3\n1.ts\n'); } s.writeHead(200, { 'Content-Type': 'audio/mpeg', 'icy-name': 'Testwelle' }); s.end(TON); };

test('2: HLS-Sender mit klarer Meldung, Lavalink wird nicht gefragt', async () => {
    await bot(sender1, async ({ M, it, ids }) => {
        await assert.rejects(Promise.resolve(M.H.play(it, { suche: 'http://radio.example/h.m3u8' })), /HLS-Sender/);
        assert.deepStrictEqual(ids, []);
    });
});

test('5 und 6: Anzeige zeigt den ursprünglichen Link; Lavalink-Neustart spielt weiter; nach Stopp und Bot-Neustart ist Schluss', async () => {
    await bot(sender1, async ({ M, it, ids, patches, logs, sent }) => {
        const antwort = await M.H.play(it, { suche: 'http://radio.example/live' });
        await M.H.play(it, { suche: 'http://zwei.example/zweites' });
        const [a, b] = ids;
        for (const id of ids) assert.match(id, /^http:\/\/127\.0\.0\.1:\d+\/r\/[0-9a-f]{64}$/);
        const x = M._test.st('G');
        assert.deepStrictEqual([x.cur.title, x.cur.uri, x.queue[0].uri], ['Testwelle', 'http://radio.example/live', 'http://zwei.example/zweites']);
        assert.ok(!/127\.0\.0\.1|\/r\//.test(JSON.stringify([antwort, sent, x.cur.title, x.cur.uri, x.cur.art, x.queue.map(t => [t.title, t.uri])])));
        assert.strictEqual((await hole(b)).status, 200, 'wartender Titel bleibt gültig');
        patches.length = 0;
        await M._test.onLL({ op: 'ready', sessionId: 'S2', resumed: false });
        assert.deepStrictEqual(patches.filter(p => p.track).map(p => p.track.encoded), ['E1']);
        assert.strictEqual((await hole(a)).status, 200, 'Adresse gilt nach dem Neustart weiter');
        await M._test.onLL({ op: 'event', type: 'TrackEndEvent', guildId: 'G', reason: 'finished' });
        assert.deepStrictEqual([(await hole(a)).status, (await hole(b)).status], [404, 200], 'zu Ende gespielt → ungültig');
        assert.ok(!/\/r\/[0-9a-f]{64}/.test(logs.join()), logs.join());
        M.stop();
        await assert.rejects(hole(b), 'nach dem Ende lauscht nichts mehr');
    });
});

test('5: Fehlermeldung von Lavalink mit interner Adresse steht so nicht im Protokoll', async () => {
    await bot((q, s) => { s.writeHead(500); s.end(); }, async ({ M, it, logs }) => {
        await assert.rejects(Promise.resolve(M.H.play(it, { suche: 'http://radio.example/live' })));
        assert.ok(logs.length && !/\/r\/[0-9a-f]{64}|radio\.example/.test(logs.join()), logs.join());
    });
});
