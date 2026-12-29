'use strict';
/* 2.8 „ein Bot“: Funktionen des früheren Website-Bots + 🔞-Tor – nur mit nachgebauter Discord-API und nachgebauter Webseite */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { Store } = require('../store');
const server = require('../server');
const { P } = server;
const adultMod = require('../adult');
const website = require('../website');
const { createSiteListener } = require('../siteapi');

const G = '111111111111111111', OWNER = '700000000000000000', MGR = '700000000000000002', V18 = '700000000000000005', U2 = '700000000000000006';
const R_MGR = '600000000000000002', R_18 = '600000000000000018', R_PING = '600000000000000019', R_A = '600000000000000021', R_B = '600000000000000022', R_TOP = '600000000000000099', R_BOT = '600000000000000098';
const C_SFW = '500000000000000001', C_NSFW = '500000000000000002', C_PRIV = '500000000000000003', C_MOD = '500000000000000004';
const perm = (...b) => String(b.reduce((a, x) => a | x, 0n));

function world(opts = {}) {
    const calls = [], posted = [], w0 = {};
    const site = Object.assign({ on: true, verified: new Set([V18]), n18: true, imgs: 0 }, opts.site || {});
    const roles = [{ id: G, name: '@everyone', permissions: perm(P.VIEW, P.SEND), position: 0 }, { id: R_A, name: 'A', permissions: '0', position: 1 }, { id: R_B, name: 'B', permissions: '0', position: 2 },
        { id: R_18, name: '18+', permissions: '0', position: 3 }, { id: R_PING, name: 'Ping', permissions: '0', position: 3 },
        { id: R_MGR, name: 'Verwalter', permissions: perm(P.GUILD, P.ROLES, P.MESSAGES, P.EVENTS, P.EMBED), position: 5 }, { id: R_TOP, name: 'Chef', permissions: '0', position: 9 }, { id: R_BOT, name: 'GhostNode', permissions: '8', position: 20, managed: true }];
    const members = { [OWNER]: [], [MGR]: [R_MGR], [V18]: [], [U2]: [], BOT: [R_BOT] };
    const channels = [{ id: C_SFW, name: 'allgemein', type: 0, position: 1, nsfw: false, permission_overwrites: [] }, { id: C_NSFW, name: 'nsfw', type: 0, position: 2, nsfw: true, permission_overwrites: [] },
        { id: C_PRIV, name: 'nsfw-privat', type: 0, position: 3, nsfw: true, permission_overwrites: [{ id: G, type: 0, allow: '0', deny: perm(P.VIEW) }, { id: R_MGR, type: 0, allow: perm(P.VIEW), deny: '0' }] },
        { id: C_MOD, name: 'team', type: 0, position: 4, nsfw: false, permission_overwrites: [] }];
    let mid = 900000000000000000n;
    const rest = async (m, route, body) => {
        calls.push({ m, route, body });
        if (w0.fail) w0.fail(m, route);
        if (w0.stall) await w0.stall(m, route);
        const r = route.split('?')[0];
        if (r === '/guilds/' + G) return { id: G, name: 'Test', owner_id: OWNER, roles };
        let x = /^\/guilds\/\d+\/members\/(\w+)$/.exec(r);
        if (x && m === 'GET') return members[x[1]] ? { user: { id: x[1] }, roles: members[x[1]] } : Promise.reject(new Error('Discord GET x: HTTP 404 – Unknown Member'));
        if (r === '/guilds/' + G + '/channels') return channels;
        if (r === '/guilds/' + G + '/roles') return roles;
        x = /^\/channels\/(\d+)$/.exec(r); if (x && m === 'GET') return channels.find(c => c.id === x[1]) || Promise.reject(new Error('404'));
        if (/^\/channels\/\d+\/messages$/.test(r) && m === 'POST') { const id = String(mid++); posted.push({ channel: r.split('/')[2], body, id }); return { id }; }
        return {};
    };
    const siteApi = { call: async (a, d) => {
        calls.push({ site: a, d });
        if (w0.hook) await w0.hook(a);
        if (a === 'nsfw_state') return { on: site.on };
        if (a === 'verify18') return { verified: (d.ids || []).filter(i => site.verified.has(String(i))) };
        if (a === 'nsfw_check') return { ok: site.n18 };
        if (a === 'img_random') { site.imgs++; if (d.rating !== 'safe' && !site.on) throw new Error('aus'); return { key: 'k' + site.imgs, payload: { embeds: [{ title: 'Bild ' + d.rating }], components: [{ type: 1, components: [{ type: 2, style: 5, url: 'https://x.example', label: 'Quelle' }, { type: 2, style: 1, custom_id: d.more || 'x', label: 'Noch eins' }, { type: 2, style: 1, custom_id: 'evil', label: 'x' }] }] } }; }
        if (a === 'img_tags') return { tags: [{ tag: 'fox', count: 3 }] };
        if (a === 'svc_countdowns') return { items: [{ title: 'Con', icon: '🎪', ts: 2000000000 }] };
        throw new Error('unbekannt ' + a);
    } };
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-one-')));
    store.get(G).meta.name = 'Test';
    const S = server.create({ rest, store, log: () => {}, site: siteApi, roleGuard: require('../rolesafe').createRoleGuard({ rest, botId: () => 'BOT' }) });
    let W = null;
    const A = adultMod.create({ rest, log: () => {}, store, site: siteApi, botId: () => 'BOT', onPanic: gid => W.pauseAdult(gid) });
    W = website.create({ rest, log: () => {}, store, site: siteApi, adult: A, botId: () => opts.botId || 'BOT', commandNames: () => ['umfrage', 'wuerfel', 'hilfe', ...website.COMMANDS.map(c => c.name)], registerGuild: async () => {} });
    S.extend(W.actions(S.helpers)); S.extend(A.actions(S.helpers));
    const sess = (uid, n18) => ({ user: { id: uid, name: 'Tester' }, via: 'ghostnode', site: n18 ? ['discord.manage', 'nsfw18'] : ['discord.manage'] });
    const it = (uid, ch, name, options = [], extra = {}) => Object.assign({ id: 'I', token: 'T', type: 2, guild_id: G, channel_id: ch, channel: channels.find(c => c.id === ch), member: { user: { id: uid, username: 'u' + uid.slice(-2) }, roles: members[uid] || [], permissions: '0' }, data: { name, options } }, extra);
    return { set hook(f) { w0.hook = f; }, set fail(f) { w0.fail = f; }, set stall(f) { w0.stall = f; }, calls, posted, site, store, S, A, W, rest, sess, it, members, channels, roles };
}

test('Signierte Gegenrichtung Webseite → Bot: Signatur, Zeitstempel, Einmal-Nummer', async () => {
    const secret = 's'.repeat(48), seen = [];
    const L = createSiteListener({ secret, handle: async (a, b) => { seen.push(a); return { ok: true, a }; } });
    const key = crypto.createHmac('sha256', secret).update('siteapi-v1').digest();
    const mk = (a, extra = {}) => { const raw = JSON.stringify(Object.assign({ a, ts: Math.floor(Date.now() / 1000), n: crypto.randomBytes(16).toString('hex') }, extra)); return [raw, crypto.createHmac('sha256', key).update(raw).digest('base64url')]; };
    const [raw, sig] = mk('status');
    assert.deepStrictEqual(await L.serve(raw, sig), [200, { ok: true, a: 'status' }]);
    assert.strictEqual((await L.serve(raw, sig))[0], 403, 'Wiederholung abgelehnt');
    const [r2] = mk('status'); assert.strictEqual((await L.serve(r2, crypto.createHmac('sha256', secret).update(r2).digest('base64url')))[0], 403, 'SSO-Schlüssel direkt taugt nicht');
    const [r3, s3] = mk('status', { ts: 1 }); assert.strictEqual((await L.serve(r3, s3))[0], 403, 'abgelaufen');
    assert.strictEqual(createSiteListener({ secret: 'kurz', handle: () => {} }), null);
    assert.deepStrictEqual(seen, ['status']);
});

test('🔞-Tor: Standard aus, Kanal, Verified 18+, Not-Aus der Webseite, Ampel rot und Safeword', async () => {
    const w = world();
    // Standard: auf dem Server aus
    assert.match(await w.A.check(G, { channel: C_NSFW, user: V18 }), /aus/);
    w.A.cfg(G).on = true; w.A.cfg(G).role = R_18;
    assert.strictEqual(await w.A.check(G, { channel: C_NSFW, user: V18 }), '', 'alles erfüllt');
    assert.match(await w.A.check(G, { channel: C_SFW, user: V18 }), /altersbeschränkten/, 'Kanal ohne nsfw abgelehnt');
    assert.match(await w.A.check(G, { channel: C_NSFW, user: U2 }), /Verified 18\+/, 'ohne Verified 18+ abgelehnt');
    // Ampel rot pausiert
    let r = await w.A.H.ampel(w.it(V18, C_NSFW, 'ampel'), { farbe: 'rot' });
    assert.match(r.content, /rot/);
    assert.match(await w.A.check(G, { channel: C_NSFW, user: V18 }), /rot/);
    r = await w.A.H.ampel(w.it(V18, C_NSFW, 'ampel'), { farbe: 'gruen' });
    assert.match(r.content, /Grün/); assert.strictEqual(await w.A.check(G, { channel: C_NSFW, user: V18 }), '');
    // Safeword (auch in normalen Kanälen) pausiert, benachrichtigt still das Team, Grund nie öffentlich
    w.A.cfg(G).modch = C_MOD;
    r = await w.A.H.safeword(w.it(V18, C_SFW, 'safeword'), { hinweis: 'geheim' });
    assert.strictEqual(r.flags, 64);
    const note = w.posted.find(p => p.channel === C_MOD); assert.ok(note && /Safeword/.test(note.body.content));
    assert.ok(!w.posted.some(p => p.channel !== C_MOD && /geheim/.test(JSON.stringify(p.body))), 'Hinweis nur im Team-Kanal');
    assert.match(await w.A.check(G, { channel: C_NSFW, user: V18 }), /Safeword/);
    w.A.cfg(G).safe = {};
    // Not-Aus der Webseite
    w.site.on = false; w.A._test.reset();
    assert.match(await w.A.check(G, { channel: C_NSFW, user: V18 }), /Webseite/);
    // Webseite nicht erreichbar → aus (im Zweifel nichts 18+)
    const off = adultMod.create({ rest: w.rest, log: () => {}, store: w.store, site: { call: async () => { throw new Error('weg'); } } });
    assert.match(await off.check(G, { channel: C_NSFW, user: V18 }), /nicht erreichbar/);
    const none = adultMod.create({ rest: w.rest, log: () => {}, store: w.store, site: null });
    assert.match(await none.check(G, {}), /Keine Verbindung/);
});

test('18+-Rolle: /verifizieren nur mit Verified 18+, Entzug beim Neu-Prüfen und beim Not-Aus', async () => {
    const w = world();
    let r = await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    assert.match(r.content, /aus/, 'Standard aus');
    w.A.cfg(G).on = true; w.A.cfg(G).role = R_18;
    r = await w.A.H.verifizieren(w.it(U2, C_SFW, 'verifizieren'));
    assert.match(r.content, /Nicht freigegeben/); assert.ok(!w.calls.some(c => c.m === 'PUT' && c.route.endsWith('/roles/' + R_18)), 'ohne Verifizierung keine Rolle');
    r = await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    assert.match(r.content, /Verifiziert/); assert.ok(w.calls.some(c => c.m === 'PUT' && c.route === '/guilds/' + G + '/members/' + V18 + '/roles/' + R_18));
    // Verifizierung widerrufen → beim Neu-Prüfen wird die Rolle entfernt
    w.site.verified.delete(V18); w.A.cfg(G).checked = 0;
    await w.A.tick();
    assert.ok(w.calls.some(c => c.m === 'DELETE' && c.route === '/guilds/' + G + '/members/' + V18 + '/roles/' + R_18), 'Rolle entzogen');
    assert.deepStrictEqual(Object.keys(w.A.cfg(G).granted), []);
    // Not-Aus der Webseite entfernt alle vergebenen Rollen
    w.site.verified.add(V18); w.A._test.reset();
    await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    assert.strictEqual(Object.keys(w.A.cfg(G).granted).length, 1);
    w.calls.length = 0;
    await w.W.siteHandle('nsfw_off', {});
    assert.ok(w.calls.some(c => c.m === 'DELETE' && c.route.endsWith('/roles/' + R_18)));
    assert.match(await w.A.check(G, {}), /Webseite/);
});

test('Grenzen-Karte: nur die eigene Person ändert/löscht; Ansicht nur verifiziert, öffentlich nur im 18+-Kanal', async () => {
    const w = world(); w.site.verified.add(U2);
    w.A.cfg(G).on = true;
    await w.A.H.grenzen(w.it(V18, C_SFW, 'grenzen'), { text: 'Meine Karte' }, null, 'setzen');
    await w.A.H.grenzen(w.it(U2, C_SFW, 'grenzen'), { text: 'Fremd' }, null, 'setzen');
    assert.strictEqual(w.A.cfg(G).cards[V18].text, 'Meine Karte', 'U2 schreibt nur die eigene Karte');
    await w.A.H.grenzen(w.it(U2, C_SFW, 'grenzen'), {}, null, 'loeschen');
    assert.ok(w.A.cfg(G).cards[V18], 'fremde Karte bleibt');
    assert.ok(!w.A.cfg(G).cards[U2]);
    let r = await w.A.H.grenzen(w.it(U2, C_SFW, 'grenzen'), { nutzer: V18, oeffentlich: true }, null, 'anzeigen');
    assert.match(r.content, /altersbeschränkten/, 'öffentlich nicht im normalen Kanal');
    r = await w.A.H.grenzen(w.it(U2, C_SFW, 'grenzen'), { nutzer: V18 }, null, 'anzeigen');
    assert.strictEqual(r.flags, 64); assert.strictEqual(r.embeds[0].description, 'Meine Karte');
    w.site.verified.delete(U2); w.A._test.reset();
    r = await w.A.H.grenzen(w.it(U2, C_NSFW, 'grenzen'), { nutzer: V18 }, null, 'anzeigen');
    assert.match(r.content, /Verified 18\+/, 'ohne Verifizierung keine Ansicht');
});

test('Dashboard 18+: ohne Recht verborgen und abgelehnt, Not-Aus für alle Verwalter, Ankündigung nur in 18+-only-Kanal', async () => {
    const w = world();
    let r = await w.S.handle(w.sess(MGR, false), G, 'adult_get', {});
    assert.deepStrictEqual(Object.keys(r).sort(), ['allowed', 'on', 'site']); assert.strictEqual(r.allowed, false);
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'adult_save', { on: true }), /Verified 18\+/);
    w.site.n18 = false;
    await assert.rejects(w.S.handle(w.sess(MGR, true), G, 'adult_save', { on: true }), /Verified 18\+/, 'Ticket-Recht allein reicht nicht – Webseite fragt live');
    w.site.n18 = true;
    await assert.rejects(w.S.handle(w.sess(MGR, true), G, 'adult_save', { role: R_TOP }), /über oder gleich/, 'Rollen-Hierarchie');
    await assert.rejects(w.S.handle(w.sess(MGR, true), G, 'adult_save', { board: C_SFW }), /altersbeschränkten/);
    r = await w.S.handle(w.sess(MGR, true), G, 'adult_save', { on: true, role: R_18, board: C_NSFW, pings: [R_PING] });
    assert.strictEqual(w.A.cfg(G).on, true);
    await assert.rejects(w.S.handle(w.sess(MGR, true), G, 'adult_event', { channel: C_NSFW, title: 'Szene' }), /@everyone sichtbar/);
    r = await w.S.handle(w.sess(MGR, true), G, 'adult_event', { channel: C_PRIV, title: 'Szene', desc: 'x' });
    const ev = w.posted.find(p => p.channel === C_PRIV); assert.ok(ev && ev.body.components[0].components.length === 3);
    // Zusage: nur verifiziert, nicht im Safeword
    const eid = Object.keys(w.A.cfg(G).events)[0];
    let c = await w.A.onComponent(Object.assign(w.it(U2, C_PRIV, ''), { type: 3, data: { custom_id: 'ad:rsvp:' + eid + ':y' } }));
    assert.match(c.data.content, /Verified/);
    c = await w.A.onComponent(Object.assign(w.it(V18, C_PRIV, ''), { type: 3, data: { custom_id: 'ad:rsvp:' + eid + ':y' } }));
    assert.strictEqual(c.type, 7);
    // Not-Aus darf auch ohne 18+-Recht
    r = await w.S.handle(w.sess(MGR, false), G, 'adult_panic', {});
    assert.match(r.msg, /aus/); assert.strictEqual(w.A.cfg(G).on, false);
    assert.ok(w.A.cfg(G).audit.some(a => /Alles 18\+ aus/.test(a.what)), 'Protokoll');
    r = await w.S.handle(w.sess(MGR, false), G, 'adult_purge', {});
    assert.ok(w.calls.some(x => x.m === 'DELETE' && x.route.includes('/messages/')), 'Aufräumen löscht 18+-Beiträge');
});

test('18+-Auto-Posts: Standard aus, nur mit Recht, nur in nsfw-Kanälen, Not-Aus pausiert', async () => {
    const w = world();
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'autopost_save', { kind: 'images', provider: 'e621', rating: 'nsfw', channel: C_NSFW }), /Verified 18\+/);
    await assert.rejects(w.S.handle(w.sess(MGR, true), G, 'autopost_save', { kind: 'images', provider: 'e621', rating: 'nsfw', channel: C_NSFW }), /auf diesem Server aus/, 'Server-Standard aus');
    w.A.cfg(G).on = true;
    await assert.rejects(w.S.handle(w.sess(MGR, true), G, 'autopost_save', { kind: 'images', provider: 'e621', rating: 'nsfw', channel: C_SFW }), /altersbeschränkten/);
    await w.S.handle(w.sess(MGR, true), G, 'autopost_save', { kind: 'images', provider: 'e621', rating: 'nsfw', channel: C_NSFW, name: 'x' });
    await w.S.handle(w.sess(MGR, false), G, 'autopost_save', { kind: 'images', provider: 'e926', rating: 'nsfw', channel: C_SFW, name: 'sfw' });
    const l = w.store.get(G).autoposts;
    assert.strictEqual(l.find(a => a.name === 'sfw').rating, 'safe', 'e926 immer jugendfrei');
    let r = await w.S.handle(w.sess(MGR, false), G, 'autoposts', {});
    assert.strictEqual(r.items.length, 1); assert.strictEqual(r.hidden, 1, '18+-Auto-Posts ohne Recht unsichtbar');
    for (const a of l) a.next_at = 0;
    assert.strictEqual(await w.W.runAutoposts(), 2);
    assert.ok(w.A.cfg(G).posts.length >= 1, '18+-Beitrag gemerkt (Aufräumen)');
    const sent = w.posted.find(p => /nsfw/.test(JSON.stringify(p.body)));
    assert.ok(sent && !sent.body.components.some(row => row.components.some(b => b.custom_id)), 'keine fremden Knöpfe in Auto-Posts');
    // Kanal verliert nsfw → pausiert
    w.channels[1].nsfw = false; w.A._test.chcache.clear();
    for (const a of l) a.next_at = 0;
    await w.W.runAutoposts();
    assert.strictEqual(l.find(a => a.name === 'x').paused, true);
    // Not-Aus der Webseite pausiert alle
    w.channels[1].nsfw = true; l.find(a => a.name === 'x').paused = false;
    w.site.on = false; w.A._test.reset();
    await w.W.tick();
    assert.strictEqual(l.find(a => a.name === 'x').paused, true);
    assert.strictEqual(l.find(a => a.name === 'sfw').paused, false, 'jugendfreie laufen weiter');
    // Fortsetzen ohne Recht abgelehnt, Pausieren/Löschen geht immer
    w.site.on = true; w.A._test.reset();
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'autopost_do', { id: l.find(a => a.name === 'x').id, op: 'toggle' }), /18\+/);
    await w.S.handle(w.sess(MGR, false), G, 'autopost_do', { id: l.find(a => a.name === 'x').id, op: 'delete' });
});

test('Befehle des früheren Website-Bots: /nsfw-Tor, /bild, Rechner, eigene Befehle, „Noch eins“, Vorschläge', async () => {
    const w = world();
    let r = await w.W.H.nsfw(w.it(V18, C_NSFW, 'nsfw'), {});
    assert.match(r.content, /aus/, 'Standard aus');
    w.A.cfg(G).on = true;
    r = await w.W.H.nsfw(w.it(V18, C_SFW, 'nsfw'), {}); assert.match(r.content, /altersbeschränkten/);
    r = await w.W.H.nsfw(w.it(U2, C_NSFW, 'nsfw'), {}); assert.match(r.content, /Verified/);
    r = await w.W.H.nsfw(w.it(V18, C_NSFW, 'nsfw'), { inhalt: 'explicit' }); assert.match(r.embeds[0].title, /explicit/);
    assert.ok(r.components[0].components.every(b => b.style === 5 || /^m\|/.test(b.custom_id)), 'nur Link- und „Noch eins“-Knöpfe');
    r = await w.W.H.bild(w.it(U2, C_SFW, 'bild'), {}); assert.match(r.embeds[0].title, /safe/, '/bild ohne Tor, immer jugendfrei');
    let c = await w.W.onComponent(Object.assign(w.it(U2, C_SFW, ''), { type: 3, data: { custom_id: 'm|e621|e|fox' } }));
    assert.match(c.data.content, /altersbeschränkten/, '„Noch eins“ 18+ im normalen Kanal abgelehnt');
    const ac = await w.W.autocomplete(Object.assign(w.it(U2, C_SFW, 'nsfw', [{ name: 'tags', value: 'fo', focused: true }]), { type: 4 }));
    assert.deepStrictEqual(ac, [], 'keine 18+-Tag-Vorschläge ohne Tor');
    assert.strictEqual((await w.W.autocomplete(Object.assign(w.it(U2, C_SFW, 'bild', [{ name: 'tags', value: 'fo', focused: true }]), { type: 4 })))[0].value, 'fox');
    assert.strictEqual(Math.round(website.calc('(12+8)*1,19') * 1e6) / 1e6, 23.8); assert.strictEqual(website.calc('2^10'), 1024);
    assert.throws(() => website.calc('1/0'), /null/); assert.throws(() => website.calc('process.exit()'), /Erlaubt/);
    r = await w.W.H.rechne(w.it(U2, C_SFW, 'rechne'), { ausdruck: '2^10' }); assert.match(r.content, /1\.024/);
    r = await w.W.H.countdown(w.it(U2, C_SFW, 'countdown')); assert.match(r.embeds[0].description, /Con/);
    // eigene Befehle: Namen dürfen keine Bot-Befehle überschreiben; 18+ nur mit Recht
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'wcmd_save', { name: 'umfrage', response: 'x' }), /schon eingebaut/);
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'wcmd_save', { name: 'geheim', response: 'x', nsfw: true }), /18\+/);
    await w.S.handle(w.sess(MGR, false), G, 'wcmd_save', { name: 'regeln', response: 'Hallo {user}: {text}', embed: true });
    r = await w.W.custom(w.it(U2, C_SFW, 'regeln', [{ name: 'text', value: 'lies' }]));
    assert.strictEqual(r.embeds[0].description, 'Hallo <@' + U2 + '>: lies');
    // eingebaute ausschalten
    await w.S.handle(w.sess(MGR, false), G, 'wsite_cfg', { toggle: 'rechne', on: false });
    r = await w.W.H.rechne(w.it(U2, C_SFW, 'rechne'), { ausdruck: '1+1' }); assert.match(r.content, /ausgeschaltet/);
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'wsite_cfg', { toggle: 'nsfw', on: true }), /18\+/);
    // Erinnerungszeiten wie beim Website-Bot
    const base = new Date(2026, 10, 28, 12, 0).getTime();
    assert.strictEqual(new Date(website.parseWhen('18:30', base)).getHours(), 18);
    assert.strictEqual(new Date(website.parseWhen('24.12. 18:00', base)).getDate(), 24);
    assert.strictEqual(website.parseWhen('quatsch', base), -1);
});

test('Rollen-Knöpfe (zusammengeführt): Rechte + Hierarchie, Modi umschalten/eine/nur hinzufügen', async () => {
    const w = world();
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'panel_save', { channel: C_SFW, buttons: [{ role: R_TOP }] }), /über oder gleich/);
    await w.S.handle(w.sess(MGR, false), G, 'panel_save', { channel: C_SFW, title: 'Pronomen', mode: 'unique', buttons: [{ role: R_A, label: 'A' }, { role: R_B, label: 'B' }] });
    const p = w.store.get(G).panels[0], btn = role => Object.assign(w.it(U2, C_SFW, ''), { type: 3, data: { custom_id: 'rp:' + p.id + ':' + role } });
    w.members[U2] = [R_A];
    let r = await w.W.onComponent(btn(R_B));
    assert.match(r.data.content, /erhalten.*entfernt: A/);
    assert.ok(w.calls.some(c => c.m === 'DELETE' && c.route.endsWith('/roles/' + R_A)) && w.calls.some(c => c.m === 'PUT' && c.route.endsWith('/roles/' + R_B)));
    r = await w.W.onComponent(Object.assign(btn(R_TOP))); assert.match(r.data.content, /veraltet/, 'fremde Rolle im Knopf abgelehnt');
    p.mode = 'add'; w.members[U2] = [R_A];
    r = await w.W.onComponent(btn(R_A)); assert.match(r.data.content, /schon/);
});

test('Übernahme der Website-Bot-Einstellungen: idempotent, 18+ pausiert, Namenskonflikte gemeldet; Webseite sendet über den Bot', async () => {
    const w = world();
    const data = { guild: G, channel: C_SFW, old_bot: 'ALT', welcome: { on: true, channel: C_SFW, text: 'Hi {user}', embed: true, color: '#112233', autorole: R_A, bye_on: true, bye_channel: C_SFW, bye_text: 'Tschüss' },
        panels: [{ id: 'p1', channel: C_SFW, title: 'Rollen', mode: 'toggle', message: '8000', buttons: [{ role: R_A, label: 'A' }, { role: '600000000000000777', label: 'weg' }] }],
        autoposts: [{ id: 'a1', kind: 'images', provider: 'e621', rating: 'explicit', channel: C_NSFW, interval: 60, name: 'n' }, { id: 'a2', kind: 'rss', url: 'https://feed.example/rss', channel: C_SFW, interval: 60, name: 'r' }],
        cmds: { custom: [{ name: 'hallo', response: 'Hallo!' }, { name: 'umfrage', response: 'Konflikt' }], disabled: ['würfel', 'wetter'], sfw_default: 'danbooru' },
        scheduled: [{ id: 'x1', channel: C_SFW, payload: { content: 'Plan' }, at: 2000000000, repeat: 'none' }] };
    const r1 = await w.W.siteHandle('import', { data, by: 'Admin' });
    assert.deepStrictEqual([r1.panels, r1.autoposts, r1.commands, r1.scheduled, r1.welcome, r1.channel], [1, 2, 1, 1, true, true]);
    assert.ok(r1.skipped.some(x => /umfrage/.test(x)), 'Namenskonflikt gemeldet');
    const d = w.store.get(G);
    assert.strictEqual(d.autoposts.find(a => a.id === 'a1').paused, true, '18+ kommt pausiert an');
    assert.strictEqual(d.panels[0].message, '', 'andere Bot-Anwendung → neu posten'); assert.strictEqual(d.panels[0].buttons.length, 1, 'unbekannte Rollen weg');
    assert.ok(d.cfg.welcome_embed && d.cfg.autoroles.includes(R_A) && d.cfg.goodbye_channel === C_SFW);
    assert.ok(d.wsite.disabled.includes('wetter'), 'Abschaltungen übernommen');
    const r2 = await w.W.siteHandle('import', { data, by: 'Admin' });
    assert.deepStrictEqual([r2.panels, r2.autoposts, r2.commands, r2.scheduled], [0, 0, 0, 0], 'zweiter Lauf ohne Doppelte');
    assert.deepStrictEqual(r2.scheduled_ids, ['x1'], 'Webseite darf trotzdem quittieren');
    assert.strictEqual(d.panels.length, 1);
    // Senden über den Standard-Kanal; 18+ nur in nsfw-Kanal und nur wenn das Tor offen ist
    let s = await w.W.siteHandle('send', { payload: { content: 'Geteilt', components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: 'rp:x:1' }] }] } });
    assert.strictEqual(s.channel, 'allgemein');
    assert.ok(!w.posted[w.posted.length - 1].body.components, 'keine Knöpfe von außen');
    await assert.rejects(w.W.siteHandle('send', { channel: C_NSFW, nsfw: true, payload: { content: 'x' } }), /aus/);
    w.A.cfg(G).on = true;
    await assert.rejects(w.W.siteHandle('send', { channel: C_SFW, nsfw: true, payload: { content: 'x' } }), /altersbeschränkten/);
    await w.W.siteHandle('send', { channel: C_NSFW, nsfw: true, payload: { content: 'x' } });
    await assert.rejects(w.W.siteHandle('send', { channel: '500000000000000999', payload: { content: 'x' } }), /gehört nicht/);
    const ch = await w.W.siteHandle('channels', {}); assert.strictEqual(ch.channels.find(c => c.id === C_NSFW).nsfw, true);
    // gleiche Anwendung → alte Knöpfe laufen weiter
    const w2 = world({ botId: 'ALT' }); await w2.W.siteHandle('import', { data }); assert.strictEqual(w2.store.get(G).panels[0].message, '8000');
});

test('RSS-Leser (eigener, ohne Pakete)', () => {
    const rss = '<rss><channel><item><title>A &amp; B</title><link>https://x.example/1</link><guid>1</guid><description><![CDATA[<p>Hallo <img src="https://img.example/a.png"></p>]]></description><pubDate>Sat, 28 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>';
    const r = website.rssParse(rss);
    assert.deepStrictEqual([r[0].title, r[0].link, r[0].image, r[0].desc], ['A & B', 'https://x.example/1', 'https://img.example/a.png', 'Hallo']);
    const atom = '<feed><entry><id>e1</id><title>T</title><link rel="alternate" href="https://x.example/e"/><summary>S</summary><updated>2026-11-28T10:00:00Z</updated></entry></feed>';
    assert.strictEqual(website.rssParse(atom)[0].link, 'https://x.example/e');
    assert.throws(() => website.rssParse('<html></html>'), /kein RSS/);
});

test('Ein Bot: keine doppelten Befehlsnamen, 18+-Befehle bei Discord als altersbeschränkt markiert, /hilfe ohne 18+', () => {
    const out = require('child_process').execFileSync(process.execPath, ['-e', "process.env.BOT_NO_AUTOSTART='1';process.env.BOT_DATA=require('fs').mkdtempSync(require('os').tmpdir()+'/gn-c-');const b=require('./bot.js');b.HANDLERS.hilfe().then(h=>{console.log(JSON.stringify({n:b.COMMANDS.map(c=>c.name),nsfw:b.COMMANDS.filter(c=>c.nsfw).map(c=>c.name),help:h.embeds[0].description}));process.exit(0)})"], { cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { DISCORD_TOKEN: '', DISCORD_APP_ID: '' }) }).toString();
    const j = JSON.parse(out.trim().split('\n').pop());
    assert.strictEqual(new Set(j.n).size, j.n.length, 'keine Namenskonflikte');
    assert.ok(j.n.length <= 100, 'Discord-Grenze');
    assert.deepStrictEqual(j.nsfw.sort(), ['18plus-ping', 'ampel', 'ghoststrip', 'nsfw'].sort());
    assert.ok(!/ghoststrip/i.test(j.help), '/hilfe nennt GhostStrip nicht');
    assert.ok(!/\/nsfw/.test(j.help) && /\/rechne/.test(j.help));
    for (const n of ['countdown', 'termine', 'online', 'wo', 'rechne', 'wetter', 'waehrung', 'bild', 'wuerfel', 'muenze', 'auswahl', '8ball', 'umfrage', 'erinnerung', 'info', 'avatar', 'zufall', 'hilfe', 'safeword', 'verifizieren', 'grenzen']) assert.ok(j.n.includes(n), n);
});

test('9.4 Rollen-Schutz: Knöpfe/18+-Rolle ohne Verwaltungsrechte, nicht über der Bot-Rolle, Prüfung auch beim Vergeben', async () => {
    const w = world();
    const role = id => w.roles.find(r => r.id === id);
    // Verwalter (Server verwalten + Rollen verwalten) darf keine Rolle mit Verwaltungsrechten per Knopf verteilen
    role(R_A).permissions = perm(P.ADMIN);
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'panel_save', { channel: C_SFW, buttons: [{ role: R_A }] }), /Verwaltungs- oder Moderationsrechte/);
    role(R_A).permissions = perm(P.ROLES);
    await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'panel_save', { channel: C_SFW, buttons: [{ role: R_A }] }), /Verwaltungs- oder Moderationsrechte/, 'auch „Rollen verwalten“');
    role(R_A).permissions = '0';
    // Rolle über der Bot-Rolle → abgelehnt, auch für den Inhaber
    role(R_B).position = 30;
    await assert.rejects(w.S.handle(w.sess(OWNER, false), G, 'panel_save', { channel: C_SFW, buttons: [{ role: R_B }] }), /höchsten Rolle des Bots/);
    role(R_B).position = 2;
    // gültiges Panel; danach bekommt Rolle A Administrator → Knopf vergibt sie nicht mehr
    await w.S.handle(w.sess(MGR, false), G, 'panel_save', { channel: C_SFW, title: 'P', buttons: [{ role: R_A, label: 'A' }] });
    const p = w.store.get(G).panels[0];
    role(R_A).permissions = perm(P.ADMIN);
    w.calls.length = 0;
    const r = await w.W.onComponent(Object.assign(w.it(U2, C_SFW, ''), { type: 3, data: { custom_id: 'rp:' + p.id + ':' + R_A } }));
    assert.match(r.data.content, /vergibt der Bot nicht/);
    assert.ok(!w.calls.some(c => c.m === 'PUT' && c.route.endsWith('/roles/' + R_A)), 'keine Admin-Rolle per Knopf');
    // Inhaber gibt eine Rolle mit Verwaltungsrechten bewusst frei → erlaubt, aber nur mit genau diesen Rechten
    role(R_B).permissions = perm(P.MESSAGES);
    await w.S.handle(w.sess(OWNER, false), G, 'panel_save', { channel: C_SFW, title: 'Team', buttons: [{ role: R_B, label: 'B' }] });
    assert.strictEqual(w.store.get(G).roleok[R_B], perm(P.MESSAGES));
    const p2 = w.store.get(G).panels.find(x => x.title === 'Team');
    const click = () => w.W.onComponent(Object.assign(w.it(U2, C_SFW, ''), { type: 3, data: { custom_id: 'rp:' + p2.id + ':' + R_B } }));
    w.members[U2] = [];
    assert.match((await click()).data.content, /erhalten/);
    role(R_B).permissions = perm(P.MESSAGES, P.ADMIN);   // später mehr Rechte → Freigabe gilt nicht mehr
    assert.match((await click()).data.content, /nicht \(mehr\) vom Server-Inhaber freigegeben/);
    // 18+-Rolle: wird sie später zur Admin-Rolle, vergibt /verifizieren sie nicht
    w.A.cfg(G).on = true; w.A.cfg(G).role = R_18; role(R_18).permissions = perm(P.ADMIN);
    w.calls.length = 0;
    const v = await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    assert.match(v.content, /kann der Bot gerade nicht vergeben/);
    assert.ok(!w.calls.some(c => c.m === 'PUT' && c.route.endsWith('/roles/' + R_18)));
    await assert.rejects(w.S.handle(w.sess(MGR, true), G, 'adult_save', { role: R_18 }), /Verwaltungs- oder Moderationsrechte/);
});

test('9.4 Auto-Posts: Feed-Adressen auf interne Netze abgelehnt', async () => {
    const w = world();
    for (const url of ['http://127.0.0.1:18092/', 'http://[::1]/', 'http://169.254.169.254/latest', 'http://localhost/feed', 'http://10.0.0.5/rss'])
        await assert.rejects(w.S.handle(w.sess(MGR, false), G, 'autopost_save', { kind: 'rss', url, channel: C_SFW }), /internes oder privates Netz/, url);
});

// ---------------- Wer gewartet hat, prüft neu ----------------
function slow(w, action) {
    let go; const gate = new Promise(r => { go = r; });
    w.hook = async a => { if (a === action) await gate; };
    return go;
}
const tickle = () => new Promise(r => setTimeout(r, 30));
const ready = () => { const w = world(); const c = w.A.cfg(G); c.on = true; c.role = R_18; c.pings = [R_PING]; return w; };
const put = (w, role) => w.calls.filter(c => c.m === 'PUT' && c.route.endsWith('/roles/' + role)).length;

test('🔞 S0 Discord: spätes /ampel gruen überschreibt rot, aus und Safeword nicht', async () => {
    for (const stop of ['rot', 'aus', 'safeword']) {
        const w = ready(), go = slow(w, 'verify18');
        const p = w.A.H.ampel(w.it(V18, C_NSFW, 'ampel'), { farbe: 'gruen' }); await tickle();
        if (stop === 'safeword') await w.A.H.safeword(w.it(V18, C_NSFW, 'safeword'), {}); else await w.A.H.ampel(w.it(V18, C_NSFW, 'ampel'), { farbe: stop });
        go(); await p;
        assert.notStrictEqual(w.A.cfg(G).lights[V18], 'gruen', stop);
    }
});

test('🔞 S0 Discord: Tor prüft nach den Abfragen noch einmal', async () => {
    const w = ready(), go = slow(w, 'verify18');
    const p = w.A.check(G, { channel: C_NSFW, user: V18 }); await tickle();
    await w.A.H.ampel(w.it(V18, C_NSFW, 'ampel'), { farbe: 'rot' });
    go();
    assert.match(await p, /rot/);
});

test('🔞 S0 Discord: Safeword während /verifizieren oder Ping-Rolle → keine Rolle', async () => {
    let w = ready(), go = slow(w, 'verify18');
    let p = w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren')); await tickle();
    await w.A.H.safeword(w.it(V18, C_SFW, 'safeword'), {}); go(); await p;
    assert.strictEqual(put(w, R_18), 0);
    w = ready(); go = slow(w, 'verify18');
    p = w.A.H['18plus-ping'](w.it(V18, C_NSFW, '18plus-ping'), { rolle: R_PING }); await tickle();
    await w.A.H.safeword(w.it(V18, C_NSFW, 'safeword'), {}); go(); await p;
    assert.strictEqual(put(w, R_PING), 0);
});

test('🔞 S0 Discord: /nsfw – Safeword während der Bild-Abfrage → Antwort trägt die Sperre bis zum Senden', async () => {
    const w = ready(), go = slow(w, 'img_random');
    const p = w.W.H.nsfw(w.it(V18, C_NSFW, 'nsfw'), {}); await tickle();
    await w.A.H.safeword(w.it(V18, C_NSFW, 'safeword'), {}); go();
    const d = await p;
    assert.strictEqual(typeof d.still, 'function'); assert.match(d.still(), /Safeword/);
});

test('🔞 S0: Speichern mit „an“ während „Alles 18+ aus“ schaltet nicht wieder ein', async () => {
    const w = ready(), go = slow(w, 'nsfw_state');
    const hp = { w: { gid: G }, b: { on: true }, s: w.sess(MGR, true), who: 'x' };
    const p = w.A.actions(w.S.helpers).adult_save(hp).catch(e => e.message); await tickle();
    await w.A.actions(w.S.helpers).adult_panic({ w: { gid: G }, who: 'y' });
    go(); await p;
    assert.strictEqual(w.A.cfg(G).on, false);
});

test('🔞 S0: 18+-Auto-Post – Not-Aus während das Bild geholt wird → nichts wird gepostet', async () => {
    const w = ready(), go = slow(w, 'img_random');
    w.store.get(G).autoposts = [{ id: 'a1', name: 'x', kind: 'images', channel: C_NSFW, provider: 'e621', rating: 'nsfw', interval: 60 }];
    const p = w.W.runAutoposts(Date.now()); await tickle();
    await w.A.sitePanic(); go(); await p;
    assert.strictEqual(w.posted.filter(x => x.channel === C_NSFW).length, 0);
});

// ---------------- 2.25.1 ----------------
const boom = status => { throw Object.assign(new Error('Discord x: HTTP ' + status + (status === 404 ? ' – Unknown Member' : ' – kaputt')), { status }); };
const roleDel = (w, role) => w.calls.filter(c => c.m === 'DELETE' && c.route.endsWith('/roles/' + role)).length;

test('🔞 A1: Entzug erst vergessen, wenn die Rolle weg ist; sonst neuer Versuch mit Abstand', async () => {
    const w = ready();
    await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    w.fail = (m, r) => { if (m === 'DELETE' && r.endsWith('/roles/' + R_18)) boom(500); };
    await w.W.siteHandle('nsfw_off', {});
    assert.ok(w.A.cfg(G).granted[V18], 'bleibt gemerkt');
    const n = roleDel(w, R_18);
    w.site.on = false; w.A._test.reset();
    await w.A.tick(); assert.strictEqual(roleDel(w, R_18), n, 'noch nicht fällig');
    w.fail = null; await w.A.tick(Date.now() + 3600000);
    assert.strictEqual(roleDel(w, R_18), n + 1); assert.strictEqual(w.A.cfg(G).granted[V18], undefined);
    // gibt es nicht mehr → vergessen
    w.site.on = true; w.A._test.reset();
    await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    w.fail = (m, r) => { if (m === 'DELETE') boom(404); };
    await w.W.siteHandle('nsfw_off', {});
    assert.strictEqual(w.A.cfg(G).granted[V18], undefined);
});

test('🔞 A1: die Vergabe wird vor dem Aufruf gemerkt', async () => {
    const w = ready();
    w.fail = (m, r) => { if (m === 'PUT' && r.endsWith('/roles/' + R_18)) boom(500); };
    await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren')).catch(() => {});
    assert.ok(w.A.cfg(G).granted[V18], 'unklar, ob angekommen → gemerkt, damit sie entfernt werden kann');
});

test('🔞 A2: Webseiten-Beitrag, eigener Befehl, /grenzen öffentlich und Ankündigung prüfen direkt vor dem Senden', async () => {
    let w = ready();
    await w.W.siteHandle('send', { nsfw: true, channel: C_NSFW, payload: { content: 'x' } });
    const send = w.posted.at(-1).body;
    w.store.get(G).slash = [{ name: 'eigen', nsfw: true, response: 'y' }];
    const own = await w.W.custom(w.it(V18, C_NSFW, 'eigen'));
    w.A.cfg(G).cards[U2] = { text: 'KARTE', at: Date.now() };
    const card = await w.A.H.grenzen(w.it(V18, C_NSFW, 'grenzen'), { nutzer: U2, oeffentlich: true }, {}, 'anzeigen');
    assert.strictEqual(card.still(), ''); assert.strictEqual(own.still(), '');
    w.A.cfg(G).lights[U2] = 'rot'; assert.match(card.still(), /pausiert/);
    await w.A.H.safeword(w.it(V18, C_NSFW, 'safeword'), {}); assert.match(own.still(), /Safeword/);
    await w.W.siteHandle('nsfw_off', {}); assert.ok(send.still());
    w = ready();
    await w.A.actions(Object.assign({}, w.S.helpers, { needCh: async () => w.channels.find(c => c.id === C_PRIV) })).adult_event({ w: { gid: G }, b: { channel: C_PRIV, title: 'T' }, s: w.sess(MGR, true), who: 'x' });
    const ev = w.posted.at(-1).body;
    assert.strictEqual(ev.still(), '');
    await w.W.siteHandle('nsfw_off', {}); assert.ok(ev.still());
});

test('🔞 A3: ein spätes altes Ja überschreibt kein neueres Nein', async () => {
    const w = ready();
    let go; const gate = new Promise(r => { go = r; }); let first = true;
    const real = w.site.verified;
    w.hook = async a => { if (a === 'verify18' && first) { first = false; await gate; w.site.verified = real; } };
    const old = w.A.verified(V18); await tickle();
    w.site.verified = new Set();
    assert.strictEqual(await w.A.verified(V18, true), false);
    go();
    assert.strictEqual(await old, false);
    assert.strictEqual(await w.A.verified(V18), false);
});

test('🔞 B1: selbst genommene Ping-Rolle wird gemerkt und beim Not-Aus entfernt, auch wenn sie nicht mehr eingestellt ist', async () => {
    const w = ready();
    await w.A.H['18plus-ping'](w.it(V18, C_NSFW, '18plus-ping'), { rolle: R_PING });
    w.A.cfg(G).pings = [];
    await w.W.siteHandle('nsfw_off', {});
    assert.strictEqual(roleDel(w, R_PING), 1);
    assert.deepStrictEqual(w.A.cfg(G).pinged, {});
});

test('🔞 C1: kaputte Einträge stoppen den Takt anderer Server nicht; falscher Typ zählt nicht als „an“', async () => {
    const w = ready();
    await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    const bad = '333333333333333333';
    for (const v of [null, 5, 'x', { on: 'false', lights: null, events: { a: null }, pings: 'x' }]) {
        w.store.get(bad).adult = v; w.store.save(bad); w.store.flush(bad);
        assert.strictEqual(w.A.cfg(bad).on, false);
    }
    w.store.get(bad).adult = { on: true, lights: null, events: { a: null }, granted: 7 }; w.store.flush(bad);
    w.site.on = false; w.A._test.reset();
    await w.A.tick();
    assert.strictEqual(roleDel(w, R_18), 1);
});

test('🔞 C3: Vorschläge nach Safeword während der Abfrage → leere Liste', async () => {
    const w = ready(), go = slow(w, 'img_tags');
    const p = w.W.autocomplete(w.it(V18, C_NSFW, 'nsfw', [{ name: 'tags', value: 'f', focused: true }])); await tickle();
    await w.A.H.safeword(w.it(V18, C_NSFW, 'safeword'), {}); go();
    assert.deepStrictEqual(await p, []);
});

// ---------------- 2.25.1 Nachbesserung ----------------
const R_NEU = '600000000000000006';
const holdRole = (w, method) => { let go; const gate = new Promise(r => { go = r; }); let once = true; w.stall = async (m, r) => { if (once && m === method && r.endsWith('/roles/' + R_18)) { once = false; await gate; } }; return go; };

test('🔞 M2: /verifizieren während eines laufenden Entzugs – die neue Rolle bleibt gemerkt', async () => {
    const w = ready();
    await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    const go = holdRole(w, 'DELETE');
    w.site.verified.delete(V18); w.A._test.reset();
    const p = w.A.tick(Date.now() + 7e6); await tickle();
    w.site.verified.add(V18); w.A._test.vcache.clear();
    const q = w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren')); await tickle();
    go(); await Promise.all([p, q]);
    const last = w.calls.filter(c => c.m !== 'GET' && c.route && c.route.endsWith('/roles/' + R_18)).at(-1);
    assert.strictEqual(last.m, 'PUT'); assert.ok(w.A.cfg(G).granted[V18], 'Rolle da → gemerkt');
});

test('🔞 M2: ein hängender Aufruf hält die Reihe nicht auf; Not-Aus wirkt sofort', async () => {
    const w = world(); const c = w.A.cfg(G); c.on = true; c.role = R_18;
    const A = adultMod.create({ rest: w.rest, log: () => {}, store: w.store, site: { call: async a => (a === 'nsfw_state' ? { on: true } : { verified: [V18] }) }, botId: () => 'BOT', lineMs: 100 });
    w.stall = (m) => (m === 'PUT' ? new Promise(() => {}) : undefined);
    A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren')); await tickle();
    const done = await Promise.race([A.sitePanic().then(() => 'fertig'), new Promise(r => setTimeout(() => r('hängt'), 1500))]);
    assert.strictEqual(done, 'fertig');
    assert.ok((await A.check(G, {})) !== '');
});

test('🔞 M3: Rollenwechsel und geleertes Feld – beim Entzug verschwinden alle gegebenen Rollen', async () => {
    for (const next of [R_NEU, '']) {
        const w = ready();
        await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
        delete w.A.cfg(G).grantedRoles[V18];   // alter Eintrag ohne Rollen-ID
        w.roles.push({ id: R_NEU, name: 'neu', permissions: '0', position: 3 });
        const A = w.A.actions(Object.assign({}, w.S.helpers, { need: () => {}, assignable: async () => {} }));
        await A.adult_save({ w: { gid: G }, b: { role: next }, s: w.sess(MGR, true), who: 'x' });
        w.calls.length = 0;
        await w.W.siteHandle('nsfw_off', {});
        assert.strictEqual(roleDel(w, R_18), 1, 'alte Rolle weg (' + (next || 'geleert') + ')');
        assert.strictEqual(w.A.cfg(G).granted[V18], undefined);
    }
});

test('🔞 S1/S3/S4: später Entzug behält die Rolle, wenn 18+ wieder an und die Person verifiziert ist; Protokoll ohne Wiederholungen', async () => {
    const w = ready();
    await w.A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    w.fail = (m, r) => { if (m === 'DELETE') boom(500); };
    await w.W.siteHandle('nsfw_off', {});
    for (let i = 0; i < 3; i++) await w.A.stripAll(G, 'x');
    assert.strictEqual(w.A.cfg(G).audit.filter(a => /NICHT entzogen/.test(a.what)).length, 1);
    w.fail = null; w.calls.length = 0; w.A._test.reset();
    await w.A.tick(Date.now() + 36e5);
    assert.strictEqual(roleDel(w, R_18), 0, 'Rolle bleibt'); assert.ok(w.A.cfg(G).granted[V18]); assert.deepStrictEqual(w.A.cfg(G).retry, {});
    w.A.cfg(G).retry.weg = { n: 1, next: 0, role: true }; await w.A.tick(Date.now() + 2 * 36e5);
    assert.deepStrictEqual(w.A.cfg(G).retry, {}, 'übrig gebliebene Einträge weg');
    const privacy = require('../privacy');
    w.A.cfg(G).retry['700000000000000077'] = { n: 1, next: 0, role: true };
    assert.ok(privacy.userIds(w.store.get(G)).has('700000000000000077'));
});

test('🔞 S2: neu genommene Ping-Rolle wird von einem alten offenen Entzug nicht wieder weggenommen', async () => {
    const w = ready(), a = w.A.cfg(G);
    a.retry[V18] = { n: 1, next: 0, why: 'Pause', role: false }; a.pinged[V18] = [R_PING];
    await w.A.H['18plus-ping'](w.it(V18, C_NSFW, '18plus-ping'), { rolle: R_PING });
    w.calls.length = 0; await w.A.tick(Date.now() + 36e5);
    assert.strictEqual(roleDel(w, R_PING), 0);
});

test('🔞 S5: Safeword in der Rate-Limit-Wartezeit → Zusage wird zurückgenommen', async () => {
    const w = ready();
    w.A.cfg(G).events.e1 = { title: 'F', desc: '', place: '', start: 0, at: Date.now(), rsvp: {}, channel: C_NSFW };
    const res = await w.A.onComponent(Object.assign(w.it(V18, C_NSFW, 'x'), { type: 3, data: { custom_id: 'ad:rsvp:e1:y' } }));
    assert.strictEqual(w.A.cfg(G).events.e1.rsvp[V18], 'y');
    await w.A.H.safeword(w.it(V18, C_NSFW, 'safeword'), {});
    assert.ok(res.still());
    const back = res.undo();
    assert.strictEqual(w.A.cfg(G).events.e1.rsvp[V18], undefined); assert.match(back.data.content, /nicht gespeichert/);
});

test('🔞 S6: schon vorhandene Ping-Rollen werden beim ersten Abschalten einmal erfasst; nicht lesbar → ins Protokoll', async () => {
    let w = ready();
    w.members[U2] = [R_PING];
    const rest = w.rest;
    const A = adultMod.create({ rest: async (m, r, b) => (/\/members\?limit/.test(r) ? Object.entries(w.members).map(([id, roles]) => ({ user: { id }, roles })) : rest(m, r, b)), log: () => {}, store: w.store, site: { call: async () => ({ on: true }) }, botId: () => 'BOT' });
    w.calls.length = 0;
    await A.sitePanic();
    assert.ok(w.calls.some(c => c.m === 'DELETE' && c.route === '/guilds/' + G + '/members/' + U2 + '/roles/' + R_PING));
    w = ready(); w.fail = (m, r) => { if (/members\?limit/.test(r)) boom(403); };
    await w.A.sitePanic();
    assert.ok(w.A.cfg(G).audit.some(x => /Mitgliederliste/.test(x.what)));
});

test('🔞 Not-Aus: je Server nur ein Entzugs-Durchlauf zugleich – der Takt wartet auf den laufenden', async () => {
    const w = ready(), c = w.A.cfg(G); c.pings = [R_PING]; const ids = Array.from({ length: 12 }, (_, i) => '5000000000000000' + (10 + i));
    for (const id of ids) { c.granted[id] = Date.now(); w.members[id] = [R_18]; }
    const go = holdRole(w, 'DELETE');
    w.calls.length = 0;
    const p = w.A.stripAll(G, 'Not-Aus'); await tickle();
    const takte = [1, 2, 3].map(() => w.A.stripAll(G, 'Takt', Date.now())); await tickle();
    go(); await Promise.all([p, ...takte]);
    for (const id of ids) for (const r of [R_18, R_PING]) assert.strictEqual(w.calls.filter(x => x.m === 'DELETE' && x.route === '/guilds/' + G + '/members/' + id + '/roles/' + r).length, 1, id + ' ' + r);
    assert.deepStrictEqual(ids.filter(id => c.granted[id]), []);
});

test('🔞 M2: ein spät zu Ende kommender Entzug vergisst eine neuere Vergabe nicht', async () => {
    const w = world(); const c = w.A.cfg(G); c.on = true; c.role = R_18;
    const site = { call: async a => (a === 'nsfw_state' ? { on: true } : { verified: [V18] }) };
    const A = adultMod.create({ rest: w.rest, log: () => {}, store: w.store, site, botId: () => 'BOT', lineMs: 100 });
    await A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    const go = holdRole(w, 'DELETE');
    const p = A.stripAll(G, 'x'); await tickle();
    A.open(G);
    await A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren'));
    go(); await p;
    assert.ok(A.cfg(G).granted[V18], 'neuere Vergabe bleibt gemerkt');
});

// ---------------- 2.25.2 ----------------
/** eigener Adult-Aufbau mit Mitgliederliste; list() liefert die Liste oder wirft */
const scanWorld = (list, extra = {}) => {
    const w = ready(), seen = [];
    const A = adultMod.create(Object.assign({ rest: async (m, r, b) => { seen.push(m + ' ' + r); return /\/members\?limit/.test(r) ? list() : w.rest(m, r, b); }, log: () => {}, store: w.store, site: { call: async a => (a === 'nsfw_state' ? { on: true } : a === 'nsfw_check' ? { ok: true } : { verified: [V18] }) }, botId: () => 'BOT' }, extra));
    return { w, A, seen, scans: () => seen.filter(x => /members\?limit/.test(x)).length };
};

test('🔞 2.25.2: erst bekannte Rollen entziehen, dann die Mitgliederliste lesen', async () => {
    const { w, A, seen } = scanWorld(() => [{ user: { id: U2 }, roles: [R_PING] }]);
    w.A.cfg(G).granted[V18] = Date.now();
    await A.sitePanic();
    const at = re => seen.findIndex(x => re.test(x));
    assert.ok(at(new RegExp('DELETE .*/' + V18 + '/roles/' + R_18)) < at(/members\?limit/), 'bekannt zuerst');
    assert.ok(at(new RegExp('DELETE .*/' + U2 + '/roles/' + R_PING)) > at(/members\?limit/), 'gefundene danach');
});

test('🔞 2.25.2: die Suche gilt nur bei Erfolg oder 403 als erledigt; geänderte Ping-Rollen setzen sie zurück', async () => {
    let status = 500;
    const { w, A, scans } = scanWorld(() => { if (status) boom(status); return []; });
    await A.sitePanic();
    assert.strictEqual(A.cfg(G).pingScanDone, false, '500 → später erneut');
    for (let i = 1; i <= 3; i++) await A.stripAll(G, 'x', Date.now() + i * 36e5);
    assert.strictEqual(scans(), 4); assert.strictEqual(A.cfg(G).audit.filter(a => /Mitgliederliste/.test(a.what)).length, 1);
    status = 403; await A.stripAll(G, 'x');
    assert.strictEqual(A.cfg(G).pingScanDone, true);
    status = 0;
    const act = A.actions(Object.assign({}, w.S.helpers, { need: () => {}, assignable: async () => {} }));
    const save = b => act.adult_save({ w: { gid: G }, b, s: w.sess(MGR, true), who: 'x' });
    A.cfg(G).on = true;
    A.cfg(G).pingScanDone = true;
    await save({ pings: [R_PING] }); assert.strictEqual(A.cfg(G).pingScanDone, true, 'unverändert');
    await save({ pings: [R_PING, R_A] }); assert.strictEqual(A.cfg(G).pingScanDone, false, 'geändert');
});

test('🔞 2.25.2: Vergabe ohne Antwort bei gesetzter Sperre – Vermerk zurück und entziehen', async () => {
    for (const how of ['bleibt hängen', 'bricht unklar ab']) for (const what of ['rolle', 'ping']) {
        const w = ready(), c = w.A.cfg(G), role = what === 'rolle' ? R_18 : R_PING;
        const A = adultMod.create({ rest: w.rest, log: () => {}, store: w.store, site: { call: async a => (a === 'nsfw_state' ? { on: true } : { verified: [V18] }) }, botId: () => 'BOT', lineMs: 100 });
        let go; const gate = new Promise(r => { go = r; });
        w.stall = async (m, r) => { if (m === 'PUT' && r.endsWith('/roles/' + role)) { await gate; throw new Error('Zeitüberschreitung'); } };
        const p = (what === 'rolle' ? A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren')) : A.H['18plus-ping'](w.it(V18, C_NSFW, '18plus-ping'), { rolle: R_PING })).catch(() => {});
        await tickle();
        // zweiter Entzug schlägt fehl: nur so sieht man, dass der Vermerk wieder da ist
        await A.sitePanic();
        w.fail = (m, r) => { if (m === 'DELETE' && r.endsWith('/roles/' + role)) boom(500); };
        if (how === 'bricht unklar ab') { go(); await p; }
        await new Promise(r => setTimeout(r, 300));
        assert.ok(what === 'rolle' ? c.granted[V18] : (c.pinged[V18] || []).includes(R_PING), how + ' ' + what + ': gemerkt');
        assert.ok(c.retry[V18], 'neuer Versuch vorgemerkt');
    }
});

test('🔞 2.25.2: Not-Aus entzieht erst auf allen Servern Bekanntes, dann erst die Listen-Suche (Zuruf und Takt)', async () => {
    const G2 = '111111111111111112';
    for (const how of ['zuruf', 'takt']) {
        const { w, A, seen } = scanWorld(() => [], { site: { call: async a => (a === 'nsfw_state' ? { on: how === 'zuruf' } : { verified: [V18] }) } });
        w.store.get(G2).meta.name = 'Zwei';
        for (const g of [G, G2]) { const c = A.cfg(g); c.on = true; c.role = R_18; c.pings = [R_PING]; c.granted[V18] = Date.now(); }
        if (how === 'zuruf') await A.sitePanic(); else await A.tick(Date.now());
        const first = seen.findIndex(x => /members\?limit/.test(x));
        assert.ok(first >= 0, how);
        for (const g of [G, G2]) { const d = seen.indexOf('DELETE /guilds/' + g + '/members/' + V18 + '/roles/' + R_18); assert.ok(d >= 0 && d < first, how + ' ' + g); }
    }
});

test('🔞 V1: eine kaputte Serverdatei hält Takt und Not-Aus für andere Server nicht auf', async () => {
    const G0 = '100000000000000000', G2 = '111111111111111112';
    for (const bad of ['5', '"x"', 'werfen']) {
        const w = ready();
        if (bad === 'werfen') { const get = w.store.get.bind(w.store), list = w.store.guilds.bind(w.store); w.store.get = g => { if (g === G0) throw new Error('kaputt'); return get(g); }; w.store.guilds = () => [G0, ...list()]; }
        else fs.writeFileSync(path.join(w.store.dir, G0 + '.json'), bad);
        w.store.get(G2).meta.name = 'Zwei';
        const c = w.A.cfg(G2); c.on = true; c.role = R_18; c.granted[V18] = Date.now();
        w.store.guilds = (list => () => [G0, ...list().filter(g => g !== G0)])(w.store.guilds.bind(w.store));
        w.site.on = false; w.calls.length = 0;
        await w.A.tick(Date.now());
        assert.ok(w.calls.some(x => x.m === 'DELETE' && x.route === '/guilds/' + G2 + '/members/' + V18 + '/roles/' + R_18), bad);
    }
});

test('🔞 S1: eine späte Ablehnung löscht den Vermerk einer inzwischen erfolgreichen Vergabe nicht', async () => {
    for (const what of ['rolle', 'ping']) {
        const w = ready(), c = w.A.cfg(G), role = what === 'rolle' ? R_18 : R_PING;
        const A = adultMod.create({ rest: w.rest, log: () => {}, store: w.store, site: { call: async a => (a === 'nsfw_state' ? { on: true } : { verified: [V18] }) }, botId: () => 'BOT', lineMs: 60 });
        let go, once = true; const gate = new Promise(r => { go = r; });
        w.stall = async (m, r) => { if (once && m === 'PUT' && r.endsWith('/roles/' + role)) { once = false; await gate; boom(403); } };
        const take = () => (what === 'rolle' ? A.H.verifizieren(w.it(V18, C_SFW, 'verifizieren')) : A.H['18plus-ping'](w.it(V18, C_NSFW, '18plus-ping'), { rolle: R_PING })).catch(() => {});
        const p = take(); await new Promise(r => setTimeout(r, 120));
        await take();
        go(); await p;
        assert.ok(what === 'rolle' ? c.granted[V18] : (c.pinged[V18] || []).includes(R_PING), what);
    }
});

test('🔞 A1/A2: Rot und Safeword sind samt offenem Ping-Entzug sofort gespeichert; nach Neustart holt der Takt es nach', async () => {
    for (const cmd of ['ampel', 'safeword']) {
        const w = ready(), c = w.A.cfg(G); c.pingScanDone = true;
        w.stall = m => (m === 'DELETE' ? new Promise(() => {}) : undefined);
        w.A.H[cmd](w.it(V18, C_NSFW, cmd), cmd === 'ampel' ? { farbe: 'rot' } : {}); await tickle();
        const disk = JSON.parse(fs.readFileSync(w.store.file(G), 'utf8')).adult;
        assert.ok(cmd === 'ampel' ? disk.lights[V18] === 'rot' : disk.safe[V18] > Date.now(), cmd + ' gespeichert');
        assert.ok(disk.retry[V18] && disk.pinged[V18].includes(R_PING), cmd + ' offener Entzug gespeichert');
        const seen = [];
        const A2 = adultMod.create({ rest: async (m, r) => { seen.push(m + ' ' + r); return {}; }, log: () => {}, store: new Store(w.store.dir), site: { call: async a => (a === 'nsfw_state' ? { on: true } : { verified: [V18] }) }, botId: () => 'BOT' });
        await A2.tick(Date.now() + 36e5);
        assert.ok(seen.includes('DELETE /guilds/' + G + '/members/' + V18 + '/roles/' + R_PING), cmd);
    }
});

test('🔞 S4: alter Merker aus 2.25.1 zählt nicht – es wird einmal neu gesucht', async () => {
    const { w, A, scans } = scanWorld(() => []);
    w.A.cfg(G).pingsScanned = true;
    await A.sitePanic(); await A.sitePanic();
    assert.strictEqual(scans(), 1);
});

test('🔞 S3: Telegram wird entfernt, auch während ein Discord-Entzug hängt', async () => {
    const w = ready(), c = w.A.cfg(G); c.granted[V18] = Date.now();
    const out = [], file = path.join(w.store.dir, 'tg18.json');
    fs.writeFileSync(file, JSON.stringify({ members: { '-100123': { 42: 1 } } }));
    const A = adultMod.create({ rest: w.rest, log: () => {}, store: w.store, site: { call: async () => ({ on: true }) }, botId: () => 'BOT', tgFile: file, telegramAdultChats: '-100123' });
    A.tgBind({ remove: async (c2, u) => out.push(u), isAdmin: async () => false });
    let go; const gate = new Promise(r => { go = r; });
    w.stall = m => (m === 'DELETE' ? gate : undefined);
    const p = A.sitePanic(); await tickle();
    assert.deepStrictEqual(out, ['42']);
    go(); await p;
});
