'use strict';
/* Server-Verwaltung im Dashboard (server.js) – nur mit nachgebauter Discord-API, nie gegen echte Server */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { Store } = require('../store');
const { create, buildPayload, P } = require('../server');
const { createSiteApi } = require('../siteapi');
const { createDashboard } = require('../dashboard');

const G = '111111111111111111', OWNER = '700000000000000000', MOD = '700000000000000001', MGR = '700000000000000002', LOW = '700000000000000003', TOP = '700000000000000004';
const R_MOD = '600000000000000001', R_MGR = '600000000000000002', R_LOW = '600000000000000003', R_TOP = '600000000000000004';
const C_OPEN = '500000000000000001', C_LOCK = '500000000000000002', C_OTHER = '500000000000000099', BOT = '900000000000000001';
const perm = (...b) => String(b.reduce((a, x) => a | x, 0n));

function mock() {
    const calls = [];
    const roles = [{ id: G, name: '@everyone', permissions: perm(P.VIEW, P.SEND, P.HISTORY, P.REACT, P.PUB_THREADS), position: 0 },
        { id: R_LOW, name: 'Neu', permissions: '0', position: 1 }, { id: R_MGR, name: 'Verwalter', permissions: perm(P.GUILD), position: 2 },
        { id: R_MOD, name: 'Moderator', permissions: perm(P.GUILD, P.KICK, P.BAN, P.MODERATE, P.MESSAGES, P.ROLES, P.CHANNELS, P.EVENTS, P.INVITE, P.NICKS, P.AUDIT, P.WEBHOOKS), position: 5 },
        { id: R_TOP, name: 'Chef', permissions: perm(P.GUILD), position: 9 }];
    const members = { [OWNER]: [], [MOD]: [R_MOD], [MGR]: [R_MGR], [LOW]: [R_LOW], [TOP]: [R_TOP] };
    const channels = [{ id: C_OPEN, name: 'allgemein', type: 0, position: 1, permission_overwrites: [] },
        { id: C_LOCK, name: 'ankuendigung', type: 0, position: 2, permission_overwrites: [{ id: G, type: 0, allow: '0', deny: perm(P.SEND) }] }];
    const msgs = [{ id: '800000000000000003', author: { id: BOT, bot: true }, timestamp: new Date().toISOString(), content: 'vom Bot', embeds: [] },
        { id: '800000000000000002', author: { id: LOW }, timestamp: new Date().toISOString(), content: 'https://link.example', embeds: [], attachments: [] },
        { id: '800000000000000001', author: { id: LOW }, timestamp: new Date(Date.now() - 20 * 86400000).toISOString(), content: 'alt', embeds: [] }];
    let fail = null;
    const rest = async (m, route, body, tries, extra) => {
        calls.push({ m, route, body, extra });
        if (fail && fail(m, route)) throw new Error('Discord ' + m + ' ' + route + ': HTTP 403 – Missing Access');
        const r = route.split('?')[0];
        if (r === '/users/@me') return { id: BOT, username: 'GhostNode', bot: true };
        if (r === '/guilds/' + G) return { id: G, name: 'Test', owner_id: OWNER, roles, premium_tier: 0 };
        let x = /^\/guilds\/\d+\/members\/(\d+)$/.exec(r);
        if (x && m === 'GET') return members[x[1]] ? { user: { id: x[1] }, roles: members[x[1]] } : Promise.reject(new Error('Discord GET x: HTTP 404 – Unknown Member'));
        if (r === '/guilds/' + G + '/channels' && m === 'GET') return channels;
        if (r === '/guilds/' + G + '/roles') return roles;
        if (/^\/channels\/\d+\/messages$/.test(r) && m === 'GET') return msgs;
        x = /^\/channels\/\d+\/messages\/(\d+)$/.exec(r);
        if (x && m === 'GET') return msgs.find(y => y.id === x[1]);
        if (r === '/channels/' + C_OTHER) return { id: C_OTHER, guild_id: '222222222222222222', type: 0 };
        if (r.startsWith('/invites/') && m === 'GET') return { code: r.split('/')[2], guild: { id: r.endsWith('fremd') ? '222222222222222222' : G } };
        if (r.endsWith('/scheduled-events/530000000000000001') && m === 'GET') return { id: '530000000000000001', name: 'Stammtisch', scheduled_start_time: '2030-01-01T18:00:00Z', entity_metadata: { location: 'VRChat' } };
        if (r.endsWith('/scheduled-events') && m === 'GET') return [];
        if (m === 'POST' && /\/messages$/.test(r)) return { id: '810000000000000001' };
        if (m === 'POST' && /\/invites$/.test(r)) return { code: 'NEU123' };
        return {};
    };
    return { rest, calls, members, roles, channels, setFail: f => { fail = f; } };
}
const sess = (uid, via = 'ghostnode') => ({ user: { id: uid, name: 'Test ' + uid.slice(-1) }, via });
const tmpStore = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-srv-')));
const rejects = (p, re) => assert.rejects(p, e => re.test(e.message));

test('Nachrichten-Baukasten: Text, Embed, Umfrage, Erwähnungen, Antwort', () => {
    const p = buildPayload({ content: ' Hallo ', embed: { title: 'Titel', color: '#38d5e6', url: 'javascript:alert(1)', image: 'https://x.example/a.png', fields: [{ name: 'A', value: '1', inline: true }, { name: '', value: 'x' }] }, reply_to: '800000000000000001' });
    assert.strictEqual(p.content, 'Hallo');
    assert.deepStrictEqual(p.embeds[0], { title: 'Titel', color: 0x38d5e6, image: { url: 'https://x.example/a.png' }, fields: [{ name: 'A', value: '1', inline: true }] }, 'nur https-Links, leere Felder weg');
    assert.deepStrictEqual(p.allowed_mentions, { parse: ['users'] });
    assert.strictEqual(p.message_reference.message_id, '800000000000000001');
    const q = buildPayload({ poll: { q: 'Essen?', answers: ['🍕 Pizza', 'Pasta', ''], hours: 9999, multi: true } }, { mentions: true });
    assert.strictEqual(q.poll.duration, 768); assert.deepStrictEqual(q.poll.answers[0].poll_media, { text: 'Pizza', emoji: { name: '🍕' } }); assert.strictEqual(q.poll.answers.length, 2);
    assert.deepStrictEqual(q.allowed_mentions.parse, ['users', 'roles', 'everyone']);
    assert.throws(() => buildPayload({ content: '  ' }), /leer/);
    assert.throws(() => buildPayload({ poll: { q: 'x', answers: ['nur eine'] } }), /zwei Antworten/);
});

test('Rechte: Grundrecht „Server verwalten“ + passendes Discord-Recht je Aktion, Kanal-Überschreibungen, Rollen-Hierarchie', async () => {
    const mk = mock(), S = create({ rest: mk.rest, store: tmpStore(), log: () => {} });
    // ohne „Server verwalten“ gar nichts
    await rejects(S.handle(sess(LOW), G, 'info', {}), /Server verwalten/);
    // nur „Server verwalten“: Senden ja (über @everyone), Kicken nein
    await S.handle(sess(MGR), G, 'send', { channel: C_OPEN, content: 'Hi' });
    assert.ok(mk.calls.some(c => c.m === 'POST' && c.route === '/channels/' + C_OPEN + '/messages' && c.body.content === 'Hi'));
    await rejects(S.handle(sess(MGR), G, 'member_kick', { user: LOW }), /Mitglieder kicken/);
    await rejects(S.handle(sess(MGR), G, 'send', { channel: C_LOCK, content: 'Hi' }), /#ankuendigung.*Nachrichten senden/);
    await rejects(S.handle(sess(MGR), G, 'send', { channel: C_OPEN, content: 'Hi @everyone', mentions: true }), /@everyone erwähnen/);
    await rejects(S.handle(sess(MGR), G, 'send', { channel: C_OTHER, content: 'Hi' }), /gehört nicht zu diesem Server/);
    await rejects(S.handle(sess(MGR), G, 'bans', {}), /Mitglieder bannen/);
    await rejects(S.handle(sess(MGR), G, 'audit', {}), /Audit-Log/);
    await rejects(S.handle(sess(MGR), G, 'msg_delete', { channel: C_OPEN, message: '800000000000000002' }), /Nachrichten verwalten/);
    // Moderator: Kick eines niedrigeren Mitglieds ja, höhere/Inhaber/sich selbst nein
    await S.handle(sess(MOD), G, 'member_kick', { user: LOW, reason: 'Spam' });
    const kick = mk.calls.find(c => c.m === 'DELETE' && c.route === '/guilds/' + G + '/members/' + LOW);
    assert.ok(kick && decodeURIComponent(kick.extra['X-Audit-Log-Reason']).startsWith('Spam · Test 1'), 'Grund + wer im Audit-Log');
    await rejects(S.handle(sess(MOD), G, 'member_kick', { user: TOP }), /gleich hoch oder über dir/);
    await rejects(S.handle(sess(MOD), G, 'member_ban', { user: OWNER }), /Inhaber/);
    await rejects(S.handle(sess(MOD), G, 'member_timeout', { user: MOD, minutes: 5 }), /selbst/);
    await S.handle(sess(MOD), G, 'member_timeout', { user: LOW, minutes: 60 });
    assert.ok(mk.calls.some(c => c.m === 'PATCH' && c.route.endsWith('/members/' + LOW) && c.body.communication_disabled_until));
    await S.handle(sess(MOD), G, 'member_ban', { user: '700000000000000999', days: 30 });   // nicht (mehr) Mitglied → Bann geht trotzdem
    assert.strictEqual(mk.calls.find(c => c.m === 'PUT' && c.route.endsWith('/bans/700000000000000999')).body.delete_message_seconds, 7 * 86400, 'höchstens 7 Tage');
    // Rollen nur unterhalb der eigenen höchsten Rolle
    await S.handle(sess(MOD), G, 'member_role', { user: LOW, role: R_MGR, on: true });
    assert.ok(mk.calls.some(c => c.m === 'PUT' && c.route === '/guilds/' + G + '/members/' + LOW + '/roles/' + R_MGR));
    await rejects(S.handle(sess(MOD), G, 'member_role', { user: LOW, role: R_TOP, on: true }), /über oder gleich/);
    await rejects(S.handle(sess(MOD), G, 'role_save', { role: R_MOD, name: 'x' }), /über oder gleich/);
    await S.handle(sess(MOD), G, 'role_save', { name: 'Neue Rolle', color: '#ff0000', hoist: true });
    assert.deepStrictEqual(mk.calls.find(c => c.m === 'POST' && c.route === '/guilds/' + G + '/roles').body, { permissions: '0', name: 'Neue Rolle', color: 0xff0000, hoist: true, mentionable: false });
    await rejects(S.handle(sess(MOD), G, 'role_delete', { role: R_LOW, confirm: 'falsch' }), /Rollennamen/);
    await S.handle(sess(MOD), G, 'role_delete', { role: R_LOW, confirm: 'Neu' });
    // Inhaber darf alles (auch ohne Rollen)
    await S.handle(sess(OWNER), G, 'member_kick', { user: TOP });
    // ungültige IDs
    await rejects(S.handle(sess(MOD), G, 'member_kick', { user: '../x' }), /Ungültige Nutzer-ID/);
    await rejects(S.handle(sess(MOD), G, 'gibtsnicht', {}), /Unbekannte Aktion/);
});

test('Nachrichten verwalten: bearbeiten (nur Bot), löschen, anpinnen, reagieren, Umfrage beenden, Threads, Aufräumen, Persona', async () => {
    const mk = mock(), st = tmpStore(), S = create({ rest: mk.rest, store: st, log: () => {} });
    const r = await S.handle(sess(MOD), G, 'messages', { channel: C_OPEN });
    assert.strictEqual(r.messages.length, 3); assert.ok(r.messages[0].mine && !r.messages[1].mine); assert.strictEqual(r.canManage, true);
    await S.handle(sess(MOD), G, 'msg_edit', { channel: C_OPEN, message: '800000000000000003', content: 'neu' });
    assert.ok(mk.calls.some(c => c.m === 'PATCH' && c.route.endsWith('/messages/800000000000000003') && c.body.content === 'neu'));
    await rejects(S.handle(sess(MOD), G, 'msg_edit', { channel: C_OPEN, message: '800000000000000002', content: 'x' }), /Nachrichten des Bots/);
    await S.handle(sess(MOD), G, 'msg_delete', { channel: C_OPEN, message: '800000000000000002' });
    await S.handle(sess(MOD), G, 'msg_pin', { channel: C_OPEN, message: '800000000000000002', on: true });
    await S.handle(sess(MOD), G, 'msg_react', { channel: C_OPEN, message: '800000000000000002', emoji: '<:fuchs:123456789012345678>' });
    assert.ok(mk.calls.some(c => c.m === 'PUT' && c.route.endsWith('/reactions/' + encodeURIComponent('fuchs:123456789012345678') + '/@me')));
    await S.handle(sess(MOD), G, 'poll_end', { channel: C_OPEN, message: '800000000000000003' });
    assert.ok(mk.calls.some(c => c.m === 'POST' && c.route.endsWith('/polls/800000000000000003/expire')));
    await S.handle(sess(MOD), G, 'thread_create', { channel: C_OPEN, name: 'Planung' });
    assert.strictEqual(mk.calls.find(c => c.m === 'POST' && c.route === '/channels/' + C_OPEN + '/threads').body.type, 11);
    // Aufräumen: nur jünger als 14 Tage, Filter
    await S.handle(sess(MOD), G, 'purge', { channel: C_OPEN, count: 50, filter: 'links' });
    assert.ok(mk.calls.some(c => c.m === 'DELETE' && c.route.endsWith('/messages/800000000000000002')), 'eine passende → einzeln gelöscht');
    await S.handle(sess(MOD), G, 'purge', { channel: C_OPEN, count: 50 });
    assert.deepStrictEqual(mk.calls.find(c => c.route.endsWith('/bulk-delete')).body.messages, ['800000000000000003', '800000000000000002'], 'alte Nachricht bleibt');
    await rejects(S.handle(sess(MOD), G, 'purge', { channel: C_OPEN, filter: 'user', user: '700000000000000777' }), /Keine passenden/);
    // Persona über Webhook: wird angelegt, gemerkt und wiederverwendet; „Discord“ im Namen verboten
    let hooks = 0;
    const rest2 = async (m, route, body, t, x) => { if (m === 'POST' && route.endsWith('/webhooks')) { hooks++; return { id: '520000000000000001', token: 'tok' + hooks }; } return mk.rest(m, route, body, t, x); };
    const S2 = create({ rest: rest2, store: st, log: () => {} });
    await S2.handle(sess(MOD), G, 'send_webhook', { channel: C_OPEN, content: 'Hallo', wh_name: 'Con-Orga', wh_avatar: 'https://x.example/a.png' });
    await S2.handle(sess(MOD), G, 'send_webhook', { channel: C_OPEN, content: 'Nochmal', wh_name: 'Con-Orga' });
    assert.strictEqual(hooks, 1, 'Webhook nur einmal angelegt');
    const sent = mk.calls.filter(c => c.route.startsWith('/webhooks/520000000000000001/tok1'));
    assert.strictEqual(sent.length, 2); assert.strictEqual(sent[0].body.username, 'Con-Orga'); assert.strictEqual(sent[0].body.avatar_url, 'https://x.example/a.png');
    await rejects(S2.handle(sess(MOD), G, 'send_webhook', { channel: C_OPEN, content: 'x', wh_name: 'Discord Team' }), /Clyde/);
    await rejects(S2.handle(sess(MGR), G, 'send_webhook', { channel: C_OPEN, content: 'x', wh_name: 'A' }), /Webhooks verwalten/);
});

test('Kanäle, Einladungen, Events + Kalender der Webseite, AutoMod-Regeln, Emojis', async () => {
    const mk = mock(), siteCalls = [];
    const site = { call: async (a, d) => { siteCalls.push([a, d]); if (a === 'calendar') return { edit: true, items: [{ title: 'Con', start: 1, end: 2 }] }; if (a === 'calendar_add') return { ok: true }; return {}; } };
    const S = create({ rest: mk.rest, store: tmpStore(), log: () => {}, site });
    const ch = await S.handle(sess(MGR), G, 'channels', {});
    assert.deepStrictEqual(ch.channels.map(c => [c.name, c.send, c.manage]), [['allgemein', true, false], ['ankuendigung', false, false]]);
    await rejects(S.handle(sess(MGR), G, 'channel_create', { name: 'neu' }), /Kanäle verwalten/);
    await S.handle(sess(MOD), G, 'channel_create', { name: 'neu', type: 2, topic: 'ignoriert bei Sprache' });
    assert.deepStrictEqual(mk.calls.find(c => c.m === 'POST' && c.route === '/guilds/' + G + '/channels').body, { name: 'neu', type: 2 });
    await S.handle(sess(MOD), G, 'channel_edit', { channel: C_OPEN, name: 'plaudern', slowmode: 99999, nsfw: true });
    assert.deepStrictEqual(mk.calls.find(c => c.m === 'PATCH' && c.route === '/channels/' + C_OPEN).body, { name: 'plaudern', rate_limit_per_user: 21600, nsfw: true });
    await rejects(S.handle(sess(MOD), G, 'channel_delete', { channel: C_OPEN, confirm: 'nein' }), /Kanalnamen/);
    await S.handle(sess(MOD), G, 'channel_delete', { channel: C_OPEN, confirm: 'allgemein' });
    const inv = await S.handle(sess(MOD), G, 'invite_create', { channel: C_OPEN, max_age: 9e9, max_uses: 5 });
    assert.strictEqual(inv.url, 'https://discord.gg/NEU123'); assert.strictEqual(mk.calls.find(c => c.route.endsWith('/invites') && c.m === 'POST').body.max_age, 604800);
    await rejects(S.handle(sess(MOD), G, 'invite_delete', { code: 'fremd' }), /nicht zu diesem Server/);
    await S.handle(sess(MOD), G, 'invite_delete', { code: 'abc123' });
    // Events
    await rejects(S.handle(sess(MOD), G, 'event_create', { name: 'Alt', start: Date.now() - 1000 }), /Zukunft/);
    await S.handle(sess(MOD), G, 'event_create', { name: 'Treffen', start: Date.now() + 86400000, location: '' });
    const ev = mk.calls.find(c => c.m === 'POST' && c.route.endsWith('/scheduled-events')).body;
    assert.strictEqual(ev.entity_type, 3); assert.strictEqual(ev.entity_metadata.location, 'Online'); assert.ok(Date.parse(ev.scheduled_end_time) - Date.parse(ev.scheduled_start_time) === 3600000);
    await rejects(S.handle(sess(MGR), G, 'event_delete', { event: '530000000000000001' }), /Events verwalten/);
    const evs = await S.handle(sess(MOD), G, 'events', {});
    assert.ok(evs.calendarEdit && evs.calendar.length === 1 && siteCalls[0][0] === 'calendar' && siteCalls[0][1].uid === MOD);
    assert.strictEqual((await S.handle(sess(MOD, 'discord'), G, 'events', {})).calendar, null, 'ohne GhostNode-Anmeldung kein Kalender');
    await S.handle(sess(MOD), G, 'event_to_calendar', { event: '530000000000000001' });
    const add = siteCalls.find(c => c[0] === 'calendar_add')[1];
    assert.deepStrictEqual([add.uid, add.event.id, add.event.name, add.event.location, add.event.start], [MOD, '530000000000000001', 'Stammtisch', 'VRChat', Date.parse('2030-01-01T18:00:00Z') / 1000]);
    // Discord-AutoMod
    await S.handle(sess(MOD), G, 'automod_create', { name: 'Wörter', trigger: 1, keywords: 'doof, *spam*\nmist', timeout: 10, alert: C_LOCK });
    const am = mk.calls.find(c => c.m === 'POST' && c.route.endsWith('/auto-moderation/rules')).body;
    assert.deepStrictEqual(am.trigger_metadata.keyword_filter, ['doof', '*spam*', 'mist']); assert.deepStrictEqual(am.actions.map(a => a.type), [1, 2, 3]);
    await rejects(S.handle(sess(MOD), G, 'automod_create', { trigger: 1, keywords: ' ' }), /mindestens ein Wort/);
    // Emojis: Größe und Format
    const png = 'data:image/png;base64,' + Buffer.alloc(100).toString('base64');
    await rejects(S.handle(sess(MOD), G, 'emoji_upload', { name: 'fuchs', image: png }), /Emojis erstellen/);
    await S.handle(sess(OWNER), G, 'emoji_upload', { name: 'fuchs wink', image: png });
    assert.strictEqual(mk.calls.find(c => c.m === 'POST' && c.route.endsWith('/emojis')).body.name, 'fuchs_wink');
    await rejects(S.handle(sess(OWNER), G, 'emoji_upload', { name: 'gross', image: 'data:image/png;base64,' + Buffer.alloc(300 * 1024).toString('base64') }), /256 KB/);
    await rejects(S.handle(sess(OWNER), G, 'emoji_upload', { name: 'svg', image: 'data:image/svg+xml;base64,AAAA' }), /Nur PNG/);
});

test('Geplante Nachrichten: planen, pünktlich senden, wiederholen, Fehler pausiert, Übernahme von der Webseite', async () => {
    const mk = mock(), st = tmpStore(), acks = [];
    const site = { call: async (a, d) => {
        if (a === 'scheduled_list') return { items: [{ id: 'w1', channel: C_OPEN, channel_name: 'allgemein', payload: { content: 'Von der Webseite' }, at: Math.floor(Date.now() / 1000) + 3600, repeat: 'weekly', created_by: 'Admin' },
            { id: 'w2', channel: C_OTHER, payload: { content: 'anderer Server' }, at: 1, repeat: 'none' }] };
        if (a === 'scheduled_ack') { acks.push(d); return { ok: true }; }
        return {};
    } };
    const S = create({ rest: mk.rest, store: st, log: () => {}, site });
    await rejects(S.handle(sess(MGR), G, 'schedule_save', { channel: C_OPEN, content: 'x', at: Date.now() - 3600000 }), /Zukunft/);
    await rejects(S.handle(sess(MGR), G, 'schedule_save', { channel: C_LOCK, content: 'x', at: Date.now() + 60000 }), /Nachrichten senden/);
    await S.handle(sess(MGR), G, 'schedule_save', { channel: C_OPEN, content: 'Einmal', at: Date.now() + 60000 });
    await S.handle(sess(MGR), G, 'schedule_save', { channel: C_OPEN, content: 'Wöchentlich', at: Date.now() + 120000, repeat: 'weekly' });
    let list = (await S.handle(sess(MGR), G, 'scheduled', {}));
    assert.strictEqual(list.imported, 1, 'nur Kanäle dieses Servers übernommen');
    assert.deepStrictEqual(acks.map(a => [a.guild, a.ids]), [[G, ['w1']]]);
    assert.deepStrictEqual(list.items.map(x => [x.preview, x.repeat]), [['Einmal', 'none'], ['Wöchentlich', 'weekly'], ['Von der Webseite', 'weekly']]);
    assert.ok(list.items[2].by.includes('Webseite'));
    assert.strictEqual((await S.handle(sess(MGR), G, 'scheduled', {})).items.length, 3, 'zweite Übernahme legt nichts doppelt an');
    // fällig → senden; einmalige verschwindet, wiederkehrende rückt eine Woche weiter
    const now = Date.now() + 130000;
    assert.strictEqual(await S.tick(now), 2);
    const l = st.get(G).sched;
    assert.deepStrictEqual(l.map(x => x.payload.content), ['Von der Webseite', 'Wöchentlich']);
    assert.ok(l[1].at > now && l[1].at - now <= 7 * 86400000);
    // Fehler: einmalige Nachricht wird pausiert statt verloren
    await S.handle(sess(MGR), G, 'schedule_save', { channel: C_OPEN, content: 'Kaputt', at: Date.now() + 60000 });
    mk.setFail((m, r) => m === 'POST' && r.endsWith('/messages'));
    await S.tick(Date.now() + 70000);
    const broken = st.get(G).sched.find(x => x.payload.content === 'Kaputt');
    assert.ok(broken.paused && /Missing Access/.test(broken.last_error));
    mk.setFail(null);
    await S.handle(sess(MGR), G, 'schedule_do', { id: broken.id, op: 'toggle' });
    assert.ok(!broken.paused && broken.at > Date.now());
    await S.handle(sess(MGR), G, 'schedule_do', { id: broken.id, op: 'now' });
    assert.ok(!st.get(G).sched.some(x => x.id === broken.id), 'einmalige nach „Jetzt senden“ weg');
    const w = st.get(G).sched[0];
    await S.handle(sess(MGR), G, 'schedule_do', { id: w.id, op: 'delete' });
    assert.ok(!st.get(G).sched.some(x => x.id === w.id));
    // monatlich
    await S.handle(sess(MGR), G, 'schedule_save', { channel: C_OPEN, content: 'Monat', at: Date.now() + 60000, repeat: 'monthly' });
    await S.tick(Date.now() + 70000);
    const mo = st.get(G).sched.find(x => x.payload.content === 'Monat'); assert.ok(mo.at > Date.now() + 27 * 86400000);
});

test('Webseiten-Schnittstelle: signiert mit abgeleitetem Schlüssel, Zeitstempel + Einmal-Nummer; Dashboard-Route mit CSRF und Server-Zugriff', async () => {
    const SECRET = 'k'.repeat(40);
    let seen = null;
    const srv = http.createServer((q, s) => { let b = ''; q.on('data', c => { b += c; }); q.on('end', () => { seen = { url: q.url, sig: q.headers['x-gn-sig'], body: b }; s.writeHead(q.headers['x-gn-sig'] ? 200 : 403, { 'Content-Type': 'application/json' }); s.end(JSON.stringify({ ok: true, items: [] })); }); });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    try {
        assert.strictEqual(createSiteApi({ base: 'http://x', secret: 'kurz' }), null, 'ohne gültigen Schlüssel keine Schnittstelle');
        const api = createSiteApi({ base: 'http://127.0.0.1:' + srv.address().port + '/', secret: SECRET });
        await api.call('calendar', { uid: MOD });
        const key = crypto.createHmac('sha256', SECRET).update('botapi-v1').digest();
        assert.strictEqual(seen.url, '/botapi.php');
        assert.strictEqual(seen.sig, crypto.createHmac('sha256', key).update(seen.body).digest('base64url'));
        assert.notStrictEqual(seen.sig, crypto.createHmac('sha256', SECRET).update(seen.body).digest('base64url'), 'nicht mit dem Ticket-Schlüssel');
        const j = JSON.parse(seen.body); assert.ok(j.a === 'calendar' && j.uid === MOD && /^[0-9a-f]{32}$/.test(j.n) && Math.abs(j.ts - Date.now() / 1000) < 5);
    } finally { srv.close(); }
    // Route im Dashboard: Anmeldung über Ticket (mit Webseiten-Rechten), CSRF, nur verwaltbare Server
    process.env.BOT_SSO_SECRET = SECRET;
    const mk = mock(), st = tmpStore(); st.get(G).meta.name = 'Test';
    const S = create({ rest: mk.rest, store: st, log: () => {} });
    const rest = async (m, route, b) => (route.startsWith('/users/@me/guilds') ? [{ id: G, name: 'Test' }] : mk.rest(m, route, b));
    const dash = createDashboard({ CFG: { app: '1', api: 'x', nexus: 'https://site.example' }, rest, store: st, log: () => {}, botGuilds: () => [G], server: S });
    const ds = http.createServer((q, s) => dash.handle(q, s)); await new Promise(r => ds.listen(0, '127.0.0.1', r));
    const B = 'http://127.0.0.1:' + ds.address().port;
    try {
        const tk = uid => { const p = Buffer.from(JSON.stringify({ v: 1, d: uid, n: 'Mod', p: ['calendar.edit', 'admin.access'], e: Math.floor(Date.now() / 1000) + 60, j: crypto.randomBytes(16).toString('hex') })).toString('base64url'); return p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('base64url'); };
        const r0 = await fetch(B + '/sso?t=' + tk(MOD), { redirect: 'manual' });
        const cookie = 'gnsid=' + /gnsid=([0-9a-f]+)/.exec(r0.headers.get('set-cookie'))[1];
        const me = await (await fetch(B + '/api/me', { headers: { cookie } })).json();
        assert.deepStrictEqual(me.site, { url: 'https://site.example', perms: ['calendar.edit'] }, 'nur bekannte Webseiten-Rechte');
        const post = (a, b, csrf = me.csrf, g = G) => fetch(B + '/api/guild/' + g + '/s/' + a, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-CSRF': csrf }, body: JSON.stringify(b) });
        assert.strictEqual((await post('send', { channel: C_OPEN, content: 'x' }, 'falsch')).status, 403);
        assert.strictEqual((await post('send', { channel: C_OPEN, content: 'x' }, me.csrf, '222222222222222222')).status, 403);
        let r = await post('send', { channel: C_OPEN, content: 'Über das Dashboard' });
        assert.strictEqual(r.status, 200); assert.strictEqual((await r.json()).msg, 'Nachricht gesendet.');
        r = await post('member_kick', { user: TOP });
        assert.strictEqual(r.status, 400); assert.match((await r.json()).error, /gleich hoch/);
        assert.strictEqual((await fetch(B + '/api/guild/' + G + '/s/send', { headers: { cookie } })).status, 405);
    } finally { ds.close(); delete process.env.BOT_SSO_SECRET; }
});
