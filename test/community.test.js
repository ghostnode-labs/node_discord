'use strict';
// Termine, Level, Gewinnspiele, Extras in GhostChat/Telegram: nur Attrappen – kein Netz. Alle IDs sind erfunden.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const platform = require('../platform');
const telegram = require('../telegram');
const matrix = require('../matrix');
const rooms = require('../rooms');

const HOME = '111111111111111111';
const settle = () => new Promise(r => setTimeout(r, 30));
const tg = 'telegram:-100', mx = 'matrix:!ok:x';

function fakes(o = {}) {
    let t = 1_800_000_000_000, mid = 100;
    const clock = () => t, calls = [], mxSent = [], logs = [];
    const chats = { '-100': { id: -100, type: 'supergroup', title: 'Testgruppe' }, '-200': { id: -200, type: 'supergroup', title: 'Geheim', username: 'geheim' } };
    const src = { events: [], releases: [{ id: '1', name: 'v1', url: 'https://github.com/a/b/releases/1' }], fail: false };
    const tgFetch = async (u, init) => {
        const method = u.split('/').pop(), p = JSON.parse(init.body || '{}'); calls.push([method, p]);
        const ok = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
        if (method === 'getChat') return ok(chats[p.chat_id]);
        if (method === 'getChatMember') return ok({ status: 'administrator', can_delete_messages: true, user: { id: p.user_id } });
        if (method === 'getChatMemberCount') return ok(3);
        return ok({ message_id: ++mid });
    };
    const mxFetch = async (u, init) => {
        const p = decodeURIComponent(new URL(u).pathname.replace('/_matrix/client/v3', ''));
        const res = (status, j) => ({ ok: status < 400, status, json: async () => j });
        if (/\/state\/m\.room\.name\/$/.test(p)) return res(200, { name: 'Treff' });
        if (/\/state\/[^/]+\/$/.test(p)) return res(404, { errcode: 'M_NOT_FOUND' });
        if (/\/state$/.test(p)) return res(200, []);
        if (/joined_members$/.test(p)) return res(200, { joined: { '@bot:x': {} } });
        const s = /\/send\/([^/]+)\//.exec(p);
        if (s) { mxSent.push([s[1], JSON.parse(init.body)]); return res(200, { event_id: '$s' + mxSent.length }); }
        return res(200, {});
    };
    const site = { call: async () => ({ allowed: true }) };
    const PL = platform.create({ H: {}, WH: {}, now: clock, log: () => {} });
    const adult = { tgChatOk: c => c.username === 'geheim' || String(c.id) === '-200', tgKnows: () => false, tgSeen: async () => {} };
    const T = telegram.create({ cfg: { token: '123456:' + 'a'.repeat(35) }, fetchFn: tgFetch, site, platform: PL, adult, log: (...a) => logs.push(a.join(' ')), now: clock });
    T._t.setId(99);
    const M = matrix.create({ cfg: { homeserver: 'https://matrix.example', token: 'tok' }, fetchFn: mxFetch, site, platform: PL, log: (...a) => logs.push(a.join(' ')), now: clock });
    M._t.setMe('@bot:x'); M._t.joined.add('!ok:x');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-com-')), 'rooms.json');
    const env = { HOME_GUILD_ID: o.nohome ? '' : HOME, OWNER_ID: '700000000000000001' };
    const again = () => rooms.create({ platform: PL, tg: T, mx: M, file, log: (...a) => logs.push(a.join(' ')), now: clock, env: () => env, botGuilds: () => [HOME],
        sources: { events: async () => { if (src.fail) throw new Error('weg'); return src.events; }, releases: async () => src.releases } });
    const R = again();
    const sent = () => calls.filter(c => c[0] === 'sendMessage').map(c => c[1].text);
    const say = async (from, text, chat = '-100') => { t += 3000; await T._t.handle([{ update_id: ++mid, message: { message_id: mid, date: Math.floor(t / 1000), chat: chats[chat], from: { id: from, first_name: 'U' + from }, text } }]); await settle(); };
    const sync = async events => { t += 3000; await M._t.handleSync({ rooms: { join: { '!ok:x': { timeline: { events } } } } }, false); await settle(); };
    const mxSay = (sender, body) => sync([{ type: 'm.room.message', event_id: '$e' + (++mid), sender, origin_server_ts: t, content: { msgtype: 'm.text', body } }]);
    const press = async (from, data, chat = '-100') => { await T._t.handle([{ update_id: ++mid, callback_query: { id: 'c' + mid, data, from: { id: from, first_name: 'U' + from }, message: { message_id: 1, chat: chats[chat] } } }]); };
    const op = (name, key, b) => R.handle(Object.assign({ op: name, key }, b), 'Luna');
    return { R, PL, T, M, again, calls, mxSent, logs, src, file, sent, say, sync, mxSay, press, op, step: ms => { t += ms; }, now: clock };
}
const seen = async f => { await f.say(1, 'hallo'); };

test('Level: je Raum aus; eine Wertung je Minute, nur Zähler; Rangliste, meinedaten, 180 Tage', async () => {
    const f = fakes(); await seen(f);
    await f.say(5, 'vorher'); assert.strictEqual(f.R._data().xp[tg], undefined, 'Standard aus');
    f.calls.length = 0; await f.say(5, '/rang'); assert.deepStrictEqual(f.sent(), [], 'ausgeschaltet: still');
    await f.op('levels_set', tg, { on: true });
    await f.say(5, 'streng geheimer Inhalt'); await f.say(5, 'sofort nochmal');
    const u = () => f.R._data().xp[tg]['5'];
    assert.strictEqual(u().msgs, 1); assert.ok(u().xp >= 15 && u().xp <= 25);
    f.step(60000); await f.say(5, 'später'); assert.strictEqual(u().msgs, 2);
    f.R.flush(); assert.ok(!/geheimer|nochmal/.test(fs.readFileSync(f.file, 'utf8')));
    await f.say(5, '/rang'); assert.match(f.sent().at(-1), /Level \d+ · \d+ XP · Platz 1/);
    await f.say(5, '/rangliste'); assert.match(f.sent().at(-1), /1\. U5/);
    await f.say(5, '/meinedaten'); assert.match(f.sent().at(-1), /Level \d+ \(\d+ XP\)/);
    await f.say(5, '/meinedaten loeschen'); assert.strictEqual((f.R._data().xp[tg] || {})['5'], undefined);
    await f.op('levels_set', mx, { on: true });
    await f.mxSay('@mia:x', 'hi'); assert.strictEqual(f.R._data().xp[mx]['@mia:x'].msgs, 1);
    await assert.rejects(f.op('xp_reset', mx, {}), /bestätigen/);
    await f.op('xp_reset', mx, { confirm: true }); assert.strictEqual(f.R._data().xp[mx], undefined);
    await f.mxSay('@mia:x', 'neu'); f.step(181 * 86400000); await f.R.tick(); assert.deepStrictEqual(f.R._data().xp, {});
});

test('Gewinnspiel: Knopf, Reaktion und Befehl; nachrechenbare Ziehung, neu ziehen, Löschung nach 30 Tagen', async () => {
    const f = fakes(); await seen(f);
    await assert.rejects(f.op('gw_start', tg, { prize: '', minutes: 5 }), /gewinnen/);
    await f.op('gw_start', tg, { prize: 'Sticker', winners: 1, minutes: 10 });
    const g = f.R._data().giveaways[0], start = f.sent().at(-1);
    assert.ok(start.includes(crypto.createHash('sha256').update(g.seed).digest('hex').slice(0, 16)) && !start.includes(g.seed), 'Prüfzahl vorher, Zufallszahl erst danach');
    for (const id of [5, 6, 7]) await f.press(id, 'gw:' + g.id);
    await f.press(5, 'gw:' + g.id); await f.press(8, 'gw:' + g.id, '-200');
    assert.deepStrictEqual(Object.keys(g.entrants), ['5', '6', '7']);
    assert.match(f.calls.filter(c => c[0] === 'answerCallbackQuery').map(c => c[1].text).join('|'), /dabei.*schon dabei/s);
    assert.strictEqual(f.calls.filter(c => c[0] === 'editMessageReplyMarkup').at(-1)[1].reply_markup.inline_keyboard[0][0].text, '🎉 Teilnehmen (3)');
    f.step(11 * 60000); await f.R.tick(); await f.R.tick();
    const soll = Object.keys(g.entrants).map(id => [crypto.createHash('sha256').update(g.seed + '|' + id).digest('hex'), id]).sort().map(x => x[1]);
    assert.deepStrictEqual(g.drawn, soll.slice(0, 1));
    assert.strictEqual(f.sent().filter(x => /Auslosung/.test(x)).length, 1);
    await f.op('gw_redraw', tg, { id: g.id }); assert.deepStrictEqual(g.drawn, soll.slice(0, 2));
    await f.op('gw_redraw', tg, { id: g.id }); await assert.rejects(f.op('gw_redraw', tg, { id: g.id }), /schon gezogen/);
    f.step(31 * 86400000); await f.R.tick(); assert.deepStrictEqual(f.R._data().giveaways, []);
    // GhostChat
    await f.op('gw_start', mx, { prize: 'Kuchen', minutes: 10 });
    const h = f.R._data().giveaways[0];
    assert.deepStrictEqual(f.mxSent.at(-1), ['m.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: h.msg, key: '🎉' } }]);
    await f.sync([{ type: 'm.reaction', sender: '@a:x', content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: h.msg, key: '🎉' } } }, { type: 'm.reaction', sender: '@c:x', content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$anderes', key: '🎉' } } }]);
    await f.mxSay('@b:x', '!teilnehmen');
    assert.deepStrictEqual(Object.keys(h.entrants).sort(), ['@a:x', '@b:x']);
    await f.mxSay('@b:x', '!meinedaten loeschen'); assert.deepStrictEqual(Object.keys(h.entrants), ['@a:x']);
});

test('Vorschläge und Spaß-Befehle: nur eingeschaltet; Stimmen, Entscheidung, Grenzen; eigene Befehle nicht verdeckt', async () => {
    const f = fakes(); await seen(f);
    f.PL._data().rooms[tg] = { cmds: { zufall: 'eigener' } };   // schon früher angelegt
    await f.say(5, '/zufall'); assert.strictEqual(f.sent().at(-1), 'eigener');
    await f.say(5, '/vorschlag Eis'); assert.deepStrictEqual(f.R._data().suggestions, []);
    await f.op('extras_set', tg, { fun: true, suggest: true });
    await f.say(5, '/zufall 3 3'); assert.match(f.sent().at(-1), /<b>3<\/b>/);
    await f.say(5, '/vorschlag Mehr @alle Eis');
    const s = f.R._data().suggestions[0];
    assert.match(f.sent().at(-1), /Vorschlag #1<\/b> von U5\nMehr alle Eis/);
    await f.press(6, 'sg:' + s.id + ':up'); await f.press(7, 'sg:' + s.id + ':down'); await f.press(7, 'sg:' + s.id + ':up');
    assert.deepStrictEqual([s.up, s.down], [['6', '7'], []]);
    await f.say(5, '/vorschlag b'); await f.say(5, '/vorschlag c'); await f.say(5, '/vorschlag d'); assert.match(f.sent().at(-1), /Höchstens 3/);
    await f.op('sg_do', tg, { id: s.id, what: 'yes' }); assert.match(f.sent().at(-1), /#1 angenommen/);
    f.step(91 * 86400000); await f.R.tick(); assert.deepStrictEqual(f.R._data().suggestions, []);
});

test('Termine: Erinnerung einmal, Absage nur wenn der Termin noch erscheinen müsste; Quelle weg = nichts; Neustart doppelt nichts', async () => {
    const f = fakes(); await seen(f);
    const at = m => Math.floor(f.now() / 1000) + m * 60;
    f.src.events = [{ title: 'Treffen', start: at(90) }, { title: 'Fest', start: at(3000) }];
    await f.op('events_set', tg, { remind: true, cancel: true, minutes: 60 });
    const run = async R => { f.step(5 * 60000); await (R || f.R).tick(); };
    f.calls.length = 0; await run(); assert.deepStrictEqual(f.sent(), []);
    for (let i = 0; i < 8; i++) await run();
    assert.strictEqual(f.sent().filter(x => /Gleich: <b>Treffen/.test(x)).length, 1);
    f.R.flush(); await run(f.again()); assert.strictEqual(f.sent().filter(x => /Gleich/.test(x)).length, 1);
    const R = f.again();
    f.src.fail = true; await run(R); assert.ok(!f.sent().some(x => /Abgesagt/.test(x)));
    f.src.fail = false; f.src.events = []; await run(f.again()); 
    assert.strictEqual(f.sent().filter(x => /Abgesagt.*Fest/.test(x)).length, 1);
});

test('Entwickler-Feeds: nur Neues, ohne Nachholen; Eingaben geprüft; 18+-Gruppen und ohne Heim-Server nichts davon', async () => {
    const f = fakes(); await seen(f);
    await assert.rejects(f.op('devfeed_set', tg, { repos: ['../etc'] }), /besitzer\/name/);
    await f.op('devfeed_set', tg, { repos: ['a/b'] });
    f.calls.length = 0; f.step(11 * 60000); await f.R.tick(); assert.deepStrictEqual(f.sent(), []);
    f.src.releases = [{ id: '2', name: 'v2', url: 'https://github.com/a/b/releases/2' }, ...f.src.releases];
    f.step(11 * 60000); await f.R.tick(); assert.strictEqual(f.sent().length, 1); assert.match(f.sent()[0], /b v2/);
    for (const name of ['levels_set', 'gw_start', 'extras_set']) await assert.rejects(f.op(name, 'telegram:-200', { on: true }), /Unbekannter Raum/);
    const g = fakes({ nohome: true }); g.R.hooks('telegram');
    await g.say(5, '/rang'); await g.say(5, '/8ball x'); await g.say(5, '/vorschlag y'); await g.say(5, '/teilnehmen');
    assert.deepStrictEqual([g.sent(), g.R._data().xp, g.R._data().suggestions], [[], {}, []]);
    assert.ok(!g.PL.describe().some(([n]) => ['rang', 'vorschlag', '8ball', 'teilnehmen'].includes(n)));
});
