'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platformMod = require('../platform');
const matrix = require('../matrix');
const telegram = require('../telegram');

const HS = 'https://matrix.example';
const resp = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const H = { status: async () => ({ embeds: [{ title: '📡 Status', fields: [{ name: 'VRC Nexus', value: '**v1**' }] }] }), release: async () => ({ content: 'r' }), marktplatz: async o => ({ content: 'm:' + o.suche }), poster: async () => ({ content: 'p' }), puls: async () => ({ content: 'pu' }) };
const WH = {
    rechne: async (it, o) => ({ content: '🧮 `' + o.ausdruck + '` = **42**' }), wetter: async (it, o) => ({ content: 'Wetter ' + o.ort }), wo: async () => ({ content: 'wo' }), online: async () => ({ content: 'on' }),
    countdown: async () => ({ content: '⏳ <t:1800000000:R>' }), termine: async (it, o) => ({ content: 'termine ' + o.anzahl }), waehrung: async (it, o) => ({ content: '💱 ' + o.betrag + o.von + o.nach }),
};
const mkPlatform = () => platformMod.create({ H, WH, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-pl-')), 'platforms.json'), now: (() => { let t = 1e12; return () => (t += 10000); })() });

/** kleiner Matrix-Homeserver: Räume mit Zustand, gesendete Nachrichten, Beitritte/Austritte */
function fakeHs(rooms) {
    const sent = [], joins = [], leaves = [], reqs = [];
    const fetchFn = async (url, o) => {
        const u = new URL(url), p = decodeURIComponent(u.pathname.replace('/_matrix/client/v3', '')), m = o.method;
        reqs.push(m + ' ' + p);
        let x;
        if (p === '/account/whoami') return resp(200, { user_id: '@ghostbot:matrix.example' });
        if ((x = /^\/rooms\/(.+)\/state$/.exec(p))) { const r = rooms[x[1]]; return r && r.full ? resp(200, r.full) : resp(403, { errcode: 'M_FORBIDDEN' }); }
        if ((x = /^\/rooms\/(.+)\/state\/([^/]+)\/$/.exec(p))) {
            const r = rooms[x[1]]; if (!r) return resp(403, { errcode: 'M_FORBIDDEN' });
            if (r.stateError) return resp(500, { errcode: 'M_UNKNOWN' });
            const v = r.state && r.state[x[2]]; return v ? resp(200, v) : resp(404, { errcode: 'M_NOT_FOUND' });
        }
        if ((x = /^\/rooms\/(.+)\/send\/m\.room\.message\/(.+)$/.exec(p))) { sent.push([x[1], JSON.parse(o.body)]); return resp(200, { event_id: '$e' }); }
        if ((x = /^\/join\/(.+)$/.exec(p))) { joins.push(x[1]); return resp(200, { room_id: x[1] }); }
        if ((x = /^\/rooms\/(.+)\/leave$/.exec(p))) { leaves.push(x[1]); return resp(200, {}); }
        if (/\/forget$/.test(p)) return resp(200, {});
        return resp(404, { errcode: 'M_UNRECOGNIZED' });
    };
    return { fetchFn, sent, joins, leaves, reqs };
}
const okSite = (log = []) => ({ call: async (a, d) => { log.push([a, d]); return { ok: true, allowed: true }; } });
const msg = (body, extra) => Object.assign({ type: 'm.room.message', sender: '@anna:matrix.example', origin_server_ts: 1e12, content: { msgtype: 'm.text', body } }, extra);

function mx(rooms, site, cfg) {
    const hs = fakeHs(rooms), logs = [];
    const bot = matrix.create({ cfg: Object.assign({ homeserver: HS, token: 'tok' }, cfg), fetchFn: hs.fetchFn, site, platform: mkPlatform(), log: (...a) => logs.push(a.join(' ')), sleep: async () => {}, now: () => 1e12 });
    bot._t.setMe('@ghostbot:matrix.example');
    return { bot, hs, logs };
}

test('Befehlsverteilung: eingebaute Befehle, Argumente, Alias, unbekannt bleibt still, Discord-only gibt es nicht', async () => {
    const P = mkPlatform(), ctx = { platform: 'matrix', room: 'matrix:!a', user: { id: '@a', name: 'anna' }, prefix: '!', isAdmin: async () => false };
    let r = await P.dispatch(ctx, 'rechne', '(12+8)*2');
    assert.match(r.text, /42/); assert.doesNotMatch(r.text, /\*\*|`/); assert.match(r.html, /<b>42<\/b>/);
    r = await P.dispatch(Object.assign({}, ctx, { user: { id: '@b', name: 'b' } }), 'waehrung', '100 eur in usd'); assert.match(r.text, /100eurusd/);
    r = await P.dispatch(Object.assign({}, ctx, { user: { id: '@c', name: 'c' } }), 'countdown', ''); assert.match(r.text, /^⏳ in \d+ Tagen/);
    r = await P.dispatch(Object.assign({}, ctx, { user: { id: '@d', name: 'd' } }), 'help', ''); assert.match(r.text, /!wetter Ort/); assert.doesNotMatch(r.text, /nsfw|ban|musik|layout/i);
    r = await P.dispatch(Object.assign({}, ctx, { user: { id: '@e', name: 'e' }, prefix: '/' }), 'hilfe', ''); assert.match(r.text, /\/wetter Ort/);
    r = await P.dispatch(Object.assign({}, ctx, { user: { id: '@f', name: 'f' } }), 'wetter', ''); assert.match(r.text, /Benutzung/);
    for (const n of ['nsfw', 'ghoststrip', 'ban', 'kick', 'play', 'layout', 'rollenmenue', 'bild', 'reddit']) {
        assert.strictEqual(P.knows(ctx.room, n), false, n); assert.strictEqual(await P.dispatch(Object.assign({}, ctx, { user: { id: '@g' + n } }), n, 'x'), null, n);
    }
});

test('Eigene Befehle je Raum: nur Admins ändern, Platzhalter, Raum-Trennung, eingebaute geschützt', async () => {
    const P = mkPlatform(), mk = (room, admin, id) => ({ platform: 'matrix', room, user: { id: id || 'u' + Math.random(), name: 'anna' }, prefix: '!', isAdmin: async () => admin });
    assert.match((await P.dispatch(mk('r1', false), 'befehl', 'neu regeln Hallo {user}')).text, /nur Admins/);
    assert.match((await P.dispatch(mk('r1', true), 'befehl', 'neu regeln Hallo {user}!')).text, /gespeichert/);
    assert.match((await P.dispatch(mk('r1', true), 'befehl', 'neu rechne x')).text, /eingebauter/);
    assert.strictEqual((await P.dispatch(mk('r1', false), 'regeln', '')).text, 'Hallo anna!');
    assert.strictEqual(await P.dispatch(mk('r2', false), 'regeln', ''), null, 'anderer Raum kennt ihn nicht');
    assert.match((await P.dispatch(mk('r1', false), 'befehl', 'liste')).text, /!regeln/);
    assert.match((await P.dispatch(mk('r1', true), 'befehl', 'entfernen regeln')).text, /entfernt/);
    assert.strictEqual(P.knows('r1', 'regeln'), false);
});

test('Matrix: Befehl in erlaubtem Raum wird als m.notice beantwortet, Webseite wird mit Raum gefragt', async () => {
    const calls = [];
    const { bot, hs } = mx({ '!ok:matrix.example': { state: {} } }, okSite(calls));
    await bot._t.onMessage('!ok:matrix.example', msg('!rechne 6*7'));
    assert.strictEqual(hs.sent.length, 1);
    const b = hs.sent[0][1]; assert.strictEqual(b.msgtype, 'm.notice'); assert.match(b.body, /42/); assert.strictEqual(b.format, 'org.matrix.custom.html');
    assert.strictEqual(calls[0][0], 'matrix.room_allowed'); assert.strictEqual(calls[0][1].room_id, '!ok:matrix.example');
    await bot._t.onMessage('!ok:matrix.example', msg('hallo')); await bot._t.onMessage('!ok:matrix.example', msg('!gibtsnicht'));
    await bot._t.onMessage('!ok:matrix.example', msg('!rechne 1+1', { sender: '@ghostbot:matrix.example' }));
    await bot._t.onMessage('!ok:matrix.example', msg('!rechne 1+1', { sender: '@x:matrix.example', origin_server_ts: 1e12 - 3600000 }));
    assert.strictEqual(hs.sent.length, 1, 'normale Texte, unbekannte Befehle, eigene und alte Nachrichten bleiben still');
});

test('🔞-Schutz Matrix: Raum mit Zustand dev.ghostnode-labs.adult → nie senden (auch nicht bei „Webseite sagt ja“), Raum wird verlassen', async () => {
    const { bot, hs } = mx({ '!adult:matrix.example': { state: { 'dev.ghostnode-labs.adult': { adult: true } } } }, okSite());
    await bot._t.onMessage('!adult:matrix.example', msg('!rechne 1+1'));
    assert.deepStrictEqual(hs.sent, []);
    assert.deepStrictEqual(await bot._t.send('!adult:matrix.example', { text: 'x', html: 'x' }), false);
    assert.deepStrictEqual(hs.sent, []);
    const v = await bot._t.vet('!adult:matrix.example', { fresh: true, leave: true });
    assert.strictEqual(v.ok, false); assert.deepStrictEqual(hs.leaves, ['!adult:matrix.example']);
    // leerer Inhalt zählt auch (fail closed)
    const e = mx({ '!a2:m': { state: { 'dev.ghostnode-labs.adult': {} } } }, okSite());
    await e.bot._t.onMessage('!a2:m', msg('!rechne 1+1')); assert.deepStrictEqual(e.hs.sent, []);
});

test('🔞-Schutz Matrix: Webseite sagt nein / Fehler / unbekannte Aktion / keine Verbindung → nie senden und nie beitreten', async () => {
    for (const [name, site] of [['nein', { call: async () => ({ allowed: false, reason: '18+' }) }], ['Fehler', { call: async () => { throw new Error('Webseite nicht erreichbar.'); } }],
        ['unklar', { call: async () => ({ ok: true }) }], ['allowed als Text', { call: async () => ({ allowed: 'true' }) }], ['ohne Webseite', null]]) {
        const { bot, hs } = mx({ '!r:m': { state: {} } }, site);
        await bot._t.onMessage('!r:m', msg('!rechne 1+1'));
        assert.deepStrictEqual(hs.sent, [], 'senden: ' + name);
        await bot._t.handleInvite('!r:m', { invite_state: { events: [{ type: 'm.room.member', state_key: '@ghostbot:matrix.example', sender: '@anna:m', content: { membership: 'invite' } }] } });
        assert.deepStrictEqual(hs.joins, [], 'beitreten: ' + name);
    }
    // eindeutiges Nein beim Einladen → ablehnen
    const { bot, hs } = mx({}, { call: async () => ({ allowed: false }) });
    await bot._t.handleInvite('!x:m', { invite_state: { events: [] } });
    assert.deepStrictEqual(hs.joins, []); assert.deepStrictEqual(hs.leaves, ['!x:m']);
});

test('🔞-Schutz Matrix: Zustandsabfrage schlägt fehl → nie senden', async () => {
    const { bot, hs } = mx({ '!e:m': { state: {}, stateError: true } }, okSite());
    await bot._t.onMessage('!e:m', msg('!rechne 1+1')); assert.deepStrictEqual(hs.sent, []);
});

test('Matrix: Einladung nur mit Webseite-Ja; 🔞/verschlüsselt in der Einladung → abgelehnt ohne Webseite zu fragen; nach Beitritt wird der Zustand geprüft', async () => {
    const calls = [];
    let { bot, hs } = mx({ '!good:m': { state: {} } }, okSite(calls));
    await bot._t.handleInvite('!good:m', { invite_state: { events: [{ type: 'm.room.name', content: { name: 'Treffpunkt' } }, { type: 'm.room.member', state_key: '@ghostbot:matrix.example', sender: '@anna:m' }] } });
    assert.deepStrictEqual(hs.joins, ['!good:m']); assert.strictEqual(calls[0][1].inviter, '@anna:m'); assert.strictEqual(calls[0][1].name, 'Treffpunkt');
    assert.deepStrictEqual(hs.leaves, []);
    // 🔞 im Einladungs-Zustand
    const c2 = []; ({ bot, hs } = mx({}, okSite(c2)));
    await bot._t.handleInvite('!n:m', { invite_state: { events: [{ type: 'dev.ghostnode-labs.adult', content: {} }] } });
    assert.deepStrictEqual(hs.joins, []); assert.deepStrictEqual(hs.leaves, ['!n:m']); assert.strictEqual(c2.length, 0);
    // verschlüsselter Raum
    ({ bot, hs } = mx({}, okSite())); await bot._t.handleInvite('!enc:m', { invite_state: { events: [{ type: 'm.room.encryption', content: { algorithm: 'm.megolm.v1.aes-sha2' } }] } });
    assert.deepStrictEqual(hs.joins, []); assert.deepStrictEqual(hs.leaves, ['!enc:m']);
    // Webseite sagt ja, aber nach dem Beitritt zeigt der Zustand 🔞 → sofort wieder raus
    ({ bot, hs } = mx({ '!late:m': { state: { 'dev.ghostnode-labs.adult': {} } } }, okSite()));
    await bot._t.handleInvite('!late:m', { invite_state: { events: [] } });
    assert.deepStrictEqual(hs.joins, ['!late:m']); assert.deepStrictEqual(hs.leaves, ['!late:m']); assert.strictEqual(bot._t.joined.has('!late:m'), false);
    // nach Beitritt verschlüsselt
    ({ bot, hs } = mx({ '!late2:m': { state: { 'm.room.encryption': { algorithm: 'x' } } } }, okSite()));
    await bot._t.handleInvite('!late2:m', { invite_state: { events: [] } }); assert.deepStrictEqual(hs.leaves, ['!late2:m']);
    // nach Beitritt Zustand nicht lesbar → im Zweifel raus
    ({ bot, hs } = mx({ '!late3:m': { state: {}, stateError: true } }, okSite()));
    await bot._t.handleInvite('!late3:m', { invite_state: { events: [] } }); assert.deepStrictEqual(hs.leaves, ['!late3:m']);
});

test('Matrix: verschlüsselter Raum wird nicht bedient; MATRIX_ALLOWED_ROOMS begrenzt', async () => {
    let { bot, hs } = mx({ '!enc:m': { state: { 'm.room.encryption': { algorithm: 'x' } } } }, okSite());
    await bot._t.onMessage('!enc:m', msg('!rechne 1+1')); assert.deepStrictEqual(hs.sent, []);
    ({ bot, hs } = mx({ '!a:m': { state: {} }, '!b:m': { state: {} } }, okSite(), { allowedRooms: '!a:m' }));
    await bot._t.onMessage('!b:m', msg('!rechne 1+1')); assert.deepStrictEqual(hs.sent, []);
    await bot._t.onMessage('!a:m', msg('!rechne 1+1')); assert.strictEqual(hs.sent.length, 1);
    ({ bot, hs } = mx({}, okSite(), { allowedRooms: '!a:m' }));
    await bot._t.handleInvite('!b:m', { invite_state: { events: [] } }); assert.deepStrictEqual(hs.joins, []); assert.deepStrictEqual(hs.leaves, ['!b:m']);
});

test('Matrix: Sync-Antwort – 🔞-Ereignis in einem beigetretenen Raum → verlassen; normale Nachricht wird beantwortet; erste Synchronisation beantwortet nichts', async () => {
    const { bot, hs } = mx({ '!ok:m': { state: {} }, '!ad:m': { state: {} } }, okSite());
    const j = { rooms: { join: { '!ok:m': { timeline: { events: [msg('!rechne 1+2')] } }, '!ad:m': { state: { events: [{ type: 'dev.ghostnode-labs.adult', state_key: '', content: {} }] } } } } };
    await bot._t.handleSync(j, true);
    assert.deepStrictEqual(hs.sent, [], 'erste Synchronisation: nichts nachträglich beantworten'); assert.deepStrictEqual(hs.leaves, ['!ad:m']);
    await bot._t.handleSync({ rooms: { join: { '!ok:m': { timeline: { events: [msg('!rechne 1+2')] } } } } }, false);
    await new Promise(r => setTimeout(r, 30)); assert.strictEqual(hs.sent.length, 1);
});

test('Plattform aus, wenn die Umgebung fehlt oder ungültig ist (Matrix, Telegram); ein Fehler stoppt die andere nicht', async () => {
    const logs = [];
    for (const cfg of [{}, { homeserver: HS }, { token: 't' }, { homeserver: 'http://evil.example', token: 't' }]) {
        const m = matrix.create({ cfg, fetchFn: async () => { throw new Error('darf nicht aufgerufen werden'); }, platform: mkPlatform(), log: x => logs.push(x) });
        assert.strictEqual(m.enabled, false); await m.start(); assert.strictEqual(m.status().connected, false);
    }
    for (const cfg of [{}, { token: 'kaputt' }]) {
        const t = telegram.create({ cfg, fetchFn: async () => { throw new Error('nie'); }, platform: mkPlatform(), log: x => logs.push(x) });
        assert.strictEqual(t.enabled, false); await t.start();
    }
    // Matrix-Homeserver kaputt (Token ungültig) → Matrix aus, Telegram läuft weiter
    const m = matrix.create({ cfg: { homeserver: HS, token: 'x' }, fetchFn: async () => resp(401, { errcode: 'M_UNKNOWN_TOKEN' }), site: okSite(), platform: mkPlatform(), log: () => {}, sleep: async () => {} });
    await m.start(); assert.strictEqual(m.status().enabled, false);
    let polls = 0;
    const tg = telegram.create({ cfg: { token: '123456:' + 'A'.repeat(30) }, fetchFn: async (url) => {
        if (/getMe/.test(url)) return resp(200, { ok: true, result: { username: 'ghostbot' } });
        if (/getUpdates/.test(url)) { if (++polls > 1) { tg.stop(); } return resp(200, { ok: true, result: [] }); }
        return resp(200, { ok: true, result: true });
    }, site: okSite(), platform: mkPlatform(), log: () => {}, sleep: async () => {} });
    await tg.start(); assert.ok(polls >= 1); assert.strictEqual(tg.status().user, '@ghostbot');
});

// ---------------- Telegram ----------------
function fakeTg(token) {
    const sent = [], calls = [];
    const fetchFn = async (url, o) => {
        const method = url.split('/').pop(), body = o.body ? JSON.parse(o.body) : {}; calls.push([method, body]);
        if (method === 'sendMessage') { sent.push(body); return resp(200, { ok: true, result: { message_id: 1 } }); }
        if (method === 'getChatMember') return resp(200, { ok: true, result: { status: body.user_id === 1 ? 'administrator' : 'member' } });
        return resp(200, { ok: true, result: true });
    };
    return { fetchFn, sent, calls };
}
const TOKEN = '123456:' + 'A'.repeat(30);
const tmsg = (text, chat, extra) => Object.assign({ message_id: 5, date: 1e9, from: { id: 1, first_name: 'Anna' }, chat: chat || { id: -100, type: 'supergroup', title: 'Gruppe' }, text }, extra);
function tgBot(site, cfg) {
    const t = fakeTg(), logs = [];
    const bot = telegram.create({ cfg: Object.assign({ token: TOKEN }, cfg), fetchFn: t.fetchFn, site, platform: mkPlatform(), log: (...a) => logs.push(a.join(' ')), sleep: async () => {}, now: () => 1e9 * 1000 });
    bot._t.setName('GhostBot');
    return { bot, t, logs };
}

test('Telegram: /befehl und /befehl@botname, fremder Botname und Nicht-Befehle werden ignoriert, Antwort mit HTML', async () => {
    const calls = [];
    const { bot, t } = tgBot(okSite(calls));
    await bot._t.onMessage(tmsg('/rechne 6*7'));
    assert.strictEqual(t.sent.length, 1); assert.match(t.sent[0].text, /<b>42<\/b>/); assert.strictEqual(t.sent[0].parse_mode, 'HTML'); assert.strictEqual(t.sent[0].reply_parameters.message_id, 5);
    assert.strictEqual(calls[0][0], 'telegram.chat_allowed'); assert.strictEqual(calls[0][1].chat_id, '-100');
    await bot._t.onMessage(tmsg('/wetter@GhostBot Hamburg', undefined, { from: { id: 2, first_name: 'B' } })); assert.strictEqual(t.sent.length, 2);
    await bot._t.onMessage(tmsg('/wetter@AndererBot Hamburg', undefined, { from: { id: 3, first_name: 'C' } }));
    await bot._t.onMessage(tmsg('hallo', undefined, { from: { id: 4, first_name: 'D' } }));
    await bot._t.onMessage(tmsg('/nsfw', undefined, { from: { id: 5, first_name: 'E' } }));
    await bot._t.onMessage(tmsg('/rechne 1+1', undefined, { from: { id: 6, is_bot: true } }));
    await bot._t.onMessage(tmsg('/rechne 1+1', undefined, { from: { id: 7, first_name: 'F' }, date: 1e9 - 7200 }));
    assert.strictEqual(t.sent.length, 2);
});

test('Telegram: Direktnachricht ohne Webseitenprüfung, Kanal ignoriert; Gruppe: Webseite nein/Fehler → nie senden, eindeutiges Nein → Gruppe verlassen', async () => {
    let { bot, t } = tgBot(null);
    await bot._t.onMessage(tmsg('/rechne 1+1', { id: 77, type: 'private' })); assert.strictEqual(t.sent.length, 1);
    await bot._t.onMessage(tmsg('/rechne 1+1', { id: -1009, type: 'channel' }, { from: { id: 9 } })); assert.strictEqual(t.sent.length, 1);
    await bot._t.onMessage(tmsg('/rechne 1+1')); assert.strictEqual(t.sent.length, 1, 'Gruppe ohne Webseite → nein');
    for (const site of [{ call: async () => { throw new Error('unbekannte Aktion'); } }, { call: async () => ({ ok: true }) }]) {
        ({ bot, t } = tgBot(site)); await bot._t.onMessage(tmsg('/rechne 1+1')); assert.deepStrictEqual(t.sent, []);
        assert.ok(!t.calls.some(c => c[0] === 'leaveChat'), 'bei Fehler nicht verlassen');
    }
    ({ bot, t } = tgBot({ call: async () => ({ allowed: false }) }));
    await bot._t.onMessage(tmsg('/rechne 1+1')); assert.deepStrictEqual(t.sent, []); assert.ok(t.calls.some(c => c[0] === 'leaveChat'));
    ({ bot, t } = tgBot(okSite(), { allowedChats: '-555' })); await bot._t.onMessage(tmsg('/rechne 1+1')); assert.deepStrictEqual(t.sent, []);
});

test('Telegram: eigene Befehle nur durch Chat-Admins', async () => {
    const { bot, t } = tgBot(okSite());
    await bot._t.onMessage(tmsg('/befehl neu hallo Servus {name}', undefined, { from: { id: 2, first_name: 'Bob' } })); assert.match(t.sent.pop().text, /nur Admins/);
    await bot._t.onMessage(tmsg('/befehl neu hallo Servus {name}', undefined, { from: { id: 1, first_name: 'Anna' } })); assert.match(t.sent.pop().text, /gespeichert/);
    await bot._t.onMessage(tmsg('/hallo', undefined, { from: { id: 3, first_name: 'Cy' } })); assert.match(t.sent.pop().text, /Servus Cy/);
});

test('Telegram: 429 wartet retry_after und versucht es erneut; Token steht nie im Protokoll', async () => {
    let n = 0; const waits = [], logs = [];
    const bot = telegram.create({ cfg: { token: TOKEN }, fetchFn: async () => (++n === 1 ? resp(429, { ok: false, error_code: 429, parameters: { retry_after: 3 } }) : resp(200, { ok: true, result: { username: 'x' } })), site: okSite(), platform: mkPlatform(), log: x => logs.push(x), sleep: async ms => { waits.push(ms); } });
    const r = await bot._t.call('getMe'); assert.strictEqual(r.username, 'x'); assert.ok(waits[0] >= 3000);
    const bad = telegram.create({ cfg: { token: TOKEN }, fetchFn: async () => resp(500, { ok: false, error_code: 500, description: 'boom' }), site: okSite(), platform: mkPlatform(), log: x => logs.push(x), sleep: async () => {} });
    await assert.rejects(() => bad._t.call('getMe'), e => !e.message.includes(TOKEN));
});

test('Bot: Plattform-Status ohne Umgebung = aus; Dashboard-Schnittstelle /api/platforms', async () => {
    Object.assign(process.env, { BOT_NO_AUTOSTART: '1', BOT_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'gn-pl2-')) });
    for (const k of ['MATRIX_HOMESERVER', 'MATRIX_TOKEN', 'TELEGRAM_BOT_TOKEN']) delete process.env[k];
    delete require.cache[require.resolve('../bot.js')];
    const bot = require('../bot.js');
    try {
        const s = bot.platformStatus();
        assert.strictEqual(s.matrix.state, 'aus'); assert.strictEqual(s.telegram.state, 'aus'); assert.strictEqual(s.discord.state, 'aus');
        assert.ok(!JSON.stringify(s).includes('token'), 'keine Zugangsdaten im Status');
        assert.ok(bot.PL.names().includes('wetter')); assert.ok(!bot.PL.names().includes('nsfw'));
    } finally { bot.store.flushAll(); delete process.env.BOT_NO_AUTOSTART; delete process.env.BOT_DATA; }
});

// ---------------- Prüfer-Nachträge (Sicherheit) ----------------
test('Matrix: eigene Befehle nur ab Machtstufe 50 bzw. Ersteller (Raumversion 12); Antworten ohne Erwähnungen', async () => {
    const pl = users => ({ type: 'm.room.power_levels', state_key: '', sender: '@x:m', content: { users, users_default: 0 } });
    const cr = (sender, v, extra) => ({ type: 'm.room.create', state_key: '', sender, content: Object.assign({ room_version: v }, extra) });
    const rooms = {
        '!a:m': { state: {}, full: [cr('@creator:m', '10'), pl({ '@mod:m': 50, '@creator:m': 100 })] },
        '!b:m': { state: {}, full: [cr('@creator:m', '12', { additional_creators: ['@co:m'] }), pl({ '@mod:m': 50 })] },
        '!c:m': { state: {}, full: [cr('@creator:m', '10'), { type: 'm.room.power_levels', state_key: '', content: { users: { '@anna:matrix.example': 'viel' }, users_default: 0 } }] },
    };
    const { bot, hs } = mx(rooms, okSite());
    const say = async (room, sender, body) => { await bot._t.onMessage(room, msg(body, { sender })); return hs.sent.length ? hs.sent.pop()[1] : null; };
    assert.match((await say('!a:m', '@anna:matrix.example', '!befehl neu a Hallo @room')).body, /nur Admins/);
    assert.match((await say('!a:m', '@mod:m', '!befehl neu a Hallo @room')).body, /gespeichert/);
    const b = await say('!a:m', '@z:m', '!a'); assert.strictEqual(b.body, 'Hallo @room'); assert.deepStrictEqual(b['m.mentions'], {});
    assert.match((await say('!b:m', '@creator:m', '!befehl neu b x')).body, /gespeichert/, 'Ersteller v12');
    assert.match((await say('!b:m', '@co:m', '!befehl neu c x')).body, /gespeichert/, 'weiterer Ersteller v12');
    assert.match((await say('!b:m', '@anna:matrix.example', '!befehl neu d x')).body, /nur Admins/);
    assert.match((await say('!c:m', '@anna:matrix.example', '!befehl neu e x')).body, /nur Admins/, 'ungültige Stufe → nein');
});

test('Plattform: Objekt-Schlüssel wie constructor/__proto__ sind keine Befehle; Orte von Freunden nie in Telegram-Direktnachrichten', async () => {
    const P = mkPlatform(), ctx = id => ({ platform: 'x', room: 'r', user: { id, name: 'a' }, prefix: '!', isAdmin: async () => true });
    for (const n of ['constructor', '__proto__', 'tostring', 'hasownproperty']) assert.strictEqual(await P.dispatch(ctx('u' + n), n, ''), null, n);
    assert.match((await P.dispatch(ctx('v1'), 'befehl', 'neu constructor Hallo')).text, /gespeichert/);
    assert.strictEqual((await P.dispatch(ctx('v2'), 'constructor', '')).text, 'Hallo');
    P.dispatch(ctx('v3'), 'hilfe', ''); assert.deepStrictEqual(Object.keys(P._data().rooms), ['r'], 'Lesen legt keine Räume an');
    const { bot, t } = tgBot(okSite());
    await bot._t.onMessage(tmsg('/wo Anna', { id: 77, type: 'private' })); assert.match(t.sent.pop().text, /nur in freigegebenen Gruppen/);
    await bot._t.onMessage(tmsg('/online', { id: 77, type: 'private' }, { from: { id: 9, first_name: 'X' } })); assert.match(t.sent.pop().text, /nur in freigegebenen Gruppen/);
    await bot._t.onMessage(tmsg('/online', undefined, { from: { id: 10, first_name: 'Y' } })); assert.strictEqual(t.sent.pop().text, 'on', 'freigegebene Gruppe');
});

test('Plattform: gemeinsames Minuten-Kontingent', async () => {
    let tm = 1e12; const P = platformMod.create({ H, WH, now: () => tm });
    let n = 0; for (let i = 0; i < 130; i++) if (await P.dispatch({ room: 'r' + i, user: { id: 'u' + i, name: 'a' }, isAdmin: async () => false }, 'rechne', '1+1')) n++;
    assert.strictEqual(n, 120); tm += 60001;
    assert.ok(await P.dispatch({ room: 'r', user: { id: 'u', name: 'a' }, isAdmin: async () => false }, 'rechne', '1+1'));
});

test('Telegram: Netzwerkfehler mit Token in der Meldung wird bereinigt; nur https-API', async () => {
    const bad = telegram.create({ cfg: { token: TOKEN }, fetchFn: async u => { throw new TypeError('Failed to parse URL from ' + u); }, site: okSite(), platform: mkPlatform(), log: () => {}, sleep: async () => {} });
    await assert.rejects(() => bad._t.call('getMe'), e => !e.message.includes(TOKEN) && /<token>/.test(e.message));
    assert.strictEqual(telegram.create({ cfg: { token: TOKEN, api: 'http://evil.example' }, platform: mkPlatform() }).enabled, false);
});
