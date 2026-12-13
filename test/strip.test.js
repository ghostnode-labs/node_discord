'use strict';
/* 🔞 *** (Details: CHANGELOG-NSFW.md) – /ghoststrip hinter dem einen 18+-Tor (adult.js) + signierte Schnittstelle (siteapi.js createStripApi).
 * Nur nachgebaute Discord-API und nachgebaute Webseite – keine echten Konten, kein Netz. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { Store } = require('../store');
const adultMod = require('../adult');
const { createStripApi } = require('../siteapi');

const G = '111111111111111111', V18 = '700000000000000005', NV = '700000000000000006';
const C_SFW = '500000000000000001', C_NSFW = '500000000000000002';
const BASE = 'https://site.test', KEY = 'K'.repeat(64);
const ID1 = 'a'.repeat(24), ID2 = 'b'.repeat(24);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function world(o = {}) {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-strip-')));
    const site = { on: o.siteOn !== false, call: async (a, d) => {
        if (a === 'nsfw_state') return { on: site.on };
        if (a === 'verify18') return { verified: (d.ids || []).filter(x => x === V18) };
        return {};
    } };
    const channels = { [C_SFW]: { id: C_SFW, type: 0, nsfw: false }, [C_NSFW]: { id: C_NSFW, type: 0, nsfw: true } };
    const rest = async (m, route) => { const x = /^\/channels\/(\d+)$/.exec(route); if (x) return channels[x[1]]; return {}; };
    const calls = [];
    const web = Object.assign({ on: true, allowed: true, preview: false, posts: [
        { id: ID1, user: 'anna', name: 'Anna', caption: 'Hallo', at: 1700000000, n: 2, url: BASE + '/strip.php?p=' + ID1 },
        { id: ID2, user: 'evil', name: 'X', caption: '', at: 1700000000, n: 1, url: 'https://darkroom.site.test/p/evil/1' }] }, o.web || {});
    const strip = o.noStrip ? null : { base: BASE, call: async (a, d) => {
        calls.push({ a, d });
        if (o.stripFail) throw new Error('weg');
        if (a === 'feed') return { on: web.on, allowed: web.allowed, why: web.allowed ? '' : 'recht', text: 'Deinem Konto fehlt das Recht.', preview: web.preview, posts: web.on && web.allowed ? web.posts : [] };
        if (a === 'media') return web.preview ? { on: true, allowed: true, preview: true, mime: 'image/jpeg', b64: JPEG.toString('base64') } : { preview: false };
        return {};
    } };
    const A = adultMod.create({ rest, log: () => {}, store, site, strip, botId: () => 'BOT' });
    const a = A.cfg(G); a.on = o.serverOn !== false; a.strip_preview = !!o.serverPreview; store.save(G);
    const it = (uid, ch = C_NSFW) => ({ guild_id: G, channel_id: ch, channel: channels[ch], member: { user: { id: uid }, roles: [] } });
    return { A, store, site, web, calls, it };
}

test('/ghoststrip: Befehl nur in altersbeschränkten Kanälen registriert, nur für dich sichtbar', () => {
    const c = adultMod.COMMANDS.find(x => x.name === 'ghoststrip');
    assert.ok(c && c.nsfw === true, 'Discord-Flag nsfw');
    assert.ok(!adultMod.create({ rest: async () => ({}), log: () => {}, store: new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-s-'))), site: null }).H.ghoststrip, 'eigener Weg (bot.js answerFiles), nicht über F.H');
    const src = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
    assert.match(src, /if \(name === 'ghoststrip'\) return answerFiles\(it, name, \(\) => A\.strip\(it, opts\)\);/);
    assert.match(src, /type: 5, data: \{ flags: 64 \}/, 'aufgeschoben und nur für dich sichtbar');
});

test('/ghoststrip: das eine 18+-Tor (Server aus, Kanal, Webseiten-Not-Aus, Verified 18+, Ampel rot, Safeword)', async () => {
    let w = world({ serverOn: false });
    assert.match((await w.A.strip(w.it(V18))).data.content, /auf diesem Server aus/); assert.strictEqual(w.calls.length, 0);
    w = world();
    assert.match((await w.A.strip(w.it(V18, C_SFW))).data.content, /altersbeschränkten Kanälen/); assert.strictEqual(w.calls.length, 0);
    w = world({ siteOn: false });
    assert.match((await w.A.strip(w.it(V18))).data.content, /Not-Aus/); assert.strictEqual(w.calls.length, 0);
    w = world();
    assert.match((await w.A.strip(w.it(NV))).data.content, /Verified 18\+/); assert.strictEqual(w.calls.length, 0);
    w = world(); w.A.cfg(G).lights[V18] = 'rot';
    assert.match((await w.A.strip(w.it(V18))).data.content, /rot/); assert.strictEqual(w.calls.length, 0);
    w = world(); w.A.cfg(G).safe[V18] = Date.now() + 60000;
    assert.match((await w.A.strip(w.it(V18))).data.content, /Safeword/); assert.strictEqual(w.calls.length, 0);
    w = world(); const d = { guild_id: '', channel_id: C_NSFW, member: { user: { id: V18 } } };
    assert.match((await w.A.strip(d)).data.content, /nur auf Servern/);
});

test('/ghoststrip: Webseite entscheidet zusätzlich (geschlossen, kein Zugang, nicht erreichbar, nicht eingerichtet)', async () => {
    let w = world({ web: { on: false } });
    assert.match((await w.A.strip(w.it(V18))).data.content, /geschlossen/);
    w = world({ web: { allowed: false } });
    const r = await w.A.strip(w.it(V18)); assert.match(r.data.content, /Recht/); assert.ok(!r.data.embeds);
    w = world({ stripFail: true });
    assert.match((await w.A.strip(w.it(V18))).data.content, /nicht erreichbar/);
    w = world({ noStrip: true });
    assert.match((await w.A.strip(w.it(V18))).data.content, /nicht eingerichtet/);
    w = world(); assert.deepStrictEqual(w.calls, []); await w.A.strip(w.it(V18), { anzahl: 9 });
    assert.deepStrictEqual(w.calls[0], { a: 'feed', d: { discord: V18, limit: 5 } }, 'fragt mit der eigenen Discord-ID, höchstens 5');
});

test('/ghoststrip: Standard nur Links (auch wenn die Webseite Vorschau erlaubt), fremde Adressen fallen weg', async () => {
    const w = world({ web: { preview: true } });
    const r = await w.A.strip(w.it(V18));
    assert.strictEqual(r.data.flags, 64, 'nur für dich sichtbar');
    assert.deepStrictEqual(r.files, [], 'keine Bilder zu Discord');
    assert.strictEqual(r.data.embeds.length, 1, 'Beitrag mit Darkroom-Adresse fällt weg');
    assert.strictEqual(r.data.embeds[0].url, BASE + '/strip.php?p=' + ID1);
    assert.ok(!r.data.embeds[0].image);
    assert.ok(!JSON.stringify(r).includes('darkroom'), 'keine Darkroom-Adresse');
    assert.ok(!w.calls.some(c => c.a === 'media'), 'kein Bild geholt');
});

test('/ghoststrip: Vorschau nur mit Server-Schalter UND Erlaubnis der Besitzerin', async () => {
    let w = world({ serverPreview: true, web: { preview: false } });
    let r = await w.A.strip(w.it(V18));
    assert.deepStrictEqual(r.files, []); assert.ok(!w.calls.some(c => c.a === 'media'), 'Besitzerin verbietet → kein Bild');
    w = world({ serverPreview: true, web: { preview: true } });
    r = await w.A.strip(w.it(V18));
    assert.strictEqual(r.files.length, 1);
    assert.ok(r.files[0].data.equals(JPEG) && r.files[0].name === 'ghoststrip-0.jpg' && r.files[0].type === 'image/jpeg');
    assert.strictEqual(r.data.embeds[0].image.url, 'attachment://ghoststrip-0.jpg');
    assert.strictEqual(r.data.flags, 64);
});

test('Dashboard: Vorschau-Schalter je Server (Standard aus) nur mit dem 18+-Recht', async () => {
    const w = world();
    assert.strictEqual(w.A.cfg('222222222222222222').strip_preview, false, 'Standard aus');
    const act = w.A.actions({ need: () => {}, needCh: async () => ({}), assignable: async () => {}, P: {}, bad: m => { throw new Error(m); } });
    await assert.rejects(act.adult_save({ w: { gid: G }, b: { strip_preview: true }, s: { via: 'discord', site: [] }, who: 'x' }), /Verified 18\+/);
    assert.strictEqual(w.A.cfg(G).strip_preview, false);
    const s = { via: 'ghostnode', site: ['nsfw18'], user: { id: V18 } };
    w.site.call = async (a) => (a === 'nsfw_check' ? { ok: true } : a === 'nsfw_state' ? { on: true } : {});
    await act.adult_save({ w: { gid: G }, b: { strip_preview: true }, s, who: 'x' });
    assert.strictEqual(w.A.cfg(G).strip_preview, true);
    assert.ok(w.A.cfg(G).audit.some(x => /GhostStrip-Vorschau an/.test(x.what)), 'im 18+-Protokoll');
    const g = await act.adult_get({ w: { gid: G }, s });
    assert.strictEqual(g.cfg.strip_preview, true);
});

test('createStripApi: eigener Schlüssel, Signatur über „gn-strip-v1|“ + Text, Einmal-Nummer, nie der Schlüssel im Text', async () => {
    assert.strictEqual(createStripApi({ base: BASE, key: '' }), null, 'ohne Schlüssel aus');
    assert.strictEqual(createStripApi({ base: BASE, key: 'kurz' }), null);
    assert.strictEqual(createStripApi({ base: 'http://site.test', key: KEY }), null, 'nur https');
    const seen = [];
    const api = createStripApi({ base: BASE + '/', key: KEY, fetchFn: async (u, o) => { seen.push({ u, o }); return { ok: true, status: 200, json: async () => ({ on: true, posts: [] }) }; } });
    await api.call('feed', { discord: V18, limit: 3 }); await api.call('feed', { discord: V18 });
    const { u, o } = seen[0];
    assert.strictEqual(u, BASE + '/stripapi.php');
    const want = crypto.createHmac('sha256', KEY).update('gn-strip-v1|' + o.body).digest('base64url');
    assert.strictEqual(o.headers['X-GN-Strip'], want);
    const j = JSON.parse(o.body);
    assert.strictEqual(j.a, 'feed'); assert.strictEqual(j.discord, V18); assert.match(j.n, /^[0-9a-f]{32}$/); assert.ok(Math.abs(j.ts - Date.now() / 1000) < 5);
    assert.notStrictEqual(JSON.parse(seen[1].o.body).n, j.n, 'jede Anfrage neue Einmal-Nummer');
    assert.ok(!o.body.includes(KEY) && !JSON.stringify(o.headers).includes(KEY), 'Schlüssel nie im Text/Kopf');
    const sso = crypto.createHmac('sha256', 'S'.repeat(40)).update('botapi-v1').digest();
    assert.notStrictEqual(crypto.createHmac('sha256', sso).update(o.body).digest('base64url'), want, 'anderer Schlüssel als botapi');
    assert.strictEqual(crypto.createHmac('sha256', KEY).update('gn-strip-v1|{"a":"feed"}').digest('base64url'), 'HC13Um9Ap_t1LJE7aoMFwLni6hYPSFjFY1tjXJbJU7c', 'fester Prüfwert = Webseite (tools/tests/strip_test.php)');
    const bad = createStripApi({ base: BASE, key: KEY, fetchFn: async () => ({ ok: false, status: 403, json: async () => ({ error: 'Signatur falsch.' }) }) });
    await assert.rejects(bad.call('feed', {}), /Signatur falsch/);
});

test('/ghoststrip (Review): ohne Kanal nie; gezeigte Antworten nimmt der Bot bei Ampel rot, Safeword und Not-Aus zurück', async () => {
    const deleted = [];
    const mk = () => {
        const w = world();
        const rest0 = async (m, route) => { if (m === 'DELETE') { deleted.push(route); return {}; } const x = /^\/channels\/(\d+)$/.exec(route); return x ? { id: x[1], type: 0, nsfw: x[1] === C_NSFW } : {}; };
        const A = adultMod.create({ rest: rest0, log: () => {}, store: w.store, site: w.site, strip: { base: BASE, call: async (a) => (a === 'feed' ? { on: true, allowed: true, preview: false, posts: [w.web.posts[0]] } : {}) }, appId: () => 'APP', botId: () => 'BOT' });
        return { w, A };
    };
    let { w, A } = mk();
    const noCh = { guild_id: G, member: { user: { id: V18 } }, token: 'T0' };
    assert.match((await A.strip(noCh)).data.content, /altersbeschränkten/);
    const it = tok => Object.assign(w.it(V18), { token: tok });
    assert.strictEqual((await A.strip(it('T1'))).data.embeds.length, 1);
    await A.H.ampel(Object.assign(w.it(V18), { token: 'X' }), { farbe: 'rot' });
    assert.deepStrictEqual(deleted, ['/webhooks/APP/T1/messages/@original'], 'Ampel rot → Antwort zurückgenommen');
    delete A.cfg(G).lights[V18];
    await A.strip(it('T2')); await A.H.safeword(Object.assign(w.it(V18), { token: 'Y' }), {});
    assert.ok(deleted.includes('/webhooks/APP/T2/messages/@original'), 'Safeword → zurückgenommen');
    ({ w, A } = mk()); deleted.length = 0;
    await A.strip(it('T3')); await A.sitePanic();
    assert.deepStrictEqual(deleted, ['/webhooks/APP/T3/messages/@original'], 'Not-Aus der Webseite → zurückgenommen');
    ({ w, A } = mk()); deleted.length = 0;
    await A.strip(it('T4')); A._test.stripShown[0].at = Date.now() - 20 * 60000; await A.sitePanic();
    assert.deepStrictEqual(deleted, [], 'nach 15 min ist der Token ungültig – kein Versuch');
    const src = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
    assert.match(src, /appId: \(\) => CFG\.app/, 'bot.js gibt die App-ID weiter');
});
