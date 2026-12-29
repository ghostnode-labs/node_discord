'use strict';
// Etappe 4, Teil 1: Kanäle & Rollen, Bildprüfung – nur Attrappen.
const { test } = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const bild = require('../bild');
const { fakes, res } = require('./fake-plat');

const tg = 'telegram:-100', mx = 'matrix:!ok:x', space = 'matrix:!space:x';

const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); return b; };
const ihdr = (w, h) => { const d = Buffer.alloc(13); d.writeUInt32BE(w, 0); d.writeUInt32BE(h, 4); d[8] = 8; d[9] = 2; return chunk('IHDR', d); };
const PNG = (extra = [], w = 1, h = 1) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr(w, h), ...extra, chunk('IDAT', zlib.deflateSync(Buffer.alloc(4))), chunk('IEND', Buffer.alloc(0))]);
const rchunk = (t, d) => { const h = Buffer.alloc(8); h.write(t, 0, 'latin1'); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, Buffer.alloc(d.length & 1)]); };
const WEBP = chunks => { const b = Buffer.concat(chunks), h = Buffer.from('RIFF....WEBP'); h.writeUInt32LE(b.length + 4, 4); return Buffer.concat([h, b]); };

test('Bild: PNG, WebP, GIF verlieren alle Metadaten und Anhänge – auch in ANMF-Unterblöcken', () => {
    const p = bild.clean(Buffer.concat([PNG([chunk('tEXt', Buffer.from('a\0GEHEIM')), chunk('eXIf', Buffer.from('GEHEIM'))]), Buffer.from('GEHEIM-Anhang')]), 1e6);
    assert.strictEqual(p.type, 'image/png'); assert.ok(!p.data.includes('GEHEIM') && !p.data.includes('eXIf')); assert.ok(p.data.includes('IDAT'));
    const vp8x = Buffer.alloc(10); vp8x[0] = 0x3e;
    const frame = Buffer.concat([Buffer.alloc(16), rchunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0])), rchunk('EXIF', Buffer.from('GEHEIM')), rchunk('XMP ', Buffer.from('GEHEIM'))]);
    const w = bild.clean(WEBP([rchunk('VP8X', vp8x), rchunk('ANMF', frame), rchunk('EXIF', Buffer.from('GEHEIM')), rchunk('ICCP', Buffer.from('GEHEIM'))]), 1e6);
    assert.ok(!w.data.includes('GEHEIM') && !w.data.includes('EXIF') && w.data.includes('ANMF'));
    assert.strictEqual(w.data[20], 0x12, 'EXIF/XMP/ICC auch im Kopf abgemeldet');
    assert.strictEqual(w.data.readUInt32LE(4) + 8, w.data.length);
    const g = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0, 0, 0]), Buffer.from([0x21, 0xfe, 6]), Buffer.from('GEHEIM'), Buffer.from([0]),
        Buffer.from([0x21, 0xff, 11]), Buffer.from('XMP DataXMP'), Buffer.from([6]), Buffer.from('GEHEIM'), Buffer.from([0]),
        Buffer.from([0x21, 0xff, 11]), Buffer.from('NETSCAPE2.0'), Buffer.from([3, 1, 0, 0, 0]),
        Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b]), Buffer.from('GEHEIM')]);
    const c = bild.clean(g, 1e6);
    assert.ok(!c.data.includes('GEHEIM') && c.data.includes('NETSCAPE2.0') && c.data.at(-1) === 0x3b);
});

test('Bild: JPEG, SVG, zu groß und kaputte Dateien werden schnell abgelehnt', () => {
    for (const x of [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.alloc(0)]) assert.throws(() => bild.clean(x, 1e6));
    assert.throws(() => bild.clean(PNG(), 20), /zu groß/);
    assert.throws(() => bild.clean(PNG([], 100000, 1), 1e6), /Pixel/);
    const many = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr(1, 1)].concat(Array(20000).fill(chunk('tEXt', Buffer.alloc(0))));
    const t = Date.now();
    assert.throws(() => bild.clean(Buffer.concat(many), 1e7), /beschädigt/);
    const loop = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0, 0, 0, 0x21, 0xfe]), Buffer.alloc(1e6, 1)]);
    assert.throws(() => bild.clean(loop, 2e6), /beschädigt/);
    const huge = PNG(); huge.writeUInt32BE(0xfffffff0, 8);
    assert.throws(() => bild.clean(huge, 1e6));
    assert.throws(() => bild.clean(WEBP([rchunk('ANMF', Buffer.alloc(16))]), 1e6));
    assert.ok(Date.now() - t < 1500);
    assert.throws(() => bild.fromBase64('A'.repeat(2e6), 1000), /zu groß/);
});

test('GhostChat: Name, Thema, Bild – nur nach Bestätigung; Protokoll auch beim Fehlschlag', async () => {
    const f = fakes();
    await assert.rejects(f.op('str_set', mx, { what: 'name', value: 'Neu' }), /bestätigen/);
    await f.op('str_set', mx, { what: 'name', value: 'Neu', confirm: true });
    await f.op('str_set', mx, { what: 'topic', value: 'Thema', confirm: true });
    await f.op('str_set', mx, { what: 'avatar', image: PNG([chunk('tEXt', Buffer.from('GEHEIM'))]).toString('base64'), confirm: true });
    assert.strictEqual(f.get('!ok:x', 'm.room.name').content.name, 'Neu');
    assert.match(f.get('!ok:x', 'm.room.avatar').content.url, /^mxc:/);
    assert.ok(!f.mx.find(c => c[1] === '/upload')[2].includes('GEHEIM'), 'Metadaten vor dem Hochladen weg');
    f.hk.mx = (m, p) => (m === 'PUT' && p.includes('m.room.topic') ? res(403, { errcode: 'M_FORBIDDEN' }) : null);
    await assert.rejects(f.op('str_set', mx, { what: 'topic', value: 'x', confirm: true }), /403/);
    assert.match(f.audit()[0], /Thema geändert fehlgeschlagen/);
    const r = await f.op('str_get', mx);
    assert.strictEqual(r.str.name, 'Neu'); assert.ok(r.str.rights.every(x => x.ok));
});

test('Gesperrte und verschlüsselte Räume: keine Ansicht, keine Änderung, kein Hinweis', async () => {
    const f = fakes();
    for (const [id, type] of [['!sec:x', 'dev.ghostnode-labs.adult'], ['!enc:x', 'm.room.encryption']]) {
        f.addRoom(id, [f.ev(type, {})]); f.M._t.joined.add(id);
        await assert.rejects(f.op('str_get', 'matrix:' + id), /^Error: Unbekannter Raum\.$/);
        await assert.rejects(f.op('str_set', 'matrix:' + id, { what: 'name', value: 'x', confirm: true }), /Unbekannter Raum/);
    }
    await f.say(1, 'hallo', '-200');
    await assert.rejects(f.op('str_get', 'telegram:-200'), /Unbekannter Raum/);
    assert.strictEqual(f.get('!sec:x', 'm.room.name'), undefined);
});

test('Raum anlegen: nur per Einladung, nicht föderiert; erst prüfen, dann einzeln einladen; in den Space', async () => {
    const f = fakes();
    await assert.rejects(f.op('str_create', space, { name: 'Neu', invites: ['@a:x'] }), /bestätigen/);
    await assert.rejects(f.op('str_create', space, { name: 'Neu', invites: Array.from({ length: 11 }, (_, i) => '@p' + i + ':x'), confirm: true }), /Höchstens 10/);
    await assert.rejects(f.op('str_create', space, { name: 'Neu', invites: ['kaputt'], confirm: true }), /Keine gültige Kennung/);
    assert.ok(!f.mx.some(c => c[1] === '/createRoom'));
    const r = await f.op('str_create', space, { name: 'Neu', topic: 'T', invites: ['@a:x', '@b:x'], confirm: true });
    const body = f.mx.find(c => c[1] === '/createRoom')[2];
    assert.strictEqual(body.preset, 'public_chat'); assert.strictEqual(body.visibility, 'private');
    assert.strictEqual(body.creation_content['m.federate'], false); assert.strictEqual(body.power_level_content_override.invite, 50);
    const st = Object.fromEntries(body.initial_state.map(e => [e.type, e.content]));
    assert.strictEqual(st['m.room.join_rules'].join_rule, 'invite'); assert.strictEqual(st['m.room.guest_access'].guest_access, 'forbidden'); assert.ok(st['m.room.history_visibility']);
    assert.ok(!('invite' in body) && !('room_alias_name' in body), 'keine Einladung schon beim Anlegen, kein Alias');
    assert.strictEqual(r.key, 'matrix:!neu1:x');
    const order = f.mx.map((c, i) => [c[1], i]);
    const firstInvite = order.find(x => x[0].endsWith('/invite'))[1], checked = order.find(x => x[0].includes('!neu1:x/state/m.room.join_rules'))[1];
    assert.ok(checked < firstInvite, 'erst Zustand prüfen, dann einladen');
    assert.deepStrictEqual(f.pauses.filter(p => p === 1000).length, 1);
    assert.deepStrictEqual(f.get('!space:x', 'm.space.child', '!neu1:x').content, { via: ['x'] });
    await f.op('str_create', '', { name: 'Haus 2', space: true, confirm: true });
    assert.strictEqual(f.mx.filter(c => c[1] === '/createRoom')[1][2].creation_content.type, 'm.space');
    await assert.rejects(f.op('str_create', mx, { name: 'x', confirm: true }), /kein Space/);
});

test('Raum anlegen: Verschlüsselung erzwungen oder nicht freigegeben = verlassen und melden; 403; erlaubte Liste = vorher ablehnen', async () => {
    const f = fakes();
    f.hk.created = id => f.put(id, 'm.room.encryption', '', { algorithm: 'm.megolm' });
    await assert.rejects(f.op('str_create', '', { name: 'A', invites: ['@a:x'], confirm: true }), /Verschlüsselung/);
    assert.ok(f.mx.some(c => c[1] === '/rooms/!neu1:x/leave') && !f.mx.some(c => c[1].endsWith('/invite')));
    f.hk.created = null; f.hk.site = (a, b) => (/neu/.test(b.room_id || '') ? { allowed: false } : null);
    await assert.rejects(f.op('str_create', '', { name: 'B', invites: ['@a:x'], confirm: true }), /nicht freigegeben/);
    assert.ok(f.mx.some(c => c[1] === '/rooms/!neu2:x/leave') && !f.mx.some(c => c[1].endsWith('/invite')));
    f.hk.site = null; f.hk.mx = (m, p) => (p === '/createRoom' ? res(403, { errcode: 'M_FORBIDDEN' }) : null);
    await assert.rejects(f.op('str_create', '', { name: 'C', confirm: true }), /Keine Erlaubnis/);
    assert.match(f.audit()[0], /fehlgeschlagen/);
    const g = fakes({ allowed: '!ok:x' });
    await assert.rejects(g.op('str_create', '', { name: 'D', confirm: true }), /MATRIX_ALLOWED_ROOMS/);
    assert.ok(!g.mx.some(c => c[1] === '/createRoom'));
});

test('GhostChat-Rollen: nie über dem Bot, nie Gleich- oder Höhere, fremde Werte bleiben, zweite Bestätigung', async () => {
    const f = fakes(), lv = () => f.get('!ok:x', 'm.room.power_levels').content;
    lv().users['@bot:x'] = 50;
    await assert.rejects(f.op('str_role', mx, { user: '@mia:x', level: 100, confirm: true }), /Höher als die eigene/);
    await assert.rejects(f.op('str_role', mx, { user: '@mod:x', level: 0, confirm: true }), /Gleich- oder Höhergestellte/);
    await assert.rejects(f.op('str_role', mx, { user: '@chef:x', level: 0, confirm: true }), /Gleich- oder Höhergestellte/);
    await assert.rejects(f.op('str_role', mx, { user: '@bot:x', level: 0, confirm: true }), /Bots/);
    await assert.rejects(f.op('str_role', mx, { user: '@fremd:x', level: 0, confirm: true }), /nicht im Raum/);
    const ask = await f.op('str_role', mx, { user: '@mia:x', level: 50, confirm: true });
    assert.match(ask.warning, /nicht rücknehmbar/); assert.strictEqual(lv().users['@mia:x'], undefined);
    await f.op('str_role', mx, { user: '@mod:x', level: 50, confirm: true, token: ask.confirm2 }).catch(() => {});   // Marke gilt nur für genau diesen Schritt
    const bad = await f.op('str_role', mx, { user: '@mia:x', level: 50, confirm: true, token: 'erfunden' });
    assert.ok(bad.confirm2);
    await f.op('str_role', mx, { user: '@mia:x', level: 50, confirm: true, token: bad.confirm2 });
    assert.strictEqual(lv().users['@mia:x'], 50); assert.strictEqual(lv().custom, 'bleibt'); assert.strictEqual(lv().users['@chef:x'], 100);
    // zwei gleichzeitig: nacheinander, keine Änderung geht verloren
    lv().users['@bot:x'] = 100; delete lv().users['@mia:x']; delete lv().users['@mod:x'];
    f.put('!ok:x', 'm.room.member', '@tom:x', { membership: 'join' });
    const a = await f.op('str_role', mx, { user: '@mia:x', level: 50, confirm: true }), b = await f.op('str_role', mx, { user: '@tom:x', level: 50, confirm: true });
    assert.strictEqual(a.confirm2, undefined); assert.strictEqual(b.confirm2, undefined);
    assert.deepStrictEqual([lv().users['@mia:x'], lv().users['@tom:x']], [50, 50]);
});

test('Telegram: Titel, Beschreibung, Bild (Upload), Links mit Ablauf und Zurückziehen – Protokoll ohne Link', async () => {
    const f = fakes(); await f.seen();
    await f.op('str_set', tg, { what: 'name', value: 'Neu', confirm: true });
    await f.op('str_set', tg, { what: 'topic', value: 'Text', confirm: true });
    await f.op('str_set', tg, { what: 'avatar', image: PNG().toString('base64'), confirm: true });
    assert.ok(f.calls.some(c => c[0] === 'setChatTitle' && c[1].title === 'Neu'));
    assert.strictEqual(f.calls.find(c => c[0] === 'setChatPhoto')[1].chat_id, '-100');
    await assert.rejects(f.op('str_set', tg, { what: 'topic', value: 'x'.repeat(256), confirm: true }), /255/);
    await f.op('str_link', tg, { name: 'Gast', hours: 2, limit: 5, confirm: true });
    const c = f.calls.find(x => x[0] === 'createChatInviteLink')[1];
    assert.strictEqual(c.member_limit, 5); assert.strictEqual(c.expire_date, Math.floor(f.now() / 1000) + 7200);
    const v = (await f.op('str_get', tg)).str;
    assert.strictEqual(v.links.length, 1);
    await f.op('str_unlink', tg, { id: v.links[0].id, confirm: true });
    assert.strictEqual(f.calls.find(x => x[0] === 'revokeChatInviteLink')[1].invite_link, v.links[0].link);
    assert.ok(!f.audit().join('|').includes('t.me'));
});

test('Telegram-Admins: nur eigene Rechte, nie weitere ernennen, Anonymität bleibt, Titel vorher geprüft', async () => {
    const f = fakes(); await f.seen();
    const run = b => f.op('str_admin', tg, Object.assign({ user: '5', rights: ['can_delete_messages'], confirm: true }, b));
    const promoted = () => f.calls.filter(c => c[0] === 'promoteChatMember');
    await assert.rejects(run({ title: 'x'.repeat(17) }), /16/);
    await assert.rejects(run({ title: 'Chef 🦊' }), /Emoji/);
    await assert.rejects(run({ rights: ['can_promote_members'] }), /nicht vergeben/);
    await assert.rejects(run({ rights: ['can_manage_video_chats'] }), /selbst nicht/);
    await assert.rejects(run({ user: '99' }), /Bot selbst/);
    assert.strictEqual(promoted().length, 0);
    await run({ title: 'Helfer' });
    assert.strictEqual(promoted()[0][1].can_promote_members, false); assert.strictEqual(promoted()[0][1].can_delete_messages, true); assert.strictEqual(promoted()[0][1].is_anonymous, false);
    assert.ok(f.calls.some(c => c[0] === 'setChatAdministratorCustomTitle' && c[1].custom_title === 'Helfer'));
    f.members[6] = { status: 'administrator', can_be_edited: true, is_anonymous: true, can_post_stories: true, can_promote_members: true };
    await run({ user: '6' });
    const p = promoted().at(-1)[1];
    assert.strictEqual(p.is_anonymous, true); assert.strictEqual(p.can_promote_members, false); assert.strictEqual(p.can_post_stories, true);
    f.members[7] = { status: 'administrator', can_be_edited: false }; await assert.rejects(run({ user: '7' }), /jemand anders/);
    f.members[8] = { status: 'creator' }; await assert.rejects(run({ user: '8' }), /Ersteller/);
    // Titel scheitert: Teilerfolg wird gemeldet und protokolliert
    f.hk.tg = m => (m === 'setChatAdministratorCustomTitle' ? res(400, { ok: false, error_code: 400, description: 'no' }) : null);
    assert.match((await run({ title: 'Neu' })).msg, /Titel aber nicht/);
    assert.match(f.audit()[0], /Admin-Titel gesetzt fehlgeschlagen/);
});

test('Telegram-Themen: anlegen, umbenennen, schließen, öffnen – nie löschen; nur bekannte', async () => {
    const f = fakes(); await f.seen();
    await f.op('str_topic', tg, { action: 'create', name: 'Ideen', confirm: true });
    let v = (await f.op('str_get', tg)).str.topics;
    assert.deepStrictEqual(v, [{ id: 501, name: 'Ideen', closed: false }]);
    await f.op('str_topic', tg, { action: 'rename', id: 501, name: 'Wünsche', confirm: true });
    await f.op('str_topic', tg, { action: 'close', id: 501, confirm: true });
    await f.op('str_topic', tg, { action: 'reopen', id: 501, confirm: true });
    await assert.rejects(f.op('str_topic', tg, { action: 'close', id: 9999, confirm: true }), /kennt der Bot nicht/);
    await assert.rejects(f.op('str_topic', tg, { action: 'delete', id: 501, confirm: true }), /Unbekannte Aktion/);
    assert.ok(!f.calls.some(c => c[0] === 'deleteForumTopic'));
    await f.say(5, null, '-100', { is_topic_message: true, message_thread_id: 700, forum_topic_created: { name: 'Von Hand' } });
    v = (await f.op('str_get', tg)).str.topics;
    assert.ok(v.some(t => t.id === 700 && t.name === 'Von Hand'));
    f.members[99].can_manage_topics = false;
    await assert.rejects(f.op('str_topic', tg, { action: 'create', name: 'x', confirm: true }), /Themen verwalten/);
});

test('Ohne HOME_GUILD_ID: keine Themen gemerkt', async () => {
    const f = fakes({ nohome: true });
    await f.say(5, null, '-100', { is_topic_message: true, message_thread_id: 700, forum_topic_created: { name: 'x' } });
    assert.deepStrictEqual(f.R._data().topics, {});
});
