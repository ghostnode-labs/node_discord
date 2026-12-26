'use strict';
// Verwaltung von GhostChat/Telegram (rooms.js): nur Attrappen – kein Netz. Alle IDs sind erfunden.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { Store } = require('../store');
const platform = require('../platform');
const telegram = require('../telegram');
const matrix = require('../matrix');
const rooms = require('../rooms');
const { createDashboard } = require('../dashboard');

const HOME = '111111111111111111', OTHER = '222222222222222222', OWNER = '700000000000000001', ADMIN2 = '700000000000000002';
const TOKEN = '123456:' + 'a'.repeat(35);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gn-rooms-'));

function fakes(o = {}) {
    let t = o.start || 1_800_000_000_000;
    const clock = () => t, calls = [], mxSent = [], logs = [];
    const chats = { '-100': { id: -100, type: 'supergroup', title: 'Testgruppe' }, '-200': { id: -200, type: 'supergroup', title: 'Geheimrunde', username: 'geheim' }, '-300': { id: -300, type: 'group', title: 'Verboten' } };
    const tgFetch = async (u, init) => {
        const method = u.split('/').pop(), p = JSON.parse(init.body || '{}'); calls.push([method, p]);
        const ok = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
        if (method === 'getChat') return chats[p.chat_id] ? ok(chats[p.chat_id]) : { ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }) };
        if (method === 'getChatMemberCount') return ok(12);
        if (method === 'getChatMember') return ok({ status: o.notAdmin ? 'member' : 'administrator', can_delete_messages: true, can_restrict_members: false });
        if (method === 'getMe') return ok({ id: 99, username: 'testbot' });
        return ok({ message_id: 1 });
    };
    const roomState = { '!ok:x': { 'm.room.name': { name: 'Treff' }, 'm.room.power_levels': { users: { '@bot:x': 50 } } }, '!adult:x': { 'dev.ghostnode-labs.adult': { on: true }, 'm.room.name': { name: 'Nachtraum' } } };
    const mxFetch = async (u, init) => {
        const x = new URL(u), p = decodeURIComponent(x.pathname.replace('/_matrix/client/v3', ''));
        const res = (status, j) => ({ ok: status < 400, status, json: async () => j });
        let m = /^\/rooms\/([^/]+)\/state\/([^/]+)\/$/.exec(p);
        if (m) { const s = (roomState[m[1]] || {})[m[2]]; return s ? res(200, s) : res(404, { errcode: 'M_NOT_FOUND' }); }
        if (/\/state$/.test(p)) return res(200, []);
        if (/joined_members$/.test(p)) return res(200, { joined: { '@bot:x': {}, '@a:x': {} } });
        m = /^\/rooms\/([^/]+)\/send\/([^/]+)\//.exec(p);
        if (m) { mxSent.push([m[1], m[2], JSON.parse(init.body)]); return res(200, { event_id: '$1' }); }
        return res(200, {});
    };
    const site = { call: async (a, d) => ({ allowed: !(a === 'telegram.chat_allowed' && d.chat_id === '-300') }) };
    const PL = platform.create({ H: {}, WH: {}, now: clock, log: () => {} });
    const adult = { tgChatOk: c => c.type !== 'private' && (String(c.id) === '-200' || c.username === 'geheim'), tgKnows: () => false, tgSeen: async () => {} };
    const TG = telegram.create({ cfg: { token: TOKEN }, fetchFn: tgFetch, site, platform: PL, adult, log: (...a) => logs.push(a.join(' ')), now: clock });
    TG._t.setId(99);
    const MX = matrix.create({ cfg: { homeserver: 'https://matrix.example', token: 'tok' }, fetchFn: mxFetch, site, platform: PL, log: (...a) => logs.push(a.join(' ')), now: clock });
    MX._t.setMe('@bot:x'); MX._t.joined.add('!ok:x'); MX._t.joined.add('!adult:x');
    const env = Object.assign({ HOME_GUILD_ID: HOME, OWNER_ID: OWNER }, o.env);
    const src = { tag: 'v1', items: [], state: 'up', feed: [{ id: '1', title: 'alt', link: 'https://feed.example/1' }] };
    let guilds = [HOME, OTHER];
    const file = path.join(tmp(), 'rooms.json');
    const R = rooms.create({ platform: PL, tg: TG, mx: MX, file, log: (...a) => logs.push(a.join(' ')), now: clock, env: () => env, botGuilds: () => guilds, status: () => ({ discord: { state: 'verbunden' }, matrix: { state: 'verbunden' }, telegram: { state: 'verbunden' } }),
        sources: { release: async () => ({ tag: src.tag, version: src.tag, url: 'https://rel.example/' + src.tag }), events: async () => src.items, status: async () => [{ id: 'web', name: 'Webseite', state: src.state }], rss: async () => src.feed } });
    const sent = () => calls.filter(c => c[0] === 'sendMessage').map(c => c[1]);
    const msg = (chat, extra) => TG._t.handle([{ update_id: 1, message: Object.assign({ message_id: 1, date: Math.floor(t / 1000), chat: chats[chat] || chat, from: { id: 5, first_name: 'Mia' } }, extra) }]);
    return { R, PL, TG, MX, calls, sent, mxSent, logs, env, src, file, msg, chats, step: ms => { t += ms; }, now: clock, leaveHome: () => { guilds = [OTHER]; } };
}
const settle = () => new Promise(r => setTimeout(r, 20));
const seen = async f => { await f.msg('-100', { text: 'hallo' }); await f.msg('-200', { text: 'hallo' }); await f.msg('-300', { text: 'hallo' }); };

test('Rechte: nur Heim-Server und Besitzerin; ungültige oder fehlende Einstellung = nirgends', () => {
    const f = fakes();
    assert.strictEqual(f.R.allowed(OWNER, HOME), true);
    assert.strictEqual(f.R.allowed(OWNER, OTHER), false);
    assert.strictEqual(f.R.allowed(ADMIN2, HOME), false);
    for (const env of [{ OWNER_ID: '' }, { HOME_GUILD_ID: 'abc' }, { HOME_GUILD_ID: '123' }, { HOME_GUILD_ID: '' }]) assert.strictEqual(fakes({ env }).R.allowed(OWNER, HOME), false, JSON.stringify(env));
    assert.strictEqual(fakes({ env: { HOME_GUILD_ID: '', DISCORD_GUILD_ID: HOME } }).R.homeId(), HOME);
});

test('Dashboard: anderer Server oder andere Person → 403, keine Umschaltung; Oberfläche und Aktionen nur für die Besitzerin, mit CSRF', async () => {
    const f = fakes();
    process.env.DISCORD_CLIENT_SECRET = 's'; process.env.DASHBOARD_URL = 'https://discord.example';
    const store = new Store(tmp()); store.get(HOME).meta.name = 'Heim'; store.get(OTHER).meta.name = 'Anders';
    const rest = async (m, route) => {
        if (route === '/users/@me') return { id: '900000000000000001' };
        const g = /^\/guilds\/(\d+)(\/members\/(\d+))?$/.exec(route);
        if (g) return g[2] ? { roles: [] } : { id: g[1], owner_id: OWNER, roles: [{ id: g[1], name: '@everyone', position: 0, permissions: '32' }] };
        return [];
    };
    const dash = createDashboard({ CFG: { app: '1', api: 'x' }, rest, store, log: () => {}, botGuilds: () => [HOME, OTHER], rooms: f.R });
    const srv = http.createServer((q, s) => dash.handle(q, s)); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const B = 'http://127.0.0.1:' + srv.address().port;
    const session = (id, uid) => { dash.sessions.set(id, { user: { id: uid, name: 'x' }, guilds: [{ id: HOME, name: 'Heim' }, { id: OTHER, name: 'Anders' }], csrf: 'c', exp: Date.now() + 60000, checked: Date.now() }); return { cookie: 'gnsid=' + id }; };
    const owner = session('a'.repeat(64), OWNER), other = session('b'.repeat(64), ADMIN2);
    const op = (who, gid, body, csrf = 'c') => fetch(B + '/api/guild/' + gid + '/platform', { method: 'POST', headers: Object.assign({ 'X-CSRF': csrf, 'Content-Type': 'application/json' }, who), body: JSON.stringify(body) });
    try {
        const get = async (who, gid) => (await fetch(B + '/api/guild/' + gid, { headers: who })).json();
        assert.strictEqual((await get(owner, HOME)).home, true);
        assert.strictEqual((await get(owner, OTHER)).home, undefined);
        assert.strictEqual((await get(other, HOME)).home, undefined);
        assert.strictEqual((await op(owner, OTHER, { op: 'home' })).status, 403);
        assert.strictEqual((await op(other, HOME, { op: 'home' })).status, 403);
        assert.strictEqual((await op(owner, HOME, { op: 'home' }, 'falsch')).status, 403, 'CSRF');
        assert.strictEqual((await op(owner, HOME, { op: 'home' })).status, 200);
        assert.strictEqual((await fetch(B + '/plattform-ui.js', { headers: other })).status, 403);
        assert.strictEqual((await fetch(B + '/plattform-ui.js')).status, 403);
        assert.strictEqual((await fetch(B + '/plattform-ui.js', { headers: owner })).status, 200);
        const page = await (await fetch(B + '/', { headers: owner })).text();
        assert.ok(!/GhostChat-Raum|data-pa="plat"/.test(page), 'die Umschaltung steckt nicht in der Seite');
    } finally { srv.close(); }
});

test('18+-Gruppen und -Räume: nirgends sichtbar oder gezählt, Senden wird abgelehnt; nicht freigegebene ebenso', async () => {
    const f = fakes(); await seen(f);
    const h = await f.R.handle({ op: 'home' }, 'x');
    const s = JSON.stringify(h);
    assert.deepStrictEqual(h.rooms.telegram.map(r => r.title), ['Testgruppe']);
    assert.deepStrictEqual(h.rooms.matrix.map(r => r.title), ['Treff']);
    assert.ok(!/Geheimrunde|Nachtraum|-200|adult|Verboten/.test(s), s);
    f.calls.length = 0;
    for (const key of ['telegram:-200', 'matrix:!adult:x', 'telegram:-300', 'telegram:-999']) {
        const r = await f.R.handle({ op: 'send', targets: [key], text: 'x' }, 'x');
        assert.deepStrictEqual([r.results[0].ok, r.results[0].title], [false, ''], key);
        await assert.rejects(f.R.handle({ op: 'room', key }, 'x'), /Unbekannter Raum/);
    }
    assert.deepStrictEqual([f.sent().length, f.mxSent.length], [0, 0]);
    // wird eine gemerkte Gruppe nachträglich 18+ (Benutzername auf der Liste), verschwindet sie vor dem Senden
    f.chats['-100'].username = 'geheim';
    assert.strictEqual((await f.R.handle({ op: 'send', targets: ['telegram:-100'], text: 'x' }, 'x')).results[0].ok, false);
    assert.strictEqual(f.sent().length, 0);
});

test('An mehrere senden: Bestätigung, Ergebnis je Ziel, Längengrenzen, Umfragen, Protokoll ohne Text', async () => {
    const f = fakes(); await seen(f);
    const targets = ['telegram:-100', 'matrix:!ok:x', 'discord:5'];
    await assert.rejects(f.R.handle({ op: 'send', targets, text: 'x' }, 'x'), /bestätigen/);
    const got = [];
    const r = await f.R.handle({ op: 'send', targets, text: 'Geheimtext **fett**', confirm: true }, 'Luna', async (ch, c) => { got.push([ch, c.text]); throw new Error('Keine Rechte'); });
    assert.deepStrictEqual(r.results.map(x => x.ok), [true, true, false]);
    assert.strictEqual(f.sent()[0].text, 'Geheimtext <b>fett</b>');
    assert.strictEqual(f.mxSent[0][2].msgtype, 'm.notice');
    assert.deepStrictEqual(got, [['5', 'Geheimtext **fett**']]);
    assert.ok(!JSON.stringify([f.R._data().audit, f.logs]).includes('Geheimtext'));
    const lang = await f.R.handle({ op: 'send', targets: ['telegram:-100', 'matrix:!ok:x'], text: 'a'.repeat(5000), confirm: true }, 'x');
    assert.deepStrictEqual(lang.results.map(x => x.ok), [false, true]);
    await assert.rejects(f.R.handle({ op: 'poll', targets: ['telegram:-100'], question: 'q', options: ['nur eine'] }, 'x'), /2 bis 10/);
    f.mxSent.length = 0;
    await f.R.handle({ op: 'poll', targets: ['telegram:-100', 'matrix:!ok:x'], question: 'Wann?', options: ['Heute', 'Morgen'], confirm: true }, 'x');
    const tgPoll = f.calls.find(c => c[0] === 'sendPoll')[1];
    assert.deepStrictEqual(tgPoll.options, [{ text: 'Heute' }, { text: 'Morgen' }]);
    assert.strictEqual(f.mxSent[0][1], 'org.matrix.msc3381.poll.start');
    assert.match(f.mxSent[0][2]['org.matrix.msc1767.text'], /1\. Heute\n2\. Morgen/);
});

test('Geplant: pünktlich, wiederholt, Verpasstes nicht nachgeholt, pausiert wenn der Bot den Heim-Server verlässt', async () => {
    const f = fakes(); await seen(f); await f.R.handle({ op: 'home' }, 'x');
    await f.R.handle({ op: 'send', targets: ['telegram:-100'], text: 'bald', at: f.now() + 60000, repeat: 'daily' }, 'x');
    await f.R.tick(); assert.strictEqual(f.sent().length, 0);
    f.step(61000); await f.R.tick(); assert.strictEqual(f.sent().length, 1);
    f.step(3 * 86400000); await f.R.tick(); assert.strictEqual(f.sent().length, 1, 'verpasst');
    assert.match((await f.R.handle({ op: 'sched' }, 'x')).sched[0].error, /verpasst/);
    f.leaveHome(); f.step(86400000); await f.R.tick(); assert.strictEqual(f.sent().length, 1, 'pausiert');
});

test('Befehle, Info-Befehle aus, Regeln: gleiche Grenzen wie im Raum', async () => {
    const f = fakes(); await seen(f);
    f.PL.register('status', { desc: 'Status', run: () => ({ content: 'ok' }) });
    const key = 'telegram:-100';
    await assert.rejects(f.R.handle({ op: 'cmd_set', key, name: 'status', text: 'x' }, 'x'), /eingebauter/);
    await f.R.handle({ op: 'cmd_set', key, name: 'hallo', text: 'Hi {user}' }, 'x');
    await f.R.handle({ op: 'info_set', key, name: 'status', off: true }, 'x');
    await f.R.handle({ op: 'welcome_set', key, on: false, text: '', rules: 'Nett sein' }, 'x');
    f.calls.length = 0;
    await f.msg('-100', { text: '/status' }); await settle(); assert.strictEqual(f.sent().length, 0, 'ausgeschaltet');
    await f.msg('-100', { text: '/regeln' }); await settle(); assert.match(f.sent()[0].text, /Nett sein/);
    f.step(3000); await f.msg('-100', { text: '/hallo' }); await settle(); assert.match(f.sent()[1].text, /Hi Mia/);
    await f.R.handle({ op: 'cmd_set', key, name: 'hallo', remove: true }, 'x');
    assert.deepStrictEqual((await f.R.handle({ op: 'room', key }, 'x')).cmds, {});
});

test('Begrüßung: Standard aus, höchstens eine je Minute gesammelt, keine Erwähnungen aus Namen', async () => {
    const f = fakes(); await seen(f);
    const join = name => f.msg('-100', { new_chat_members: [{ id: 7, first_name: name }] });
    await join('Nie'); await f.R.tick(); assert.strictEqual(f.sent().length, 0);
    await f.R.handle({ op: 'welcome_set', key: 'telegram:-100', on: true, text: 'Hallo {user} in {room}', rules: '' }, 'x');
    await join('Ana'); await join('@chef **Bo**'); await f.R.tick();
    assert.strictEqual(f.sent().length, 1); assert.strictEqual(f.sent()[0].text, 'Hallo Ana, chef Bo in Testgruppe');
    await join('Cem'); f.step(20000); await f.R.tick(); assert.strictEqual(f.sent().length, 1);
    f.step(41000); await f.R.tick(); assert.strictEqual(f.sent().length, 2);
    // GhostChat: Beitritt aus dem Sync
    await f.R.handle({ op: 'welcome_set', key: 'matrix:!ok:x', on: true, text: 'Hi {user}', rules: '' }, 'x');
    await f.MX._t.handleSync({ rooms: { join: { '!ok:x': { timeline: { events: [{ type: 'm.room.member', state_key: '@neu:x', content: { membership: 'join', displayname: 'Neu' }, origin_server_ts: f.now() }, { type: 'm.room.member', state_key: '@alt:x', content: { membership: 'join' }, unsigned: { prev_content: { membership: 'join' } }, origin_server_ts: f.now() }] } } } } }, false);
    await f.R.tick();
    assert.strictEqual(f.mxSent.at(-1)[2].body, 'Hi Neu');
});

test('Automatische Posts: nichts Altes nach dem Start, Neues genau einmal; ohne Heim-Server nichts', async () => {
    const f = fakes(); await seen(f);
    await f.R.handle({ op: 'auto_set', key: 'telegram:-100', release: true, events: true, status: true, rss: ['https://feed.example/rss'] }, 'x');
    await assert.rejects(f.R.handle({ op: 'auto_set', key: 'telegram:-100', rss: ['http://127.0.0.1/x'] }, 'x'), /nicht erlaubt/);
    const run = async () => { f.step(5 * 60000); await f.R.tick(); };
    await run(); await run(); assert.strictEqual(f.sent().length, 0);
    f.src.tag = 'v2'; f.src.state = 'down'; f.src.items = [{ title: 'Treffen', start: 1_900_000_000 }]; f.src.feed = [{ id: '2', title: 'neu', link: 'https://feed.example/2' }].concat(f.src.feed);
    await run(); await run();
    const texts = f.sent().map(x => x.text).join('\n');
    assert.strictEqual(f.sent().length, 4, texts);
    for (const re of [/Neue VRC-Nexus-Version v2/, /Neuer Termin/, /Ausgefallen: Webseite/, /feed\.example\/2/]) assert.match(texts, re);
    f.leaveHome(); f.src.tag = 'v3'; await run(); assert.strictEqual(f.sent().length, 4);
});

test('/erinnere und /meinedaten auf beiden Plattformen: nur im selben Raum, Grenzen, Zustellung mit Erwähnung nur der Person', async () => {
    const f = fakes();
    const ask = async (room, user, name, text, extra) => { f.step(3000); return (await f.PL.dispatch(Object.assign({ platform: room.split(':')[0], room, user: { id: user, name: 'Mia' }, prefix: '/' }, extra), name, text)).text; };
    assert.match(await ask('telegram:-100', '5', 'erinnere', '10m Tee holen'), /erinnere dich/);
    assert.match(await ask('matrix:!ok:x', '@mia:x', 'erinnere', 'morgen 9:00 Gießen'), /erinnere dich/);
    assert.match(await ask('telegram:-100', '5', 'erinnere', '5s zu früh'), /30 Sekunden/);
    assert.match(await ask('telegram:-100', '5', 'erinnere', 'liste'), /1\. .*Tee holen/s);
    assert.match(await ask('telegram:-100', '6', 'erinnere', 'liste'), /Keine offenen/);
    assert.match(await ask('matrix:!ok:x', '@mia:x', 'meinedaten', ''), /1 offene/);
    f.calls.length = 0; f.step(2 * 86400000); await f.R.tick();
    assert.match(f.sent()[0].text, /tg:\/\/user\?id=5.*Tee holen/s);
    assert.deepStrictEqual(f.mxSent[0][2]['m.mentions'], { user_ids: ['@mia:x'] });
    assert.strictEqual(f.R._data().reminders.length, 0);
});

test('Verlassen: nur mit Bestätigung; Befehle bleiben 30 Tage (Wiederbeitritt) oder werden auf Wunsch sofort gelöscht', async () => {
    const f = fakes(); await seen(f);
    const key = 'telegram:-100';
    await f.R.handle({ op: 'cmd_set', key, name: 'x', text: 'y' }, 'x');
    f.R.flush(); assert.ok(JSON.parse(fs.readFileSync(f.file, 'utf8')).chats['-100']);
    await assert.rejects(f.R.handle({ op: 'leave', key }, 'x'), /bestätigen/);
    await f.R.handle({ op: 'leave', key, confirm: true }, 'x');
    assert.ok(f.calls.some(c => c[0] === 'leaveChat' && c[1].chat_id === -100));
    assert.deepStrictEqual([f.R._data().chats['-100'], f.PL.admin.get(key).cmds], [undefined, { x: 'y' }]);
    f.step(29 * 86400000); await f.R.tick();
    await f.msg('-100', { text: 'wieder da' });   // Wiederbeitritt
    f.step(5 * 86400000); await f.R.tick();
    assert.deepStrictEqual(f.PL.admin.get(key).cmds, { x: 'y' });
    f.R.hooks('telegram').gone('-100'); f.step(31 * 86400000); await f.R.tick();
    assert.deepStrictEqual(f.PL.admin.get(key).cmds, {}, 'nach 30 Tagen gelöscht');
    await f.msg('-100', { text: 'neu' });
    await f.R.handle({ op: 'cmd_set', key, name: 'z', text: 'y' }, 'x');
    await f.R.handle({ op: 'leave', key, confirm: true, purge: true }, 'x');
    assert.deepStrictEqual(f.PL.admin.get(key).cmds, {});
});
