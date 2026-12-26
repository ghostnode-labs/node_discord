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
    const n = netz({ 'http://radio.example:8000/live': [200, {}, 'ID3' + 'x'.repeat(80), 'endlos'], 'https://ich.example/a.mp3': [200, {}, 'ID3'] });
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

/** freie Links: Lavalink bekommt nur http://127.0.0.1:…/r/<Token> – hier zurück auf die geprüfte Endadresse übersetzt */
const hinter = (M, id) => { const m = /^http:\/\/127\.0\.0\.1:\d+\/r\/([0-9a-f]{64})$/.exec(id); if (!m) return id; const e = M._test.relay.info(m[1]); assert.ok(e, 'Weiterreichung bekannt'); return e.url; };
/** Bot ohne echtes Lavalink: fetch ist eine Attrappe */
async function bot(seiten, laden, f) {
    const alt = global.fetch, ids = [], logs = [], patches = []; const n = netz(seiten);
    global.fetch = async (u, o) => {
        const x = new URL(u), a = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j });
        if (x.pathname === '/v4/loadtracks') { const roh = x.searchParams.get('identifier'), id = hinter(M, roh); ids.push(id); if (/^https?:/.test(id) && !/youtu|soundcloud|bandcamp|twitch|vimeo/.test(id)) assert.notStrictEqual(roh, id, 'freie Links nie direkt'); const r = laden(id); return r.status ? a(r.body, r.status) : a(r); }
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

test('Musik: interne Angaben von Lavalink werden nie übernommen; vor dem Abspielen neu geprüft', async () => {
    const seiten = { 'http://radio.example/liste': [200, {}, 'ID3'], 'http://zwei.example/1': [200, {}, 'ID3'], 'http://radio.example/2': [200, {}, 'ID3'] };
    await bot(seiten, id => (/liste/.test(id) ? titel('http://127.0.0.1:2333/geheim') : titel(id, 'http', id.slice(-1))), async ({ M, it, patches }) => {
        const x = await M._test.resolve('http://radio.example/liste', '7', 'G');   // was Lavalink meldet, wird bei freien Links nie angezeigt
        assert.strictEqual(x.tracks[0].uri, 'http://radio.example/liste');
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
            for (const p of [() => M.H.play(it, { suche: 'http://radio.example/x' }), () => M.dashPlay('G', '7', 'https://youtu.be/dQw4w9WgXcQ')]) { const m = await fehler(p()); assert.ok(m && !/127|2333|refused|HTTP \d/i.test(m), m); }
            assert.ok(logs.some(l => l.includes('Connection refused')), 'Einzelheiten stehen im Protokoll');
        });
    await bot({}, id => (id.startsWith('scsearch:') ? { loadType: 'empty', data: {} } : titel(id, 'youtube')), async ({ M, it, sent, ids }) => {
        await M.H.play(it, { suche: 'https://youtu.be/dQw4w9WgXcQ' });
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

// ---------------- Listen, Zeit und Menge ----------------
const mitListe = (inhalt, mehr = {}, o = {}) => { const n = netz(Object.assign({ 'http://radio.example/l': [200, {}, inhalt] }, mehr)); return { n, p: () => netsafe.safeTarget('http://radio.example/l', Object.assign(n.o, o)) }; };

test('Listen: große und seltsame Inhalte kosten kaum Zeit', async () => {
    for (const x of ['#EXTM3U' + '\n'.repeat(64000), '#EXTM3U\n' + ' '.repeat(64000), '#EXTM3U' + '\r'.repeat(64000), '#EXTM3U\n#EXT-X-KEY:' + 'URI="'.repeat(12000), '[playlist]\nFile1' + ' '.repeat(60000)]) {
        const t = process.cpuUsage().user; await assert.rejects(mitListe(x).p()); assert.ok(process.cpuUsage(undefined).user - t < 300000, 'unter 0,3 s Rechenzeit: ' + JSON.stringify(x.slice(0, 20)));
    }
    // in vielen kleinen Stücken: der Anfang wird nur einmal bewertet und nach 16 KB ist Schluss
    let stuecke = 0; const transport = { request(u, o, cb) { const req = new EventEmitter(); req.destroy = () => { req.weg = true; }; req.end = () => setImmediate(() => { const res = new EventEmitter(); res.statusCode = 200; res.headers = {}; cb(res); for (let i = 0; i < 65536 && !req.weg; i++) { stuecke++; res.emit('data', Buffer.from(i < 7 ? '#EXTM3U'[i] : '\n')); } if (!req.weg) res.emit('end'); }); return req; } };
    await assert.rejects(netsafe.safeTarget('http://radio.example/l', { resolver, transport, ownIps: new Set() })); assert.ok(stuecke < 17000, String(stuecke));
});

test('Zeitlimit gilt für alles zusammen, auch wenn die Namensauflösung hängt', async () => {
    let t = Date.now(); await assert.rejects(netsafe.safeTarget('http://radio.example/', { resolver: () => {}, timeout: 200 }), /Zeit/); assert.ok(Date.now() - t < 1500);
    t = Date.now(); await assert.rejects(netsafe.checkTarget('http://radio.example/', { resolver: () => {}, timeout: 200 }), /Zeit/); assert.ok(Date.now() - t < 1500);
    const langsam = (h, cb) => setTimeout(() => cb(null, [{ address: '93.184.216.34', family: 4 }]), 90); const { n } = mitListe('#EXTM3U\n#EXT-X-VERSION:3\n' + Array.from({ length: 9 }, (_, i) => 'http://h' + i + '.example/a').join('\n') + '\n');
    t = Date.now(); await assert.rejects(netsafe.safeTarget('http://radio.example/l', Object.assign(n.o, { resolver: langsam, timeout: 300 })), /Zeit/); assert.ok(Date.now() - t < 700, String(Date.now() - t));
});

test('Listen: höchstens 10 verschiedene Hosts, vollständig lesbar', async () => {
    let fragen = 0; const alle = (h, cb) => { fragen++; cb(null, [{ address: '93.184.216.34', family: 4 }]); };
    const hls = k => '#EXTM3U\n#EXT-X-VERSION:3\n' + Array.from({ length: k }, (_, i) => 'http://h' + i + '.example/a').join('\n') + '\n';
    await assert.rejects(mitListe(hls(11), {}, { resolver: alle }).p()); assert.ok(fragen < 5, 'vor der Auflösung abgelehnt'); await mitListe(hls(10), {}, { resolver: alle }).p();
    await assert.rejects(mitListe('#EXTM3U\n#EXT-X-VERSION:3\n' + '1.ts\n'.repeat(300)).p(), 'zu lang'); await mitListe('#EXTM3U\n#EXT-X-VERSION:3\n' + '1.ts\n'.repeat(100)).p();
});

test('Listen: icy:// wie http://, ohne brauchbare Adresse abgelehnt', async () => {
    for (const x of ['icy://127.0.0.1:2333/version\nxxxxxxxxxxxxxxxxxxxxxxx', '#EXTM3U\nicy://127.0.0.1:2333/version\n', '[playlist]\nFile1=icy://10.0.0.1/\n', '[Xlaylist]\nFile1=http://127.0.0.1/\n', '#EXTM3U\n//127.0.0.1/x\n', '#EXTM3U\n#nur ein Kommentar\n', '[playlist]\nTitle1=x\n', '#EXTM3U\nfile:///etc/passwd\n', "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI='http://127.0.0.1/k'\n1.ts\n"]) await assert.rejects(mitListe(x).p(), x);
    const ziel = { 'http://zwei.example:8000/live': [200, {}, 'ID3' + 'x'.repeat(80), 'endlos'], 'http://radio.example/s.mp3': [200, {}, 'ID3'] };
    assert.strictEqual(await mitListe('#EXTM3U\nicy://zwei.example:8000/live\n', ziel).p(), 'http://zwei.example:8000/live');
    assert.strictEqual(await mitListe('#EXTM3U\n#EXTINF:-1,Radio\ns.mp3\n', ziel).p(), 'http://radio.example/s.mp3');
});

test('HLS: Hauptliste mit relativer Unterliste wird mitgeprüft', async () => {
    const haupt = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nsub/a.m3u8\n', sub = 'http://radio.example/sub/a.m3u8';
    assert.strictEqual(await mitListe(haupt, { [sub]: [200, {}, '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:5,\n1.ts\n'] }).p(), 'http://radio.example/l');
    for (const [k, v] of Object.entries({ 'interner Eintrag': [200, {}, '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:5,\nhttp://127.0.0.1/1.ts\n'], 'nur EXTINF': [200, {}, '#EXTM3U\n#EXTINF:5,\nhttp://10.0.0.1/1.ts\n'], Weiterleitung: [302, { location: 'http://127.0.0.1/' }], 'noch eine Hauptliste': [200, {}, haupt], fehlt: [404, {}, ''] })) await assert.rejects(mitListe(haupt, { [sub]: v }).p(), k);
});

test('Musik: nur bekannte Pfade der Dienste ohne Prüfung, Lavalink bekommt die normalisierte Adresse', async () => {
    const seiten = {}; for (const u of ['https://www.youtube.com/', 'https://www.youtube.com/watch', 'https://www.youtube.com//redirect?q=x', 'https://www.youtube.com/signin?next=x']) seiten[u] = [200, {}, '<html>' + 'x'.repeat(50)];
    await bot(seiten, id => titel(id, 'youtube'), async ({ M, ids, n }) => {
        for (const u of Object.keys(seiten)) await M._test.resolve(u, '7', 'G'); assert.deepStrictEqual(n.gefragt, Object.keys(seiten)); n.gefragt.length = ids.length = 0;
        await M._test.resolve('HTTPS://WWW.YouTube.com/a/../watch?v=dQw4w9WgXcQ', '7', 'G'); assert.deepStrictEqual(ids, ['https://www.youtube.com/watch?v=dQw4w9WgXcQ']); assert.deepStrictEqual(n.gefragt, []);
        for (const u of ['https://soundcloud.com/a/sets/b', 'https://m.soundcloud.com/a/b?si=1', 'https://bandcamp.com/album/x', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/playlist?list=PLabc']) await M._test.resolve(u, '7', 'G'); assert.deepStrictEqual(n.gefragt, []);
    });
});

const pause = ms => new Promise(r => setTimeout(r, ms));
/** Bot mit steuerbarer Prüfung: N.warte (ms), N.fehler (Liste von Fehlern, dann ok) */
async function botN(f) {
    const N = { warte: 0, fehler: [], offen: 0, hoch: 0 }, patches = [], sent = [], alt = global.fetch; let M;
    global.fetch = async (u, o) => { const x = new URL(u); if (x.pathname === '/v4/loadtracks') { const id = hinter(M, x.searchParams.get('identifier')); return { ok: true, status: 200, json: async () => titel(id, /youtu/.test(id) ? 'youtube' : 'http', id.slice(-1)) }; } if (o.method === 'PATCH') patches.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({}) }; };
    const check = async () => { await pause(N.warte); const e = N.fehler.shift(); if (e) throw e; };
    const target = async u => { N.offen++; N.hoch = Math.max(N.hoch, N.offen); try { await pause(N.warte); return u; } finally { N.offen--; } };
    M = music.create({ rest: async (m, r, b) => { sent.push(b); return { id: '1' }; }, log: () => {}, store: new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-pn-'))), botId: () => '42', url: 'http://127.0.0.1:1', password: 'pw', netsafe: { target, check },
        voice: (g, ch) => { if (ch) setImmediate(() => { M.onVoiceState({ guild_id: g, user_id: '42', channel_id: ch, session_id: 's' }); M.onVoiceServer({ guild_id: g, token: 't', endpoint: 'e' }); }); } });
    M._test.setSid('S'); const it = (uid = '7', g = 'G') => ({ guild_id: g, channel_id: 'T', member: { user: { id: uid }, roles: [], permissions: '8' } });
    for (const g of ['G', 'H', 'I']) M.onGuild({ id: g, voice_states: Array.from({ length: 9 }, (_, i) => ({ user_id: String(i), channel_id: 'V' })) });
    try { await f({ M, it, N, patches, sent }); } finally { M.stop(); for (const g of ['G', 'H', 'I']) { const s = M._test.st(g); clearTimeout(s.idle); clearTimeout(s.alone); } global.fetch = alt; }
}
const tracks = p => p.filter(x => x.track && x.track.encoded).map(x => x.track.encoded);

test('Musik: höchstens 1 Prüfung je Person, 2 je Server, 4 insgesamt', async () => {
    await botN(async ({ M, N }) => {
        N.warte = 60; const los = (uid, g) => M._test.resolve('http://radio.example/1', uid, g).then(() => 'ok', e => e.message);
        const r = await Promise.all([los('1', 'G'), los('1', 'H'), los('2', 'G'), los('3', 'G'), los('4', 'H'), los('5', 'H'), los('6', 'I')]);
        assert.deepStrictEqual(r.map(x => x === 'ok'), [true, false, true, false, true, true, false]); assert.match(r[1], /gleich nochmal/); assert.strictEqual(N.hoch, 4);
        assert.strictEqual(await los('1', 'G'), 'ok', 'danach wieder frei');
    });
});

test('Musik: Stopp, Verlassen und Überspringen während der Prüfung', async () => {
    await botN(async ({ M, it, N, patches }) => {
        await M.H.play(it(), { suche: 'http://radio.example/1' }); await M.H.play(it(), { suche: 'http://radio.example/2' }); await M.H.play(it(), { suche: 'http://radio.example/3' }); patches.length = 0; N.warte = 60;
        const a = M.H.musik(it(), {}, null, 'skip'); await pause(10); const b = M.H.musik(it(), {}, null, 'skip'); await a; await b; await pause(90); assert.deepStrictEqual(tracks(patches), ['3'], 'nur der letzte Titel wird gestartet');
        await M._test.onLL({ op: 'event', type: 'x', guildId: 'G' }); N.warte = 0; await M.H.play(it(), { suche: 'http://radio.example/4' }); patches.length = 0; N.warte = 60;
        const c = M.H.musik(it(), {}, null, 'skip'); await pause(10); await M.H.musik(it(), {}, null, 'verlassen'); await c.catch(() => {}); await pause(90); assert.deepStrictEqual(tracks(patches), [], 'nach dem Verlassen startet nichts mehr');
    });
});

test('Musik: Wiederherstellen übergibt zuerst die Sprachverbindung und beachtet Stopp', async () => {
    const zu = () => Object.assign(new Error('zu'), { blocked: true });
    await botN(async ({ M, it, N, patches }) => {
        await M.H.play(it(), { suche: 'http://radio.example/1' }); M._test.st('G').queue.push({ encoded: 'YT', src: 'youtube', title: 'y', uri: 'https://youtu.be/x' }); patches.length = 0; N.fehler = [zu()];
        await M._test.onLL({ op: 'ready', sessionId: 'S2', resumed: false }); const v = patches.findIndex(p => p.voice), t = patches.findIndex(p => p.track && p.track.encoded === 'YT'); assert.ok(v >= 0 && t > v, JSON.stringify(patches));
    });
    await botN(async ({ M, it, N, patches }) => {
        await M.H.play(it(), { suche: 'http://radio.example/1' }); patches.length = 0; N.warte = 60; const p = M._test.onLL({ op: 'ready', sessionId: 'S2', resumed: false }); await pause(20); await M.H.musik(it(), {}, null, 'verlassen'); await p; assert.deepStrictEqual(tracks(patches), []);
    });
});

test('Musik: übersprungener Titel wird gemeldet; bei gestörter Namensauflösung ein zweiter Versuch', async () => {
    await botN(async ({ M, it, N, patches, sent }) => {
        await M.H.play(it(), { suche: 'http://radio.example/1' }); await M.H.play(it(), { suche: 'http://radio.example/2' }); await M.H.play(it(), { suche: 'http://radio.example/3' }); await M.H.play(it(), { suche: 'http://radio.example/4' });
        patches.length = sent.length = 0; N.fehler = [new Error('EAI_AGAIN')]; await M._test.onLL({ op: 'event', type: 'TrackEndEvent', guildId: 'G', reason: 'finished' }); assert.deepStrictEqual(tracks(patches), ['2'], 'zweiter Versuch klappt'); assert.ok(!/Übersprungen/.test(JSON.stringify(sent)));
        patches.length = 0; N.fehler = [Object.assign(new Error('10.0.0.1 intern'), { blocked: true })]; await M._test.onLL({ op: 'event', type: 'TrackEndEvent', guildId: 'G', reason: 'finished' });
        assert.deepStrictEqual(tracks(patches), ['4'], 'gesperrt: ohne zweiten Versuch weiter'); const m = JSON.stringify(sent); assert.match(m, /Übersprungen: \*\*Titel 3\*\*/); assert.ok(!/10\.0|intern/.test(m));
    });
});

// ---------------- Namensauflösung über einen eigenen Resolver ----------------
const dgram = require('node:dgram');
/** Kleiner Nameserver auf 127.0.0.1: answer(typ) → { rcode, ip } oder null (keine Antwort) */
async function nameserver(answer) {
    const s = dgram.createSocket('udp4');
    s.on('message', (q, from) => {
        let i = 12; while (q[i]) i += q[i] + 1;
        const a = answer(q.readUInt16BE(i + 1)); if (!a) return;
        const h = Buffer.from([q[0], q[1], 0x81, 0x80 | (a.rcode || 0), 0, 1, 0, a.ip ? 1 : 0, 0, 0, 0, 0]);
        const rr = a.ip ? Buffer.concat([Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 5, 0, 4]), Buffer.from(a.ip.split('.').map(Number))]) : Buffer.alloc(0);
        s.send(Buffer.concat([h, q.subarray(12, i + 5), rr]), from.port, from.address);
    });
    await new Promise(r => s.bind(0, '127.0.0.1', r));
    return { resolver: netsafe.dnsResolver(['127.0.0.1:' + s.address().port]), close: () => new Promise(r => s.close(r)) };
}
const target = (u, r) => netsafe.checkTarget(u, { resolver: r, ownIps: new Set() });

test('Auflösung: A ohne AAAA geht, interne Adresse und unklare Antwort nicht', async () => {
    let n = await nameserver(t => (t === 1 ? { ip: '93.184.216.34' } : {}));
    assert.equal((await target('http://radio.example/', n.resolver)).hostname, 'radio.example'); await n.close();
    n = await nameserver(t => (t === 1 ? { ip: '10.0.0.5' } : {}));
    await assert.rejects(target('http://radio.example/', n.resolver), /interne/); await n.close();
    n = await nameserver(() => ({ rcode: 3 }));
    await assert.rejects(target('http://radio.example/', n.resolver), /nicht auflösbar/); await n.close();
    n = await nameserver(t => (t === 1 ? { ip: '93.184.216.34' } : { rcode: 2 }));
    await assert.rejects(target('http://radio.example/', n.resolver)); await n.close();
});
test('Auflösung: hängende Namen bremsen dns.lookup nicht', async () => {
    const n = await nameserver(() => null), t0 = Date.now();
    const hang = Array.from({ length: 12 }, (_, i) => target('http://h' + i + '.example/', n.resolver).then(() => 'ok', () => 'nein'));
    await new Promise(r => setTimeout(r, 50));
    const t1 = Date.now(); await require('node:dns').promises.lookup('localhost');
    assert.ok(Date.now() - t1 < 500, 'dns.lookup wartet');
    assert.deepEqual([...new Set(await Promise.all(hang))], ['nein']);
    assert.ok(Date.now() - t0 < 6000); await n.close();
});
