'use strict';
// Etappe 4, Teil 3: Emotes und Vorlagen – nur Attrappen.
const { test } = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const { fakes, settle, res } = require('./fake-plat');
const { translate, locked, builtins } = require('../vorlagen');

const mx = 'matrix:!ok:x', tg = 'telegram:-100';
const EMO = 'im.ponies.room_emotes';
const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); return b; };
const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.alloc(4))), chunk('IEND', Buffer.alloc(0))]).toString('base64');

const LAYOUT = {
    format: 'ghostnode-discord-layout', version: 1, name: 'Probe', adult: true,
    roles: [{ key: 'team', name: 'Team' }],
    categories: [
        { name: 'Info', channels: [{ name: 'regeln', type: 'announcement', topic: 'Lies das' }, { name: 'reden', type: 'text' }, { name: 'sprache', type: 'voice' }, { name: 'ab18-ecke', type: 'text' }, { name: 'raum-1800', type: 'text' }] },
        { name: 'Spät 18+', channels: [{ name: 'harmlos', type: 'text' }] },
        { name: 'Intern', overwrites: [{ role: '@everyone', deny: ['ViewChannel'] }], channels: [{ name: 'team', type: 'text' }] },
        { name: 'Ecke', channels: [{ name: 'bilder', type: 'text', nsfw: true }, { name: 'daneben', type: 'text' }] },
    ],
};
const json = JSON.stringify(LAYOUT);

test('Vorlagen: gesperrte, versteckte und unpassende Teile fehlen und werden nur gezählt', () => {
    const t = translate(LAYOUT);
    assert.deepStrictEqual(t.items.map(i => i.name), ['regeln', 'reden', 'raum-1800']);
    assert.strictEqual(t.skipped, 1 + 2 + 2 + 2 + 3);
    for (const x of ['🔞 Bereich', 'NSFW', 'ab18', '18+', 'ü18-chat', 'Nur 18', 'n\u200Bsfw', '１８+', 'adult', '18plus']) assert.ok(locked(x), x);
    for (const x of ['regeln', '2018', 'raum-1800', 'gta']) assert.ok(!locked(x), x);
    assert.ok(builtins().every(b => !/18/.test(b.id + b.name)));
    const own = builtins().find(b => b.id === 'ghostnode');
    assert.ok(own);
    const all = translate(require('../layouts/ghostnode.json')).items;
    assert.ok(all.length && !all.some(i => locked(i.name, i.category, i.topic)) && !all.some(i => /toys|assets/.test(i.name)));
});

test('Emotes: hinzufügen und entfernen, fremde Einträge bleiben, Vorschaubilder; Telegram nennt den Grund', async () => {
    const f = fakes(); await f.seen();
    f.put('!ok:x', EMO, '', { pack: { display_name: 'Haus' }, images: { alt: { url: 'mxc://x/alt' } } });
    await assert.rejects(f.op('emo_add', mx, { code: 'neu', image: PNG }), /bestätigen/);
    await assert.rejects(f.op('emo_add', mx, { code: '__proto__', image: PNG, confirm: true }), /Kürzel/);
    await assert.rejects(f.op('emo_add', mx, { code: 'alt', image: PNG, confirm: true }), /gibt es schon/);
    let r = await f.op('emo_add', mx, { code: 'neu', image: PNG, confirm: true });
    const st = () => f.get('!ok:x', EMO).content;
    assert.deepStrictEqual(Object.keys(st().images), ['alt', 'neu']); assert.strictEqual(st().pack.display_name, 'Haus');
    assert.match(r.emotes.list[0].img, /^data:image\/png;base64,/);
    await f.op('emo_del', mx, { code: 'neu', confirm: true }); assert.deepStrictEqual(Object.keys(st().images), ['alt']);
    f.put('!ok:x', EMO, '', { images: Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['e' + i, { url: 'mxc://x/e' + i }])) });
    f.mx.length = 0; await f.op('emo_get', mx);
    assert.ok(f.mx.filter(c => c[1].startsWith('/media/thumbnail/')).length <= 48);
    await assert.rejects(f.op('emo_add', mx, { code: 'zuviel', image: PNG, confirm: true }), /Höchstens 100/);
    assert.match((await f.op('emo_get', tg)).emotes.reason, /Telegram/);
});

const wait = async (f, status) => { for (let i = 0; i < 100; i++) { const r = (await f.op('tpl_get', '')).runs[0]; if (r && r.status === status) return r; await settle(10); } throw new Error('Status ' + status + ' nicht erreicht'); };

test('GhostChat: Vorschau ändert nichts; Anwenden baut Space + Räume; Rückgängig nur Leeres', async () => {
    const f = fakes(); await f.seen();
    const p = (await f.op('tpl_preview', '', { json })).preview;
    assert.strictEqual(p.items.length, 3); assert.ok(!f.mx.some(c => c[1] === '/createRoom'));
    await assert.rejects(f.op('tpl_apply', '', { json }), /bestätigen/);
    await f.op('tpl_apply', '', { json, confirm: true, invites: ['@a:x'] });
    const run = await wait(f, 'done');
    assert.deepStrictEqual([run.done, run.total, run.made], [3, 3, 4]);
    const made = f.mx.filter(c => c[1] === '/createRoom').map(c => c[2]);
    assert.strictEqual(made[0].creation_content.type, 'm.space');
    assert.strictEqual(made[1].power_level_content_override.events_default, 50, 'Ankündigungen nur Moderation');
    assert.strictEqual(Object.keys(f.store['!neu1:x'].filter(e => e.type === 'm.space.child')).length, 3);
    // Raum 2 benutzt, in Raum 3 ist jemand, Raum 4 lässt sich nicht prüfen → nur Unbenutztes geht
    f.msgs['!neu2:x'] = [{ type: 'm.room.message', sender: '@a:x', content: {} }];
    f.put('!neu3:x', 'm.room.member', '@a:x', { membership: 'join' });
    await f.op('tpl_undo', '', { id: run.id, confirm: true });
    const after = await wait(f, 'done');
    assert.ok(f.mx.some(c => c[1] === '/rooms/!neu4:x/leave'));
    assert.ok(!f.mx.some(c => /!neu[123]:x\/leave/.test(c[1])), 'benutzt und Space mit Resten bleiben');
    assert.match(after.report, /1 Räume zurückgenommen, 3 bleiben/);
    f.msgs['!neu2:x'] = []; f.put('!neu3:x', 'm.room.member', '@a:x', { membership: 'leave' });
    f.hk.mx = (m, path) => (path.startsWith('/rooms/!neu2:x/messages') ? res(500, {}) : null);
    await f.op('tpl_undo', '', { id: run.id, confirm: true }); await wait(f, 'done');
    assert.ok(!f.mx.some(c => c[1] === '/rooms/!neu2:x/leave'), 'unbekannt = benutzt');
    f.hk.mx = null;
    await f.op('tpl_undo', '', { id: run.id, confirm: true }); await wait(f, 'undone');
});

test('Telegram: Themen; Rückgängig schließt nur Leeres, nach Neustart gar nichts; Neustart setzt nicht fort', async () => {
    const f = fakes(); await f.seen();
    await assert.rejects(f.op('tpl_apply', mx, { json, confirm: true }), /neuen Space/);
    await f.op('tpl_apply', tg, { json, confirm: true });
    const run = await wait(f, 'done');
    assert.deepStrictEqual(f.calls.filter(c => c[0] === 'createForumTopic').map(c => c[1].name), ['regeln', 'reden', 'raum-1800']);
    await f.say(5, 'hallo', '-100', { is_topic_message: true, message_thread_id: 502 });
    await f.op('tpl_undo', '', { id: run.id, confirm: true });
    const after = await wait(f, 'done');
    assert.deepStrictEqual(f.calls.filter(c => c[0] === 'closeForumTopic').map(c => c[1].message_thread_id), [503, 501]);
    assert.match(after.report, /2 Themen geschlossen, 1 bleiben/);
    assert.ok(!f.calls.some(c => c[0] === 'deleteForumTopic'));
    // nach Neustart: unbekannt = benutzt
    const g = fakes(); await g.seen(); await g.op('tpl_apply', tg, { json, confirm: true }); const r2 = await wait(g, 'done');
    g.R.flush(); const R = g.again(); g.calls.length = 0;
    await R.handle({ op: 'tpl_undo', id: r2.id, confirm: true }, 'Luna'); await settle(80);
    assert.ok(!g.calls.some(c => c[0] === 'closeForumTopic'));
    // mitten im Anwenden neu gestartet: bleibt stehen
    R._data().tpl.push({ id: 'x', key: tg, plat: 'telegram', name: 'n', status: 'running', done: 1, total: 3, created: [], at: 1 }); R.flush();
    g.calls.length = 0; const R2 = g.again(); await R2.tick(); await settle(50);
    assert.strictEqual((await R2.handle({ op: 'tpl_get' }, 'Luna')).runs[0].status, 'interrupted');
    assert.ok(!g.calls.some(c => c[0] === 'createForumTopic'));
});

test('Vorlagen: Fehler und Anhalten – Fortschritt bleibt, Protokoll nennt Teilerfolg, nur eine zugleich', async () => {
    const f = fakes(); await f.seen();
    let n = 0;
    f.hk.tg = m => (m === 'createForumTopic' && ++n === 2 ? res(400, { ok: false, error_code: 400, description: 'voll' }) : null);
    await f.op('tpl_apply', tg, { json, confirm: true });
    await assert.rejects(f.op('tpl_apply', tg, { json, confirm: true }), /läuft schon/);
    const r = await wait(f, 'error');
    assert.strictEqual(r.done, 1); assert.match(f.audit()[0], /abgebrochen nach 1 von 3/);
});
