'use strict';
// Moderation und AutoMod für GhostChat/Telegram: nur Attrappen – kein Netz. Alle IDs sind erfunden.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../platform');
const telegram = require('../telegram');
const matrix = require('../matrix');
const rooms = require('../rooms');
const { linkHit } = require('../moderation');

const HOME = '111111111111111111', OWNER = '700000000000000001';
const TG = { BOT: 99, CHEF: 10, HELFER: 11, MIA: 20, TOM: 21 };
const settle = () => new Promise(r => setTimeout(r, 30));

function fakes(o = {}) {
    let t = 1_800_000_000_000, mid = 100;
    const clock = () => t, calls = [], mx = [], logs = [];
    const chats = { '-100': { id: -100, type: 'supergroup', title: 'Testgruppe' }, '-200': { id: -200, type: 'supergroup', title: 'Geheim', username: 'geheim' } };
    const members = { [TG.BOT]: { status: 'administrator', can_delete_messages: true, can_restrict_members: true }, [TG.CHEF]: { status: 'creator' }, [TG.HELFER]: { status: 'administrator', can_restrict_members: false }, [TG.MIA]: { status: 'member' }, [TG.TOM]: { status: 'member' } };
    const opt = { allow: true, gap: 0, createVersion: '', onPut: null };
    const tgFetch = async (u, init) => {
        const method = u.split('/').pop(), p = JSON.parse(init.body || '{}'); calls.push([method, p]);
        if (opt.tgSlow) await new Promise(r => setTimeout(r, 20));
        const ok = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) }), no = () => ({ ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description: 'Bad Request: user not found' }) });
        if (method === 'getChat') return ok(chats[p.chat_id]);
        if (method === 'getChatMember') return members[p.user_id] ? ok(Object.assign({ user: { id: p.user_id, first_name: 'U' + p.user_id, username: 'u' + p.user_id } }, members[p.user_id])) : no();
        if (method === 'getChatMemberCount') return ok(5);
        if (method === 'getChatAdministrators') return ok([{ status: 'creator', user: { id: TG.CHEF, first_name: 'Chef' } }]);
        return ok({ message_id: 1 });
    };
    const levels = { '@bot:x': o.botLevel === undefined ? 50 : o.botLevel, '@mod:x': 50, '@admin:x': 100 };
    const mxFetch = async (u, init) => {
        const p = decodeURIComponent(new URL(u).pathname.replace('/_matrix/client/v3', '')), body = init.body ? JSON.parse(init.body) : undefined;
        const res = (status, j) => ({ ok: status < 400, status, json: async () => j });
        const pl = () => ({ users: Object.assign({}, levels), events: { 'm.room.power_levels': 50 } });
        if (opt.gap && /\/state$/.test(p)) { const snap = pl(); await new Promise(r => setTimeout(r, opt.gap)); return res(200, [{ type: 'm.room.power_levels', state_key: '', content: snap }]); }
        if (/\/state\/m\.room\.member\//.test(p)) return res(404, { errcode: 'M_NOT_FOUND' });
        if (init.method === 'PUT' && /power_levels/.test(p) && opt.onPut) opt.onPut();
        if (/\/state\/m\.room\.power_levels\/$/.test(p)) { if (init.method === 'PUT') { mx.push(['levels', body.users]); for (const k of Object.keys(levels)) delete levels[k]; Object.assign(levels, body.users); return res(200, {}); } return res(200, pl()); }
        if (/\/state\/m\.room\.name\/$/.test(p)) return res(200, { name: 'Treff' });
        if (/\/state\/[^/]+\/$/.test(p)) return res(404, { errcode: 'M_NOT_FOUND' });
        if (/\/state$/.test(p)) return res(200, (opt.createVersion ? [{ type: 'm.room.create', state_key: '', sender: '@gruender:x', content: { room_version: opt.createVersion } }] : []).concat({ type: 'm.room.power_levels', state_key: '', content: pl() }));
        if (/joined_members$/.test(p)) return res(200, { joined: { '@bot:x': {}, '@mod:x': {}, '@mia:x': { display_name: 'Mia' } } });
        if (/\/event\//.test(p) && opt.onEvent) opt.onEvent();
        if (/\/event\//.test(p) && opt.noEvent) return res(404, { errcode: 'M_NOT_FOUND' });
        if (/\/event\//.test(p)) return res(200, { sender: '@mia:x', content: opt.parent || { body: 'x' } });
        mx.push([p.replace(/^\/rooms\/[^/]+\//, '').replace(/\/[0-9a-f-]{36}$/, ''), body]);
        return res(200, {});
    };
    const site = { call: async () => { opt.asked = (opt.asked || 0) + 1; if (opt.wait) await opt.wait; return { allowed: opt.allow }; } };
    const PL = platform.create({ H: {}, WH: {}, now: clock, log: () => {} });
    const adult = { tgChatOk: c => c.username === 'geheim' || String(c.id) === '-200', tgKnows: () => false, tgSeen: async () => {} };
    const T = telegram.create({ cfg: { token: '123456:' + 'a'.repeat(35) }, fetchFn: tgFetch, site, platform: PL, adult, log: (...a) => logs.push(a.join(' ')), now: clock });
    T._t.setId(TG.BOT);
    const M = matrix.create({ cfg: { homeserver: 'https://matrix.example', token: 'tok' }, fetchFn: mxFetch, site, platform: PL, log: (...a) => logs.push(a.join(' ')), now: clock });
    M._t.setMe('@bot:x'); M._t.joined.add('!ok:x');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-mod-')), 'rooms.json');
    const env = { HOME_GUILD_ID: o.nohome ? '' : HOME, OWNER_ID: OWNER };
    const again = () => rooms.create({ platform: PL, tg: T, mx: M, file, log: (...a) => logs.push(a.join(' ')), now: clock, env: () => env, botGuilds: () => [HOME], batchMs: 20 });
    const R = again();
    const replies = () => calls.filter(c => c[0] === 'sendMessage').map(c => c[1].text);
    /** Telegram-Nachricht von from; reply = ID, auf deren Nachricht geantwortet wird */
    const say = async (from, text, extra = {}, chat = '-100') => {
        t += 3000;
        const m = Object.assign({ message_id: ++mid, date: Math.floor(t / 1000), chat: chats[chat], from: { id: from, first_name: 'U' + from, username: 'u' + from }, text }, extra.reply ? { reply_to_message: { text: 'x', from: { id: extra.reply, first_name: 'U' + extra.reply } } } : {}, extra.msg);
        await T._t.handle([extra.edited ? { update_id: mid, edited_message: m } : { update_id: mid, message: m }]); await settle();
    };
    const mxSay = async (sender, body, content = {}) => {
        t += 3000;
        await M._t.handleSync({ rooms: { join: { '!ok:x': { timeline: { events: [{ type: 'm.room.message', event_id: '$e' + (++mid), sender, origin_server_ts: t, content: Object.assign({ msgtype: 'm.text', body }, content) }] } } } } }, false); await settle();
    };
    const acted = () => calls.filter(c => /restrictChatMember|banChatMember|unbanChatMember|deleteMessage/.test(c[0])).map(c => c[0]);
    return { opt, chats, again, R, PL, T, M, calls, mx, logs, levels, members, say, mxSay, replies, acted, file, step: ms => { t += ms; }, now: clock };
}
const tg = 'telegram:-100', mxk = 'matrix:!ok:x';

test('Telegram-Befehle: nur Admins mit Recht, nie gegen Admins oder den Bot, Antwort oder @Name', async () => {
    const f = fakes();
    await f.say(TG.TOM, '/bann', { reply: TG.MIA }); assert.match(f.replies().at(-1), /dürfen nur/);
    await f.say(TG.HELFER, '/kick', { reply: TG.MIA }); assert.match(f.replies().at(-1), /dürfen nur/, 'Admin ohne Sperr-Recht');
    for (const [who, re] of [[TG.HELFER, /Admins/], [TG.BOT, /Bot/], [TG.CHEF, /dir selbst/]]) { await f.say(TG.CHEF, '/bann', { reply: who }); assert.match(f.replies().at(-1), re); }
    await f.say(TG.CHEF, '/bann 5555'); assert.match(f.replies().at(-1), /nicht geprüft/);
    assert.deepStrictEqual(f.acted(), [], 'bis hierher nichts ausgeführt');
    await f.say(TG.MIA, 'hallo');
    await f.say(TG.CHEF, '/stumm @u' + TG.MIA + ' 10m laut');
    const r = f.calls.find(c => c[0] === 'restrictChatMember')[1];
    assert.deepStrictEqual([r.user_id, r.permissions.can_send_messages, r.until_date], [TG.MIA, false, Math.floor(f.now() / 1000) + 600]);
    await f.say(TG.CHEF, '/kick', { reply: TG.MIA }); await f.say(TG.CHEF, '/bann', { reply: TG.TOM }); await f.say(TG.CHEF, '/entbannen ' + 'x', { reply: TG.TOM });
    assert.deepStrictEqual(f.acted(), ['restrictChatMember', 'banChatMember', 'unbanChatMember', 'banChatMember', 'unbanChatMember']);
    await f.say(TG.CHEF, '/warnen', { reply: TG.MIA }); await f.say(TG.CHEF, '/warnen', { reply: TG.MIA }); assert.match(f.replies().at(-1), /2\. Verwarnung/);
});

test('Telegram: fehlt dem Bot das Recht, passiert nichts und die Meldung sagt es; 18+-Gruppen haben keine Moderation und kein Protokoll', async () => {
    const f = fakes();
    f.members[TG.BOT] = { status: 'administrator' };
    await f.say(TG.CHEF, '/kick', { reply: TG.MIA }); assert.match(f.replies().at(-1), /fehlt: Admin-Recht „Nutzer sperren“/);
    assert.deepStrictEqual(f.acted(), []);
    await f.say(TG.MIA, 'x');
    const i = await f.R.handle({ op: 'mod_info', key: tg }, 'x');
    assert.deepStrictEqual(i.rights.filter(r => !r.ok).map(r => r.missing), ['Nachrichten löschen', 'Nutzer sperren', 'Nutzer sperren', 'Nutzer sperren']);
    await f.say(TG.CHEF, '/warnen', { reply: TG.MIA }, '-200'); assert.match(f.replies().at(-1), /nicht verfügbar/);
    f.R.flush();
    assert.ok(!/telegram:-200/.test(fs.readFileSync(f.file, 'utf8')));
    await assert.rejects(f.R.handle({ op: 'mod_do', key: 'telegram:-200', action: 'warn', user: '20' }, 'x'), /Unbekannter Raum/);
});

test('GhostChat: Power-Level entscheiden; stumm befristet und zurück; Rechteanzeige', async () => {
    const f = fakes();
    await f.mxSay('@mia:x', '!kick @mod:x'); assert.match(f.mx.at(-1)[1].body, /dürfen nur/);
    await f.mxSay('@mod:x', '!bann @admin:x'); assert.match(f.mx.at(-1)[1].body, /Admins/);
    await f.mxSay('@mod:x', '!bann @bot:x'); assert.match(f.mx.at(-1)[1].body, /Bot/);
    assert.ok(!f.mx.some(c => ['ban', 'kick', 'levels'].includes(c[0])));
    await f.mxSay('@mod:x', '!stumm 10m Ruhe', { 'm.relates_to': { 'm.in_reply_to': { event_id: '$x' } } });
    assert.strictEqual(f.levels['@mia:x'], -4213);
    const list = await f.R.handle({ op: 'members', key: mxk }, 'x');
    assert.deepStrictEqual(list.members.map(m => [m.name, m.role, m.protected]), [['bot', 'Moderation (50)', true], ['mod', 'Moderation (50)', true], ['Mia', 'stumm', false]]);
    f.step(11 * 60000); await f.R.tick();
    assert.strictEqual(f.levels['@mia:x'], undefined, 'Frist abgelaufen');
    await assert.rejects(f.R.handle({ op: 'mod_do', key: mxk, action: 'unmute', user: '@mia:x' }, 'x'), /nicht stumm/);
    await assert.rejects(f.R.handle({ op: 'mod_do', key: mxk, action: 'ban', user: '@mia:x' }, 'x'), /bestätigen/);
    await f.R.handle({ op: 'mod_do', key: mxk, action: 'ban', user: '@mia:x', confirm: true }, 'Luna');
    assert.deepStrictEqual(f.mx.at(-1), ['ban', { user_id: '@mia:x' }]);
    const low = fakes({ botLevel: 0 });
    await assert.rejects(low.R.handle({ op: 'mod_do', key: mxk, action: 'kick', user: '@mia:x', confirm: true }, 'x'), /Admins|fehlt/);
    assert.deepStrictEqual((await low.R.handle({ op: 'mod_info', key: mxk }, 'x')).rights.map(r => r.ok), [true, false, false, false, false]);
});

test('AutoMod: Standard aus; Wort, Link, Flut; Admins ausgenommen; nie Bann; keine Inhalte gespeichert', async () => {
    const f = fakes();
    await f.say(TG.MIA, 'böses wort https://boese.example'); assert.deepStrictEqual(f.acted(), []);
    await f.R.handle({ op: 'automod_set', key: tg, on: true, words: ['Böses'], links: true, domains: ['https://Ok.example/x'], flood: true, action: 'mute', mute: 5 }, 'x');
    await f.say(TG.MIA, 'gut https://sub.ok.example/a'); assert.deepStrictEqual(f.acted(), []);
    await f.say(TG.CHEF, 'böses'); assert.deepStrictEqual(f.acted(), [], 'Admin ausgenommen');
    await f.say(TG.MIA, 'ganz böses Geheimnis'); assert.deepStrictEqual(f.acted(), ['deleteMessage', 'restrictChatMember']);
    f.calls.length = 0;
    await f.say(TG.MIA, 'hier', { msg: { entities: [{ type: 'text_link', offset: 0, length: 4, url: 'https://ok.example.evil.net/' }] } });
    assert.strictEqual(f.acted()[0], 'deleteMessage', 'versteckter Link');
    f.calls.length = 0; f.step(10000);
    await f.say(TG.MIA, 'harmlos'); await f.say(TG.MIA, 'böses', { edited: true }); assert.strictEqual(f.acted()[0], 'deleteMessage', 'auch nachträglich geändert');
    f.calls.length = 0;
    for (let i = 0; i < 6; i++) { f.step(-2800); await f.say(TG.TOM, 'x' + i); }
    assert.strictEqual(f.acted()[0], 'deleteMessage', 'Flut');
    assert.ok(!f.calls.some(c => c[0] === 'banChatMember'));
    f.R.flush();
    assert.ok(!/Geheimnis|harmlos|sub\.ok|"x5/.test(fs.readFileSync(f.file, 'utf8') + f.logs.join()), 'keine Nachrichteninhalte');
    await f.R.handle({ op: 'automod_set', key: mxk, on: true, words: ['pfui'], action: 'warn' }, 'x');
    f.mx.length = 0;
    await f.mxSay('@mia:x', 'PFUI!');
    assert.ok(f.mx.some(c => /^redact\//.test(c[0])), JSON.stringify(f.mx));
    assert.strictEqual((await f.R.handle({ op: 'mod_info', key: mxk }, 'x')).warns[0].list.length, 1);
    await assert.rejects(f.R.handle({ op: 'automod_set', key: tg, domains: ['nicht gültig'] }, 'x'), /Domain/);
});

test('Link-Regel: Unterdomains erlaubt, Ähnliches nicht', () => {
    for (const [text, hit] of [['https://ok.example', false], ['www.a.ok.example/x', false], ['https://notok.example', true], ['https://ok.example@evil.net', true], ['t.me/abc', true], ['ohne Link.', false]])
        assert.strictEqual(linkHit(text, [], ['ok.example']), hit, text);
});

test('Gesehene Personen, Protokoll und Verwarnungen: meinedaten, Verfall nach 90 Tagen, 18+ und Umwandlung', async () => {
    const f = fakes();
    await f.say(TG.MIA, 'hallo'); await f.say(TG.CHEF, '/warnen', { reply: TG.MIA });
    const m = await f.R.handle({ op: 'members', key: tg }, 'x');
    assert.strictEqual(m.complete, false); assert.ok(m.members.some(x => x.id === String(TG.MIA) && x.warns === 1 && !x.protected));
    await f.say(TG.MIA, '/meinedaten loeschen'); assert.match(f.replies().at(-1), /zuletzt gesehen.*90 Tagen/s);
    f.R.hooks('telegram').moved('-100', '-1007');
    assert.deepStrictEqual([Object.keys(f.R._data().modlog), Object.keys(f.R._data().warns)], [['telegram:-1007'], ['telegram:-1007']]);
    f.R.hooks('telegram').hide('-1007');
    assert.deepStrictEqual([f.R._data().modlog, f.R._data().warns, f.R._data().members], [{}, {}, {}]);
    await f.say(TG.TOM, 'hi'); await f.say(TG.CHEF, '/warnen', { reply: TG.TOM }); f.step(91 * 86400000); await f.R.tick();
    const d = f.R._data();
    assert.deepStrictEqual([d.members, d.modlog, d.warns[tg]], [{}, {}, undefined]);
});

// ---------------- Nach der Prüfung von 631e9b4 ----------------
const stumm = (R, user, minutes = 10) => R.handle({ op: 'mod_do', key: mxk, action: 'mute', user, minutes }, 'Luna').catch(e => 'nein: ' + e.message);
const kurz = () => new Promise(r => setTimeout(r, 80));
const banned = f => f.calls.filter(c => c[0] === 'banChatMember').map(c => c[1].user_id);

test('M1: @Name gilt nur, was Telegram jetzt sagt; Thread-Rückfall ist keine Antwort', async () => {
    const f = fakes();
    await f.say(TG.TOM, 'hi', { msg: { from: { id: TG.TOM, first_name: 'Tom', username: 'foo' } } });
    f.members[TG.TOM].user = { id: TG.TOM, first_name: 'Tom', username: 'tom_neu' };
    await f.say(TG.CHEF, '/bann @foo Spam');
    assert.deepStrictEqual(banned(f), []); assert.match(f.replies().at(-1), /auf eine Nachricht/);
    f.members[TG.TOM].user.username = 'foo'; f.members[30] = { status: 'member', user: { id: 30, first_name: 'Neu', username: 'foo' } };
    await f.say(30, 'x', { msg: { from: { id: 30, first_name: 'Neu', username: 'foo' } } });
    await f.say(TG.CHEF, '/bann @foo'); assert.deepStrictEqual(banned(f), [], 'mehrere Treffer');
    await f.mxSay('@mod:x', '!bann Spam', { 'm.relates_to': { rel_type: 'm.thread', event_id: '$root', is_falling_back: true, 'm.in_reply_to': { event_id: '$letzte' } } });
    assert.ok(!f.mx.some(c => c[0] === 'ban'));
});

test('M2: GhostChat-Stumm setzt nur den eigenen Wert zurück, hintereinander, auch nach langer Pause; Vermerk vor dem Aufruf', async () => {
    for (const change of [l => { l['@mia:x'] = 0; }, l => { delete l['@mia:x']; }, l => { l['@mia:x'] = 10; }, l => { l['@mia:x'] = -50; }]) {
        const f = fakes(); f.levels['@mia:x'] = 40; await stumm(f.R, '@mia:x'); change(f.levels);
        const soll = f.levels['@mia:x']; f.step(11 * 60000); await f.R.tick();
        assert.deepStrictEqual([f.levels['@mia:x'], f.R._data().unmutes.length], [soll, 0]);
    }
    const g = fakes(); g.opt.gap = 20;
    await Promise.all([stumm(g.R, '@mia:x'), stumm(g.R, '@tom:x')]);
    assert.deepStrictEqual([g.levels['@mia:x'], g.levels['@tom:x'], g.R._data().unmutes.length], [-4213, -4213, 2]);
    const h = fakes(); h.levels['@mia:x'] = -50;
    assert.match(await stumm(h.R, '@mia:x'), /schon eingeschränkt/); assert.strictEqual(h.levels['@mia:x'], -50);
    const i = fakes(); let gemerkt = -1;
    i.opt.onPut = () => { gemerkt = fs.existsSync(i.file) ? (JSON.parse(fs.readFileSync(i.file, 'utf8')).unmutes || []).length : 0; };
    await stumm(i.R, '@mia:x'); assert.strictEqual(gemerkt, 1, 'vor dem Aufruf auf der Platte');
    i.R.flush(); i.step(2 * 86400000);
    const R = i.again(); i.M._t.joined.clear(); await R.tick(); i.M._t.joined.add('!ok:x'); i.step(60000); await R.tick();
    assert.deepStrictEqual([i.levels['@mia:x'], R._data().unmutes.length], [undefined, 0]);
});

test('M3: nicht freigegebene Gruppen – nichts gespeichert; später abgelehnt – sofort gelöscht', async () => {
    const f = fakes(); f.opt.allow = false;
    await f.say(TG.MIA, 'privates');
    assert.deepStrictEqual([f.R._data().members, f.R._data().chats, f.R._data().seen], [{}, {}, {}]);
    const g = fakes(); await g.say(TG.MIA, 'hallo');
    assert.ok(g.R._data().members[tg] && g.R._data().chats['-100']);
    g.opt.allow = false; g.step(6 * 60000); await g.say(TG.MIA, 'nochmal');
    assert.deepStrictEqual([g.R._data().members, g.R._data().chats, g.R._data().seen], [{}, {}, {}]);
});

test('M4: ohne HOME_GUILD_ID alles wie in 2.23.0', async () => {
    const f = fakes({ nohome: true });
    f.PL.admin.setRules(tg, 'Regel');
    await f.say(TG.CHEF, '/bann', { reply: TG.MIA }); await f.say(TG.CHEF, '/erinnere 1m x'); await f.say(TG.CHEF, '/meinedaten'); await f.say(TG.CHEF, '/regeln');
    assert.deepStrictEqual([f.acted(), f.replies(), f.R._data().modlog, f.R._data().reminders], [[], [], {}, []]);
    await f.say(TG.CHEF, '/hilfe');
    assert.ok(!/warnen|stumm|bann|erinnere|meinedaten|regeln/.test(f.replies().at(-1)), f.replies().at(-1));
    assert.ok(!f.PL.describe().some(([n]) => ['bann', 'erinnere', 'meinedaten'].includes(n)));
    await f.say(TG.CHEF, '/befehl neu kick Los gehts'); await f.say(TG.TOM, '/kick'); assert.match(f.replies().at(-1), /Los gehts/);
    f.R.hooks('telegram').gone('-100'); f.step(31 * 86400000); await f.R.tick();
    assert.strictEqual(f.PL.admin.get(tg).cmds.kick, 'Los gehts', 'entfernt: eigene Befehle bleiben wie bisher');
});

test('M5: bestehende Einschränkung in Telegram bleibt unberührt; entstummen nur Eigenes', async () => {
    const f = fakes(); await f.say(TG.CHEF, 'x');
    f.members[TG.MIA] = { status: 'restricted', can_send_photos: false, until_date: 0 };
    await f.R.handle({ op: 'automod_set', key: tg, on: true, words: ['böses'], action: 'mute', mute: 1 }, 'x');
    await f.say(TG.MIA, 'böses'); assert.deepStrictEqual(f.acted(), ['deleteMessage']);
    await f.say(TG.CHEF, '/stumm', { reply: TG.MIA }); assert.match(f.replies().at(-1), /schon eingeschränkt/);
    await f.say(TG.CHEF, '/entstummen', { reply: TG.MIA }); assert.match(f.replies().at(-1), /nicht vom Bot/);
    assert.ok(!f.acted().includes('restrictChatMember'));
    await f.say(TG.CHEF, '/stumm 10m', { reply: TG.TOM });
    f.members[TG.TOM] = { status: 'restricted', until_date: f.calls.find(c => c[0] === 'restrictChatMember')[1].until_date };
    f.calls.length = 0; await f.say(TG.CHEF, '/entstummen', { reply: TG.TOM }); assert.deepStrictEqual(f.acted(), ['restrictChatMember']);
});

test('S1/S2: Umgehungen des AutoMod greifen nicht; Zitate zählen nicht als eigener Text', async () => {
    const f = fakes(); await f.say(TG.CHEF, 'x');
    await f.R.handle({ op: 'automod_set', key: tg, on: true, words: ['böses'], links: true }, 'x');
    for (const t of ['bö\u200bses', 'bo\u0308ses', 'ｂöｓｅｓ', 'schau evil.com an']) { f.calls.length = 0; await f.say(TG.MIA, t); assert.deepStrictEqual(f.acted(), ['deleteMessage'], JSON.stringify(t)); }
    for (const t of ['z.B. bild.jpg', 'schreib an a@b.de']) { f.calls.length = 0; await f.say(TG.MIA, t); assert.deepStrictEqual(f.acted(), [], t); }
    const kanal = { msg: { sender_chat: { id: -900, type: 'channel', title: 'Fremd' }, from: { id: 136817688, is_bot: true, first_name: 'Channel' } } };
    await f.say(TG.MIA, 'harmlos', kanal); assert.deepStrictEqual(f.acted(), ['deleteMessage']);
    f.calls.length = 0; f.chats['-100'].linked_chat_id = -900; await f.say(TG.MIA, 'harmlos', kanal);
    await f.say(TG.MIA, 'als Gruppe', { msg: { sender_chat: f.chats['-100'] } });
    assert.deepStrictEqual(f.acted(), []);
    await f.R.handle({ op: 'automod_set', key: mxk, on: true, words: ['pfui'], links: true }, 'x');
    const geloescht = async (body, c) => { f.mx.length = 0; await f.mxSay('@mia:x', body, c); return f.mx.some(x => /^redact/.test(x[0])); };
    assert.strictEqual(await geloescht('harmlos', { format: 'org.matrix.custom.html', formatted_body: '<b>pf</b>ui' }), true);
    f.opt.parent = { body: 'siehe https://doku.example', formatted_body: 'pfui' };
    assert.strictEqual(await geloescht('> <@admin:x> siehe https://doku.example\n\ndanke @mod:server.de!', { 'm.relates_to': { 'm.in_reply_to': { event_id: '$a' } }, format: 'org.matrix.custom.html', formatted_body: '<mx-reply><blockquote><a href="https://doku.example">pfui</a></blockquote></mx-reply>danke' }), false);
});

test('S3/S4: Systemmeldung ist kein Ziel; /kick entbannt keine Gebannten; normale Gruppen', async () => {
    const f = fakes();
    await f.say(TG.CHEF, '/bann', { msg: { reply_to_message: { from: { id: TG.MIA, first_name: 'Mia' }, new_chat_members: [{ id: TG.TOM, first_name: 'Tom' }] } } });
    assert.deepStrictEqual(banned(f), []);
    f.members[TG.TOM] = { status: 'kicked' };
    await f.say(TG.CHEF, '/kick', { reply: TG.TOM }); assert.deepStrictEqual(f.acted(), []); assert.match(f.replies().at(-1), /gebannt/);
    f.chats['-100'].type = 'group';
    await f.say(TG.CHEF, '/kick', { reply: TG.MIA }); assert.deepStrictEqual(f.acted(), ['banChatMember']); assert.match(f.replies().at(-1), /Entfernt/);
});

test('S5: Flut – einmal stumm, danach nur gesammelt löschen, ein Protokoll', async () => {
    const f = fakes(); await f.say(TG.CHEF, 'x');
    await f.R.handle({ op: 'automod_set', key: tg, on: true, flood: true, action: 'mute' }, 'x');
    for (let i = 0; i < 15; i++) { f.step(-2900); await f.say(TG.TOM, 'x'); }
    await kurz();
    const n = m => f.calls.filter(c => c[0] === m).length;
    assert.deepStrictEqual([n('restrictChatMember'), n('deleteMessage'), f.R._data().modlog[tg].length], [1, 1, 2]);
    assert.strictEqual(f.calls.filter(c => c[0] === 'deleteMessages').reduce((s, c) => s + c[1].message_ids.length, 0), 9);
});

test('S6/S7/S8/S9: meinedaten nennt Protokoll; defekte Einträge; neue Raumversionen; verschwundene 18+-Liste', async () => {
    const f = fakes(); await f.say(TG.MIA, 'x'); await f.say(TG.CHEF, '/stumm 10m Werbung', { reply: TG.MIA }); await f.say(TG.MIA, '/meinedaten');
    assert.match(f.replies().at(-1), /Protokoll über dich[\s\S]*Stumm: Werbung/); assert.ok(!/U10/.test(f.replies().at(-1)), 'nicht wer');
    const d = f.R._data(); d.modlog[tg].push(null); d.warns[tg] = { 5: [null] }; d.members[tg]['6'] = null; d.unmutes.push(null);
    await f.R.tick(); assert.ok(d.modlog[tg].every(Boolean) && !('6' in (d.members[tg] || {})));
    const g = fakes(); g.opt.createVersion = '13';
    await g.mxSay('@mod:x', '!bann @gruender:x'); assert.match(g.mx.at(-1)[1].body, /Admins/);
    const h = fakes(); h.R.hooks('telegram').mark('-555'); h.R.flush();
    fs.rmSync(path.join(path.dirname(h.file), 'rooms-adult.json'));
    const R = h.again();
    assert.ok((await R.handle({ op: 'home' }, 'x')).warnings.some(w => /18\+-Merkliste/.test(w)));
});

test('S10: die Bann-Rückfrage nennt den Namen', () => {
    const vm = require('vm'), handlers = {}; let frage = '';
    const G = { home: true }, window = { GNCTX: { api: () => new Promise(() => {}), esc: String, toast: () => {}, card: () => '', fill: () => {}, errHtml: () => '', loadingP: '', dtl: String, writable: () => true, navList: () => [], loadCh: async () => [], render: () => {}, $: () => null, G, gid: HOME, tab: 'members', SC: {} } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'plattform-ui.js'), 'utf8'), { window, document: { addEventListener: (n, h) => { handlers[n] = h; }, querySelectorAll: () => [] }, confirm: t => { frage = t; return false; } });
    handlers.click({ target: { closest: () => ({ dataset: { pa: 'mod', op: 'ban', u: '20', n: 'Mia' } }) } });
    assert.match(frage, /„Mia“ \(20\)/);
});

test('lange Nachrichten ohne Leerzeichen halten den Bot nicht auf', () => {
    for (const t of ['wort'.repeat(15000), '!'.repeat(60000), '@'.repeat(60000), 'a.'.repeat(30000), 'a '.repeat(30000)]) {
        const start = Date.now(); linkHit(t, [], []);
        assert.ok(Date.now() - start < 1000, t.slice(0, 8));
    }
});

test('GhostChat: Nachrichten mit vielen „<“ halten den Bot nicht auf – weder mit noch ohne AutoMod', async () => {
    const f = fakes(), pad = n => t => t.repeat(Math.ceil(n / t.length)), voll = pad(60000);
    const runde = async () => {
        for (const t of ['<', '<br', '</p', '<mx-reply>', '&#', 'href="']) {
            const start = Date.now(); await f.mxSay('@mia:x', 'x', { formatted_body: voll(t), 'm.relates_to': { 'm.in_reply_to': { event_id: '$1' } } });
            assert.ok(Date.now() - start < 300, t + ' ' + (Date.now() - start) + ' ms');
        }
    };
    await runde();
    await f.R.handle({ op: 'automod_set', key: mxk, on: true, links: true, words: ['pfui'] }, 'x'); await runde();
    const n = f.mx.length;   // Formatierung wird weiter geprüft, das Zitat der Antwort nicht
    await f.mxSay('@mia:x', 'x', { formatted_body: '<b>pf</b><i>ui</i>' }); assert.ok(f.mx.length > n, 'gelöscht');
    const k = f.mx.length;
    await f.mxSay('@mia:x', 'gut', { formatted_body: '<MX-Reply>pfui</mx-reply>gut', 'm.relates_to': { 'm.in_reply_to': { event_id: '$1' } } }); assert.strictEqual(f.mx.length, k);
});

test('Telegram: Aufheben setzt alle Rechte auf erlaubt, auch wenn die Gruppe selbst eingeschränkt ist', async () => {
    const f = fakes(); f.chats['-100'].permissions = { can_send_messages: true, can_send_photos: false };
    await f.say(TG.CHEF, '/stumm 10m', { reply: TG.MIA });
    const set = f.calls.find(c => c[0] === 'restrictChatMember')[1]; f.members[TG.MIA] = { status: 'restricted', is_member: true, until_date: set.until_date };
    await f.say(TG.CHEF, '/entstummen', { reply: TG.MIA });
    const p = f.calls.filter(c => c[0] === 'restrictChatMember')[1][1].permissions;
    assert.ok(Object.values(p).every(v => v === true)); for (const k of ['can_send_photos', 'can_invite_users', 'can_pin_messages', 'can_change_info']) assert.strictEqual(p[k], true, k);
});

test('Telegram: eine langsame Webseite hält andere Nachrichten nicht auf, fragt je Gruppe nur einmal und merkt sich nichts Verlassenes; fremde Kanäle sind keine Personen', async () => {
    const f = fakes(); let los; f.opt.wait = new Promise(r => { los = r; });
    const chat = f.chats['-100'], m = (id, extra) => ({ update_id: id, message: Object.assign({ message_id: id, date: Math.floor(f.now() / 1000), chat, from: { id: TG.MIA, first_name: 'Mia' }, text: 'hallo' }, extra) });
    const fertig = f.T._t.handle([1, 2, 3, 4, 5].map(i => m(i))).then(() => 'fertig');
    assert.strictEqual(await Promise.race([fertig, settle().then(() => 'wartet')]), 'fertig');
    assert.strictEqual(f.opt.asked, 1);
    await f.T._t.handle([m(6, { text: undefined, left_chat_member: { id: TG.BOT } })]);
    los(); await settle();
    assert.ok(!f.R._data().chats['-100'] && !f.R._data().members[tg], 'nach dem Verlassen nichts mehr eintragen');
    const g = fakes(); await g.say(TG.MIA, 'x'); await g.say(136817688, 'Werbung', { msg: { sender_chat: { id: -900, type: 'channel', title: 'Kanal X' } } });
    assert.deepStrictEqual(Object.keys(g.R._data().members[tg]), [String(TG.MIA)]);
});

// ---------------- Reste aus der Prüfung von 2.24.0 ----------------
const automodMx = async (f, extra) => f.R.handle(Object.assign({ op: 'automod_set', key: mxk, on: true, words: ['pfui', 'böses'], links: true }, extra), 'x');
const weg = async (f, body, content) => { f.mx.length = 0; await f.mxSay('@mia:x', body, content); return f.mx.some(c => /^redact/.test(c[0])); };
const fmt = formatted_body => ({ format: 'org.matrix.custom.html', formatted_body });

test('R1: formatierte Fassung wird richtig gelesen; bösartige Muster kosten wenig Zeit', async () => {
    const f = fakes(); await automodMx(f);
    for (const h of ['<span title=">">pfui</span> <span title="<">x</span>', 'p<!-- > -->fui', 'pf&shy;ui', 'b&ouml;ses', '<a href=\'https://evil.com\' title=">">hier</a>']) assert.strictEqual(await weg(f, 'harmlos', fmt(h)), true, 'FALL ' + h);
    assert.strictEqual(await weg(f, 'harmlos', fmt('<span data-x="pfui">gut</span><!-- pfui -->')), false);
    for (const muster of ['<', '<a href="', '<!--', '<a ', '&', '<mx-reply>', '<a href=', '<a b="', '<x y=\'>'].map(m => m.repeat(60000 / m.length))) {
        const start = Date.now(); await weg(f, 'x', fmt(muster)); assert.ok(Date.now() - start < 130, muster.slice(0, 12) + ' ' + (Date.now() - start));
    }
});

test('R2: selbst gebaute oder nicht ladbare Zitate zählen als eigener Text', async () => {
    const f = fakes(); await automodMx(f); const antwort = { 'm.relates_to': { 'm.in_reply_to': { event_id: '$echt' } } };
    f.opt.parent = { body: 'Guten Morgen' };
    assert.strictEqual(await weg(f, '> <@admin:x> pfui\n\nhallo', antwort), true, 'erfundenes Zitat');
    assert.strictEqual(await weg(f, 'hallo', Object.assign(fmt('<mx-reply><blockquote>pfui</blockquote></mx-reply>hallo'), antwort)), true);
    assert.strictEqual(await weg(f, '> <@admin:x> Guten Morgen\n\nhallo', antwort), false, 'echtes Zitat');
    f.opt.parent = null; f.opt.noEvent = true;
    assert.strictEqual(await weg(f, '> <@admin:x> pfui\n\nhallo', { 'm.relates_to': { 'm.in_reply_to': { event_id: '$weg' } } }), true, 'nicht ladbar');
});

test('R3: GhostChat überspringt bei Andrang nichts; Telegram: Gruppen nebeneinander, /safeword wartet nie', async () => {
    const f = fakes(); await automodMx(f);
    const events = Array.from({ length: 20 }, (_, i) => ({ type: 'm.room.message', event_id: '$v' + i, sender: '@mia:x', origin_server_ts: f.now(), content: { msgtype: 'm.text', body: 'pfui ' + i } }));
    await f.M._t.handleSync({ rooms: { join: { '!ok:x': { timeline: { events } } } } }, false);
    for (let i = 0; i < 50 && f.mx.filter(c => /^redact/.test(c[0])).length < 20; i++) await settle();
    assert.strictEqual(f.mx.filter(c => /^redact/.test(c[0])).length, 20);

    let frei; const haengt = new Promise(r => { frei = r; }); const gesehen = [];
    const PL = platform.create({ H: {}, WH: {}, log: () => {} });
    const adult = { tgChatOk: () => false, tgKnows: n => n === 'safeword', tgRun: async (n, a, c) => { gesehen.push('safeword ' + c.chat.id); return { content: 'Pause' }; }, tgSeen: async () => {}, tgJoinRequest: async () => haengt };
    const site = { call: async (a, d) => { if (d.chat_id === '-1') await haengt; return { allowed: true }; } };
    const T = telegram.create({ cfg: { token: '123456:' + 'a'.repeat(35) }, adult, site, platform: PL, log: () => {}, fetchFn: async (u, o) => { const p = JSON.parse(o.body); if (u.endsWith('sendMessage')) gesehen.push('an ' + p.chat_id); return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; } });
    PL.register('ping', { desc: 'x', run: () => ({ content: 'pong' }) });
    const m = (chat, text, user = 5) => ({ update_id: 1, message: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: chat, type: 'supergroup' }, from: { id: user, first_name: 'M' }, text } });
    const fertig = T._t.handle([m(-1, '/ping'), { update_id: 2, chat_join_request: { chat: { id: -1 } } }, m(-2, '/ping'), m(-1, '/safeword', 6)]);
    for (let i = 0; i < 20; i++) await settle();
    assert.ok(gesehen.includes('an -2'), 'andere Gruppe läuft weiter: ' + gesehen.join());
    frei(); await fertig;
});

test('R3b: /safeword wartet nicht hinter anderen Nachrichten derselben Gruppe', async () => {
    let frei; const haengt = new Promise(r => { frei = r; }); const gesehen = [];
    const PL = platform.create({ H: {}, WH: {}, log: () => {} });
    PL.register('langsam', { desc: 'x', run: async () => { await haengt; return { content: 'spät' }; } });
    const adult = { tgChatOk: () => false, tgKnows: n => n === 'safeword', tgRun: async () => { gesehen.push('safeword'); return null; }, tgSeen: async () => {} };
    const T = telegram.create({ cfg: { token: '123456:' + 'a'.repeat(35) }, adult, site: { call: async () => ({ allowed: true }) }, platform: PL, log: () => {}, fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }) });
    const m = (text, user) => ({ update_id: 1, message: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: -1, type: 'supergroup' }, from: { id: user, first_name: 'M' }, text } });
    const fertig = T._t.handle([m('/langsam', 5), m('/safeword', 6)]);
    for (let i = 0; i < 10; i++) await settle();
    assert.deepStrictEqual(gesehen, ['safeword']);
    frei(); await fertig;
});

test('R4/R5: eigener Stumm-Wert, alte Vermerke mit -1 gelten weiter; ohne Recht wächst der Abstand', async () => {
    const f = fakes(); await stumm(f.R, '@mia:x', 1);
    assert.strictEqual(f.levels['@mia:x'], -4213);
    f.levels['@mia:x'] = -1; f.step(2 * 60000); await f.R.tick(); assert.strictEqual(f.levels['@mia:x'], -1, 'von Hand gesetztes -1 bleibt');
    f.levels['@mia:x'] = -1; f.R._data().unmutes.push({ key: mxk, user: '@mia:x', at: f.now(), prev: null, set: -1 });
    await f.R.tick(); assert.strictEqual(f.levels['@mia:x'], undefined, 'alter Vermerk');
    const g = fakes(); await stumm(g.R, '@mia:x', 1); g.M._t.joined.clear(); g.logs.length = 0;
    g.step(2 * 60000);
    for (let i = 0; i < 40; i++) { await g.R.tick(); g.step(15000); }
    const n = g.logs.filter(l => /Stumm aufheben/.test(l)).length;
    assert.ok(n >= 2 && n <= 7, String(n));
    g.M._t.joined.add('!ok:x'); g.step(7 * 3600000); await g.R.tick(); assert.strictEqual(g.levels['@mia:x'], undefined);
});

test('R6: /kick hebt keine dauerhafte Einschränkung auf', async () => {
    const f = fakes(); await f.say(TG.CHEF, 'x');
    f.members[TG.MIA] = { status: 'restricted', until_date: 0 };
    await f.say(TG.CHEF, '/kick', { reply: TG.MIA });
    assert.deepStrictEqual(f.acted(), []); assert.match(f.replies().at(-1), /dauerhaft eingeschränkt/);
});

// ---------------- Nach der Prüfung von efd0ab4 ----------------
const tgmsg = (chat, from, text, extra) => ({ update_id: 1, message: Object.assign({ message_id: Math.floor(Math.random() * 1e6), date: Math.floor(Date.now() / 1000), chat, from: { id: from, first_name: 'U' }, text }, extra) });
function eil(extra = {}) {
    const calls = [], wirkung = [], seen = [], member = [];
    const PL = platform.create({ H: {}, WH: {}, log: () => {} });
    const adult = { tgChatOk: c => c.id === -200, tgKnows: n => n === 'safeword', tgRun: async (n, a, c) => { wirkung.push(c.user); return { content: 'Pause' }; }, tgSeen: async (c, p) => { if (extra.slow) await new Promise(r => setTimeout(r, 2)); seen.push(p.id); },
        tgMemberUpdate: async cm => { member.push(cm.new_chat_member.user.id); }, tgJoinRequest: async () => {} };
    const screened = [];
    const T = telegram.create({ cfg: { token: '123456:' + 'a'.repeat(35) }, adult, site: { call: async () => { if (extra.site) await extra.site; return { allowed: extra.allowed !== false }; } }, platform: PL, log: () => {}, fetchFn: async (u, o) => { const p = JSON.parse(o.body); calls.push([u.split('/').pop(), p]); return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; } });
    T.admin.bind({ wanted: () => true, message: async (id, m) => { screened.push(m.text); return false; } });
    return { T, PL, calls, wirkung, seen, member, screened };
}

test('M1: /safeword wirkt jedes Mal sofort und läuft zusätzlich durch AutoMod; nur die Antwort ist gebremst', async () => {
    const f = eil();
    const c = { id: -100, type: 'supergroup', title: 'G' };
    await f.T._t.handle([tgmsg(c, 5, '/safeword pfui https://boese.example'), tgmsg(c, 5, '/safeword'), tgmsg(c, 5, '/safeword')]);
    assert.strictEqual(f.wirkung.length, 3);
    assert.strictEqual(f.screened.length, 3, 'keine Umgehung');
    assert.strictEqual(f.calls.filter(x => x[0] === 'sendMessage').length, 1);
    const g = eil({ allowed: false });
    await g.T._t.handle([tgmsg(c, 5, '/safeword')]); assert.strictEqual(g.wirkung.length, 1, 'auch ohne Freigabe');
});

test('M3: Mitglieder der 18+-Gruppen gehen nie verloren und warten nicht hinter Befehlen', async () => {
    let frei; const haengt = new Promise(r => { frei = r; });
    const f = eil({ site: haengt, slow: false });
    const c = { id: -200, type: 'supergroup', title: 'A' };
    const viele = Array.from({ length: 230 }, (_, i) => tgmsg(c, 1000 + i, '/hilfe'));
    viele.push(tgmsg(c, 9, undefined, { new_chat_members: [{ id: 7777, first_name: 'neu' }] }), { update_id: 2, chat_member: { chat: c, new_chat_member: { status: 'member', user: { id: 8888 } } } });
    const fertig = f.T._t.handle(viele);
    await new Promise(r => setTimeout(r, 100));
    assert.ok(f.member.includes(8888), 'chat_member wartet nicht');
    assert.ok(f.seen.includes(7777) && f.seen.includes(1229), 'niemand verworfen');
    frei(); await fertig;
});

test('my_chat_member in der Reihenfolge der Gruppe: ältere Nachrichten tragen sie nicht wieder ein', async () => {
    const f = fakes(); const c = { id: -100, type: 'supergroup', title: 'Testgruppe' };
    f.opt.tgSlow = true;
    await f.T._t.handle([tgmsg(c, 20, 'a', { date: Math.floor(f.now() / 1000) }), tgmsg(c, 20, 'b', { date: Math.floor(f.now() / 1000) }), { update_id: 3, my_chat_member: { chat: c, new_chat_member: { status: 'kicked' } } }]);
    await settle(); await settle();
    assert.deepStrictEqual(f.R._data().chats, {});
});

test('M2: Zitat-Suche bleibt linear, einmal je Nachricht; ohne Heim-Server wird nichts nachgeladen', async () => {
    const boese = '<mx-reply>'.repeat(6000), antwort = { 'm.relates_to': { 'm.in_reply_to': { event_id: '$a' } } };
    for (const nohome of [false, true]) {
        const f = fakes({ nohome }); f.opt.parent = { body: 'x', formatted_body: boese }; let laden = 0; f.opt.onEvent = () => laden++;
        if (!nohome) await f.R.handle({ op: 'automod_set', key: mxk, on: true, words: ['pfui'] }, 'x');
        const events = Array.from({ length: 8 }, (_, i) => ({ type: 'm.room.message', event_id: '$q' + i + nohome, sender: '@mia:x', origin_server_ts: f.now(), content: Object.assign({ msgtype: 'm.text', body: '> <@a:x> y\n\nhallo', format: 'org.matrix.custom.html', formatted_body: '<mx-reply>y</mx-reply>hallo' }, antwort, { 'm.relates_to': { 'm.in_reply_to': { event_id: '$a' + i + nohome } } }) }));
        const start = Date.now();
        await f.M._t.handleSync({ rooms: { join: { '!ok:x': { timeline: { events } } } } }, false);
        for (let i = 0; i < 10; i++) await settle();
        assert.ok(Date.now() - start < 1500, String(Date.now() - start));
        assert.strictEqual(laden, nohome ? 0 : 8);
    }
});

test('HTML wie im Browser: Kommentar-Enden, Zahlen ohne Semikolon, <a/href, Leerzeichen, //domain', async () => {
    const f = fakes(); await automodMx(f);
    for (const h of ['p<!-->fui', 'p<!-- x --!>fui', '&#112fui', '<a/href="https://evil.com">x</a>', '<a href="  https://evil.com">x</a>', '<a href="//evil.com/a">x</a>']) assert.strictEqual(await weg(f, 'harmlos', fmt(h)), true, 'FALL ' + h);
    for (const m of ['<!---->', '<!--x--!>'].map(x => x.repeat(8000))) { const s = Date.now(); await weg(f, 'x', fmt(m)); assert.ok(Date.now() - s < 300, m.slice(0, 8) + (Date.now() - s)); }
});

test('nach Verbindungsabbruch wird das Aufheben gleich wieder versucht', async () => {
    const f = fakes(); await stumm(f.R, '@mia:x', 1); f.M._t.joined.clear(); f.step(2 * 60000);
    for (let i = 0; i < 6; i++) { await f.R.tick(); f.step(3600000); }
    await f.R.tick(); f.M._t.joined.add('!ok:x'); f.R.hooks('matrix').online(); await f.R.tick();
    assert.strictEqual(f.levels['@mia:x'], undefined);
});
