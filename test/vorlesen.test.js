'use strict';
/* Vorlese-Übersetzer: nur Attrappen (Lavalink, LibreTranslate, Sprach-Dienst, Discord-REST) auf 127.0.0.1. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { Store } = require('../store');
const music = require('../music');
const vorlesen = require('../vorlesen');
const features = require('../features');

const wait = (fn, ms = 4000) => new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { const v = fn(); if (v) { clearInterval(i); res(v); } else if (Date.now() - t0 > ms) { clearInterval(i); rej(new Error('Zeitüberschreitung')); } }, 5); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + srv.address().port)));
const body = q => new Promise(r => { let b = ''; q.on('data', c => { b += c; }); q.on('end', () => r(b)); });
const sendJson = (s, o, code = 200) => { s.writeHead(code, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(o)); };
const wav = () => { const b = Buffer.alloc(2044); b.write('RIFF', 0); b.write('WAVE', 8); return b; };

/** Lavalink-Attrappe: REST + WebSocket; merkt sich Aufrufe und holt geladene Ansage-Adressen wirklich ab */
function fakeLavalink() {
    const calls = [], socks = [], fetched = [];
    const L = { calls, fetched, auto: true, hold: null };
    const srv = http.createServer(async (q, s) => {
        const b = await body(q), json = b ? JSON.parse(b) : null;
        calls.push([q.method, q.url, json]);
        const u = new URL(q.url, 'http://x');
        if (u.pathname === '/v4/loadtracks') {
            const id = u.searchParams.get('identifier');
            if (L.loadDelay) await sleep(L.loadDelay(id));
            if (id.startsWith('http://127.0.0.1:')) {
                try {
                const r = await fetch(id);
                const part = await fetch(id, { headers: { Range: 'bytes=0-3' } });
                fetched.push({ url: id, status: r.status, type: r.headers.get('content-type'), size: (await r.arrayBuffer()).byteLength, range: [part.status, Buffer.from(await part.arrayBuffer()).toString()] });
                } catch (e) { return sendJson(s, { loadType: 'error', data: {} }); }   // Test schon zu Ende
                return sendJson(s, { loadType: 'track', data: { encoded: 'TTS:' + fetched.length, info: { title: 'wav', author: '', length: 1000, uri: id, isSeekable: true, isStream: false, sourceName: 'http' } } });
            }
            return sendJson(s, { loadType: 'search', data: [{ encoded: 'SONG', info: { title: 'Lied', author: 'A', length: 180000, uri: 'https://yt/1', isSeekable: true, isStream: false, sourceName: L.src || 'youtube' } }] });
        }
        if (q.method === 'DELETE') { s.writeHead(204); return s.end(); }
        sendJson(s, {});
        const ud = json && json.track && json.track.userData;
        if (ud && ud.gnTts) {
            const end = (reason = 'finished') => L.push({ op: 'event', type: 'TrackEndEvent', guildId: 'G', reason, track: { encoded: json.track.encoded, userData: ud } });
            if (L.auto) setTimeout(end, 15); else L.hold = end;
        }
    });
    srv.on('upgrade', (q, so) => {
        const acc = crypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        so.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
        so.on('error', () => {}); so.on('data', () => {});
        socks.push(so);
        L.push({ op: 'ready', resumed: false, sessionId: 'S1' });
    });
    L.push = o => {
        const p = Buffer.from(JSON.stringify(o)), h = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
        for (const so of socks) so.write(Buffer.concat([h, p]));
    };
    L.patches = () => calls.filter(c => c[0] === 'PATCH' && c[1].startsWith('/v4/sessions/S1/players/G')).map(c => c[2]);
    L.srv = srv;
    L.close = () => { for (const so of socks) so.destroy(); srv.closeAllConnections(); srv.close(); };
    return L;
}

/** LibreTranslate- und Sprach-Dienst-Attrappe */
function fakeServices() {
    const S = { translated: [], spoken: [], fail: '', delay: 0 };
    S.srv = http.createServer(async (q, s) => {
        const b = await body(q), json = b ? JSON.parse(b) : null;
        if (q.url === '/languages') return sendJson(s, ['de', 'en', 'fr', 'ja'].map(code => ({ code })));
        if (q.url === '/stimmen') return q.headers['x-api-key'] === 'tk' ? sendJson(s, { sprachen: ['de', 'en', 'fr'] }) : sendJson(s, {}, 403);
        if (q.url === '/translate') {
            assert.strictEqual(json.api_key, 'lk');
            if (S.delay) await sleep(S.delay);
            if (S.fail === 'translate') return sendJson(s, { error: 'GEHEIM ' + json.q }, 500);
            S.translated.push(json); return sendJson(s, { translatedText: '[' + json.target + '] ' + json.q });
        }
        if (q.url === '/sprechen') {
            assert.strictEqual(q.headers['x-api-key'], 'tk');
            if (S.fail === 'speak') return sendJson(s, { error: json.text }, 500);
            S.spoken.push(json); s.writeHead(200, { 'Content-Type': 'audio/wav' }); return s.end(wav());
        }
        sendJson(s, {}, 404);
    });
    S.close = () => { S.srv.closeAllConnections(); S.srv.close(); };
    return S;
}

async function setup(opts = {}) {
    const L = fakeLavalink(), S = fakeServices();
    const llUrl = await listen(L.srv), svc = await listen(S.srv);
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-vl-')));
    const logs = [], voice = [], sent = [];
    const channels = { T: { type: 0 }, T2: { type: 0 }, N: { type: 0, nsfw: true }, V: { type: 2 }, W: { type: 2 }, X: { type: 2, nsfw: true }, B: { type: 13 }, TH: { type: 11, parent_id: 'N' } };
    const members = { 7: {}, 8: {}, 9: {} };
    const rest = async (m, route) => {
        sent.push([m, route]);
        let x = /^\/channels\/(\w+)$/.exec(route);
        if (x && m === 'GET') { if (!channels[x[1]]) throw Object.assign(new Error('?'), { status: 404 }); return Object.assign({ id: x[1] }, channels[x[1]]); }
        x = /^\/guilds\/G\/members\/(\d+)$/.exec(route);
        if (x) { if (!members[x[1]]) throw Object.assign(new Error('?'), { status: 404 }); return members[x[1]]; }
        return { id: m === 'POST' && route === '/channels/V/messages' ? '5000' : 'm' + sent.length };
    };
    const log = (...a) => logs.push(a.join(' '));
    let T;
    const M = music.create({ rest, log, store, botId: () => '42', url: llUrl, password: 'pw', netsafe: opts.netsafe, voice: (gid, ch) => {
        voice.push([gid, ch]);
        setTimeout(() => {
            const v = { guild_id: gid, user_id: '42', channel_id: ch, session_id: 'sess' };
            M.onVoiceState(v); T.onVoiceState(v);
            if (ch) M.onVoiceServer({ guild_id: gid, token: 'tok', endpoint: 'ep.discord.media' });
        }, 5);
    } });
    const F = features.create({ rest, log, store, botId: () => '42' });
    T = vorlesen.create(Object.assign({ rest, log, store, music: M, botId: () => '42', contentIntent: () => true, automodWhy: F.automodWhy,
        translateUrl: svc, translateKey: 'lk', ttsUrl: svc, ttsKey: 'tk' }, opts));
    F.hooks.allowed = m => T.onMessage(m);
    M.connect();
    await wait(() => M.health().online);
    const state = (uid, ch, extra = {}) => { const v = Object.assign({ guild_id: 'G', user_id: uid, channel_id: ch }, extra); M.onVoiceState(v); T.onVoiceState(v); };
    const guildData = { id: 'G', voice_states: [{ user_id: '7', channel_id: 'V' }, { user_id: '8', channel_id: 'V' }, { user_id: '9', channel_id: 'W' }] };
    M.onGuild(guildData); T.onGuild(guildData);
    const it = (uid, extra = {}) => ({ guild_id: 'G', channel_id: 'T', member: Object.assign({ user: { id: uid, username: 'u' + uid }, roles: [], permissions: String(1n << 11n) }, extra) });
    let no = 0;
    const msg = (uid, content, extra = {}) => Object.assign({ id: 'msg' + (++no), guild_id: 'G', channel_id: 'T', content, type: 0, author: { id: uid, username: 'user' + uid }, member: { nick: uid === '7' ? 'Anna 🌸' : 'Ben', roles: [] } }, extra);
    const on = () => T.saveSettings('G', { on: true, channels: ['T'] }, ['T', 'T2']);
    const close = () => { T.stop(); M.stop(); L.close(); S.close(); };
    return { L, S, M, T, F, store, logs, voice, sent, channels, members, state, it, msg, on, close };
}
const fails = async (p, re) => { const r = await p; assert.ok(/^⚠ /.test(r.content), JSON.stringify(r)); assert.match(r.content, re); };
const ask = (h, uid, sprachen, extra) => h.T.H.ttts(h.it(uid, extra), { sprachen });

test('Vorlesen: Text säubern – Links, Erwähnungen, Emojis, Code, Spoiler, Wiederholungen, Länge', () => {
    const s = (t, o) => vorlesen.sanitize(t, o).text;
    assert.strictEqual(s('schau https://example.org/a?b=c und www.x.de'), 'schau Link und Link');
    assert.strictEqual(s('[hier klicken](https://example.org)'), 'hier klicken');
    assert.strictEqual(s('Hi <@7>, <@!8> <@&3> <#4>', { names: new Map([['7', 'Anna']]) }), 'Hi Anna, jemand eine Rolle ein Kanal');
    assert.strictEqual(s('Hi <@5>', { lang: 'en' }), 'Hi someone');
    assert.strictEqual(s('super <:party_cat:123> <a:wow:5> 🎉👩‍👩‍👧 <t:123:R>'), 'super party cat wow');
    assert.strictEqual(s('a ```js\ngeheim\n``` b ||spoiler|| c `code` d ```offen'), 'a b c code d');
    assert.strictEqual(s('jaaaaaaaaaa!!!!!!!!'), 'jaaa!!!');
    assert.strictEqual(s('ha ha ha ha ha ha ha'), 'ha ha ha');
    assert.strictEqual(s('x\u0000\u200B\u202Ey **fett** _kursiv_\n> Zitat'), 'x y fett kursiv Zitat');
    assert.strictEqual(s('🎉 !!! ... ||nur spoiler||'), '');
    const long = vorlesen.sanitize('wort '.repeat(1) + Array.from({ length: 200 }, (_, i) => 'w' + i).join(' '));
    assert.ok(long.cut && Array.from(long.text).length <= 300);
    assert.strictEqual(vorlesen.cleanName('✨🌸✨', 'jemand'), 'jemand');
    assert.strictEqual(vorlesen.cleanName('Anna | ★ <@1>', 'x'), 'Anna 1');
    assert.deepStrictEqual(vorlesen.parsePair(' DE-en '), { from: 'de', to: 'en' });
    for (const bad of ['de', 'deu-en', 'de_en', '../..', '']) assert.strictEqual(vorlesen.parsePair(bad), null);
});

test('Vorlesen: Befehl – Schalter, Sprachkanal Pflicht, Paare, Autovervollständigung, fehlende Dienste', async () => {
    const h = await setup();
    try {
        await fails(ask(h, '7', 'de-en'), /ausgeschaltet/);
        assert.throws(() => h.T.saveSettings('G', { on: true }, ['T']), /mindestens einen Textkanal/);
        assert.throws(() => h.T.saveSettings('G', { channels: ['N'] }, ['T']), /altersbeschränkt/);
        assert.strictEqual(h.store.get('G').tts.on, false, 'Standard aus');
        h.on();
        await fails(ask(h, '99', 'de-en'), /Tritt erst einem Sprachkanal bei/);
        await fails(ask(h, '7', 'de-xx'), /Sprachpaar gibt es hier nicht.*de-en/);
        await fails(ask(h, '7', 'de-ja'), /Sprachpaar/);   // keine Stimme
        h.state('7', 'X'); await fails(ask(h, '7', 'de-en'), /altersbeschränkt/);
        h.state('7', 'B'); await fails(ask(h, '7', 'de-en'), /Bühne/);
        h.state('7', 'V', { mute: true }); await fails(ask(h, '7', 'de-en'), /stummgeschaltet/);
        h.state('7', 'V');
        await fails(ask(h, '7', 'de-en', { communication_disabled_until: new Date(Date.now() + 60000).toISOString() }), /stummgeschaltet/);
        const auto = async q => (await h.T.autocomplete({ guild_id: 'G', data: { name: 'ttts', options: [{ name: 'sprachen', value: q, focused: true }] } })).map(x => x.value);
        assert.deepStrictEqual((await auto('')).slice(0, 7), ['aus', 'status', 'skip', 'stopp', 'de-en', 'en-de', 'de-de']);
        assert.ok((await auto('fr')).includes('fr-de') && !(await auto('')).some(v => v.includes('ja-en') || v.endsWith('-ja')));
        h.T.saveSettings('G', { langs: ['de', 'en'] }, ['T']);
        assert.ok(!(await auto('fr')).length, 'Sprachen-Auswahl des Servers');
        h.T.saveSettings('G', { langs: [] }, ['T']);
        const r = await ask(h, '7', 'de-en');
        assert.match(r.content, /an: \*\*Deutsch → Englisch\*\* in <#V>/);
        assert.match(r.content, /auf dem GhostNode-Server übersetzt und vorgelesen, nichts wird gespeichert/);
        assert.deepStrictEqual(h.voice[0], ['G', 'V']);
        // anderer Sprachkanal, während der Bot beschäftigt ist
        await fails(ask(h, '9', 'de-en'), /Ich bin gerade in <#V>/);
        assert.match((await ask(h, '7', 'status')).embeds[0].description, /Du: Deutsch → Englisch/);
        assert.match((await ask(h, '7', 'aus')).content, /für dich aus/);
        await wait(() => h.voice.some(v => v[1] === null));   // niemand mehr aktiv → Bot geht
    } finally { h.close(); }
    for (const [opts, re] of [[{ ttsUrl: '' }, /ghostnode tts install/], [{ translateKey: '' }, /ghostnode translate install.*de-de|en-en/]]) {
        const x = await setup(opts);
        try {
            x.on();
            await fails(ask(x, '7', 'de-en'), re);
            if (!opts.ttsUrl && opts.ttsUrl !== '') assert.match((await ask(x, '7', 'de-de')).content, /an: \*\*Deutsch \(ohne Übersetzung\)/);
        } finally { x.close(); }
    }
    const off = vorlesen.create({ rest: async () => ({}), log: () => {}, store: h.store, music: { enabled: () => false, hooks: {} }, botId: () => '42' });
    await fails(off.H.ttts({ guild_id: 'G', member: { user: { id: '7' } } }, { sprachen: 'de-de' }), /Lavalink/);
});

test('Vorlesen: Nachricht → übersetzt, gesprochen, über 127.0.0.1 abgespielt; Name nur beim Wechsel; Adresse verfällt', async () => {
    const h = await setup();
    try {
        h.on(); await ask(h, '7', 'de-en'); await ask(h, '8', 'de-de');
        await h.F.onMessage(h.msg('7', 'Hallo <@8> schau https://x.de', { mentions: [{ id: '8', username: 'ben', member: { nick: 'Ben' } }] }));
        await wait(() => h.L.fetched.length === 1);
        await wait(() => h.L.patches().some(p => p.track && p.track.userData && p.track.userData.gnTts));
        assert.deepStrictEqual([h.S.translated[0].q, h.S.translated[0].source, h.S.translated[0].target], ['Hallo Ben schau Link', 'de', 'en']);
        assert.deepStrictEqual(h.S.spoken[0], { lang: 'en', text: 'Anna says: [en] Hallo Ben schau Link' });
        const f = h.L.fetched[0];
        assert.match(f.url, /^http:\/\/127\.0\.0\.1:\d+\/v\/[0-9a-f]{64}\.wav$/);
        assert.deepStrictEqual([f.status, f.type, f.size, f.range], [200, 'audio/wav', 2044, [206, 'RIFF']]);
        await h.F.onMessage(h.msg('7', 'noch was'));
        await wait(() => h.S.spoken.length === 2);
        assert.strictEqual(h.S.spoken[1].text, '[en] noch was', 'gleiche Person: kein Name');
        await h.F.onMessage(h.msg('8', 'ohne Übersetzung'));
        await wait(() => h.S.spoken.length === 3);
        assert.deepStrictEqual(h.S.spoken[2], { lang: 'de', text: 'Ben sagt: ohne Übersetzung' });
        assert.strictEqual(h.S.translated.length, 2);
        await h.F.onMessage(h.msg('8', 'a'.repeat(100) + ' ' + Array.from({ length: 80 }, (_, i) => 'b' + i).join(' ')));
        await wait(() => h.S.spoken.length === 4);
        assert.match(h.S.spoken[3].text, /… gekürzt\.$/);
        await wait(() => h.T._test.audio.size === 0);
        assert.strictEqual((await fetch(f.url).catch(() => ({ status: 0 }))).status, 404, 'nach dem Abspielen weg');
        // Verlassen des Sprachkanals schaltet aus; ohne aktive Personen geht der Bot
        h.state('7', 'W');
        assert.strictEqual(h.T._test.guild('G').people.has('7'), false);
        h.state('8', null);
        await wait(() => h.voice.some(v => v[1] === null));
        await h.F.onMessage(h.msg('7', 'nach dem Verlassen'));
        await sleep(40);
        assert.strictEqual(h.S.spoken.length, 4);
    } finally { h.close(); }
});

test('Vorlesen: Schutzregeln – Bots, Webhooks, Kanäle, Altersbeschränkung, stumm, Timeout, gebannt, AutoMod, gelöscht, bearbeitet', async () => {
    const h = await setup();
    try {
        h.on(); h.T.saveSettings('G', { channels: ['T', 'TH'], voicechat: true }, ['T', 'TH']);
        await ask(h, '7', 'de-de');
        const none = async (m, extra) => { const n = h.S.spoken.length; await h.F.onMessage(m); if (extra) extra(); await sleep(60); assert.strictEqual(h.S.spoken.length, n, JSON.stringify(m)); };
        await none(h.msg('7', 'x1', { author: { id: '7', bot: true } }));
        await none(h.msg('7', 'x2', { webhook_id: '1' }));
        await none(h.msg('7', 'x3', { type: 6 }));
        await none(h.msg('7', 'x4', { channel_id: 'T2' }));              // nicht freigegeben
        await none(h.msg('7', 'x5', { channel_id: 'TH' }));              // Thread eines altersbeschränkten Kanals
        await none(h.msg('7', 'x6', { member: { communication_disabled_until: new Date(Date.now() + 60000).toISOString() } }));
        await none(h.msg('8', 'x7'));                                    // hat es nicht eingeschaltet
        h.store.get('G').cfg.automod.words = ['verboten'];
        await none(h.msg('7', 'das ist verboten'));
        await none(h.msg('7', '🎉🎉'));
        h.state('7', 'V', { mute: true }); await none(h.msg('7', 'x8')); h.state('7', 'V');
        h.members['7'] = { communication_disabled_until: new Date(Date.now() + 60000).toISOString() }; await none(h.msg('7', 'x9'));
        delete h.members['7']; await none(h.msg('7', 'x10')); h.members['7'] = {};
        // gelöscht bzw. bearbeitet, während übersetzt wird
        const frisch = () => { const g = h.T._test.guild('G'); g.userTimes.clear(); g.times = []; };
        frisch();
        h.T.saveSettings('G', {}, []); await ask(h, '7', 'de-en');
        h.S.delay = 60;
        const del = h.msg('7', 'weg damit'); await none(del, () => h.T.onDelete({ guild_id: 'G', id: del.id }));
        const bulk = h.msg('7', 'weg damit 2'); await none(bulk, () => h.T.onDelete({ guild_id: 'G', ids: [bulk.id] }));
        const ed = h.msg('7', 'alt'); await none(ed, () => h.T.onUpdate({ guild_id: 'G', id: ed.id, content: 'neu' }));
        const early = h.msg('7', 'schon gelöscht'); h.T.onDelete({ guild_id: 'G', id: early.id }); await none(early);
        h.S.delay = 0; frisch();
        // Text-Chat des Sprachkanals nur mit der Option
        await h.F.onMessage(h.msg('7', 'im Sprachchat', { channel_id: 'V' }));
        await wait(() => h.S.spoken.length === 1);
        // Sprachkanal bzw. Textkanal inzwischen altersbeschränkt: nichts (neuer Bot, damit nichts zwischengespeichert ist)
        const x = await setup();
        try {
            x.on(); await ask(x, '7', 'de-de');
            x.channels.T.nsfw = true;
            await x.F.onMessage(x.msg('7', 'nicht hier'));
            await sleep(60);
            assert.strictEqual(x.S.spoken.length, 0);
        } finally { x.close(); }
    } finally { h.close(); }
});

test('Vorlesen: Takt, Warteschlange, Überspringen und Stopp', async () => {
    const h = await setup();
    try {
        h.on(); await ask(h, '7', 'de-de'); await ask(h, '8', 'de-de');
        h.L.auto = false;
        for (let i = 0; i < 8; i++) await h.F.onMessage(h.msg('7', 'nachricht ' + i));
        const g = h.T._test.guild('G');
        await wait(() => h.L.hold);
        assert.strictEqual(g.queue.length + 1, 3, 'höchstens 3 je Person');
        await fails(h.T.H.vorlesen(h.it('7'), { text: 'noch eins', sprachen: 'de-de' }), /warten schon 3/);
        assert.match((await ask(h, '8', 'skip')).content, /nur deine eigene/);
        let n = h.S.spoken.length; h.L.hold = null;
        assert.match((await ask(h, '7', 'skip')).content, /Übersprungen/);
        await wait(() => h.L.hold); assert.strictEqual(h.S.spoken.length, n + 1);
        assert.match((await ask(h, '8', 'stopp')).content, /Von dir wartet nichts/);
        assert.ok(g.people.size === 2);
        assert.match((await ask(h, '8', 'stopp', { permissions: String(1n << 22n) })).content, /angehalten/);
        assert.strictEqual(g.people.size, 0); assert.strictEqual(g.queue.length, 0);
        await wait(() => h.voice.some(v => v[1] === null));
        // je Person höchstens 6 in 30 s
        h.L.auto = true;
        await ask(h, '7', 'de-de');
        n = h.S.spoken.length;
        for (let i = 0; i < 6; i++) { await h.F.onMessage(h.msg('7', 'm ' + i)); await wait(() => !g.cur && !g.queue.length); }
        assert.ok(h.S.spoken.length - n <= 3, 'die ersten drei zählten schon: ' + (h.S.spoken.length - n));
    } finally { h.close(); }
});

test('Vorlesen: Musik wird pausiert und an gleicher Stelle fortgesetzt, ohne neue „Jetzt läuft“-Nachricht', async () => {
    const h = await setup();
    try {
        h.on();
        await h.M.H.play(h.it('8'), { suche: 'lied' });
        h.L.push({ op: 'event', type: 'TrackStartEvent', guildId: 'G', track: { encoded: 'SONG' } });
        await wait(() => h.sent.some(s => s[0] === 'POST' && s[1] === '/channels/T/messages'));
        h.L.push({ op: 'playerUpdate', guildId: 'G', state: { position: 42000 } });
        await sleep(20);
        h.M._test.st('G').volume = 70;
        await h.M.H.musik(h.it('8'), {}, null, 'effekt').catch(() => {});
        h.M._test.st('G').effect = 'nightcore';
        await ask(h, '7', 'de-de');
        h.L.auto = false;
        const before = h.L.patches().length, posts = h.sent.filter(s => s[1] === '/channels/T/messages').length;
        await h.F.onMessage(h.msg('7', 'kurz dazwischen'));
        await wait(() => h.L.hold);
        const tts = h.L.patches()[before];
        assert.ok(tts.track.userData.gnTts); assert.strictEqual(tts.volume, 100); assert.deepStrictEqual(tts.filters, {}); assert.strictEqual(tts.paused, false);
        // während der Ansage: Fortschritt der Ansage zählt nicht, Musik-Befehle warten
        h.L.push({ op: 'playerUpdate', guildId: 'G', state: { position: 500 } });
        let paused = false;
        const p = h.M.H.musik(h.it('8'), {}, null, 'pause').then(r => { paused = true; return r; });
        await sleep(40); assert.strictEqual(paused, false);
        h.L.hold();
        await wait(() => h.L.patches().length > before + 1);
        const back = h.L.patches()[before + 1];
        assert.strictEqual(back.track.encoded, 'SONG'); assert.strictEqual(back.volume, 70); assert.ok(back.position >= 42000 && back.position < 44000, String(back.position));
        assert.ok(back.filters.timescale, 'Effekt wieder da');
        h.L.push({ op: 'event', type: 'TrackStartEvent', guildId: 'G', track: { encoded: 'SONG' } });
        assert.match((await p).content, /Pausiert/);
        await sleep(30);
        assert.strictEqual(h.sent.filter(s => s[1] === '/channels/T/messages').length, posts);
        assert.strictEqual(h.M.status('G').current.title, 'Lied');
        // Vorlesen aus: Musik läuft weiter, der Bot bleibt
        await ask(h, '7', 'aus'); await sleep(30);
        assert.ok(!h.voice.some(v => v[1] === null));
        // /musik verlassen: Vorlesen ist für alle aus
        await ask(h, '7', 'de-de');
        await h.M.dashControl('G', 'leave');
        assert.strictEqual(h.T._test.guild('G').people.size, 0);
    } finally { h.close(); }
});

test('Vorlesen: /vorlesen – Kanalregeln, AutoMod, danach geht der Bot wieder', async () => {
    const h = await setup();
    try {
        h.on();
        const read = (text, extra = {}, uid = '7') => h.T.H.vorlesen(Object.assign(h.it(uid), extra), { text, sprachen: 'de-en' });
        await fails(read('x', { channel_id: 'T2' }), /In diesem Kanal geht Vorlesen nicht/);
        await fails(read('x', {}, '99'), /Sprachkanal/);
        h.store.get('G').cfg.automod.links = true;
        await fails(read('https://x.de'), /AutoMod/);
        await fails(read('🎉'), /nichts zum Vorlesen/);
        const r = await read('Guten Abend');
        assert.match(r.content, /Wird in <#V> vorgelesen/);
        await wait(() => h.S.spoken.length === 1);
        assert.strictEqual(h.S.spoken[0].text, 'u7 says: [en] Guten Abend');
        await wait(() => h.voice.some(v => v[1] === null));
    } finally { h.close(); }
});

test('Vorlesen: keine Texte in Protokoll oder Speicher, auch wenn Dienste scheitern', async () => {
    const h = await setup();
    try {
        h.on(); await ask(h, '7', 'de-en');
        for (const fail of ['translate', 'speak']) {
            h.S.fail = fail;
            const n = h.logs.length;
            await h.F.onMessage(h.msg('7', 'streng vertraulich ' + fail));
            await wait(() => h.logs.length > n);
        }
        h.S.fail = '';
        await h.F.onMessage(h.msg('7', 'streng vertraulich gut'));
        await wait(() => h.S.spoken.length === 1);
        await sleep(40);
        h.store.flushAll && h.store.flushAll();
        assert.ok(h.logs.some(l => /Schritt Übersetzen fehlgeschlagen \(500\)/.test(l)) && h.logs.some(l => /Schritt Sprechen fehlgeschlagen \(500\)/.test(l)), h.logs.join('\n'));
        assert.ok(!h.logs.some(l => /vertraulich|GEHEIM/i.test(l)), h.logs.join('\n'));
        const files = fs.readdirSync(h.store.dir).map(f => fs.readFileSync(path.join(h.store.dir, f), 'utf8')).join('');
        assert.ok(!/vertraulich|"people"/.test(files));
        assert.deepStrictEqual(Object.keys(h.store.get('G').tts).sort(), ['channels', 'langs', 'names', 'on', 'voicechat', 'volume']);
    } finally { h.close(); }
});

test('Vorlesen: schläft ein Dienst, warten Befehle auf den Start und die letzte Liste gilt weiter', async () => {
    let time = 1e12, slow = false;
    const h = await setup({ now: () => time });
    try {
        const orig = h.S.srv.listeners('request')[0];
        h.S.srv.removeAllListeners('request');
        h.S.srv.on('request', (q, s) => { if (slow && q.url === '/languages') return setTimeout(() => orig(q, s), 2700); orig(q, s); });
        h.on();
        slow = true;
        assert.match((await ask(h, '7', 'de-en')).content, /an: \*\*Deutsch → Englisch/);
        time += 120000;
        const t0 = Date.now();
        const list = await h.T.autocomplete({ guild_id: 'G', data: { name: 'vorlesen', options: [{ name: 'sprachen', value: 'de-', focused: true }] } });
        assert.ok(Date.now() - t0 < 2900 && list.some(x => x.value === 'de-en'), 'Vorschläge antworten rechtzeitig mit der letzten Liste');
    } finally { h.close(); }
});

// ---------------- Nacharbeit nach der Prüfung ----------------
const played = h => h.L.patches().some(p => p.track && p.track.userData && p.track.userData.gnTts);
const title = h => { const s = h.M._test.st('G'); return { cur: s.cur && s.cur.title, wait: s.queue.map(t => t.title) }; };

test('Vorlesen: Löschen, Skip, Stopp, Verlassen, Timeout noch während Lavalink lädt → nicht abgespielt', async () => {
    for (const how of ['delete', 'skip', 'stopp', 'verlassen', 'timeout']) {
        const h = await setup();
        try {
            h.on(); await ask(h, '7', 'de-en'); await ask(h, '8', 'de-en');
            h.L.loadDelay = id => (id.startsWith('http') ? 150 : 0);
            const m = h.msg('7', 'weg damit'); h.T.onMessage(m);
            await wait(() => h.L.calls.some(c => /loadtracks/.test(c[1])));
            if (how === 'delete') h.T.onDelete({ guild_id: 'G', id: m.id });
            if (how === 'skip' || how === 'stopp') await ask(h, '7', how);
            if (how === 'verlassen') h.state('7', null);
            if (how === 'timeout') h.T.onMemberUpdate({ guild_id: 'G', user: { id: '7' }, communication_disabled_until: new Date(Date.now() + 1e6).toISOString() });
            await sleep(450);
            assert.strictEqual(played(h), false, how);
        } finally { h.close(); }
    }
});

test('Musik: zwei /play gleichzeitig (ohne und mit Ansage) → einer läuft, einer wartet', async () => {
    for (const tts of [false, true]) {
        const h = await setup();
        try {
            if (tts) { h.on(); await ask(h, '7', 'de-en'); h.L.auto = false; h.T.onMessage(h.msg('7', 'hallo zusammen')); await wait(() => h.L.hold); }
            const both = Promise.all(['eins', 'zwei'].map((q, i) => h.M.H.play(h.it(i ? '8' : '7'), { suche: q })));
            if (tts) { await sleep(150); h.L.hold(); }
            const r = await both;
            await sleep(80);
            assert.strictEqual(h.L.patches().filter(p => p.track && p.track.encoded === 'SONG').length, 1, 'nur ein Titel gestartet');
            assert.strictEqual(title(h).wait.length, 1, JSON.stringify(title(h)));
            assert.strictEqual(r.filter(x => /Los geht/.test(x.content || '')).length, 1);
        } finally { h.close(); }
    }
});

test('Musik: während die Suche läuft, holt das Vorlesen den Bot – /play zieht ihn nicht weg', async () => {
    const h = await setup();
    try {
        h.on(); h.L.loadDelay = id => (id.startsWith('http') ? 0 : 150);
        const p = h.M.H.play(h.it('9'), { suche: 'lied' }).then(() => 'gespielt', e => e.message);
        await sleep(30);
        assert.match((await ask(h, '7', 'de-en')).content, /an:/);
        assert.match(await p, /<#V>/);
        assert.strictEqual(h.M.channelOf('G'), 'V');
        assert.strictEqual(h.T._test.guild('G').people.size, 1);
    } finally { h.close(); }
});

test('Vorlesen: laufender Beitritt zählt als beschäftigt; abgebrochener Beitritt räumt den neuen nicht weg', async () => {
    const h = await setup();
    try {
        h.on();
        const real = h.M.onVoiceServer; let drop = true; h.M.onVoiceServer = v => { if (!drop) real(v); };
        const first = ask(h, '7', 'de-en');
        await sleep(60);
        assert.strictEqual(h.M.busyElsewhere('G', 'W'), 'V', 'Beitritt läuft');
        h.state('7', null); await sleep(60); drop = false; h.state('7', 'W');
        const second = await ask(h, '7', 'de-en');
        assert.match(second.content, /an:.*<#W>/s, second.content);
        await first; await sleep(100);
        assert.strictEqual(h.M.channelOf('G'), 'W');
        assert.strictEqual(h.T._test.guild('G').people.size, 1);
    } finally { h.close(); }
});

test('Vorlesen: nach Lavalink-Neustart wird die Sprachverbindung auch ohne Musik neu übergeben', async () => {
    const h = await setup();
    try {
        h.on(); await ask(h, '7', 'de-en');
        const n = h.L.calls.length;
        h.L.push({ op: 'ready', resumed: false, sessionId: 'S1' });
        await wait(() => h.L.calls.slice(n).some(c => c[2] && c[2].voice), 1500);
    } finally { h.close(); }
});

test('Vorlesen: AutoMod auch auf gesäubertem Text, Übersetzung und angesagtem Namen', async () => {
    const h = await setup();
    try {
        h.on(); h.store.get('G').cfg.automod.words = ['arsch']; await ask(h, '7', 'de-de');
        for (const t of ['ar`s`ch', 'ａｒｓｃｈ', 'ar\u{1F600}sch', 'ar\uFE0Fsch', 'ar**s**ch', 'ar__s__ch', 'ar\u200Bsch', 'ar||||sch']) { await h.F.onMessage(h.msg('7', t)); await sleep(30); }
        await sleep(80);
        assert.deepStrictEqual(h.S.spoken.map(x => x.text), []);
        assert.match((await h.T.H.vorlesen(h.it('8'), { text: 'ar`s`ch', sprachen: 'de-de' })).content, /AutoMod/);
        // Übersetzung trifft ein gesperrtes Wort → entfällt
        h.store.get('G').cfg.automod.words = ['[en]', 'arsch']; h.store.get('G').cfg.automod.words = ['butt'];
        await ask(h, '7', 'de-en');
        h.T._test.guild('G').userTimes.clear();
        const orig = h.S.srv.listeners('request')[0];
        h.S.srv.removeAllListeners('request');
        h.S.srv.on('request', (q, s) => { if (q.url === '/translate') { q.resume(); return sendJson(s, { translatedText: 'you butt' }); } orig(q, s); });
        await h.F.onMessage(h.msg('7', 'harmlos'));
        await sleep(150);
        assert.strictEqual(h.S.spoken.length, 0);
        // Name mit gesperrtem Wort wird nicht angesagt, der Text schon
        h.store.get('G').cfg.automod.words = ['arsch'];
        await ask(h, '7', 'de-de');
        await h.F.onMessage(h.msg('7', 'guten tag', { member: { nick: 'Arsch', roles: [] } }));
        await wait(() => h.S.spoken.length === 1);
        assert.strictEqual(h.S.spoken[0].text, 'jemand sagt: guten tag');
    } finally { h.close(); }
});

test('Musik: Knöpfe antworten innerhalb von 3 s, Stopp bricht die Ansage ab', async () => {
    process.env.BOT_NO_AUTOSTART = '1';
    const h = await setup();
    try {
        h.on(); await h.M.H.play(h.it('7'), { suche: 'lied' }); await ask(h, '7', 'de-en'); h.L.auto = false;
        h.T.onMessage(h.msg('7', 'lange Ansage')); await wait(() => h.L.hold);
        const sent = [], answer = require('../music').answerComponent;
        const t0 = Date.now();
        const job = answer(async (m, route, body) => sent.push([m, route, body, Date.now() - t0]), 'APP', { id: '1', token: 'tk' }, () => h.M.onComponent(Object.assign(h.it('7'), { data: { custom_id: 'mu:pause' } })));
        await wait(() => sent.length === 1, 3000);
        assert.deepStrictEqual(sent[0][2], { type: 6 });
        assert.ok(sent[0][3] < 2900, String(sent[0][3]));
        const stop = h.M.H.musik(h.it('7'), {}, null, 'stopp');
        await stop;   // ohne L.hold(): Stopp wartet nicht auf das Ende der Ansage
        await job;
        assert.ok(sent.length === 2 && /\/webhooks\/APP\/tk/.test(sent[1][1]), JSON.stringify(sent[1]));
    } finally { h.close(); }
});

test('Vorlesen: /vorlesen verlangt „Nachrichten senden“, Vorschläge bei ausgeschaltetem Server wecken keine Dienste, 503 → zweiter Versuch', async () => {
    const h = await setup();
    try {
        let n = 0; h.S.srv.prependListener('request', () => n++);
        for (const name of ['ttts', 'vorlesen']) await h.T.autocomplete({ guild_id: 'G', data: { name, options: [{ name: 'sprachen', focused: true, value: '' }] } });
        assert.strictEqual(n, 0);
        h.on();
        await fails(h.T.H.vorlesen(h.it('7', { permissions: '0' }), { text: 'hallo', sprachen: 'de-de' }), /Nachrichten senden/);
        const orig = h.S.srv.listeners('request').slice(-1)[0];
        let busy = 1;
        h.S.srv.removeListener('request', orig);
        h.S.srv.on('request', (q, s) => { if (q.url === '/sprechen' && busy-- > 0) { q.resume(); return sendJson(s, { error: 'beschäftigt' }, 503); } orig(q, s); });
        await h.T.H.vorlesen(h.it('7'), { text: 'hallo', sprachen: 'de-de' });
        await wait(() => h.S.spoken.length === 1, 5000);
    } finally { h.close(); }
});

// Link-Prüfung (netsafe) dauert, während eine Ansage beginnt
function slowCheck() {
    const g = { wait: null, ok: true };
    const gate = () => new Promise((res, rej) => { g.wait = () => (g.ok ? res() : rej(Object.assign(new Error('gesperrt'), { blocked: true }))); });
    return { g, netsafe: { target: async u => u, check: gate } };
}
const songs = h => h.L.patches().filter(p => p.track && p.track.encoded && !(p.track.userData && p.track.userData.gnTts));

test('Musik: die Link-Prüfung eines Titels endet während einer Ansage – die Ansage wird nicht abgeschnitten (start und restore)', async () => {
    for (const where of ['start', 'restore']) {
        const c = slowCheck(), h = await setup({ netsafe: c.netsafe });
        try {
            h.L.src = 'http'; h.on(); await ask(h, '7', 'de-en');
            const p = h.M.H.play(h.it('7'), { suche: 'lied' });
            await wait(() => c.g.wait);
            if (where === 'restore') {
                c.g.wait(); await p; c.g.wait = null;
                h.L.push({ op: 'ready', resumed: false, sessionId: 'S1' });
                await wait(() => c.g.wait);
            }
            const before = songs(h).length;
            h.L.auto = false;
            h.T.onMessage(h.msg('7', 'dazwischen'));
            await wait(() => h.L.hold);
            c.g.wait(); await sleep(80);
            assert.strictEqual(songs(h).length, before, where + ': kein Titel während der Ansage');
            h.L.hold(); await p; await sleep(80);
            assert.ok(songs(h).length > before, where + ': danach läuft der Titel');
        } finally { h.close(); }
    }
});

test('Musik: ein noch nicht geprüfter Titel wird nach einer Ansage nicht gestartet; ein abgelehnter blockiert die Warteschlange nicht', async () => {
    const c = slowCheck(), h = await setup({ netsafe: c.netsafe });
    try {
        h.L.src = 'http'; h.on(); await ask(h, '7', 'de-en');
        const p = h.M.H.play(h.it('7'), { suche: 'boese' });
        await wait(() => c.g.wait);
        h.L.auto = false;
        h.T.onMessage(h.msg('7', 'dazwischen')); await wait(() => h.L.hold);
        h.L.hold(); await sleep(80);
        assert.strictEqual(songs(h).length, 0, 'vor dem Ende der Prüfung läuft nichts');
        c.g.ok = false; c.g.wait(); await p; await sleep(80);
        assert.strictEqual(songs(h).length, 0);
        c.g.ok = true; c.g.wait = null;
        const q = h.M.H.play(h.it('7'), { suche: 'gut' });
        await wait(() => c.g.wait, 2000); c.g.wait(); await q; await sleep(50);
        assert.strictEqual(songs(h).length, 1);
    } finally { h.close(); }
});

test('Musik: Rauswurf während des Beitritts zählt, sobald der eigene Kanal-Zustand da war', async () => {
    for (const own of [false, true]) {
        const h = await setup();
        try {
            h.on();
            h.M.onVoiceServer = () => {};                       // der Beitritt bleibt offen
            const real = h.M.onVoiceServer;
            const p = h.M.acquire('G', 'V').then(() => 'ok', () => 'abgelehnt');
            if (own) await sleep(40);                           // eigener Zustand ist angekommen
            h.M.onVoiceState({ guild_id: 'G', user_id: '42', channel_id: null });
            await sleep(30);
            // ohne eigenen Zustand gehört das „verlassen“ noch zum vorigen Kanal; danach ist es ein Rauswurf
            assert.strictEqual(h.M.channelOf('G'), own ? '' : 'V', String(own));
            if (own) assert.strictEqual(await Promise.race([p, sleep(1000).then(() => 'hängt')]), 'abgelehnt');
            assert.ok(real);
        } finally { h.close(); }
    }
});

test('Musik: ein zweites oder verspätetes Ende-Ereignis überspringt keinen Titel', async () => {
    const h = await setup();
    try {
        for (const q of ['eins', 'zwei', 'drei', 'vier']) await h.M.H.play(h.it('7'), { suche: q });
        const started = () => h.L.patches().filter(p => p.track && p.track.encoded);
        const end = (track, extra = {}) => h.L.push(Object.assign({ op: 'event', type: 'TrackEndEvent', guildId: 'G', reason: 'finished', track }, extra));
        const first = started()[0].track;
        end(first); end(first);                                // doppelt, direkt hintereinander
        await sleep(80);
        assert.strictEqual(started().length, 2);
        end(first);                                            // verspätet: gehört nicht mehr zum laufenden Titel
        await sleep(60);
        assert.strictEqual(started().length, 2);
        const second = started()[1].track;
        h.L.push({ op: 'event', type: 'TrackStuckEvent', guildId: 'G', track: second }); end(second, { reason: 'stopped' });
        await sleep(80);
        assert.strictEqual(started().length, 3);
        assert.deepStrictEqual(h.M.status('G').total, 1);
        end(started()[2].track);                               // das richtige Ende zählt weiterhin
        await sleep(60);
        assert.strictEqual(started().length, 4);
    } finally { h.close(); }
});

test('Vorlesen: andere Person vormerken – Hinweis, an mit der ersten eigenen Nachricht im Sprachkanal-Chat, Nein, Ausschalten', async () => {
    const h = await setup();
    const T = h.T, rest0 = h.sent;
    try {
        h.on(); h.state('10', 'V');
        const cmd = (uid, sprachen, person, extra, user = {}) => T.H.ttts(Object.assign(h.it(uid, extra), { data: { resolved: { users: { [person]: Object.assign({ id: person }, user) } } } }), { sprachen, person });
        const notices = () => rest0.filter(x => x[0] === 'POST' && x[1] === '/channels/V/messages').length;
        await fails(cmd('7', 'de-en', '8'), /Text-Chat des Sprachkanals freigegeben/);
        T.saveSettings('G', { voicechat: true }, ['T']);
        await fails(cmd('7', 'de-en', '8', {}, { bot: true }), /nicht mit Bots/);
        await fails(cmd('7', 'de-en', '9'), /nicht in deinem Sprachkanal/);
        h.state('8', 'V', { mute: true }); await fails(cmd('7', 'de-en', '8'), /stummgeschaltet/); h.state('8', 'V');
        assert.strictEqual(T.onMessage(h.msg('8', 'vorher', { channel_id: 'V' })), false);
        assert.match((await cmd('7', 'de-en', '8')).content, /vorgemerkt: \*\*Deutsch → Englisch/);
        assert.strictEqual(notices(), 1);
        assert.strictEqual(T._test.guild('G').people.size, 0, 'nur vorgemerkt'); assert.strictEqual(h.voice.length, 0);
        await fails(cmd('10', 'de-en', '8'), /schon vorgemerkt/);
        await fails(cmd('7', 'de-en', '10'), /bitte kurz warten/);
        assert.strictEqual(T.onMessage(h.msg('8', 'anderer Kanal', { id: '6000' })), false, 'Textkanal schaltet nicht ein');
        for (const id of ['4999', '5000', 'x']) assert.strictEqual(T.onMessage(h.msg('8', 'vor dem Hinweis geschrieben', { channel_id: 'V', id })), false, 'nur Nachrichten nach dem Hinweis');
        assert.strictEqual(T.onMessage(h.msg('8', 'Hallo', { channel_id: 'V', id: '5001' })), true);
        await wait(() => h.S.translated.length === 1 && h.L.fetched.length);
        assert.strictEqual(h.S.translated[0].q, 'Hallo');
        assert.strictEqual(T.onMessage(h.msg('8', 'privat', {})), false, 'auch danach nur der Sprachkanal-Chat');
        await fails(cmd('10', 'de-en', '8'), /schon an/);
        // fremde Knöpfe wirken nicht, der eigene schaltet aus und hält eine Weile Ruhe
        const press = (uid, who) => T.onComponent(Object.assign(h.it(uid), { data: { custom_id: 'tt:n:' + who } }));
        assert.match((await press('7', '8')).data.content, /nur die angesprochene Person/); assert.ok(T._test.guild('G').people.has('8'));
        assert.strictEqual((await press('8', '8')).type, 7); assert.ok(!T._test.guild('G').people.has('8'));
        assert.strictEqual(T.onMessage(h.msg('8', 'nichts mehr', { channel_id: 'V' })), false);
        await fails(cmd('10', 'de-en', '8'), /möchte gerade nicht/);
        // ausschalten für andere: nur wer vorgemerkt hat oder Moderation; Kanalwechsel löscht die Vormerkung
        assert.match((await cmd('8', 'de-en', '10')).content, /vorgemerkt/);
        await fails(cmd('7', 'aus', '10'), /nur, wenn du sie vorgemerkt hast/);
        assert.match((await cmd('8', 'aus', '10')).content, /ist Vorlesen|Vorlesen ist für <@10> aus/);
        assert.strictEqual(T.onMessage(h.msg('10', 'x', { channel_id: 'V', id: '6001' })), false);
        assert.match((await cmd('10', 'de-en', '7')).content, /vorgemerkt/);
        h.state('7', 'W'); h.state('7', 'V');
        assert.strictEqual(T.onMessage(h.msg('7', 'x', { channel_id: 'V', id: '6002' })), false, 'Kanalwechsel löscht');
        assert.match((await ask(h, '10', 'aus')).content, /nicht eingeschaltet/);
        await fails(cmd('8', 'de-en', '10'), /möchte gerade nicht/);   // vorsorgliches „aus“ zählt
        assert.match((await ask(h, '10', 'de-en')).content, /für dich an/); await ask(h, '10', 'stopp');
    } finally { h.close(); }
});
test('Vorlesen: ohne zugestellten Hinweis keine Vormerkung; Vormerkung läuft ab', async () => {
    let t = Date.now(), fail = true, noId = true;
    const h = await setup({ now: () => t, rest: async (m, route) => {
        if (m === 'POST' && fail) throw Object.assign(new Error('?'), { status: 403 });
        if (/^\/channels\/V$/.test(route)) return { id: 'V', type: 2 };
        return { id: noId ? undefined : '5000' };
    } });
    try {
        h.T.saveSettings('G', { on: true, voicechat: true }, []);
        const cmd = () => h.T.H.ttts(Object.assign(h.it('7'), { data: { resolved: { users: { 8: { id: '8' } } } } }), { sprachen: 'de-en', person: '8' });
        await fails(cmd(), /Ohne Hinweis an die Person geht es nicht/);
        assert.strictEqual(h.T.onMessage(h.msg('8', 'x', { channel_id: 'V' })), false);
        fail = false; t += 61000; await fails(cmd(), /gerade erst angesprochen/);
        t += 600000; await fails(cmd(), /Ohne Hinweis/);   // Antwort ohne ID zählt nicht als zugestellt
        noId = false; t += 600000;
        assert.match((await cmd()).content, /vorgemerkt/);
        h.M.hooks.gone('G'); assert.strictEqual(h.T._test.guild('G').marks.size, 0, 'Bot entfernt: keine Vormerkung mehr');
        t += 600000; assert.match((await cmd()).content, /vorgemerkt/);
        t += 3600001;
        assert.strictEqual(h.T.onMessage(h.msg('8', 'x', { channel_id: 'V', id: '6000' })), false);
        assert.strictEqual(h.T._test.guild('G').marks.size, 0);
    } finally { h.close(); }
});

test('Vorlesen: im Bot eingebunden (Befehle, Autovervollständigung)', async () => {
    process.env.BOT_NO_AUTOSTART = '1';
    process.env.BOT_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-vlb-'));
    const bot = require('../bot');
    const names = bot.COMMANDS.map(c => c.name);
    assert.ok(names.includes('ttts') && names.includes('vorlesen') && names.length <= 100 && new Set(names).size === names.length);
    assert.ok(bot.F.EPH.has('ttts') && bot.F.EPH.has('vorlesen') && typeof bot.F.H.ttts === 'function' && typeof bot.F.hooks.allowed === 'function');
});
