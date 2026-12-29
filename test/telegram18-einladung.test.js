'use strict';
/* 🔞 *** (Details: CHANGELOG-NSFW.md) – 18+-Telegram-Gruppen nur mit Einladung über die Webseite: Beitrittsanfragen annehmen/ablehnen,
 * Entfernen nach Ablauf (Abgleich), Not-Aus, fail closed ohne Webseite, Admins nie entfernen. Nur nachgebaute Telegram-API und Webseite. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const adultMod = require('../adult');
const platformMod = require('../platform');
const telegram = require('../telegram');

const TOKEN = '123456:' + 'A'.repeat(30);
const GRP = -1001234567890, OTHER = -1009999, OK = 111, NO = 222, ADMIN = 999, DC = '123456789012345678', GUILD = '223456789012345678';
const resp = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

function world() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-tg18e-'));
    const store = new Store(dir);
    const calls = [];
    const web = { fail: false, allowed: new Set([String(OK)]), panic: false, bad: false };
    const site = { call: async (a, d) => {
        calls.push([a, d]);
        if (web.fail) throw new Error('Webseite nicht erreichbar.');
        if (web.slow && a === 'telegram.members18') await web.slow;
        if (a === 'nsfw_state') return { on: !web.panic };
        if (a === 'telegram.join18') { if (web.panic) return { approve: false, reason: 'panik' }; const y = web.allowed.has(String(d.tg_id)); return { approve: y, reason: y ? '' : 'freischaltung', text: y ? '' : 'Keine aktive Freischaltung.' }; }
        if (a === 'telegram.members18') { if (web.bad) return { nope: 1 }; return { keep: web.panic ? [] : d.ids.filter(x => web.allowed.has(String(x))), panic: web.panic }; }
        if (a === 'telegram.verify18') { if (web.verifyFail) throw new Error('Webseite nicht erreichbar.'); return { verified: true, linked: true, discord_id: DC }; }
        return {};
    } };
    const A = adultMod.create({ rest: async () => ({}), log: () => {}, store, site, botId: () => 'BOT', telegramAdultChats: String(GRP), tgFile: path.join(dir, 'telegram18.json') });
    const tcalls = [];
    const fetchFn = async (url, opt) => {
        const method = url.split('/').pop(), body = opt.body ? JSON.parse(opt.body) : {}; tcalls.push([method, body]);
        if (method === 'getChatMember') return resp(200, { ok: true, result: { status: body.user_id === ADMIN ? 'administrator' : 'member' } });
        if (method === 'sendMessage') return resp(200, { ok: true, result: { message_id: 1 } });
        return resp(200, { ok: true, result: true });
    };
    const pl = platformMod.create({ H: {}, WH: {}, file: path.join(dir, 'platforms.json') });
    const bot = telegram.create({ cfg: { token: TOKEN }, fetchFn, site, platform: pl, adult: A, log: () => {}, sleep: async () => {}, now: () => 1e12 });
    const req = (from, chat = { id: GRP, type: 'supergroup', title: 'Ü18' }) => bot._t.handle([{ update_id: 1, chat_join_request: { chat, from: { id: from, is_bot: false, first_name: 'X' }, user_chat_id: from, date: 1 } }]);
    const m = name => tcalls.filter(c => c[0] === name);
    return { A, store, web, calls, tcalls, bot, req, m };
}

test('Telegram 🔞 Einladung: Anfrage mit Freischaltung → angenommen und gemerkt', async () => {
    const w = world();
    await w.req(OK);
    assert.deepStrictEqual(w.m('approveChatJoinRequest').map(c => c[1]), [{ chat_id: GRP, user_id: OK }]);
    assert.strictEqual(w.m('declineChatJoinRequest').length, 0);
    assert.deepStrictEqual(w.calls.find(c => c[0] === 'telegram.join18')[1], { tg_id: String(OK), chat_id: String(GRP), chat_username: '' });
    assert.ok(w.A._test.tgs().members[String(GRP)][String(OK)]);
});

test('Telegram 🔞 Einladung: ohne Freischaltung → abgelehnt, kurze Nachricht an die Person, nichts gemerkt', async () => {
    const w = world();
    await w.req(NO);
    assert.strictEqual(w.m('approveChatJoinRequest').length, 0);
    assert.deepStrictEqual(w.m('declineChatJoinRequest').map(c => c[1]), [{ chat_id: GRP, user_id: NO }]);
    const dm = w.m('sendMessage')[0][1];
    assert.strictEqual(dm.chat_id, NO); assert.match(dm.text, /abgelehnt.*Freischaltung/);
    assert.deepStrictEqual(w.A._test.tgs().members, {});
});

test('Telegram 🔞 Einladung: Webseite nicht erreichbar → abgelehnt (fail closed)', async () => {
    const w = world(); w.web.fail = true;
    await w.req(OK);
    assert.strictEqual(w.m('approveChatJoinRequest').length, 0);
    assert.strictEqual(w.m('declineChatJoinRequest').length, 1);
});

test('Telegram 🔞 Einladung: fremde Gruppe wird nicht angefasst, Bots nie aufgenommen', async () => {
    const w = world();
    await w.req(OK, { id: OTHER, type: 'supergroup', title: 'Normal' });
    assert.strictEqual(w.m('approveChatJoinRequest').length + w.m('declineChatJoinRequest').length, 0);
    assert.ok(!w.calls.some(c => c[0] === 'telegram.join18'));
    await w.bot._t.handle([{ update_id: 2, chat_join_request: { chat: { id: GRP, type: 'supergroup' }, from: { id: OK, is_bot: true }, user_chat_id: OK } }]);
    assert.strictEqual(w.m('approveChatJoinRequest').length, 0);
    assert.strictEqual(w.m('declineChatJoinRequest').length, 1);
});

test('Telegram 🔞 Einladung: eigenes Safeword → Anfrage abgelehnt', async () => {
    const w = world();
    await w.A.tgRun('safeword', '', { chat: { id: OK, type: 'private' }, user: String(OK) });
    await w.req(OK);
    assert.strictEqual(w.m('approveChatJoinRequest').length, 0);
    assert.ok(!w.calls.some(c => c[0] === 'telegram.join18'));
});

test('Telegram 🔞 Einladung: Rot oder Safeword auf Discord, Zwischenspeicher leer → abgelehnt', async () => {
    for (const a of [{ lights: { [DC]: 'rot' } }, { safe: { [DC]: 9e15 } }]) {
        const w = world();
        w.store.get(GUILD).adult = a;
        await w.req(OK);
        assert.strictEqual(w.m('approveChatJoinRequest').length, 0, JSON.stringify(a));
        assert.strictEqual(w.m('declineChatJoinRequest').length, 1);
    }
});

test('Telegram 🔞 Einladung: Discord-Kennung nicht prüfbar → abgelehnt', async () => {
    const w = world(); w.web.verifyFail = true;
    await w.req(OK);
    assert.strictEqual(w.m('approveChatJoinRequest').length, 0);
    assert.strictEqual(w.m('declineChatJoinRequest').length, 1);
});

test('Telegram 🔞 Einladung: Freischaltung abgelaufen → Abgleich entfernt (ban + unban), andere bleiben', async () => {
    const w = world();
    w.web.allowed.add('333');
    await w.req(OK); await w.req(333);
    w.web.allowed.delete(String(OK));   // abgelaufen / beendet / Verified 18+ weg / gebannt – entscheidet die Webseite
    const r = await w.A.tgReconcile('Test');
    assert.deepStrictEqual(r, { checked: 2, removed: 1 });
    assert.deepStrictEqual(w.m('banChatMember').map(c => c[1].user_id), [OK]);
    assert.deepStrictEqual(w.m('unbanChatMember').map(c => [c[1].user_id, c[1].only_if_banned]), [[OK, true]]);
    assert.deepStrictEqual(Object.keys(w.A._test.tgs().members[String(GRP)]), ['333']);
});

test('Telegram 🔞 Einladung: Abgleich ohne Webseite oder mit unklarer Antwort → niemand entfernt', async () => {
    const w = world();
    await w.req(OK);
    w.web.allowed.clear(); w.web.fail = true;
    assert.strictEqual((await w.A.tgReconcile()).removed, 0);
    w.web.fail = false; w.web.bad = true;
    assert.strictEqual((await w.A.tgReconcile()).removed, 0);
    assert.strictEqual(w.m('banChatMember').length, 0);
    w.web.bad = false;   // nächste erfolgreiche Prüfung → abgeglichen
    assert.strictEqual((await w.A.tgReconcile()).removed, 1);
});

test('Telegram 🔞 Einladung: Not-Aus der Webseite → sofort alle raus (ohne Rückfrage), Admins nie', async () => {
    const w = world();
    w.web.allowed.add(String(ADMIN));
    await w.req(OK); await w.req(ADMIN);
    w.web.fail = true;   // auch ohne Webseite: der Not-Aus kam signiert von der Webseite
    await w.A.sitePanic();
    assert.deepStrictEqual(w.m('banChatMember').map(c => c[1].user_id), [OK]);
    assert.ok(!w.calls.some(c => c[0] === 'telegram.members18'));
});

test('Telegram 🔞 Einladung: ohne Anfrage in der Gruppe aufgetaucht → sofort geprüft und entfernt', async () => {
    const w = world();
    await w.bot._t.handle([{ update_id: 3, chat_member: { chat: { id: GRP, type: 'supergroup' }, from: { id: ADMIN }, new_chat_member: { status: 'member', user: { id: NO, is_bot: false } }, old_chat_member: { status: 'left', user: { id: NO } } } }]);
    assert.deepStrictEqual(w.m('banChatMember').map(c => c[1].user_id), [NO]);
    // Nachricht einer bekannten, freigeschalteten Person → bleibt
    await w.bot._t.handle([{ update_id: 4, message: { message_id: 9, date: 1e9, chat: { id: GRP, type: 'supergroup' }, from: { id: OK, is_bot: false }, text: 'hallo' } }]);
    assert.deepStrictEqual(w.m('banChatMember').map(c => c[1].user_id), [NO]);
    assert.ok(w.A._test.tgs().members[String(GRP)][String(OK)]);
    // Austritt → vergessen
    await w.bot._t.handle([{ update_id: 5, chat_member: { chat: { id: GRP, type: 'supergroup' }, new_chat_member: { status: 'left', user: { id: OK } } } }]);
    assert.ok(!(w.A._test.tgs().members[String(GRP)] || {})[String(OK)]);
});

test('Telegram 🔞 Einladung: Zeitsteuerung gleicht höchstens alle 5 Minuten ab', async () => {
    const w = world();
    await w.req(OK);
    const n = () => w.calls.filter(c => c[0] === 'telegram.members18').length;
    const t0 = Date.now();
    await w.A.tick(t0); assert.strictEqual(n(), 1);
    await w.A.tick(t0 + 60000); assert.strictEqual(n(), 1);
    await w.A.tick(t0 + 5 * 60000); assert.strictEqual(n(), 2);
});

test('Telegram 🔞 Einladung: Annahme während eines laufenden Abgleichs wird nicht mit entfernt', async () => {
    const w = world();
    w.web.allowed.add('333');
    await w.req(OK);
    let release; w.web.slow = new Promise(r => { release = r; });
    const rec = w.A.tgReconcile('Test');   // fragt nur OK ab und wartet
    w.web.slow = null;
    await w.req(333);                      // währenddessen angenommen
    w.web.allowed.delete('333');           // spätere Antwort kennt 333 nicht – darf trotzdem nicht entfernt werden (nicht geprüft)
    release();
    const r = await rec;
    assert.deepStrictEqual(r, { checked: 1, removed: 0 });
    assert.strictEqual(w.m('banChatMember').length, 0);
    assert.ok(w.A._test.tgs().members[String(GRP)]['333']);
    assert.strictEqual((await w.A.tgReconcile('Test')).removed, 1);   // nächster Abgleich prüft 333
});

test('Telegram 🔞 Einladung: kaputte telegram18.json → Kopie behalten, ungültige Einträge nie benutzt', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gn-tg18k-'));
    const file = path.join(dir, 'telegram18.json');
    fs.writeFileSync(file, '{kaputt');
    const logs = [];
    adultMod.create({ rest: async () => ({}), log: (...a) => logs.push(a.join(' ')), store: new Store(dir), site: null, botId: () => 'BOT', telegramAdultChats: String(GRP), tgFile: file });
    assert.ok(fs.readdirSync(dir).some(f => f.startsWith('telegram18.json.kaputt-')));
    assert.ok(logs.some(l => /unlesbar/.test(l)));
    fs.writeFileSync(file, JSON.stringify({ members: { [String(GRP)]: { '0': 1, abc: 1, [String(OK)]: 1 }, x: { [String(OK)]: 1 }, '-5': 'str' } }));
    const A = adultMod.create({ rest: async () => ({}), log: () => {}, store: new Store(dir), site: null, botId: () => 'BOT', telegramAdultChats: String(GRP), tgFile: file });
    assert.deepStrictEqual(A._test.tgs().members, { [String(GRP)]: { [String(OK)]: 1 } });
});

test('Telegram 🔞 Einladung: Admins werden beim Abgleich nicht entfernt und vergessen', async () => {
    const w = world();
    w.web.allowed.add(String(ADMIN));
    await w.req(ADMIN);
    w.web.allowed.delete(String(ADMIN));
    await w.A.tgReconcile('Test');
    assert.strictEqual(w.m('banChatMember').length, 0);
    assert.ok(!(w.A._test.tgs().members[String(GRP)] || {})[String(ADMIN)]);
});

test('Telegram 🔞 Einladung: Ampel rot derselben Person auf Discord stoppt auch den Beitritt', async () => {
    const w = world();
    const G = '111111111111111111', DID = '700000000000000005';
    w.A._test.tgvcache.set(String(OK), { at: Date.now(), v: { ok: true, linked: true, discord: DID } });
    const a = w.A.cfg(G); a.lights[DID] = 'rot'; w.store.save(G);
    await w.req(OK);
    assert.strictEqual(w.m('approveChatJoinRequest').length, 0);
    assert.strictEqual(w.m('declineChatJoinRequest').length, 1);
    assert.ok(!w.calls.some(c => c[0] === 'telegram.join18'));
});
