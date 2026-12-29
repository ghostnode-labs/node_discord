'use strict';
// Nacharbeit zur Etappe 4 (Prüfbefunde) – nur Attrappen.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { fakes, settle, res } = require('./fake-plat');
const bild = require('../bild');
const { locked } = require('../vorlagen');

const mx = 'matrix:!ok:x', team = 'telegram:-300';
const DAY = 86400000;
async function setup() {
    const f = fakes();
    f.M.admin.struct.connected = () => true;
    await f.seen();
    await f.op('ticket_set', team, { on: true, confirm: true });
    await f.op('ticket_set', mx, { on: true, team: ['@mod:x', '@chef:x'], confirm: true });
    f.calls.length = 0;
    f.list = () => f.R._data().tickets.list;
    f.to = c => f.calls.filter(x => x[0] === 'sendMessage' && String(x[1].chat_id) === String(c)).map(x => x[1].text);
    f.topic = (th, from, text, extra) => f.say(from, text, '-300', Object.assign({ is_topic_message: true, message_thread_id: th }, extra));
    f.leaves = () => f.mx.filter(c => c[1].endsWith('/leave'));
    f.leaveFails = () => { f.hk.mx = (m, p) => (p.endsWith('/leave') ? res(500, { errcode: 'M_UNKNOWN' }) : null); };
    f.ticket = async () => { await f.mxSay('@mia:x', '!ticket'); await settle(60); return f.list().at(-1); };
    f.apply = async (json, extra) => { await f.op('tpl_apply', '', Object.assign({ json: JSON.stringify(json), confirm: true }, extra)); await settle(150); return (await f.op('tpl_get', '')).runs[0]; };
    return f;
}
const LAYOUT = { format: 'ghostnode-discord-layout', version: 1, name: 'Haus', categories: [{ name: 'A', channels: [{ name: 'eins', type: 'text' }, { name: 'zwei', type: 'text' }] }] };
const flood = (f, user, n, base) => f.T._t.handle(Array.from({ length: n }, (_, i) => ({ update_id: base + i, message: f.msg(user, 'spam ' + i, String(user)) })));

test('1a: Weiterleiten begrenzt je Ticket und je Team-Gruppe, vor jeder Prüfung; Team und Schließen bleiben frei', async () => {
    const f = await setup();
    for (const u of [5, 6, 7]) await f.dm(u, '/ticket');
    f.step(61000); f.calls.length = 0;
    await flood(f, 5, 40, 8000); await settle();
    assert.strictEqual(f.to(-300).length, 8);
    assert.ok(f.calls.filter(c => c[0] === 'getChat').length <= 8, 'darüber keine Prüfung der Gruppe');
    assert.strictEqual(f.to(5).filter(x => /Zu viele/.test(x)).length, 1);
    await flood(f, 6, 10, 8100); await flood(f, 7, 10, 8200); await settle();
    assert.strictEqual(f.to(-300).length, 12, 'ab 10 nur noch Tickets mit weniger als 2 Nachrichten');
    await f.topic(f.list()[0].thread, 9, 'Antwort'); assert.ok(f.to(5).includes('🛟 Team: Antwort'));
    await f.dm(5, '/ticket schliessen'); assert.strictEqual(f.list()[0].state, 'closed');
    f.step(61000); await f.dm(6, 'später'); assert.ok(f.to(-300).includes('👤 Person: später'));
});

test('1b: !ticket Gesperrter oder mit offenem Ticket löst keine Prüfungen aus', async () => {
    const f = await setup();
    await f.mxSay('@mia:x', 'hallo');   // Freigabe ist gemerkt
    await f.op('ticket_block', mx, { user: 'matrix:@mia:x', confirm: true });
    let site = 0; f.hk.site = () => { site++; }; f.mx.length = 0;
    const ev = Array.from({ length: 30 }, (_, i) => ({ type: 'm.room.message', event_id: '$z' + i, sender: '@mia:x', origin_server_ts: f.now(), content: { msgtype: 'm.text', body: '!ticket' } }));
    await f.sync('!ok:x', ev); await settle(150);
    assert.strictEqual(site, 0);
    assert.ok(f.mx.length <= 2, 'nur die eine Antwort: ' + f.mx.length);
    assert.match(f.mxSent('!ok:x').at(-1), /keine Tickets/);
});

test('2: nicht weitergeleitete Nachrichten eines offenen Tickets werden gemeldet, nie still', async () => {
    const f = await setup(); await f.dm(5, '/ticket'); const t = f.list()[0]; f.calls.length = 0;
    const late = f.msg(5, 'wichtig', '5'); late.date -= 700;
    await f.update({ message: late });
    assert.ok(!f.to(-300).length); assert.match(f.to(5).join(), /Nicht zugestellt – bitte noch einmal senden/);
    const l2 = f.msg(9, 'Antwort', '-300', { is_topic_message: true, message_thread_id: t.thread }); l2.date -= 700;
    await f.update({ message: l2 });
    assert.match(f.to(-300).join(), /Nicht zugestellt/); assert.strictEqual(f.to(5).length, 1);
    // ohne Ticket: kein Hinweis
    f.calls.length = 0; const x = f.msg(8, 'x', '8'); x.date -= 700; await f.update({ message: x }); assert.deepStrictEqual(f.sent(), []);
});

test('3: scheitert das Verlassen, wird erneut versucht; „left“ erst nach Erfolg; Meldungen ehrlich', async () => {
    const f = await setup(); const t = await f.ticket();
    await f.mxSay('@mia:x', '!ticket schliessen', t.room);
    f.leaveFails(); f.step(DAY * 1.1); await f.R.tick(); await settle();
    assert.ok(!t.left);
    f.hk.mx = null; f.mx.length = 0; f.step(3600000); await f.R.tick(); await settle();
    assert.strictEqual(f.leaves().length, 1); assert.strictEqual(t.left, true);
    f.leaveFails(); f.hk.created = () => { f.hk.site = () => ({ allowed: false }); };
    await assert.rejects(f.op('str_create', '', { name: 'X', confirm: true }), /noch in (dem|diesem) Raum/);
    await assert.rejects(f.R.handle({ op: 'leave', key: mx, confirm: true }, 'Luna'), /500|Unbekannter/);
});

test('3: Rückgängig behält Räume, die sich nicht verlassen lassen', async () => {
    const f = await setup(); const run = await f.apply(LAYOUT);
    f.leaveFails(); await f.op('tpl_undo', '', { id: run.id, confirm: true }); await settle(150);
    const r = (await f.op('tpl_get', '')).runs[0];
    assert.strictEqual(r.made, 3); assert.match(r.report, /0 Räume zurückgenommen, 3 bleiben/);
});

test('4: Raum ist sofort nach dem Anlegen gemerkt; gescheiterte Einladungen stehen in der Meldung', async () => {
    const f = await setup(); let snap;
    f.hk.mx = (m, p) => { if (p.endsWith('/invite') && /!neu2/.test(p)) { snap = snap || JSON.parse(fs.readFileSync(f.file, 'utf8')).tpl[0].created.map(c => c.id); return res(403, { errcode: 'M_FORBIDDEN' }); } return null; };
    const r = await f.apply(LAYOUT, { invites: ['@mia:x'] });
    assert.ok(snap.includes('!neu2:x'), JSON.stringify(snap));
    assert.match(r.report, /Nicht eingeladen.*@mia:x/);
});

test('5: Schließen und Schreibschutz werden wiederholt', async () => {
    const f = await setup(); await f.dm(5, '/ticket');
    f.hk.tg = m => (m === 'closeForumTopic' ? res(500, {}) : null);
    await f.op('ticket_close', team, { n: 1, confirm: true });
    f.hk.tg = null; f.calls.length = 0; await f.R.tick(); await settle();
    assert.strictEqual(f.calls.filter(c => c[0] === 'closeForumTopic').length, 1);
    const t = await f.ticket();
    f.hk.mx = (m, p) => (m === 'PUT' && /power_levels/.test(p) ? res(500, {}) : null);
    await f.op('ticket_close', mx, { n: t.n, confirm: true });
    f.hk.mx = null; await f.R.tick(); await settle();
    assert.strictEqual(f.get(t.room, 'm.room.power_levels').content.events_default, 100);
});

test('5: Telegram ohne Verbindung wird nie wegen Ruhe geschlossen', async () => {
    const f = await setup(); await f.dm(5, '/ticket');
    f.T.admin.struct.connected = () => false; f.step(15 * DAY); await f.R.tick(); await settle();
    assert.strictEqual(f.list()[0].state, 'open');
});

test('5: nach Schließen während des Anlegens keine weiteren Einladungen', async () => {
    const f = await setup(); let k = 0;
    f.hk.mx = async (m, p) => { if (p.endsWith('/invite') && !k++) { f.mxSay('@mia:x', '!ticket schliessen'); await settle(80); } return null; };
    await f.mxSay('@mia:x', '!ticket'); await settle(300);
    assert.strictEqual(f.list()[0].state, 'closed');
    assert.strictEqual(f.mx.filter(c => c[1].endsWith('/invite')).length, 1);
});

test('6: Machtstufe wird auf dem frisch gelesenen Stand erneut geprüft und danach kontrollgelesen', async () => {
    const f = await setup();
    f.hk.mx = (m, p) => { if (p.endsWith('/state/m.room.member/@mia:x')) { const c = f.get('!ok:x', 'm.room.power_levels'); c.content = JSON.parse(JSON.stringify(c.content)); c.content.users['@mia:x'] = 100; } return null; };
    await assert.rejects(f.op('str_role', mx, { user: '@mia:x', level: 50, confirm: true }), /Gleich- oder Höhergestellte/);
    assert.ok(!f.mx.some(c => c[0] === 'PUT' && /power_levels/.test(c[1])));
    f.hk.mx = (m, p) => (m === 'PUT' && /power_levels/.test(p) ? res(200, { event_id: '$ohne_wirkung' }) : null);
    await assert.rejects(f.op('str_role', mx, { user: '@mod:x', level: 0, confirm: true }), /nicht übernommen/);
});

test('7: Dateirechte 0600; Ticket-Zähler und Sperrliste überstehen eine beschädigte rooms.json', async () => {
    const f = await setup(); await f.dm(5, '/ticket');
    await f.op('ticket_block', mx, { user: 'telegram:6', confirm: true });
    f.R.flush(); fs.chmodSync(f.file, 0o644); f.R.flush();
    assert.strictEqual(fs.statSync(f.file).mode & 0o777, 0o600);
    fs.writeFileSync(f.file, '{kaputt');
    const d = f.again()._data().tickets;
    assert.strictEqual(d.seq, 1); assert.deepStrictEqual(Object.keys(d.blocked), ['telegram:6']);
});

test('8: gesperrter Raum verliert seine Ticket-Einstellung', async () => {
    const f = await setup();
    await f.sync('!ok:x', [{ type: 'dev.ghostnode-labs.adult', state_key: '', content: {}, sender: '@chef:x' }]);
    assert.strictEqual(f.R._data().tickets.rooms[mx], undefined);
    f.tgChats['-300'].x = 1; f.T._t.cache.clear(); f.hk.site = a => (a === 'telegram.chat_allowed' ? { allowed: false } : null);
    await f.say(9, '/hilfe', '-300'); assert.strictEqual(f.R._data().tickets.team, '');
});

test('9: eine Seite mit „end“ ist nicht sicher leer', async () => {
    const f = await setup(); const used = () => f.M.admin.struct.used('!ok:x');
    f.hk.mx = (m, p) => (p.endsWith('/messages') ? res(200, { chunk: [], end: 't' + Math.random() }) : null);
    assert.strictEqual(await used(), true);
    let n = 0; f.hk.mx = (m, p) => (p.endsWith('/messages') ? res(200, n++ ? { chunk: [{ type: 'm.room.message', sender: '@a:x' }] } : { chunk: [{ type: 'm.room.message', sender: '@bot:x' }], end: 'a' }) : null);
    assert.strictEqual(await used(), true); assert.strictEqual(n, 2);
    n = 0; f.hk.mx = (m, p) => (p.endsWith('/messages') ? res(200, n++ ? { chunk: [] } : { chunk: [{ type: 'm.room.message', sender: '@bot:x' }], end: 'a' }) : null);
    assert.strictEqual(await used(), false);
});

test('10: Namensfilter erkennt die gemeldeten Schreibweisen', () => {
    for (const x of ['afterdark', 'After Dark', 'erwachsene', 'ɴsꜰᴡ', 'n.s.f.w', 'n s f w', 'kink', 'hentai', 'lewd', 'erotik', 'e18', 'over18', '18-only', '1️⃣8️⃣']) assert.ok(locked(x), x);
    for (const x of ['regeln', 'abi2018', 'raum-1800', 'link ink', 'blinker', 'gta']) assert.ok(!locked(x), x);
});

test('11: Maße der Einzelbilder in GIF und animiertem WebP', () => {
    const gif = (w, h) => Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0, 0, 0]), Buffer.from([0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 2, 1, 0, 0]), Buffer.from([0x3b])]);
    assert.ok(bild.clean(gif(1, 1), 1e6)); assert.throws(() => bild.clean(gif(65535, 65535), 1e6), /Pixel/);
    const rchunk = (t, d) => { const h = Buffer.alloc(8); h.write(t, 0, 'latin1'); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, Buffer.alloc(d.length & 1)]); };
    const webp = (head, inner) => { const b = rchunk('ANMF', Buffer.concat([head, rchunk('VP8L', inner)])), h = Buffer.from('RIFF....WEBP'); h.writeUInt32LE(b.length + 4, 4); return Buffer.concat([h, b]); };
    const big = Buffer.alloc(16); big.writeUIntLE(65534, 6, 3);
    assert.throws(() => bild.clean(webp(big, Buffer.from([0x2f, 0, 0, 0, 0])), 1e6), /Pixel/);
    assert.throws(() => bild.clean(webp(Buffer.alloc(16), Buffer.from([0x2f, 0xff, 0xff, 0xff, 0x0f])), 1e6), /Pixel/);
});

test('12: Löschen nennt den bleibenden Verlauf; „restricted“ ohne Mitgliedschaft ist nicht in der Gruppe', async () => {
    const f = await setup(); await f.dm(5, '/ticket');
    f.step(3000); await f.dm(5, '/meinedaten loeschen');
    assert.match(f.sent().filter(x => /Ticket-Zuordnung/.test(x)).at(-1), /Verlauf.*bleibt/);
    f.members[8] = { status: 'restricted', is_member: false };
    await assert.rejects(f.op('str_admin', 'telegram:-100', { user: '8', rights: ['can_pin_messages'], confirm: true }), /nicht in der Gruppe/);
});

test('Gesamtgrenze: Vielschreiber blockieren andere nicht; neue Tickets sind je Minute begrenzt', async () => {
    const f = await setup();
    for (const u of [5, 6, 7, 8]) await f.dm(u, '/ticket');
    f.step(61000); let ok = 0;
    for (let i = 0; i < 10; i++) {
        for (const u of [5, 6, 7]) await flood(f, u, 12, 9000 + i * 100 + u * 13);
        await f.dm(8, 'ehrlich ' + i); await settle();
        if (f.to(-300).includes('👤 Person: ehrlich ' + i)) ok++;
        f.step(61000);
    }
    assert.strictEqual(ok, 10);
    f.calls.length = 0;
    await f.T._t.handle(Array.from({ length: 30 }, (_, i) => ({ update_id: 20000 + i, message: f.msg(20 + i, '/ticket', String(20 + i)) }))); await settle(60);
    assert.strictEqual(f.calls.filter(c => c[0] === 'createForumTopic').length, 5);
    assert.match(f.to(49).join(), /in einer Minute/);
    f.step(61000); await f.dm(49, '/ticket'); assert.match(f.to(49).join(), /ist offen/, 'die Ablehnung zählt nicht als Versuch');
});

test('Team-Gruppe nicht nutzbar: Aufräumen fragt nicht in jedem Takt', async () => {
    const f = await setup(); await f.dm(5, '/ticket'); const t = f.list()[0];
    t.state = 'closed'; t.closed = f.now(); t.cleanup = true;
    f.hk.tg = (m, b) => (m === 'getChat' ? res(400, { ok: false, description: 'x' }) : null);
    const real = f.calls.length; let n = 0;
    for (let i = 0; i < 20; i++) { f.step(15000); await f.R.tick(); await settle(); }
    n = f.calls.slice(real).filter(c => c[0] === 'getChat').length;
    assert.ok(n <= 3, 'Abfragen: ' + n);
});

test('Team schreibt in das Thema eines geschlossenen Tickets: Hinweis statt Stille, nichts an die Person', async () => {
    const f = await setup(); await f.dm(5, '/ticket'); const t = f.list()[0];
    await f.dm(5, '/ticket schliessen'); f.calls.length = 0;
    await f.topic(t.thread, 9, 'noch da?'); await f.topic(t.thread, 9, 'hallo?');
    assert.strictEqual(f.to(-300).filter(x => /ist geschlossen – nicht weitergeleitet/.test(x)).length, 1);
    assert.strictEqual(f.to(5).length, 0);
});

test('Namensfilter: Datum und Version gehen durch, Altersangaben nie', () => {
    for (const n of ['Version 1.8', '1.8. Sommerfest', '18.12. Treffen', 'Patch 18.1', 'Start 18:30']) assert.ok(!locked(n), n);
    for (const n of ['18', '18+', '1.8+', '1 8', 'ab 18', 'nsfw 1.8', 'A d u l t', 'adult 1.8', 'n.s.f.w']) assert.ok(locked(n), n);
});
