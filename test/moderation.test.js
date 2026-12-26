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
    const tgFetch = async (u, init) => {
        const method = u.split('/').pop(), p = JSON.parse(init.body || '{}'); calls.push([method, p]);
        const ok = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) }), no = () => ({ ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description: 'Bad Request: user not found' }) });
        if (method === 'getChat') return ok(chats[p.chat_id]);
        if (method === 'getChatMember') return members[p.user_id] ? ok(Object.assign({ user: { id: p.user_id, first_name: 'U' + p.user_id } }, members[p.user_id])) : no();
        if (method === 'getChatMemberCount') return ok(5);
        if (method === 'getChatAdministrators') return ok([{ status: 'creator', user: { id: TG.CHEF, first_name: 'Chef' } }]);
        return ok({ message_id: 1 });
    };
    const levels = { '@bot:x': o.botLevel === undefined ? 50 : o.botLevel, '@mod:x': 50, '@admin:x': 100 };
    const mxFetch = async (u, init) => {
        const p = decodeURIComponent(new URL(u).pathname.replace('/_matrix/client/v3', '')), body = init.body ? JSON.parse(init.body) : undefined;
        const res = (status, j) => ({ ok: status < 400, status, json: async () => j });
        const pl = () => ({ users: Object.assign({}, levels), events: { 'm.room.power_levels': 50 } });
        if (/\/state\/m\.room\.power_levels\/$/.test(p)) { if (init.method === 'PUT') { mx.push(['levels', body.users]); for (const k of Object.keys(levels)) delete levels[k]; Object.assign(levels, body.users); return res(200, {}); } return res(200, pl()); }
        if (/\/state\/m\.room\.name\/$/.test(p)) return res(200, { name: 'Treff' });
        if (/\/state\/[^/]+\/$/.test(p)) return res(404, { errcode: 'M_NOT_FOUND' });
        if (/\/state$/.test(p)) return res(200, [{ type: 'm.room.power_levels', state_key: '', content: pl() }]);
        if (/joined_members$/.test(p)) return res(200, { joined: { '@bot:x': {}, '@mod:x': {}, '@mia:x': { display_name: 'Mia' } } });
        if (/\/event\//.test(p)) return res(200, { sender: '@mia:x' });
        mx.push([p.replace(/^\/rooms\/[^/]+\//, '').replace(/\/[0-9a-f-]{36}$/, ''), body]);
        return res(200, {});
    };
    const site = { call: async () => ({ allowed: true }) };
    const PL = platform.create({ H: {}, WH: {}, now: clock, log: () => {} });
    const adult = { tgChatOk: c => c.username === 'geheim' || String(c.id) === '-200', tgKnows: () => false, tgSeen: async () => {} };
    const T = telegram.create({ cfg: { token: '123456:' + 'a'.repeat(35) }, fetchFn: tgFetch, site, platform: PL, adult, log: (...a) => logs.push(a.join(' ')), now: clock });
    T._t.setId(TG.BOT);
    const M = matrix.create({ cfg: { homeserver: 'https://matrix.example', token: 'tok' }, fetchFn: mxFetch, site, platform: PL, log: (...a) => logs.push(a.join(' ')), now: clock });
    M._t.setMe('@bot:x'); M._t.joined.add('!ok:x');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-mod-')), 'rooms.json');
    const R = rooms.create({ platform: PL, tg: T, mx: M, file, log: (...a) => logs.push(a.join(' ')), now: clock, env: () => ({ HOME_GUILD_ID: HOME, OWNER_ID: OWNER }), botGuilds: () => [HOME] });
    const replies = () => calls.filter(c => c[0] === 'sendMessage').map(c => c[1].text);
    /** Telegram-Nachricht von from; reply = ID, auf deren Nachricht geantwortet wird */
    const say = async (from, text, extra = {}, chat = '-100') => {
        t += 3000;
        const m = Object.assign({ message_id: ++mid, date: Math.floor(t / 1000), chat: chats[chat], from: { id: from, first_name: 'U' + from, username: 'u' + from }, text }, extra.reply ? { reply_to_message: { from: { id: extra.reply, first_name: 'U' + extra.reply } } } : {}, extra.msg);
        await T._t.handle([extra.edited ? { update_id: mid, edited_message: m } : { update_id: mid, message: m }]); await settle();
    };
    const mxSay = async (sender, body, content = {}) => {
        t += 3000;
        await M._t.handleSync({ rooms: { join: { '!ok:x': { timeline: { events: [{ type: 'm.room.message', event_id: '$e' + (++mid), sender, origin_server_ts: t, content: Object.assign({ msgtype: 'm.text', body }, content) }] } } } } }, false); await settle();
    };
    const acted = () => calls.filter(c => /restrictChatMember|banChatMember|unbanChatMember|deleteMessage/.test(c[0])).map(c => c[0]);
    return { R, PL, T, M, calls, mx, logs, levels, members, say, mxSay, replies, acted, file, step: ms => { t += ms; }, now: clock };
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
    assert.strictEqual(f.levels['@mia:x'], -1);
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
