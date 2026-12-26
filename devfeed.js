'use strict';
/*
 * GhostNode-Bot – Automatik-Kanäle (2.13): Releases, GitHub-Feed, CI-Status, Server-Status je Server einstellbar.
 * Eigener Code. Quellen: GitHub-REST-API (öffentliche Endpunkte /repos/{r}/events, /releases, /actions/runs; Doku
 * docs.github.com/rest – nur gelesen) und die Status-Seite der Webseite (status.php?format=json).
 * - GitHub ohne Schlüssel: 60 Abfragen/Stunde je IP. Optional GITHUB_TOKEN (nur Lesen, als Umgebungsvariable/Secret – nie im Code
 *   oder Protokoll) → 5000/Stunde. Abfragen gemeinsam für alle Server (jedes Repo nur einmal je Runde) mit ETag (304 zählt nicht).
 * - Beim ersten Durchlauf wird nur gemerkt (keine Flut alter Beiträge). Gesehene IDs je Server, begrenzt.
 * - Keine Server-/Benutzer-IDs im Code: Kanäle stellt man im Dashboard ein; DMs gehen an den Server-Inhaber (owner_id von Discord).
 * core = { rest, log, store, fetch?, env?, now? }
 */
const COLOR = { release: 0xf3c262, push: 0x38d5e6, pr: 0x9b7bff, issue: 0x7ee0a0, ok: 0x3ba55d, fail: 0xed4245, down: 0xed4245, up: 0x3ba55d };
const REPO = /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/;
const DEFAULT_REPOS = ['ghostnode-labs/vrc_nexus', 'ghostnode-labs/ghostenode', 'ghostnode-labs/node_discord', 'ghostnode-labs/d2_nexus'];
const FEEDS = { releases: '🚀 Releases', github: '🐙 GitHub-Feed', ci: '✅ CI-Status', status: '📡 Server-Status' };
const MAX_REPOS = 12, SEEN_MAX = 400;

/** Status-Vergleich (auch für GhostChat/Telegram, rooms.js): map wird fortgeschrieben, zurück kommen nur echte Wechsel; der erste Stand meldet nichts */
function statusStep(map, services) {
    const out = [], first = !Object.keys(map).length;
    for (const s of services) {
        if (!s || !/^[a-z0-9_-]{1,40}$/i.test(String(s.id || ''))) continue;
        const state = s.state === 'up' ? 'up' : s.state === 'degraded' ? 'degraded' : 'down', prev = map[s.id];
        map[s.id] = state;
        if (!first && prev && prev !== state) out.push({ svc: s, state });
    }
    return out;
}

function create(core) {
    const { rest, log, store } = core;
    const fetchFn = core.fetch || ((u, o) => fetch(u, o));
    const env = () => core.env || process.env;
    const now = () => (core.now ? core.now() : Date.now());
    const uErr = m => Object.assign(new Error(m), { user: true });
    const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
    const token = () => String(env().GITHUB_TOKEN || '').trim();
    const siteBase = () => String(env().NEXUS_BASE || 'https://ghostnode-labs.dev').replace(/\/+$/, '');

    // ---------------- Einstellungen je Server ----------------
    function cfg(gid) {
        const d = store.get(gid);
        if (!d.devfeed || typeof d.devfeed !== 'object') d.devfeed = {};
        const c = d.devfeed;
        if (!Array.isArray(c.repos)) c.repos = DEFAULT_REPOS.slice();
        for (const k of Object.keys(FEEDS)) if (!c[k] || typeof c[k] !== 'object') c[k] = { on: false, channel: '' };
        if (!c.seen || typeof c.seen !== 'object') c.seen = {};
        if (!c.ci_state || typeof c.ci_state !== 'object') c.ci_state = {};
        if (!c.st_state || typeof c.st_state !== 'object') c.st_state = {};
        if (!Array.isArray(c.github.kinds)) c.github.kinds = ['push', 'pr', 'issue'];
        c.dm_owner = !!c.dm_owner;
        return c;
    }
    const anyOn = c => Object.keys(FEEDS).some(k => c[k].on && c[k].channel);

    // ---------------- GitHub (gemeinsamer Zwischenspeicher mit ETag) ----------------
    const etags = new Map(), cache = new Map();   // url → etag / letzte Antwort
    let ghBlockedUntil = 0;
    async function gh(path) {
        if (now() < ghBlockedUntil) throw uErr('GitHub-Abfragen pausiert (Kontingent erschöpft).');
        const url = 'https://api.github.com' + path, h = { Accept: 'application/vnd.github+json', 'User-Agent': 'ghostnode-bot', 'X-GitHub-Api-Version': '2022-11-28' };
        if (token()) h.Authorization = 'Bearer ' + token();
        if (etags.has(url)) h['If-None-Match'] = etags.get(url);
        let r;
        try { r = await fetchFn(url, { headers: h, signal: AbortSignal.timeout(10000) }); } catch (e) { throw uErr('GitHub nicht erreichbar.'); }
        if (r.status === 304) return cache.get(url) || [];
        const rem = Number(r.headers && r.headers.get ? r.headers.get('x-ratelimit-remaining') : NaN), reset = Number(r.headers && r.headers.get ? r.headers.get('x-ratelimit-reset') : NaN);
        if ((r.status === 403 || r.status === 429) && rem === 0 && reset) { ghBlockedUntil = reset * 1000 + 5000; throw uErr('GitHub-Kontingent erschöpft – Pause bis ' + new Date(ghBlockedUntil).toISOString().slice(11, 16) + ' UTC.'); }
        if (r.status === 404) throw uErr('Repo nicht gefunden oder privat (' + clip(path.split('/').slice(2, 4).join('/'), 80) + ').');
        if (!r.ok) throw uErr('GitHub meldet HTTP ' + r.status + '.');
        const j = await r.json().catch(() => null);
        const et = r.headers && r.headers.get ? r.headers.get('etag') : '';
        if (et) etags.set(url, et);
        cache.set(url, j);
        return j;
    }

    // ---------------- Darstellung ----------------
    const repoShort = r => String(r).split('/')[1] || r;
    function releaseEmbed(repo, rel) {
        const body = clip(String(rel.body || '').replace(/\r/g, '').split('\n').filter(l => !/🔞|nsfw|18\+/i.test(l)).join('\n'), 900);   // nie 18+-Zeilen öffentlich
        return { title: '🚀 ' + clip(repoShort(repo) + ' ' + (rel.name || rel.tag_name), 240), url: /^https:\/\/github\.com\//.test(rel.html_url || '') ? rel.html_url : undefined,
            description: body || undefined, color: COLOR.release, footer: { text: repo + (rel.prerelease ? ' · Vorabversion' : '') }, timestamp: rel.published_at || undefined };
    }
    function eventEmbed(repo, ev) {
        const p = ev.payload || {}, who = (ev.actor && ev.actor.display_login) || (ev.actor && ev.actor.login) || '?';
        if (ev.type === 'PushEvent') {
            const branch = String(p.ref || '').replace(/^refs\/heads\//, ''), commits = Array.isArray(p.commits) ? p.commits : [];
            if (!commits.length) {   // seit 2025 liefert GitHub hier keine Commit-Liste mehr – nur vorher/nachher → Vergleichs-Link (+ Nachricht des letzten Commits, falls abrufbar)
                const head = String(p.head || ''), before = String(p.before || '');
                if (!/^[0-9a-f]{7,40}$/.test(head)) return null;
                const cmp = /^[0-9a-f]{7,40}$/.test(before) && !/^0+$/.test(before) ? 'https://github.com/' + repo + '/compare/' + before.slice(0, 12) + '...' + head.slice(0, 12) : 'https://github.com/' + repo + '/commit/' + head;
                return { title: '🐙 Push → ' + repoShort(repo) + ':' + clip(branch, 60), url: cmp, description: '`' + head.slice(0, 7) + '`', color: COLOR.push, footer: { text: repo + ' · ' + who }, timestamp: ev.created_at, _head: head };
            }
            const lines = commits.slice(-5).map(c => '`' + String(c.sha || '').slice(0, 7) + '` ' + clip(String(c.message || '').split('\n')[0], 90));
            return { title: '🐙 ' + commits.length + ' Commit' + (commits.length === 1 ? '' : 's') + ' → ' + repoShort(repo) + ':' + clip(branch, 60),
                url: 'https://github.com/' + repo + '/commits/' + encodeURIComponent(branch), description: lines.join('\n') + (commits.length > 5 ? '\n…' : ''), color: COLOR.push, footer: { text: repo + ' · ' + who }, timestamp: ev.created_at };
        }
        if (ev.type === 'PullRequestEvent') {
            const pr = p.pull_request || {}, act = p.action === 'closed' ? (pr.merged ? 'zusammengeführt' : 'geschlossen') : p.action === 'opened' ? 'geöffnet' : p.action === 'reopened' ? 'wieder geöffnet' : '';
            if (!act) return null;
            return { title: '🔀 PR #' + pr.number + ' ' + act + ': ' + clip(pr.title, 200), url: /^https:\/\/github\.com\//.test(pr.html_url || '') ? pr.html_url : undefined, color: COLOR.pr, footer: { text: repo + ' · ' + who }, timestamp: ev.created_at };
        }
        if (ev.type === 'IssuesEvent') {
            const is = p.issue || {}, act = { opened: 'neu', closed: 'geschlossen', reopened: 'wieder offen' }[p.action];
            if (!act) return null;
            return { title: '🐞 Issue #' + is.number + ' ' + act + ': ' + clip(is.title, 200), url: /^https:\/\/github\.com\//.test(is.html_url || '') ? is.html_url : undefined, color: COLOR.issue, footer: { text: repo + ' · ' + who }, timestamp: ev.created_at };
        }
        return null;
    }
    const kindOf = t => (t === 'PushEvent' ? 'push' : t === 'PullRequestEvent' ? 'pr' : t === 'IssuesEvent' ? 'issue' : '');
    function ciEmbed(repo, run, prev) {
        const ok = run.conclusion === 'success';
        const title = (ok ? (prev === 'failure' ? '✅ Wieder grün: ' : '✅ ') : '❌ Fehlgeschlagen: ') + clip(run.name || 'Workflow', 120) + ' · ' + repoShort(repo) + ':' + clip(run.head_branch || '', 60);
        return { title, url: /^https:\/\/github\.com\//.test(run.html_url || '') ? run.html_url : undefined, description: clip(String((run.head_commit && run.head_commit.message) || run.display_title || '').split('\n')[0], 200) || undefined,
            color: ok ? COLOR.ok : COLOR.fail, footer: { text: repo + ' · ' + (run.event || '') }, timestamp: run.updated_at || undefined };
    }
    const statusEmbed = (svc, up) => ({ title: (up ? '🟢 Wieder erreichbar: ' : (svc.state === 'degraded' ? '🟡 Eingeschränkt: ' : '🔴 Ausgefallen: ')) + clip((svc.icon ? svc.icon + ' ' : '') + svc.name, 200),
        description: up ? undefined : clip(svc.msg || '', 300) || undefined, color: up ? COLOR.up : COLOR.down, footer: { text: 'GhostNode-Status' }, timestamp: new Date(now()).toISOString(), url: siteBase() + '/status.php' });

    // ---------------- Senden ----------------
    async function post(cid, embed) { return rest('POST', '/channels/' + cid + '/messages', { embeds: [embed], allowed_mentions: { parse: [] } }); }
    async function dmOwner(gid, embed) {
        try {
            const g = await rest('GET', '/guilds/' + gid);
            if (!g || !g.owner_id) return false;
            const ch = await rest('POST', '/users/@me/channels', { recipient_id: String(g.owner_id) });
            await rest('POST', '/channels/' + ch.id + '/messages', { content: '🔔 Automatik-Hinweis von **' + clip(g.name, 80) + '**', embeds: [embed], allowed_mentions: { parse: [] } });
            return true;
        } catch (e) { log('Automatik: DM an Inhaber nicht möglich', gid, e.message); return false; }
    }
    function remember(c, key, id) { const l = c.seen[key] = Array.isArray(c.seen[key]) ? c.seen[key] : []; if (l.includes(id)) return false; l.push(id); if (l.length > SEEN_MAX) l.splice(0, l.length - SEEN_MAX); return true; }

    // ---------------- Eine Runde ----------------
    let lastGh = -Infinity, lastStatus = -Infinity, running = false;   // erster Lauf sofort
    const ghEvery = () => (token() ? 5 : 20) * 60000;   // ohne Schlüssel sparsam (60/Stunde für alle Repos zusammen)
    async function tick(force = false) {
        if (running) return { skipped: true };
        running = true;
        const out = { posted: 0, errors: [] };
        try {
            const guilds = (store.guilds ? store.guilds() : []).filter(gid => { try { return anyOn(cfg(gid)); } catch (e) { return false; } });
            if (!guilds.length) return out;
            // Server-Status (alle 2 min)
            if (force || now() - lastStatus >= 2 * 60000) {
                lastStatus = now();
                const sg = guilds.filter(g => cfg(g).status.on && cfg(g).status.channel);
                if (sg.length) {
                    let st = null;
                    try { const r = await fetchFn(siteBase() + '/status.php?format=json', { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'ghostnode-bot' } }); st = r.ok ? await r.json() : null; } catch (e) { st = null; }
                    if (st && Array.isArray(st.services) && !st.stale) {
                        for (const gid of sg) {
                            const c = cfg(gid);
                            for (const { svc, state } of statusStep(c.st_state, st.services)) {
                                const e = statusEmbed(svc, state === 'up');
                                try { await post(c.status.channel, e); out.posted++; } catch (er) { out.errors.push(er.message); }
                                if (state === 'down' && c.dm_owner) await dmOwner(gid, e);
                            }
                            store.save(gid);
                        }
                    }
                }
            }
            // GitHub (Releases, Feed, CI)
            if (force || now() - lastGh >= ghEvery()) {
                lastGh = now();
                const repos = [...new Set(guilds.flatMap(g => { const c = cfg(g); return (c.releases.on || c.github.on || c.ci.on) ? c.repos : []; }))].filter(r => REPO.test(r)).slice(0, 30);
                const data = {};
                for (const r of repos) {
                    data[r] = {};
                    const want = gs => guilds.some(g => { const c = cfg(g); return c[gs].on && c[gs].channel && c.repos.includes(r); });
                    try { if (want('releases')) data[r].releases = await gh('/repos/' + r + '/releases?per_page=5'); } catch (e) { out.errors.push(r + ': ' + e.message); }
                    try { if (want('github')) data[r].events = await gh('/repos/' + r + '/events?per_page=30'); } catch (e) { out.errors.push(r + ': ' + e.message); }
                    try { if (want('ci')) data[r].runs = await gh('/repos/' + r + '/actions/runs?per_page=15&status=completed'); } catch (e) { out.errors.push(r + ': ' + e.message); }
                }
                for (const gid of guilds) {
                    const c = cfg(gid);
                    for (const r of c.repos) {
                        const d = data[r]; if (!d) continue;
                        if (c.releases.on && c.releases.channel && Array.isArray(d.releases)) {
                            const key = 'rel:' + r, first = !Array.isArray(c.seen[key]);
                            for (const rel of d.releases.filter(x => x && x.id && !x.draft).slice().reverse()) {
                                if (!remember(c, key, String(rel.id)) || first) continue;
                                try { await post(c.releases.channel, releaseEmbed(r, rel)); out.posted++; } catch (e) { out.errors.push(e.message); }
                            }
                            if (first) c.seen[key] = c.seen[key] || [];
                        }
                        if (c.github.on && c.github.channel && Array.isArray(d.events)) {
                            const key = 'ev:' + r, first = !Array.isArray(c.seen[key]);
                            let n = 0;
                            for (const ev of d.events.slice().reverse()) {
                                if (!ev || !ev.id || !remember(c, key, String(ev.id)) || first) continue;
                                const k = kindOf(ev.type); if (!k || !c.github.kinds.includes(k)) continue;
                                const e = eventEmbed(r, ev); if (!e || n >= 5) continue;   // höchstens 5 je Repo und Runde
                                if (e._head) {   // Nachricht des letzten Commits nachladen (zählt gegen das Kontingent → nur mit Schlüssel)
                                    if (token()) { try { const cm = await gh('/repos/' + r + '/commits/' + e._head); const msg = cm && cm.commit && cm.commit.message; if (msg) e.description = '`' + e._head.slice(0, 7) + '` ' + clip(String(msg).split('\n')[0], 180); } catch (er) { /* nur Link */ } }
                                    delete e._head;
                                }
                                try { await post(c.github.channel, e); out.posted++; n++; } catch (er) { out.errors.push(er.message); }
                            }
                            if (first) c.seen[key] = c.seen[key] || [];
                        }
                        if (c.ci.on && c.ci.channel && d.runs && Array.isArray(d.runs.workflow_runs)) {
                            const runs = d.runs.workflow_runs.filter(x => x && x.id && x.status === 'completed' && ['success', 'failure'].includes(x.conclusion)).sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)));
                            for (const run of runs) {
                                const sk = r + '|' + (run.workflow_id || run.name) + '|' + (run.head_branch || ''), prev = c.ci_state[sk];
                                if (!remember(c, 'ci:' + r, String(run.id))) continue;
                                c.ci_state[sk] = run.conclusion;
                                if (!prev || prev === run.conclusion) continue;   // nur Wechsel grün ↔ rot melden (erster Lauf = Ausgangsstand)
                                const e = ciEmbed(r, run, prev);
                                try { await post(c.ci.channel, e); out.posted++; } catch (er) { out.errors.push(er.message); }
                                if (run.conclusion === 'failure' && c.dm_owner) await dmOwner(gid, e);
                            }
                        }
                    }
                    c.last = { at: now(), errors: out.errors.slice(0, 5) };
                    store.save(gid);
                }
            }
            return out;
        } finally { running = false; }
    }

    // ---------------- Dashboard ----------------
    function actions(hp) {
        const { bad } = hp;
        const view = c => ({ repos: c.repos, dm_owner: c.dm_owner, kinds: c.github.kinds, token: !!token(), interval: ghEvery() / 60000, last: c.last || null,
            feeds: Object.fromEntries(Object.keys(FEEDS).map(k => [k, { label: FEEDS[k], on: !!c[k].on, channel: String(c[k].channel || '') }])) });
        return {
            async devfeed_get({ w }) { return view(cfg(w.gid)); },
            async devfeed_set({ w, b }) {
                hp.need(w, hp.P.GUILD);
                const c = cfg(w.gid);
                if (b.repos !== undefined) {
                    const list = String(b.repos).split(/[\s,]+/).map(x => x.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/+$/, '')).filter(Boolean);
                    const badOnes = list.filter(x => !REPO.test(x)); if (badOnes.length) bad('Ungültige Repos: ' + badOnes.slice(0, 3).join(', ') + ' (Form: besitzer/name).');
                    if (list.length > MAX_REPOS) bad('Höchstens ' + MAX_REPOS + ' Repos.');
                    c.repos = [...new Set(list)];
                }
                for (const k of Object.keys(FEEDS)) {
                    const f = b[k]; if (!f || typeof f !== 'object') continue;
                    if (f.channel !== undefined) {
                        const ch = String(f.channel || '');
                        if (ch && !/^\d{15,22}$/.test(ch)) bad('Ungültiger Kanal.');
                        if (ch) { const { perm } = await hp.chPerm(w, ch); if ((perm & hp.P.VIEW) !== hp.P.VIEW) bad('Diesen Kanal kannst du nicht sehen.'); }
                        c[k].channel = ch;
                    }
                    if (f.on !== undefined) c[k].on = !!f.on;
                }
                if (Array.isArray(b.kinds)) c.github.kinds = b.kinds.filter(x => ['push', 'pr', 'issue'].includes(x));
                if (b.dm_owner !== undefined) c.dm_owner = !!b.dm_owner;
                store.save(w.gid);
                log('Automatik-Kanäle geändert', w.gid);
                return view(c);
            },
            async devfeed_test({ w, b }) {
                hp.need(w, hp.P.GUILD);
                const c = cfg(w.gid), k = Object.prototype.hasOwnProperty.call(FEEDS, b.feed) ? b.feed : '';
                if (!k || !c[k].channel) bad('Erst einen Kanal einstellen.');
                await post(c[k].channel, { title: '🧪 Test: ' + FEEDS[k], description: 'So sehen Beiträge dieses Automatik-Kanals aus.', color: COLOR.push, footer: { text: 'GhostBot' } });
                return { ok: true };
            },
        };
    }

    /** neueste Releases eines Repos (auch für GhostChat/Telegram, community.js) – nur Titel und Link, nie 18+ */
    // eigenes, kleines Kontingent (je Stunde) und eigene Zwischenstände: Raum-Feeds dürfen die Discord-Feeds nie anhalten
    const own = { used: [], etags: new Map(), cache: new Map(), blocked: 0 };
    async function releases(repo) {
        const t = now();
        own.used = own.used.filter(x => x > t - 3600000);
        if (t < own.blocked || own.used.length >= 20) throw uErr('Kontingent der Raum-Feeds erschöpft – später erneut.');
        own.used.push(t);
        const url = 'https://api.github.com/repos/' + repo + '/releases?per_page=5', h = { Accept: 'application/vnd.github+json', 'User-Agent': 'ghostnode-bot', 'X-GitHub-Api-Version': '2022-11-28' };
        if (token()) h.Authorization = 'Bearer ' + token();
        if (own.etags.has(url)) h['If-None-Match'] = own.etags.get(url);
        let r;
        try { r = await fetchFn(url, { headers: h, signal: AbortSignal.timeout(10000) }); } catch (e) { throw uErr('GitHub nicht erreichbar.'); }
        const head = k => (r.headers && r.headers.get ? r.headers.get(k) : null);
        const rest = head('x-ratelimit-remaining') === null ? NaN : Number(head('x-ratelimit-remaining')), reset = Number(head('x-ratelimit-reset'));
        if (rest < 20) own.blocked = reset ? reset * 1000 + 5000 : t + 3600000;   // den Rest den Discord-Feeds lassen
        let list = own.cache.get(url) || [];
        if (r.status !== 304) {
            if (!r.ok) throw uErr('GitHub meldet HTTP ' + r.status + '.');
            list = await r.json().catch(() => []);
            if (head('etag')) own.etags.set(url, head('etag'));
            own.cache.set(url, list);
        }
        return (Array.isArray(list) ? list : []).filter(r => r && !r.draft && !/🔞|nsfw|18\+/i.test(String(r.name) + ' ' + r.tag_name)).map(r => ({ id: String(r.id), name: clip(r.name || r.tag_name, 120), url: /^https:\/\/github\.com\//.test(r.html_url || '') ? r.html_url : '' }));
    }
    return { tick, actions, cfg, releases, FEEDS, DEFAULT_REPOS, _test: { gh, eventEmbed, releaseEmbed, ciEmbed, statusEmbed, reset: () => { lastGh = -Infinity; lastStatus = -Infinity; etags.clear(); cache.clear(); ghBlockedUntil = 0; } } };
}

module.exports = { create, FEEDS, DEFAULT_REPOS, statusStep };
