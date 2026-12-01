'use strict';
/* Check-in (checkin.js) – nur mit nachgebauter Discord-API, nie gegen echte Server */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const { create } = require('../checkin');
const { create: createServer, P } = require('../server');
const { inviteUrl, BOT_PERMS } = require('../dashboard');

const G = '111111111111111111', CH = '500000000000000001', CH_LOCK = '500000000000000002', BOT = '900000000000000001';
const MGR = '700000000000000001', USER = '700000000000000002', OTHER = '700000000000000003', NOPERM = '700000000000000004';
const R_TEAM = '600000000000000001', R_ANS = '600000000000000002', R_CK = '600000000000000003', R_MGR = '600000000000000004';
const perm = (...b) => String(b.reduce((a, x) => a | x, 0n));

function setup(opts = {}) {
    const calls = []; let n = 1000;
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-ck-')));
    const roles = [{ id: G, name: '@everyone', permissions: perm(P.VIEW, P.SEND, P.EMBED), position: 0 }, { id: R_TEAM, name: 'Team', permissions: '0', position: 1, mentionable: true },
        { id: R_ANS, name: 'Antwort', permissions: '0', position: 2 }, { id: R_CK, name: 'Check-in', permissions: '0', position: 3 }, { id: R_MGR, name: 'Verwalter', permissions: perm(P.GUILD), position: 4 }];
    const members = { [MGR]: [R_MGR], [USER]: [R_TEAM], [OTHER]: [], [NOPERM]: [] };
    let list = opts.members || [];
    const channels = [{ id: CH, name: 'team', type: 0, position: 1, permission_overwrites: [] }, { id: CH_LOCK, name: 'zu', type: 0, position: 2, permission_overwrites: [{ id: G, type: 0, allow: '0', deny: perm(P.SEND) }] }];
    const state = { threadFail: false, membersFail: false };
    const rest = async (m, route, body) => {
        calls.push({ m, route, body });
        const r = route.split('?')[0];
        if (r === '/guilds/' + G) return { id: G, owner_id: '700000000000000000', roles };
        let x = /^\/guilds\/\d+\/members\/(\d+)$/.exec(r);
        if (x) return members[x[1]] ? { user: { id: x[1] }, roles: members[x[1]] } : Promise.reject(new Error('Discord GET x: HTTP 404'));
        if (r === '/guilds/' + G + '/channels') return channels;
        if (r === '/guilds/' + G + '/members') { if (state.membersFail) throw new Error('Discord GET: HTTP 403 – Missing Access'); return route.includes('after=0') ? list : []; }
        x = /^\/channels\/(\d+)$/.exec(r);
        if (x && m === 'GET') return { id: x[1], guild_id: G, type: 11, parent_id: CH };
        if (/\/threads$/.test(r)) { if (state.threadFail) throw new Error('Discord POST: HTTP 403'); return { id: '8' + String(++n).padStart(17, '0') }; }
        if (m === 'POST' && /\/messages$/.test(r)) return { id: '7' + String(++n).padStart(17, '0') };
        return {};
    };
    const log = () => {};
    const ck = create({ rest, log, store });
    const S = createServer({ rest, store, log });
    S.extend(ck.actions(S.helpers));
    return { ck, S, store, calls, state, setMembers: l => { list = l; }, roles };
}
const member = (id, roles = [], permissions = '0') => ({ user: { id, username: 'u' + id.slice(-2), global_name: 'Name' + id.slice(-2) }, roles, permissions });
const comp = (gid, cid, mem) => ({ guild_id: gid, member: mem, data: { custom_id: cid }, type: 3 });
const modalIt = (mem, cid, vals) => ({ guild_id: G, channel_id: CH, member: mem, data: { custom_id: cid, components: Object.entries(vals).map(([k, v]) => ({ type: 1, components: [{ type: 4, custom_id: k, value: v }] })) } });
const form = { name: 'Teammeeting', when: 'Sa, 20:00', location: 'Weltraum', details: 'Bitte Badge mitbringen' };
const lastPatch = (calls, re) => calls.filter(c => c.m === 'PATCH' && re.test(c.route)).pop();

test('Einbetten: Standardtexte, Zähler, Felder, Knöpfe, Farbe', async () => {
    const { ck, store } = setup();
    const { item } = await ck.post(G, Object.assign({ channel: CH }, form), 'Luna');
    const e = ck._test.embed(item);
    assert.strictEqual(e.title, '🛡️ SECURITY CHECK-IN: Teammeeting');
    assert.strictEqual(e.description, 'Hallo Team! Bitte gebt über die Buttons eure Rückmeldung zur Security-Präsenz.\n\n**Weitere Infos:**\nBitte Badge mitbringen');
    assert.strictEqual(e.color, 0x292536);
    assert.deepStrictEqual(e.fields.map(f => [f.name, f.inline]), [['📅 Event-Details', true], ['📊 Rückmeldungen', true]]);
    assert.strictEqual(e.fields[0].value, '**Event:** Teammeeting\n**Beginn:** Sa, 20:00\n**Ort:** Weltraum');
    assert.strictEqual(e.fields[1].value, '✅ Pünktlich: 0\n🕒 Später / auf Abruf: 0\n❌ Nicht verfügbar: 0');
    assert.strictEqual(e.footer.text, 'Nutze „Grund / bearbeiten“, um eine Notiz hinzuzufügen oder deine Antwort zu ändern.');
    const b = ck._test.buttons(item)[0].components;
    assert.deepStrictEqual(b.map(x => x.style), [3, 1, 4, 2]);
    assert.ok(b.every(x => !x.disabled));
    assert.strictEqual(store.get(G).checkins.items[item.id].name, 'Teammeeting');
});

test('Posten: Thread + Übersicht, Thread-Fehler wird gemeldet, Rollen-Erwähnung nur gezielt', async () => {
    const { ck, calls, state } = setup();
    const r = await ck.post(G, Object.assign({ channel: CH, role: R_TEAM }, form), 'Luna');
    assert.ok(r.threadOk && r.item.thread && r.item.summary);
    const first = calls.find(c => c.m === 'POST' && c.route === '/channels/' + CH + '/messages');
    assert.strictEqual(first.body.content, '<@&' + R_TEAM + '>'); assert.deepStrictEqual(first.body.allowed_mentions, { roles: [R_TEAM] });
    const th = calls.find(c => /threads$/.test(c.route)); assert.strictEqual(th.body.name, 'Check-in: Teammeeting'); assert.strictEqual(th.body.auto_archive_duration, 1440);
    const sum = calls.find(c => c.route === '/channels/' + r.item.thread + '/messages');
    assert.match(sum.body.content, /^## 📋 Check-in: Teammeeting\n📅 Sa, 20:00 · 📍 Weltraum\n✅ Pünktlich: 0 {2}\| {2}🕒 Später\/Abruf: 0 {2}\| {2}❌ Nicht verfügbar: 0\n\nNoch keine Rückmeldungen\. Nutzt die Buttons im Event-Embed\.$/);
    assert.deepStrictEqual(sum.body.allowed_mentions, { parse: [] });
    state.threadFail = true;
    const r2 = await ck.post(G, Object.assign({ channel: CH }, form), 'Luna');
    assert.strictEqual(r2.threadOk, false); assert.ok(r2.item.msg);
});

test('/checkin: nur mit Recht oder Check-in-Rolle, Formular mit 4 Feldern, Modal-Antwort postet im aktuellen Kanal', async () => {
    const { ck, calls, state } = setup();
    assert.strictEqual(ck.onCommand({ guild_id: G, member: member(OTHER) }).data.flags, 64);
    const m = ck.onCommand({ guild_id: G, member: member(MGR, [], String(P.EVENTS)) });
    assert.strictEqual(m.type, 9); assert.strictEqual(m.data.title, 'Neues Event erstellen');
    const inputs = m.data.components.map(r => r.components[0]);
    assert.deepStrictEqual(inputs.map(i => [i.label, i.style, i.required, i.max_length]), [['Eventname', 1, true, 100], ['Datum und Uhrzeit', 1, true, 100], ['Ort / Treffpunkt', 1, true, 100], ['Weitere wichtige Infos', 2, false, 500]]);
    ck.state(G).cfg.role = R_CK;
    assert.strictEqual(ck.onCommand({ guild_id: G, member: member(OTHER, [R_CK]) }).type, 9, 'Check-in-Rolle genügt');
    const res = await ck.onModal(modalIt(member(MGR, [], String(P.GUILD)), 'ck:new', { name: 'Treffen', when: 'morgen', location: 'Hof', details: '' }));
    assert.match(res.data.content, /gepostet/);
    assert.ok(calls.some(c => c.route === '/channels/' + CH + '/messages' && c.m === 'POST'));
    assert.strictEqual((await ck.onModal(modalIt(member(OTHER), 'ck:new', { name: 'x', when: 'y', location: 'z' }))).data.flags, 64, 'ohne Recht abgelehnt');
    state.threadFail = true;
    assert.match((await ck.onModal(modalIt(member(MGR, [], String(P.GUILD)), 'ck:new', { name: 'T2', when: 'a', location: 'b' }))).data.content, /Thread konnte nicht erstellt werden/);
});

test('Antworten: setzen, ändern, Grund bearbeiten, Zähler und Übersicht ohne Ping, Protokoll', async () => {
    const { ck, calls, store } = setup();
    const { item } = await ck.post(G, Object.assign({ channel: CH }, form), 'Luna');
    const mem = member(USER, [R_TEAM]);
    let r = await ck.onComponent(comp(G, 'ck:s:' + item.id + ':p', mem));
    assert.strictEqual(r.type, 4); assert.strictEqual(r.data.flags, 64);
    assert.strictEqual(r.data.content, 'Dein Check-in für **Teammeeting** wurde gespeichert: **pünktlich**.');
    assert.strictEqual(lastPatch(calls, new RegExp('/channels/' + CH + '/messages/')).body.embeds[0].fields[1].value.split('\n')[0], '✅ Pünktlich: 1');
    r = await ck.onComponent(comp(G, 'ck:s:' + item.id + ':l', mem));
    const e = lastPatch(calls, new RegExp('/channels/' + CH + '/messages/')).body.embeds[0];
    assert.strictEqual(e.fields[1].value, '✅ Pünktlich: 0\n🕒 Später / auf Abruf: 1\n❌ Nicht verfügbar: 0');
    assert.ok(calls.some(c => c.m === 'POST' && c.route === '/channels/' + item.thread + '/messages' && c.body.content === '🕒 Name02 → später / auf Abruf'), 'Protokollzeile');
    // Formular öffnen: Auswahl-Feld im Label mit aktuellem Status vorbelegt
    const mo = await ck.onComponent(comp(G, 'ck:n:' + item.id, mem));
    assert.strictEqual(mo.type, 9); assert.strictEqual(mo.data.title, 'Check-in bearbeiten / Grund');
    const sel = mo.data.components[0].component;
    assert.strictEqual(sel.type, 3); assert.strictEqual(sel.options.find(o => o.default).value, 'später / auf Abruf');
    assert.strictEqual(mo.data.components[1].components[0].max_length, 500);
    // Antwort aus dem Formular (Label-Hülle mit Auswahl)
    const sub = { guild_id: G, member: mem, data: { custom_id: 'ck:note:' + item.id, components: [{ type: 18, component: { type: 3, custom_id: 'status', values: ['nicht verfügbar'] } }, { type: 1, components: [{ type: 4, custom_id: 'note', value: 'Krank' }] }] } };
    r = await ck.onModal(sub);
    assert.strictEqual(r.data.content, 'Dein Check-in für **Teammeeting** wurde gespeichert: **nicht verfügbar** — Grund: Krank.');
    const sm = lastPatch(calls, new RegExp('/channels/' + item.thread + '/messages/'));
    assert.match(sm.body.content, /\n• <@700000000000000002> \(\*\*Name02\*\*\) — nicht verfügbar — Grund: Krank \(bearbeitet\)$/);
    assert.deepStrictEqual(sm.body.allowed_mentions, { parse: [] });
    assert.strictEqual(store.get(G).checkins.items[item.id].resp[USER].edited, true);
    // Textfeld als Rückfall
    r = await ck.onModal(modalIt(mem, 'ck:note:' + item.id, { status: 'pünktlich', note: '' }));
    assert.match(r.data.content, /\*\*pünktlich\*\*/);
    assert.strictEqual((await ck.onComponent(comp(G, 'ck:s:zzzzzz:p', mem))).data.content, 'Dieser Check-in ist abgelaufen oder nicht mehr verfügbar.');
});

test('Antwort-Rollen, Protokoll aus, Schließen sperrt Knöpfe, Schließzeit, Aufräumen, Höchstzahl', async () => {
    const { ck, calls, store } = setup();
    ck.state(G).cfg.log = false;
    const { item } = await ck.post(G, Object.assign({ channel: CH, answer_roles: [R_ANS], close_at: Date.now() + 1000 }, form), 'Luna');
    assert.match((await ck.onComponent(comp(G, 'ck:s:' + item.id + ':p', member(USER, [R_TEAM])))).data.content, /nicht zu den Rollen/);
    const before = calls.length;
    await ck.onComponent(comp(G, 'ck:s:' + item.id + ':p', member(OTHER, [R_ANS])));
    assert.ok(!calls.slice(before).some(c => c.m === 'POST' && c.route === '/channels/' + item.thread + '/messages'), 'kein Protokoll bei „aus“');
    await ck.tick(Date.now() + 5000);
    assert.strictEqual(item.closed, true);
    const p = lastPatch(calls, new RegExp('/channels/' + CH + '/messages/')).body;
    assert.ok(p.components[0].components.every(x => x.disabled)); assert.ok(p.embeds[0].fields.some(f => f.value === '🔒 Geschlossen'));
    assert.match((await ck.onComponent(comp(G, 'ck:s:' + item.id + ':p', member(OTHER, [R_ANS])))).data.content, /geschlossen/);
    // Aufräumen nach 30 Tagen
    item.closed_at = Date.now() - 31 * 86400000; ck.prune(G);
    assert.strictEqual(store.get(G).checkins.items[item.id], undefined);
    // Höchstzahl offener Check-ins
    for (let i = 0; i < 50; i++) ck.state(G).items['x' + i] = { id: 'x' + i, closed: false, created: Date.now(), resp: {} };
    await assert.rejects(ck.post(G, Object.assign({ channel: CH }, form), 'x'), /Maximal 50/);
});

test('Team-Rolle: Offene, Kürzung, Erinnerung in Paketen, Hinweis ohne Mitglieder-Recht', async () => {
    const t = setup();
    const many = Array.from({ length: 120 }, (_, i) => ({ user: { id: '71000000000' + String(1000000 + i), username: 'm' + i }, roles: [R_TEAM] }));
    many.push({ user: { id: '7200000000000000001', username: 'bot', bot: true }, roles: [R_TEAM] }, { user: { id: '7200000000000000002', username: 'fremd' }, roles: [] });
    t.setMembers(many);
    t.ck.state(G).cfg.team_role = R_TEAM;
    const { item } = await t.ck.post(G, Object.assign({ channel: CH }, form), 'Luna');   // Server-Standard greift
    assert.strictEqual(item.team_role, R_TEAM);
    const first = t.calls.find(c => c.m === 'POST' && c.route === '/channels/' + item.thread + '/messages').body.content;
    assert.match(first, /\| {2}⏳ Offen: 120/); assert.ok(first.length <= 1950);
    assert.match(first, /⏳ Noch offen \(120\): <@710000000001000000>/); assert.match(first, / … und \d+ weitere$/, 'gekürzt');
    assert.match(t.calls.find(c => c.m === 'POST' && c.route === '/channels/' + CH + '/messages').body.embeds[0].fields[1].value, /⏳ Offen: 120$/);
    // eine Antwort verringert die Offenen
    const res = await t.ck.setStatus(G, item, '710000000001000000', 'M0', 'p');
    assert.ok(res);
    const open = t.ck._test.openOf(item, await t.ck._test.team(G, item, 999999));
    assert.strictEqual(open.length, 119);
    // Erinnerung: genau die Offenen, höchstens 50 je Nachricht
    t.calls.length = 0;
    const n = await t.ck.remind(G, item);
    assert.strictEqual(n, 119);
    const msgs = t.calls.filter(c => c.m === 'POST' && c.route === '/channels/' + item.thread + '/messages');
    assert.deepStrictEqual(msgs.map(c => c.body.allowed_mentions.users.length), [50, 50, 19]);
    assert.ok(msgs.every(c => c.body.content.length <= 2000));
    assert.ok(!msgs.some(c => c.body.allowed_mentions.users.includes('710000000001000000')));
    // Mitgliederliste nicht lesbar → klarer Hinweis, kein Absturz
    t.state.membersFail = true;
    const tm = await t.ck._test.team(G, Object.assign({}, item, { id: 'neu' }), 0);
    assert.strictEqual(tm.ok, false); assert.match(tm.err, /Server Members Intent/);
    assert.strictEqual(t.ck._test.openOf(item, tm), null);
    // Übersicht: Kürzung ohne Team-Rolle nicht nötig, mit wenigen Offenen vollständig
    const s = t.ck._test.summary(item, [{ id: '1' }, { id: '2' }]);
    assert.match(s, /⏳ Noch offen \(2\): <@1>, <@2>$/);
    // Erinnerung ohne Team-/Antwort-Rolle: nur Text
    const solo = (await t.ck.post(G, Object.assign({ channel: CH, team_role: '' }, form), 'L')).item;
    t.state.membersFail = false; t.calls.length = 0;
    assert.strictEqual(await t.ck.remind(G, solo), 0);
    assert.deepStrictEqual(t.calls.filter(c => c.m === 'POST')[0].body.allowed_mentions, { parse: [] });
});

test('Dashboard-Aktionen: anlegen, Rechte, Vorlagen, Schließen/Öffnen, Details, CSV, Einstellungen, Löschen', async () => {
    const t = setup();
    const s = { user: { id: MGR, name: 'Luna' }, via: 'ghostnode' };
    const call = (act, b) => t.S.handle(s, G, act, b);
    const c = await call('ck_create', Object.assign({ channel: CH, intro: 'Eigene Einleitung', answer_roles: [R_ANS], team_role: '' }, form));
    assert.ok(c.id);
    assert.strictEqual(t.calls.find(x => x.route === '/channels/' + CH + '/messages').body.embeds[0].description.startsWith('Eigene Einleitung'), true);
    await assert.rejects(call('ck_create', Object.assign({ channel: CH_LOCK }, form)), /Recht/, 'ohne Senden-Recht im Kanal');
    await assert.rejects(call('ck_create', Object.assign({ channel: CH, role: R_ANS }, form)), /@everyone erwähnen/, 'nicht erwähnbare Rolle');
    await assert.rejects(call('ck_create', Object.assign({ channel: CH, answer_roles: ['600000000000009999'] }, form)), /Unbekannte Rolle/);
    await assert.rejects(t.S.handle({ user: { id: NOPERM, name: 'x' } }, G, 'ck_create', form), /Recht/, 'Dashboard-Grundrecht fehlt');
    // Vorlagen
    let r = await call('ck_tpl_save', { tname: 'Security Teammeeting', name: 'Teammeeting', intro: 'Hi', channel: CH, answer_roles: [R_ANS] });
    assert.strictEqual(r.tpl.length, 1);
    r = await call('ck_tpl_save', { tname: 'security teammeeting', name: 'Neu' }); assert.strictEqual(r.tpl.length, 1, 'gleicher Name überschreibt'); assert.strictEqual(r.tpl[0].title, 'Neu');
    const st = await call('ck_state', {}); assert.strictEqual(st.items.length, 1); assert.strictEqual(st.tpl.length, 1);
    await call('ck_tpl_delete', { id: r.tpl[0].id }); await assert.rejects(call('ck_tpl_delete', { id: 'nix' }), /nicht gefunden/);
    // Antworten + Details + CSV (Formel- und Anführungszeichen-Schutz)
    const it = t.ck.state(G).items[c.id];
    t.ck.state(G).cfg.answer_roles = [];
    it.answer_roles = [];
    await t.ck.setStatus(G, it, USER, '=cmd|"x"', 'n', 'sagt "hi", ok');
    const d = await call('ck_detail', { id: c.id }); assert.strictEqual(d.responses[0].status, 'nicht verfügbar');
    const csv = (await call('ck_export', { id: c.id })).csv;
    assert.ok(csv.split('\r\n')[0] === '"Name","Discord-ID","Status","Grund","Zeit","Bearbeitet"');
    assert.match(csv, /"sagt ""hi"", ok"/); assert.ok(!/"=cmd/.test(csv), 'Formel wird entschärft'); assert.match(csv, /"'=cmd/);
    // Bearbeiten, Schließen, Öffnen, Erinnerung, Einstellungen
    await call('ck_edit', { id: c.id, name: 'Geändert', when: 'So' });
    assert.strictEqual(lastPatch(t.calls, new RegExp('/channels/' + CH + '/messages/')).body.embeds[0].title, '🛡️ SECURITY CHECK-IN: Geändert');
    await call('ck_close', { id: c.id }); assert.strictEqual(it.closed, true);
    await call('ck_close', { id: c.id, open: true }); assert.strictEqual(it.closed, false);
    assert.match((await call('ck_remind', { id: c.id })).msg, /Erinnerung/);
    r = await call('ck_cfg', { channel: CH, role: R_CK, team_role: R_TEAM, log: false, archive: 4320 });
    assert.deepStrictEqual([r.cfg.channel, r.cfg.role, r.cfg.team_role, r.cfg.log, r.cfg.archive], [CH, R_CK, R_TEAM, false, 4320]);
    await assert.rejects(call('ck_cfg', { archive: 5 }), /Archivierung/);
    await call('ck_delete', { id: c.id });
    assert.ok(t.calls.some(x => x.m === 'DELETE' && x.route === '/channels/' + CH + '/messages/' + it.msg));
    assert.strictEqual((await call('ck_state', {})).items.length, 0);
});

test('Einladungs-Adresse: nur App-ID, feste Rechte, Server vorwählbar', () => {
    const u = new URL(inviteUrl('123456789012345678'));
    assert.strictEqual(u.origin + u.pathname, 'https://discord.com/oauth2/authorize');
    assert.strictEqual(u.searchParams.get('client_id'), '123456789012345678'); assert.strictEqual(u.searchParams.get('scope'), 'bot applications.commands');
    const perms = BigInt(u.searchParams.get('permissions')); assert.strictEqual(String(perms), BOT_PERMS);
    assert.ok((perms & (1n << 35n)) !== 0n, 'öffentliche Threads erstellen (Check-in)'); assert.ok((perms & (1n << 3n)) === 0n, 'kein Administrator');
    const g = new URL(inviteUrl('1', '111111111111111111'));
    assert.strictEqual(g.searchParams.get('guild_id'), '111111111111111111'); assert.strictEqual(g.searchParams.get('disable_guild_select'), 'true');
    assert.ok(!inviteUrl('1', '12;x').includes('guild_id'));
});
