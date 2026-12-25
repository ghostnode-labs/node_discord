'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const P = require('../privacy');

const G = '100', A = '111111111111111111', B = '222222222222222222', DAY = 86400000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nx-pv-'));
/** Server mit Daten von zwei Personen; T = „jetzt“ */
function seed(store, T) {
    const d = store.get(G);
    d.meta = { name: 'Testserver' };
    d.xp[A] = { xp: 120, msgs: 3, last: T }; d.xp[B] = { xp: 5, msgs: 1, last: T };
    d.bdays[A] = '24.12';
    d.warns[A] = [{ by: B, reason: 'alt', at: T - 400 * DAY }, { by: B, reason: 'neu', at: T - 5 * DAY }];
    d.reminders = [{ id: 'r1', uid: A, ch: 'c', at: T + DAY, text: 'Kuchen' }, { id: 'r2', uid: B, ch: 'c', at: T + DAY, text: 'x' }];
    d.sugg = { m1: { by: A, text: 'Mehr Kekse', up: [B], down: [], at: T }, m2: { by: B, text: 'y', up: [A], down: [], at: T } };
    d.polls.p1 = { q: 'Pizza?', opts: ['Ja', 'Nein'], votes: { [A]: 1, [B]: 0 }, by: A, at: T };
    d.giveaways.g1 = { prize: 'Hut', entrants: [A, B], by: B, end: T + DAY, winners: 1 };
    d.tickets.t1 = { thread: 't1', user: A, at: T }; d.tickets.t2 = { thread: 't2', user: A, at: T, closed: T };
    d.checkins = { items: { c1: { name: 'Abend', resp: { [A]: { s: 'p', name: 'Anna', note: 'geheim', at: T }, [B]: { s: 'n', name: 'Ben', at: T } } } } };
    d.adult = { cards: { [A]: { text: 'KARTENTEXT', at: T } }, lights: { [A]: 'rot' }, safe: { [A]: T + 3600000 }, granted: { [A]: T }, events: {}, audit: [{ at: T, by: A, what: 'Safeword genutzt' }] };
    d.nexus = { sup_granted: { [A]: T }, vs: { granted: { [A]: { r1: T } } } };
    d.wsite = { log: [{ uid: A, user: 'Anna', what: 'wetter' }, { uid: B, user: 'Ben', what: 'wetter' }] };
    return d;
}
const it = (uid, extra = {}) => Object.assign({ guild_id: G, channel_id: 'c1', member: { user: { id: uid, username: 'Anna' }, roles: [] } }, extra);

test('/meine-daten: eigene Daten als Datei, fremde nie, geschützter Bereich nur hinter dem Tor', async () => {
    const store = new Store(tmp()), T = Date.now(); const d = seed(store, T);
    d.adult.on = true;
    let gate = '🔞 nein';
    const pv = P.create({ rest: async () => ({}), log: () => {}, store, now: () => T, adult: { check: async () => gate } });
    const r = await pv.command(it(A), 'anzeigen');
    assert.strictEqual(r.data.flags, 64);
    const file = JSON.parse(r.files[0].data.toString());
    assert.strictEqual(file.daten.level.xp, 120);
    assert.strictEqual(file.daten.verwarnungen.length, 2);
    assert.strictEqual(file.daten.check_ins[0].grund, 'geheim');
    const raw = r.files[0].data.toString();
    assert.ok(!raw.includes('Ben') && !raw.includes(B), 'nichts über andere Personen (auch nicht, wer verwarnt hat)');
    assert.ok(!raw.includes('KARTENTEXT') && file.daten.geschuetzter_bereich.eintraege > 0, 'ohne Tor nur die Anzahl');
    gate = '';
    assert.ok((await pv.command(it(A), 'anzeigen')).files[0].data.toString().includes('KARTENTEXT'), 'hinter dem Tor mit Inhalt');
    const none = await pv.command(it('333333333333333333'), 'anzeigen');
    assert.ok(/nichts gespeichert/.test(none.data.content) && !none.files.length);
});

test('/meine-daten loeschen: erst Rückfrage, nur die eigene; aktive Sanktionen und Schutz-Pausen bleiben', async () => {
    const dir = tmp(), store = new Store(dir), T = Date.now(); seed(store, T);
    const pv = P.create({ rest: async () => ({}), log: () => {}, store, now: () => T });
    const ask = await pv.command(it(A), 'loeschen');
    const id = ask.data.components[0].components[0].custom_id;
    assert.strictEqual(id, 'pv:del:' + A);
    assert.strictEqual(store.get(G).xp[A].xp, 120, 'vor der Bestätigung passiert nichts');
    const foreign = await pv.onComponent(it(B, { data: { custom_id: id } }));
    assert.ok(/nicht deine/.test(foreign.data.content) && store.get(G).xp[A]);
    const no = await pv.onComponent(it(A, { data: { custom_id: 'pv:no:' + A } }));
    assert.ok(/nichts gelöscht/.test(no.data.content) && store.get(G).xp[A]);
    const done = await pv.onComponent(it(A, { data: { custom_id: id } }));
    assert.strictEqual(done.type, 7);
    assert.match(done.data.content, /Erhalten bleibt/);
    const d = JSON.parse(fs.readFileSync(path.join(dir, G + '.json'), 'utf8'));   // sofort auf der Platte
    assert.ok(!d.xp[A] && !d.bdays[A] && !d.sugg.m1 && !d.polls.p1.votes[A] && d.polls.p1.by === '' && !d.checkins.items.c1.resp[A] && !d.adult.cards[A]);
    assert.deepStrictEqual(d.giveaways.g1.entrants, [B]); assert.deepStrictEqual(d.sugg.m2.up, []);
    assert.deepStrictEqual(d.reminders.map(x => x.uid), [B]);
    assert.ok(d.tickets.t1 && !d.tickets.t2, 'offenes Ticket bleibt, geschlossenes weg');
    assert.deepStrictEqual(d.warns[A].map(w => w.reason), ['neu'], 'laufende Verwarnung bleibt, abgelaufene weg');
    assert.ok(d.adult.lights[A] === 'rot' && d.adult.safe[A] && d.adult.granted[A] && d.nexus.sup_granted[A]);
    assert.deepStrictEqual(d.wsite.log.map(l => l.uid), [B]);
    assert.strictEqual(d.xp[B].xp, 5);
});

test('Ausgetretene: nach der Frist entfernt, Rückkehr hebt auf; Frist je Server', async () => {
    const store = new Store(tmp()); let T = Date.now(); seed(store, T);
    const pv = P.create({ rest: async () => ({}), log: () => {}, store, now: () => T });
    store.get(G).meta.recon_at = T + 1000 * DAY;   // Abgleich hier aus
    pv.onMemberRemove({ guild_id: G, user: { id: A } });
    pv.onMemberRemove({ guild_id: G, user: { id: '999999999999999999' } });
    assert.deepStrictEqual(Object.keys(store.get(G).left), [A], 'ohne gespeicherte Daten wird nichts gemerkt');
    T += 29 * DAY; await pv.tick();
    assert.ok(store.get(G).xp[A]);
    pv.onMemberAdd({ guild_id: G, user: { id: A } });
    T += 5 * DAY; await pv.tick();
    assert.ok(store.get(G).xp[A] && !store.get(G).left[A], 'Rückkehr hebt auf');
    store.get(G).cfg.retain_left_days = 2;
    pv.onMemberRemove({ guild_id: G, user: { id: A } });
    T += 3 * DAY; await pv.tick();
    const d = store.get(G);
    assert.ok(!d.xp[A] && !d.adult.lights[A] && !d.adult.granted[A] && !d.nexus.sup_granted[A] && !d.tickets.t1 && !d.left[A]);
    assert.strictEqual(d.warns[A].length, 1, 'laufende Verwarnung bleibt (Austritt umgeht keine Sanktion)');
    assert.ok(d.xp[B]);
});

test('Verwarnungen verfallen (Vorgabe 12 Monate, einstellbar); alte Einträge ohne Datum bleiben lesbar', async () => {
    const dir = tmp(); let T = Date.now();
    fs.writeFileSync(path.join(dir, G + '.json'), JSON.stringify({ cfg: { levels: false }, warns: { [A]: [{ by: B, reason: 'ohne Datum' }], [B]: [{ by: A, reason: 'alt', at: T - 366 * DAY }, { by: A, reason: 'frisch', at: T - 40 * DAY }] } }));
    const store = new Store(dir), pv = P.create({ rest: async () => ({}), log: () => {}, store, now: () => T });
    assert.strictEqual(store.get(G).cfg.warn_months, 12); assert.strictEqual(store.get(G).cfg.retain_left_days, 30);
    await pv.tick();
    assert.ok(store.get(G).warns[A][0].at === T);
    assert.deepStrictEqual(store.get(G).warns[B].map(w => w.reason), ['frisch']);
    store.get(G).cfg.warn_months = 1; await pv.tick();
    assert.ok(!store.get(G).warns[B]);
});

test('verpasste Austritte: nur „Unknown Member“ merkt vor, andere Fehler nie; höchstens 1× täglich', async () => {
    const store = new Store(tmp()); let T = Date.now(); seed(store, T);
    let mode = 'boom', calls = 0;
    const rest = async () => { calls++; if (mode === 'boom') throw Object.assign(new Error('500'), { status: 500 }); if (mode === 'gone') throw Object.assign(new Error('404'), { status: 404, code: 10007 }); return {}; };
    const pv = P.create({ rest, log: () => {}, store, now: () => T });
    await pv.tick();
    assert.ok(calls === 2 && !Object.keys(store.get(G).left || {}).length);
    await pv.tick(); assert.strictEqual(calls, 2, 'nicht öfter als täglich');
    mode = 'gone'; T += 2 * DAY; await pv.tick();
    assert.deepStrictEqual(Object.keys(store.get(G).left).sort(), [A, B]);
    mode = 'ok'; T += 2 * DAY; await pv.tick();
    assert.deepStrictEqual(Object.keys(store.get(G).left), []);
});

test('Dashboard: „Alle Daten eines Mitglieds löschen“ braucht Bestätigung, nimmt auch Verwarnungen', async () => {
    const store = new Store(tmp()), T = Date.now(); seed(store, T);
    const pv = P.create({ rest: async () => ({}), log: () => {}, store, now: () => T });
    const r = pv.eraseMember(G, A, 'admin');
    assert.ok(!store.get(G).warns[A] && r.removed['Verwarnungen'] === 2);
    assert.ok(store.get(G).adult.lights[A] === 'rot', 'Schutz-Pause bleibt auch für das Team');
});
