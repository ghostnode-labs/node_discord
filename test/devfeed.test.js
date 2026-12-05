'use strict';
// Automatik-Kanäle (devfeed.js) – nur Mocks: kein GitHub, kein Discord, keine Webseite.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const DF = require('../devfeed');

const G = '111111111111111111', CH = { rel: '222222222222222201', gh: '222222222222222202', ci: '222222222222222203', st: '222222222222222204' }, OWNER = '333333333333333333';

function rig(o = {}) {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'gn-df-')));
    const posts = [], dms = [], calls = [];
    let t = 1_000_000;
    const data = { releases: [], events: [], runs: { workflow_runs: [] }, status: { ok: true, stale: false, services: [] } };
    const etagHits = { n: 0 };
    const fetch = async (url, opt) => {
        calls.push(url);
        const h = { get: k => ({ etag: '"e1"', 'x-ratelimit-remaining': o.rateZero ? '0' : '50', 'x-ratelimit-reset': '2000' }[k.toLowerCase()] || null) };
        if (o.rateZero && /api\.github\.com/.test(url)) return { ok: false, status: 403, headers: h, json: async () => ({}) };
        if (opt && opt.headers && opt.headers['If-None-Match'] && o.etag304) { etagHits.n++; return { ok: false, status: 304, headers: h, json: async () => null }; }
        let body = null;
        if (/status\.php/.test(url)) body = data.status;
        else if (/\/releases/.test(url)) body = data.releases;
        else if (/\/events/.test(url)) body = data.events;
        else if (/\/actions\/runs/.test(url)) body = data.runs;
        return { ok: true, status: 200, headers: h, json: async () => body };
    };
    const rest = async (m, route, body) => {
        if (m === 'GET' && route === '/guilds/' + G) return { id: G, name: 'Dev', owner_id: OWNER };
        if (m === 'POST' && route === '/users/@me/channels') return { id: 'dm-' + body.recipient_id };
        if (m === 'POST' && /^\/channels\/dm-/.test(route)) { dms.push(body); return { id: 'x' }; }
        if (m === 'POST' && /\/messages$/.test(route)) { posts.push({ ch: route.split('/')[2], body }); return { id: 'm' + posts.length }; }
        throw new Error('unerwartet ' + m + ' ' + route);
    };
    const env = Object.assign({ NEXUS_BASE: 'https://site.example' }, o.env || {});
    const df = DF.create({ rest, log: () => {}, store, fetch, env, now: () => t });
    const c = df.cfg(G);
    c.repos = ['ghostnode-labs/demo'];
    c.releases = { on: true, channel: CH.rel }; c.github = { on: true, channel: CH.gh, kinds: ['push', 'pr', 'issue'] }; c.ci = { on: true, channel: CH.ci }; c.status = { on: true, channel: CH.st };
    store.save(G);
    return { df, store, posts, dms, calls, data, etagHits, advance: ms => { t += ms; }, c: () => df.cfg(G) };
}
const run = (id, conclusion, at, branch = 'main') => ({ id, name: 'Build', workflow_id: 7, head_branch: branch, status: 'completed', conclusion, updated_at: at, html_url: 'https://github.com/ghostnode-labs/demo/actions/runs/' + id, event: 'push', head_commit: { message: 'fix ' + id } });
const svc = (id, state) => ({ id, icon: '🌐', name: 'Website ' + id, state, ok: state === 'up', msg: state === 'up' ? 'ok' : 'Zeitüberschreitung' });

test('erster Durchlauf merkt nur (keine Flut), danach nur Neues', async () => {
    const r = rig();
    r.data.releases = [{ id: 1, tag_name: 'v1.0.0', name: 'v1.0.0', body: 'Erste', html_url: 'https://github.com/ghostnode-labs/demo/releases/tag/v1.0.0' }];
    r.data.events = [{ id: 'e1', type: 'PushEvent', actor: { login: 'dev' }, created_at: '2026-12-05T10:00:00Z', payload: { ref: 'refs/heads/main', commits: [{ sha: 'abcdef1234', message: 'Alt' }] } }];
    r.data.runs.workflow_runs = [run(10, 'success', '2026-12-05T10:00:00Z')];
    r.data.status.services = [svc('site', 'up')];
    await r.df.tick(true);
    assert.strictEqual(r.posts.length, 0, 'erster Lauf postet nichts: ' + JSON.stringify(r.posts.map(p => p.body.embeds[0].title)));
    // Neues kommt dazu
    r.data.releases = [{ id: 2, tag_name: 'v1.1.0', name: 'v1.1.0', body: 'Neu\n🔞 geheime Zeile\nmehr', html_url: 'https://github.com/ghostnode-labs/demo/releases/tag/v1.1.0' }, ...r.data.releases];
    r.data.events = [{ id: 'e2', type: 'PullRequestEvent', actor: { login: 'dev' }, created_at: '2026-12-05T11:00:00Z', payload: { action: 'closed', pull_request: { number: 5, title: 'Feature', merged: true, html_url: 'https://github.com/ghostnode-labs/demo/pull/5' } } },
        { id: 'e3', type: 'WatchEvent', actor: { login: 'x' }, payload: {} }, ...r.data.events];
    await r.df.tick(true);
    const rel = r.posts.filter(p => p.ch === CH.rel), gh = r.posts.filter(p => p.ch === CH.gh);
    assert.strictEqual(rel.length, 1); assert.match(rel[0].body.embeds[0].title, /demo v1\.1\.0/);
    assert.ok(!/geheime/.test(rel[0].body.embeds[0].description), 'keine 18+-Zeilen aus Release-Texten');
    assert.strictEqual(gh.length, 1, 'nur der PR, kein WatchEvent'); assert.match(gh[0].body.embeds[0].title, /PR #5 zusammengeführt/);
    assert.deepStrictEqual(rel[0].body.allowed_mentions, { parse: [] });
    // noch einmal: nichts doppelt
    const before = r.posts.length; await r.df.tick(true); assert.strictEqual(r.posts.length, before, 'nichts doppelt');
});

test('CI: nur Wechsel grün ↔ rot, DM an Inhaber bei Rot (wenn an)', async () => {
    const r = rig(); r.c().dm_owner = true;
    r.data.runs.workflow_runs = [run(1, 'success', '2026-12-05T10:00:00Z')];
    await r.df.tick(true); assert.strictEqual(r.posts.filter(p => p.ch === CH.ci).length, 0, 'Ausgangsstand');
    r.data.runs.workflow_runs = [run(2, 'success', '2026-12-05T10:10:00Z'), ...r.data.runs.workflow_runs];
    await r.df.tick(true); assert.strictEqual(r.posts.filter(p => p.ch === CH.ci).length, 0, 'grün → grün: still');
    r.data.runs.workflow_runs = [run(3, 'failure', '2026-12-05T10:20:00Z'), ...r.data.runs.workflow_runs];
    await r.df.tick(true);
    let ci = r.posts.filter(p => p.ch === CH.ci); assert.strictEqual(ci.length, 1); assert.match(ci[0].body.embeds[0].title, /^❌/);
    assert.strictEqual(r.dms.length, 1, 'DM an Inhaber');
    r.data.runs.workflow_runs = [run(4, 'failure', '2026-12-05T10:30:00Z'), ...r.data.runs.workflow_runs];
    await r.df.tick(true); assert.strictEqual(r.posts.filter(p => p.ch === CH.ci).length, 1, 'rot → rot: still');
    r.data.runs.workflow_runs = [run(5, 'success', '2026-12-05T10:40:00Z'), ...r.data.runs.workflow_runs];
    await r.df.tick(true); ci = r.posts.filter(p => p.ch === CH.ci); assert.strictEqual(ci.length, 2); assert.match(ci[1].body.embeds[0].title, /Wieder grün/);
});

test('Server-Status: nur Änderungen, DM bei Ausfall, veraltete Messung wird ignoriert', async () => {
    const r = rig(); r.c().dm_owner = true;
    r.data.status.services = [svc('site', 'up'), svc('mail', 'up')];
    await r.df.tick(true); assert.strictEqual(r.posts.length, 0);
    r.data.status.services = [svc('site', 'down'), svc('mail', 'up')];
    await r.df.tick(true);
    let st = r.posts.filter(p => p.ch === CH.st); assert.strictEqual(st.length, 1); assert.match(st[0].body.embeds[0].title, /Ausgefallen/); assert.strictEqual(r.dms.length, 1);
    r.data.status.stale = true; r.data.status.services = [svc('site', 'up'), svc('mail', 'down')];
    await r.df.tick(true); assert.strictEqual(r.posts.filter(p => p.ch === CH.st).length, 1, 'veraltet → nichts');
    r.data.status.stale = false; r.data.status.services = [svc('site', 'up'), svc('mail', 'up')];
    await r.df.tick(true); st = r.posts.filter(p => p.ch === CH.st); assert.strictEqual(st.length, 2); assert.match(st[1].body.embeds[0].title, /Wieder erreichbar/);
});

test('ohne eingeschaltete Feeds: keine Abfragen; Takt ohne Schlüssel 20 min, mit 5 min; Schlüssel nie in Nachrichten', async () => {
    const r = rig();
    for (const k of ['releases', 'github', 'ci', 'status']) r.c()[k].on = false;
    await r.df.tick(true); assert.strictEqual(r.calls.length, 0);
    const r2 = rig({ env: { GITHUB_TOKEN: 'ghp_GEHEIM123' } });
    await r2.df.tick();
    const n = r2.calls.filter(u => /github/.test(u)).length; assert.ok(n > 0);
    r2.advance(6 * 60000); await r2.df.tick(); assert.ok(r2.calls.filter(u => /github/.test(u)).length > n, 'mit Schlüssel nach 6 min wieder');
    assert.ok(!JSON.stringify(r2.posts).includes('GEHEIM'));
    const r3 = rig(); await r3.df.tick(); const m = r3.calls.filter(u => /github/.test(u)).length;
    r3.advance(6 * 60000); await r3.df.tick(); assert.strictEqual(r3.calls.filter(u => /github/.test(u)).length, m, 'ohne Schlüssel erst nach 20 min');
});

test('GitHub-Kontingent erschöpft → Pause statt Dauerfeuer, Fehler im Stand', async () => {
    const r = rig({ rateZero: true });
    await r.df.tick(true);
    const n = r.calls.filter(u => /github/.test(u)).length;
    await r.df.tick(true);
    assert.strictEqual(r.calls.filter(u => /github/.test(u)).length, n, 'während der Pause keine weiteren Abfragen');
    assert.ok((r.c().last.errors || []).some(e => /Kontingent|pausiert/.test(e)));
});

test('Push ohne Commit-Liste (neues GitHub-Format): Vergleichs-Link, interne Felder nie im Beitrag', async () => {
    const r = rig();
    r.data.events = [];
    await r.df.tick(true);
    r.data.events = [{ id: 'p1', type: 'PushEvent', actor: { login: 'dev' }, created_at: '2026-12-05T12:00:00Z', payload: { ref: 'refs/heads/main', head: 'a'.repeat(40), before: 'b'.repeat(40) } }];
    await r.df.tick(true);
    const gh = r.posts.filter(p => p.ch === CH.gh);
    assert.strictEqual(gh.length, 1);
    const e = gh[0].body.embeds[0];
    assert.match(e.title, /Push → demo:main/); assert.match(e.url, /\/compare\/bbbbbbbbbbbb\.\.\.aaaaaaaaaaaa$/); assert.ok(!('_head' in e));
});
