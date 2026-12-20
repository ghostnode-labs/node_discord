'use strict';
/*
 * 2.11: Moderation und Protokoll von der GhostNode-Webseite (Schnittstelle Webseite → Bot, siteapi „ban“ und „log“).
 *  - ban/unban: Bann auf dem Server der Webseite und auf jedem Server, der „GhostNode-Banne übernehmen“ eingeschaltet hat
 *    (Standard aus, Dashboard-Schalter). Der Bot merkt sich je Server, welche Banne von GhostNode stammen (ref „gn-ban-…“);
 *    unban hebt NUR solche auf, nie manuelle Banne. Befristete Banne (until > 0) werden gespeichert und nach Ablauf
 *    automatisch aufgehoben – auch nach einem Neustart (tick() im Minutentakt).
 *  - log: Audit-/Ereignis-Einträge der Webseite als Embeds in einen Kanal (Farbe je Stufe, Sammel-Embed bei digest).
 *    18+-Einträge nur in altersbeschränkten Kanälen: als „🔞 ***“, im Klartext nur mit „klartext“-Teil der Webseite, live bestätigtem
 *    altersbeschränktem Kanal und ohne Not-Aus (Besitzerin 2026-12-20). Nie Erwähnungen.
 * Eigene Umsetzung für GhostNode (Discord-API-Dokumentation: Bans, Embed-Limits, allowed_mentions).
 * core = { rest, log, store, guard (rolesafe), botId(), siteGuild(want), adultOn() (🔞 18+ nicht abgeschaltet → true) }
 */
const SNOW = /^[1-9]\d{16,19}$/;                  // Discord-IDs (Snowflakes) streng
const REF = /^gn-ban-[A-Za-z0-9]{1,32}$/;
const ADMIN = 8n, BAN = 4n;
const LEVEL = { info: 0x38d5e6, warn: 0xf3c262, error: 0xe5484d };
const LICON = { info: 'ℹ️', warn: '⚠️', error: '⛔' };
const RED = 0xe5484d, GREEN = 0x3ccf91;
const MASK = '🔞 ***';
const CLEAR = Symbol('gn-log-klartext');
const RETRY_MS = 10 * 60000;

const str = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
/** Text ohne @everyone/@here und ohne Rollen-/Nutzer-Erwähnungs-Syntax (zusätzlich zu allowed_mentions: none) */
const safe = (v, max) => {
    const s = String(v == null ? '' : v).replace(/@(everyone|here)/gi, '@​$1').replace(/<@([!&]?)(\d+)>/g, '<@​$1$2>').trim();
    return s.length > max ? s.slice(0, Math.max(0, max - 1)) + '…' : s;
};
const clean = msg => String(msg || '').replace(/^Discord \S+ \S+: /, '');

function create(core) {
    const { rest, log, store, guard } = core;
    const now = () => (core.now ? core.now() : Date.now());
    const G = gid => {
        const d = store.get(gid);
        d.gnban = Object.assign({ on: false, bans: {}, last_error: '', log: [] }, d.gnban || {});
        if (!d.gnban.bans || typeof d.gnban.bans !== 'object') d.gnban.bans = {};
        if (!Array.isArray(d.gnban.log)) d.gnban.log = [];
        return d.gnban;
    };
    const active = gid => { const m = store.get(gid).meta; return !!(m.name && !m.left); };
    const persist = gid => { store.save(gid); store.flush(gid); };   // Banne sofort auf die Platte (Neustart-fest)
    const note = (gid, what) => { const x = G(gid); x.log.unshift({ at: now(), what: str(what, 200) }); x.log = x.log.slice(0, 50); };
    const hdr = reason => ({ 'X-Audit-Log-Reason': encodeURIComponent(str(reason, 400)) });

    async function botUid() {
        const id = typeof core.botId === 'function' ? core.botId() : core.botId;
        if (id) return String(id);
        const u = await rest('GET', '/users/@me').catch(() => null);
        return u && u.id ? String(u.id) : '';
    }
    function modlog(gid, title, fields, color) {
        const c = store.get(gid).cfg.modlog_channel;
        if (!c) return Promise.resolve();
        return rest('POST', '/channels/' + c + '/messages', { embeds: [{ title, color, fields: fields.map(f => Object.assign({}, f, { value: safe(f.value, 1024) || '–' })), timestamp: new Date(now()).toISOString(), footer: { text: 'GhostNode-Webseite' } }], allowed_mentions: { parse: [] } })
            .catch(e => log('Modlog:', gid, e.message));
    }

    /** Darf der Bot auf gid uid bannen? '' oder deutscher Grund (Recht „Mitglieder bannen“, Rollen-Reihenfolge, Inhaber) */
    async function banProblem(gid, uid) {
        let g; try { g = await guard.guild(gid, true); } catch (e) { return 'Server-Rollen nicht lesbar.'; }
        const name = '„' + str((g.raw && g.raw.name) || store.get(gid).meta.name || gid, 80) + '“';
        const bid = await botUid();
        const me = bid ? await rest('GET', '/guilds/' + gid + '/members/' + bid).catch(() => null) : null;
        if (!me) return 'Der Bot ist auf ' + name + ' nicht (mehr) Mitglied.';
        let perms = BigInt((g.roles.get(String(gid)) || {}).permissions || 0), top = 0;
        for (const r of me.roles || []) { const x = g.roles.get(String(r)); if (x) { perms |= BigInt(x.permissions || 0); top = Math.max(top, Number(x.position) || 0); } }
        if (!(perms & ADMIN) && !(perms & BAN)) return 'Dem Bot fehlt auf ' + name + ' das Recht „Mitglieder bannen“.';
        if (!uid) return '';
        if (String(g.owner_id) === String(uid)) return 'Der Inhaber von ' + name + ' kann nicht gebannt werden.';
        if (String(uid) === bid) return 'Der Bot bannt sich nicht selbst.';
        let mem = null;
        try { mem = await rest('GET', '/guilds/' + gid + '/members/' + uid); } catch (e) { if (!/404|Unknown Member/i.test(e.message)) return 'Mitglied nicht prüfbar (' + clean(e.message) + ').'; }
        if (mem) {
            let t = 0; for (const r of mem.roles || []) { const x = g.roles.get(String(r)); if (x) t = Math.max(t, Number(x.position) || 0); }
            if (t >= top) return 'Die höchste Rolle des Mitglieds steht auf ' + name + ' über oder gleich der Bot-Rolle – zieh die Bot-Rolle höher.';
        }
        return '';
    }

    async function banOne(gid, uid, x) {
        const why = await banProblem(gid, uid);
        if (why) throw new Error(why);
        const g = G(gid), rec = g.bans[uid];
        if (!rec) {   // schon manuell gebannt? → nicht übernehmen (sonst würde unban einen manuellen Bann aufheben)
            let banned = false;
            try { banned = !!(await rest('GET', '/guilds/' + gid + '/bans/' + uid)); }
            catch (e) { if (!/404|Unknown Ban/i.test(e.message)) throw new Error('Bann-Liste nicht lesbar (' + clean(e.message) + ').'); }
            if (banned) { note(gid, 'Bann ' + uid + ' (' + x.ref + '): schon manuell gebannt – bleibt manuell'); persist(gid); return 'manuell'; }
        }
        await rest('PUT', '/guilds/' + gid + '/bans/' + uid, { delete_message_seconds: 0 }, 0, hdr(x.reason + ' [' + x.ref + ']'));
        g.bans[uid] = { ref: x.ref, reason: x.reason, until: x.until, at: now(), retry_at: 0 };
        g.last_error = '';
        note(gid, 'Bann ' + uid + ' (' + x.ref + ')' + (x.until ? ' bis ' + new Date(x.until * 1000).toISOString() : ' dauerhaft'));
        persist(gid);
        await modlog(gid, '🔨 Bann (GhostNode)', [{ name: 'Nutzer', value: '<@' + uid + '> (' + uid + ')', inline: true }, { name: 'Bis', value: x.until ? '<t:' + x.until + ':f>' : 'dauerhaft', inline: true },
            { name: 'Grund', value: x.reason }, { name: 'Referenz', value: x.ref, inline: true }], RED);
        return 'gebannt';
    }

    /** hebt nur einen GhostNode-Bann auf (mit passender ref, falls angegeben) */
    async function unbanOne(gid, uid, ref, why) {
        const g = G(gid), rec = g.bans[uid];
        if (!rec || (ref && rec.ref !== ref)) return 'kein GhostNode-Bann';
        try { await rest('DELETE', '/guilds/' + gid + '/bans/' + uid, undefined, 0, hdr(why + ' [' + rec.ref + ']')); }
        catch (e) { if (!/404|Unknown Ban/i.test(e.message)) throw new Error(clean(e.message)); }   // schon aufgehoben → nur vergessen
        delete g.bans[uid];
        note(gid, 'Bann aufgehoben ' + uid + ' (' + rec.ref + ')');
        persist(gid);
        await modlog(gid, '✅ Bann aufgehoben (GhostNode)', [{ name: 'Nutzer', value: '<@' + uid + '> (' + uid + ')', inline: true }, { name: 'Grund', value: why }, { name: 'Referenz', value: rec.ref, inline: true }], GREEN);
        return 'aufgehoben';
    }

    /** siteapi a:"ban" → { ok:1, guilds:{gid:status}, failed:[{guild,error}] }; Fehler auf dem Webseiten-Server → throw (Webseite wiederholt) */
    async function siteBan(b) {
        const op = String(b.op || ''), uid = String(b.user || ''), ref = String(b.ref || ''), gw = String(b.guild || '');
        if (!['ban', 'unban'].includes(op)) throw new Error('Unbekannte Bann-Aktion.');
        if (!SNOW.test(uid)) throw new Error('Ungültige Discord-ID.');
        if (!REF.test(ref)) throw new Error('Ungültige Referenz.');
        if (gw && !SNOW.test(gw)) throw new Error('Ungültige Server-ID.');
        const until = b.until === undefined || b.until === null || b.until === '' ? 0 : Number(b.until);
        if (!Number.isSafeInteger(until) || until < 0 || until > 32503680000) throw new Error('Ungültiges Ablaufdatum.');
        const main = core.siteGuild(gw);
        if (!main) throw new Error('Der Bot ist nicht auf dem Server der Webseite' + (gw ? ' (Server-ID ' + gw + ').' : ' – kein Standard-Server gewählt.'));
        const res = { ok: 1, guilds: {}, failed: [] };
        if (op === 'ban') {
            if (until && until * 1000 <= now()) return Object.assign(res, { expired: 1 });
            let reason = str(b.reason, 380) || 'GhostNode: gesperrt';
            if (!/^GhostNode\b/i.test(reason)) reason = 'GhostNode: ' + reason;
            const x = { ref, reason, until };
            const targets = [main, ...store.guilds().filter(g => g !== main && active(g) && G(g).on)];
            for (const gid of targets) {
                try { res.guilds[gid] = await banOne(gid, uid, x); }
                catch (e) {
                    const msg = clean(e.message);
                    if (gid === main) { G(gid).last_error = msg.slice(0, 300); persist(gid); throw new Error(msg); }
                    G(gid).last_error = msg.slice(0, 300); note(gid, 'Bann ' + uid + ' (' + ref + ') fehlgeschlagen: ' + msg); persist(gid);
                    res.failed.push({ guild: gid, error: msg });
                }
            }
            log('Webseite → Bot: Bann', uid, ref, JSON.stringify(res.guilds));
        } else {
            const why = str(b.reason, 380) || 'GhostNode: Bann aufgehoben';
            const targets = store.guilds().filter(g => G(g).bans[uid]);
            for (const gid of targets) {
                try { res.guilds[gid] = await unbanOne(gid, uid, ref, why); }
                catch (e) {
                    const msg = clean(e.message);
                    if (gid === main) throw new Error(msg);
                    G(gid).last_error = msg.slice(0, 300); persist(gid); res.failed.push({ guild: gid, error: msg });
                }
            }
            log('Webseite → Bot: Entbannen', uid, ref, JSON.stringify(res.guilds));
        }
        if (!res.failed.length) delete res.failed;
        return res;
    }

    /** befristete GhostNode-Banne nach Ablauf aufheben (Minutentakt aus website.tick) */
    async function tick(t = now()) {
        let n = 0;
        for (const gid of store.guilds()) {
            const d = store.get(gid); if (!d.gnban || !d.gnban.bans) continue;
            for (const [uid, rec] of Object.entries(G(gid).bans)) {
                if (!rec.until || rec.until * 1000 > t || (rec.retry_at || 0) > t) continue;
                try { if (await unbanOne(gid, uid, rec.ref, 'GhostNode: Bann abgelaufen') === 'aufgehoben') n++; }
                catch (e) { rec.retry_at = t + RETRY_MS; G(gid).last_error = 'Automatisches Entbannen: ' + clean(e.message).slice(0, 260); persist(gid); log('GhostNode-Bann:', gid, uid, e.message); }
            }
        }
        return n;
    }

    // ---------------- Protokoll ----------------
    const tsOf = v => { const n = Number(v); if (!Number.isFinite(n) || n <= 0) return now(); return n < 1e12 ? n * 1000 : n; };
    const lvl = v => (LEVEL[v] ? v : 'info');
    // Kennzeichen „Klartext freigegeben“ als Symbol: kann nie aus JSON der Anfrage kommen (ein mitgeschicktes „clear“ hebt die Maske nicht auf)
    const is18 = (e, all) => !e[CLEAR] && (all || e.nsfw === true || /nsfw|18/i.test(String(e.area || '')));
    /** 🔞 Klartext: nur wenn die Webseite einen Klartext mitschickt UND der Zielkanal live als altersbeschränkt bestätigt ist UND 18+ nicht abgeschaltet ist (siteLog prüft das vorher) */
    const clearText = e => {
        const k = e && e.klartext;
        if (!k || typeof k !== 'object' || Array.isArray(k)) { delete e.klartext; return e; }
        return { ts: e.ts, level: e.level, area: str(k.area, 40) || 'nsfw', area_label: k.area_label, action: k.action, actor: k.actor, target: k.target, result: k.result, detail: k.detail, [CLEAR]: true };
    };
    /** 18+ gerade erlaubt? (Not-Aus der Webseite – siteapi „nsfw_off“ setzt ihn sofort; sonst zwischengespeicherte Nachfrage). Fehlt/Fehler → nein */
    const adultOn = async () => { try { return typeof core.adultOn === 'function' && (await core.adultOn()) === true; } catch (e) { return false; } };

    /** ein Eintrag als Embed; budget = Zeichen, die dieses Embed höchstens belegen darf (Discord: 6000 je Nachricht) */
    function entryEmbed(e, stream, all, budget) {
        const level = lvl(e.level), ts = new Date(tsOf(e.ts)).toISOString();
        const foot = { text: 'GhostNode · ' + (stream === 'audit' ? 'Audit' : 'Ereignis') };
        if (is18(e, all)) return { title: LICON[level] + ' ' + MASK, description: MASK, color: LEVEL[level], timestamp: ts, footer: foot };
        const tmax = Math.min(256, Math.floor(budget * 0.3)), fmax = Math.max(20, Math.min(300, Math.floor(budget * 0.15)));
        const head = safe(str(e.area_label || e.area, 80) || 'GhostNode', 80) + ' – ' + safe(str(e.action, 120) || '–', 120);
        const fields = [['Wer', e.actor], ['Ziel', e.target], ['Ergebnis', e.result]].filter(([, v]) => str(v, 1)).map(([name, v]) => ({ name, value: safe(str(v, fmax), fmax), inline: true }));
        const out = { title: safe(LICON[level] + ' ' + head, tmax), color: LEVEL[level], timestamp: ts, footer: foot };
        const used = out.title.length + foot.text.length + fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
        const dmax = Math.min(1500, budget - used);
        if (str(e.detail, 1) && dmax >= 10) out.description = safe(e.detail, dmax);
        if (fields.length) out.fields = fields;
        return out;
    }
    function digestLine(e, all) {
        const level = lvl(e.level), t = Math.floor(tsOf(e.ts) / 1000);
        if (is18(e, all)) return '<t:' + t + ':t> ' + LICON[level] + ' ' + MASK;
        const parts = [safe(str(e.area_label || e.area, 40), 40), safe(str(e.action, 60), 60)].filter(Boolean).join(' – ');
        const who = [safe(str(e.actor, 30), 30), safe(str(e.target, 30), 30)].filter(Boolean).join(' → ');
        return safe('<t:' + t + ':t> ' + LICON[level] + ' **' + (parts || '–') + '**' + (who ? ' · ' + who : '') + (str(e.result, 1) ? ' (' + safe(str(e.result, 30), 30) + ')' : ''), 78);
    }

    /** siteapi a:"log" → { ok:1, posted } oder Fehler (z. B. „kanal_nicht_18“) */
    async function siteLog(b) {
        const stream = b.stream === 'audit' ? 'audit' : b.stream === 'event' ? 'event' : '';
        if (!stream) throw new Error('Unbekannter Protokoll-Strom.');
        const cid = String(b.channel || '');
        if (!SNOW.test(cid)) throw new Error('Ungültige Kanal-ID.');
        const list = (Array.isArray(b.entries) ? b.entries : []).filter(e => e && typeof e === 'object').slice(0, 500);
        if (!list.length) return { ok: 1, posted: 0 };
        let ch; try { ch = await rest('GET', '/channels/' + cid); } catch (e) { throw new Error('Kanal nicht gefunden oder für den Bot nicht sichtbar.'); }
        const gid = String((ch && ch.guild_id) || '');
        if (!gid || !store.guilds().includes(gid) || !active(gid)) throw new Error('Der Kanal gehört zu keinem Server, auf dem der Bot ist.');
        if (![0, 5].includes(Number(ch.type))) throw new Error('Das ist kein Text- oder Ankündigungskanal.');
        const all = b.nsfw === true;
        if (all && ch.nsfw !== true) throw new Error('kanal_nicht_18');
        // nur im bestätigt altersbeschränkten Kanal, nur für 18+-Sendungen und ohne Not-Aus: Klartext; sonst bleibt es „🔞 ***“
        if (all && ch.nsfw === true && (await adultOn())) for (let i = 0; i < list.length; i++) list[i] = clearText(list[i]);
        else for (const e of list) delete e.klartext;
        const title = stream === 'audit' ? '📋 GhostNode-Audit' : '📣 GhostNode-Ereignisse';
        let payload;
        if (b.digest === true) {
            const shown = list.slice(0, 50), worst = shown.some(e => lvl(e.level) === 'error') ? 'error' : shown.some(e => lvl(e.level) === 'warn') ? 'warn' : 'info';
            let desc = shown.map(e => digestLine(e, all)).join('\n');
            if (list.length > shown.length) desc += '\n… und ' + (list.length - shown.length) + ' weitere';
            payload = { embeds: [{ title: title + ' (' + list.length + ')', description: desc.slice(0, 4096), color: LEVEL[worst], timestamp: new Date(now()).toISOString() }] };
        } else {
            const shown = list.slice(0, 10);
            payload = { embeds: shown.map(e => entryEmbed(e, stream, all, Math.floor(5800 / shown.length))) };
            if (list.length > shown.length) payload.content = '… und ' + (list.length - shown.length) + ' weitere Einträge (Sammel-Ansicht auf der Webseite).';
        }
        payload.allowed_mentions = { parse: [] };
        await rest('POST', '/channels/' + cid + '/messages', payload);
        return { ok: 1, posted: payload.embeds.length };
    }

    // ---------------- Dashboard ----------------
    function actions(hp) {
        const { need, P, bad } = hp;
        return {
            async gnban({ w }) {
                const x = G(w.gid);
                return { on: !!x.on, site: core.siteGuild('') === w.gid, last_error: x.last_error || '', log: x.log.slice(0, 20),
                    bans: Object.entries(x.bans).map(([uid, r]) => ({ user: uid, ref: r.ref, reason: r.reason, until: r.until || 0, at: r.at })) };
            },
            async gnban_cfg({ w, b, who }) {
                need(w, P.BAN);
                const x = G(w.gid);
                if (typeof b.on !== 'boolean') bad('Bitte an oder aus wählen.');
                let warn = '';
                if (b.on) { warn = await banProblem(w.gid, ''); }
                x.on = b.on; x.last_error = warn;
                note(w.gid, 'GhostNode-Banne übernehmen: ' + (b.on ? 'an' : 'aus') + ' (' + str(who, 60) + ')');
                persist(w.gid);
                log('Dashboard', who, w.gid, 'GhostNode-Banne ' + (b.on ? 'an' : 'aus'));
                return { msg: (b.on ? 'GhostNode-Banne werden übernommen.' : 'GhostNode-Banne werden nicht mehr übernommen (bestehende bleiben, bis die Webseite sie aufhebt).') + (warn ? ' ⚠ ' + warn : '') };
            },
        };
    }

    return { siteBan, siteLog, tick, actions, banProblem, _test: { SNOW, REF, MASK } };
}

module.exports = { create, SNOW, REF };
