'use strict';
// Attrappen für GhostChat und Telegram (Etappe 4) – kein Netz, alle Kennungen erfunden.
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../platform');
const telegram = require('../telegram');
const matrix = require('../matrix');
const rooms = require('../rooms');

const HOME = '111111111111111111';
const settle = (ms = 30) => new Promise(r => setTimeout(r, ms));
const res = (status, j) => ({ ok: status < 400, status, json: async () => j, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) });

function fakes(o = {}) {
    let t = 1_800_000_000_000, mid = 100;
    const clock = () => t, logs = [], hk = {};
    const env = { HOME_GUILD_ID: o.nohome ? '' : HOME, OWNER_ID: '700000000000000001' };
    // ---- Telegram ----
    const calls = [], tgChats = {
        '-100': { id: -100, type: 'supergroup', title: 'Testgruppe', is_forum: true },
        '-300': { id: -300, type: 'supergroup', title: 'Team', is_forum: true },
        '-200': { id: -200, type: 'supergroup', title: 'Geheim', username: 'geheim', is_forum: true },
    };
    const members = { 99: { status: 'administrator', can_manage_chat: true, can_delete_messages: true, can_restrict_members: true, can_invite_users: true, can_pin_messages: true, can_manage_topics: true, can_change_info: true, can_promote_members: true, can_post_stories: true } };
    let topic = 500;
    const tgFetch = async (u, init) => {
        const method = u.split('/').pop();
        const p = typeof init.body === 'string' ? JSON.parse(init.body || '{}') : Object.fromEntries(init.body.entries());
        calls.push([method, p]);
        if (hk.tg) { const r = await hk.tg(method, p); if (r) return r; }
        const ok = result => res(200, { ok: true, result });
        if (method === 'getChat') return tgChats[p.chat_id] ? ok(tgChats[p.chat_id]) : res(400, { ok: false, error_code: 400, description: 'chat not found' });
        if (method === 'getChatMember') return ok(Object.assign({ status: 'member', user: { id: p.user_id, first_name: 'U' + p.user_id } }, members[p.user_id]));
        if (method === 'getChatMemberCount') return ok(3);
        if (method === 'getChatAdministrators') return ok(Object.entries(members).filter(([, m]) => ['administrator', 'creator'].includes(m.status)).map(([id, m]) => Object.assign({ user: { id: Number(id), first_name: 'U' + id } }, m)));
        if (method === 'createForumTopic') return ok({ message_thread_id: ++topic, name: p.name });
        if (method === 'createChatInviteLink') return ok({ invite_link: 'https://t.me/+geheimerlink' + (++mid) });
        return ok({ message_id: ++mid });
    };
    // ---- GhostChat ----
    const mx = [], store = {}, msgs = {};
    let nroom = 0;
    const ev = (type, content, key = '', sender = '@bot:x') => ({ type, state_key: key, content, sender });
    const addRoom = (id, extra = []) => { store[id] = [ev('m.room.create', { room_version: '10' }), ev('m.room.power_levels', { users: { '@bot:x': 100, '@chef:x': 100, '@mod:x': 50 }, custom: 'bleibt' }), ev('m.room.member', { membership: 'join' }, '@bot:x')].concat(extra); };
    addRoom('!ok:x', [ev('m.room.name', { name: 'Treff' }), ev('m.room.join_rules', { join_rule: 'invite' })].concat(['@mia:x', '@mod:x', '@chef:x'].map(u => ev('m.room.member', { membership: 'join' }, u))));
    addRoom('!space:x', [ev('m.room.create', { room_version: '10', type: 'm.space' }), ev('m.room.name', { name: 'Haus' })]);
    store['!space:x'].splice(0, 1);   // nur das Space-create behalten
    const get = (room, type, key = '') => (store[room] || []).find(e => e.type === type && e.state_key === key);
    const put = (room, type, key, content, sender) => { const e = get(room, type, key); if (e) e.content = content; else store[room].push(ev(type, content, key, sender)); };
    const mxFetch = async (u, init) => {
        const url = new URL(u), p = decodeURIComponent(url.pathname.replace(/^\/_matrix\/(client\/v3|client\/v1|media\/v3)?/, ''));
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
        mx.push([init.method, p, body]);
        if (hk.mx) { const r = await hk.mx(init.method, p, body); if (r) return r; }
        if (p === '/upload') return res(200, { content_uri: 'mxc://x/abc' + mx.length });
        if (p.startsWith('/media/thumbnail/')) { const b = Buffer.from('bild'); return { ok: true, status: 200, headers: { get: k => (k === 'content-type' ? 'image/png' : String(b.length)) }, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
        if (p === '/createRoom') {
            const id = '!neu' + (++nroom) + ':x';
            addRoom(id, [ev('m.room.name', { name: body.name })].concat(body.initial_state.map(e => ev(e.type, e.content))));
            get(id, 'm.room.create').content = Object.assign({ room_version: '10' }, body.creation_content);
            put(id, 'm.room.power_levels', '', Object.assign({ users: { '@bot:x': 100 } }, body.power_level_content_override));
            if (hk.created) hk.created(id);
            return res(200, { room_id: id });
        }
        const m = /^\/rooms\/([^/]+)(\/.*)$/.exec(p);
        if (!m) return res(200, {});
        const [, room, rest] = m;
        let x;
        if (rest === '/state') return res(200, store[room] || []);
        if ((x = /^\/state\/([^/]+)\/(.*)$/.exec(rest))) {
            if (init.method === 'PUT') { put(room, x[1], x[2], body); return res(200, { event_id: '$st' }); }
            const e = get(room, x[1], x[2]);
            return e ? res(200, e.content) : res(404, { errcode: 'M_NOT_FOUND' });
        }
        if (rest === '/joined_members') return res(200, { joined: Object.fromEntries((store[room] || []).filter(e => e.type === 'm.room.member' && e.content.membership === 'join').map(e => [e.state_key, {}])) });
        if (rest === '/invite') { put(room, 'm.room.member', body.user_id, { membership: 'invite' }); return res(200, {}); }
        if (rest === '/kick') { put(room, 'm.room.member', body.user_id, { membership: 'leave' }); return res(200, {}); }
        if (rest === '/messages') return res(200, { chunk: msgs[room] || [] });
        if ((x = /^\/send\/([^/]+)\//.exec(rest))) { (msgs[room] = msgs[room] || []).push({ type: x[1], content: body, sender: '@bot:x' }); return res(200, { event_id: '$s' + mx.length }); }
        return res(200, {});
    };
    const site = { call: async (a, b) => { if (hk.site) { const r = await hk.site(a, b); if (r) return r; } return { allowed: true }; } };
    const PL = platform.create({ H: {}, WH: {}, now: clock, log: () => {} });
    const adult = { tgChatOk: c => c.username === 'geheim' || String(c.id) === '-200', tgKnows: () => false, tgSeen: async () => {} };
    const T = telegram.create({ cfg: { token: '123456:' + 'a'.repeat(35) }, fetchFn: tgFetch, site, platform: PL, adult: o.adult || adult, log: (...a) => logs.push(a.join(' ')), now: clock, sleep: async () => {} });
    T._t.setId(99);
    const M = matrix.create({ cfg: { homeserver: 'https://matrix.example', token: 'tok', allowedRooms: o.allowed }, fetchFn: mxFetch, site, platform: PL, log: (...a) => logs.push(a.join(' ')), now: clock, sleep: async () => {} });
    M._t.setMe('@bot:x'); M._t.joined.add('!ok:x'); M._t.joined.add('!space:x');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-e4-')), 'rooms.json');
    const pauses = [];
    T.admin.struct.connected = () => true;
    const again = () => rooms.create({ platform: PL, tg: T, mx: M, file, log: (...a) => logs.push(a.join(' ')), now: clock, env: () => env, botGuilds: () => [HOME],
        sleep: async ms => { pauses.push(ms); }, sources: {} });
    const R = again();
    const sent = () => calls.filter(c => c[0] === 'sendMessage').map(c => c[1].text);
    const update = async u => { t += 3000; await T._t.handle([Object.assign({ update_id: ++mid }, u)]); await settle(); };
    const msg = (from, text, chat = '-100', extra = {}) => Object.assign({ message_id: ++mid, date: Math.floor((t + 3000) / 1000), chat: tgChats[chat] || { id: Number(chat), type: 'private' }, from: { id: from, first_name: 'U' + from } }, text === null ? {} : { text }, extra);
    const say = (from, text, chat, extra) => update({ message: msg(from, text, chat, extra) });
    const dm = (from, text, extra) => say(from, text, String(from), extra);
    const sync = async (room, events, initial) => { t += 3000; await M._t.handleSync({ rooms: { join: { [room]: { timeline: { events } } } } }, !!initial); await settle(); };
    const mxSay = (sender, body, room = '!ok:x', extra) => sync(room, [Object.assign({ type: 'm.room.message', event_id: '$e' + (++mid), sender, origin_server_ts: t, content: { msgtype: 'm.text', body } }, extra)]);
    const op = (name, key, b) => R.handle(Object.assign({ op: name, key }, b), 'Luna');
    const mxSent = room => (msgs[room] || []).filter(e => e.type === 'm.room.message').map(e => e.content.body);
    const audit = () => R._data().audit.map(a => a.what);
    const seen = async () => { await say(1, 'hallo'); await say(1, 'hallo', '-300'); };
    return { hk, env, R, PL, T, M, again, calls, mx, store, msgs, tgChats, members, logs, file, sent, say, dm, sync, mxSay, mxSent, msg, update, op, get, put, ev, addRoom, pauses, audit, seen, step: ms => { t += ms; }, now: clock };
}
module.exports = { fakes, settle, res, HOME };
