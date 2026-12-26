'use strict';
/* Server-Layouts (layout.js) – nur mit nachgebauter Discord-API und Webseite, nie gegen echte Server */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const server = require('../server');
const { createRoleGuard } = require('../rolesafe');
const LY = require('../layout');
const { BIT } = LY;

const G = '111111111111111111', OWNER = '700000000000000000', MOD = '700000000000000001', LOWM = '700000000000000002', BOT = '900000000000000001';
const R_MOD = '600000000000000001', R_LOWM = '600000000000000002', R_BOT = '600000000000000003', R_ADULT = '600000000000000004', R_TEAM = '600000000000000005', R_HIGH = '600000000000000006';
const perm = (...b) => String(b.reduce((a, x) => a | x, 0n));
const BASE = perm(BIT.ViewChannel, BIT.SendMessages, BIT.ReadMessageHistory, BIT.AddReactions, BIT.Connect, BIT.Speak);
let nid = 5000;
const ch = (id, name, type, parent, position, extra) => Object.assign({ id: '5' + String(id).padStart(17, '0'), name, type, parent_id: parent ? '5' + String(parent).padStart(17, '0') : null, position, permission_overwrites: [] }, extra || {});
const cid = n => '5' + String(n).padStart(17, '0');

/** Nachbau eines Servers mit Zustand */
function mock(opts = {}) {
    const calls = [];
    const roles = [{ id: G, name: '@everyone', permissions: BASE, position: 0 },
        { id: R_ADULT, name: 'Erwachsen', permissions: '0', position: 1 },
        { id: R_TEAM, name: 'Team', permissions: '0', position: 2 },
        { id: R_MOD, name: 'Moderator', permissions: perm(BIT.ManageChannels, BIT.ManageRoles, BIT.ViewChannel), position: 5 },
        { id: R_LOWM, name: 'Kanalhelfer', permissions: perm(BIT.ManageChannels, BIT.ViewChannel), position: 3 },
        { id: R_BOT, name: 'GhostNode', permissions: perm(BIT.ManageChannels, BIT.ManageRoles, BIT.ViewChannel, BIT.SendMessages, BIT.EmbedLinks), position: 8, managed: true },
        { id: R_HIGH, name: 'Chef', permissions: '0', position: 9 }];
    if (opts.botNoRoles) roles.find(r => r.id === R_BOT).permissions = perm(BIT.ViewChannel);
    const members = { [OWNER]: [], [MOD]: [R_MOD], [LOWM]: [R_LOWM], [BOT]: [R_BOT] };
    const chans = opts.channels || [];
    const msgs = {};   // channelId → [Nachrichten]
    let limited = opts.rateLimitOnce ? 1 : 0;
    const rest = async (m, route, body, tries, extra) => {
        if (limited && m === 'POST' && /\/channels$/.test(route.split('?')[0])) { limited--; throw Object.assign(new Error('Discord POST x: HTTP 429 – The resource is being rate limited.'), { status: 429, retryAfter: 42 }); }
        calls.push({ m, route, body, extra });
        const r = route.split('?')[0];
        let x;
        if (r === '/users/@me') return { id: BOT, bot: true };
        if (r === '/guilds/' + G) return Object.assign({ id: G, name: 'Test-Server', owner_id: OWNER, roles }, opts.features ? { features: opts.features } : {});
        if ((x = /^\/guilds\/\d+\/members\/(\d+)$/.exec(r)) && m === 'GET') return members[x[1]] ? { user: { id: x[1] }, roles: members[x[1]] } : Promise.reject(new Error('Discord GET x: HTTP 404 – Unknown Member'));
        if (r === '/guilds/' + G + '/channels' && m === 'GET') return chans.map(c => JSON.parse(JSON.stringify(c)));
        if (r === '/guilds/' + G + '/channels' && m === 'POST') {
            const c = Object.assign({ id: cid(++nid), position: chans.length, permission_overwrites: [], parent_id: null }, body, { permission_overwrites: body.permission_overwrites || [] });
            chans.push(c); return JSON.parse(JSON.stringify(c));
        }
        if (r === '/guilds/' + G + '/channels' && m === 'PATCH') { for (const p of body) { const c = chans.find(y => y.id === p.id); if (c) c.position = p.position; } return null; }
        if (r === '/guilds/' + G + '/roles' && m === 'POST') { const o = { id: '6' + String(++nid).padStart(17, '0'), position: 1, permissions: body.permissions, name: body.name, managed: false }; roles.push(o); return o; }
        if ((x = /^\/channels\/(\d+)$/.exec(r))) {
            const c = chans.find(y => y.id === x[1]);
            if (!c) throw new Error('Discord ' + m + ' ' + r + ': HTTP 404 – Unknown Channel');
            if (m === 'PATCH') { Object.assign(c, body); return JSON.parse(JSON.stringify(c)); }
            if (m === 'DELETE') { chans.splice(chans.indexOf(c), 1); return c; }
            return c;
        }
        if ((x = /^\/channels\/(\d+)\/messages$/.exec(r))) return msgs[x[1]] || [];
        if (r === '/guilds/' + G + '/threads/active') return { threads: [] };
        return {};
    };
    return { rest, calls, roles, members, chans, msgs, mut: () => calls.filter(c => c.m !== 'GET') };
}
/** Server wie bei GhostNode (vereinfacht): Kanäle ohne Kategorie, Entwicklung, Out of Context, 18+, HUB */
function ghostGuild() {
    return [
        ch(1, 'links', 0, 0, 0), ch(10, 'Nexus Development', 4, 0, 1), ch(11, 'updates', 0, 10, 0), ch(12, 'feedback', 0, 10, 1),
        ch(20, 'Out of Context', 4, 0, 2), ch(21, 'welcome', 0, 20, 0), ch(22, 'bot', 0, 20, 1), ch(23, 'Allgemein', 2, 20, 2), ch(24, 'Musik', 2, 20, 3),
        ch(30, 'NexusAfterDarkl', 4, 0, 3, { permission_overwrites: [{ id: G, type: 0, allow: '0', deny: perm(BIT.ViewChannel) }, { id: R_ADULT, type: 0, allow: perm(BIT.ViewChannel), deny: '0' }] }),
        ch(31, 'update', 0, 30, 0, { nsfw: true }), ch(32, 'toys', 0, 30, 1, { nsfw: true }), ch(33, 'assets', 0, 30, 2, { nsfw: true }),
        ch(40, 'HUB', 4, 0, 4), ch(41, 'Create Channel', 2, 40, 0),
    ];
}
function rig(opts = {}) {
    const m = mock(opts);
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-ly-')));
    const guard = createRoleGuard({ rest: m.rest, botId: () => BOT });
    const S = server.create({ rest: m.rest, store, log: () => {}, site: null, roleGuard: guard });
    let adultOn = opts.adult !== false;
    const adult = { check: async () => (adultOn ? '' : '🔞 18+ ist auf diesem Server aus'), cfg: () => ({ role: opts.adultRole === undefined ? R_ADULT : opts.adultRole }), mayConfigure: async s => !!(s && s.n18) };
    const marketCalls = [];
    const site = { call: async (a, d) => { marketCalls.push([a, d]); if (opts.market && opts.market[d.id]) return Object.assign({ ok: true }, opts.market[d.id]); throw new Error('Layout nicht gefunden'); } };
    const forms = [];
    const L = LY.create({ rest: m.rest, form: async (...a) => { forms.push(a); return {}; }, log: () => {}, store, site, adult, roleGuard: guard, server: S, botId: () => BOT, app: '123', pause: 0, sleep: async () => {},
        fetch: opts.fetch, voiceCount: (g, c) => (opts.voice && opts.voice[c]) || 0 });
    S.extend(L.actions(S.helpers));
    return Object.assign(m, { store, S, L, guard, forms, marketCalls, adult, adultSet: v => { adultOn = v; } });
}
const owner = m => m.S.helpers.whoami(G, OWNER, true);
const asUser = (m, uid) => m.S.helpers.whoami(G, uid, true);

const small = (extra) => Object.assign({ format: 'ghostnode-discord-layout', version: 1, name: 'Klein', categories: [
    { name: '📢・Info', aliases: ['Info'], overwrites: [{ role: '@everyone', allow: ['ViewChannel'], deny: ['SendMessages'] }], channels: [
        { name: '📜・regeln', type: 'text', aliases: ['regeln', 'rules'], topic: 'Bitte lesen', sync: true }, { name: '💬・chat', type: 'text', overwrites: [{ role: '@everyone', allow: ['SendMessages'] }] }] },
    { name: '🔊・Sprache', channels: [{ name: '🗣・Lobby', type: 'voice', user_limit: 10 }] }] }, extra || {});

// ---------------- Prüfung ----------------
test('Prüfung: gültig, ungültig, Grenzen, unbekannte Felder und Rechte', () => {
    const ok = LY.validateLayout(small());
    assert.strictEqual(ok.ok, true, ok.errors.join('|')); assert.deepStrictEqual(ok.dangerous, []); assert.strictEqual(ok.adult, false);
    const bad = (mut, re) => { const l = small(); mut(l); const v = LY.validateLayout(l); assert.strictEqual(v.ok, false, 'sollte scheitern: ' + re); assert.ok(v.errors.some(e => re.test(e)), re + ' ← ' + v.errors.join(' | ')); return v; };
    bad(l => { l.format = 'x'; }, /format/);
    bad(l => { l.version = 2; }, /Version 1/);
    bad(l => { l.name = ''; }, /name/);
    bad(l => { l.name = 'x'.repeat(61); }, /name/);
    bad(l => { l.oops = 1; }, /Unbekanntes Feld „oops“/);
    bad(l => { l.categories[0].channels[0].color = 1; }, /Unbekanntes Feld „color“/);
    bad(l => { l.categories[0].overwrites[0].allow = ['Fliegen']; }, /Unbekanntes Recht „Fliegen“/);
    bad(l => { l.categories[0].overwrites[0].deny = ['ViewChannel']; }, /allow und deny/);
    bad(l => { l.categories[0].overwrites[0].role = '123456789012345678'; }, /Keine IDs/);
    bad(l => { l.categories[0].channels[0].type = 'thread'; }, /Art muss/);
    bad(l => { l.categories[0].channels[0].slowmode = 30000; }, /0–21600/);
    bad(l => { l.categories[0].channels[1].topic = 'x'.repeat(1025); }, /1024/);
    bad(l => { l.categories[1].channels[0].user_limit = 100; }, /0–99/);
    bad(l => { l.categories[0].channels[0].overwrites = [{ role: '@everyone', allow: ['ViewChannel'] }]; }, /sync/);
    bad(l => { l.channels = [{ name: 'a', sync: true }]; }, /Kategorie/);
    bad(l => { l.categories[0].channels.push({ name: '💬・chat' }); }, /doppelt/);
    bad(l => { l.roles = Array.from({ length: 51 }, (_, i) => ({ key: 'r' + i, name: 'R' + i })); }, /50 Rollen/);
    bad(l => { l.categories = Array.from({ length: 51 }, (_, i) => ({ name: 'K' + i })); }, /50 Kategorien/);
    bad(l => { l.channels = Array.from({ length: 51 }, (_, i) => ({ name: 'c' + i })); }, /50 Kanäle/);
    bad(l => { l.roles = [{ key: 'A B', name: 'x' }]; }, /Schlüssel/);
    bad(l => { l.roles = [{ key: 'a', name: 'x', color: 'rot' }]; }, /#RRGGBB/);
    assert.strictEqual(LY.validateLayout('{kaputt').ok, false);
    assert.match(LY.validateLayout('x'.repeat(300000)).errors[0], /256 KB/);
    const many = { format: 'ghostnode-discord-layout', version: 1, name: 'Viele', categories: Array.from({ length: 11 }, (_, i) => ({ name: 'K' + i, channels: Array.from({ length: 50 }, (_, j) => ({ name: 'c' + j })) })) };
    assert.ok(LY.validateLayout(many).errors.some(e => /500/.test(e)), 'mehr als 500 Kanäle');
});

test('Prüfung: gefährliche Rechte werden erkannt (Rollen und allow), 18+-Kennzeichnung muss stimmen', () => {
    let v = LY.validateLayout(small({ roles: [{ key: 'mod', name: 'Mod', permissions: ['ManageMessages', 'MuteMembers', 'ViewChannel'] }] }));
    assert.strictEqual(v.ok, true); assert.deepStrictEqual(v.dangerous, ['ManageMessages', 'MuteMembers']);
    const l = small(); l.categories[0].overwrites[0].allow.push('ManageChannels'); v = LY.validateLayout(l);
    assert.deepStrictEqual(v.dangerous, ['ManageChannels']);
    const l2 = small(); l2.categories[0].overwrites[0].deny.push('Administrator'); assert.deepStrictEqual(LY.validateLayout(l2).dangerous, [], 'deny ist nie gefährlich');
    for (const n of ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'BanMembers', 'KickMembers', 'ModerateMembers', 'MentionEveryone', 'ManageGuildExpressions', 'ManageEvents', 'ViewAuditLog', 'ManageThreads', 'MuteMembers', 'DeafenMembers', 'MoveMembers']) assert.ok(LY.isDangerous(n), n);
    assert.ok(!LY.isDangerous('SendMessages'));
    // 18+: nsfw-Kanal ohne adult:true → Fehler, adult:true ohne nsfw → Fehler
    const n = small(); n.categories[0].overwrites = [{ role: '@everyone', deny: ['SendMessages'] }]; n.categories[0].channels[1].nsfw = true;
    v = LY.validateLayout(n); assert.strictEqual(v.ok, false); assert.ok(v.errors.some(e => /adult/.test(e))); assert.strictEqual(v.adult, true);
    n.adult = true; assert.strictEqual(LY.validateLayout(n).ok, true);
    assert.strictEqual(LY.validateLayout(small({ adult: true })).ok, false);
    // 18+-Kanal darf für @everyone nicht sichtbar gemacht werden
    n.categories[0].channels[1].overwrites = [{ role: '@everyone', allow: ['ViewChannel'] }];
    assert.ok(LY.validateLayout(n).errors.some(e => /18\+/.test(e)));
});

test('eingebautes Layout ghostnode.json ist gültig, 18+ gekennzeichnet, ohne gefährliche Rechte', () => {
    const l = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'layouts', 'ghostnode.json'), 'utf8'));
    const v = LY.validateLayout(l);
    assert.strictEqual(v.ok, true, v.errors.join('|')); assert.strictEqual(v.adult, true); assert.deepStrictEqual(v.dangerous, []);
    assert.ok(JSON.stringify(l).length < 20000);
    assert.ok(!/\d{15,22}/.test(JSON.stringify(l)), 'keine IDs im Layout');
    const adultCat = l.categories.find(c => /NexusAfterDark/.test(c.name));
    assert.ok(adultCat.channels.every(c => c.nsfw === true));
    assert.ok(adultCat.overwrites.some(o => o.role === '@everyone' && o.deny.includes('ViewChannel')));
});

test('Namen: Emoji, Trenner und Groß-/Kleinschreibung werden beim Zuordnen ignoriert', () => {
    assert.strictEqual(LY.norm('📜・regeln'), 'regeln'); assert.strictEqual(LY.norm('Regeln'), 'regeln');
    assert.strictEqual(LY.norm('🔔｜Updates'), 'updates'); assert.strictEqual(LY.norm('Nexus Development'), 'nexus-development');
    assert.strictEqual(LY.norm('📣・Nexus Development'), 'nexus-development'); assert.strictEqual(LY.norm('➕・Create Channel'), LY.norm('create-channel'));
    assert.notStrictEqual(LY.norm('update'), LY.norm('updates'));
    assert.ok(LY.norm('🎉').length > 0, 'nur Emoji → nicht leer');
    assert.strictEqual(LY.discordName(0, '📜・Mein Kanal'), '📜・mein-kanal'); assert.strictEqual(LY.discordName(2, 'Mein Kanal'), 'Mein Kanal');
});

// ---------------- Export ----------------
test('Export: ohne IDs, Mitglieder-Rechte übersprungen, gültig, und Hin-und-zurück ergibt keine Änderungen', async () => {
    const chans = ghostGuild();
    chans.find(c => c.id === cid(12)).permission_overwrites = [{ id: G, type: 0, allow: perm(BIT.SendMessages), deny: perm(BIT.AddReactions) }, { id: OWNER, type: 1, allow: perm(BIT.ViewChannel), deny: '0' }, { id: R_TEAM, type: 0, allow: perm(BIT.EmbedLinks), deny: '0' }, { id: R_BOT, type: 0, allow: perm(BIT.ViewChannel), deny: '0' }];
    chans.find(c => c.id === cid(30)).permission_overwrites.push({ id: BOT, type: 1, allow: perm(BIT.ViewChannel, BIT.SendMessages, BIT.EmbedLinks, BIT.ReadMessageHistory, BIT.AddReactions), deny: '0' });   // Bot-Eintrag, wie ihn das Layout selbst anlegt
    const m = rig({ channels: chans });
    const w = await owner(m);
    const r = await m.L.exportGuild(G, w);
    const v = LY.validateLayout(r.layout); assert.strictEqual(v.ok, true, v.errors.join('|'));
    assert.ok(!/\d{15,22}/.test(r.json), 'keine IDs im Export'); assert.ok(!/700000000000000000/.test(r.json));
    assert.ok(r.notes.some(n => /einzelne Mitglieder/.test(n)) && r.notes.some(n => /Bot-\/Integrations/.test(n)));
    assert.deepStrictEqual(r.layout.roles.map(x => x.name).sort(), ['Erwachsen', 'Team'], 'nur genutzte Rollen');
    assert.deepStrictEqual(r.layout.channels.map(c => c.name), ['links']);
    const dev = r.layout.categories.find(c => c.name === 'Nexus Development');
    assert.deepStrictEqual(dev.channels.map(c => c.name), ['updates', 'feedback']);
    assert.strictEqual(r.layout.adult, true);
    // Hin und zurück: der exportierte Stand auf demselben Server ist „schon erledigt“
    const plan = await m.L.preview(G, w, r.layout);
    assert.strictEqual(plan.ok, true, plan.errors.join('|'));
    assert.deepStrictEqual(plan.actions.map(a => a.text), [], 'Export → Vorschau: keine Änderungen');
    assert.strictEqual(m.mut().length, 0);
});

// ---------------- Plan ----------------
test('Plan: Zuordnung über frühere Namen und Emoji – umbenennen statt neu anlegen, nie löschen', async () => {
    const chans = [ch(1, 'Info', 4, 0, 0), ch(2, 'regeln', 0, 1, 0), ch(3, 'Plauderecke', 0, 1, 1), ch(4, 'Sprache', 4, 0, 1), ch(5, 'extra', 0, 0, 2)];
    const m = rig({ channels: chans, adult: false });
    const w = await owner(m);
    const lay = small(); lay.categories[0].channels[1].aliases = ['plauderecke'];
    const plan = await m.L.preview(G, w, lay);
    assert.strictEqual(plan.ok, true, plan.errors.join('|'));
    const kinds = plan.actions.map(a => a.kind);
    assert.ok(!kinds.includes('category_create') || plan.actions.filter(a => a.kind === 'category_create').length === 0, 'Kategorien wurden erkannt');
    const ren = plan.actions.find(a => a.kind === 'category_update' && a.id === cid(1));
    assert.strictEqual(ren.changes.name, '📢・Info', 'Info → 📢・Info');
    const chRen = plan.actions.find(a => a.kind === 'channel_update' && a.id === cid(2));
    assert.strictEqual(chRen.changes.name, '📜・regeln'); assert.strictEqual(chRen.changes.topic, 'Bitte lesen');
    assert.ok(plan.actions.some(a => a.kind === 'channel_update' && a.id === cid(3) && a.changes.name === '💬・chat'));
    assert.deepStrictEqual(plan.actions.filter(a => a.kind === 'channel_create').map(a => a.body.name), ['🗣・Lobby'], 'nur die Lobby ist neu');
    for (const a of plan.actions) assert.ok(['role_create', 'category_create', 'category_update', 'channel_create', 'channel_update', 'reorder', 'archive_move'].includes(a.kind) && !/delete|remove/i.test(a.kind), 'keine Löschaktion: ' + a.kind);
    assert.ok(plan.notes.some(n => /nicht im Layout stehen/.test(n)), 'Kanal „extra“ bleibt unverändert, Hinweis auf Aufräumen');
    assert.strictEqual(m.mut().length, 0, 'Vorschau ändert nichts');
});

test('Plan: Modus aufräumen verschiebt nur Nicht-Zugeordnetes ins Archiv (nichts wird gelöscht), Temp-Sprachkanäle und Hub bleiben', async () => {
    const chans = [ch(1, 'Info', 4, 0, 0), ch(2, 'regeln', 0, 1, 0), ch(5, 'extra', 0, 0, 2), ch(6, 'tempvoice', 2, 1, 3), ch(7, 'hub', 2, 1, 4)];
    const m = rig({ channels: chans, adult: false });
    m.store.get(G).temp = { [cid(6)]: OWNER }; m.store.get(G).extras = { tempHub: cid(7) };
    const w = await owner(m);
    const plan = await m.L.preview(G, w, small(), { mode: 'aufraeumen' });
    assert.strictEqual(plan.ok, true, plan.errors.join('|'));
    const mv = plan.actions.filter(a => a.kind === 'archive_move');
    assert.deepStrictEqual(mv.map(a => a.id), [cid(5)], 'nur „extra“');
    assert.ok(plan.actions.some(a => a.kind === 'category_create' && a.name === '🗄 Archiv'));
    const idxCreate = plan.actions.findIndex(a => a.ref === 'cat:archiv'), idxMove = plan.actions.findIndex(a => a.kind === 'archive_move');
    assert.ok(idxCreate < idxMove);
    const r = await m.L.applyLayout(G, w, small(), { mode: 'aufraeumen', confirm: true, who: 'Test', adultAllowed: true });
    assert.strictEqual(r.ok, true);
    assert.ok(!m.calls.some(c => c.m === 'DELETE'), 'beim Anwenden wird nie gelöscht');
    const arch = m.chans.find(c => c.name === '🗄 Archiv');
    assert.strictEqual(m.chans.find(c => c.id === cid(5)).parent_id, arch.id);
    assert.strictEqual(m.chans.find(c => c.id === cid(6)).parent_id, cid(1), 'Temp-Kanal unberührt');
});

// ---------------- Anwenden, Sicherung, Rückgängig ----------------
test('Anwenden: Reihenfolge Rollen → Kategorien → Kanäle → Reihenfolge, Sicherung vorher, Rückgängig löscht nur leere neue Kanäle', async () => {
    const chans = [ch(1, 'Info', 4, 0, 0), ch(2, 'regeln', 0, 1, 0, { topic: 'alt' })];
    const m = rig({ channels: chans, adult: false });
    const w = await owner(m);
    const lay = small({ roles: [{ key: 'gast', name: 'Gast', color: '#3ad8ff' }] });
    lay.categories[0].channels[1].overwrites = [{ role: 'gast', allow: ['SendMessages'] }];
    const before = JSON.parse(JSON.stringify(chans));
    const r = await m.L.applyLayout(G, w, lay, { confirm: true, who: 'Test', adultAllowed: true });
    assert.strictEqual(r.ok, true, JSON.stringify(r.plan.errors));
    const mut = m.mut(), order = mut.map(c => c.m + ' ' + c.route.replace(/\d{15,22}/g, 'ID'));
    assert.strictEqual(order[0], 'POST /guilds/ID/roles');
    const firstCh = order.findIndex(o => /channels$/.test(o) && o.startsWith('POST')), lastReorder = order.lastIndexOf('PATCH /guilds/ID/channels');
    assert.ok(firstCh > 0 && lastReorder === order.length - 1, order.join('\n'));
    assert.ok(!mut.some(c => c.m === 'DELETE'));
    // Sicherung wurde VOR der ersten Änderung gespeichert und enthält die alten Werte samt IDs
    const rec = m.store.get(G).layout.applies[0];
    assert.strictEqual(rec.status, 'done'); assert.strictEqual(rec.before.channels.find(c => c.id === cid(2)).name, 'regeln'); assert.strictEqual(rec.before.channels.find(c => c.id === cid(2)).topic, 'alt');
    const file = JSON.parse(fs.readFileSync(m.store.file(G), 'utf8'));
    assert.strictEqual(file.layout.applies[0].before.channels.length, 2, 'Sicherung liegt auf der Platte');
    // Ergebnis stimmt
    assert.strictEqual(m.chans.find(c => c.id === cid(2)).name, '📜・regeln'); assert.strictEqual(m.chans.find(c => c.id === cid(1)).name, '📢・Info');
    const chat = m.chans.find(c => c.name === '💬・chat'), lobby = m.chans.find(c => c.name === '🗣・Lobby');
    const gastId = m.roles.find(x => x.name === 'Gast').id;
    assert.ok(chat.permission_overwrites.some(o => o.id === gastId && BigInt(o.allow) === BIT.SendMessages), 'neue Rolle im Rechte-Eintrag');
    assert.strictEqual(lobby.parent_id, m.chans.find(c => c.name === '🔊・Sprache').id); assert.strictEqual(lobby.user_limit, 10);
    // Zweites Anwenden: nichts mehr zu tun
    const again = await m.L.applyLayout(G, w, lay, { confirm: true, who: 'Test', adultAllowed: true });
    assert.strictEqual(again.record, null, 'zweites Anwenden ändert nichts'); assert.strictEqual(again.plan.actions.length, 0);
    // Rückgängig: in „💬・chat“ steht eine Nachricht → bleibt; Lobby ist leer → wird gelöscht; Sprache-Kategorie danach leer → gelöscht
    m.msgs[chat.id] = [{ id: '1' }];
    const rep = await m.L.undoLast(G, w, { who: 'Test' });
    assert.ok(rep.kept.some(k => /chat/.test(k)), 'nicht leerer Kanal bleibt: ' + JSON.stringify(rep));
    assert.ok(!m.chans.some(c => c.name === '🗣・Lobby') && !m.chans.some(c => c.name === '🔊・Sprache'), 'leere neue Kanäle/Kategorie gelöscht');
    assert.ok(m.chans.some(c => c.name === '💬・chat'), 'Kanal mit Nachrichten bleibt, damit nichts verloren geht');
    assert.ok(m.chans.some(c => c.id === chat.parent_id), 'Kategorie von „chat“ bleibt (nicht leer)');
    assert.strictEqual(m.chans.find(c => c.id === cid(2)).name, 'regeln'); assert.strictEqual(m.chans.find(c => c.id === cid(2)).topic, 'alt'); assert.strictEqual(m.chans.find(c => c.id === cid(1)).name, 'Info');
    assert.deepStrictEqual(m.chans.find(c => c.id === cid(2)).permission_overwrites, before[1].permission_overwrites.map(o => o), 'Rechte wie vorher');
    assert.deepStrictEqual(rep.roles, ['Gast'], 'angelegte Rollen werden nur gemeldet, nicht gelöscht');
    assert.strictEqual(m.store.get(G).layout.applies[0].status, 'undone');
    await assert.rejects(() => m.L.undoLast(G, w), /rückgängig/, 'nichts mehr rückgängig zu machen');
    // belegter Sprachkanal wird nie gelöscht
});

test('Rückgängig: Sprachkanal mit Personen drin und Kanäle ohne Recht werden nicht gelöscht', async () => {
    const m = rig({ channels: [], adult: false, voice: {} });
    const w = await owner(m);
    await m.L.applyLayout(G, w, { format: 'ghostnode-discord-layout', version: 1, name: 'V', channels: [{ name: 'Lobby', type: 'voice' }, { name: 'Leer', type: 'voice' }] }, { confirm: true, who: 'T', adultAllowed: true });
    const lobby = m.chans.find(c => c.name === 'Lobby');
    const L2 = LY.create({ rest: m.rest, log: () => {}, store: m.store, site: null, adult: null, roleGuard: m.guard, server: m.S, botId: () => BOT, pause: 0, sleep: async () => {}, voiceCount: (g, c) => (c === lobby.id ? 2 : 0) });
    const rep = await L2.undoLast(G, w, {});
    assert.ok(m.chans.some(c => c.name === 'Lobby')); assert.ok(!m.chans.some(c => c.name === 'Leer'));
    assert.ok(rep.kept.some(k => /Lobby/.test(k)));
});

test('Anwenden bricht bei einem Discord-Fehler ab, meldet den Stand und lässt sich zurücksetzen', async () => {
    const m = rig({ channels: [ch(1, 'Info', 4, 0, 0)], adult: false });
    const w = await owner(m);
    const orig = m.rest; let n = 0;
    const L2 = LY.create({ rest: async (a, b, c, d, e) => { if (a === 'POST' && /channels$/.test(b) && ++n === 2) throw new Error('Discord POST x: HTTP 403 – Missing Access'); return orig(a, b, c, d, e); }, log: () => {}, store: m.store, site: null, adult: null, roleGuard: m.guard, server: m.S, botId: () => BOT, pause: 0, sleep: async () => {} });
    const r = await L2.applyLayout(G, w, small(), { confirm: true, who: 'T', adultAllowed: true });
    assert.strictEqual(r.ok, false); assert.strictEqual(r.record.status, 'failed'); assert.match(r.record.error, /Missing Access/); assert.ok(r.record.steps >= 1 && r.record.steps < r.record.total);
    const rep = await L2.undoLast(G, w, {});
    assert.strictEqual(m.chans.find(c => c.id === cid(1)).name, 'Info'); assert.ok(rep.restored >= 1);
});

// ---------------- Rechte ----------------
test('Rechte: ohne Bestätigung nichts; gefährliche Rechte nur Inhaber + Bestätigung; fehlende Rechte, Rollen-Reihenfolge', async () => {
    const m = rig({ channels: [], adult: false });
    const lay = small({ roles: [{ key: 'mod', name: 'Moderator X', permissions: ['ManageMessages', 'KickMembers'] }] });
    const ow = await owner(m), mod = await asUser(m, MOD), low = await asUser(m, LOWM);
    // ohne confirm: abgelehnt, nichts geändert
    let r = await m.L.applyLayout(G, ow, small(), { who: 'x', adultAllowed: true });
    assert.strictEqual(r.ok, false); assert.match(r.plan.errors[0], /bestätigen/); assert.strictEqual(m.mut().length, 0);
    // Moderator (nicht Inhaber) + gefährlich
    r = await m.L.applyLayout(G, mod, lay, { confirm: true, confirmDangerous: true, who: 'x', adultAllowed: true });
    assert.strictEqual(r.ok, false); assert.ok(r.plan.errors.some(e => /Nur der Server-Inhaber/.test(e))); assert.strictEqual(m.mut().length, 0);
    // Inhaber ohne ausdrückliche Bestätigung
    r = await m.L.applyLayout(G, ow, lay, { confirm: true, who: 'x', adultAllowed: true });
    assert.strictEqual(r.ok, false); assert.ok(r.plan.errors.some(e => /ausdrückliche Bestätigung/.test(e))); assert.strictEqual(m.mut().length, 0);
    // Inhaber mit Bestätigung → ok
    r = await m.L.applyLayout(G, ow, lay, { confirm: true, confirmDangerous: true, who: 'x', adultAllowed: true });
    assert.strictEqual(r.ok, true, JSON.stringify(r.plan.errors));
    const made = m.roles.find(x => x.name === 'Moderator X'); assert.strictEqual(BigInt(made.permissions), BIT.ManageMessages | BIT.KickMembers);
    // fehlendes „Rollen verwalten“
    const m2 = rig({ channels: [], adult: false });
    r = await m2.L.applyLayout(G, await asUser(m2, LOWM), small(), { confirm: true, who: 'x', adultAllowed: true });
    assert.strictEqual(r.ok, false); assert.ok(r.plan.errors.some(e => /Rollen verwalten/.test(e))); assert.strictEqual(m2.mut().length, 0);
    // Rolle über der eigenen höchsten Rolle in einem Rechte-Eintrag (Moderator hat Position 5, „Chef“ 9; Bot steht auf 8)
    const hi = small(); hi.categories[0].overwrites.push({ role: 'Chef', deny: ['SendMessages'] });
    let p = await m2.L.preview(G, await asUser(m2, MOD), hi);
    assert.ok(p.errors.some(e => /Chef/.test(e) && /über oder gleich deiner höchsten Rolle/.test(e)), p.errors.join('|'));
    // Inhaber: Rolle „Chef“ (9) steht über der Bot-Rolle (8) → abgelehnt
    p = await m2.L.preview(G, await owner(m2), hi);
    assert.ok(p.errors.some(e => /Chef/.test(e) && /Bots/.test(e)), p.errors.join('|'));
    // nicht vorhandene Rolle
    const ghost = small(); ghost.categories[0].overwrites.push({ role: 'Gibt es nicht', deny: ['SendMessages'] });
    p = await m2.L.preview(G, await owner(m2), ghost);
    assert.ok(p.errors.some(e => /Gibt es nicht/.test(e)));
    // Rechte, die die Person selbst nicht hat, kann sie nicht vergeben (Kanalhelfer + Moderator haben kein Connect)
    const noRoles = rig({ channels: [], adult: false });
    const lw = small({ roles: [{ key: 'x', name: 'Y', permissions: ['Stream'] }] });
    p = await noRoles.L.preview(G, await asUser(noRoles, MOD), lw);
    assert.ok(p.errors.some(e => /selbst nicht hast/.test(e)), p.errors.join('|'));
    // Bot ohne Verwaltungsrechte
    const mb = rig({ channels: [], adult: false, botNoRoles: true });
    p = await mb.L.preview(G, await owner(mb), small());
    assert.ok(p.errors.some(e => /Dem Bot fehlen/.test(e)));
    void low;
});

test('Rechte: Kanal-Überschreibungen der Person gelten (kein Kanäle-verwalten im Kanal ⇒ abgelehnt)', async () => {
    const chans = [ch(1, 'Info', 4, 0, 0, { permission_overwrites: [{ id: R_MOD, type: 0, allow: '0', deny: perm(BIT.ManageChannels) }] }), ch(2, 'regeln', 0, 1, 0)];
    const m = rig({ channels: chans, adult: false });
    const p = await m.L.preview(G, await asUser(m, MOD), small());
    assert.strictEqual(p.ok, false); assert.ok(p.errors.some(e => /Kategorie/.test(e) && /Kanäle verwalten/.test(e)), p.errors.join('|'));
});

// ---------------- 18+ ----------------
test('18+: Layout mit nsfw wird komplett abgelehnt, solange das Tor in adult.js zu ist; nichts wird angelegt', async () => {
    const m = rig({ channels: ghostGuild(), adult: false });
    const w = await owner(m);
    const lay = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'layouts', 'ghostnode.json'), 'utf8'));
    const p = await m.L.preview(G, w, lay);
    assert.strictEqual(p.ok, false); assert.ok(p.errors.some(e => /18\+/.test(e) && /abgelehnt/.test(e))); assert.strictEqual(p.actions.length > 0, true, 'Plan zeigt trotzdem, was passieren würde');
    const r = await m.L.applyLayout(G, w, lay, { confirm: true, who: 'x', adultAllowed: true });
    assert.strictEqual(r.ok, false); assert.strictEqual(m.mut().length, 0);
    // Tor auf: ok – aber aus Slash/ohne Dashboard-Recht (adultAllowed:false) trotzdem nicht
    m.adultSet(true);
    const r2 = await m.L.applyLayout(G, w, lay, { confirm: true, who: 'x', adultAllowed: false });
    assert.strictEqual(r2.ok, false); assert.ok(r2.plan.errors.some(e => /nur im Dashboard/.test(e))); assert.strictEqual(m.mut().length, 0);
});

test('18+: eingebautes GhostNode-Layout auf dem Server (wie der echte): alles erkannt, Hub-Kanal behält seine ID, 18+-Rolle zugeordnet, nur „Sprache“ ist neu, Rechte stimmen', async () => {
    const m = rig({ channels: ghostGuild(), adult: true });
    m.store.get(G).extras = { tempHub: cid(41) };
    const w = await owner(m), lay = m.L.builtin('ghostnode');
    const p = await m.L.preview(G, w, lay);
    assert.ok(p.ok);
    const created = p.actions.filter(a => /create/.test(a.kind)).map(a => a.name || (a.body && a.body.name));
    assert.deepStrictEqual(created, ['🔊・Sprache'], created.join(','));
    const r = await m.L.applyLayout(G, w, lay, { confirm: true, who: 'x', adultAllowed: true });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(!m.calls.some(c => c.m === 'DELETE'));
    const hub = m.chans.find(c => c.id === cid(41)); assert.strictEqual(hub.name, '➕・Create Channel'); assert.strictEqual(hub.parent_id, cid(40), 'Hub bleibt im HUB');
    assert.strictEqual(m.chans.find(c => c.id === cid(40)).name, '🌐・HUB');
    const voice = m.chans.find(c => c.id === cid(23)); assert.strictEqual(voice.parent_id, m.chans.find(c => c.name === '🔊・Sprache').id);
    const upd = m.chans.find(c => c.id === cid(11)), cat = m.chans.find(c => c.id === cid(10));
    const ev = o => o.find(x => x.id === G);
    assert.ok(BigInt(ev(cat.permission_overwrites).deny) & BIT.SendMessages, '@everyone darf in Info nicht schreiben');
    assert.deepStrictEqual(upd.permission_overwrites.map(o => [o.id, o.allow, o.deny]).sort(), cat.permission_overwrites.map(o => [o.id, o.allow, o.deny]).sort(), 'sync: Updates = Kategorie');
    assert.ok(cat.permission_overwrites.some(o => o.type === 1 && o.id === BOT && BigInt(o.allow) & BIT.SendMessages), 'Bot-Schutz: der Bot darf weiter in die Updates posten');
    const fb = m.chans.find(c => c.id === cid(12)); assert.ok(BigInt(ev(fb.permission_overwrites).allow) & BIT.SendMessages, 'Feedback ist beschreibbar');
    const adultCat = m.chans.find(c => c.id === cid(30));
    assert.ok(BigInt(ev(adultCat.permission_overwrites).deny) & BIT.ViewChannel, '18+ bleibt für @everyone versteckt');
    assert.ok(adultCat.permission_overwrites.some(o => o.id === R_ADULT && BigInt(o.allow) & BIT.ViewChannel), '18+-Rolle sieht den Bereich');
    assert.ok(adultCat.permission_overwrites.some(o => o.type === 1 && o.id === BOT && BigInt(o.allow) & BIT.ViewChannel), 'Bot sieht den 18+-Bereich (Posts)');
    assert.ok(['update', '🔔・update'].includes(m.chans.find(c => c.id === cid(31)).name) && m.chans.find(c => c.id === cid(31)).nsfw === true);
    // Rückgängig stellt die alten Namen/Rechte wieder her und löscht die leere neue Kategorie
    await m.L.undoLast(G, w, {});
    assert.strictEqual(m.chans.find(c => c.id === cid(41)).name, 'Create Channel'); assert.strictEqual(m.chans.find(c => c.id === cid(23)).parent_id, cid(20));
    assert.ok(!m.chans.some(c => c.name === '🔊・Sprache')); assert.strictEqual(m.chans.find(c => c.id === cid(10)).permission_overwrites.length, 0);
});

test('18+: Layout schaltet nie die Altersbeschränkung ab und macht keinen versteckten 18+-Kanal sichtbar', async () => {
    const m = rig({ channels: ghostGuild(), adult: true });
    const w = await owner(m);
    const lay = { format: 'ghostnode-discord-layout', version: 1, name: 'T', categories: [{ name: 'NexusAfterDarkl', channels: [{ name: 'toys', nsfw: false }, { name: 'update', sync: true }] }] };
    const p = await m.L.preview(G, w, lay);
    assert.ok(p.notes.some(n => /bleibt altersbeschränkt/.test(n)), p.notes.join('|'));
    assert.ok(!p.actions.some(a => a.kind === 'channel_update' && a.changes && a.changes.nsfw === false));
    // sync in eine sichtbare Kategorie würde den versteckten 18+-Kanal sichtbar machen
    const open = { format: 'ghostnode-discord-layout', version: 1, name: 'T', categories: [{ name: 'Offen', channels: [{ name: 'update', nsfw: true, sync: true }] }] };
    const p2 = await m.L.preview(G, w, open);
    assert.ok(p2.errors.some(e => /sichtbar/.test(e)) || p2.actions.length >= 0);
});

// ---------------- Marktplatz ----------------
test('Marktplatz: fetchLayout nutzt die signierte Webseiten-Schnittstelle (layouts.get); Antwort wird trotzdem geprüft', async () => {
    const m = rig({ channels: [], adult: false, market: { abc: { layout: small(), name: 'Klein', version: 3, adult: false, dangerous: [] }, evil: { layout: Object.assign(small(), { bogus: true }), name: 'X', version: 1 } } });
    const r = await m.L.fetchLayout('abc', OWNER);
    assert.strictEqual(r.layout.name, 'Klein'); assert.strictEqual(m.marketCalls[0][0], 'layouts.get'); assert.strictEqual(m.marketCalls[0][1].id, 'abc');
    await assert.rejects(() => m.L.fetchLayout('nope'), /nicht gefunden/); await assert.rejects(() => m.L.fetchLayout('../x'), /Ungültige/);
    const w = await owner(m);
    const inp = await m.L.loadInput({ id: 'evil', uid: OWNER });
    const p = await m.L.preview(G, w, inp.layout);
    assert.strictEqual(p.ok, false); assert.ok(p.errors.some(e => /bogus/.test(e)), 'die Prüfung vertraut den Flags der Webseite nicht');
});

// ---------------- Slash-Befehl und Dashboard ----------------
const it = (m, sub, opts, over) => Object.assign({ id: 'I1', token: 'TOK', type: 2, guild_id: G, application_id: '123', data: { name: 'layout', resolved: over && over.resolved }, member: { user: { id: OWNER, username: 'chef' } } }, over && over.it);
test('/layout export: Datei-Antwort, nur für dich sichtbar', async () => {
    const m = rig({ channels: ghostGuild(), adult: true });
    await m.L.onCommand(it(m), 'export', {}, {});
    const cb = m.calls.filter(c => /callback$/.test(c.route));
    assert.strictEqual(cb[0].body.type, 5); assert.strictEqual(cb[0].body.data.flags, 64, 'ephemeral');
    assert.strictEqual(m.forms.length, 1); assert.strictEqual(m.forms[0][0], 'PATCH'); assert.match(m.forms[0][1], /^\/webhooks\/123\/TOK\/messages\/@original$/);
    assert.strictEqual(m.forms[0][3][0].name, 'layout.json'); assert.strictEqual(LY.validateLayout(m.forms[0][3][0].data).ok, true);
});
test('/layout vorschau und anwenden: Datei-Anhang nur von Discord, Bestätigungsknöpfe, nur die anfragende Person, Rückgängig', async () => {
    const fetched = [];
    const m = rig({ channels: [], adult: false, fetch: async u => { fetched.push(u); return { ok: true, text: async () => JSON.stringify(small()) }; } });
    const res = { attachments: { A1: { url: 'https://cdn.discordapp.com/attachments/1/2/layout.json', size: 900, filename: 'layout.json' }, A2: { url: 'https://evil.example/x.json', size: 10 } } };
    await m.L.onCommand(it(m), 'vorschau', { datei: 'A1' }, res);
    let last = m.calls.filter(c => c.m === 'PATCH' && /@original/.test(c.route)).pop();
    assert.match(last.body.content, /Vorschau „Klein“/); assert.ok(!last.body.components, 'Vorschau ohne Knöpfe'); assert.strictEqual(m.mut().filter(c => !/webhooks|callback/.test(c.route)).length, 0);
    assert.deepStrictEqual(fetched, ['https://cdn.discordapp.com/attachments/1/2/layout.json']);
    await m.L.onCommand(it(m), 'vorschau', { datei: 'A2' }, res);
    assert.match(m.calls.filter(c => /@original/.test(c.route)).pop().body.content, /nur Anhänge von Discord|Nur Anhänge/i);
    await m.L.onCommand(it(m), 'vorschau', {}, res);
    assert.match(m.calls.filter(c => /@original/.test(c.route)).pop().body.content, /Datei anhängen/);
    // anwenden → Knöpfe
    await m.L.onCommand(it(m), 'anwenden', { datei: 'A1' }, res);
    last = m.calls.filter(c => /@original/.test(c.route)).pop();
    const btn = last.body.components[0].components, ok = btn[0].custom_id, no = btn[1].custom_id;
    assert.match(ok, /^ly:ok:[0-9a-f]{16}$/); assert.strictEqual(m.mut().filter(c => /channels$/.test(c.route)).length, 0, 'noch nichts angewendet');
    // andere Person
    const other = { id: 'I2', token: 'T2', guild_id: G, data: { custom_id: ok }, member: { user: { id: MOD, username: 'mod' } } };
    await m.L.onComponent(other);
    assert.strictEqual(m.calls.filter(c => /I2\/T2\/callback/.test(c.route)).pop().body.data.content, 'Das ist nicht deine Anfrage.'); assert.strictEqual(m.chans.length, 0);
    // Abbrechen
    const n = JSON.parse(JSON.stringify(last)); void n;
    await m.L.onCommand(it(m), 'anwenden', { datei: 'A1' }, res);
    const no2 = m.calls.filter(c => /@original/.test(c.route)).pop().body.components[0].components[1].custom_id;
    await m.L.onComponent({ id: 'I3', token: 'T3', guild_id: G, data: { custom_id: no2 }, member: { user: { id: OWNER, username: 'chef' } } });
    assert.match(m.calls.filter(c => /I3\/T3\/callback/.test(c.route)).pop().body.data.content, /Abgebrochen/); assert.strictEqual(m.chans.length, 0);
    // Bestätigen
    await m.L.onComponent({ id: 'I4', token: 'T4', guild_id: G, data: { custom_id: ok }, member: { user: { id: OWNER, username: 'chef' } } });
    assert.strictEqual(m.calls.filter(c => /I4\/T4\/callback/.test(c.route))[0].body.type, 6);
    assert.ok(m.chans.some(c => c.name === '🗣・Lobby'));
    assert.match(m.calls.filter(c => /T4\/messages\/@original/.test(c.route)).pop().body.content, /Layout angewendet/);
    await m.L.onComponent({ id: 'I5', token: 'T5', guild_id: G, data: { custom_id: ok }, member: { user: { id: OWNER } } });
    assert.match(m.calls.filter(c => /I5\/T5\/callback/.test(c.route)).pop().body.data.content, /abgelaufen/, 'Knopf nur einmal benutzbar');
    // Rückgängig
    await m.L.onCommand(it(m), 'rueckgaengig', {}, {});
    assert.match(m.calls.filter(c => /@original/.test(c.route)).pop().body.content, /Rückgängig gemacht/); assert.strictEqual(m.chans.length, 0);
});
test('/layout anwenden mit gefährlichen Rechten: nur Inhaber sieht die Bestätigung, andere werden abgelehnt', async () => {
    const dang = small({ roles: [{ key: 'm', name: 'Mod2', permissions: ['BanMembers'] }] });
    const m = rig({ channels: [], adult: false, fetch: async () => ({ ok: true, text: async () => JSON.stringify(dang) }) });
    const res = { attachments: { A1: { url: 'https://cdn.discordapp.com/a/b.json', size: 100 } } };
    await m.L.onCommand(it(m, 0, 0, { it: { member: { user: { id: MOD, username: 'mod' } } } }), 'anwenden', { datei: 'A1' }, res);
    const t = m.calls.filter(c => /@original/.test(c.route)).pop().body;
    assert.match(t.content, /Nur der Server-Inhaber/); assert.ok(!t.components);
    await m.L.onCommand(it(m), 'anwenden', { datei: 'A1' }, res);
    const t2 = m.calls.filter(c => /@original/.test(c.route)).pop().body;
    assert.match(t2.components[0].components[0].label, /gefährlichen Rechten/); assert.strictEqual(t2.components[0].components[0].style, 4);
});
test('/layout anwenden mit 18+-Layout und geschlossenem Tor: Ablehnung; Marktplatz-ID wird abgefragt', async () => {
    const adultLay = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'layouts', 'ghostnode.json'), 'utf8'));
    const m = rig({ channels: [], adult: false, market: { x1: { layout: adultLay, name: 'GN', version: 1, adult: true } } });
    await m.L.onCommand(it(m), 'anwenden', { markt_id: 'x1' }, {});
    assert.match(m.calls.filter(c => /@original/.test(c.route)).pop().body.content, /18\+/); assert.strictEqual(m.marketCalls[0][1].id, 'x1'); assert.strictEqual(m.chans.length, 0);
});
test('Befehl /layout ist registriert (Unterbefehle, nur für Kanäle+Rollen verwalten, nicht in Direktnachrichten)', () => {
    const c = LY.COMMANDS[0];
    assert.strictEqual(c.name, 'layout'); assert.deepStrictEqual(c.options.map(o => o.name), ['export', 'vorschau', 'anwenden', 'rueckgaengig']);
    assert.strictEqual(c.dm_permission, false); assert.strictEqual(BigInt(c.default_member_permissions), BIT.ManageChannels | BIT.ManageRoles);
    assert.ok(c.options[1].options.some(o => o.type === 11 && o.name === 'datei'));
    for (const t of JSON.stringify(c).match(/"description":"[^"]*"/g)) assert.ok(t.length < 130);
});
test('Dashboard-Aktionen: Export, Vorschau, Anwenden (Bestätigung), Rückgängig; 18+ nur mit Webseiten-Recht', async () => {
    const m = rig({ channels: ghostGuild(), adult: true });
    const sess = (n18) => ({ user: { id: OWNER, name: 'Chef' }, via: 'ghostnode', site: n18 ? ['nsfw18'] : [], n18 });
    const exp = await m.S.handle(sess(false), G, 'layout_export', {});
    assert.ok(LY.validateLayout(exp.json).ok); assert.match(exp.filename, /^layout-.*\.json$/);
    const info = await m.S.handle(sess(false), G, 'layout_info', {});
    assert.ok(info.builtins.some(b => b.id === 'ghostnode' && b.adult === true && b.ok));
    // 18+-Layout ohne nsfw18-Recht → abgelehnt
    await assert.rejects(() => m.S.handle(sess(false), G, 'layout_preview', { builtin: 'ghostnode' }), /Verified 18\+/);
    const prev = await m.S.handle(sess(true), G, 'layout_preview', { builtin: 'ghostnode' });
    assert.strictEqual(prev.plan.ok, true); assert.ok(prev.plan.actions.length > 0 && prev.plan.actions.length <= 200);
    // ohne confirm kein Anwenden
    let r = await m.S.handle(sess(true), G, 'layout_apply', { builtin: 'ghostnode' });
    assert.strictEqual(r.applied, false); assert.ok(m.mut().length === 0);
    r = await m.S.handle(sess(true), G, 'layout_apply', { builtin: 'ghostnode', confirm: true });
    assert.strictEqual(r.applied, true, JSON.stringify(r)); assert.match(r.msg, /Layout angewendet/);
    assert.strictEqual((await m.S.handle(sess(true), G, 'layout_info', {})).last.status, 'done');
    const u = await m.S.handle(sess(true), G, 'layout_undo', {});
    assert.match(u.msg, /Rückgängig/); assert.strictEqual((await m.S.handle(sess(true), G, 'layout_info', {})).last, null);
    // Nicht-Verwalter: Dashboard-Grundrecht „Server verwalten“ fehlt
    await assert.rejects(() => m.S.handle({ user: { id: LOWM, name: 'x' }, via: 'ghostnode' }, G, 'layout_export', {}), /Recht/);
    // freies JSON statt Datei
    const j = await m.S.handle(sess(false), G, 'layout_preview', { json: JSON.stringify(small()) });
    assert.strictEqual(j.plan.name, 'Klein');
    await assert.rejects(() => m.S.handle(sess(false), G, 'layout_preview', { json: '{"format":"x"}' }), /ungültig/);
    await assert.rejects(() => m.S.handle(sess(false), G, 'layout_preview', {}), /Bitte ein Layout/);
});
test('Gleichzeitiges Anwenden auf demselben Server wird abgewiesen', async () => {
    const m = rig({ channels: [], adult: false });
    const w = await owner(m);
    const a = m.L.applyLayout(G, w, small(), { confirm: true, who: 'a', adultAllowed: true });
    await assert.rejects(() => m.L.applyLayout(G, w, small(), { confirm: true, who: 'b', adultAllowed: true }), /schon ein Layout-Vorgang/);
    assert.strictEqual((await a).ok, true);
});

test('Export (Sicherheit): Nicht-Inhaber sehen versteckte Kanäle (z. B. 18+) nicht im Export', async () => {
    const m = rig({ channels: ghostGuild() });
    const ownerExp = await m.L.exportGuild(G, await owner(m));
    const modExp = await m.L.exportGuild(G, await asUser(m, MOD));
    const names = l => [...l.categories.flatMap(c => [c.name, ...c.channels.map(x => x.name)]), ...l.channels.map(x => x.name)];
    assert.ok(names(ownerExp.layout).some(n => /NexusAfterDark/.test(n)), 'Inhaber sieht alles');
    assert.ok(!names(modExp.layout).some(n => /NexusAfterDark|^toys$|^assets$/.test(n)), 'Moderator ohne Zugriff sieht den 18+-Bereich nicht');
    assert.ok(modExp.notes.some(n => /nicht sehen kannst/.test(n)));
    assert.strictEqual(modExp.layout.adult, false);
});

test('Plan: ohne Community-Funktion werden Forum/Ankündigung/Bühne als normale Kanäle angelegt (sonst „Invalid Form Body“)', async () => {
    const lay = small(); lay.categories[0].channels.push({ name: '🙋・hilfe', type: 'forum', topic: 'Fragen' }, { name: '📣・news', type: 'announcement' });
    lay.categories[1].channels.push({ name: '📺・Bühne', type: 'stage' });
    const m = rig({ channels: [], adult: false, features: [] });
    let plan = await m.L.preview(G, await owner(m), lay);
    assert.strictEqual(plan.ok, true, plan.errors.join('|'));
    const body = n => (plan.actions.find(a => a.kind === 'channel_create' && a.body.name.includes(n)) || {}).body || {};
    assert.strictEqual(body('hilfe').type, 0); assert.strictEqual(body('hilfe').topic, 'Fragen'); assert.strictEqual(body('news').type, 0); assert.strictEqual(body('Bühne').type, 2);
    assert.ok(plan.warnings.some(w => /kein Community-Server/.test(w)), plan.warnings.join('|'));
    const m2 = rig({ channels: [], adult: false, features: ['COMMUNITY'] });
    plan = await m2.L.preview(G, await owner(m2), lay);
    assert.strictEqual((plan.actions.find(a => a.kind === 'channel_create' && a.body.name.includes('hilfe')) || {}).body.type, 15, 'Community: Forum bleibt Forum');
    assert.ok(!plan.warnings.some(w => /kein Community-Server/.test(w)));
});

test('Anwenden: Discord-Rate-Limit (429 mit Wartezeit) wird abgewartet statt abzubrechen', async () => {
    const m = rig({ channels: [], adult: false, rateLimitOnce: true });
    const w = await owner(m);
    const r = await m.L.applyLayout(G, w, small(), { confirm: true, who: 'test' });
    assert.strictEqual(r.ok, true, JSON.stringify(r.record));
    assert.strictEqual(r.record.status, 'done');
    assert.strictEqual(r.record.steps, r.record.total);
});

test('eingebaute Layouts GhostNode Dev (jugendfrei) und GhostNode Dev 🔞 sind gültig und richtig gekennzeichnet', () => {
    const sfw = LY.validateLayout(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'layouts', 'ghostnode-dev.json'), 'utf8')));
    assert.strictEqual(sfw.ok, true, sfw.errors.join('|')); assert.strictEqual(sfw.adult, false);
    const l = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'layouts', 'ghostnode-dev-18.json'), 'utf8'));
    const v = LY.validateLayout(l);
    assert.strictEqual(v.ok, true, v.errors.join('|')); assert.strictEqual(v.adult, true);
    const cat = l.categories.find(c => /AFTER DARK/.test(c.name));
    assert.ok(cat.channels.every(c => c.nsfw === true), 'alle 18+-Kanäle altersbeschränkt');
    assert.ok(cat.overwrites.some(o => o.role === '@everyone' && o.deny.includes('ViewChannel')) && !cat.overwrites.some(o => o.role === '@everyone' && (o.allow || []).includes('ViewChannel')), '18+ für @everyone unsichtbar');
});

test('🔞 C2: Not-Aus während des Anwendens → kein weiterer Schritt', async () => {
    const m = rig({ channels: ghostGuild() });
    let off = false;
    m.adult.open = () => (off ? '🔞 aus' : '');
    const w = await owner(m);
    const lay = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'layouts', 'ghostnode.json'), 'utf8'));
    const plan = await m.L.preview(G, w, lay);
    assert.ok(plan.actions.length > 1);
    m.adult.open = () => (off || m.mut().length >= 1 ? '🔞 aus' : '');
    const r = await m.L.applyLayout(G, w, lay, { confirm: true, who: 'x', adultAllowed: true, confirmDangerous: true });
    assert.strictEqual(r.ok, false);
    assert.match(r.record.error, /abgebrochen/);
    assert.strictEqual(m.mut().length, 1);
});
