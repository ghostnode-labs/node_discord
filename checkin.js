'use strict';
/*
 * GhostNode-Bot – 🛡️ Check-in (2.10): Embed mit Knöpfen (pünktlich / später / nicht verfügbar / Grund bearbeiten),
 * Thread mit laufender Übersicht, Schließzeit, Erinnerung, Vorlagen. Eigene Umsetzung.
 * Erstellen: /checkin (Formular) oder Dashboard (Reiter „Check-ins“). Daten je Server in store.get(gid).checkins.
 * custom_id: ck:s:<id>:<p|l|n> (Status), ck:n:<id> (Grund/bearbeiten, öffnet Formular), ck:new / ck:note:<id> (Formular-Antworten)
 * core = { rest, log, store }
 */
const crypto = require('crypto');

const COLOR = 0x292536, GREY = 0x6b7280;
const ADMIN = 1n << 3n, MANAGE_GUILD = 1n << 5n, MANAGE_EVENTS = 1n << 33n;
const MAX_OPEN = 50, MAX_ALL = 150, KEEP_MS = 30 * 86400000, MAX_TPL = 25;
const ARCHIVE = [60, 1440, 4320, 10080];
const ID = /^\d{15,22}$/;
const STAT = {
    p: { text: 'pünktlich', emoji: '✅', short: 'Pünktlich', pick: '✅ Bin pünktlich im Dienst' },
    l: { text: 'später / auf Abruf', emoji: '🕒', short: 'Später/Abruf', pick: '🕒 Komme etwas später / auf Abruf' },
    n: { text: 'nicht verfügbar', emoji: '❌', short: 'Nicht verfügbar', pick: '❌ Heute nicht verfügbar' },
};
const DEF_INTRO = 'Hallo Team! Bitte gebt über die Buttons eure Rückmeldung zur Security-Präsenz.';
const FOOTER = 'Nutze „Grund / bearbeiten“, um eine Notiz hinzuzufügen oder deine Antwort zu ändern.';
const COMMANDS = [{ name: 'checkin', description: '🛡️ Check-in für ein Event erstellen (Team meldet sich per Knopf)', dm_permission: false }];

const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const oneLine = (v, n) => str(String(v == null ? '' : v).replace(/\s+/g, ' '), n);
const clean = (v, n) => oneLine(v, n).replace(/[*_~`|>\\]/g, '');   // Anzeigenamen: keine Formatierung einschleusen
const bad = msg => { throw Object.assign(new Error(msg), { user: true }); };
const newId = () => crypto.randomBytes(5).toString('hex');

function create(core) {
    const { rest, log, store } = core;
    const state = gid => {
        const d = store.get(gid);
        const c = d.checkins = d.checkins || {};
        c.items = c.items || {}; c.tpl = Array.isArray(c.tpl) ? c.tpl : [];
        c.cfg = Object.assign({ channel: '', role: '', answer_roles: [], team_role: '', log: true, archive: 1440 }, c.cfg || {});
        return c;
    };

    // ---------------- Darstellung ----------------
    const counts = c => { const o = { p: 0, l: 0, n: 0 }; for (const r of Object.values(c.resp || {})) if (o[r.s] !== undefined) o[r.s]++; return o; };
    function embed(c, open) {
        const n = counts(c), desc = (c.intro || DEF_INTRO) + (c.details ? '\n\n**Weitere Infos:**\n' + c.details : '');
        const e = { title: ('🛡️ SECURITY CHECK-IN: ' + c.name).slice(0, 256), description: desc.slice(0, 4000), color: c.closed ? GREY : COLOR, fields: [
            { name: '📅 Event-Details', value: ('**Event:** ' + c.name + '\n**Beginn:** ' + (c.when || '–') + '\n**Ort:** ' + (c.location || '–')).slice(0, 1024), inline: true },
            { name: '📊 Rückmeldungen', value: '✅ Pünktlich: ' + n.p + '\n🕒 Später / auf Abruf: ' + n.l + '\n❌ Nicht verfügbar: ' + n.n + (open ? '\n⏳ Offen: ' + open.length : ''), inline: true }],
            footer: { text: (c.closed ? '🔒 Geschlossen · ' : '') + FOOTER } };
        if (c.closed) e.fields.push({ name: 'Status', value: '🔒 Geschlossen', inline: false });
        return e;
    }
    const buttons = c => [{ type: 1, components: [
        { type: 2, style: 3, label: 'Pünktlich', emoji: { name: '✅' }, custom_id: 'ck:s:' + c.id + ':p', disabled: !!c.closed },
        { type: 2, style: 1, label: 'Später / Abruf', emoji: { name: '🕒' }, custom_id: 'ck:s:' + c.id + ':l', disabled: !!c.closed },
        { type: 2, style: 4, label: 'Nicht verfügbar', emoji: { name: '❌' }, custom_id: 'ck:s:' + c.id + ':n', disabled: !!c.closed },
        { type: 2, style: 2, label: 'Grund / bearbeiten', emoji: { name: '📝' }, custom_id: 'ck:n:' + c.id, disabled: !!c.closed }] }];
    /** Übersicht im Thread; open = Liste der Offenen { id } aus der Team-Rolle (oder null ohne Team-Rolle) */
    function summary(c, open) {
        const n = counts(c), head = '## 📋 Check-in: ' + c.name + '\n📅 ' + (c.when || '–') + ' · 📍 ' + (c.location || '–') + (c.closed ? ' · 🔒 geschlossen' : '')
            + '\n✅ Pünktlich: ' + n.p + '  |  🕒 Später/Abruf: ' + n.l + '  |  ❌ Nicht verfügbar: ' + n.n + (open ? '  |  ⏳ Offen: ' + open.length : '') + '\n\n';
        const rows = Object.entries(c.resp || {}).sort((a, b) => 'pln'.indexOf(a[1].s) - 'pln'.indexOf(b[1].s) || a[1].at - b[1].at);
        let t = head;
        if (!rows.length) t += 'Noch keine Rückmeldungen. Nutzt die Buttons im Event-Embed.';
        else {
            t += rows.slice(0, 35).map(([uid, r]) => '• <@' + uid + '> (**' + (clean(r.name, 32) || 'Unbekannt') + '**) — ' + STAT[r.s].text + (r.note ? ' — Grund: ' + oneLine(r.note, 500) : '') + (r.edited ? ' (bearbeitet)' : '')).join('\n');
            if (rows.length > 35) t += '\n… und ' + (rows.length - 35) + ' weitere Rückmeldung' + (rows.length - 35 === 1 ? '' : 'en') + '.';
        }
        if (open && open.length) {
            const pre = '\n\n⏳ Noch offen (' + open.length + '): ';
            t = t.slice(0, 1950 - pre.length - 30);
            let list = '';
            let shown = 0;
            for (const m of open) {
                const part = (shown ? ', ' : '') + '<@' + m.id + '>', rest2 = open.length - shown - 1;
                if ((t + pre + list + part).length + (rest2 ? (' … und ' + rest2 + ' weitere').length : 0) > 1950) break;
                list += part; shown++;
            }
            t += pre + list + (shown < open.length ? ' … und ' + (open.length - shown) + ' weitere' : '');
        }
        return t.slice(0, 1950);
    }
    const NOPING = { parse: [] };
    const link = (gid, c) => 'https://discord.com/channels/' + gid + '/' + c.channel + '/' + c.msg;

    // ---------------- Rechte ----------------
    /** Erstellen/Schließen: Events verwalten, Server verwalten, Administrator oder die Check-in-Rolle (member = Interaktions-Mitglied) */
    function mayManage(gid, member) {
        try {
            const p = BigInt((member && member.permissions) || 0);
            if ((p & (ADMIN | MANAGE_GUILD | MANAGE_EVENTS)) !== 0n) return true;
        } catch (e) { /* unten */ }
        const r = state(gid).cfg.role;
        return !!(r && member && Array.isArray(member.roles) && member.roles.includes(r));
    }
    /** Antworten: nur Rollen aus dem Check-in (sonst aus den Einstellungen); leer = alle */
    function mayAnswer(gid, c, member) {
        const need = c.answer_roles && c.answer_roles.length ? c.answer_roles : state(gid).cfg.answer_roles;
        if (!need || !need.length) return true;
        return !!(member && Array.isArray(member.roles) && member.roles.some(r => need.includes(r)));
    }

    // ---------------- Mitglieder einer Rolle (Team-Rolle) ----------------
    const MEMBERS_HINT = 'Mitgliederliste nicht lesbar – im Developer Portal „Server Members Intent“ aktivieren (und dem Bot das Recht „Mitglieder sehen“ geben).';
    const mcache = new Map();   // Check-in → { at, list, err }
    /** alle Nicht-Bots mit einer der Rollen: { ok, err, list: [{ id, name }] } (Seiten à 1000, höchstens 5) */
    async function listMembers(gid, roles) {
        const list = [];
        try {
            let after = '0';
            for (let i = 0; i < 5; i++) {
                const page = await rest('GET', '/guilds/' + gid + '/members?limit=1000&after=' + after);
                if (!Array.isArray(page)) throw new Error('keine Liste');
                for (const m of page) if (m.user && !m.user.bot && (m.roles || []).some(r => roles.includes(r))) list.push({ id: m.user.id, name: clean(m.nick || m.user.global_name || m.user.username, 32) || 'Unbekannt' });
                if (page.length < 1000) break;
                after = page[page.length - 1].user.id;
            }
        } catch (e) { log('Check-in Mitgliederliste:', e.message); return { ok: false, err: MEMBERS_HINT, list: [] }; }
        return { ok: true, err: '', list };
    }
    /** Team-Rolle eines Check-ins, Mitglieder zwischengespeichert (maxAge ms) */
    async function team(gid, c, maxAge = 300000) {
        if (!c.team_role) return { ok: true, err: '', list: [], off: true };
        const k = gid + ':' + c.id, h = mcache.get(k);
        if (h && Date.now() - h.at < maxAge) return h.v;
        const v = await listMembers(gid, [c.team_role]);
        mcache.set(k, { at: Date.now(), v });
        return v;
    }
    /** Offene = Mitglieder der Team-Rolle ohne Antwort (null, wenn keine Team-Rolle oder Liste nicht lesbar) */
    const openOf = (c, t) => (!c.team_role || !t || !t.ok ? null : t.list.filter(m => !c.resp[m.id]));

    // ---------------- Nachricht / Thread aktuell halten ----------------
    async function refresh(gid, c, logLine, maxAge) {
        const open = openOf(c, await team(gid, c, maxAge));
        const jobs = [rest('PATCH', '/channels/' + c.channel + '/messages/' + c.msg, { embeds: [embed(c, open)], components: buttons(c), allowed_mentions: NOPING }).catch(e => log('Check-in Nachricht:', e.message))];
        if (c.thread && c.summary) jobs.push(rest('PATCH', '/channels/' + c.thread + '/messages/' + c.summary, { content: summary(c, open), allowed_mentions: NOPING }).catch(e => log('Check-in Übersicht:', e.message)));
        if (logLine && c.thread && state(gid).cfg.log) jobs.push(rest('POST', '/channels/' + c.thread + '/messages', { content: logLine.slice(0, 500), allowed_mentions: NOPING }).catch(e => log('Check-in Protokoll:', e.message)));
        await Promise.all(jobs);
    }
    function openCount(s) { return Object.values(s.items).filter(c => !c.closed).length; }
    function prune(gid, now = Date.now()) {
        const s = state(gid);
        for (const [id, c] of Object.entries(s.items)) if (c.closed && (c.closed_at || c.created) < now - KEEP_MS) delete s.items[id];
        const all = Object.entries(s.items);
        if (all.length > MAX_ALL) for (const [id] of all.filter(([, c]) => c.closed).sort((a, b) => a[1].created - b[1].created).slice(0, all.length - MAX_ALL)) delete s.items[id];
        store.save(gid);
    }

    /** Check-in anlegen und posten. Rückgabe { item, threadOk } */
    async function post(gid, f, by) {
        const s = state(gid);
        prune(gid);
        if (openCount(s) >= MAX_OPEN) bad('Maximal ' + MAX_OPEN + ' offene Check-ins – bitte erst welche schließen.');
        const channel = String(f.channel || s.cfg.channel || '');
        if (!ID.test(channel)) bad('Kein Kanal gewählt.');
        const name = oneLine(f.name, 100), when = oneLine(f.when, 100), location = oneLine(f.location, 100);
        if (!name || !when || !location) bad('Eventname, Datum/Uhrzeit und Ort fehlen.');
        const c = { id: newId(), name, when, location, details: str(f.details, 500), intro: str(f.intro, 500), channel, msg: '', thread: '', summary: '',
            role: ID.test(String(f.role || '')) ? String(f.role) : '', team_role: f.team_role !== undefined ? (ID.test(String(f.team_role || '')) ? String(f.team_role) : '') : (s.cfg.team_role || ''), answer_roles: (Array.isArray(f.answer_roles) ? f.answer_roles : []).map(String).filter(x => ID.test(x)).slice(0, 20),
            close_at: Number(f.close_at) > 0 ? Number(f.close_at) : 0, thread_name: oneLine(f.thread_name, 100), closed: false, created: Date.now(), by: clean(by, 64), resp: {} };
        const open0 = openOf(c, await team(gid, c, 0));
        const m = await rest('POST', '/channels/' + channel + '/messages', Object.assign({ embeds: [embed(c, open0)], components: buttons(c) },
            c.role ? { content: '<@&' + c.role + '>', allowed_mentions: { roles: [c.role] } } : { allowed_mentions: NOPING }));
        c.msg = m.id;
        let threadOk = true;
        try {
            const arch = ARCHIVE.includes(Number(s.cfg.archive)) ? Number(s.cfg.archive) : 1440;
            const t = await rest('POST', '/channels/' + channel + '/messages/' + m.id + '/threads', { name: (c.thread_name || 'Check-in: ' + c.name).slice(0, 100), auto_archive_duration: arch });
            c.thread = t.id;
            const sm = await rest('POST', '/channels/' + t.id + '/messages', { content: summary(c, open0), allowed_mentions: NOPING });
            c.summary = sm.id;
        } catch (e) { threadOk = false; log('Check-in Thread:', e.message); }
        s.items[c.id] = c; store.save(gid);
        return { item: c, threadOk };
    }

    async function setStatus(gid, c, uid, name, st, note, edited) {
        const had = c.resp[uid], r = c.resp[uid] = { s: st, name: clean(name, 32) || 'Unbekannt', note: note === undefined ? (had ? had.note : '') : oneLine(note, 500), at: Date.now(), edited: !!(edited || (had && had.edited)) };
        if (had && had.s !== st) r.edited = true;
        store.save(gid);
        await refresh(gid, c, STAT[st].emoji + ' ' + r.name + ' → ' + STAT[st].text, 60000);
        return r;
    }
    async function setClosed(gid, c, closed) {
        c.closed = !!closed; c.closed_at = closed ? Date.now() : 0;
        if (!closed && c.close_at && c.close_at <= Date.now()) c.close_at = 0;
        store.save(gid);
        await refresh(gid, c, closed ? '🔒 Check-in geschlossen.' : '🔓 Check-in wieder geöffnet.');
    }

    /** Erinnerung im Thread (sonst Kanal): pingt genau die Offenen der Team-Rolle (bzw. der Antwort-Rollen), höchstens 50 je Nachricht. Rückgabe: Anzahl Erwähnter */
    async function remind(gid, c) {
        let ids = [];
        if (c.team_role) {
            const t = await team(gid, c, 15000);
            if (!t.ok) bad(t.err);
            ids = openOf(c, t).map(m => m.id);
        } else {
            const roles = c.answer_roles && c.answer_roles.length ? c.answer_roles : state(gid).cfg.answer_roles;
            if (roles && roles.length) { const t = await listMembers(gid, roles); if (!t.ok) bad(t.err); ids = t.list.filter(m => !c.resp[m.id]).map(m => m.id); }
        }
        ids = ids.slice(0, 500);
        const text = '⏰ Erinnerung: Bitte gebt eure Rückmeldung zum Check-in **' + c.name + '** ab → ' + link(gid, c);
        const to = '/channels/' + (c.thread || c.channel) + '/messages';
        if (!ids.length) { await rest('POST', to, { content: text, allowed_mentions: NOPING }); return 0; }
        for (let i = 0; i < ids.length; i += 50) {
            const chunk = ids.slice(i, i + 50);
            await rest('POST', to, { content: (i ? '⏰ Noch offen: ' : text + '\n') + chunk.map(x => '<@' + x + '>').join(' '), allowed_mentions: { users: chunk } });
        }
        return ids.length;
    }
    async function remove(gid, c) {
        await rest('DELETE', '/channels/' + c.channel + '/messages/' + c.msg).catch(e => log('Check-in löschen:', e.message));
        if (c.thread) await rest('DELETE', '/channels/' + c.thread).catch(() => {});
        delete state(gid).items[c.id]; store.save(gid);
    }

    // ---------------- Discord-Interaktionen ----------------
    const eph = content => ({ type: 4, data: { content, flags: 64, allowed_mentions: NOPING } });
    const userOf = it => (it.member && it.member.user) || it.user || {};
    const nameOf = it => (it.member && it.member.nick) || userOf(it).global_name || userOf(it).username || 'Unbekannt';
    const GONE = 'Dieser Check-in ist abgelaufen oder nicht mehr verfügbar.';
    const input = (id, label, style, required, max, value) => ({ type: 1, components: [Object.assign({ type: 4, custom_id: id, label, style, required, max_length: max }, value ? { value: String(value).slice(0, max) } : {})] });

    /** /checkin → Formular „Neues Event erstellen“ */
    function onCommand(it) {
        if (!it.guild_id) return eph('Dieser Befehl geht nur auf Servern.');
        if (!mayManage(it.guild_id, it.member)) return eph('Dafür brauchst du „Events verwalten“ oder „Server verwalten“ (oder die Check-in-Rolle).');
        return { type: 9, data: { custom_id: 'ck:new', title: 'Neues Event erstellen', components: [
            input('name', 'Eventname', 1, true, 100), input('when', 'Datum und Uhrzeit', 1, true, 100), input('location', 'Ort / Treffpunkt', 1, true, 100),
            input('details', 'Weitere wichtige Infos', 2, false, 500)] } };
    }
    /** Werte aus den Formular-Antworten (Textfeld, Auswahl; auch in Label-Hüllen) */
    function modalValues(it) {
        const out = {};
        const walk = list => { for (const x of list || []) { if (x.custom_id) out[x.custom_id] = x.value !== undefined ? x.value : Array.isArray(x.values) ? x.values[0] : ''; if (x.components) walk(x.components); if (x.component) walk([x.component]); } };
        walk((it.data && it.data.components) || []);
        return out;
    }
    const parseStatus = v => { v = String(v || '').toLowerCase().trim(); return v === 'p' || v.includes('pünktlich') || v.includes('puenktlich') ? 'p' : v === 'l' || v.startsWith('spät') || v.startsWith('spaet') || v.includes('komme etwas') ? 'l' : v === 'n' || v.includes('nicht') ? 'n' : ''; };

    async function onModal(it) {
        const gid = it.guild_id, cid = String(it.data.custom_id || ''), v = modalValues(it);
        if (cid === 'ck:new') {
            if (!mayManage(gid, it.member)) return eph('Dafür brauchst du „Events verwalten“ oder „Server verwalten“ (oder die Check-in-Rolle).');
            try {
                const r = await post(gid, { channel: it.channel_id, name: v.name, when: v.when, location: v.location, details: v.details }, nameOf(it));
                return eph(r.threadOk ? '✅ Check-in **' + r.item.name + '** wurde gepostet.' : 'Das Check-in-Embed wurde gepostet, aber der Thread konnte nicht erstellt werden. Prüfe die Thread-Berechtigungen des Bots.');
            } catch (e) { return eph('⚠ ' + (e.user ? e.message : 'Check-in konnte nicht gepostet werden – fehlen dem Bot Rechte im Kanal?')); }
        }
        const m = /^ck:note:(\w{4,20})$/.exec(cid), c = m && state(gid).items[m[1]];
        if (!c) return eph(GONE);
        if (c.closed) return eph('🔒 Dieser Check-in ist geschlossen.');
        if (!mayAnswer(gid, c, it.member)) return eph('Du gehörst nicht zu den Rollen, die hier antworten dürfen.');
        const st = parseStatus(v.status) || (c.resp[userOf(it).id] || {}).s;
        if (!st) return eph('Bitte einen Status wählen (pünktlich, später / auf Abruf, nicht verfügbar).');
        const r = await setStatus(gid, c, userOf(it).id, nameOf(it), st, str(v.note, 500), true);
        return eph('Dein Check-in für **' + c.name + '** wurde gespeichert: **' + STAT[st].text + '**' + (r.note ? ' — Grund: ' + r.note : '') + '.');
    }

    async function onComponent(it) {
        const gid = it.guild_id, cid = String(it.data.custom_id || '');
        let m = /^ck:s:(\w{4,20}):([pln])$/.exec(cid);
        const id = m ? m[1] : (/^ck:n:(\w{4,20})$/.exec(cid) || [])[1], c = id && gid && state(gid).items[id];
        if (!c) return eph(GONE);
        if (c.closed) return eph('🔒 Dieser Check-in ist geschlossen.');
        if (!mayAnswer(gid, c, it.member)) return eph('Du gehörst nicht zu den Rollen, die hier antworten dürfen.');
        const u = userOf(it);
        if (m) {
            const st = m[2], r = await setStatus(gid, c, u.id, nameOf(it), st, undefined, false);
            return eph('Dein Check-in für **' + c.name + '** wurde gespeichert: **' + STAT[st].text + '**' + (r.note ? ' — Grund: ' + r.note : '') + '.');
        }
        const cur = c.resp[u.id] || {};
        return { type: 9, data: { custom_id: 'ck:note:' + c.id, title: 'Check-in bearbeiten / Grund', components: [
            { type: 18, label: 'Status', component: { type: 3, custom_id: 'status', required: true, options: Object.entries(STAT).map(([k, s]) => ({ label: s.pick, value: s.text, default: cur.s === k })) } },
            input('note', 'Grund (optional)', 2, false, 500, cur.note)] } };
    }

    // ---------------- Zeitsteuerung ----------------
    async function tick(now = Date.now()) {
        for (const gid of store.guilds()) {
            const d = store.get(gid);
            if (!d.checkins || !d.checkins.items) continue;
            const s = state(gid);
            for (const c of Object.values(s.items)) if (!c.closed && c.close_at && c.close_at <= now) await setClosed(gid, c, true).catch(e => log('Check-in schließen:', e.message));
            if (Object.values(s.items).some(c => c.closed && (c.closed_at || c.created) < now - KEEP_MS)) prune(gid, now);
        }
    }

    // ---------------- Dashboard (über server.js: Mitglied + „Server verwalten“ werden dort je Aktion live geprüft) ----------------
    const csvCell = v => { let t = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
    function csv(c, open) {
        const rows = [['Name', 'Discord-ID', 'Status', 'Grund', 'Zeit', 'Bearbeitet']].concat(Object.entries(c.resp || {}).map(([uid, r]) => [r.name, uid, STAT[r.s].text, r.note || '', new Date(r.at).toISOString(), r.edited ? 'ja' : 'nein']),
            (open || []).map(m => [m.name, m.id, 'offen', '', '', '']));
        return rows.map(r => r.map(csvCell).join(',')).join('\r\n');
    }
    const brief = c => { const n = counts(c); return { id: c.id, name: c.name, when: c.when, location: c.location, details: c.details, intro: c.intro, channel: c.channel, role: c.role, answer_roles: c.answer_roles, team_role: c.team_role || '', close_at: c.close_at,
        thread_name: c.thread_name, closed: !!c.closed, created: c.created, by: c.by, counts: n, total: n.p + n.l + n.n, msg: c.msg, thread: c.thread }; };

    function actions(hp) {
        const { needCh, P } = hp;
        const get = (w, b) => { const c = state(w.gid).items[String(b.id || '')]; if (!c) bad('Check-in nicht gefunden.'); return c; };
        const roleOk = (w, v) => { v = String(v || ''); if (v && !w.roles.has(v)) bad('Unbekannte Rolle.'); return v; };
        const rolesOk = (w, l) => (Array.isArray(l) ? l : []).map(x => roleOk(w, x)).filter(Boolean).slice(0, 20);
        const guard = async (w, channel, role) => {
            let bits = P.SEND | P.EMBED;
            const r = role && w.roles.get(role);
            if (r && !r.mentionable) bits |= P.EVERYONE;   // wie im Discord-Client: unerwähnbare Rollen nur mit „@everyone erwähnen“
            return needCh(w, channel, bits);
        };
        return {
            async ck_state({ w }) {
                prune(w.gid);
                const s = state(w.gid);
                return { cfg: s.cfg, tpl: s.tpl, items: Object.values(s.items).sort((a, b) => b.created - a.created).map(brief) };
            },
            async ck_create({ w, b, who }) {
                const s = state(w.gid), channel = String(b.channel || s.cfg.channel || ''), role = roleOk(w, b.role);
                await guard(w, channel, role);
                const r = await post(w.gid, Object.assign({}, b, { channel, role, answer_roles: rolesOk(w, b.answer_roles), team_role: b.team_role !== undefined ? roleOk(w, b.team_role) : undefined, close_at: Number(b.close_at) || 0 }), who);
                log('Dashboard', who, w.gid, 'Check-in ' + r.item.name);
                return { msg: r.threadOk ? 'Check-in gepostet.' : 'Check-in gepostet, aber der Thread konnte nicht erstellt werden (Thread-Rechte des Bots prüfen).', id: r.item.id };
            },
            async ck_edit({ w, b }) {
                const c = get(w, b);
                await needCh(w, c.channel, P.SEND | P.EMBED);
                for (const [k, n] of [['name', 100], ['when', 100], ['location', 100]]) if (b[k] !== undefined) { const v = oneLine(b[k], n); if (!v) bad('Eventname, Datum und Ort dürfen nicht leer sein.'); c[k] = v; }
                if (b.details !== undefined) c.details = str(b.details, 500);
                if (b.intro !== undefined) c.intro = str(b.intro, 500);
                if (b.answer_roles !== undefined) c.answer_roles = rolesOk(w, b.answer_roles);
                if (b.close_at !== undefined) c.close_at = Number(b.close_at) > 0 ? Number(b.close_at) : 0;
                if (b.team_role !== undefined) c.team_role = roleOk(w, b.team_role);
                store.save(w.gid); await refresh(w.gid, c, '', 0);
                return { msg: 'Check-in aktualisiert.' };
            },
            async ck_close({ w, b }) {
                const c = get(w, b), open = !!b.open;
                await needCh(w, c.channel, P.SEND);
                if (open && openCount(state(w.gid)) >= MAX_OPEN) bad('Maximal ' + MAX_OPEN + ' offene Check-ins.');
                await setClosed(w.gid, c, !open);
                return { msg: open ? 'Wieder geöffnet.' : 'Geschlossen.' };
            },
            async ck_remind({ w, b }) {
                const c = get(w, b);
                await needCh(w, c.thread || c.channel, P.SEND);
                const n = await remind(w.gid, c);
                return { msg: n ? 'Erinnerung gesendet (' + n + ' Offene erwähnt).' : 'Erinnerung gesendet.' };
            },
            async ck_delete({ w, b, who }) {
                const c = get(w, b);
                await needCh(w, c.channel, P.SEND);
                await remove(w.gid, c); log('Dashboard', who, w.gid, 'Check-in gelöscht ' + c.name);
                return { msg: 'Check-in gelöscht.' };
            },
            async ck_detail({ w, b }) {
                const c = get(w, b), t = await team(w.gid, c, 15000), open = openOf(c, t) || [];
                const rows = Object.entries(c.resp).sort((x, y) => 'pln'.indexOf(x[1].s) - 'pln'.indexOf(y[1].s) || x[1].at - y[1].at)
                    .map(([uid, r]) => ({ id: uid, name: r.name, status: STAT[r.s].text, note: r.note || '', at: r.at, edited: !!r.edited }))
                    .concat(open.map(m => ({ id: m.id, name: m.name, status: 'offen', note: '', at: 0, edited: false })));
                return { item: brief(c), responses: rows, open: open.length, team_hint: c.team_role && !t.ok ? t.err : '' };
            },
            async ck_export({ w, b }) { const c = get(w, b), t = await team(w.gid, c, 15000); return { name: 'checkin-' + c.id + '.csv', csv: csv(c, openOf(c, t) || []) }; },
            async ck_tpl_save({ w, b }) {
                const s = state(w.gid), name = oneLine(b.tname, 60);
                if (!name) bad('Vorlagen-Name fehlt.');
                const t = { id: newId(), name, title: oneLine(b.name, 100), intro: str(b.intro, 500), details: str(b.details, 500), role: roleOk(w, b.role), team_role: roleOk(w, b.team_role), answer_roles: rolesOk(w, b.answer_roles),
                    channel: ID.test(String(b.channel || '')) && (await hp.channels(w.gid)).some(x => x.id === String(b.channel)) ? String(b.channel) : '' };
                const old = s.tpl.findIndex(x => x.name.toLowerCase() === name.toLowerCase());
                if (old >= 0) s.tpl[old] = t; else { if (s.tpl.length >= MAX_TPL) bad('Maximal ' + MAX_TPL + ' Vorlagen.'); s.tpl.push(t); }
                store.save(w.gid);
                return { msg: 'Vorlage „' + name + '“ gespeichert.', tpl: s.tpl };
            },
            async ck_tpl_delete({ w, b }) {
                const s = state(w.gid), n = s.tpl.length;
                s.tpl = s.tpl.filter(x => x.id !== String(b.id || '')); store.save(w.gid);
                if (s.tpl.length === n) bad('Vorlage nicht gefunden.');
                return { msg: 'Vorlage gelöscht.', tpl: s.tpl };
            },
            async ck_cfg({ w, b }) {
                const s = state(w.gid), c = s.cfg;
                if (b.channel !== undefined) { const v = String(b.channel || ''); if (v) { await needCh(w, v, P.SEND); } c.channel = v; }
                if (b.role !== undefined) c.role = roleOk(w, b.role);
                if (b.answer_roles !== undefined) c.answer_roles = rolesOk(w, b.answer_roles);
                if (b.team_role !== undefined) c.team_role = roleOk(w, b.team_role);
                if (b.log !== undefined) c.log = !!b.log;
                if (b.archive !== undefined) { const n = Number(b.archive); if (!ARCHIVE.includes(n)) bad('Archivierung: 1 Stunde, 1, 3 oder 7 Tage.'); c.archive = n; }
                store.save(w.gid);
                return { msg: 'Einstellungen gespeichert.', cfg: c };
            },
        };
    }

    return { COMMANDS, onCommand, onModal, onComponent, tick, actions, post, setStatus, setClosed, remind, remove, prune, state, mayManage, mayAnswer,
        _test: { embed, buttons, summary, csv, counts, modalValues, STAT, team, openOf, listMembers } };
}

module.exports = { create, STAT };
