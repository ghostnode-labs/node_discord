'use strict';
/* 2.11: Banne und Protokoll von der Webseite (siteapi „ban“/„log“) – nur mit nachgebauter Discord-API */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Store } = require('../store');
const website = require('../website');
const server = require('../server');

const G1 = '111111111111111111', G2 = '222222222222222222', G3 = '333333333333333333';
const BOT = '799999999999999999', OWNER = '700000000000000001', BAD = '700000000000000007', MOD = '700000000000000008';
const R_BOT = '600000000000000098', R_TOP = '600000000000000099';
const C_LOG = '500000000000000010', C_18 = '500000000000000011', C_FREMD = '500000000000000012', C_VOICE = '500000000000000013';

function world(opts = {}) {
    const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'gn-ban-'));
    const clock = opts.clock || { t: 1800000000000 };
    const calls = [], posted = [];
    const mkGuild = (gid, botPerm) => ({
        id: gid, name: 'Server ' + gid.slice(0, 1), owner_id: OWNER, bans: new Map(),
        roles: [{ id: gid, name: '@everyone', permissions: '0', position: 0 }, { id: R_BOT, name: 'Bot', permissions: botPerm, position: 10 }, { id: R_TOP, name: 'Chef', permissions: '0', position: 20 }],
        members: { [BOT]: [R_BOT], [OWNER]: [], [BAD]: [], [MOD]: [R_TOP] },
    });
    const guilds = opts.guilds || { [G1]: mkGuild(G1, '4'), [G2]: mkGuild(G2, '8'), [G3]: mkGuild(G3, '4') };
    const channels = { [C_LOG]: { id: C_LOG, guild_id: G1, type: 0, nsfw: false }, [C_18]: { id: C_18, guild_id: G1, type: 0, nsfw: true },
        [C_FREMD]: { id: C_FREMD, guild_id: '444444444444444444', type: 0, nsfw: false }, [C_VOICE]: { id: C_VOICE, guild_id: G1, type: 2, nsfw: false } };
    const nf = what => Promise.reject(new Error('Discord GET x: HTTP 404 – Unknown ' + what));
    const rest = async (m, route, body, tries, extra) => {
        calls.push({ m, route, body, extra });
        const r = route.split('?')[0];
        let x = /^\/guilds\/(\d+)$/.exec(r);
        if (x) { const g = guilds[x[1]]; return g ? { id: g.id, name: g.name, owner_id: g.owner_id, roles: g.roles } : nf('Guild'); }
        x = /^\/guilds\/(\d+)\/members\/(\d+)$/.exec(r);
        if (x && m === 'GET') { const g = guilds[x[1]]; return g && g.members[x[2]] ? { user: { id: x[2] }, roles: g.members[x[2]] } : nf('Member'); }
        x = /^\/guilds\/(\d+)\/bans\/(\d+)$/.exec(r);
        if (x) {
            const g = guilds[x[1]];
            if (m === 'GET') return g.bans.has(x[2]) ? { user: { id: x[2] }, reason: g.bans.get(x[2]) } : nf('Ban');
            if (m === 'PUT') { const bp = BigInt(g.roles.find(y => y.id === R_BOT).permissions); if (!(bp & 12n)) throw new Error('Discord PUT x: HTTP 403 – Missing Permissions'); g.bans.set(x[2], decodeURIComponent(extra['X-Audit-Log-Reason'])); return null; }
            if (m === 'DELETE') { if (!g.bans.has(x[2])) return nf('Ban'); g.bans.delete(x[2]); return null; }
        }
        x = /^\/channels\/(\d+)$/.exec(r);
        if (x && m === 'GET') return channels[x[1]] || nf('Channel');
        x = /^\/channels\/(\d+)\/messages$/.exec(r);
        if (x && m === 'POST') { posted.push({ channel: x[1], body }); return { id: String(posted.length) }; }
        return {};
    };
    const store = new Store(dir);
    for (const g of [G1, G2, G3]) { store.get(g).meta.name = 'Server'; }
    store.get(G1).meta.site_default = true;
    store.get(G1).cfg.modlog_channel = C_LOG;
    const adult = { siteState: opts.siteState || (async () => ({ on: true })), check: async () => '', remember: () => {}, audit: () => {}, mayConfigure: async () => false };
    const W = website.create({ rest, log: () => {}, store, adult, botId: () => BOT, now: () => clock.t, commandNames: () => [] });
    return { W, rest, store, calls, posted, guilds, channels, clock, dir };
}
const ban = (w, extra = {}) => w.W.siteHandle('ban', Object.assign({ op: 'ban', user: BAD, reason: 'GhostNode: Spam', until: 0, ref: 'gn-ban-1', guild: '' }, extra));

test('Bann: Webseiten-Server immer, andere nur mit Opt-in; Mod-Log; Referenz gemerkt', async () => {
    const w = world();
    const r = await ban(w);
    assert.strictEqual(r.ok, 1);
    assert.deepStrictEqual(Object.keys(r.guilds), [G1], 'ohne Opt-in nur der Server der Webseite');
    assert.ok(w.guilds[G1].bans.has(BAD));
    assert.match(w.guilds[G1].bans.get(BAD), /^GhostNode: Spam \[gn-ban-1\]/);
    assert.ok(!w.guilds[G2].bans.has(BAD) && !w.guilds[G3].bans.has(BAD));
    assert.strictEqual(w.store.get(G1).gnban.bans[BAD].ref, 'gn-ban-1');
    const ml = w.posted.find(p => p.channel === C_LOG);
    assert.ok(ml && /Bann \(GhostNode\)/.test(ml.body.embeds[0].title));
    assert.deepStrictEqual(ml.body.allowed_mentions, { parse: [] });
    // Opt-in über das Dashboard (braucht eigenes Bann-Recht)
    const S = server.create({ rest: w.rest, store: w.store, log: () => {}, roleGuard: require('../rolesafe').createRoleGuard({ rest: w.rest, botId: () => BOT }) });
    S.extend(w.W.actions(S.helpers));
    const acts = w.W.actions(S.helpers);
    const wNo = { gid: G2, uid: MOD, perm: 0n }, wYes = { gid: G2, uid: MOD, perm: server.P.BAN };
    await assert.rejects(acts.gnban_cfg({ w: wNo, b: { on: true }, who: 'Mod' }), /Mitglieder bannen|fehlt/);
    const m = await acts.gnban_cfg({ w: wYes, b: { on: true }, who: 'Mod' });
    assert.match(m.msg, /übernommen/);
    assert.strictEqual((await acts.gnban({ w: wYes })).on, true);
    const r2 = await ban(w, { ref: 'gn-ban-2', reason: 'Belästigung' });
    assert.deepStrictEqual(Object.keys(r2.guilds).sort(), [G1, G2]);
    assert.match(w.guilds[G2].bans.get(BAD), /^GhostNode: Belästigung/, 'Präfix GhostNode wird ergänzt');
    assert.ok(!w.guilds[G3].bans.has(BAD), 'G3 ohne Opt-in bleibt unberührt');
});

test('Entbannen hebt nur GhostNode-Banne auf, nie manuelle', async () => {
    const w = world();
    w.store.get(G2).gnban = { on: true };
    w.guilds[G2].bans.set(BAD, 'manuell vom Team');   // manueller Bann auf G2
    const r = await ban(w);
    assert.strictEqual(r.guilds[G2], 'manuell');
    assert.ok(!w.store.get(G2).gnban.bans[BAD], 'manueller Bann wird nicht als GhostNode-Bann gemerkt');
    // falsche Referenz → nichts
    let u = await w.W.siteHandle('unban', {}).catch(e => e); assert.match(u.message, /Unbekannte Aktion/);
    u = await w.W.siteHandle('ban', { op: 'unban', user: BAD, ref: 'gn-ban-9' });
    assert.strictEqual(u.guilds[G1], 'kein GhostNode-Bann');
    assert.ok(w.guilds[G1].bans.has(BAD));
    u = await w.W.siteHandle('ban', { op: 'unban', user: BAD, ref: 'gn-ban-1' });
    assert.strictEqual(u.ok, 1);
    assert.ok(!w.guilds[G1].bans.has(BAD), 'GhostNode-Bann aufgehoben');
    assert.strictEqual(w.guilds[G2].bans.get(BAD), 'manuell vom Team', 'manueller Bann bleibt');
    assert.ok(w.posted.some(p => /Bann aufgehoben/.test(p.body.embeds[0].title)));
    // ohne GhostNode-Bann irgendwo: ok, nichts getan
    const z = await w.W.siteHandle('ban', { op: 'unban', user: '700000000000000123', ref: 'gn-ban-1' });
    assert.deepStrictEqual(z, { ok: 1, guilds: {} });
});

test('Strenge Prüfung der Eingaben', async () => {
    const w = world();
    for (const bad of [{ user: '123' }, { user: '7000000000000000071' + 'x' }, { user: '<@700000000000000007>' }, { ref: 'gn-ban-' }, { ref: 'x-1' }, { ref: 'gn-ban-1; DROP' }, { guild: 'abc' }, { until: -5 }, { until: 1.5 }, { until: 'morgen' }, { op: 'kick' }])
        await assert.rejects(ban(w, bad), Error, JSON.stringify(bad));
    assert.strictEqual(w.calls.filter(c => c.m === 'PUT').length, 0);
    // Ablauf in der Vergangenheit → nichts tun
    const r = await ban(w, { until: Math.floor(w.clock.t / 1000) - 60 });
    assert.strictEqual(r.expired, 1);
    assert.ok(!w.guilds[G1].bans.has(BAD));
});

test('Fehlendes Bann-Recht / Rollen-Reihenfolge: Fehler auf dem Webseiten-Server, Liste auf anderen', async () => {
    const w = world();
    w.guilds[G1].roles.find(r => r.id === R_BOT).permissions = '0';
    await assert.rejects(ban(w), /fehlt .*Mitglieder bannen/);
    assert.match(w.store.get(G1).gnban.last_error, /Mitglieder bannen/);
    w.guilds[G1].roles.find(r => r.id === R_BOT).permissions = '4';
    // Ziel mit höherer Rolle als der Bot
    await assert.rejects(w.W.siteHandle('ban', { op: 'ban', user: MOD, ref: 'gn-ban-3', reason: 'x' }), /Bot-Rolle/);
    await assert.rejects(w.W.siteHandle('ban', { op: 'ban', user: OWNER, ref: 'gn-ban-3', reason: 'x' }), /Inhaber/);
    // Opt-in-Server ohne Recht: ok für die Webseite, Fehler in failed + im Dashboard sichtbar
    w.store.get(G3).gnban = { on: true };
    w.guilds[G3].roles.find(r => r.id === R_BOT).permissions = '0';
    const r = await ban(w);
    assert.strictEqual(r.ok, 1);
    assert.strictEqual(r.failed.length, 1);
    assert.strictEqual(r.failed[0].guild, G3);
    assert.match(w.store.get(G3).gnban.last_error, /Mitglieder bannen/);
    assert.ok(!w.guilds[G3].bans.has(BAD));
});

test('Befristeter Bann wird nach Ablauf aufgehoben – auch nach Neustart', async () => {
    const clock = { t: 1800000000000 };
    const w = world({ clock });
    const until = Math.floor(clock.t / 1000) + 3600;
    await ban(w, { until, ref: 'gn-ban-42' });
    assert.ok(w.guilds[G1].bans.has(BAD));
    w.store.flushAll();
    // „Neustart“: neuer Speicher + neue Instanz auf denselben Dateien und demselben Discord
    const w2 = world({ dir: w.dir, clock, guilds: w.guilds });
    assert.strictEqual(w2.store.get(G1).gnban.bans[BAD].until, until);
    clock.t += 1800 * 1000;
    await w2.W.tick(clock.t);
    assert.ok(w2.guilds[G1].bans.has(BAD), 'vor Ablauf noch gebannt');
    clock.t += 1801 * 1000;
    await w2.W.tick(clock.t);
    assert.ok(!w2.guilds[G1].bans.has(BAD), 'nach Ablauf entbannt');
    assert.ok(!w2.store.get(G1).gnban.bans[BAD]);
    // manuell gebannt während der Frist danach: tick fasst das nicht mehr an
    w2.guilds[G1].bans.set(BAD, 'manuell');
    await w2.W.tick(clock.t + 60000);
    assert.ok(w2.guilds[G1].bans.has(BAD));
});

test('Protokoll: Embeds mit Stufen-Farben, höchstens 10, Kanal-Prüfung, keine Erwähnungen', async () => {
    const w = world();
    const entries = Array.from({ length: 12 }, (_, i) => ({ ts: 1800000000 + i, area: 'admin', area_label: 'Admin', action: 'Rolle geändert @everyone', actor: '<@&600000000000000099> Chef', target: '@here Nutzer ' + i, result: 'ok', level: ['info', 'warn', 'error'][i % 3], detail: 'x'.repeat(5000) }));
    const r = await w.W.siteHandle('log', { stream: 'audit', channel: C_LOG, nsfw: false, digest: false, entries });
    assert.deepStrictEqual(r, { ok: 1, posted: 10 });
    const p = w.posted.at(-1).body;
    assert.strictEqual(p.embeds.length, 10);
    assert.deepStrictEqual(p.allowed_mentions, { parse: [] });
    assert.match(p.content, /2 weitere/);
    assert.deepStrictEqual(p.embeds.slice(0, 3).map(e => e.color), [0x38d5e6, 0xf3c262, 0xe5484d]);
    const json = JSON.stringify(p);
    assert.ok(!/@everyone|@here|<@&\d/.test(json), 'Erwähnungen entschärft');
    for (const e of p.embeds) { assert.ok(e.title.length <= 256); assert.ok(e.description.length >= 10 && e.description.length <= 4096); for (const f of e.fields) assert.ok(f.value.length <= 1024); }
    assert.ok(p.embeds.reduce((n, e) => n + e.title.length + (e.description || '').length + (e.fields || []).reduce((m, f) => m + f.name.length + f.value.length, 0) + e.footer.text.length, 0) <= 6000);
    // Kanal muss zu einem Server des Bots gehören, Text-/Ankündigungskanal, gültige ID
    await assert.rejects(w.W.siteHandle('log', { stream: 'audit', channel: C_FREMD, entries }), /keinem Server/);
    await assert.rejects(w.W.siteHandle('log', { stream: 'audit', channel: '500000000000000099', entries }), /nicht gefunden/);
    await assert.rejects(w.W.siteHandle('log', { stream: 'audit', channel: C_VOICE, entries }), /Textkanal|Text-/);
    await assert.rejects(w.W.siteHandle('log', { stream: 'audit', channel: 'abc', entries }), /Kanal-ID/);
    await assert.rejects(w.W.siteHandle('log', { stream: 'x', channel: C_LOG, entries }), /Strom/);
});

test('Protokoll 🔞 Klartext: nur wenn der Zielkanal live als altersbeschränkt bestätigt ist', async () => {
    const w = world();
    const k = { area: 'nsfw', area_label: 'Verified 18+', action: 'Verified 18+ entzogen', actor: 'mod', target: 'usr_x', result: 'ok', detail: 'Notiz zur Prüfung' };
    const entries = [{ ts: 1800000000, area: 'nsfw', action: '🔞 ***', actor: '', target: '', result: '', level: 'warn', detail: '', klartext: k }];
    // altersbeschränkter Kanal + Klartext → echter Text
    await w.W.siteHandle('log', { stream: 'event', channel: C_18, nsfw: true, entries: JSON.parse(JSON.stringify(entries)) });
    let json = JSON.stringify(w.posted.at(-1).body);
    assert.ok(/Verified 18\+ entzogen/.test(json) && /usr_x/.test(json) && /Notiz zur Prüfung/.test(json) && !json.includes('🔞 ***'), 'Klartext im 18+-Kanal');
    // Sammel-Ansicht ebenfalls
    await w.W.siteHandle('log', { stream: 'event', channel: C_18, nsfw: true, digest: true, entries: JSON.parse(JSON.stringify(entries)) });
    assert.ok(/Verified 18\+ entzogen/.test(JSON.stringify(w.posted.at(-1).body)));
    // ohne Klartext-Teil → maskiert
    await w.W.siteHandle('log', { stream: 'event', channel: C_18, nsfw: true, entries: entries.map(e => ({ ...e, klartext: undefined })) });
    json = JSON.stringify(w.posted.at(-1).body);
    assert.ok(json.includes('🔞 ***') && !/entzogen|usr_x/.test(json));
    // Kanal ohne 18+-Markierung (verloren) → nichts gesendet, kein Klartext
    const n = w.posted.length;
    await assert.rejects(w.W.siteHandle('log', { stream: 'event', channel: C_LOG, nsfw: true, entries: JSON.parse(JSON.stringify(entries)) }), /^Error: kanal_nicht_18$/);
    assert.strictEqual(w.posted.length, n);
    // Prüfung des Kanals schlägt fehl → Fehler, nichts gesendet
    await assert.rejects(w.W.siteHandle('log', { stream: 'event', channel: '500000000000000099', nsfw: true, entries: JSON.parse(JSON.stringify(entries)) }), /nicht gefunden/);
    assert.strictEqual(w.posted.length, n);
    // Klartext in einem normalen Strom (nsfw:false) wird nie ausgegeben
    await w.W.siteHandle('log', { stream: 'audit', channel: C_LOG, nsfw: false, entries: JSON.parse(JSON.stringify(entries)) });
    assert.ok(!/entzogen|usr_x|Notiz/.test(JSON.stringify(w.posted.at(-1).body)));
    // ein mitgeschicktes „clear“ hebt die Maske nie auf (weder im 18+- noch im normalen Kanal)
    const raw = [{ ts: 1800000000, area: 'nsfw', action: 'Geheime Aktion', actor: 'Jemand', target: 'usr_x', result: 'ok', level: 'warn', detail: 'Details', clear: true }];
    await w.W.siteHandle('log', { stream: 'event', channel: C_LOG, nsfw: false, entries: JSON.parse(JSON.stringify(raw)) });
    assert.ok(!/Geheime|usr_x|Details/.test(JSON.stringify(w.posted.at(-1).body)), 'normaler Kanal: clear wird ignoriert');
    await w.W.siteHandle('log', { stream: 'event', channel: C_18, nsfw: true, entries: JSON.parse(JSON.stringify(raw)) });
    assert.ok(!/Geheime|usr_x|Details/.test(JSON.stringify(w.posted.at(-1).body)), '18+-Kanal ohne klartext: clear wird ignoriert');
});

test('Protokoll 🔞 Klartext: Not-Aus (oder Webseite nicht prüfbar) → nur „🔞 ***“', async () => {
    const k = { area: 'nsfw', action: 'Verified 18+ entzogen', actor: 'mod', target: 'usr_x', result: 'ok', detail: 'Notiz' };
    const entries = [{ ts: 1800000000, area: 'nsfw', action: '🔞 ***', actor: '', target: '', result: '', level: 'warn', detail: '', klartext: k }];
    for (const siteState of [async () => ({ on: false }), async () => { throw new Error('weg'); }]) {
        const w = world({ siteState });
        for (const digest of [false, true]) {
            await w.W.siteHandle('log', { stream: 'event', channel: C_18, nsfw: true, digest, entries: JSON.parse(JSON.stringify(entries)) });
            const json = JSON.stringify(w.posted.at(-1).body);
            assert.ok(json.includes('🔞 ***') && !/entzogen|usr_x|Notiz/.test(json), 'maskiert bei Not-Aus');
        }
    }
});

test('Protokoll 🔞: nur in altersbeschränkten Kanälen, Inhalt immer „🔞 ***“', async () => {
    const w = world();
    const entries = [{ ts: 1800000000, area: 'nsfw', area_label: 'Geheim', action: 'Geheime Aktion', actor: 'Jemand', target: 'Ziel', result: 'ok', level: 'warn', detail: 'Details' }];
    await assert.rejects(w.W.siteHandle('log', { stream: 'event', channel: C_LOG, nsfw: true, entries }), /^Error: kanal_nicht_18$/);
    assert.strictEqual(w.posted.length, 0);
    await w.W.siteHandle('log', { stream: 'event', channel: C_18, nsfw: true, entries });
    const json = JSON.stringify(w.posted.at(-1).body);
    assert.ok(json.includes('🔞 ***'));
    assert.ok(!/Geheim|Jemand|Ziel|Details/.test(json), 'keine 18+-Details');
    // 18+-Eintrag in einem normalen Strom: ebenfalls nur maskiert
    await w.W.siteHandle('log', { stream: 'audit', channel: C_LOG, nsfw: false, entries });
    assert.ok(!/Geheim|Jemand|Details/.test(JSON.stringify(w.posted.at(-1).body)));
    // über den signierten Listener kommt der Fehler als { error: "kanal_nicht_18" } an
    const { createSiteListener } = require('../siteapi');
    const crypto = require('crypto'), secret = 's'.repeat(48);
    const L = createSiteListener({ secret, handle: (a, b) => w.W.siteHandle(a, b) });
    const raw = JSON.stringify({ a: 'log', ts: Math.floor(Date.now() / 1000), n: crypto.randomBytes(16).toString('hex'), stream: 'event', channel: C_LOG, nsfw: true, entries });
    const sig = crypto.createHmac('sha256', crypto.createHmac('sha256', secret).update('siteapi-v1').digest()).update(raw).digest('base64url');
    const [code, body] = await L.serve(raw, sig);
    assert.strictEqual(code, 400);
    assert.deepStrictEqual(body, { error: 'kanal_nicht_18' });
});

test('Protokoll digest: ein Sammel-Embed, höchstens 50 Zeilen, schlimmste Stufe als Farbe', async () => {
    const w = world();
    const entries = Array.from({ length: 70 }, (_, i) => ({ ts: 1800000000 + i, area: 'site', area_label: 'Seite ' + 'y'.repeat(100), action: 'Aktion ' + i, actor: '@everyone', target: 'Z', result: 'ok', level: i === 3 ? 'error' : 'info', detail: 'd' }));
    const r = await w.W.siteHandle('log', { stream: 'audit', channel: C_LOG, digest: true, entries });
    assert.strictEqual(r.posted, 1);
    const p = w.posted.at(-1).body;
    assert.strictEqual(p.embeds.length, 1);
    const e = p.embeds[0];
    assert.strictEqual(e.color, 0xe5484d);
    const lines = e.description.split('\n');
    assert.strictEqual(lines.length, 51);
    assert.match(lines[50], /20 weitere/);
    assert.ok(e.description.length <= 4096);
    assert.ok(!/@everyone/.test(e.description));
    assert.deepStrictEqual(p.allowed_mentions, { parse: [] });
});
