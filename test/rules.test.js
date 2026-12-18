'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { Store } = require('../store');
const { create } = require('../rules');
const { P } = require('../server');
const gid = '111111111111111111', channel = '222222222222222222';
const base = 'https://seite.example';
const sample = () => ({ ok: true, bereich: 'sfw', stand: '2026-12-01',
    rules: [{ icon: '🤝', title: 'Respekt', text: 'Bleibt freundlich.', hint: 'Auch im Chat.' }] });

function rig(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-rules-'));
    const calls = [], writes = [], data = sample();
    const site = { call: async (...args) => { calls.push(args); return data; } };
    let error;
    const rest = async (method, route, body) => {
        writes.push({ method, route, body });
        if (error) { const e = error; error = null; throw e; }
        return { id: String(writes.length) };
    };
    const bad = msg => { throw new Error(msg); };
    const hp = { P, bad, need(w, bit) { if (!(w.perm & bit)) bad('Recht fehlt'); },
        async needCh(w, id, bits) {
            assert.equal(bits, P.VIEW | P.SEND | P.EMBED);
            if (![channel, '333333333333333333'].includes(id)) bad('Fremder Kanal');
            return { id, type: 0 };
        } };
    const stores = [];
    t.after(() => { stores.forEach(s => s.flushAll()); fs.rmSync(dir, { recursive: true, force: true }); });
    function start() {
        const store = new Store(dir);
        stores.push(store);
        const rules = create({ store, rest, base, site, log() {} });
        const actions = rules.actions(hp);
        const w = { gid, perm: P.GUILD };
        return { ...rules, get: () => actions.rules_get({ w }),
            set: (on, ch = channel, who = w) => actions.rules_set({ w: who, b: { on, channel: ch } }) };
    }
    return { ...start(), start, data, calls, writes, site, fail(code) { error = Object.assign(new Error(), { code }); } };
}

test('Regeln: nur rules.get mit sfw, Dienste ohne API-Unterstützung verlinken die öffentliche Seite', async t => {
    const r = rig(t);
    const d = await r.show();
    assert.match(d.embeds[0].description, /🤝 Respekt.*\nBleibt freundlich\.\nAuch im Chat\./);
    assert.deepEqual(d.allowed_mentions.parse, []);
    assert.deepEqual(d.components, []);
    for (const service of ['matrix', 'mastodon', 'pixelfed', 'webseite', 'allgemein']) {
        assert.ok((await r.show(service)).embeds[0].description.includes(base + '/regeln.php'));
    }
    for (const service of ['18', 'discord18', 'darkroom', '__proto__']) assert.ok((await r.show(service)).content);
    assert.deepEqual(r.calls, [['rules.get', { bereich: 'sfw' }]]);
});

test('Regeln: unbekannte, nicht jugendfreie oder fehlerhafte Antworten nie ausgeben oder veröffentlichen', async t => {
    const r = rig(t);
    for (const change of [{ bereich: '18' }, { bereich: undefined }, { ok: false }, { adult: true }, { rules: [] },
        { rules: [{ text: 'intern', bereich: '18' }] }, { rules: [{ text: 'intern', nsfw: true }] }]) {
        r.site.call = async () => ({ ...sample(), ...change });
        assert.ok((await r.show()).content);
        await assert.rejects(r.set(true));
    }
    r.site.call = async () => { throw new Error('intern'); };
    assert.doesNotMatch((await r.show()).content, /intern/);
    assert.equal(r.writes.length, 0);
});

test('Regeln: privates Blättern, kein abgeschnittener Text und keine geteilten Surrogatpaare', async t => {
    const r = rig(t);
    const text = 'a'.repeat(4095) + '😀'.repeat(3000);
    r.data.rules = [{ text }];
    const parts = [];
    for (let i = 0; i < 3; i++) {
        const d = await r.show('discord', i), page = d.embeds[0];
        assert.ok(page.description.length <= 4096 && page.description.isWellFormed());
        parts.push(page.description);
        assert.ok(page.footer.text.startsWith('Seite ' + (i + 1) + ' von 3'));
        const buttons = d.components[0].components;
        if (i > 0) assert.equal(buttons[0].custom_id, 'rules:' + (i - 1));
        if (i < 2) assert.equal(buttons.at(-1).custom_id, 'rules:' + (i + 1));
    }
    assert.equal(parts.join(''), text);
});

test('Regelkanal: Rechte und Ziel prüfen, mehrfaches Speichern und Neustart ohne Doppelpost', async t => {
    const r = rig(t);
    await assert.rejects(r.set(true, channel, { gid, perm: 0n }), /Recht fehlt/);
    await assert.rejects(r.set(true, ''), /Kanal wählen/);
    await assert.rejects(r.set(true, gid), /Fremder Kanal/);
    await r.tick();
    assert.equal(r.calls.length, 0);
    await Promise.all([r.set(true), r.set(true)]);
    const after = r.start();
    await after.tick();
    assert.deepEqual(r.writes.map(w => w.method), ['POST']);
    r.data.rules[0].text = 'Neue Regel';
    await after.tick();
    assert.equal(r.writes[1].method, 'PATCH');
    assert.equal(r.writes[1].route, '/channels/' + channel + '/messages/1');
    assert.match(r.writes[1].body.embeds[0].description, /Neue Regel/);
    await after.set(false);
    r.data.rules[0].text = 'Nächste Regel';
    await after.tick();
    assert.equal(r.writes.length, 2);
    await after.set(true);
    assert.equal(r.writes[2].method, 'PATCH');
});

test('Regelkanal: bei Kanalwechsel die richtige Nachricht behalten und Knöpfe beim Kürzen entfernen', async t => {
    const r = rig(t);
    r.data.rules[0].text = 'Lang '.repeat(1000);
    await r.set(true);
    assert.equal(r.writes[0].body.components.length, 1);
    await r.set(true, '333333333333333333');
    r.data.rules[0].text = 'Kurz';
    await r.set(true);
    assert.equal(r.writes[2].route, '/channels/' + channel + '/messages/1');
    assert.equal(r.writes[2].method, 'PATCH');
    assert.deepEqual(r.writes[2].body.components, []);
});

test('Regelkanal: bei Fehlern nicht neu posten, nur eindeutig gelöschte Nachricht ersetzen', async t => {
    const r = rig(t);
    await r.set(true);
    r.data.bereich = '18';
    await r.tick();
    assert.equal(r.writes.length, 1);
    assert.equal((await r.get()).error, true);
    r.data.bereich = 'sfw';
    r.data.rules[0].text = 'Änderung';
    r.fail(50013);
    await r.tick();
    assert.deepEqual(r.writes.map(w => w.method), ['POST', 'PATCH']);
    r.fail(10008);
    await r.tick();
    assert.deepEqual(r.writes.map(w => w.method), ['POST', 'PATCH', 'PATCH', 'POST']);
    assert.equal((await r.get()).error, false);
});

test('Discord-Interaktionen: /regeln registriert, öffentliche Knöpfe antworten privat, danach vorhandene Seite bearbeiten', async t => {
    const calls = [];
    Object.assign(process.env, { BOT_NO_AUTOSTART: '1', BOT_SSO_SECRET: 'x'.repeat(32), NEXUS_BASE: base, DISCORD_API: 'https://discord.example' });
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
        const body = JSON.parse(opts.body);
        if (url === base + '/botapi.php') {
            assert.equal(body.bereich, 'sfw');
            assert.equal(body.a, 'rules.get');
            return Response.json({ ...sample(), rules: [{ text: 'a'.repeat(5000) }] });
        }
        calls.push({ method: opts.method, body });
        return Response.json({});
    });
    const bot = require('../bot');
    assert.equal(bot.COMMANDS.find(c => c.name === 'regeln').options[0].name, 'dienst');
    const it = { type: 2, id: '1', guild_id: gid, token: 'mock', data: { name: 'regeln' } };
    await bot.onInteraction(it);
    assert.equal(calls[0].body.data.flags, 64);
    const next = calls[0].body.data.components[0].components[0].custom_id;
    await bot.onInteraction({ ...it, type: 3, data: { custom_id: next }, message: { flags: 0 } });
    assert.equal(calls[1].body.data.flags, 64);
    assert.match(calls[1].body.data.embeds[0].footer.text, /Seite 2/);
    await bot.onInteraction({ ...it, type: 3, data: { custom_id: 'rules:0' }, message: { flags: 64 } });
    assert.equal(calls[2].body.type, 6);
    assert.equal(calls[3].method, 'PATCH');
    assert.match(calls[3].body.embeds[0].footer.text, /Seite 1/);
});
