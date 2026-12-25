'use strict';
// Musik: Adressen werden geprüft, bevor Lavalink sie bekommt. Nur Attrappen – kein Netz, kein DNS, kein echtes Lavalink.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { EventEmitter } = require('events');
const { Store } = require('../store');
const netsafe = require('../netsafe');
const music = require('../music');

const DNS = { 'www.youtube.com': ['142.250.185.78'], 'radio.example': ['93.184.216.34'], 'zwei.example': ['93.184.216.35'], 'intern.example': ['10.0.0.5'], 'gemischt.example': ['93.184.216.34', '127.0.0.1'], 'sechs.example': ['fd00::1'], 'ich.example': ['198.41.0.4'] };
const resolver = (h, cb) => (DNS[h] ? cb(null, DNS[h].map(address => ({ address, family: address.includes(':') ? 6 : 4 }))) : cb(new Error('unbekannt')));
/** seiten: Adresse → [Status, Kopf, Inhalt] | Fehler */
function netz(seiten, gefragt = []) {
    const transport = { request(url, o, cb) {
        const req = new EventEmitter(); req.destroy = () => { req.weg = true; }; req.end = () => setImmediate(() => {
            gefragt.push(url.toString());
            const p = seiten[url.toString()];
            if (p instanceof Error) return req.emit('error', p);
            const res = new EventEmitter(); res.statusCode = p ? p[0] : 404; res.headers = p ? p[1] : {}; cb(res);
            if (p && p[2]) res.emit('data', Buffer.from(p[2]));
            if (!p || p[3] !== 'endlos') res.emit('end');
        });
        return req;
    } };
    return { gefragt, o: { resolver, transport, ownIps: new Set(['198.41.0.4']) } };
}
const INTERN = ['http://127.0.0.1/', 'http://127.0.0.1:2333/version', 'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/', 'http://0/', 'http://localhost/', 'http://localhost./', 'http://10.1.2.3/a.mp3', 'http://192.168.0.1/', 'http://172.20.0.1/', 'http://169.254.169.254/', 'http://100.64.0.1/',
    'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://intern.example/', 'http://gemischt.example/', 'http://sechs.example/', 'http://user:pw@radio.example/', 'http://radio.example:22/', 'http://radio.example:6379/', 'http://ich.example:8080/', 'http://gibtsnicht.example/'];

test('Zieladresse: interne Ziele, Schreibweisen, Ports, Zugangsdaten', async () => {
    const n = netz({ 'http://radio.example:8000/live': [200, {}, 'ID3xxxxxxxxxxxxxxxxxxxx', 'endlos'], 'https://ich.example/a.mp3': [200, {}, 'ID3'] });
    for (const u of INTERN) await assert.rejects(netsafe.safeTarget(u, n.o), u);
    assert.deepStrictEqual(n.gefragt, [], 'nichts davon wurde abgerufen');
    assert.strictEqual(await netsafe.safeTarget('http://radio.example:8000/live', n.o), 'http://radio.example:8000/live', 'Endlos-Stream');
    assert.strictEqual(await netsafe.safeTarget('https://ich.example/a.mp3', n.o), 'https://ich.example/a.mp3', 'eigene Webseite über 443');
});

test('Zieladresse: Weiterleitungen und Sender-Listen einzeln geprüft', async () => {
    const icy = Object.assign(new Error('Parse Error'), { code: 'HPE_INVALID_CONSTANT', rawPacket: Buffer.from('ICY 200 OK\r\n') });
    const seiten = { 'http://radio.example/a': [302, { location: '/b' }], 'http://radio.example/b': [301, { location: 'https://zwei.example/c.mp3' }], 'https://zwei.example/c.mp3': [200, {}, 'ID3'],
        'http://radio.example/boese': [302, { location: 'http://127.0.0.1:2333/' }], 'http://radio.example/boese2': [302, { location: 'http://intern.example/' }], 'http://radio.example/datei': [302, { location: 'file:///etc/passwd' }],
        'http://radio.example/s.m3u': [200, {}, '#EXTM3U\n#EXTINF:-1,Radio\nhttp://zwei.example:8000/live\n'], 'http://zwei.example:8000/live': icy,
        'http://radio.example/s.pls': [200, {}, '[playlist]\nFile1=http://10.0.0.1/x\n'], 'http://radio.example/kurz.m3u': [200, {}, 'http://127.0.0.1/x\n'],
        'http://radio.example/h.m3u8': [200, {}, '#EXTM3U\n#EXT-X-VERSION:3\nhttps://zwei.example/1.ts\n'], 'http://radio.example/h2.m3u8': [200, {}, '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="http://169.254.169.254/k"\n1.ts\n'] };
    for (let i = 0; i < 7; i++) seiten['http://radio.example/k' + i] = [302, { location: '/k' + (i + 1) }];
    const n = netz(seiten), z = u => netsafe.safeTarget('http://radio.example/' + u, n.o);
    assert.strictEqual(await z('a'), 'https://zwei.example/c.mp3', 'geprüfte Endadresse');
    assert.strictEqual(await z('s.m3u'), 'http://zwei.example:8000/live', 'Sender-Liste, alter Radio-Server');
    assert.strictEqual(await z('h.m3u8'), 'http://radio.example/h.m3u8', 'HLS bleibt');
    for (const u of ['boese', 'boese2', 'datei', 's.pls', 'kurz.m3u', 'h2.m3u8']) await assert.rejects(z(u), u);
    await assert.rejects(z('k0'), /Weiterleitungen/);
    assert.ok(!n.gefragt.some(u => /127\.|10\.0|169\.|intern/.test(u)), 'interne Ziele nie abgerufen');
});

/** Bot ohne echtes Lavalink: fetch ist eine Attrappe */
async function bot(seiten, laden, f) {
    const alt = global.fetch, ids = [], logs = [], patches = []; const n = netz(seiten);
    global.fetch = async (u, o) => {
        const x = new URL(u), a = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j });
        if (x.pathname === '/v4/loadtracks') { const id = x.searchParams.get('identifier'); ids.push(id); const r = laden(id); return r.status ? a(r.body, r.status) : a(r); }
        if (o.method === 'PATCH') patches.push(JSON.parse(o.body));
        return a({});
    };
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-ps-'))); const sent = []; let M;
    M = music.create({ rest: async (m, r, b) => { sent.push(b); return { id: '1' }; }, log: (...x) => logs.push(x.join(' ')), store, botId: () => '42', url: 'http://127.0.0.1:1', password: 'pw',
        netsafe: { target: u => netsafe.safeTarget(u, n.o), check: u => netsafe.checkTarget(u, n.o) },
        voice: (g, ch) => { if (ch) setImmediate(() => { M.onVoiceState({ guild_id: g, user_id: '42', channel_id: ch, session_id: 's' }); M.onVoiceServer({ guild_id: g, token: 't', endpoint: 'e' }); }); } });
    M._test.setSid('S'); M.onGuild({ id: 'G', voice_states: [{ user_id: '7', channel_id: 'V' }] });
    const it = { guild_id: 'G', channel_id: 'T', member: { user: { id: '7' }, roles: [], permissions: '8' } };
    try { await f({ M, it, ids, logs, patches, sent, n }); }
    finally { store.get('G').music = Object.assign({}, store.get('G').music, { stay: true }); M.stop(); const s = M._test.st('G'); clearTimeout(s.idle); clearTimeout(s.alone); clearTimeout(s.npTimer); global.fetch = alt; }
}
const titel = (uri, src = 'http', enc = 'E') => ({ loadType: 'track', data: { encoded: enc, info: { title: 'Titel ' + enc, author: 'x', length: 1000, uri, sourceName: src, isSeekable: true } } });
const fehler = async p => { try { await p; } catch (e) { return e.message; } return ''; };

test('Musik: interne Adressen erreichen Lavalink nie – Befehl und Dashboard, gleiche Meldung', async () => {
    await bot({ 'http://radio.example/boese': [302, { location: 'http://127.0.0.1:2333/' }] }, id => titel(id), async ({ M, it, ids }) => {
        const texte = new Set();
        for (const u of [...INTERN, 'http://radio.example/boese', 'http://youtube.com:8080/watch?v=1']) { texte.add(await fehler(M.H.play(it, { suche: u }))); texte.add(await fehler(M.dashPlay('G', '7', u))); }
        assert.deepStrictEqual(ids, []);
        assert.strictEqual(texte.size, 1, [...texte].join(' | ')); assert.match([...texte][0], /lässt sich nicht abspielen/);
    });
});

test('Musik: Lavalink bekommt die geprüfte Endadresse; bekannte Dienste unverändert', async () => {
    await bot({ 'http://radio.example/a': [302, { location: 'http://zwei.example/c.mp3' }], 'http://zwei.example/c.mp3': [200, {}, 'ID3'], 'https://www.youtube.com/redirect?q=x': [200, {}, '<html>'] }, id => titel(id, /youtu|soundcloud|bandcamp|twitch|vimeo/.test(id) ? 'youtube' : 'http'), async ({ M, ids, n }) => {
        await M._test.resolve('http://radio.example/a', '7'); assert.deepStrictEqual(ids.splice(0), ['http://zwei.example/c.mp3']);
        n.gefragt.length = 0;
        const dienste = ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1', 'https://youtu.be/dQw4w9WgXcQ', 'https://music.youtube.com/playlist?list=x', 'https://soundcloud.com/a/b', 'https://on.soundcloud.com/abc', 'https://band.bandcamp.com/track/x', 'https://www.twitch.tv/kanal', 'https://vimeo.com/123'];
        for (const u of dienste) await M._test.resolve(u, '7');
        assert.deepStrictEqual(ids.splice(0), dienste); assert.deepStrictEqual(n.gefragt, [], 'kein eigener Abruf nötig');
        for (const u of ['https://www.youtube.com/redirect?q=x', 'https://youtube.com.intern.example/', 'http://intern.example/youtube.com/']) await fehler(M._test.resolve(u, '7'));
        assert.deepStrictEqual(ids.filter(x => /intern/.test(x)), []); assert.deepStrictEqual(n.gefragt, ['https://www.youtube.com/redirect?q=x'], 'reine Weiterleitungs-Seite wird geprüft');
    });
});

test('Musik: Ergebnis von Lavalink mit interner Adresse wird verworfen; vor dem Abspielen neu geprüft', async () => {
    const seiten = { 'http://radio.example/liste': [200, {}, 'ID3'], 'http://zwei.example/1': [200, {}, 'ID3'], 'http://radio.example/2': [200, {}, 'ID3'] };
    await bot(seiten, id => (/liste/.test(id) ? titel('http://127.0.0.1:2333/geheim') : titel(id, 'http', id.slice(-1))), async ({ M, it, patches }) => {
        assert.match(await fehler(M.H.play(it, { suche: 'http://radio.example/liste' })), /lässt sich nicht abspielen/);
        await M.H.play(it, { suche: 'http://radio.example/2' }); await M.H.play(it, { suche: 'http://zwei.example/1' }); await M.H.play(it, { suche: 'http://radio.example/2' });
        const alt = DNS['zwei.example']; DNS['zwei.example'] = ['127.0.0.1'];
        try { await M._test.onLL({ op: 'event', type: 'TrackEndEvent', guildId: 'G', reason: 'finished' }); } finally { DNS['zwei.example'] = alt; }
        assert.deepStrictEqual(patches.filter(p => p.track).map(p => p.track.encoded), ['2', '2'], 'der umgezeigte Titel wird übersprungen');
        const r = DNS['radio.example']; DNS['radio.example'] = ['10.0.0.1']; patches.length = 0;
        try { await M._test.onLL({ op: 'ready', sessionId: 'S2', resumed: false }); } finally { DNS['radio.example'] = r; }
        assert.ok(!patches.some(p => p.track && p.track.encoded), 'auch nicht nach einem Neustart von Lavalink');
    });
});

test('Musik: Adresse von yt-dlp wird geprüft; Meldungen ohne Einzelheiten', async () => {
    const roh = 'Connect to 127.0.0.1:2333 failed: Connection refused';
    for (const antwort of [{ loadType: 'error', data: { message: roh } }, { status: 500, body: { message: roh } }])
        await bot({ 'http://radio.example/x': [200, {}, 'ID3'] }, () => antwort, async ({ M, it, logs }) => {
            for (const p of [() => M.H.play(it, { suche: 'http://radio.example/x' }), () => M.dashPlay('G', '7', 'https://youtu.be/x')]) { const m = await fehler(p()); assert.ok(m && !/127|2333|refused|HTTP \d/i.test(m), m); }
            assert.ok(logs.some(l => l.includes('Connection refused')), 'Einzelheiten stehen im Protokoll');
        });
    await bot({}, id => (id.startsWith('scsearch:') ? { loadType: 'empty', data: {} } : titel(id, 'youtube')), async ({ M, it, sent, ids }) => {
        await M.H.play(it, { suche: 'https://youtu.be/x' });
        await M._test.onLL({ op: 'event', type: 'TrackExceptionEvent', guildId: 'G', exception: { message: roh } });
        await M._test.onLL({ op: 'event', type: 'TrackEndEvent', guildId: 'G', reason: 'loadFailed' });
        const texte = JSON.stringify(sent); assert.match(texte, /Übersprungen/); assert.ok(!/refused|2333/.test(texte), texte); assert.ok(ids.length);
    });
});

test('Musik: yt-dlp liefert interne Adresse → nie an Lavalink', async () => {
    const M = music.create({ rest: async () => ({ id: '1' }), log: () => {}, store: new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-ps2-'))), botId: () => '42', url: 'http://127.0.0.1:1', password: 'pw', voice: () => {}, ytdlp: async () => ({ url: 'https://127.0.0.1/x' }) });
    const altF = global.fetch, gefragt = []; global.fetch = async u => { gefragt.push(decodeURIComponent(String(u))); return { ok: true, status: 200, json: async () => ({ loadType: 'empty', data: {} }) }; };
    try {
        M._test.setSid('S'); const s = M._test.st('G'); s.cur = { encoded: 'E', title: 't', author: 'a', uri: 'https://youtu.be/x', src: 'youtube' };
        await M._test.onLL({ op: 'event', type: 'TrackEndEvent', guildId: 'G', reason: 'loadFailed' }); clearTimeout(s.idle);
        assert.ok(gefragt.length && !gefragt.some(u => u.includes('identifier=https://127')), gefragt.join('\n'));
    } finally { global.fetch = altF; M.stop(); }
});
