'use strict';
/* 2.11 Social-API: Client, /reddit (18+ nur über das Tor, Besitzer-Schlüssel nur für die Besitzerin), Auto-Posts – nur mit Nachbauten */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const social = require('../social');
const website = require('../website');

const G = '111111111111111111', CH = '500000000000000001', OWNER = '700000000000000001', USER = '700000000000000002';
const post = (id, o = {}) => Object.assign({ provider: 'reddit', id, title: 'Titel ' + id, description: 'Text', url: 'https://reddit.com/r/vrchat/' + id, author: { name: 'fuchs' }, media: [{ type: 'image', url: 'https://i.redd.it/' + id + '.png' }], statistics: { likes: 42, comments: 3 }, nsfw: false, created_at: '2026-12-01T10:00:00.000Z' }, o);

function setup(opts = {}) {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-soc-')));
    const reqs = [], posted = [];
    const env = Object.assign({ SOCIALAPI_KEY: 'k'.repeat(30), SOCIALAPI_OWNER_KEY: 'o'.repeat(30), OWNER_ID: OWNER }, opts.env || {});
    const state = { adultWhy: '🔞 aus', handler: null, feed: [post('a1')] };
    const fetch = async (url, o) => {
        reqs.push({ url, auth: o.headers.Authorization, timeout: !!o.signal });
        if (state.handler) return state.handler(url);
        const u = new URL(url), p = u.pathname;
        let body;
        if (/\/autocomplete$/.test(p)) body = { ok: true, items: [{ value: 'VRChat', label: 'r/VRChat', nsfw: false, followers: 9 }, { value: 'spicy', label: 'r/spicy', nsfw: true }] };
        else if (/\/single\//.test(p)) body = { ok: true, item: post('s' + reqs.length, { nsfw: u.searchParams.get('nsfw') === '1' && state.nsfwPost }) };
        else body = { ok: true, items: state.feed };
        return { ok: true, status: 200, json: async () => body };
    };
    const adult = { check: async () => state.adultWhy, remember() {}, audit() {}, mayConfigure: async () => true, siteState: async () => ({ on: true }) };
    const rest = async (m, route, body) => { posted.push({ route, body }); return { id: 'm' + posted.length }; };
    const SO = social.create({ rest, log: () => {}, store, adult, fetch, env });
    return { SO, store, reqs, posted, state, adult, rest, env };
}
const it = (uid, extra = {}) => Object.assign({ id: 'I', token: 'T', type: 2, guild_id: G, channel_id: CH, channel: { id: CH, nsfw: false }, member: { user: { id: uid, username: 'u' } }, data: { name: 'reddit', options: [] } }, extra);

test('Client: Zeitlimit, Schlüssel nur im Kopf, deutsche Fehler, ohne Schlüssel nichts', async () => {
    const w = setup();
    await w.SO._test.call('/v1/status');
    assert.strictEqual(w.reqs[0].auth, 'Bearer ' + 'k'.repeat(30)); assert.ok(w.reqs[0].timeout, 'AbortSignal.timeout');
    assert.ok(!w.reqs[0].url.includes('kkkk'), 'Schlüssel nicht in der Adresse');
    const err = (status, error) => { w.state.handler = async () => ({ ok: false, status, json: async () => ({ ok: false, error }) }); return w.SO._test.call('/v1/x'); };
    await assert.rejects(err(403, { code: 'grauzone_only', message: 'x' }), /nicht freigegeben/);
    await assert.rejects(err(429, { code: 'rate_limited' }), /ausgelastet/);
    await assert.rejects(err(503, { code: 'provider_not_configured' }), /nicht eingerichtet/);
    await assert.rejects(err(404, { code: 'no_post' }), /Keine passenden/);
    w.state.handler = async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); };
    await assert.rejects(w.SO._test.call('/v1/x'), /Zeitüberschreitung/);
    w.state.handler = async () => { throw new Error('connect ECONNREFUSED k' + 'k'.repeat(29)); };
    await assert.rejects(w.SO._test.call('/v1/x'), e => /nicht erreichbar/.test(e.message) && !/kkkk/.test(e.message), 'Schlüssel nie in Meldungen');
    await assert.rejects(setup({ env: { SOCIALAPI_KEY: '' } }).SO._test.call('/v1/x'), /nicht eingerichtet/);
});

test('/reddit: 18+ nur durch das Tor (adult.js), sonst nsfw=0; Embed + „Noch einer“', async () => {
    const w = setup();
    let r = await w.SO.H.reddit(it(USER), { subreddit: 'r/VRChat', sortierung: 'top', zeitraum: 'tag' });
    assert.match(w.reqs[0].url, /\/v1\/reddit\/single\/VRChat\/top\?guild=111111111111111111&nsfw=0&t=day$/);
    assert.strictEqual(r.embeds[0].title, 'Titel s1'); assert.strictEqual(r.embeds[0].image.url, 'https://i.redd.it/s1.png');
    assert.match(r.embeds[0].footer.text, /r\/VRChat · top · ▲ 42/);
    assert.strictEqual(r.components[0].components[0].label, 'Noch einer');
    assert.strictEqual(r.components[0].components[0].custom_id, 'sr|top|day|VRChat');
    // Tor offen → nsfw=1
    w.state.adultWhy = '';
    await w.SO.H.reddit(it(USER), { subreddit: 'VRChat' });
    assert.match(w.reqs.pop().url, /nsfw=1/);
    // Tor gibt Grund zurück → nsfw=0, und ein 18+-Beitrag wird nie gezeigt
    w.state.adultWhy = '🔞 Safeword'; w.state.nsfwPost = true;
    w.state.handler = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, item: post('x', { nsfw: true }) }) });
    r = await w.SO.H.reddit(it(USER), { subreddit: 'VRChat' });
    assert.match(r.content, /Keine passenden/);
    // Direktnachricht: nie 18+, normaler Nutzer abgewiesen
    w.state.handler = null;
    assert.match((await w.SO.H.reddit(it(USER, { guild_id: undefined }), { subreddit: 'VRChat' })).content, /nur auf Servern/);
    // Knopf läuft durch dieselbe Prüfung
    const b = await w.SO.onComponent(it(USER, { type: 3, data: { custom_id: 'sr|hot||VRChat' } }));
    assert.strictEqual(b.type, 4); assert.ok(b.data.embeds);
    assert.match((await w.SO.onComponent(it(USER, { type: 3, data: { custom_id: 'sr|bad' } }))).data.content, /Unbekannt/);
    // Fehler der API → freundliche Meldung
    w.state.handler = async () => ({ ok: false, status: 503, json: async () => ({ ok: false, error: { code: 'provider_not_configured' } }) });
    assert.match((await w.SO.H.reddit(it(USER), { subreddit: 'VRChat' })).content, /^⚠ .*nicht eingerichtet/);
    assert.match((await w.SO.H.reddit(it(USER), { subreddit: 'a b' })).content, /Ungültig/);
});

test('Besitzer-Schlüssel nur für die Besitzerin (Direktnachricht oder freigegebener Server)', async () => {
    const w = setup(); const own = 'Bearer ' + 'o'.repeat(30), norm = 'Bearer ' + 'k'.repeat(30);
    const last = () => w.reqs[w.reqs.length - 1].auth;
    await w.SO.H.reddit(it(USER), { subreddit: 'VRChat' }); assert.strictEqual(last(), norm);
    await w.SO.H.reddit(it(OWNER), { subreddit: 'VRChat' }); assert.strictEqual(last(), norm, 'Besitzerin auf nicht freigegebenem Server: normaler Schlüssel');
    await w.SO.H.reddit(it(OWNER, { guild_id: undefined }), { subreddit: 'VRChat' }); assert.strictEqual(last(), own, 'Direktnachricht der Besitzerin');
    await w.SO.H.reddit(it(USER, { guild_id: undefined }), { subreddit: 'VRChat' }); assert.strictEqual(w.reqs.length, 3, 'andere Person in DM: gar kein Abruf');
    w.store.get(G).social = { owner_ok: true };
    await w.SO.H.reddit(it(OWNER), { subreddit: 'VRChat' }); assert.strictEqual(last(), own, 'freigegebener Server');
    await w.SO.H.reddit(it(USER), { subreddit: 'VRChat' }); assert.strictEqual(last(), norm, 'andere Person auf freigegebenem Server: normaler Schlüssel');
    // Autovervollständigung: gleiche Regeln, 18+-Vorschläge nur bei offenem Tor
    const ac = (uid) => w.SO.autocomplete(it(uid, { type: 4, data: { name: 'reddit', options: [{ name: 'subreddit', value: 'vr', focused: true }] } }));
    assert.deepStrictEqual((await ac(USER)).map(x => x.value), ['VRChat']); assert.strictEqual(last(), norm); assert.match(w.reqs[w.reqs.length - 1].url, /nsfw=0/);
    await ac(OWNER); assert.strictEqual(last(), own);
    // Dashboard-Freigabe nur durch die Besitzerin
    const A = w.SO.actions({ bad: m => { throw new Error(m); } });
    await assert.rejects(A.social_owner({ w: { gid: G }, b: { set: true }, s: { user: { id: USER } } }), /Nur die Bot-Besitzerin/);
    const r = await A.social_owner({ w: { gid: '222222222222222222' }, b: { set: true }, s: { user: { id: OWNER } } });
    assert.strictEqual(r.on, true); assert.strictEqual(w.store.get('222222222222222222').social.owner_ok, true);
    // ohne OWNER_ID gibt es keine Besitzerin
    const w2 = setup({ env: { OWNER_ID: '' } }); await w2.SO.H.reddit(it(OWNER, { guild_id: undefined }), { subreddit: 'VRChat' });
    assert.strictEqual(w2.reqs.length, 0);
});

test('Quellen prüfen', () => {
    assert.strictEqual(social.normSource('reddit', 'https://www.reddit.com/r/VRChat/top'), 'VRChat');
    assert.throws(() => social.normSource('reddit', '../x'), /Ungültig/);
    assert.strictEqual(social.normSource('bluesky', '@Name.bsky.social'), 'name.bsky.social');
    assert.strictEqual(social.normSource('mastodon', 'tag:vrchat@social.example'), 'tag:vrchat@social.example');
    assert.strictEqual(social.normSource('youtube', '@GhostNode'), '@GhostNode');
    assert.throws(() => social.normSource('youtube', 'foo/bar'), /YouTube/);
    const w = setup();
    assert.deepStrictEqual(w.SO.validate({ platform: 'reddit', source: 'r/VRChat', sort: 'hot', template: '{title} {url}', nsfw: false }), { platform: 'reddit', source: 'VRChat', sort: 'hot', template: '{title} {url}', rating: 'safe' });
    assert.strictEqual(w.SO.validate({ platform: 'bluesky', source: 'a.bsky.social', nsfw: true }).rating, 'nsfw');
    assert.throws(() => w.SO.validate({ platform: 'x', source: 'a' }), /Anbieter/);
});

test('Auto-Posts (Social): Intervall ≥ 10 min, ohne Wiederholung, Vorlage, 18+ nur über das Tor', async () => {
    const w = setup();
    const W = website.create({ rest: w.rest, log: () => {}, store: w.store, site: { call: async () => ({}) }, adult: w.adult, social: w.SO, botId: () => 'BOT', commandNames: () => [], registerGuild: async () => {} });
    const l = w.store.get(G).autoposts = [{ id: 'p1', name: 'Fuchs', kind: 'social', platform: 'bluesky', source: 'a.bsky.social', sort: 'new', channel: CH, interval: 1, rating: 'safe', seen: [], next_at: 0 }];
    w.state.feed = [post('b3', { provider: 'bluesky' }), post('b2', { provider: 'bluesky' }), post('b1', { provider: 'bluesky' })];
    const t0 = 1_000_000_000_000;
    assert.strictEqual(await W.runAutoposts(t0), 1, 'erster Lauf: nur der neueste');
    assert.match(w.reqs[0].url, /\/v1\/bluesky\/feed\/a\.bsky\.social\?/); assert.match(w.reqs[0].url, /adult=0/);
    assert.deepStrictEqual(l[0].seen, ['b3', 'b2', 'b1']); assert.strictEqual(l[0].next_at, t0 + 10 * 60000, 'Intervall mindestens 10 Minuten');
    assert.strictEqual(await W.runAutoposts(t0 + 9 * 60000), 0, 'zu früh');
    assert.strictEqual(await W.runAutoposts(t0 + 10 * 60000), 0, 'nichts Neues');
    w.state.feed = [post('b5', { provider: 'bluesky' }), post('b4', { provider: 'bluesky' }), ...w.state.feed];
    assert.strictEqual(await W.runAutoposts(t0 + 21 * 60000), 2);
    assert.deepStrictEqual(w.posted.map(p => p.body.embeds[0].title), ['Titel b3', 'Titel b4', 'Titel b5'], 'ältester zuerst');
    assert.strictEqual(await W.runAutoposts(t0 + 40 * 60000), 0, 'kein Duplikat');
    // eigene Vorlage
    l[0].template = '{author}: {title} → {url}'; l[0].next_at = 0; w.state.feed = [post('b6', { provider: 'bluesky', title: 'Neu' }), ...w.state.feed];
    assert.strictEqual(await W.runAutoposts(t0 + 60 * 60000), 1);
    assert.deepStrictEqual(w.posted.pop().body, { content: 'fuchs: Neu → https://reddit.com/r/vrchat/b6', allowed_mentions: { parse: [] } });
    // 18+: Tor zu → pausiert und kein Abruf; Tor offen → nsfw=1
    l[0].rating = 'nsfw'; l[0].next_at = 0; l[0].seen = [];
    const n = w.reqs.length; await W.runAutoposts(t0 + 80 * 60000);
    assert.strictEqual(w.reqs.length, n, 'kein Abruf bei geschlossenem Tor'); assert.strictEqual(l[0].paused, true); assert.match(l[0].last_error, /pausiert/);
    l[0].paused = false; l[0].next_at = 0; w.state.adultWhy = '';
    await W.runAutoposts(t0 + 100 * 60000); assert.match(w.reqs.pop().url, /adult=1/);
    // 18+-Beiträge ohne Freigabe werden herausgefiltert
    l[0].rating = 'safe'; l[0].template = ''; l[0].next_at = 0; l[0].seen = []; w.state.feed = [post('n1', { nsfw: true }), post('n2')]; w.posted.length = 0;
    await W.runAutoposts(t0 + 120 * 60000); assert.strictEqual(w.posted.length, 1); assert.strictEqual(w.posted[0].body.embeds[0].title, 'Titel n2');
    // Not-Aus pausiert auch Social-Auto-Posts mit 18+
    l[0].rating = 'nsfw'; l[0].paused = false; assert.ok(W.pauseAdult(G) >= 1); assert.strictEqual(l[0].paused, true);
});

test('Bestand: Befehle und Auto-Post-Arten bleiben', () => {
    assert.ok(['bild', 'nsfw', 'countdown', 'wetter'].every(n => website.COMMANDS.some(c => c.name === n)));
    assert.ok(typeof website.rssParse === 'function');
    assert.deepStrictEqual(social.COMMANDS.map(c => c.name), ['reddit']);
    assert.ok(social.COMMANDS[0].options[0].autocomplete);
});
