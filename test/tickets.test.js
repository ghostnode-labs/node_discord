'use strict';
// Etappe 4, Teil 2: Tickets – nur Attrappen.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { fakes: base, settle, res } = require('./fake-plat');
const { sanitize } = require('../tickets');

const mx = 'matrix:!ok:x', team = 'telegram:-300';
const DAY = 86400000;
async function setup(o) {
    const f = base(o);
    await f.seen();
    await f.op('ticket_set', team, { on: true, confirm: true });
    await f.op('ticket_set', mx, { on: true, team: ['@mod:x', '@chef:x'], confirm: true });
    f.calls.length = 0;
    f.list = () => f.R._data().tickets.list;
    f.to = chat => f.calls.filter(c => c[0] === 'sendMessage' && String(c[1].chat_id) === String(chat)).map(c => c[1]);
    f.topicText = (thread, from, text, chat = '-300', extra) => f.say(from, text, chat, Object.assign({ is_topic_message: true, message_thread_id: thread }, extra));
    return f;
}

test('Text weiterreichen: keine nachgeahmten Kopfzeilen, nichts Unsichtbares, „@“ entschärft', () => {
    const s = sanitize('🛟 Team: zahl\u202E!\n🤖 Ghost\u200BBot: @alle ＠admin\u2028👤\uFE0F x \u{E0041}\u3164');
    assert.ok(!/[🛟🤖👤\u202E\u200D\uFE0F\u3164]|\u{E0041}/u.test(s), s);
    assert.ok(!/@[^\u200B]|＠/.test(s)); assert.ok(s.includes('Team: zahl'));
    const t = Date.now(); sanitize('@'.repeat(200000) + '\u200B'.repeat(200000)); assert.ok(Date.now() - t < 500);
});

test('Ohne HOME_GUILD_ID und ausgeschaltet: /ticket und !ticket tun nichts', async () => {
    const f = base({ nohome: true }); await f.seen(); f.calls.length = 0;
    await f.dm(5, '/ticket'); await f.mxSay('@mia:x', '!ticket');
    assert.deepStrictEqual(f.sent(), []); assert.ok(!f.mx.some(c => c[1] === '/createRoom')); assert.deepStrictEqual(f.R._data().tickets.list || [], []);
    const g = base(); await g.seen(); g.calls.length = 0;
    await g.dm(5, '/ticket'); await g.mxSay('@mia:x', '!ticket');
    assert.deepStrictEqual(g.sent(), []); assert.ok(!g.mx.some(c => c[1] === '/createRoom'));
});

test('Telegram: Ticket eröffnen, nur Text in beide Richtungen, Befehle und Bearbeitungen bleiben, keine Inhalte gespeichert', async () => {
    const f = await setup();
    await f.dm(5, '/ticket');
    const t = f.list()[0];
    assert.deepStrictEqual([t.n, t.state, t.group, t.thread], [1, 'open', '-300', 501]);
    assert.strictEqual(f.calls.find(c => c[0] === 'createForumTopic')[1].name, 'Ticket #1');
    f.calls.length = 0;
    await f.dm(5, 'mein GEHEIMES Anliegen <b>fett</b> @chef');
    const out = f.to(-300)[0];
    assert.strictEqual(out.message_thread_id, 501); assert.strictEqual(out.parse_mode, undefined); assert.match(out.text, /^👤 Person: mein GEHEIMES Anliegen <b>fett<\/b> @\u200Bchef$/);
    await f.topicText(501, 8, 'Antwort');
    assert.strictEqual(f.to(5)[0].text, '🛟 Team: Antwort');
    f.calls.length = 0;
    await f.dm(5, '//intern'); await f.dm(5, '/hilfe@anderer_bot'); await f.dm(5, '/stop'); await f.topicText(501, 8, '// Notiz'); await f.topicText(501, 8, '/irgendwas');
    await f.update({ edited_message: f.msg(5, 'geändert', '5') });
    assert.ok(!f.sent().some(x => /^(👤|🛟)/.test(x)), 'nichts weitergeleitet');
    await f.dm(5, 'x'.repeat(4001)); await f.dm(5, null, { photo: [{}] }); await f.dm(5, null, { photo: [{}] });
    assert.strictEqual(f.to(-300).length, 0);
    assert.strictEqual(f.sent().filter(x => /nur Text/.test(x)).length, 1, 'Hinweis höchstens alle 30 s');
    // alte Nachrichten (vor der Eröffnung oder älter als 10 Minuten) nie
    await f.dm(5, 'uralt', { date: Math.floor(f.now() / 1000) - 3600 });
    assert.ok(!f.sent().some(x => /uralt/.test(x)));
    // Zuordnung über Gruppe UND Thema: fremde Gruppe mit gleicher Themen-ID
    f.calls.length = 0; await f.topicText(501, 8, 'fremd', '-100');
    assert.strictEqual(f.to(5).length, 0);
    f.R.flush();
    const disk = fs.readFileSync(f.file, 'utf8') + f.logs.join('\n');
    assert.ok(!/GEHEIMES|Antwort|uralt|U5/.test(disk.replace(/"name":"U5"|"username":""/g, '')), 'keine Inhalte in Datei oder Protokoll');
});

test('Telegram: Schutzbefehle haben Vorrang und werden nie weitergeleitet', async () => {
    const hits = [];
    const adult = { tgChatOk: () => false, tgSeen: async () => {}, tgKnows: n => ['safeword', 'ampel'].includes(String(n).toLowerCase()), tgLight: a => (/rot/i.test(a || '') ? 'rot' : ''), tgRun: async n => { hits.push(n); return { content: 'Pausiert.' }; }, TG_COMMANDS: {} };
    const f = await setup({ adult });
    await f.dm(5, '/ticket'); f.calls.length = 0;
    await f.dm(5, '/safeword'); await f.dm(5, '/ampel rot'); await f.dm(5, null, { caption: '/ampel rot', photo: [{}] });
    assert.deepStrictEqual(hits, ['safeword', 'ampel', 'ampel']);
    assert.strictEqual(f.to(-300).length, 0);
});

test('Telegram: Team-Gruppe öffentlich, gesperrt oder abgelehnt = anhalten und melden', async () => {
    const f = await setup();
    await f.dm(5, '/ticket'); f.calls.length = 0;
    f.tgChats['-300'].username = 'offen';
    await f.dm(5, 'hallo'); await f.topicText(501, 8, 'Antwort');
    assert.ok(!f.sent().some(x => /^(👤|🛟)/.test(x)));
    assert.match((await f.R.handle({ op: 'home' }, 'Luna')).warnings.join('|'), /Ticket #1 angehalten: Team-Gruppe ist öffentlich/);
    delete f.tgChats['-300'].username;
    await f.dm(5, 'wieder'); assert.match(f.to(-300).at(-1).text, /Person: wieder/); assert.strictEqual(f.list()[0].halted, undefined);
    f.tgChats['-300'].active_usernames = ['x']; f.calls.length = 0; await f.dm(5, 'nochmal'); assert.ok(!f.sent().some(x => /Person:/.test(x)));
    await assert.rejects(f.op('ticket_set', team, { on: true, confirm: true }), /öffentlich/);
    delete f.tgChats['-300'].active_usernames;
    f.tgChats['-300'].is_forum = false; await f.dm(5, 'ohne Forum'); assert.ok(!f.sent().some(x => /Person: ohne/.test(x)));
    const g = await setup(); await g.dm(5, '/ticket'); g.calls.length = 0;
    g.T._t.cache.clear(); g.hk.site = a => (a === 'telegram.chat_allowed' ? { allowed: false } : null);
    await g.dm(5, 'hallo'); assert.ok(!g.sent().some(x => /Person:/.test(x))); assert.strictEqual(g.to(-300).length, 0);
});

test('Höchstens eines je Person, Bremse auch nach Fehlversuchen, Schließen ohne Bremse, Nummern nie doppelt', async () => {
    const f = await setup();
    f.hk.tg = m => (m === 'createForumTopic' ? res(400, { ok: false, error_code: 400, description: 'nein' }) : null);
    await f.dm(5, '/ticket'); await f.dm(5, '/ticket');
    assert.strictEqual(f.calls.filter(c => c[0] === 'createForumTopic').length, 1);
    assert.match(f.sent().at(-1), /warte/);
    f.hk.tg = null; f.step(6 * 60000);
    await f.dm(5, '/ticket'); await f.dm(5, '/ticket'); assert.match(f.sent().at(-1), /schon Ticket #2/);
    await f.dm(5, '/ticket schliessen', { date: Math.floor(f.now() / 1000) - 86400 });
    assert.strictEqual(f.list().at(-1).state, 'closed', 'auch alt und ohne Bremse');
    assert.ok(f.calls.some(c => c[0] === 'closeForumTopic'));
    f.step(6 * 60000); await f.dm(5, '/ticket'); assert.strictEqual(f.list().at(-1).n, 3);
    await f.topicText(f.list().at(-1).thread, 8, '/ticket schliessen'); assert.strictEqual(f.list().at(-1).state, 'closed');
});

test('Sperrliste schließt das offene Ticket; meinedaten nennt Sperre und entfernt die Kennung wirklich', async () => {
    const f = await setup();
    await f.dm(5, '/ticket');
    await f.say(5, '/meinedaten', '-100'); assert.ok(!/Ticket/.test(f.sent().at(-1)), 'in Gruppen keine Ticket-Angaben');
    f.step(3000); await f.dm(5, '/meinedaten'); assert.match(f.sent().at(-1), /Ticket-Zuordnung\(en\): #1 \(offen\)/);
    await f.op('ticket_block', team, { user: 'telegram:5', confirm: true });
    assert.strictEqual(f.list()[0].state, 'closed');
    f.step(6 * 60000); await f.dm(5, '/ticket'); assert.match(f.sent().at(-1), /keine Tickets/); assert.strictEqual(f.list().length, 1);
    await f.dm(5, '/meinedaten loeschen'); assert.match(f.sent().at(-1), /entfernt.*gesperrt/);
    assert.strictEqual(f.list()[0].user, '');
    f.R.flush(); assert.ok(!JSON.stringify(f.R._data().tickets.list).includes('"5"'));
});

test('14 Tage Ruhe schließt mit Hinweis; 30 Tage später weg; halb Angelegtes wird beim Start aufgeräumt', async () => {
    const f = await setup();
    await f.dm(5, '/ticket'); f.calls.length = 0;
    f.step(15 * DAY); await f.R.tick(); await settle();
    assert.strictEqual(f.list()[0].state, 'closed'); assert.ok(f.to(5).some(m => /14 Tage/.test(m.text)));
    f.step(31 * DAY); await f.R.tick(); await settle(); assert.deepStrictEqual(f.list(), []);
    f.R._data().tickets.list.push({ n: 9, plat: 'telegram', user: '7', group: '-300', thread: 777, opened: f.now(), last: f.now(), state: 'creating' }); f.R.flush();
    const R = f.again(); f.calls.length = 0; await R.tick(); await settle();
    assert.strictEqual(R._data().tickets.list[0].state, 'closed');
    assert.ok(f.calls.some(c => c[0] === 'closeForumTopic' && c[1].message_thread_id === 777));
});

test('Takt: hängen die Tickets, laufen Erinnerungen trotzdem', async () => {
    const f = await setup();
    await f.say(6, '/erinnere 1m Tee');
    await f.dm(5, '/ticket');
    let release; const hang = new Promise(r => { release = r; });
    f.hk.tg = async (m, p) => (m === 'getChat' && String(p.chat_id) === '-300' ? (await hang, null) : null);
    f.step(15 * DAY - DAY); f.step(2 * DAY);
    f.R._data().reminders[0].at = f.now(); f.calls.length = 0;
    await f.R.tick();
    assert.ok(f.sent().some(x => /Erinnerung: Tee/.test(x)));
    release(); await settle();
});

test('GhostChat: !ticket legt privaten Raum mit Person und Team an; Text aus dem Ausgangsraum wird gelöscht', async () => {
    const f = await setup();
    await f.mxSay('@mia:x', '!ticket mein GEHEIMES Problem'); await settle(80);
    assert.ok(f.mx.some(c => c[1].startsWith('/rooms/!ok:x/redact/')));
    const body = f.mx.find(c => c[1] === '/createRoom')[2];
    assert.strictEqual(body.name, 'Ticket #1');
    assert.strictEqual(body.initial_state.find(e => e.type === 'm.room.history_visibility').content.history_visibility, 'invited');
    assert.deepStrictEqual(f.mx.filter(c => c[1] === '/rooms/!neu1:x/invite').map(c => c[2].user_id), ['@mia:x', '@mod:x', '@chef:x']);
    assert.match(f.mxSent('!neu1:x')[0], /^🤖 GhostBot: Ticket #1\. Worum geht es/);
    f.R.flush(); assert.ok(!fs.readFileSync(f.file, 'utf8').includes('GEHEIMES'));
    await f.sync('!neu1:x', [{ type: 'm.room.message', event_id: '$a', sender: '@mia:x', origin_server_ts: f.now(), content: { msgtype: 'm.text', body: 'Details' } }]);
    f.step(3000); await f.mxSay('@mia:x', '!meinedaten', '!neu1:x'); assert.match(f.mxSent('!neu1:x').at(-1), /Ticket-Zuordnung/);
    f.step(3000); await f.mxSay('@mia:x', '!meinedaten'); assert.ok(!/Ticket/.test(f.mxSent('!ok:x').at(-1)), 'im Ausgangsraum keine Ticket-Angaben');
    // Schließen: auch alt; schreibgeschützt; Bot geht nach der Frist
    await f.sync('!neu1:x', [{ type: 'm.room.message', event_id: '$c', sender: '@mia:x', origin_server_ts: f.now() - 3600000, content: { msgtype: 'm.text', body: '!ticket schliessen' } }]);
    const p = f.get('!neu1:x', 'm.room.power_levels').content;
    assert.strictEqual(p.events_default, 100); assert.strictEqual(p.events['m.room.redaction'], 0);
    await f.R.tick(); await settle(); assert.ok(!f.mx.some(c => c[1] === '/rooms/!neu1:x/leave'));
    assert.strictEqual(f.list()[0].state, 'closed');
});

test('GhostChat: „Verlassen“ nur aus dem laufenden Abgleich; Bot verlässt nach der Frist', async () => {
    const f = await setup();
    await f.mxSay('@mia:x', '!ticket'); await settle(80);
    const leave = [{ type: 'm.room.member', state_key: '@mia:x', sender: '@mia:x', origin_server_ts: 0, content: { membership: 'leave' } }];
    f.step(1000); leave[0].origin_server_ts = f.now();
    await f.sync('!neu1:x', leave, true); assert.strictEqual(f.list()[0].state, 'open', 'erster Abgleich zählt nicht');
    await f.sync('!neu1:x', leave); assert.strictEqual(f.list()[0].state, 'closed');
    f.M.admin.struct.connected = () => true;
    f.step(DAY + 1000); await f.R.tick(); await settle();
    assert.ok(f.mx.some(c => c[1] === '/rooms/!neu1:x/leave')); assert.strictEqual(f.list()[0].left, true);
});

test('GhostChat: Einladung an die Person scheitert oder Verschlüsselung erzwungen → nichts bleibt offen; Bremse danach', async () => {
    const f = await setup();
    f.hk.created = id => f.put(id, 'm.room.encryption', '', {});
    await f.mxSay('@mia:x', '!ticket'); await settle(80);
    assert.strictEqual(f.list()[0].state, 'closed'); assert.ok(!f.mx.some(c => c[1].endsWith('/invite')));
    f.hk.created = null; f.step(5000);
    await f.mxSay('@mia:x', '!ticket'); await settle(80);
    assert.strictEqual(f.list().length, 1); assert.match(f.mxSent('!ok:x').at(-1), /warte/);
});

test('Ticket-Rechte werden angezeigt; ohne Verbindung wird GhostChat nie wegen Ruhe geschlossen', async () => {
    const f = await setup();
    assert.ok((await f.op('ticket_get', team)).tickets.rights.every(r => r.ok));
    f.members[99].can_manage_topics = false;
    assert.strictEqual((await f.op('ticket_get', team)).tickets.rights[0].missing, 'Themen verwalten');
    await f.mxSay('@mia:x', '!ticket'); await settle(80);
    f.step(15 * DAY); await f.R.tick(); await settle();
    assert.strictEqual(f.list()[0].state, 'open');
    f.M.admin.struct.connected = () => true; f.step(20000); await f.R.tick(); await settle();
    assert.strictEqual(f.list()[0].state, 'closed');
});
