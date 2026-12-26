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
    const ctl = { gone: '' }, hk = {};
    const clock = () => t, calls = [], mxSent = [], logs = [];
    const chats = { '-100': { id: -100, type: 'supergroup', title: 'Testgruppe' }, '-200': { id: -200, type: 'supergroup', title: 'Geheim', username: 'geheim' } };
    const src = { events: [], releases: [{ id: '1', name: 'v1', url: 'https://github.com/a/b/releases/1' }], fail: false };
    const tgFetch = async (u, init) => {
        const method = u.split('/').pop(), p = JSON.parse(init.body || '{}'); calls.push([method, p]);
        if (hk.tg) { const r = await hk.tg(method, p); if (r) return r; }
        const ok = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
        if (method === 'getChat') return ok(chats[p.chat_id]);
        if (method === 'getChatMember') return ok({ status: String(p.user_id) === ctl.gone ? 'left' : 'administrator', can_delete_messages: true, user: { id: p.user_id } });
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
    const site = { call: async () => { if (hk.site) await hk.site(); return { allowed: true }; } };
    const PL = platform.create({ H: {}, WH: {}, now: clock, log: () => {} });
    const adult = { tgChatOk: c => c.username === 'geheim' || String(c.id) === '-200', tgKnows: () => false, tgSeen: async () => {} };
    const T = telegram.create({ cfg: { token: '123456:' + 'a'.repeat(35) }, fetchFn: tgFetch, site, platform: PL, adult, log: (...a) => logs.push(a.join(' ')), now: clock });
    T._t.setId(99);
    const M = matrix.create({ cfg: { homeserver: 'https://matrix.example', token: 'tok' }, fetchFn: mxFetch, site, platform: PL, log: (...a) => logs.push(a.join(' ')), now: clock });
    M._t.setMe('@bot:x'); M._t.joined.add('!ok:x');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-com-')), 'rooms.json');
    const env = { HOME_GUILD_ID: o.nohome ? '' : HOME, OWNER_ID: '700000000000000001' };
    const again = () => rooms.create({ platform: PL, tg: T, mx: M, file, log: (...a) => logs.push(a.join(' ')), now: clock, env: () => env, botGuilds: () => [HOME], redrawMs: 20, drawWaitMs: 100,
        sources: { events: async () => { if (src.fail) throw new Error('weg'); return src.events; }, releases: async () => src.releases } });
    const R = again();
    const sent = () => calls.filter(c => c[0] === 'sendMessage').map(c => c[1].text);
    const say = async (from, text, chat = '-100') => { t += 3000; await T._t.handle([{ update_id: ++mid, message: { message_id: mid, date: Math.floor(t / 1000), chat: chats[chat], from: { id: from, first_name: 'U' + from }, text } }]); await settle(); };
    const sync = async events => { t += 3000; await M._t.handleSync({ rooms: { join: { '!ok:x': { timeline: { events } } } } }, false); await settle(); };
    const mxSay = (sender, body) => sync([{ type: 'm.room.message', event_id: '$e' + (++mid), sender, origin_server_ts: t, content: { msgtype: 'm.text', body } }]);
    const press = async (from, data, chat = '-100') => { await T._t.handle([{ update_id: ++mid, callback_query: { id: 'c' + mid, data, from: { id: from, first_name: 'U' + from }, message: { message_id: 1, chat: chats[chat] } } }]); };
    const op = (name, key, b) => R.handle(Object.assign({ op: name, key }, b), 'Luna');
    return { hk, env, set gone(v) { ctl.gone = v; }, R, PL, T, M, again, calls, mxSent, logs, src, file, sent, say, sync, mxSay, press, op, step: ms => { t += ms; }, now: clock };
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
    await f.press(5, 'gw:' + g.id); await f.press(8, 'gw:' + g.id, '-200'); await new Promise(r => setTimeout(r, 60));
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
    f.src.fail = false; f.src.events = [{ title: 'Später', start: at(9000) }]; const R2 = f.again(); for (let i = 0; i < 3; i++) await run(R2);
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

// ---------------- Nach der Prüfung von efd0ab4 ----------------
const kurz = (ms = 60) => new Promise(r => setTimeout(r, ms));
const minuten = (f, m) => Math.floor(f.now() / 1000) + m * 60;

test('M4: Absage erst nach drei Abrufen; leere Liste nie; umbenannt ist nicht abgesagt; cancelled sofort und nie angekündigt', async () => {
    const f = fakes(); await seen(f);
    const a = { title: 'A', start: minuten(f, 5000) }, b = { title: 'B', start: minuten(f, 6000) }, c = { title: 'C', start: minuten(f, 7000) };
    f.src.events = [a, b, c];
    await f.op('events_set', tg, { remind: true, cancel: true, minutes: 60 });
    const run = async () => { f.step(5 * 60000); await f.R.tick(); };
    const abgesagt = () => f.sent().filter(x => /Abgesagt/.test(x));
    await run(); f.src.events = []; for (let i = 0; i < 5; i++) await run(); assert.deepStrictEqual(abgesagt(), [], 'leere Liste');
    f.src.events = [a, c]; await run(); await run(); assert.deepStrictEqual(abgesagt(), [], 'erst beim dritten Mal');
    f.src.events = [a, b, c]; await run(); f.src.events = [a, c]; await run(); await run(); assert.deepStrictEqual(abgesagt(), [], 'Zähler beginnt neu');
    await run(); assert.strictEqual(abgesagt().length, 1);
    f.src.events = [{ title: 'A berichtigt', start: a.start }, c]; for (let i = 0; i < 4; i++) await run(); assert.strictEqual(abgesagt().length, 1, 'umbenannt');
    f.src.events = [{ title: 'A berichtigt', start: a.start }, Object.assign({ cancelled: true }, c), { title: 'D', start: minuten(f, 30), cancelled: true }]; await run(); await run();
    assert.strictEqual(abgesagt().length, 3, f.sent().join(' | '));
    assert.ok(!f.sent().some(x => /Gleich/.test(x)), 'abgesagte nie ankündigen');
});

test('M4b: /termine kennzeichnet Abgesagtes; Auto-Posts kündigen es nicht an', async () => {
    const W = require('../website').create({ rest: async () => ({}), log: () => {}, store: new (require('../store').Store)(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-t-'))), botId: () => '1', site: { call: async () => ({ items: [{ title: 'Fest', start: 2e9, cancelled: true }, { title: 'Treff', start: 2e9 }] }) } });
    const text = (await W.H.termine({ guild_id: '1' }, {})).embeds[0].description;
    assert.match(text, /~~Fest~~ \(abgesagt\)/); assert.match(text, /\*\*Treff\*\*/);
    assert.match(platform.render({ content: '~~Fest~~ (abgesagt)' }).html, /<s>Fest<\/s>/);
    const f = fakes(); await seen(f);
    await f.op('auto_set', tg, { events: true });
    const run = async () => { f.step(5 * 60000); await f.R.tick(); };
    f.src.events = []; await run(); f.src.events = [{ title: 'Weg', start: minuten(f, 500), cancelled: true }, { title: 'Da', start: minuten(f, 600), cancelled: false }]; await run();
    assert.strictEqual(f.sent().filter(x => /Neuer Termin/.test(x)).length, 1); assert.ok(!f.sent().some(x => /Weg/.test(x)));
});

test('M5: Knopfdrücke werden sofort eingetragen und beantwortet, Zähler gesammelt; auch 300 auf einmal', async () => {
    const f = fakes(); await seen(f);
    await f.op('gw_start', tg, { prize: 'X', minutes: 60 });
    const g = f.R._data().giveaways[0];
    f.calls.length = 0;
    await f.T._t.handle(Array.from({ length: 300 }, (_, i) => ({ update_id: 9000 + i, callback_query: { id: 'q' + i, data: 'gw:' + g.id, from: { id: 1000 + i, first_name: 'n' }, message: { message_id: 1, chat: { id: -100, type: 'supergroup' } } } })));
    assert.strictEqual(Object.keys(g.entrants).length, 300);
    assert.strictEqual(f.calls.filter(c => c[0] === 'answerCallbackQuery').length, 300);
    await kurz(350);
    assert.strictEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')).giveaways[0].entrants['1299'], 'n', 'gleich gespeichert');
    const edits = f.calls.filter(c => c[0] === 'editMessageReplyMarkup');
    assert.ok(edits.length >= 1 && edits.length <= 2, String(edits.length));
    assert.match(edits.at(-1)[1].reply_markup.inline_keyboard[0][0].text, /300/);
});

test('M6: meinedaten nennt eigene Vorschläge mit Text und abgegebene Stimmen', async () => {
    const f = fakes(); await seen(f); await f.op('extras_set', tg, { suggest: true });
    await f.say(5, '/vorschlag Mehr Eis'); await f.say(6, '/vorschlag Weniger Regen');
    const [, b] = f.R._data().suggestions;
    await f.press(5, 'sg:' + b.id + ':down');
    await f.say(5, '/meinedaten');
    const t = f.sent().at(-1);
    assert.match(t, /#1: Mehr Eis/); assert.match(t, /#2 👎/); assert.match(t, /außer Vorschlägen, die du selbst einreichst/); assert.ok(!/Regen/.test(t));
});

test('Gewinnspiel: zweites von Hand beendet, Ausgetretene, Prüfzahl ganz, gleiche Namen, austreten, verfällt ohne Heim-Server', async () => {
    const f = fakes(); await seen(f);
    for (const prize of ['Eins', 'Zwei']) await f.op('gw_start', tg, { prize, winners: 1, minutes: 10 });
    const [a, b] = f.R._data().giveaways;
    assert.ok(f.sent().at(-1).includes(crypto.createHash('sha256').update(b.seed).digest('hex')));
    await f.say(5, '/teilnehmen zurueck'); assert.match(f.sent().at(-1), /bei keinem/);
    for (const id of [5, 6]) { await f.press(id, 'gw:' + a.id); await f.press(id, 'gw:' + b.id); }
    await f.press(7, 'gw:' + b.id); await f.press(8, 'gw:' + b.id);
    a.entrants['5'] = a.entrants['6'] = 'Kim';
    const dash = await f.op('giveaways', tg, {}); assert.ok(dash.giveaways.length === 2);
    await f.say(5, '/teilnehmen zurueck'); assert.match(f.sent().at(-1), /nicht mehr dabei \(Eins, Zwei\)/);
    await f.press(5, 'gw:' + a.id); a.entrants['5'] = 'Kim';
    const order = f.R._data() && ['5', '6'].map(id => [crypto.createHash('sha256').update(a.seed + '|' + id).digest('hex'), id]).sort().map(x => x[1]);
    f.gone = order[0];
    f.step(11 * 60000);
    const send = f.T.admin.send; let mal = 0;
    f.T.admin.send = async (ref, msg) => { if (/Auslosung/.test(msg.text) && !mal++) await f.op('gw_end', tg, { id: b.id }).catch(() => {}); return send(ref, msg); };
    await f.R.tick(); f.T.admin.send = send;
    assert.deepStrictEqual([b.round, b.drawn.length], [1, 1], 'nur einmal gezogen');
    assert.deepStrictEqual(a.drawn, [order[1]], 'wer weg ist, gewinnt nicht');
    assert.match((await f.op('giveaways', tg, {})).giveaways.find(g => g.id === a.id).drawn[0], /Kim \(\d\)/);
    const g = fakes(); await seen(g); await g.op('gw_start', tg, { prize: 'X', minutes: 5 });
    g.env.HOME_GUILD_ID = ''; g.step(31 * 86400000); await g.R.tick();
    assert.deepStrictEqual(g.R._data().giveaways, []);
});

test('GhostChat: zurückgenommene Reaktion trägt aus; abgelehnte Gruppe verliert alles; Tagesgrenze bleibt nach meinedaten', async () => {
    const f = fakes(); await seen(f);
    await f.op('gw_start', mx, { prize: 'X', minutes: 10 }); const g = f.R._data().giveaways[0];
    await f.sync([{ type: 'm.reaction', event_id: '$r1', sender: '@a:x', content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: g.msg, key: '🎉' } } }]);
    assert.ok(g.entrants['@a:x']);
    await f.sync([{ type: 'm.room.redaction', event_id: '$z', sender: '@a:x', redacts: '$r1', content: {} }]);
    assert.ok(!g.entrants['@a:x']);
    await f.op('levels_set', tg, { on: true }); await f.op('extras_set', tg, { suggest: true }); await f.say(5, 'x'); await f.say(5, '/vorschlag a');
    for (const t of ['b', 'c']) await f.say(5, '/vorschlag ' + t);
    await f.say(5, '/meinedaten loeschen'); await f.say(5, '/vorschlag d'); assert.match(f.sent().at(-1), /Höchstens 3/);
    await f.say(6, 'y'); f.R.hooks('telegram').refused('-100');
    assert.deepStrictEqual([f.R._data().xp[tg], f.R._data().suggestions.filter(s => s.key === tg)], [undefined, []]);
});

test('Entwickler-Feeds: strenge Namen, Gesamtgrenze, eigenes Kontingent ohne die Discord-Feeds anzuhalten', async () => {
    const f = fakes(); await seen(f);
    for (const repo of ['../x', 'a/..', './a', 'a/.', 'a/b\nc', 'a/b/c']) await assert.rejects(f.op('devfeed_set', tg, { repos: [repo] }), /besitzer\/name/, repo);
    for (let i = 0; i < 15; i += 3) f.R._data().rooms['telegram:-' + (500 + i)] = { welcome: { on: false, text: '' }, auto: { release: false, events: false, status: false, rss: [] }, e3: { repos: ['o/r' + i, 'o/r' + (i + 1), 'o/r' + (i + 2)] } };
    await assert.rejects(f.op('devfeed_set', tg, { repos: ['neu/eins'] }), /höchstens 15/);
    let n = 0;
    const DF = require('../devfeed').create({ rest: async () => ({}), log: () => {}, store: new (require('../store').Store)(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-df-'))), env: () => ({}), fetch: async () => { n++; return { ok: false, status: 403, headers: { get: k => ({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9999999999' })[k] || null }, json: async () => ({}) }; } });
    await assert.rejects(DF.releases('a/b')); await assert.rejects(DF.releases('a/c'), /Kontingent/); assert.strictEqual(n, 1);
    await assert.rejects(DF._test.gh('/repos/a/b/releases'), /GitHub-Kontingent|GitHub meldet/); assert.strictEqual(n, 2, 'Discord-Feeds fragen weiter');
});

// ---------------- Nachprüfung E3 ----------------
const react = (f, user, id, target) => f.sync([{ type: 'm.reaction', event_id: id, sender: user, content: { 'm.relates_to': { rel_type: 'm.annotation', event_id: target, key: '🎉' } } }]);
const redact = (f, user, id) => f.sync([{ type: 'm.room.redaction', event_id: '$r' + id + user, sender: user, redacts: id }]);
const leftReply = () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { status: 'left', user: { id: 1 } } }) });
const tgGw = async (f, ids, winners = 1) => {
    await seen(f); await f.op('gw_start', tg, { prize: 'Preis', winners, minutes: 5 });
    const g = f.R._data().giveaways.at(-1);
    for (const id of ids) g.entrants[id] = 'N' + id;
    f.step(6 * 60000); f.calls.length = 0;
    return g;
};
const results = f => f.sent().filter(t => /Auslosung|neu gezogen/.test(t));

test('S1: Raum während der Freigabe-Abfrage verlassen → Nachricht zählt nicht mehr', async () => {
    const f = fakes(); await f.op('levels_set', mx, { on: true });
    f.step(48 * 3600000);
    let go; f.hk.site = () => new Promise(r => { go = r; });
    await f.mxSay('@a:x', 'hallo');
    f.M._t.joined.delete('!ok:x'); f.hk.site = null; go(); await settle();
    assert.strictEqual((f.R._data().xp || {})[mx], undefined);
});

test('S2: nur die Person selbst trägt sich durch Zurücknehmen der Reaktion aus', async () => {
    const f = fakes(); await f.op('gw_start', mx, { prize: 'X', minutes: 60 });
    const g = f.R._data().giveaways[0];
    await react(f, '@a:x', '$re1', g.msg); assert.ok(g.entrants['@a:x']);
    await redact(f, '@mod:x', '$re1'); assert.ok(g.entrants['@a:x'], 'von anderen gelöscht: bleibt dabei');
    await redact(f, '@a:x', '$re1'); assert.ok(!g.entrants['@a:x']);
});

test('S3: Auslosung nennt die Zahl der Übersprungenen', async () => {
    const f = fakes(); const g = await tgGw(f, ['11', '12', '13'], 3);
    f.hk.tg = (m, p) => (m === 'getChatMember' && String(p.user_id) !== '13' ? leftReply() : null);
    await f.R.tick();
    assert.match(results(f)[0], /2 Gezogene übersprungen/); assert.deepStrictEqual(g.drawn, ['13']);
});

test('S3: während Prüfung und Ziehung gesperrt; der Takt wartet nicht; genau eine Meldung', async () => {
    const f = fakes(); const g = await tgGw(f, ['11', '12']);
    let go; const gate = new Promise(r => { go = r; });
    f.hk.tg = async (m, p) => { if (m === 'getChatMember' && [11, 12].includes(Number(p.user_id))) await gate; return null; };
    const first = await Promise.race([f.R.tick().then(() => 'fertig'), new Promise(r => setTimeout(() => r('hängt'), 1500))]);
    assert.strictEqual(first, 'fertig', 'Takt nicht aufgehalten');
    const again = await Promise.race([f.op('gw_redraw', tg, { id: g.id }).then(() => 'gezogen', e => e.message), new Promise(r => setTimeout(() => r('hängt'), 500))]);
    assert.match(again, /läuft gerade/);
    await f.R.tick();
    go(); await new Promise(r => setTimeout(r, 100));
    assert.strictEqual(results(f).length, 1); assert.strictEqual(g.round, 1);
});

test('S3: Absturz mitten in der Prüfung → nach dem Start wird genau einmal gezogen und gemeldet', async () => {
    const f = fakes(); const g = await tgGw(f, ['11', '12']);
    f.hk.tg = m => (m === 'getChatMember' ? new Promise(() => {}) : null);   // die alte Instanz kommt nie zurück
    f.R.tick(); await new Promise(r => setTimeout(r, 30)); f.R.flush();
    f.hk.tg = null;
    const R = f.again(); f.step(60000);
    await R.tick(); f.step(60000); await R.tick();
    assert.strictEqual(results(f).length, 1);
    assert.strictEqual(R._data().giveaways.find(x => x.id === g.id).drawn.length, 1);
});

test('S3: höchstens 100 Mitglieder-Abfragen je Ziehung', async () => {
    const f = fakes(); await tgGw(f, Array.from({ length: 150 }, (_, i) => String(1000 + i)), 1);
    let asked = 0; f.hk.tg = m => (m === 'getChatMember' ? (asked++, leftReply()) : null);
    await f.R.tick(); await new Promise(r => setTimeout(r, 200));
    assert.strictEqual(asked, 100);
    assert.match(results(f)[0], /100 Gezogene übersprungen/); assert.match(results(f)[0], /ohne Prüfung/);
});

test('S4: „teilnehmen zurueck“ und meinedaten löschen vergessen auch die gemerkte Reaktion', async () => {
    const f = fakes(); await f.op('gw_start', mx, { prize: 'X', minutes: 60 });
    const g = f.R._data().giveaways[0];
    await react(f, '@a:x', '$re1', g.msg);
    await f.mxSay('@a:x', '!teilnehmen zurueck');
    assert.deepStrictEqual(g.reacts, {});
    g.reacts['$alt'] = '@b:x';   // Reaktion gemerkt, Teilnahme schon weg
    await f.mxSay('@b:x', '!meinedaten loeschen');
    assert.deepStrictEqual(g.reacts, {});
});

test('S6: Gruppen-Umwandlung führt Punkte, Protokoll, Verwarnungen und Gesehene zusammen', async () => {
    const f = fakes(); await seen(f);
    const x = f.R._data(), a = 'telegram:-100', b = 'telegram:-300', t = f.now();
    x.xp = { [a]: { 5: { xp: 100, msgs: 4, last: t - 5000, name: 'A' }, 6: { xp: 1, msgs: 1, last: t } }, [b]: { 5: { xp: 20, msgs: 1, last: t, name: 'A' } } };
    x.modlog = { [a]: [{ at: t - 9000, action: 'warn', target: '5' }], [b]: [{ at: t - 100, action: 'mute', target: '6' }] };
    x.warns = { [a]: { 5: [{ at: t - 9000 }] }, [b]: { 5: [{ at: t - 100 }] } };
    x.members = { [a]: { 5: { last: t - 9000, name: 'alt' }, 7: { last: t } }, [b]: { 5: { last: t, name: 'neu' } } };
    f.R.hooks('telegram').moved('-100', '-300');
    assert.strictEqual(x.xp[b]['5'].xp, 120); assert.strictEqual(x.xp[b]['5'].msgs, 5); assert.ok(x.xp[b]['6']);
    assert.deepStrictEqual(x.modlog[b].map(e => e.action), ['mute', 'warn']);
    assert.strictEqual(x.warns[b]['5'].length, 2);
    assert.strictEqual(x.members[b]['5'].name, 'neu'); assert.ok(x.members[b]['7']);
    for (const k of ['xp', 'modlog', 'warns', 'members']) assert.strictEqual(x[k][a], undefined);
});
