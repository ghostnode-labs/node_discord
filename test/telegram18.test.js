'use strict';
/* 🔞 *** (Details: CHANGELOG-NSFW.md) – Telegram-Befehle hinter dem einen 18+-Tor (adult.js): Weißliste TELEGRAM_ADULT_CHATS, Not-Aus,
 * Verknüpfung Telegram ↔ GhostID + Verified 18+ über die Webseite, Ampel/Safeword (auch von Discord), Direktnachricht/Kanal nie.
 * Nur nachgebaute Telegram-API und nachgebaute Webseite – keine echten Konten, kein Netz. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const adultMod = require('../adult');
const platformMod = require('../platform');
const telegram = require('../telegram');

const TOKEN = '123456:' + 'A'.repeat(30);
const GRP = -1001234567890, OTHER = -1009999, V18 = 111, NV = 222, NOLINK = 333, DID = '700000000000000005', G = '111111111111111111';
const resp = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const IMG = { embeds: [{ title: 'e621', url: 'https://e621.net/posts/1', image: { url: 'https://static1.e621.net/x.jpg' }, description: 'tags' }], components: [{ type: 1, components: [{ type: 2, custom_id: 'm|e621|n|' }] }] };

function world(o = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-tg18-'));
    const store = new Store(dir);
    const calls = [];
    const web = { on: o.siteOn !== false, fail: false, links: { [V18]: { v: true, discord: DID }, [NV]: { v: false } }, chats: o.chats || [String(GRP), String(OTHER)] };
    const site = { call: async (a, d) => {
        calls.push([a, d]);
        if (web.fail && a !== 'telegram.chat_allowed') throw new Error('Webseite nicht erreichbar.');
        if (a === 'nsfw_state') return { on: web.on };
        if (a === 'telegram.chat_allowed') return { allowed: web.chats.includes(String(d.chat_id)) };
        if (a === 'telegram.verify18') { const l = web.links[d.tg_id]; if (!web.on || !l) return { verified: false, linked: false }; return Object.assign({ verified: l.v, linked: true }, l.v && l.discord ? { discord_id: l.discord } : {}); }
        if (a === 'telegram.link') return d.code === 'TG-ABCD-EFGH' ? { ok: true, text: 'Verknüpft.' } : { ok: false, text: 'Code ungültig.' };
        if (a === 'img_random') { if (!web.on) throw new Error('🔞 Not-Aus'); return { key: 'k', payload: IMG }; }
        return {};
    } };
    const A = adultMod.create({ rest: async () => ({}), log: () => {}, store, site, botId: () => 'BOT', telegramAdultChats: o.adultChats === undefined ? String(GRP) + ', @erwachsene' : o.adultChats, tgFile: path.join(dir, 'telegram18.json') });
    const sent = [], tcalls = [];
    const fetchFn = async (url, opt) => {
        const method = url.split('/').pop(), body = opt.body ? JSON.parse(opt.body) : {}; tcalls.push([method, body]);
        if (method === 'sendMessage') { sent.push(body); return resp(200, { ok: true, result: { message_id: 1 } }); }
        if (method === 'getMe') return resp(200, { ok: true, result: { username: 'GhostBot' } });
        if (method === 'getUpdates') { bot.stop(); return resp(200, { ok: true, result: [] }); }
        return resp(200, { ok: true, result: true });
    };
    const pl = platformMod.create({ H: {}, WH: {}, file: path.join(dir, 'platforms.json'), now: (() => { let t = 1e12; return () => (t += 10000); })() });
    const bot = telegram.create({ cfg: { token: TOKEN }, fetchFn, site, platform: pl, adult: o.noAdult ? undefined : A, log: () => {}, sleep: async () => {}, now: () => 1e9 * 1000 });
    bot._t.setName('GhostBot');
    const say = (text, from = V18, chat = { id: GRP, type: 'supergroup', title: 'Ü18' }) => bot._t.onMessage({ message_id: 5, date: 1e9, from: { id: from, first_name: 'X', username: 'x' + from }, chat, text });
    return { A, store, site, web, calls, sent, tcalls, bot, say };
}
const imgSent = sent => sent.filter(s => /static1\.e621\.net/.test(s.text));

test('Telegram 🔞: erlaubt → Antwort nur mit Bild-Link, ohne Vorschau und ohne Knöpfe', async () => {
    const w = world();
    await w.say('/nsfw fox');
    assert.strictEqual(imgSent(w.sent).length, 1);
    const m = w.sent[0];
    assert.strictEqual(String(m.chat_id), String(GRP));
    assert.deepStrictEqual(m.link_preview_options, { is_disabled: true });
    assert.ok(!m.reply_markup, 'keine Knöpfe');
    const img = w.calls.find(c => c[0] === 'img_random');
    assert.deepStrictEqual(img[1], { provider: 'e621', q: 'fox', rating: 'nsfw' });
    await w.say('/nsfw@GhostBot rule34 cat');
    assert.strictEqual(w.calls.filter(c => c[0] === 'img_random')[1][1].provider, 'rule34');
});

test('Telegram 🔞: Weißliste leer → nirgends (fail closed), auch nicht in sonst erlaubten Gruppen', async () => {
    const w = world({ adultChats: '' });
    await w.say('/nsfw');
    assert.deepStrictEqual(w.sent, []);
    assert.ok(!w.calls.some(c => c[0] === 'telegram.verify18' || c[0] === 'img_random'));
    assert.deepStrictEqual(w.A.tgChats(), []);
});

test('Telegram 🔞: Chat nicht auf der Weißliste → keine Ausgabe (still), @Name auf der Liste zählt', async () => {
    const w = world();
    await w.say('/nsfw', V18, { id: OTHER, type: 'supergroup', title: 'Normal' });
    assert.deepStrictEqual(w.sent, []);
    assert.ok(!w.calls.some(c => c[0] === 'img_random'));
    w.web.chats.push('-1005');
    await w.say('/nsfw', V18, { id: -1005, type: 'supergroup', username: 'Erwachsene' });
    assert.strictEqual(imgSent(w.sent).length, 1);
});

test('Telegram 🔞: Direktnachricht und Kanal → nie', async () => {
    const w = world({ adultChats: String(V18) + ',' + String(GRP) });   // selbst wenn jemand die eigene ID einträgt
    await w.say('/nsfw', V18, { id: V18, type: 'private' });
    await w.say('/nsfw', V18, { id: GRP, type: 'channel', title: 'Kanal' });
    assert.deepStrictEqual(w.sent, []);
    assert.ok(!w.calls.some(c => c[0] === 'img_random'));
    assert.strictEqual(w.A.tgChatOk({ id: V18, type: 'private' }), false);
    assert.strictEqual(w.A.tgChatOk({ id: GRP, type: 'channel' }), false);
});

test('Telegram 🔞: Gruppe auf der Weißliste, aber von der Webseite nicht erlaubt → nichts', async () => {
    const w = world({ chats: [] });
    await w.say('/nsfw');
    assert.deepStrictEqual(w.sent, []);
});

test('Telegram 🔞: Not-Aus der Webseite → kein Bild, nur Hinweis', async () => {
    const w = world({ siteOn: false });
    await w.say('/nsfw');
    assert.strictEqual(imgSent(w.sent).length, 0);
    assert.match(w.sent[0].text, /Not-Aus/);
    assert.ok(!w.calls.some(c => c[0] === 'img_random'));
    // Not-Aus vom Server gepusht (siteapi nsfw_off) → sofort aus, auch mit gemerkter Prüfung
    const w2 = world();
    await w2.say('/nsfw'); assert.strictEqual(imgSent(w2.sent).length, 1);
    await w2.A.sitePanic();
    await w2.say('/nsfw'); assert.strictEqual(imgSent(w2.sent).length, 1);
});

test('Telegram 🔞: ohne Verknüpfung oder ohne Verified 18+ → kein Bild, Hinweis zum Verknüpfen', async () => {
    const w = world();
    await w.say('/nsfw', NOLINK);
    await w.say('/nsfw', NV);
    assert.strictEqual(imgSent(w.sent).length, 0);
    assert.strictEqual(w.sent.length, 2);
    for (const s of w.sent) assert.match(s.text, /verknuepfen/);
    assert.ok(!w.calls.some(c => c[0] === 'img_random'));
    assert.deepStrictEqual(w.calls.filter(c => c[0] === 'telegram.verify18').map(c => c[1]), [{ tg_id: String(NOLINK) }, { tg_id: String(NV) }]);
});

test('Telegram 🔞: Webseiten-Fehler → nichts (fail closed)', async () => {
    const w = world();
    w.web.fail = true;
    await w.say('/nsfw');
    assert.strictEqual(imgSent(w.sent).length, 0);
    assert.match(w.sent[0].text, /nicht erreichbar/);
    // Prüfung ok, aber Bild-Abruf scheitert
    const w2 = world();
    const orig = w2.site.call; w2.site.call = async (a, d) => { if (a === 'img_random') throw new Error('Webseite nicht erreichbar.'); return orig(a, d); };
    await w2.say('/nsfw'); assert.strictEqual(imgSent(w2.sent).length, 0);
    // unklare Antwort
    const w3 = world(); const o3 = w3.site.call; w3.site.call = async (a, d) => (a === 'telegram.verify18' ? { verified: 'ja' } : o3(a, d));
    await w3.say('/nsfw'); assert.strictEqual(imgSent(w3.sent).length, 0);
    // keine Webseiten-Verbindung
    const A = adultMod.create({ rest: async () => ({}), log: () => {}, store: new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-tg18x-'))), site: null, telegramAdultChats: String(GRP) });
    assert.ok(await A.tgCheck({ chat: { id: GRP, type: 'supergroup' }, user: String(V18) }));
});

test('Telegram 🔞: Ampel rot / Safeword pausieren; grün hebt das eigene Rot auf; Discord-Pause derselben Person gilt auch', async () => {
    const w = world();
    await w.say('/ampel rot', V18, { id: V18, type: 'private' });
    assert.match(w.sent.pop().text, /rot/);
    await w.say('/nsfw'); assert.strictEqual(imgSent(w.sent).length, 0); assert.match(w.sent.pop().text, /pausiert/);
    await w.say('/ampel grün'); assert.match(w.sent.pop().text, /Grün/);
    await w.say('/nsfw'); assert.strictEqual(imgSent(w.sent).length, 1);
    await w.say('/safeword', V18, { id: V18, type: 'private' }); assert.match(w.sent.pop().text, /Safeword/);
    await w.say('/nsfw'); assert.match(w.sent.pop().text, /pausiert/);
    await w.say('/ampel gruen'); assert.match(w.sent.pop().text, /pausiert/);
    assert.ok(w.A._test.tgs().safe[String(V18)] > Date.now());
    // Discord: Ampel rot derselben Person (verknüpfte Discord-ID) auf einem Server
    const w2 = world();
    const a = w2.A.cfg(G); a.lights[DID] = 'rot'; w2.store.save(G);
    await w2.say('/nsfw'); assert.strictEqual(imgSent(w2.sent).length, 0); assert.match(w2.sent[0].text, /rot/);
    // Ampel in einer nicht freigegebenen Gruppe: still
    const w3 = world();
    await w3.say('/ampel rot', V18, { id: OTHER, type: 'supergroup' }); assert.deepStrictEqual(w3.sent, []);
    // grün/gelb ohne Verified 18+ → nein
    await w3.say('/ampel gelb', NV); assert.match(w3.sent.pop().text, /verknuepfen/); assert.strictEqual(w3.A._test.tgs().lights[String(NV)], undefined);
});

test('Telegram: /verknuepfen nur per Direktnachricht, Code geht an die Webseite', async () => {
    const w = world();
    await w.say('/verknuepfen TG-ABCD-EFGH', V18, { id: GRP, type: 'supergroup' });
    assert.match(w.sent.pop().text, /Direktnachricht/);
    assert.ok(!w.calls.some(c => c[0] === 'telegram.link'));
    await w.say('/verknuepfen TG-ABCD-EFGH', NOLINK, { id: NOLINK, type: 'private' });
    assert.match(w.sent.pop().text, /Verknüpft/);
    assert.deepStrictEqual(w.calls.find(c => c[0] === 'telegram.link')[1], { code: 'TG-ABCD-EFGH', tg_id: String(NOLINK), tg_name: 'x' + NOLINK });
    await w.say('/verknuepfen TG-ZZZZ-ZZZZ', NOLINK, { id: NOLINK, type: 'private' }); assert.match(w.sent.pop().text, /ungültig/);
    await w.say('/verknuepfen quatsch', NOLINK, { id: NOLINK, type: 'private' }); assert.match(w.sent.pop().text, /Mein Bereich/);
    w.web.fail = true;
    await w.say('/verknuepfen TG-ABCD-EFGH', NOLINK, { id: NOLINK, type: 'private' }); assert.match(w.sent.pop().text, /nicht erreichbar/);
});

test('Telegram: ohne adult-Modul gibt es kein /nsfw; eigene Befehle dürfen die Namen nicht belegen', async () => {
    const w = world({ noAdult: true });
    await w.say('/nsfw');
    assert.deepStrictEqual(w.sent, []);
    const pl = platformMod.create({ H: {}, WH: {}, file: null });
    const r = await pl.dispatch({ platform: 'telegram', room: 'telegram:1', user: { id: '1', name: 'a' }, prefix: '/', isAdmin: async () => true }, 'befehl', 'neu nsfw hallo');
    assert.match(r.text, /eingebauter Befehl/);
});

test('Telegram: Befehlsliste – 🔞 nur im Bereich der freigegebenen Gruppe, nie global', async () => {
    const w = world();
    await w.bot.start();
    const sets = w.tcalls.filter(c => c[0] === 'setMyCommands');
    const global = sets.find(c => !c[1].scope), scoped = sets.filter(c => c[1].scope);
    assert.ok(global && !global[1].commands.some(c => c.command === 'nsfw' || c.command === 'ampel'));
    assert.ok(global[1].commands.some(c => c.command === 'safeword') && global[1].commands.some(c => c.command === 'verknuepfen'));
    assert.strictEqual(scoped.length, 2);
    assert.deepStrictEqual(scoped.map(c => c[1].scope.chat_id), [GRP, '@erwachsene']);
    assert.ok(scoped.every(c => c[1].commands.some(x => x.command === 'nsfw')));
    const w2 = world({ adultChats: '' });
    await w2.bot.start();
    assert.ok(!w2.tcalls.some(c => c[0] === 'setMyCommands' && c[1].scope));
});
