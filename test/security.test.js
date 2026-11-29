'use strict';
/* 9.4 Sicherheit: Rollen-Schutz, Live-Rechte im Dashboard, sicherer Feed-Abruf – nur mit Nachbauten, nie gegen echte Server */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { EventEmitter } = require('events');
const { Store } = require('../store');
const { createDashboard } = require('../dashboard');
const features = require('../features');
const { problem, applyProblem, createRoleGuard } = require('../rolesafe');
const { isBlockedIp, safeFetch, checkUrl } = require('../netsafe');

const B = n => String(1n << BigInt(n));
const ADMIN = B(3), MANAGE_GUILD = B(5), MANAGE_ROLES = B(28), KICK = B(1);

test('Rollen-Schutz: Hierarchie (Person und Bot), Verwaltungsrechte nur mit Inhaber-Freigabe', () => {
    const role = (position, permissions = '0', extra = {}) => Object.assign({ id: 'r' + position, name: 'R' + position, position, permissions }, extra);
    const ok = o => problem(Object.assign({ gid: 'g', userTop: 5, owner: false, botTop: 10 }, o));
    assert.strictEqual(ok({ role: role(3) }), '');
    assert.match(ok({ role: role(5) }), /deiner höchsten Rolle/);
    assert.match(ok({ role: role(6) }), /deiner höchsten Rolle/);
    assert.match(ok({ role: role(3), botTop: 3 }), /Bots/);
    assert.match(ok({ role: role(3), botTop: -1 }), /Bots/, 'Bot-Rolle unbekannt → nichts erlauben');
    for (const p of [ADMIN, MANAGE_GUILD, MANAGE_ROLES, KICK]) assert.match(ok({ role: role(3, p) }), /Verwaltungs- oder Moderationsrechte/);
    assert.match(ok({ role: role(3, '0', { managed: true }) }), /Integration/);
    assert.match(ok({ role: { id: 'g', position: 0 } }), /nicht gefunden/, '@everyone');
    assert.strictEqual(ok({ role: role(8, ADMIN), owner: true }), '', 'Inhaber darf (unter der Bot-Rolle)');
    assert.match(ok({ role: role(12), owner: true }), /Bots/, 'auch der Inhaber nicht über die Bot-Rolle');
    // Vergeben
    const ap = o => applyProblem(Object.assign({ gid: 'g', botTop: 10, approved: {} }, o));
    assert.strictEqual(ap({ role: role(3) }), '');
    assert.match(ap({ role: role(3, ADMIN) }), /nicht \(mehr\) vom Server-Inhaber freigegeben/);
    assert.strictEqual(ap({ role: role(3, KICK), approved: { r3: KICK } }), '');
    assert.match(ap({ role: role(3, String((1n << 1n) | (1n << 3n))), approved: { r3: KICK } }), /freigegeben/, 'mehr Rechte als freigegeben');
    assert.match(ap({ role: undefined }), /nicht \(mehr\) vorhanden/);
    assert.match(ap({ role: role(11) }), /über der Bot-Rolle/);
});

/** Nachbau: Server G, Inhaber O, Verwalter M („Server verwalten“, Rolle Pos. 5), Bot (Pos. 8) */
function guildMock() {
    const G = '111111111111111111', O = '700000000000000000', M = '700000000000000002', BOT = '900000000000000001';
    const R = { mgr: '600000000000000005', low: '600000000000000001', adm: '600000000000000002', high: '600000000000000007', bot: '600000000000000008', top: '600000000000000009' };
    const roles = [{ id: G, name: '@everyone', position: 0, permissions: '0' }, { id: R.low, name: 'Neu', position: 1, permissions: '0' }, { id: R.adm, name: 'Admin-Rolle', position: 2, permissions: ADMIN },
        { id: R.mgr, name: 'Verwalter', position: 5, permissions: MANAGE_GUILD }, { id: R.high, name: 'Hoch', position: 7, permissions: '0' }, { id: R.bot, name: 'Bot', position: 8, permissions: ADMIN, managed: true },
        { id: R.top, name: 'Über Bot', position: 9, permissions: '0' }];
    const members = { [O]: [], [M]: [R.mgr], [BOT]: [R.bot] };
    const calls = [];
    const rest = async (m, route) => {
        calls.push({ m, route });
        if (route === '/users/@me') return { id: BOT };
        if (route.startsWith('/users/@me/guilds')) return route.includes('after=0') ? [{ id: G, name: 'Test' }] : [];
        if (route === '/guilds/' + G) return { id: G, name: 'Test', owner_id: O, roles };
        const x = /^\/guilds\/\d+\/members\/(\d+)$/.exec(route);
        if (x) { if (members[x[1]]) return { user: { id: x[1] }, roles: members[x[1]] }; throw new Error('Discord GET: HTTP 404'); }
        if (route.endsWith('/channels')) return [];
        if (route.endsWith('/roles')) return roles;
        return {};
    };
    return { G, O, M, BOT, R, roles, members, calls, rest };
}

test('Dashboard: Auto-Rollen/Level-Belohnungen mit Rollen-Schutz, Rechte live statt 7 Tage zwischengespeichert', async () => {
    const SECRET = 'q'.repeat(48);
    process.env.BOT_SSO_SECRET = SECRET;
    const w = guildMock();
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-sec-')));
    const dash = createDashboard({ CFG: { app: '123', api: 'https://discord.com/api/v10', nexus: 'https://site.example' }, rest: w.rest, store, log: () => {}, botGuilds: () => [w.G] });
    const srv = http.createServer((q, s) => dash.handle(q, s)); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + srv.address().port;
    const go = (p, o = {}) => fetch(base + p, Object.assign({ redirect: 'manual' }, o));
    const login = async uid => {
        const p = Buffer.from(JSON.stringify({ v: 1, d: uid, n: 'T', a: null, e: Math.floor(Date.now() / 1000) + 60, j: crypto.randomBytes(16).toString('hex') })).toString('base64url');
        const r = await go('/sso?t=' + p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('base64url'));
        const cookie = 'gnsid=' + /gnsid=([0-9a-f]+)/.exec(r.headers.get('set-cookie'))[1];
        const me = await (await go('/api/me', { headers: { cookie } })).json();
        const post = b => go('/api/guild/' + w.G + '/cfg', { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf': me.csrf }, body: JSON.stringify(b) });
        return { cookie, me, post };
    };
    try {
        const m = await login(w.M);
        assert.deepStrictEqual(m.me.guilds.map(g => g.id), [w.G]);
        const err = async b => { const r = await m.post(b); return [r.status, (await r.json()).error || '']; };
        let [st, e] = await err({ autoroles: [w.R.adm] });
        assert.strictEqual(st, 400); assert.match(e, /Verwaltungs- oder Moderationsrechte/, 'Admin-Rolle als Auto-Rolle');
        [st, e] = await err({ level_rewards: { 5: w.R.adm } }); assert.strictEqual(st, 400); assert.match(e, /Verwaltungs/, 'Admin-Rolle als Level-Belohnung');
        [st, e] = await err({ autoroles: [w.R.high] }); assert.strictEqual(st, 400); assert.match(e, /deiner höchsten Rolle/);
        [st] = await err({ autoroles: [w.R.low], level_rewards: { 3: w.R.low } }); assert.strictEqual(st, 200);
        assert.deepStrictEqual(store.get(w.G).cfg.autoroles, [w.R.low]);
        // Inhaber: Rolle über dem Bot nie, Admin-Rolle nur bewusst (Freigabe mit genau diesen Rechten)
        const o = await login(w.O);
        assert.match((await (await o.post({ autoroles: [w.R.top] })).json()).error, /Bots/);
        assert.strictEqual((await o.post({ autoroles: [w.R.low, w.R.adm] })).status, 200);
        assert.strictEqual(store.get(w.G).roleok[w.R.adm], ADMIN);
        // Verwalter speichert danach andere Einstellungen: vorhandene Rollen bleiben (keine Sperre für Bestehendes)
        assert.strictEqual((await m.post({ autoroles: [w.R.low, w.R.adm], levels: true })).status, 200);
        // Rechte entzogen → nächste Schreib-Aktion sofort abgelehnt (keine 7 Tage mehr)
        w.members[w.M] = [];
        let r = await m.post({ levels: false });
        assert.strictEqual(r.status, 403); assert.match((await r.json()).error, /kein „Server verwalten“/);
        assert.strictEqual((await go('/api/guild/' + w.G, { headers: { cookie: m.cookie } })).status, 403, 'Server aus der Sitzung entfernt');
        // Server-Liste der Sitzung wird nach spätestens 5 min neu geprüft
        w.members[w.M] = [w.R.mgr];
        const m2 = await login(w.M);
        w.members[w.M] = [];
        for (const s of dash.sessions.values()) s.checked = Date.now() - 6 * 60000;
        const me2 = await (await go('/api/me', { headers: { cookie: m2.cookie } })).json();
        assert.deepStrictEqual(me2.guilds, [], 'nach 5 min ohne Recht keine Server mehr');
        // Server-Aktionen (server.js) prüfen ebenfalls live – hier ohne server.js: 404, Zugriff selbst ist geprüft
        r = await go('/api/guild/' + w.G + '/s/info', { method: 'POST', headers: { cookie: m2.cookie, 'x-csrf': m2.me.csrf } });
        assert.strictEqual(r.status, 404);
    } finally { srv.close(); delete process.env.BOT_SSO_SECRET; }
});

test('Slash-Befehle und Vergabe: /einstellungen autorolle/belohnung und /rollenmenue mit Rollen-Schutz; Vergabe prüft erneut', async () => {
    const w = guildMock();
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-sec2-')));
    const puts = () => w.calls.filter(c => c.m === 'PUT');
    const RG = createRoleGuard({ rest: w.rest, botId: () => w.BOT });
    const F = features.create({ rest: w.rest, log: () => {}, store, roleGuard: RG });
    const it = (uid, roles) => ({ guild_id: w.G, channel_id: '500000000000000001', member: { user: { id: uid, username: 'x' }, permissions: ADMIN, roles } });
    let r = await F.H.einstellungen(it(w.M, [w.R.mgr]), { rolle: w.R.adm }, null, 'autorolle');
    assert.match(r.content, /⛔.*Verwaltungs/); assert.deepStrictEqual(store.get(w.G).cfg.autoroles, []);
    r = await F.H.einstellungen(it(w.M, [w.R.mgr]), { level: 2, rolle: w.R.high }, null, 'belohnung');
    assert.match(r.content, /⛔.*deiner höchsten Rolle/); assert.deepStrictEqual(store.get(w.G).cfg.level_rewards, {});
    r = await F.H.rollenmenue(it(w.M, [w.R.mgr]), { titel: 'x', rolle1: w.R.low, rolle2: w.R.adm }, { roles: {} });
    assert.match(r.content, /⛔/);
    r = await F.H.einstellungen(it(w.M, [w.R.mgr]), { rolle: w.R.low }, null, 'autorolle');
    assert.match(r.content, /✅/);
    // nicht freigegebene Admin-Rolle steht schon in der Liste (z. B. aus einer älteren Version)
    store.get(w.G).cfg.autoroles.push(w.R.adm);
    // Beitritt: harmlose Rolle wird vergeben, nicht freigegebene Admin-Rolle nicht
    w.calls.length = 0;
    await F.onMemberAdd({ guild_id: w.G, user: { id: '700000000000000077', username: 'Neu' } });
    assert.deepStrictEqual(puts().map(c => c.route.split('/').pop()), [w.R.low]);
    // Rolle bekommt nachträglich Kicken → wird nicht mehr vergeben
    w.roles.find(x => x.id === w.R.low).permissions = KICK; RG.clear();
    w.calls.length = 0;
    await F.onMemberAdd({ guild_id: w.G, user: { id: '700000000000000078', username: 'Neu2' } });
    assert.deepStrictEqual(puts(), []);
    // alter Rollenmenü-Knopf mit inzwischen gefährlicher Rolle
    r = await F.onComponent(Object.assign(it('700000000000000078', []), { data: { custom_id: 'gn:role:' + w.R.adm } }));
    assert.match(r.data.content, /vergibt der Bot nicht/); assert.deepStrictEqual(puts(), []);
});

test('Feed-Abruf: private/Loopback/Link-Local (IPv4+IPv6) gesperrt, DNS geprüft und gepinnt, Weiterleitungen einzeln geprüft', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
        '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::1', '2001:db8::1', 'ff02::1', 'kein-ip'])
        assert.strictEqual(isBlockedIp(ip), true, ip);
    for (const ip of ['93.184.216.34', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4001::200e', '::ffff:1.1.1.1'])
        assert.strictEqual(isBlockedIp(ip), false, ip);
    assert.throws(() => checkUrl('file:///etc/passwd'), /Nur http/);
    assert.throws(() => checkUrl('http://user:pw@example.com/'), /Zugangsdaten/);
    assert.throws(() => checkUrl('http://[::1]:8080/'), /internes/);
    assert.throws(() => checkUrl('http://localhost/'), /internes/);

    // Nachbau-Transport: ruft den lookup des Abrufs auf (wie Node), antwortet je Pfad
    const DNS = { 'pub.example': [{ address: '93.184.216.34', family: 4 }], 'rebind.example': [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }],
        'v6.example': [{ address: 'fd00::1', family: 6 }], 'intern.example': [{ address: '10.0.0.7', family: 4 }] };
    const resolver = (host, cb) => (DNS[host] ? cb(null, DNS[host]) : cb(new Error('ENOTFOUND')));
    const connected = [];
    const transport = { request(url, opts, cb) {
        const req = new EventEmitter();
        req.end = () => opts.lookup(url.hostname, {}, (err, addr) => {
            if (err) return req.emit('error', err);
            connected.push(addr);
            const res = new EventEmitter();
            if (url.pathname === '/weiter') { res.statusCode = 302; res.headers = { location: 'http://intern.example/geheim' }; }
            else if (url.pathname === '/weiter-ip') { res.statusCode = 301; res.headers = { location: 'http://169.254.169.254/latest/meta-data' }; }
            else { res.statusCode = 200; res.headers = {}; }
            cb(res); res.emit('data', Buffer.from('<rss></rss>')); res.emit('end');
        });
        req.destroy = e => req.emit('error', e);
        return req;
    } };
    const f = u => safeFetch(u, { resolver, transport });
    const ok = await f('https://pub.example/rss'); assert.strictEqual(ok.status, 200); assert.strictEqual(await ok.text(), '<rss></rss>');
    assert.deepStrictEqual(connected, ['93.184.216.34'], 'Verbindung zur geprüften Adresse');
    await assert.rejects(f('https://rebind.example/'), e => e.blocked === true, 'eine private Adresse unter mehreren reicht');
    await assert.rejects(f('https://v6.example/'), e => e.blocked === true, 'AAAA geprüft');
    await assert.rejects(f('https://intern.example/'), e => e.blocked === true);
    await assert.rejects(f('https://pub.example/weiter'), e => e.blocked === true, 'Weiterleitung auf internen Host');
    await assert.rejects(f('https://pub.example/weiter-ip'), e => e.blocked === true, 'Weiterleitung auf Metadaten-IP');
    await assert.rejects(f('http://127.0.0.1/'), e => e.blocked === true, 'IP-Literal ohne DNS');
});
