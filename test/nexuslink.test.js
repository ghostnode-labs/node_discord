'use strict';
/* 2.14 Discord ↔ Nexus (nexuslink.js): Supporter-Rolle, DC × VRChat Sync, /welt, /wer-online, /melden, Warnliste beim Beitritt – nur Nachbauten */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const NL = require('../nexuslink');

const B = n => String(1n << BigInt(n));
const G = '100000000000000001', BOT = '100000000000000009', MODCH = '100000000000000077';
const U1 = '200000000000000001', U2 = '200000000000000002', U3 = '200000000000000003', U4 = '200000000000000004';
const R_MEM = '300000000000000001', R_EVT = '300000000000000002', R_ADMIN = '300000000000000003', R_18 = '300000000000000004', R_SUP = '300000000000000005', R_SRC = '300000000000000006', R_TOP = '300000000000000007';
const V_EVT = 'grol_00000000-aaaa-bbbb-cccc-000000000001', V_SRC = 'grol_00000000-aaaa-bbbb-cccc-000000000002';

function setup(o = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnnl-'));
    const store = new Store(dir);
    store.get(G).meta.name = 'Test';
    store.get(G).cfg.modlog_channel = MODCH;
    const roles = new Map([[G, { id: G, name: '@everyone', position: 0, permissions: '0' }],
        [R_MEM, { id: R_MEM, name: 'Gruppenmitglied', position: 2, permissions: '0' }], [R_EVT, { id: R_EVT, name: 'Event-Team', position: 3, permissions: '0' }],
        [R_ADMIN, { id: R_ADMIN, name: 'Admin', position: 4, permissions: B(3) }], [R_18, { id: R_18, name: '🔞 Lounge', position: 2, permissions: '0' }],
        [R_SUP, { id: R_SUP, name: 'Supporter', position: 2, permissions: '0' }], [R_SRC, { id: R_SRC, name: 'Mods', position: 5, permissions: B(2) }],
        [R_TOP, { id: R_TOP, name: 'Ganz oben', position: 20, permissions: '0' }]]);
    const members = Object.assign({ [U1]: { user: { id: U1, username: 'eins' }, roles: [] }, [U2]: { user: { id: U2, username: 'zwei' }, roles: [R_MEM, R_EVT] },
        [U3]: { user: { id: U3, username: 'drei' }, roles: [R_SRC] } }, o.members || {});
    const calls = [];
    const rest = async (method, route, body) => {
        calls.push([method, route, body]);
        let m;
        if (method === 'GET' && /^\/guilds\/\d+\/members\?limit=1000&after=/.test(route)) {
            if (o.noList) throw Object.assign(new Error('HTTP 403'), { status: 403 });
            const after = route.split('after=')[1];
            return after === '0' ? Object.values(members).map(x => JSON.parse(JSON.stringify(x))).concat([{ user: { id: BOT, bot: true }, roles: [] }]) : [];
        }
        if (method === 'GET' && (m = /^\/guilds\/\d+\/members\/(\d+)$/.exec(route))) { if (!members[m[1]]) throw Object.assign(new Error('Discord GET: HTTP 404'), { status: 404 }); return JSON.parse(JSON.stringify(members[m[1]])); }
        if ((m = /^\/guilds\/\d+\/members\/(\d+)\/roles\/(\d+)$/.exec(route))) {
            if (o.rate && method === 'PUT') throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: 120 });
            const r = members[m[1]].roles; if (method === 'PUT') { if (!r.includes(m[2])) r.push(m[2]); } else members[m[1]].roles = r.filter(x => x !== m[2]); return null;
        }
        if (method === 'POST' && /\/channels\/\d+\/messages$/.test(route)) return { id: '1' };
        throw new Error('unerwartet ' + method + ' ' + route);
    };
    const S = { state: null, calls: [], sup: {}, allowed: true, warn: [], online: [], world: { items: [] }, fail: false };
    const site = { call: async (a, d) => {
        S.calls.push([a, d]);
        if (S.fail) throw new Error('Webseite nicht erreichbar.');
        if (a === 'dcsync.state') { if (!S.state || S.state.paused) return S.state; const ids = new Set(d.ids || []); return Object.assign({}, S.state, { members: S.state.members.filter(m => ids.has(m.d)) }); }
        if (a === 'dcsync.report') return { ok: true, queued: 1 };
        if (a === 'dcsync.dry') return { ok: true, write: true, vrchat: [{ d: U1, role: V_EVT, role_name: 'Event-Team', op: 'add' }] };
        if (a === 'dcsync.save') return { ok: true, msg: 'Gespeichert.' };
        if (a === 'dcsync.off') return { ok: true, msg: 'Aus.' };
        if (a === 'dcsync.get') return { can: true, link: S.link || null };
        if (a === 'dc_members') return S.allowed ? { allowed: true, members: (d.ids || []).map(id => ({ d: id, sup: S.sup[id] === true })) } : { allowed: false, members: [] };
        if (a === 'dc_warn') return { hits: S.warn };
        if (a === 'dc_online') return { online: S.online };
        if (a === 'svc_world') return S.world;
        throw new Error('unbekannt ' + a);
    } };
    const roleGuard = { guild: async () => ({ roles, owner_id: '1' }), botTop: async () => 10 };
    const adult = { cfg: () => ({ role: R_18, pings: [] }) };
    let t = 1000000;
    const nl = NL.create({ rest, log: () => {}, store, site: o.noSite ? null : site, roleGuard, adult, botId: () => BOT, now: () => t });
    return { nl, store, calls, S, members, roles, adv: ms => { t += ms; return t; }, now: () => t };
}
const conf = (map, extra = {}) => Object.assign({ member_role: R_MEM, map, notify: true }, extra);

test('Plan: VRChat → Discord, nur bekannte Stände, entfernt nur selbst Vergebenes, Meldung für Discord → VRChat', () => {
    const { nl } = setup();
    const mem = new Map([[U1, { roles: [] }], [U2, { roles: [R_MEM, R_EVT] }], [U3, { roles: [R_SRC] }]]);
    const st = { conf: conf([{ vrc: V_EVT, dc: R_EVT, dir: 'both' }, { vrc: V_SRC, dc: R_SRC, dir: 'd2v' }]),
        members: [{ d: U1, in: true, roles: [V_EVT] }, { d: U2, in: false, roles: [] }, { d: U3, in: null, roles: [] }, { d: U4, in: true, roles: [] }] };
    const p = nl.plan(st, mem, { [U2]: { [R_MEM]: 1 } });
    assert.deepStrictEqual(p.add.sort(), [[U1, R_EVT], [U1, R_MEM]].sort());
    assert.deepStrictEqual(p.remove, [[U2, R_MEM]], 'nur die vom Abgleich vergebene Rolle; R_EVT war von Hand');
    assert.ok(!p.add.some(a => a[0] === U3) && !p.remove.some(a => a[0] === U3), 'Stand unbekannt → nichts');
    assert.ok(!p.add.some(a => a[0] === U4), 'nicht auf dem Server → nichts');
    assert.deepStrictEqual(p.held, { [U1]: [], [U2]: [R_EVT], [U3]: [R_SRC] }, 'nur abgebildete Rollen für Discord → VRChat');
    const p2 = nl.plan({ conf: conf([{ vrc: V_EVT, dc: R_EVT, dir: 'd2v' }]), members: [{ d: U1, in: true, roles: [V_EVT] }] }, mem, {});
    assert.deepStrictEqual(p2.add, [[U1, R_MEM]], 'reine Discord → VRChat-Zeile vergibt auf Discord nichts');
});

test('Rollen-Schutz des Abgleichs: nie gefährlich (auch nicht mit Inhaber-Freigabe), nie 18+, nicht über der Bot-Rolle', async () => {
    const { nl, roles } = setup();
    assert.strictEqual(await nl.grantProblem(G, R_EVT), '');
    assert.match(await nl.grantProblem(G, R_ADMIN), /Verwaltungs/);
    assert.match(await nl.grantProblem(G, R_18), /18\+/);
    roles.set('300000000000000099', { id: '300000000000000099', name: 'NSFW Ping', position: 1, permissions: '0' });
    assert.match(await nl.grantProblem(G, '300000000000000099'), /18\+/, '18+ am Namen erkannt');
    assert.match(await nl.grantProblem(G, R_TOP), /Bot-Rolle/);
    assert.match(await nl.grantProblem(G, G), /nicht/, '@everyone');
});

test('Abgleich läuft: vergibt, meldet, protokolliert, Mod-Kanal; Pause/Webseite weg → nichts', async () => {
    const { nl, store, calls, S, members, adv } = setup();
    nl.cfg(G).vs.linked = true;
    S.state = { ok: true, write: true, conf: conf([{ vrc: V_EVT, dc: R_EVT, dir: 'both' }, { vrc: V_SRC, dc: R_ADMIN, dir: 'v2d' }]), members: [{ d: U1, in: true, roles: [V_EVT, V_SRC] }, { d: U2, in: false, roles: [] }] };
    await nl.tick(adv(1));
    assert.ok(members[U1].roles.includes(R_MEM) && members[U1].roles.includes(R_EVT), 'Rollen vergeben');
    assert.ok(!members[U1].roles.includes(R_ADMIN), 'gefährliche Rolle nie – auch wenn sie in der Zuordnung stünde');
    assert.ok(members[U2].roles.includes(R_MEM), 'von Hand vergebene Rolle bleibt, obwohl nicht in der Gruppe');
    const rep = S.calls.find(c => c[0] === 'dcsync.report');
    assert.ok(rep && rep[1].held[U1] && rep[1].guild === G, 'Discord-Rollen an die Webseite gemeldet');
    assert.ok(calls.some(c => c[0] === 'POST' && c[1].includes(MODCH) && /Discord × VRChat/.test(c[2].embeds[0].title)), 'Mod-Kanal bekommt die Änderungen');
    assert.ok(calls.every(c => !/bans|\/members\/\d+$/.test(c[1]) || c[0] === 'GET'), 'nie Kicken oder Bannen');
    assert.ok(nl.cfg(G).vs.log.some(l => /vergeben/.test(l.what)) && nl.cfg(G).vs.log.some(l => /nicht vergeben/.test(l.what)), 'Protokoll inkl. verweigerter Rolle');
    // Person verlässt die Gruppe → nur die vergebenen Rollen weg
    S.state.members = [{ d: U1, in: false, roles: [] }, { d: U2, in: false, roles: [] }];
    nl._test.reset();
    await nl.tick(adv(4 * 60000));
    assert.ok(!members[U1].roles.includes(R_MEM) && !members[U1].roles.includes(R_EVT), 'beim Verlassen entfernt');
    // Pause (Not-Aus der Webseite) → keine Änderung
    members[U1].roles = [];
    S.state = { paused: 'Not-Aus (Panik) der Webseite ist an' };
    const n0 = calls.length, writes = () => calls.slice(n0).filter(c => c[0] !== 'GET').length;
    await nl.tick(adv(4 * 60000));
    assert.strictEqual(writes(), 0, 'pausiert: keine Änderung auf Discord');
    assert.match(nl.cfg(G).vs.last_err, /Not-Aus/);
    S.fail = true;
    await nl.tick(adv(4 * 60000));
    assert.strictEqual(writes(), 0, 'Webseite weg: nichts ändern');
    // Person schaltet ab (nicht mehr im Stand) → Vermerke vergessen, nichts entfernen
    S.fail = false;
    nl.cfg(G).vs.granted = { [U2]: { [R_EVT]: 1 } };
    S.state = { ok: true, write: false, conf: conf([]), members: [] };
    await nl.tick(adv(4 * 60000));
    assert.deepStrictEqual(nl.cfg(G).vs.granted, {}, 'Vermerke vergessen');
    assert.ok(members[U2].roles.includes(R_EVT), '… und nichts entfernt');
    assert.ok(store.get(G).nexus);
});

test('Abgleich: höchstens 10 Änderungen je Lauf, Discord-Bremse (429) → Pause', async () => {
    const many = {}; const list = [];
    for (let i = 10; i < 25; i++) { const id = '2000000000000000' + i; many[id] = { user: { id }, roles: [] }; list.push({ d: id, in: true, roles: [] }); }
    const { nl, calls, S, adv } = setup({ members: many });
    nl.cfg(G).vs.linked = true;
    S.state = { ok: true, write: false, conf: conf([]), members: list };
    await nl.tick(adv(1));
    assert.strictEqual(calls.filter(c => c[0] === 'PUT').length, 10);
    const r = setup({ members: many, rate: true });
    r.nl.cfg(G).vs.linked = true; r.S.state = S.state;
    await r.nl.tick(r.adv(1));
    assert.strictEqual(r.calls.filter(c => c[0] === 'PUT').length, 1, 'nach 429 sofort aufhören');
    assert.ok(r.nl.cfg(G).vs.backoff > r.now());
});

test('Supporter-Rolle: nur mit Einwilligung/Allowlist (Webseite), nimmt nur bei bestätigtem „nein“ und nur selbst Vergebenes', async () => {
    const { nl, S, members, adv, calls } = setup();
    nl.cfg(G).supporter_role = R_SUP;
    S.sup = { [U1]: true };
    members[U2].roles.push(R_SUP);   // von Hand
    await nl.tick(adv(1));
    assert.ok(members[U1].roles.includes(R_SUP), 'Supporter mit Einwilligung bekommt die Rolle');
    assert.ok(members[U2].roles.includes(R_SUP), 'von Hand vergebene Rolle bleibt (auch bei sup:false)');
    const dm = S.calls.find(c => c[0] === 'dc_members');
    assert.strictEqual(dm[1].guild, G); assert.deepStrictEqual(dm[1].ids.sort(), [U1, U2, U3].sort(), 'nur IDs der Server-Mitglieder (ohne Bots) mitgeschickt');
    S.fail = true; S.sup = {};
    const n0 = calls.length;
    await nl.tick(adv(11 * 60000));
    assert.ok(members[U1].roles.includes(R_SUP) && calls.slice(n0).every(c => c[0] !== 'DELETE'), 'Webseite weg → nie entfernen');
    S.fail = false; S.allowed = false;
    await nl.tick(adv(11 * 60000));
    assert.ok(members[U1].roles.includes(R_SUP), 'Server nicht (mehr) auf der Allowlist → nichts ändern');
    S.allowed = true;
    await nl.tick(adv(11 * 60000));
    assert.ok(!members[U1].roles.includes(R_SUP), 'bestätigt kein Supporter / Einwilligung zurück → vom Bot vergebene Rolle weg');
    nl.cfg(G).supporter_role = R_ADMIN; S.sup = { [U1]: true }; nl.cfg(G).sup_at = 0;
    await nl.tick(adv(11 * 60000));
    assert.ok(!members[U1].roles.includes(R_ADMIN), 'gefährliche Rolle nie als Supporter-Rolle');
});

test('/melden, /welt, /wer-online, Warnliste beim Beitritt', async () => {
    const { nl, calls, S, store } = setup();
    const it = { guild_id: G, member: { user: { id: U1 } } };
    let r = await nl.H.melden(it, { nutzer: U2, grund: 'Spam @everyone', link: 'https://discord.com/channels/1/2/3' });
    assert.match(r.content, /Danke/); assert.strictEqual(r.flags, 64);
    const post = calls.find(c => c[0] === 'POST' && c[1].includes(MODCH));
    assert.ok(post && /Meldung/.test(post[2].embeds[0].title) && !JSON.stringify(post[2]).includes('@everyone') && post[2].allowed_mentions.parse.length === 0, 'Mod-Kanal ohne Pings');
    assert.match((await nl.H.melden(it, { nutzer: U1, grund: 'x' })).content, /selbst/);
    await nl.H.melden(it, { nutzer: U2, grund: 'b' }); await nl.H.melden(it, { nutzer: U2, grund: 'c' });
    assert.match((await nl.H.melden(it, { nutzer: U2, grund: 'd' })).content, /warten/, 'Bremse 3 je 10 min');
    store.get(G).cfg.modlog_channel = '';
    assert.match((await nl.H.melden({ guild_id: G, member: { user: { id: U3 } } }, { nutzer: U2, grund: 'x' })).content, /kein Mod-Kanal/);
    store.get(G).cfg.modlog_channel = MODCH;

    S.world = { items: [{ id: 'wrld_1', name: 'Ghost Café', author: 'Ghosty', capacity: 32, thumb: 'https://x/y.png', url: 'https://vrchat.com/home/world/wrld_1' }] };
    r = await nl.H.welt(it, { welt: 'Ghost' });
    assert.strictEqual(S.calls.find(c => c[0] === 'svc_world')[1].guild, G, '/welt schickt den Server mit (Zähler je Server)');
    assert.strictEqual(r.embeds[0].title, '🌍 Ghost Café'); assert.strictEqual(r.embeds[0].url, 'https://vrchat.com/home/world/wrld_1');
    S.world = { items: [], notice: '🔞 ***' };
    assert.match((await nl.H.welt(it, { welt: 'x' })).content, /🔞/);

    S.online = [U2];
    r = await nl.H['wer-online'](it);
    assert.match(r.embeds[0].description, /zwei/); assert.doesNotMatch(r.embeds[0].description, /eins/);
    assert.deepStrictEqual(S.calls.find(c => c[0] === 'dc_online')[1].ids.sort(), [U1, U2, U3].sort(), 'nur Mitglieder dieses Servers werden gefragt');
    const nOn = S.calls.filter(c => c[0] === 'dc_online').length;
    await nl.H['wer-online'](it);
    assert.strictEqual(S.calls.filter(c => c[0] === 'dc_online').length, nOn, 'Abklingzeit je Server: keine neue Abfrage');

    const n0 = calls.length;
    await nl.onMemberAdd({ guild_id: G, user: { id: U3 } });
    assert.strictEqual(calls.length, n0, 'Warnlisten-Hinweis ist standardmäßig aus');
    nl.cfg(G).warn_join = true; store.save(G);
    S.warn = [{ d: U3, reason: 'Troll', icon: '🧌', count: 2 }];
    await nl.onMemberAdd({ guild_id: G, user: { id: U3 } });
    const w = calls.slice(n0).find(c => c[0] === 'POST');
    assert.ok(w && /Warnliste/.test(w[2].embeds[0].title) && /2 unabhängige/.test(w[2].embeds[0].description), 'Hinweis im Mod-Kanal');
    assert.strictEqual(S.calls.filter(c => c[0] === 'dc_warn').pop()[1].guild, G, 'Server wird mitgeschickt (Allowlist prüft die Webseite)');
    const nW = S.calls.filter(c => c[0] === 'dc_warn').length;
    await nl.onMemberAdd({ guild_id: G, user: { id: U3 } });
    assert.strictEqual(S.calls.filter(c => c[0] === 'dc_warn').length, nW, 'Abklingzeit je Server und Person');
    assert.ok(!calls.slice(n0).some(c => /bans|DELETE/.test(c[0] + c[1])), 'nur ein Hinweis – keine Aktion');
});

test('Dashboard: Rechte, Discord-Seite der Zuordnung, Probelauf', async () => {
    const { nl, S, roles } = setup();
    const bad = m => { throw Object.assign(new Error(m), { code: 400 }); };
    const P = { ROLES: 1n << 28n, GUILD: 1n << 5n };
    const need = (w, bits) => { if ((w.perm & bits) !== bits) bad('Dafür fehlt dir in Discord das Recht „Rollen verwalten“.'); };
    const A = nl.actions({ need, P, bad, str: (v, n) => String(v == null ? '' : v).trim().slice(0, n) });
    const w = { gid: G, uid: U1, owner: false, top: 8, perm: P.ROLES | P.GUILD, roles };
    await assert.rejects(A.vrcsync_save({ w: Object.assign({}, w, { perm: P.GUILD }), b: { conf: conf([]) }, who: 'x' }), /Rollen verwalten/);
    await assert.rejects(A.vrcsync_save({ w, b: { conf: conf([{ vrc: V_EVT, dc: R_ADMIN, dir: 'v2d' }]) }, who: 'x' }), /Verwaltungs/);
    await assert.rejects(A.vrcsync_save({ w, b: { conf: conf([{ vrc: V_EVT, dc: R_18, dir: 'd2v' }]) }, who: 'x' }), /18\+/, '18+ auch nicht als Quelle');
    await assert.rejects(A.vrcsync_save({ w, b: { conf: conf([], { member_role: R_ADMIN }) }, who: 'x' }), /Verwaltungs/);
    const ok = await A.vrcsync_save({ w, b: { conf: conf([{ vrc: V_SRC, dc: R_SRC, dir: 'd2v' }]) }, who: 'x' });
    assert.strictEqual(ok.msg, 'Gespeichert.', 'gefährliche Discord-Rolle als reine Quelle (Discord → VRChat) erlaubt');
    const saved = S.calls.find(c => c[0] === 'dcsync.save');
    assert.strictEqual(saved[1].uid, U1); assert.strictEqual(saved[1].enabled, false);
    assert.ok(nl.cfg(G).vs.linked);
    S.state = { ok: true, write: true, conf: conf([{ vrc: V_EVT, dc: R_EVT, dir: 'both' }]), members: [{ d: U1, in: true, roles: [V_EVT] }, { d: U4, in: true, roles: [] }] };
    const d = await A.vrcsync_dry({ w });
    assert.strictEqual(d.linked, 1, 'nur Server-Mitglieder (U4 ist nicht auf dem Server)'); assert.strictEqual(d.here, 1);
    assert.deepStrictEqual(S.calls.filter(c => c[0] === 'dcsync.state').pop()[1].ids.sort(), [U1, U2, U3].sort());
    assert.deepStrictEqual(d.discord.map(x => x.role).sort(), ['Event-Team', 'Gruppenmitglied']);
    assert.strictEqual(d.vrchat[0].who, 'eins');
    assert.ok(S.calls.some(c => c[0] === 'dcsync.state' && c[1].dry === true) && S.calls.some(c => c[0] === 'dcsync.dry'), 'Probelauf fragt die Webseite (merkt sich dort den Probelauf)');
    await assert.rejects(A.nexus_cfg({ w, b: { supporter_role: R_ADMIN } }), /Verwaltungs/);
    await A.nexus_cfg({ w, b: { supporter_role: R_SUP, warn_join: true } });
    assert.strictEqual(nl.cfg(G).supporter_role, R_SUP); assert.strictEqual(nl.cfg(G).warn_join, true);
    roles.set('300000000000000088', { id: '300000000000000088', name: 'Ankündiger', position: 2, permissions: B(17) });
    roles.set('300000000000000089', { id: '300000000000000089', name: 'Prüfer', position: 2, permissions: B(7) });
    await assert.rejects(A.vrcsync_save({ w, b: { conf: conf([{ vrc: V_EVT, dc: '300000000000000088', dir: 'v2d' }]) }, who: 'x' }), /everyone/, '@everyone erwähnen gilt als gefährlich');
    assert.match(await nl.grantProblem(G, '300000000000000089'), /Audit/, 'Audit-Log ansehen gilt als gefährlich');
    S.link = { conf: conf([{ vrc: V_EVT, dc: R_ADMIN, dir: 'v2d' }]) };
    await assert.rejects(A.vrcsync_save({ w, b: { enabled: true }, who: 'x' }), /Verwaltungs/, 'Einschalten prüft die gespeicherte Zuordnung erneut');
    const nSave = S.calls.filter(c => c[0] === 'dcsync.save').length;
    await A.vrcsync_save({ w, b: { refresh_roles: true }, who: 'x' });
    const last = S.calls.filter(c => c[0] === 'dcsync.save');
    assert.strictEqual(last.length, nSave + 1); assert.ok(!('enabled' in last[last.length - 1][1]), '„Rollen neu laden“ schickt keinen Schalter mit');
    const off = await A.vrcsync_off({ w, who: 'x' });
    assert.strictEqual(off.msg, 'Aus.'); assert.strictEqual(nl.cfg(G).vs.linked, false);
});

test('Befehle registriert, 18+ nie in diesem Modul', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'nexuslink.js'), 'utf8');
    assert.deepStrictEqual(NL.COMMANDS.map(c => c.name), ['welt', 'wer-online', 'melden']);
    assert.ok(!/verify18|nsfw_state|grant\(/.test(src), 'kein eigenes 18+-Tor – nur adult.js');
    const bot = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
    assert.ok(/require\('\.\/nexuslink'\)/.test(bot) && /NL\.onMemberAdd/.test(bot) && /NL\.tick/.test(bot));
});

test('Supporter-Bereich: Rolle ohne Rechte und Kanal nur für Supporter; Vorhandenes bleibt, kein Doppeltes, nur mit Freigabe', async () => {
    const x = setup(), { nl, S, roles } = x; const chans = [], posts = []; let kaputt = false, kp = (1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 28n);
    const NEU_R = '300000000000000055', NEU_C = '400000000000000055';
    const P = { ROLES: 1n << 28n, CHANNELS: 1n << 4n };
    const rest = async (m, route, body) => {
        posts.push([route, body]); nl2.cfg(G); await A.nexus({ w }); await nl2.tick(Date.now()).catch(() => {});   // Dashboard neu geladen + Minutenlauf mittendrin
        if (route.endsWith('/roles')) { const r = Object.assign({ id: NEU_R, position: 1 }, body); roles.set(NEU_R, r); return r; }
        if (m === 'PUT') return null;
        if (kaputt) throw new Error('HTTP 500');
        const c = Object.assign({ id: NEU_C }, body); chans.push(c); return c;
    };
    const nl2 = NL.create({ rest, log: () => {}, store: x.store, site: { call: async (a, d) => (S.calls.push([a, d]), S.allowed ? { allowed: true, members: [] } : { allowed: false }) }, roleGuard: { guild: async () => ({ roles }), botTop: async () => 10 }, adult: { cfg: () => ({ role: R_18, pings: [] }) }, botId: () => BOT });
    const hp = { P, bad: m => { throw new Error(m); }, str: (v, n) => String(v || '').slice(0, n), need: (w, bits) => { if ((w.perm & bits) !== bits) throw new Error('Recht fehlt'); }, channels: async () => { nl2.cfg(G); return chans; }, chPerm: async () => ({ perm: kp }) };
    const A = nl2.actions(hp), w = { gid: G, uid: U1, perm: P.ROLES | P.CHANNELS, owner: false, top: 9, roles }, los = () => A.nexus_sup_setup({ w, b: {}, who: 'x' });
    await assert.rejects(A.nexus_sup_setup({ w: Object.assign({}, w, { perm: P.ROLES }), b: {}, who: 'x' }), /Recht/);
    S.allowed = false; await assert.rejects(los(), /freigegeben/); S.allowed = true; assert.strictEqual(posts.length, 0);
    kaputt = true; await assert.rejects(los(), /500/); kaputt = false;
    assert.strictEqual(nl.cfg(G).supporter_role, NEU_R, 'Rolle gemerkt, obwohl der Kanal scheiterte');
    const [a, b2] = await Promise.allSettled([los(), los()]);
    assert.ok(a.status === 'fulfilled' && b2.status === 'rejected', 'Doppelklick');
    assert.strictEqual(posts.filter(p => p[0].endsWith('/roles')).length, 1);
    assert.strictEqual(posts[0][1].permissions, '0');
    const c = chans[0], ow = id => c.permission_overwrites.find(o => o.id === id);
    assert.ok(chans.length === 1 && ow(G).deny === String(1n << 10n) && (BigInt(ow(NEU_R).allow) & (1n << 10n)) && (BigInt(ow(BOT).allow) & (1n << 10n)) && c.permission_overwrites.length === 3);
    assert.match((await los()).msg, /schon eingerichtet/); assert.strictEqual(chans.length, 1);
    nl.cfg(G).supporter_role = R_SUP; const voll = kp, vorher = posts.length;
    for (const fehlt of [1n << 10n, 1n << 28n]) { kp = voll & ~fehlt; await assert.rejects(los(), /fehlen dir/, 'keine Umgehung der Kanalrechte'); } kp = voll;
    chans[0].nsfw = true; await assert.rejects(los(), /altersbeschränkt/); chans[0].nsfw = false; assert.strictEqual(posts.length, vorher);
    assert.match((await los()).msg, /Zugang/); assert.ok(posts[posts.length - 1][0] === '/channels/' + NEU_C + '/permissions/' + R_SUP && chans.length === 1, 'andere Rolle gewählt: bekommt Zugang');
    nl.cfg(G).supporter_role = R_ADMIN; await assert.rejects(los(), /Verwaltungs/); nl.cfg(G).supporter_role = R_TOP; await assert.rejects(los(), /Bot-Rolle/);
});
