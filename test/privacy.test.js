'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const P = require('../privacy');

const G = '100', A = '111111111111111111', B = '222222222222222222', U = '999999999999999999', DAY = 86400000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nx-pv-'));
/** was ohne Tor nie auftauchen darf – weder als Schlüssel noch als Zahl oder Bezeichnung */
const VERRAET = /nsfw|SEXTAG|KARTENTEXT|geschützt|geschuetzt|Safeword|\bRot\b|Pause|18\s*\+|🔞|ampel|karte/i;
const unknown = () => Promise.reject(Object.assign(new Error('Unknown Member'), { status: 404, code: 10007 }));

/** Server mit Daten von zwei Personen; T = „jetzt“ */
function seed(store, T) {
    const d = store.get(G);
    d.meta = { name: 'Testserver', warn_from: T - DAY };
    d.xp[A] = { xp: 120, msgs: 3, last: T }; d.xp[B] = { xp: 5, msgs: 1, last: T };
    d.bdays[A] = '24.12';
    d.warns[A] = [{ by: B, reason: 'alt', at: T - 400 * DAY }, { by: B, reason: 'neu', at: T - 5 * DAY }];
    d.reminders = [{ id: 'r1', uid: A, ch: 'c', at: T + DAY, text: 'Kuchen' }, { id: 'r2', uid: B, ch: 'c', at: T + DAY, text: 'x' }];
    d.sugg = { m1: { by: A, text: 'Mehr Kekse', up: [B], down: [], at: T }, m2: { by: B, text: 'y', up: [A], down: [], at: T } };
    d.polls.p1 = { q: 'Pizza?', opts: ['Ja', 'Nein'], votes: { [A]: 1, [B]: 0 }, by: A, at: T };
    d.giveaways.g1 = { prize: 'Hut', entrants: [A, B], by: B, end: T + DAY, winners: 1 };
    d.tickets.t1 = { thread: 't1', user: A, at: T }; d.tickets.t2 = { thread: 't2', user: A, at: T, closed: T };
    d.checkins = { items: { c1: { name: 'Abend', resp: { [A]: { s: 'p', name: 'Anna', note: 'geheim', at: T }, [B]: { s: 'n', name: 'Ben', at: T } } } } };
    d.temp = { ch9: A };
    d.adult = { on: true, cards: { [A]: { text: 'KARTENTEXT', at: T } }, lights: { [A]: 'rot' }, safe: { [A]: T + 3600000 }, granted: { [A]: T }, events: {}, audit: [{ at: T, by: A, what: 'Safeword genutzt' }] };
    d.nexus = { sup_granted: { [A]: T }, vs: { granted: { [A]: { r1: T } }, log: [{ at: T, what: 'Rolle 5 an ' + A + ' vergeben' }] } };
    d.wsite = { log: [{ at: T, uid: A, user: 'Anna', what: 'wetter' }, { at: T, uid: A, user: 'Anna', what: 'nsfw', note: 'quelle SEXTAG_x' }, { at: T, uid: B, user: 'Ben', what: 'wetter' }] };
    d.gnban = { bans: { [A]: { ref: 'gn-ban-1', reason: 'GhostNode: Belästigung', until: 0, at: T } }, log: [{ at: T, what: 'Bann ' + A + ' (gn-ban-1) dauerhaft' }] };
    return d;
}
const it = (uid, extra = {}, name = 'Anna') => Object.assign({ guild_id: G, channel_id: 'c1', member: { user: { id: uid, username: name }, roles: [] } }, extra);
const mk = (store, T, extra = {}) => P.create(Object.assign({ rest: async () => ({}), log: () => {}, store, now: () => (typeof T === 'function' ? T() : T) }, extra));
const fileOf = r => JSON.parse(r.files[0].data.toString());

test('/meine-daten: eigene Daten als Datei, fremde nie; ohne Tor verrät nichts den geschützten Bereich', async () => {
    const store = new Store(tmp()), T = Date.now(); seed(store, T);
    let gate = '🔞 nein';
    const pv = mk(store, T, { adult: { check: async () => gate } });
    const r = await pv.command(it(A), 'anzeigen'), file = fileOf(r);
    assert.strictEqual(r.data.flags, 64);
    assert.ok(file.daten.level.xp === 120 && file.daten.verwarnungen.length === 2 && file.daten.check_ins[0].grund === 'geheim');
    assert.ok(file.daten.bann.aktenzeichen === 'gn-ban-1' && /Belästigung/.test(file.daten.bann.grund) && file.daten.bann_verlauf.length === 1 && file.daten.rollen_abgleich_verlauf.length === 1);
    const raw = JSON.stringify(file.daten) + r.data.content;
    assert.ok(!raw.includes('Ben') && !raw.includes(B), 'nichts über andere Personen');
    assert.ok(!VERRAET.test(JSON.stringify(file.daten)) && !VERRAET.test(r.data.content), raw);
    assert.ok(r.data.content.includes(P.NEUTRAL) && file.hinweis.includes(P.NEUTRAL));
    // der neutrale Satz steht für alle gleich da – auch ohne jede Angabe
    const none = await pv.command(it('333333333333333333'), 'anzeigen');
    assert.ok(none.data.content.includes(P.NEUTRAL) && !none.files.length);
    gate = '';
    const open = JSON.stringify(fileOf(await pv.command(it(A), 'anzeigen')).daten);
    assert.ok(open.includes('KARTENTEXT') && open.includes('SEXTAG_x'), 'hinter dem Tor mit Inhalt');
});

test('/meine-daten loeschen: erst Rückfrage, nur die eigene; Antwort ohne Tor neutral', async () => {
    const dir = tmp(), store = new Store(dir), T = Date.now(); seed(store, T);
    const pv = mk(store, T);
    const ask = await pv.command(it(A), 'loeschen');
    assert.ok(!VERRAET.test(ask.data.content) && ask.data.content.includes(P.NEUTRAL), ask.data.content);
    const id = ask.data.components[0].components[0].custom_id;
    assert.strictEqual(id, 'pv:del:' + A);
    assert.ok(/nicht deine/.test((await pv.onComponent(it(B, { data: { custom_id: id } }))).data.content) && store.get(G).xp[A]);
    assert.ok(/nichts gelöscht/.test((await pv.onComponent(it(A, { data: { custom_id: 'pv:no:' + A } }))).data.content) && store.get(G).xp[A]);
    const done = await pv.onComponent(it(A, { data: { custom_id: id } }));
    assert.ok(done.type === 7 && done.data.content.includes(P.NEUTRAL) && !VERRAET.test(done.data.content), done.data.content);
    const d = JSON.parse(fs.readFileSync(path.join(dir, G + '.json'), 'utf8'));   // sofort auf der Platte
    assert.ok(!d.xp[A] && !d.bdays[A] && !d.sugg.m1 && !d.polls.p1.votes[A] && d.polls.p1.by === '' && !d.checkins.items.c1.resp[A] && !d.adult.cards[A]);
    assert.deepStrictEqual(d.giveaways.g1.entrants, [B]); assert.deepStrictEqual(d.sugg.m2.up, []);
    assert.deepStrictEqual(d.reminders.map(x => x.uid), [B]);
    assert.ok(d.tickets.t1 && !d.tickets.t2, 'offenes Ticket bleibt, geschlossenes weg');
    assert.deepStrictEqual(d.warns[A].map(w => w.reason), ['neu']);
    assert.ok(d.adult.lights[A] === 'rot' && d.adult.safe[A] && d.adult.granted[A] && d.nexus.sup_granted[A]);
    assert.deepStrictEqual(d.wsite.log.map(l => l.uid), [B]);
});

test('Zuordnung nur über die ID: gleicher Anzeigename sieht und löscht nichts; alte Einträge ohne ID verfallen', async () => {
    const store = new Store(tmp()); let T = Date.now();
    const d = store.get(G); d.meta = { name: 'S' };
    d.wsite = { log: [{ at: T - 40 * DAY, user: 'Anna', what: 'wetter', note: 'alt' }, { at: T - DAY, user: 'Anna', what: 'wetter', note: 'Musterstadt' }] };
    const pv = mk(store, () => T);
    const r = await pv.command(it(B), 'anzeigen');
    assert.ok(!r.files.length && !r.data.content.includes('Musterstadt'));
    await pv.onComponent(it(B, { data: { custom_id: 'pv:del:' + B } }));
    assert.strictEqual(d.wsite.log.length, 2);
    await pv.tick(); assert.deepStrictEqual(d.wsite.log.map(l => l.note), ['Musterstadt']);
    T += 30 * DAY; await pv.tick(); assert.strictEqual(d.wsite.log.length, 0);
});

test('Ausgetretene: vor dem Löschen fragt der Bot Discord; nur „Unknown Member“ löscht', async () => {
    const store = new Store(tmp()); let T = Date.now(); seed(store, T);
    let member = unknown, calls = 0;
    const rest = async (m, route) => { if (route.includes('?limit=')) throw Object.assign(new Error('500'), { status: 500 }); calls++; return member(); };
    const pv = mk(store, () => T, { rest });
    pv.onMemberRemove({ guild_id: G, user: { id: A } });
    pv.onMemberRemove({ guild_id: G, user: { id: U } });
    assert.deepStrictEqual(Object.keys(store.get(G).left), [A], 'ohne gespeicherte Daten wird nichts gemerkt');
    T += 29 * DAY; await pv.tick(); assert.ok(store.get(G).xp[A] && calls === 0);
    T += 2 * DAY;
    for (const e of [{ status: 404, code: 10004 }, { status: 403, code: 50001 }, { status: 429 }, { status: 404 }, { status: 500 }, {}]) {
        member = () => Promise.reject(Object.assign(new Error('x'), e)); T += 2 * 3600000; await pv.tick();
        assert.ok(store.get(G).xp[A] && store.get(G).left[A], 'verschoben bei ' + JSON.stringify(e));
    }
    member = unknown; T += 2 * 3600000; await pv.tick();
    const d = store.get(G);
    assert.ok(!d.xp[A] && !d.adult.lights[A] && !d.adult.granted[A] && !d.nexus.sup_granted[A] && !d.tickets.t1 && !d.left[A]);
    assert.strictEqual(d.temp.ch9, '0', 'Platzhalter, damit der Kanal noch aufgeräumt wird');
    assert.ok(d.xp[B] && d.gnban.bans[A]);
});

test('Rückkehr während eines Ausfalls: wer laut Discord Mitglied ist, wird nie gelöscht', async () => {
    const store = new Store(tmp()); let T = Date.now();
    const d = store.get(G); d.meta = { name: 'S' };
    for (let i = 0; i < 2000; i++) d.xp['1' + String(i).padStart(17, '0')] = { xp: 1 };
    d.xp[U] = { xp: 99999, msgs: 5000 };
    const pages = [], ids = Object.keys(d.xp).sort();
    const rest = async (m, route) => {
        const after = /after=(\d+)/.exec(route);
        if (!after) return { user: { id: U } };
        pages.push(route);
        return ids.filter(x => after[1] === '0' || x > after[1]).slice(0, 1000).map(id => ({ user: { id } }));
    };
    const pv = mk(store, () => T, { rest });
    pv.onMemberRemove({ guild_id: G, user: { id: U } });
    for (let i = 0; i < 31 * 4; i++) { T += DAY / 4; await pv.tick(); }
    assert.ok(d.xp[U] && d.xp[U].xp === 99999 && !d.left[U]);
    assert.ok(pages.length >= 3 && pages.length <= 3 * 32, 'seitenweise, höchstens einmal am Tag: ' + pages.length);
});

test('Abgleich über die Mitgliederliste: merkt Fehlende vor, unvollständige oder unlesbare Liste nie', async () => {
    const store = new Store(tmp()); let T = Date.now(); seed(store, T);
    let list = () => Promise.reject(Object.assign(new Error('429'), { status: 429, retryAfter: 120 })), lists = 0;
    const rest = async (m, route) => { if (route.includes('?limit=')) { lists++; return list(); } return unknown(); };
    const pv = mk(store, () => T, { rest });
    await pv.tick(); assert.ok(!Object.keys(store.get(G).left || {}).length);
    T += 60000; await pv.tick(); assert.strictEqual(lists, 1, 'Ratenbegrenzung abwarten');
    T += 120000; list = async () => ({}); await pv.tick(); assert.ok(lists === 2 && !Object.keys(store.get(G).left || {}).length);
    T += 2 * DAY; list = async () => [{ user: { id: B } }]; await pv.tick();
    assert.deepStrictEqual(Object.keys(store.get(G).left), [A]);
    T += 2 * DAY; list = async () => [{ user: { id: B } }, { user: { id: A } }]; await pv.tick();
    assert.deepStrictEqual(Object.keys(store.get(G).left), []);
});

test('Schonfrist: Tag 0 und 29 bleibt alles, Tag 31 verfällt – auch über einen Neustart; einmalige Meldung', async () => {
    const dir = tmp(); let T = Date.now();
    fs.writeFileSync(path.join(dir, G + '.json'), JSON.stringify({ meta: { name: 'S' }, cfg: { modlog_channel: 'mod' }, warns: { [A]: [{ by: B, reason: 'Bannandrohung', at: T - 366 * DAY }, { by: B, reason: 'ohne Datum' }] } }));
    const posts = [], rest = async (m, route, body) => { if (route === '/channels/mod/messages') posts.push(body); if (route.includes('?limit=')) return []; return {}; };
    let store = new Store(dir), pv = mk(store, () => T, { rest });
    await pv.tick();
    assert.strictEqual(store.get(G).warns[A].length, 2);
    assert.ok(store.get(G).meta.warn_from === T + 30 * DAY && JSON.parse(fs.readFileSync(path.join(dir, G + '.json'))).meta.warn_from === T + 30 * DAY, 'sofort gespeichert');
    assert.ok(posts.length === 1 && /1 ältere/.test(posts[0].embeds[0].description));
    // Selbstlöschung und Austritt ändern in der Schonfrist nichts an Verwarnungen
    await pv.onComponent(it(A, { data: { custom_id: 'pv:del:' + A } }));
    P.erase(store.get(G), A, 'left', T);
    assert.strictEqual(store.get(G).warns[A].length, 2);
    store.flushAll(); T += 29 * DAY; store = new Store(dir); pv = mk(store, () => T, { rest }); await pv.tick();
    assert.ok(store.get(G).warns[A].length === 2 && posts.length === 1, 'Tag 29, nach Neustart');
    T += 2 * DAY; await pv.tick();
    assert.deepStrictEqual(store.get(G).warns[A].map(w => w.reason), ['ohne Datum']);
    // Server ohne alte Verwarnungen: keine Schonfrist
    const s2 = new Store(tmp()); s2.get(G).warns[A] = [{ at: T }]; await mk(s2, () => T).tick();
    assert.strictEqual(s2.get(G).meta.warn_from, T);
});

test('Monatsende: „1 Monat“ am 31.3. entfernt nichts von Anfang März', () => {
    const t = new Date(2027, 2, 31, 12).getTime(), d = { cfg: { warn_months: 1 }, meta: { warn_from: 1 }, warns: { a: [{ at: new Date(2027, 2, 2, 12).getTime() }] } };
    P.pruneWarns(d, t);
    assert.strictEqual(d.warns.a.length, 1);
    assert.strictEqual(new Date(P.monthsBefore(t, 1)).getDate(), 28);
});

test('ein kaputter Server hält die anderen nicht auf; unlesbare Datei wird nie spurlos ersetzt', async () => {
    const dir = tmp(), T = Date.now();
    fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ meta: { warn_from: 1 }, warns: { x: { at: 1 } }, wsite: { log: [null] } }));
    fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ meta: { warn_from: 1 }, warns: { y: [{ at: 1, reason: 'alt' }] } }));
    fs.writeFileSync(path.join(dir, '3.json'), '{"xp":{"' + A + '":{"xp":5}},"cfg":{');
    const errors = console.error; console.error = () => {};
    try {
        const store = new Store(dir); await mk(store, T).tick(); store.flushAll();
        assert.ok(!store.get('2').warns.y, 'Server 2 bereinigt');
    } finally { console.error = errors; }
    const kopie = fs.readdirSync(dir).find(f => f.startsWith('3.json.defekt-'));
    assert.ok(kopie && fs.readFileSync(path.join(dir, kopie), 'utf8').includes(A));
});

test('Protokoll des geschützten Bereichs: höchstens 12 Monate', async () => {
    const store = new Store(tmp()), T = Date.now();
    const d = store.get(G); d.adult = { audit: [{ at: T - 400 * DAY, what: 'alt' }, { at: T - DAY, what: 'neu' }] };
    await mk(store, T).tick();
    assert.deepStrictEqual(d.adult.audit.map(x => x.what), ['neu']);
});

test('Dashboard-Löschen nimmt auch Verwarnungen; Schutz-Einstellungen bleiben', () => {
    const store = new Store(tmp()), T = Date.now(); seed(store, T);
    const r = mk(store, T).eraseMember(G, A, 'admin');
    assert.ok(!store.get(G).warns[A] && r.removed['Verwarnungen'] === 2);
    assert.ok(store.get(G).adult.lights[A] === 'rot');
    assert.ok(!VERRAET.test(JSON.stringify([r.removed, r.kept])), JSON.stringify([r.removed, r.kept]));
});

test('Uhr: gesicherte Zeit folgt Discord, nicht der Systemuhr; ohne sie wird nichts gelöscht', async () => {
    const { createClock } = require('../zeit'); let mono = 1000;
    const c = createClock(() => mono); assert.strictEqual(c.now(), null);
    for (const h of [null, '', 'quatsch', 'Thu, 01 Jan 1970 00:00:10 GMT']) { c.note(h); assert.strictEqual(c.now(), null, 'unbrauchbar: ' + h); }
    c.note('Fri, 25 Dec 2026 12:00:00 GMT'); mono += 5000;
    assert.strictEqual(c.now(), Date.UTC(2026, 11, 25, 12, 0, 5), 'läuft mit der monotonen Uhr weiter');
    // der Bot nutzt sie wirklich
    const bot = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
    assert.ok(/CLOCK\.note\(r\.headers\.get\('date'\)\)/.test(bot) && /require\('\.\/privacy'\)\.create\(\{[^\n]*now: \(\) => CLOCK\.now\(\)/.test(bot));

    const store = new Store(tmp()), T = Date.now(); seed(store, T); store.get(G).left = { [A]: T - 400 * DAY };
    const before = JSON.stringify(store.get(G)); let rests = 0;
    const pv = mk(store, () => null, { rest: async () => { rests++; return unknown(); } });
    await pv.tick(); pv.onMemberRemove({ guild_id: G, user: { id: B } });
    assert.ok(JSON.stringify(store.get(G)) === before && rests === 0 && pv.grace(G) === null);
    const r = await pv.onComponent(it(A, { data: { custom_id: 'pv:del:' + A } }));
    assert.ok(/Uhrzeit/.test(r.data.content) && JSON.stringify(store.get(G)) === before);
    assert.throws(() => pv.changeRetention(G, { warn_months: 1 }), /Uhrzeit/); assert.throws(() => pv.eraseMember(G, A, 'admin'), /Uhrzeit/);
});

test('Ohne Mitgliederliste (403): Einzelabfragen in kleinen Portionen, Störung löscht und merkt nichts', async () => {
    const store = new Store(tmp()); let T = Date.now(); const d = store.get(G); d.meta = { name: 'S' };
    const ids = Array.from({ length: 60 }, (_, i) => '4' + String(i).padStart(17, '0')); for (const i of ids) d.xp[i] = { xp: 1 };
    let single = 0, down = true; const gone = ids[40];
    const rest = async (m, route) => {
        if (route.includes('?limit=')) throw Object.assign(new Error('403'), { status: 403 });
        single++; if (down) throw Object.assign(new Error('500'), { status: 500 });
        return route.endsWith(gone) ? unknown() : { user: {} };
    };
    const pv = mk(store, () => T, { rest });
    await pv.tick(); assert.ok(single === 1 && !d.left, 'Störung: sofort aufhören');
    d.meta.recon_pos = ids[22]; T += 3600000; await pv.tick(); assert.strictEqual(d.meta.recon_pos, ids[22], 'Stelle bleibt bei Störung'); d.meta.recon_pos = '';
    down = false; single = 0;
    for (let i = 0; i < 3; i++) { T += 3600000; const s = single; await pv.tick(); assert.ok(single - s <= 25); }
    assert.ok(d.left[gone] && Object.keys(d.left).length === 1 && single === 60, 'einmal durch: ' + single);
    T += 3600000; await pv.tick(); assert.strictEqual(single, 60, 'danach erst am nächsten Tag wieder');
    for (let i = 0; i < 31; i++) { T += DAY; await pv.tick(); }
    assert.ok(!d.xp[gone] && Object.keys(d.xp).length === 59);
});

test('Bot vom Server entfernt: Daten nach 90 Tagen weg, erneute Einladung hebt es auf; alte Kopien aufgeräumt', async () => {
    const dir = tmp(), store = new Store(dir); let T = Date.now(); seed(store, T); store.flush(G);
    const f = path.join(dir, G + '.json'), alt = f + '.defekt-' + (T - 31 * DAY), neu = f + '.defekt-' + (T - DAY); fs.writeFileSync(alt, 'x'); fs.writeFileSync(neu, 'x');
    let antwort = () => { throw Object.assign(new Error('404'), { status: 404, code: 10004 }); }, fragen = 0;
    const pv = mk(store, () => T, { rest: async (m, route) => { if (route === '/guilds/' + G) { fragen++; return antwort(); } return []; } });
    store.get(G).meta.left = true; await pv.tick();
    assert.ok(!fs.existsSync(alt) && fs.existsSync(neu));
    T += 89 * DAY; await pv.tick(); assert.ok(fs.existsSync(f));
    store.get(G).meta.left = false; delete store.get(G).meta.left_at; T += 40 * DAY; await pv.tick(); assert.ok(fs.existsSync(f), 'wieder da');
    const weg = antwort;
    // wieder eingeladen, während der Bot aus war: Discord kennt ihn als Mitglied → nichts löschen
    store.get(G).meta.left = true; await pv.tick(); T += 91 * DAY; antwort = () => ({ id: G }); await pv.tick(); store.flush(G);
    assert.ok(fs.existsSync(f) && store.get(G).meta.left === false && store.get(G).meta.left_at === undefined && fragen === 1);
    // Störungen und unklare Antworten löschen nie; Rückkehr während der Rückfrage auch nicht
    store.get(G).meta.left = true; await pv.tick(); T += 91 * DAY;
    for (const e of [{ status: 500 }, { status: 429 }, { status: 401 }, { status: 404 }, { status: 403 }, {}]) { antwort = () => { throw Object.assign(new Error('x'), e); }; await pv.tick(); T += 3600000; assert.ok(fs.existsSync(f)); }
    antwort = () => { store.get(G).meta.left = false; return weg(); }; await pv.tick(); assert.ok(fs.existsSync(f)); store.get(G).meta.left = true; T += 3600000; antwort = weg;
    await pv.tick();
    assert.ok(!fs.existsSync(f) && !store.guilds().includes(G));
});

test('Verwarnungen bekommen die Discord-Zeit, auch wenn die Systemuhr falsch geht', () => {
    const { uhr, stamp } = require('../zeit'), fs = require('fs'), path = require('path');
    const soll = Date.now() + 3 * 365 * DAY;   // Systemuhr geht 3 Jahre nach
    uhr.note(new Date(soll).toUTCString());
    assert.ok(Math.abs(stamp() - soll) < 5000);
    assert.match(fs.readFileSync(path.join(__dirname, '../features.js'), 'utf8'), /reason: String\(o\.grund\)\.slice\(0, 300\), at: stamp\(\)/);
});
