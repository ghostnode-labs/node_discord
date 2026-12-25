'use strict';
/*
 * Datenschutz je Discord-Server: /meine-daten (ansehen, löschen), Daten Ausgetretener nach Frist, Verfall von Verwarnungen und
 * „Alle Daten eines Mitglieds löschen“ (Dashboard). Speicher und Datenformat: store.js (alte Dateien bleiben lesbar).
 *
 * Bewusst erhalten bleiben (Art. 17 Abs. 3 DSGVO, berechtigtes Interesse – im Text ehrlich benannt):
 *  - nicht verfallene Verwarnungen und laufende GhostNode-Banne (aktive Sanktionen), Protokolle der Moderation,
 *  - Schutz-Pausen der Person selbst (Rot, laufendes Safeword) – Löschen darf keinen Schutz aufheben,
 *  - Zuordnungen „diese Rolle hat der Bot vergeben“, solange die Person da ist (sonst bliebe die Rolle für immer).
 * core = { rest, log, store, adult?, now? }
 */
const DAY = 86400000;
const LEFT_DAYS = 30, WARN_MONTHS = 12;
const RECON_MS = DAY, RECON_BATCH = 25;
const GONE = 'ehemaliges Mitglied';
const UNKNOWN_MEMBER = 10007;

const sub = (name, description) => ({ type: 1, name, description, options: [] });
const COMMANDS = [{ name: 'meine-daten', description: 'Deine gespeicherten Daten auf diesem Server ansehen oder löschen', dm_permission: false,
    options: [sub('anzeigen', 'Zeigt und liefert deine Daten als Datei – nur für dich sichtbar'), sub('loeschen', 'Löscht deine Daten auf diesem Server (mit Rückfrage)')] }];

const num = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : def; };
const leftDays = c => (c.retain_left_days === 0 ? 0 : num(c.retain_left_days, 0, 365, LEFT_DAYS));
const warnMonths = c => num(c.warn_months, 1, 60, WARN_MONTHS);
const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const eph = (content, extra) => Object.assign({ content, flags: 64, allowed_mentions: { parse: [] } }, extra || {});

/** Alle Mitglieder-IDs, zu denen auf diesem Server etwas gespeichert ist */
function userIds(d) {
    const s = new Set(), add = v => { if (/^\w+$/.test(String(v || ''))) s.add(String(v)); }, keys = o => Object.keys(o || {}).forEach(add);
    keys(d.xp); keys(d.warns); keys(d.bdays);
    for (const r of d.reminders || []) add(r.uid);
    for (const x of Object.values(d.sugg || {})) { add(x.by); (x.up || []).forEach(add); (x.down || []).forEach(add); }
    for (const p of Object.values(d.polls || {})) { add(p.by); keys(p.votes); }
    for (const g of Object.values(d.giveaways || {})) { add(g.by); (g.entrants || []).forEach(add); }
    for (const t of Object.values(d.tickets || {})) add(t.user);
    for (const c of Object.values((d.checkins || {}).items || {})) keys(c.resp);
    Object.values(d.temp || {}).forEach(add);
    const a = d.adult || {}; keys(a.cards); keys(a.lights); keys(a.safe); keys(a.granted);
    for (const e of Object.values(a.events || {})) keys(e.rsvp);
    const n = d.nexus || {}; keys(n.sup_granted); keys((n.vs || {}).granted);
    return s;
}

/** Verwarnungen älter als die Frist entfernen (Einträge ohne Datum bekommen jetzt eines). Rückgabe: Zahl der entfernten */
function pruneWarns(d, now) {
    const cut = new Date(now); cut.setMonth(cut.getMonth() - warnMonths(d.cfg));
    let gone = 0, stamped = false;
    for (const [uid, list] of Object.entries(d.warns || {})) {
        for (const w of list) if (!w.at) { w.at = now; stamped = true; }
        const keep = list.filter(w => w.at >= cut.getTime());
        gone += list.length - keep.length;
        if (!keep.length) delete d.warns[uid]; else d.warns[uid] = keep;
    }
    return gone || (stamped ? -1 : 0);
}

/**
 * Daten einer Person entfernen. scope: 'self' (die Person), 'admin' (Dashboard), 'left' (nach Ablauf der Frist).
 * Rückgabe { removed: { Bezeichnung: Zahl }, kept: [Gründe] }
 */
function erase(d, uid, scope, now, name = '') {
    uid = String(uid);
    const removed = {}, kept = [], left = scope === 'left';
    const count = (label, n = 1) => { if (n) removed[label] = (removed[label] || 0) + n; };
    const drop = (o, label) => { if (has(o, uid)) { delete o[uid]; count(label); } };

    drop(d.xp, 'Level und XP'); drop(d.bdays, 'Geburtstag');
    if (d.warns && has(d.warns, uid)) {
        if (scope === 'admin') { count('Verwarnungen', d.warns[uid].length); delete d.warns[uid]; }
        else {
            const cut = new Date(now); cut.setMonth(cut.getMonth() - warnMonths(d.cfg));
            const active = d.warns[uid].filter(w => !w.at || w.at >= cut.getTime());
            count('abgelaufene Verwarnungen', d.warns[uid].length - active.length);
            if (active.length) { d.warns[uid] = active; kept.push(active.length + ' laufende Verwarnung(en) – verfallen ' + warnMonths(d.cfg) + ' Monate nach der Erteilung (aktive Sanktion)'); }
            else delete d.warns[uid];
        }
    }
    if (d.reminders) { const n = d.reminders.length; d.reminders = d.reminders.filter(r => r.uid !== uid); count('Erinnerungen', n - d.reminders.length); }
    for (const [id, x] of Object.entries(d.sugg || {})) {
        if (x.by === uid) { delete d.sugg[id]; count('eigene Vorschläge'); continue; }
        for (const k of ['up', 'down']) if ((x[k] || []).includes(uid)) { x[k] = x[k].filter(v => v !== uid); count('Abstimmungen über Vorschläge'); }
        if (x.mod === uid) x.mod = '';
    }
    for (const p of Object.values(d.polls || {})) { drop(p.votes, 'Umfrage-Stimmen'); if (p.by === uid) { p.by = ''; count('Umfragen: Ersteller-Angabe'); } }
    for (const g of Object.values(d.giveaways || {})) {
        if ((g.entrants || []).includes(uid)) { g.entrants = g.entrants.filter(v => v !== uid); count('Gewinnspiel-Teilnahmen'); }
        if (g.by === uid) { g.by = ''; count('Gewinnspiele: Ersteller-Angabe'); }
    }
    for (const [id, t] of Object.entries(d.tickets || {})) {
        if (t.user !== uid) continue;
        if (t.closed || left) { delete d.tickets[id]; count('Tickets'); }
        else kept.push('1 offenes Ticket – bitte erst schließen, dann erneut löschen');
    }
    for (const c of Object.values((d.checkins || {}).items || {})) drop(c.resp, 'Check-in-Antworten');
    if (left) for (const [ch, o] of Object.entries(d.temp || {})) if (o === uid) { d.temp[ch] = ''; count('eigene Sprachkanäle'); }

    // geschützter Bereich (adult.js): eigene Angaben weg, Schutz-Pausen bleiben
    const a = d.adult || {};
    drop(a.cards, 'Angaben im geschützten Bereich');
    for (const e of Object.values(a.events || {})) drop(e.rsvp, 'Angaben im geschützten Bereich');
    if (has(a.lights, uid)) { if (left || a.lights[uid] !== 'rot') drop(a.lights, 'Angaben im geschützten Bereich'); else kept.push('deine eigene Pause (Rot) – sie schützt dich und endet nur durch dich'); }
    if (has(a.safe, uid)) { if (left || a.safe[uid] <= now) drop(a.safe, 'Angaben im geschützten Bereich'); else kept.push('die laufende Safeword-Pause – sie schützt dich und endet von selbst'); }
    const n = d.nexus || {};
    if (left) { drop(a.granted, 'vom Bot vergebene Rollen'); drop(n.sup_granted, 'vom Bot vergebene Rollen'); drop((n.vs || {}).granted, 'vom Bot vergebene Rollen'); }
    else if (has(a.granted, uid) || has(n.sup_granted, uid) || has((n.vs || {}).granted, uid)) kept.push('die Liste der Rollen, die der Bot dir gegeben hat – nur damit er sie wieder entfernen kann');

    // Angaben in Verlaufs-Listen
    if (d.wsite && Array.isArray(d.wsite.log)) { const k = d.wsite.log.length; d.wsite.log = d.wsite.log.filter(l => !(l.uid === uid || (!l.uid && name && l.user === name))); count('Befehls-Verlauf', k - d.wsite.log.length); }
    for (const s of d.sched || []) if (s.by_id === uid) { s.by_id = ''; s.by = GONE; count('geplante Nachrichten: Ersteller-Angabe'); }
    for (const r of (d.layout || {}).applies || []) if (r.by_id === uid) { r.by_id = ''; r.by = GONE; count('Layout-Verlauf: Ersteller-Angabe'); }

    if (d.gnban && has(d.gnban.bans, uid)) kept.push('ein laufender GhostNode-Bann (aktive Sanktion)');
    const audit = (a.audit || []).filter(x => x.by === uid || String(x.what).includes(uid)).length;
    if (audit) kept.push(audit + ' Protokoll-Einträge der Moderation (Nachweis, begrenzt auf die neuesten 200)');
    return { removed, kept };
}

/** alle Daten einer Person als schlichtes Objekt. full = Angaben des geschützten Bereichs mit Inhalt (nur hinter dem Tor) */
function userData(d, uid, { full = false, name = '' } = {}) {
    uid = String(uid);
    const out = {}, iso = t => (t ? new Date(t).toISOString() : '');
    const put = (k, v) => { if (v !== undefined && v !== null && !(Array.isArray(v) && !v.length)) out[k] = v; };
    if (has(d.xp, uid)) put('level', { xp: d.xp[uid].xp, nachrichten: d.xp[uid].msgs || 0, zuletzt: iso(d.xp[uid].last) });
    put('geburtstag', (d.bdays || {})[uid]);
    put('verwarnungen', ((d.warns || {})[uid] || []).map(w => ({ datum: iso(w.at), grund: w.reason })));
    put('erinnerungen', (d.reminders || []).filter(r => r.uid === uid).map(r => ({ faellig: iso(r.at), text: r.text, kanal: r.ch })));
    put('vorschlaege', Object.values(d.sugg || {}).filter(x => x.by === uid).map(x => ({ datum: iso(x.at), text: x.text })));
    put('vorschlag_stimmen', Object.entries(d.sugg || {}).filter(([, x]) => (x.up || []).includes(uid) || (x.down || []).includes(uid)).map(([id, x]) => ({ nachricht: id, stimme: (x.up || []).includes(uid) ? 'dafür' : 'dagegen' })));
    put('umfragen', Object.values(d.polls || {}).filter(p => has(p.votes, uid) || p.by === uid).map(p => ({ frage: p.q, stimme: has(p.votes, uid) ? p.opts[p.votes[uid]] : undefined, erstellt_von_dir: p.by === uid })));
    put('gewinnspiele', Object.values(d.giveaways || {}).filter(g => (g.entrants || []).includes(uid) || g.by === uid).map(g => ({ preis: g.prize, teilnahme: (g.entrants || []).includes(uid), erstellt_von_dir: g.by === uid, ende: iso(g.end) })));
    put('tickets', Object.values(d.tickets || {}).filter(t => t.user === uid).map(t => ({ thread: t.thread, erstellt: iso(t.at), geschlossen: iso(t.closed) })));
    put('check_ins', Object.values((d.checkins || {}).items || {}).filter(c => has(c.resp, uid)).map(c => { const r = c.resp[uid]; return { event: c.name, antwort: ({ p: 'pünktlich', l: 'später', n: 'nicht verfügbar' })[r.s] || r.s, grund: r.note, name: r.name, zeit: iso(r.at) }; }));
    put('eigene_sprachkanaele', Object.entries(d.temp || {}).filter(([, o]) => o === uid).map(([ch]) => ch));
    const n = d.nexus || {};
    if (has(n.sup_granted, uid) || has((n.vs || {}).granted, uid)) put('vom_bot_vergebene_rollen', [].concat(has(n.sup_granted, uid) ? ['Supporter'] : [], Object.keys(((n.vs || {}).granted || {})[uid] || {})));
    put('befehls_verlauf', ((d.wsite || {}).log || []).filter(l => l.uid === uid || (!l.uid && name && l.user === name)).map(l => ({ zeit: iso(l.at), befehl: l.what, hinweis: l.note })));
    put('geplante_nachrichten', (d.sched || []).filter(s => s.by_id === uid).map(s => ({ zeit: iso(s.at), kanal: s.channel })));
    if (d.gnban && has(d.gnban.bans, uid)) put('bann', 'laufender GhostNode-Bann');

    const a = d.adult || {}, hidden = [];
    if (has(a.cards, uid)) hidden.push(['karte', { text: a.cards[uid].text, stand: iso(a.cards[uid].at) }]);
    if (has(a.lights, uid)) hidden.push(['ampel', a.lights[uid]]);
    if (has(a.safe, uid)) hidden.push(['pause_bis', iso(a.safe[uid])]);
    if (has(a.granted, uid)) hidden.push(['rolle_seit', iso(a.granted[uid])]);
    const rsvp = Object.values(a.events || {}).filter(e => has(e.rsvp, uid)).map(e => ({ titel: e.title, antwort: e.rsvp[uid] }));
    if (rsvp.length) hidden.push(['zusagen', rsvp]);
    const audit = (a.audit || []).filter(x => x.by === uid || String(x.what).includes(uid)).map(x => ({ zeit: iso(x.at), vorgang: x.what }));
    if (audit.length) hidden.push(['protokoll', audit]);
    if (hidden.length) out.geschuetzter_bereich = full ? Object.fromEntries(hidden)
        : { eintraege: hidden.length, hinweis: 'Inhalte zeigt der Befehl nur in einem altersbeschränkten Kanal nach /verifizieren.' };
    return out;
}

const LABEL = { level: 'Level und XP', geburtstag: 'Geburtstag', verwarnungen: 'Verwarnungen', erinnerungen: 'Erinnerungen', vorschlaege: 'Vorschläge', vorschlag_stimmen: 'Stimmen zu Vorschlägen', umfragen: 'Umfragen', gewinnspiele: 'Gewinnspiele',
    tickets: 'Tickets', check_ins: 'Check-ins', eigene_sprachkanaele: 'eigene Sprachkanäle', vom_bot_vergebene_rollen: 'vom Bot vergebene Rollen', befehls_verlauf: 'Befehls-Verlauf', geplante_nachrichten: 'geplante Nachrichten', bann: 'Bann', geschuetzter_bereich: 'Geschützter Bereich' };

function create(core) {
    const { rest, log, store } = core;
    const now = () => (core.now ? core.now() : Date.now());
    const uidOf = it => String(it.member && it.member.user && it.member.user.id || '');
    const nameOf = it => { const u = (it.member && it.member.user) || {}; return String(u.global_name || u.username || ''); };

    function save(gid) { store.save(gid); if (store.flush) store.flush(gid); }
    /** Löschen samt sofortigem Schreiben auf die Platte */
    function eraseMember(gid, uid, scope, name) {
        const d = store.get(gid), r = erase(d, uid, scope, now(), name);
        if (d.left) delete d.left[uid];
        save(gid);
        if (core.adult && core.adult.boardChanged && store.get(gid).adult) Promise.resolve(core.adult.boardChanged(gid)).catch(e => log('Ampel:', e.message));
        return r;
    }

    // ---------- Befehl ----------
    async function command(it, subName) {
        const gid = it.guild_id, uid = uidOf(it);
        if (!gid || !uid) return { data: eph('Dieser Befehl geht nur auf Servern.') };
        if (subName === 'loeschen') return { data: eph('Deine gespeicherten Daten auf **diesem Server** löschen? Das lässt sich nicht rückgängig machen.\nLaufende Verwarnungen, Banne, Schutz-Pausen und Protokolle der Moderation bleiben. Nachrichten in Discord löscht der Bot nicht.',
            { components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Ja, löschen', custom_id: 'pv:del:' + uid }, { type: 2, style: 2, label: 'Abbrechen', custom_id: 'pv:no:' + uid }] }] }) };
        const d = store.get(gid);
        let full = false;
        if (core.adult && d.adult && d.adult.on) { try { full = !(await core.adult.check(gid, { user: uid, channel: it.channel_id, chHint: it.channel })); } catch (e) { full = false; } }
        const data = userData(d, uid, { full, name: nameOf(it) }), keys = Object.keys(data);
        const c = d.cfg, days = leftDays(c);
        const head = keys.length ? 'Zu dir ist auf diesem Server gespeichert: ' + keys.map(k => LABEL[k] || k).join(', ') + '. Alles steht in der Datei.' : 'Zu dir ist auf diesem Server nichts gespeichert.';
        const text = head + '\nVerwarnungen verfallen nach ' + warnMonths(c) + ' Monaten; verlässt du den Server, werden deine Daten nach ' + days + ' Tagen entfernt. Löschen: `/meine-daten loeschen`.';
        const file = { hinweis: 'Daten von GhostBot zu dir auf diesem Discord-Server', server: d.meta.name || gid, deine_id: uid, erstellt: new Date(now()).toISOString(), daten: data };
        return { data: eph(text), files: keys.length ? [{ name: 'meine-daten.json', type: 'application/json', data: Buffer.from(JSON.stringify(file, null, 2)) }] : [] };
    }
    async function onComponent(it) {
        const m = /^pv:(del|no):(\w+)$/.exec(String(it.data.custom_id || '')), uid = uidOf(it), gid = it.guild_id;
        if (!m || !gid || !uid || m[2] !== uid) return { type: 4, data: eph('Das ist nicht deine Rückfrage.') };
        if (m[1] === 'no') return { type: 7, data: { content: 'Abgebrochen – nichts gelöscht.', components: [] } };
        const r = eraseMember(gid, uid, 'self', nameOf(it));
        const done = Object.entries(r.removed).map(([k, v]) => k + ' (' + v + ')').join(', ');
        return { type: 7, data: { content: (done ? 'Gelöscht: ' + done + '.' : 'Es gab nichts zu löschen.') + (r.kept.length ? '\nErhalten bleibt:\n• ' + r.kept.join('\n• ') : ''), components: [], allowed_mentions: { parse: [] } } };
    }

    // ---------- Austritt und Rückkehr ----------
    function onMemberRemove(ev) {
        const gid = ev.guild_id, uid = String(ev.user && ev.user.id || '');
        if (!gid || !uid) return;
        const d = store.get(gid);
        if (!userIds(d).has(uid)) return;
        (d.left = d.left || {})[uid] = now(); save(gid);
    }
    function onMemberAdd(mb) {
        const gid = mb.guild_id, uid = String(mb.user && mb.user.id || '');
        const d = gid && store.get(gid);
        if (d && has(d.left, uid)) { delete d.left[uid]; save(gid); }
    }

    /** verpasste Austritte nachholen (Bot war aus, Intent fehlte, Daten von früher): je Server höchstens 1× täglich ein Teil der Personen */
    async function reconcile(gid, d, t) {
        if (d.meta.left || !d.meta.name || t - (d.meta.recon_at || 0) < RECON_MS) return false;
        const ids = [...userIds(d)].filter(x => /^\d{15,22}$/.test(x)).sort();
        const batch = ids.filter(x => x > (d.meta.recon_cursor || '')).slice(0, RECON_BATCH);
        d.meta.recon_at = t; d.meta.recon_cursor = batch.length === RECON_BATCH ? batch[batch.length - 1] : '';
        for (const uid of batch) {
            try { await rest('GET', '/guilds/' + gid + '/members/' + uid); if (d.left) delete d.left[uid]; }
            catch (e) { if (e && e.status === 404 && e.code === UNKNOWN_MEMBER) { d.left = d.left || {}; if (!d.left[uid]) d.left[uid] = t; } }
        }
        return true;
    }

    async function tick(t = now()) {
        for (const gid of store.guilds()) {
            const d = store.get(gid);
            let changed = !!pruneWarns(d, t);
            if (await reconcile(gid, d, t).catch(e => { log('Datenschutz-Abgleich:', e.message); return false; })) changed = true;
            const limit = leftDays(d.cfg) * DAY;
            for (const [uid, at] of Object.entries(d.left || {})) {
                if (t - at < limit) continue;
                erase(d, uid, 'left', t); delete d.left[uid]; changed = true;
                if (core.adult && core.adult.boardChanged && store.get(gid).adult) await Promise.resolve(core.adult.boardChanged(gid)).catch(e => log('Ampel:', e.message));
            }
            if (changed) save(gid);
        }
    }

    return { COMMANDS, command, onComponent, onMemberAdd, onMemberRemove, tick, eraseMember };
}

module.exports = { create, COMMANDS, erase, userData, userIds, pruneWarns, leftDays, warnMonths, LEFT_DAYS, WARN_MONTHS };
