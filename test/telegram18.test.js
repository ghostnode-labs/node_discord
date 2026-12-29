'use strict';
/* 🔞 *** (Details: CHANGELOG-NSFW.md) – Telegram-Befehle hinter dem einen 18+-Tor (adult.js): Weißliste TELEGRAM_ADULT_CHATS, Not-Aus,
 * Verknüpfung Telegram ↔ GhostID (Login mit Telegram) + Verified 18+ über die Webseite, Ampel/Safeword (auch von Discord), Direktnachricht/Kanal nie.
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
        if (a === 'img_random') { if (!web.on) throw new Error('🔞 Not-Aus'); return { key: 'k', payload: IMG }; }
        return {};
    } };
    const A = adultMod.create({ rest: async () => ({}), log: () => {}, store, site, botId: () => 'BOT', telegramAdultChats: o.adultChats === undefined ? String(GRP) + ', @erwachsene' : o.adultChats, tgFile: path.join(dir, 'telegram18.json') });
    const sent = [], tcalls = [];
    const fetchFn = async (url, opt) => {
        const method = url.split('/').pop(), body = opt.body ? JSON.parse(opt.body) : {}; tcalls.push([method, body]);
        if (method === 'sendMessage' && o.flood) { const f = o.flood; o.flood = null; await f(); return resp(429, { ok: false, error_code: 429, parameters: { retry_after: 1 } }); }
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
    for (const s of w.sent) assert.match(s.text, /Mit Telegram anmelden/);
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
    // Ampel in einer nicht freigegebenen Gruppe: Wirkung ja, gesendet wird nichts
    const w3 = world();
    await w3.say('/ampel rot', V18, { id: -1005, type: 'supergroup' }); assert.deepStrictEqual(w3.sent, []);
    assert.strictEqual(w3.A._test.tgs().lights[V18], 'rot');
    // grün/gelb ohne Verified 18+ → nein
    await w3.say('/ampel gelb', NV); assert.match(w3.sent.pop().text, /Mit Telegram anmelden/); assert.strictEqual(w3.A._test.tgs().lights[String(NV)], undefined);
});

test('Telegram: keine eigene Verknüpfung im Bot (kommt aus „Login mit Telegram“ der Webseite)', async () => {
    const w = world();
    await w.say('/verknuepfen TG-ABCD-EFGH', NOLINK, { id: NOLINK, type: 'private' });
    assert.ok(!w.calls.some(c => c[0] === 'telegram.link'));
    assert.strictEqual(w.A.tgKnows('verknuepfen'), false);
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
    assert.ok(global[1].commands.some(c => c.command === 'safeword') && !global[1].commands.some(c => c.command === 'verknuepfen'));
    assert.strictEqual(scoped.length, 2);
    assert.deepStrictEqual(scoped.map(c => c[1].scope.chat_id), [GRP, '@erwachsene']);
    assert.ok(scoped.every(c => c[1].commands.some(x => x.command === 'nsfw')));
    const w2 = world({ adultChats: '' });
    await w2.bot.start();
    assert.ok(!w2.tcalls.some(c => c[0] === 'setMyCommands' && c[1].scope));
});

// ---------------- Wer gewartet hat, prüft neu ----------------
const later = () => new Promise(r => setTimeout(r, 30));
/** die Webseiten-Aktion „action“ hängt, bis go() gerufen wird */
function hold(w, action) {
    const real = w.site.call; let go; const gate = new Promise(r => { go = r; });
    w.site.call = async (a, d) => { const res = await real(a, d); if (a === action) await gate; return res; };
    return go;
}
let uid = 0;
const upd = (text, from = V18) => ({ update_id: ++uid, message: { message_id: uid, date: 1e9, from: { id: from, first_name: 'X' }, chat: { id: GRP, type: 'supergroup', title: 'Ü18' }, text } });

test('Telegram 🔞 S0: spätes /ampel gruen überschreibt weder rot noch aus noch Safeword', async () => {
    for (const stop of ['/ampel rot', '/ampel aus', '/safeword', 'gelb-dann-rot']) {
        const w = world(), go = hold(w, 'telegram.verify18');
        const p = w.bot._t.handle([upd('/ampel gruen')]); await later();
        const q = w.bot._t.handle([upd(stop === 'gelb-dann-rot' ? '/ampel rot' : stop)]); await later();
        go(); await Promise.all([p, q]);
        assert.ok(!w.sent.some(m => /Ampel gesetzt: .*Grün/i.test(m.text) || /🟢/.test(m.text)), stop);
        const data = w.A._test.tgs();
        assert.notStrictEqual(data.lights[V18], 'gruen', stop);
    }
});

test('Telegram 🔞 S0: rot bleibt stehen, solange /ampel gruen noch geprüft wird', async () => {
    const w = world(); await w.say('/ampel rot');
    const go = hold(w, 'telegram.verify18');
    const p = w.say('/ampel gruen'); await later();
    assert.match(await w.A.tgCheck({ chat: { id: GRP, type: 'supergroup' }, user: V18 }) || '', /rot/);
    go(); await p;
});

test('Telegram 🔞 S0: Safeword während das Senden wiederholt wird → kein Bild', async () => {
    const o = {}, w = world(o);
    o.flood = () => w.A.tgRun('safeword', '', { chat: { id: GRP, type: 'supergroup' }, user: String(V18) });
    await w.say('/nsfw fox');
    assert.strictEqual(w.sent.length, 1);
    assert.strictEqual(imgSent(w.sent).length, 0);
});

test('Telegram 🔞 S0: Not-Aus während einer alten Zustands-Abfrage bleibt bestehen', async () => {
    const w = world(), go = hold(w, 'nsfw_state');
    const p = w.A.siteState(true); await later();
    await w.A.sitePanic();
    go(); await p;
    assert.strictEqual((await w.A.siteState()).on, false);
});

test('Telegram 🔞 S0: Safeword während der Beitrittsprüfung → abgelehnt', async () => {
    const w = world(); const done = [];
    w.A.tgBind({ approve: async () => done.push('ja'), decline: async () => done.push('nein'), remove: async () => {}, dm: async () => {}, isAdmin: async () => false });
    const real = w.site.call; let go; const gate = new Promise(r => { go = r; });
    w.site.call = async (a, d) => { if (a === 'telegram.join18') { await gate; return { approve: true }; } return real(a, d); };
    const p = w.A.tgJoinRequest({ chat: { id: GRP, type: 'supergroup' }, from: { id: V18 } }); await later();
    await w.A.tgRun('safeword', '', { chat: { id: GRP, type: 'supergroup' }, user: String(V18) });
    go(); await p;
    assert.deepStrictEqual(done, ['nein']);
});

test('Telegram 🔞 S5: höchstens 8 gleichzeitig, je Person eines; safeword, rot und gelb nie begrenzt', async () => {
    const w = world();
    const users = Array.from({ length: 20 }, (_, i) => 5000 + i);
    for (const u of users) w.web.links[u] = { v: true };
    let active = 0, max = 0, images = 0;
    const real = w.site.call; let go; const gate = new Promise(r => { go = r; });
    w.site.call = async (a, d) => { if (a !== 'img_random') return real(a, d); images++; max = Math.max(max, ++active); await gate; active--; return real(a, d); };
    const p = w.bot._t.handle(users.flatMap(u => [upd('/nsfw fox', u), upd('/nsfw cat', u)])); await later();
    const q = w.bot._t.handle(users.slice(0, 12).map(u => upd('/ampel rot', u)).concat(upd('/safeword', users[19]))); await later();
    const data = w.A._test.tgs();
    assert.strictEqual(users.slice(0, 12).filter(u => data.lights[u] === 'rot').length, 12);
    assert.ok(data.safe[users[19]]);
    go(); await Promise.all([p, q]);
    assert.strictEqual(max, 8); assert.strictEqual(images, 8);
});

// ---------------- 2.25.1 ----------------
test('Telegram 🔞 M1: „rot“ irgendwo als Wort → Rot; gelb, aus, gruen nur allein (Satzzeichen am Ende egal)', async () => {
    for (const t of ['/ampel rot!', '/ampel ROT.', '/ampel, rot', '/ampel aus rot', '/ampel gelb nein rot', '/ampel rot bitte sofort']) {
        for (const before of ['gelb', undefined]) {
            const w = world(); if (before) w.A._test.tgs().lights[V18] = before;
            await w.bot._t.handle([upd(t)]);
            assert.strictEqual(w.A._test.tgs().lights[V18], 'rot', t);
        }
    }
    for (const t of ['/ampel aus Versehen', '/ampel gelb danke', '/ampel gruen bitte', '/ampel aus jetzt', '/ampel rotwein', '/ampel Brot']) {
        const w = world(); await w.say('/ampel rot'); await w.say(t);
        assert.strictEqual(w.A._test.tgs().lights[V18], 'rot', t);
    }
    const w = world(); await w.say('/ampel rot'); await w.say('/ampel GRÜN!'); assert.strictEqual(w.A._test.tgs().lights[V18], 'gruen');
    await w.say('/ampel gelb.'); assert.strictEqual(w.A._test.tgs().lights[V18], 'gelb');
    await w.say('/ampel Aus !'); assert.strictEqual(w.A._test.tgs().lights[V18], undefined);
});

test('Telegram 🔞 B3: verspätetes rot setzt Rot; verspätetes aus hebt nie auf; verspätetes grün nie', async () => {
    const old = text => ({ message_id: 9, date: 1e9 - 11 * 60, from: { id: V18, first_name: 'X' }, chat: { id: GRP, type: 'supergroup' }, text });
    let w = world(); await w.bot._t.onMessage(old('/ampel rot'));
    assert.strictEqual(w.A._test.tgs().lights[V18], 'rot');
    await w.bot._t.onMessage(old('/ampel aus'));
    assert.strictEqual(w.A._test.tgs().lights[V18], 'rot'); assert.ok(w.A._test.tgs().safe[V18] > Date.now());
    w = world(); await w.say('/ampel rot'); await w.bot._t.onMessage(old('/ampel gruen')); await w.bot._t.onMessage(old('/ampel gelb'));
    assert.strictEqual(w.A._test.tgs().lights[V18], 'rot'); assert.ok(!w.A._test.tgs().safe[V18]);
});

test('Telegram 🔞 B4: /ampel gruen während des eigenen /nsfw bekommt eine kurze Antwort', async () => {
    const w = world(), go = hold(w, 'img_random');
    const p = w.bot._t.handle([upd('/nsfw fox')]); await later();
    const q = w.bot._t.handle([upd('/ampel gruen')]); await later();
    assert.ok(w.sent.some(m => /läuft noch/.test(m.text)));
    go(); await Promise.all([p, q]);
});

test('Telegram 🔞 A3: ein spätes altes Ja überschreibt kein neueres Nein', async () => {
    const w = world();
    const real = w.site.call; let go; const gate = new Promise(r => { go = r; }); let first = true;
    w.site.call = async (a, d) => { const res = await real(a, d); if (a === 'telegram.verify18' && first) { first = false; await gate; } return res; };
    const old = w.A.tgCheck({ chat: { id: GRP, type: 'supergroup' }, user: V18 }); await later();
    w.web.links[V18] = { v: false };
    w.A._test.tgvcache.clear();
    assert.ok(await w.A.tgCheck({ chat: { id: GRP, type: 'supergroup' }, user: V18 }));
    go();
    assert.ok(await old);
    assert.ok(await w.A.tgCheck({ chat: { id: GRP, type: 'supergroup' }, user: V18 }));
});

// ---------------- 2.25.2 ----------------
const NORMAL = { id: OTHER, type: 'supergroup', title: 'Normal' }, FOREIGN = { id: -1005, type: 'supergroup', title: 'Fremd' }, DM = { id: V18, type: 'private' };
const PAUSED = '🔴 Verstanden – du bist pausiert.';

test('Telegram 🔞 2.25.2: rot wirkt aus jedem Chat; 🔴, red, stop, stopp zählen; /stop und fremde Bots lösen nichts aus', async () => {
    for (const chat of [NORMAL, FOREIGN, DM, undefined]) for (const t of ['/ampel rot', '/ampel 🔴', '/ampel🔴', '/ampel red', '/ampel STOP!', '/ampel stopp']) {
        const w = world(); await w.say(t, V18, chat);
        assert.strictEqual(w.A._test.tgs().lights[V18], 'rot', t + ' ' + (chat && chat.title));
    }
    for (const t of ['/stop', '/stopp', '/ampel@AndererBot rot', '/ampel stoppuhr', '/ampel reden']) {
        const w = world(); await w.say(t, V18, NORMAL);
        assert.strictEqual(w.A._test.tgs().lights[V18], undefined, t);
        assert.ok(!w.A._test.tgs().safe[V18], t);
        assert.deepStrictEqual(w.sent, [], t);
    }
});

test('Telegram 🔞 2.25.2: Antwort ausführlich nur privat und in 18+-Gruppen, sonst neutral oder nichts', async () => {
    for (const cmd of ['/ampel rot', '/safeword']) {
        for (const [chat, expect] of [[NORMAL, PAUSED], [FOREIGN, null], [DM, /18\+-Funktionen/], [undefined, /18\+-Funktionen/]]) {
            const w = world(); await w.bot._t.handle([Object.assign(upd(cmd), chat ? { message: Object.assign(upd(cmd).message, { chat }) } : {})]);
            if (expect === null) assert.deepStrictEqual(w.sent, [], cmd);
            else { assert.strictEqual(w.sent.length, 1, cmd); if (expect === PAUSED) assert.strictEqual(w.sent[0].text, PAUSED, cmd); else assert.match(w.sent[0].text, expect, cmd); }
        }
    }
    // alles andere bleibt in normalen Gruppen still und hebt nichts auf
    const w = world(); await w.say('/ampel rot', V18, DM); w.sent.length = 0;
    for (const t of ['/ampel aus', '/ampel gruen', '/ampel gelb', '/ampel', '/ampel lila']) await w.say(t, V18, NORMAL);
    assert.deepStrictEqual(w.sent, []); assert.strictEqual(w.A._test.tgs().lights[V18], 'rot');
});

test('Telegram 🔞 2.25.2: verspätetes rot in normaler Gruppe → Rot (kein Safeword), neutral; verspätetes aus dort still', async () => {
    const old = (text, chat) => ({ message_id: 9, date: 1e9 - 11 * 60, from: { id: V18, first_name: 'X' }, chat, text });
    let w = world(); await w.bot._t.onMessage(old('/ampel rot', NORMAL));
    assert.strictEqual(w.A._test.tgs().lights[V18], 'rot'); assert.ok(!w.A._test.tgs().safe[V18]);
    assert.deepStrictEqual(w.sent.map(m => m.text), [PAUSED]);
    w = world(); await w.bot._t.onMessage(old('/ampel rot', FOREIGN));
    assert.strictEqual(w.A._test.tgs().lights[V18], 'rot'); assert.ok(!w.A._test.tgs().safe[V18]); assert.deepStrictEqual(w.sent, []);
    w = world(); await w.bot._t.onMessage(old('/ampel aus', NORMAL));
    assert.ok(w.A._test.tgs().safe[V18] > Date.now()); assert.deepStrictEqual(w.sent, []);
});

test('Telegram 🔞 2.25.2: Antwortbremse je Person und Farbe – die Wirkung wird nie gebremst', async () => {
    const w = world();
    await w.say('/ampel rot'); assert.strictEqual(w.sent.length, 1);
    delete w.A._test.tgs().lights[V18];
    await w.say('/ampel rot'); assert.strictEqual(w.sent.length, 1, 'gleiche Farbe: keine zweite Antwort');
    assert.strictEqual(w.A._test.tgs().lights[V18], 'rot', 'Wirkung trotzdem');
    await w.say('/safeword'); assert.strictEqual(w.sent.length, 2, 'andere Farbe antwortet');
    await w.say('/ampel rot', NV); assert.strictEqual(w.sent.length, 3, 'andere Person antwortet');
    await w.say('/ampel aus'); await w.say('/ampel aus'); assert.strictEqual(w.sent.length, 4);
});

test('Telegram 🔞 2.25.2: die globale Befehlsliste verrät beim Safeword nichts', async () => {
    const w = world(); await w.bot.start();
    const sets = w.tcalls.filter(c => c[0] === 'setMyCommands');
    assert.doesNotMatch(JSON.stringify(sets.find(c => !c[1].scope)[1]), /18\+|🔞|NSFW/i);
});

test('Telegram 🔞 2.25.2: Satzzeichen direkt hinter /safeword und /ampel wirkt wie ohne', async () => {
    for (const t of ['/safeword!', '/safeword,', '/safeword.', '/SAFEWORD!!', '/safeword@GhostBot!']) {
        const w = world(); await w.bot._t.handle([upd(t)]);
        assert.ok(w.A._test.tgs().safe[V18] > Date.now(), t);
        assert.strictEqual(w.sent.length, 1, t);
    }
    for (const t of ['/ampel: rot', '/ampel@GhostBot: rot']) {
        const w = world(); await w.bot._t.handle([upd(t)]);
        assert.strictEqual(w.A._test.tgs().lights[V18], 'rot', t);
    }
    for (const t of ['/safewordx', '/safewordä', '/safeword@AndererBot!', '/nsfw!']) {
        const w = world(); await w.bot._t.handle([upd(t)]);
        assert.ok(!w.A._test.tgs().safe[V18], t);
        assert.deepStrictEqual(w.sent, [], t);
    }
});

test('Telegram 🔞 2.25.2: rot – grün – rot innerhalb von 10 s: auch die zweite Rot-Antwort kommt', async () => {
    const w = world();
    for (const t of ['/ampel rot', '/ampel gruen', '/ampel rot', '/ampel rot']) await w.say(t);
    assert.strictEqual(w.sent.filter(m => /Ampel auf rot/.test(m.text)).length, 2);
    // Farbwechsel in der Direktnachricht setzt auch die Bremse der Gruppe zurück
    w.sent.length = 0;
    await w.say('/ampel gruen', V18, DM); await w.say('/ampel rot');
    assert.strictEqual(w.sent.filter(m => /Ampel auf rot/.test(m.text)).length, 1);
});

test('Telegram 🔞 V2: „rot“ nach mehr als 300 Zeichen bleibt Rot', async () => {
    const w = world(); await w.say('/ampel rot');
    await w.say('/ampel gruen' + '.'.repeat(300) + ' nein, rot');
    assert.strictEqual(w.A._test.tgs().lights[V18], 'rot');
    const w2 = world(); await w2.say('/ampel ' + 'bitte aufhoeren '.repeat(30) + 'rot');
    assert.strictEqual(w2.A._test.tgs().lights[V18], 'rot');
});

test('Telegram 🔞 A3: Fragezeichen und Zeichen lockern nichts; 🛑 ⛔ 🟥 sind Rot', async () => {
    for (const t of ['aus?', 'grün?', 'gruen ❌', 'grün 👎', 'gelb?']) {
        const w = world(); await w.say('/ampel rot'); await w.say('/ampel ' + t);
        assert.strictEqual(w.A._test.tgs().lights[V18], 'rot', t);
    }
    for (const t of ['🛑', '⛔', '🟥', 'gruen 🛑', 'aus 🛑', 'gelb ⛔']) {
        const w = world(); w.A._test.tgs().lights[V18] = 'gelb'; await w.say('/ampel ' + t);
        assert.strictEqual(w.A._test.tgs().lights[V18], 'rot', t);
    }
});

test('Telegram 🔞 A4: Bildunterschrift und bearbeitete Nachricht schützen, lockern nie', async () => {
    const photo = caption => { const u = upd('x'); delete u.message.text; u.message.caption = caption; u.message.photo = [{}]; return u; };
    const edited = text => { const u = upd(text); return { update_id: u.update_id, edited_message: Object.assign(u.message, { edit_date: 1e9 }) }; };
    for (const make of [photo, edited]) {
        let w = world(); await w.bot._t.handle([make('/ampel rot')]); assert.strictEqual(w.A._test.tgs().lights[V18], 'rot'); assert.strictEqual(w.sent.length, 1);
        w = world(); await w.bot._t.handle([make('/safeword')]); assert.ok(w.A._test.tgs().safe[V18] > Date.now());
        w = world(); await w.say('/ampel rot'); w.sent.length = 0;
        for (const t of ['/ampel gruen', '/ampel gelb', '/ampel aus', '/nsfw fox']) await w.bot._t.handle([make(t)]);
        assert.strictEqual(w.A._test.tgs().lights[V18], 'rot'); assert.deepStrictEqual(w.sent, []);
        assert.ok(!w.calls.some(c => c[0] === 'img_random'));
    }
    const w = world(); await w.bot.start();
    assert.ok(w.tcalls.find(c => c[0] === 'getUpdates')[1].allowed_updates.includes('edited_message'));
});

test('Telegram 🔞 A4: anonym / als Kanal → neutraler Hinweis auf die Direktnachricht, gebremst, ohne Wirkung', async () => {
    const w = world();
    const anon = text => { const u = upd(text); Object.assign(u.message, { from: { id: 1087968824, is_bot: true }, sender_chat: { id: GRP, type: 'supergroup' } }); return u; };
    await w.bot._t.handle([anon('/safeword')]); await w.bot._t.handle([anon('/ampel rot')]);
    assert.strictEqual(w.sent.length, 1);
    assert.match(w.sent[0].text, /Direktnachricht/); assert.doesNotMatch(w.sent[0].text, /18|NSFW|🔞/);
    assert.deepStrictEqual([w.A._test.tgs().lights, w.A._test.tgs().safe], [{}, {}]);
    w.sent.length = 0; await w.bot._t.handle([anon('/ampel gruen')]); assert.deepStrictEqual(w.sent, []);
});

test('Telegram 🔞 A5: weitergeleitet schützt, lockert nie', async () => {
    const fwd = text => { const u = upd(text); u.message.forward_origin = { type: 'user' }; return u; };
    const w = world(); await w.bot._t.handle([fwd('/ampel rot')]); assert.strictEqual(w.A._test.tgs().lights[V18], 'rot');
    for (const t of ['/ampel aus', '/ampel gruen', '/ampel gelb']) await w.bot._t.handle([fwd(t)]);
    assert.strictEqual(w.A._test.tgs().lights[V18], 'rot');
    await w.bot._t.handle([fwd('/safeword')]); assert.ok(w.A._test.tgs().safe[V18] > Date.now());
});

test('Telegram 🔞 S2: höchstens 5 Antworten je Person in 10 s; die Wirkung bleibt', async () => {
    const w = world();
    for (let i = 0; i < 20; i++) { await w.say('/ampel rot', V18, NORMAL); await w.say('/safeword', V18, NORMAL); }
    assert.strictEqual(w.sent.length, 5);
    await w.say('/ampel aus', V18, DM); assert.strictEqual(w.A._test.tgs().lights[V18], undefined);
    await w.say('/ampel rot', V18, DM); assert.strictEqual(w.A._test.tgs().lights[V18], 'rot');
    assert.strictEqual(w.sent.length, 5);
    await w.say('/ampel rot', NV, NORMAL); assert.strictEqual(w.sent.length, 6, 'andere Person');
});

test('Telegram 🔞 A6: die Antwort verspricht nur Telegram und nennt Discord', async () => {
    for (const cmd of ['/ampel rot', '/safeword']) {
        const w = world(); await w.say(cmd, V18, DM);
        assert.match(w.sent[0].text, /auf Telegram/, cmd); assert.match(w.sent[0].text, /Auf Discord bitte dort ebenfalls/, cmd);
    }
});
