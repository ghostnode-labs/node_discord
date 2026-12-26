'use strict';
/*
 * Datenschutz je Discord-Server: /meine-daten (ansehen, löschen), Daten Ausgetretener nach Frist, Verfall von Verwarnungen und
 * „Alle Daten eines Mitglieds löschen“ (Dashboard). Speicher und Datenformat: store.js (alte Dateien bleiben lesbar).
 *
 * Bewusst erhalten bleiben (Art. 17 Abs. 3 DSGVO, berechtigtes Interesse):
 *  - nicht verfallene Verwarnungen und laufende GhostNode-Banne (aktive Sanktionen), Protokolle der Moderation,
 *  - Schutz-Pausen der Person selbst – Löschen darf keinen Schutz aufheben,
 *  - Zuordnungen „diese Rolle hat der Bot vergeben“, solange die Person da ist (sonst bliebe die Rolle für immer).
 * Alles zum geschützten Bereich erscheint ausschließlich hinter dessen Tor; sonst steht nur der neutrale Satz NEUTRAL da.
 * core = { rest, log, store, adult?, now? } – now() liefert die gesicherte Zeit (zeit.js) oder null; ohne gesicherte Zeit wird nichts gelöscht.
 */
const DAY = 86400000;
const LEFT_DAYS = 30, WARN_MONTHS = 12;
const GRACE_DAYS = 30;          // beim ersten Lauf: so lange passiert alten Verwarnungen nichts
const SHORTEN_DAYS = 7;         // Vorlauf, wenn jemand eine Frist verkürzt
const GUILD_DAYS = 90;          // Bot vom Server entfernt: so lange bleiben dessen Daten (erneute Einladung hebt es auf)
const BROKEN_DAYS = 30;         // Kopien unlesbarer Dateien
const SOLO_CHECKS = 25;         // ohne Mitgliederliste: so viele Einzelabfragen je Stunde und Server
const NO_TIME = 'Die Uhrzeit ist gerade nicht gesichert – bitte in ein paar Minuten noch einmal.';
const AUDIT_MONTHS = 12, OLD_LOG_DAYS = 30;
const RECON_MS = DAY, PAGE = 1000, MAX_PAGES = 100, CHECKS_PER_TICK = 10, RETRY_MS = 3600000;
const GONE = 'ehemaliges Mitglied';
const UNKNOWN_MEMBER = 10007, UNKNOWN_GUILD = 10004, MISSING_ACCESS = 50001;
/** steht für alle gleich in jeder Antwort – sagt nichts darüber, was es im Einzelfall gibt */
const NEUTRAL = 'Manche Schutz-Einstellungen und Nachweise bleiben erhalten; vollständige Auskunft über den Datenschutz-Kontakt.';

const sub = (name, description) => ({ type: 1, name, description, options: [] });
const COMMANDS = [{ name: 'meine-daten', description: 'Deine gespeicherten Daten auf diesem Server ansehen oder löschen', dm_permission: false,
    options: [sub('anzeigen', 'Zeigt und liefert deine Daten als Datei – nur für dich sichtbar'), sub('loeschen', 'Löscht deine Daten auf diesem Server (mit Rückfrage)')] }];

const num = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : def; };
const leftDays = c => (c.retain_left_days === 0 ? 0 : num(c.retain_left_days, 1, 365, LEFT_DAYS));
const warnMonths = c => num(c.warn_months, 1, 60, WARN_MONTHS);
const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const arr = v => (Array.isArray(v) ? v : []);
const eph = (content, extra) => Object.assign({ content, flags: 64, allowed_mentions: { parse: [] } }, extra || {});

/** „vor N Monaten“ – am Monatsende auf den letzten Tag begrenzt (31.3. minus 1 Monat = 28./29.2.) */
function monthsBefore(t, months) {
    const d = new Date(t), day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() - months);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    return d.getTime();
}
/** Eintrag eines Verlaufs, der nur hinter dem Tor des geschützten Bereichs erscheinen darf */
function guarded(d, l) {
    if (!l) return false;
    if (l.what === 'nsfw' || /nsfw|18\s*\+|🔞/i.test([l.what, l.note].join(' '))) return true;
    return l.what === 'rolle' && arr((d.adult || {}).pings).length > 0;
}
const mentions = (l, uid) => String((l && l.what) || '').split(/\D+/).includes(uid);

/** Alle Mitglieder-IDs, zu denen auf diesem Server etwas gespeichert ist */
function userIds(d) {
    const s = new Set(), add = v => { const x = String(v || ''); if (x !== '0' && /^\w+$/.test(x)) s.add(x); }, keys = o => Object.keys(o || {}).forEach(add);
    keys(d.xp); keys(d.warns); keys(d.bdays);
    for (const r of arr(d.reminders)) add(r.uid);
    for (const x of Object.values(d.sugg || {})) { add(x.by); arr(x.up).forEach(add); arr(x.down).forEach(add); }
    for (const p of Object.values(d.polls || {})) { add(p.by); keys(p.votes); }
    for (const g of Object.values(d.giveaways || {})) { add(g.by); arr(g.entrants).forEach(add); }
    for (const t of Object.values(d.tickets || {})) add(t.user);
    for (const c of Object.values((d.checkins || {}).items || {})) keys(c.resp);
    Object.values(d.temp || {}).forEach(add);
    const a = d.adult || {}; keys(a.cards); keys(a.lights); keys(a.safe); keys(a.granted); keys(a.pinged); keys(a.retry); keys(a.grantedRoles);
    for (const e of Object.values(a.events || {})) keys(e.rsvp);
    const n = d.nexus || {}; keys(n.sup_granted); keys((n.vs || {}).granted);
    for (const l of arr((d.wsite || {}).log)) add(l.uid);
    for (const x of arr(d.sched)) add(x.by_id);
    for (const r of arr((d.layout || {}).applies)) add(r.by_id);
    return s;
}

/** Verwarnungen, die nach der Frist (Monate) abgelaufen sind */
function countExpired(d, now, months = warnMonths(d.cfg)) {
    const cut = monthsBefore(now, months);
    return Object.values(d.warns || {}).reduce((n, l) => n + arr(l).filter(w => w && w.at && w.at < cut).length, 0);
}
/** erster Lauf je Server: gibt es schon abgelaufene Verwarnungen, passiert ihnen 30 Tage nichts. true = neu gesetzt */
function ensureGrace(d, now) {
    d.meta = d.meta || {};
    if (d.meta.warn_from) return false;
    d.meta.warn_from = countExpired(d, now) ? now + GRACE_DAYS * DAY : now;
    return true;
}
/** Verwarnungen älter als die Frist entfernen (nach der Schonfrist); Einträge ohne Datum bekommen jetzt eines. Zahl der entfernten, -1 = nur geändert */
function pruneWarns(d, now) {
    let gone = 0, changed = false;
    for (const list of Object.values(d.warns || {})) for (const w of arr(list)) if (w && !w.at) { w.at = now; changed = true; }
    if (ensureGrace(d, now)) changed = true;
    if (now >= d.meta.warn_from) {
        const cut = monthsBefore(now, warnMonths(d.cfg));
        for (const [uid, list] of Object.entries(d.warns || {})) {
            if (!Array.isArray(list)) continue;   // unbekanntes Format nie anfassen
            const keep = list.filter(w => w && w.at >= cut);
            gone += list.length - keep.length;
            if (!keep.length) delete d.warns[uid]; else d.warns[uid] = keep;
        }
    }
    return gone || (changed ? -1 : 0);
}

/**
 * Daten einer Person entfernen. scope: 'self' (die Person), 'admin' (Dashboard), 'left' (nach Ablauf der Frist).
 * Rückgabe { removed, kept, hidden: { removed, kept } } – „hidden“ gehört zum geschützten Bereich und wird nur hinter dessen Tor gezeigt.
 */
function erase(d, uid, scope, now) {
    uid = String(uid);
    const removed = {}, kept = [], hidden = { removed: {}, kept: [] }, left = scope === 'left';
    const count = (label, n = 1, into = removed) => { if (n) into[label] = (into[label] || 0) + n; };
    const drop = (o, label, into) => { if (has(o, uid)) { delete o[uid]; count(label, 1, into); } };
    const hide = (o, label) => drop(o, label, hidden.removed);

    drop(d.xp, 'Level und XP'); drop(d.bdays, 'Geburtstag');
    if (d.warns && Array.isArray(d.warns[uid])) {
        ensureGrace(d, now);
        if (scope === 'admin') { count('Verwarnungen', d.warns[uid].length); delete d.warns[uid]; }
        else {
            const cut = now >= d.meta.warn_from ? monthsBefore(now, warnMonths(d.cfg)) : -Infinity;
            const active = d.warns[uid].filter(w => !w.at || w.at >= cut);
            count('abgelaufene Verwarnungen', d.warns[uid].length - active.length);
            if (active.length) { d.warns[uid] = active; kept.push(active.length + ' Verwarnung(en) – verfallen ' + warnMonths(d.cfg) + ' Monate nach der Erteilung' + (cut === -Infinity ? ', frühestens am ' + new Date(d.meta.warn_from).toLocaleDateString('de-DE') : '')); }
            else delete d.warns[uid];
        }
    }
    if (Array.isArray(d.reminders)) { const n = d.reminders.length; d.reminders = d.reminders.filter(r => r.uid !== uid); count('Erinnerungen', n - d.reminders.length); }
    for (const [id, x] of Object.entries(d.sugg || {})) {
        if (x.by === uid) { delete d.sugg[id]; count('eigene Vorschläge'); continue; }
        for (const k of ['up', 'down']) if (arr(x[k]).includes(uid)) { x[k] = x[k].filter(v => v !== uid); count('Abstimmungen über Vorschläge'); }
        if (x.mod === uid) x.mod = '';
    }
    for (const p of Object.values(d.polls || {})) { drop(p.votes, 'Umfrage-Stimmen'); if (p.by === uid) { p.by = ''; count('Umfragen: Ersteller-Angabe'); } }
    for (const g of Object.values(d.giveaways || {})) {
        if (arr(g.entrants).includes(uid)) { g.entrants = g.entrants.filter(v => v !== uid); count('Gewinnspiel-Teilnahmen'); }
        if (g.by === uid) { g.by = ''; count('Gewinnspiele: Ersteller-Angabe'); }
    }
    for (const [id, t] of Object.entries(d.tickets || {})) {
        if (t.user !== uid) continue;
        if (t.closed || left) { delete d.tickets[id]; count('Tickets'); }
        else kept.push('1 offenes Ticket – bitte erst schließen, dann erneut löschen');
    }
    for (const c of Object.values((d.checkins || {}).items || {})) drop(c.resp, 'Check-in-Antworten');
    // '0' statt leer: der Kanal wird weiter aufgeräumt, sobald er leer ist
    if (left) for (const [ch, o] of Object.entries(d.temp || {})) if (o === uid) { d.temp[ch] = '0'; count('eigene Sprachkanäle'); }

    // geschützter Bereich (adult.js): eigene Angaben weg, Schutz-Pausen bleiben
    const a = d.adult || {}, label = 'Angaben im geschützten Bereich';
    hide(a.cards, label);
    for (const e of Object.values(a.events || {})) hide(e.rsvp, label);
    if (has(a.lights, uid)) { if (left || a.lights[uid] !== 'rot') hide(a.lights, label); else hidden.kept.push('deine eigene Pause (Rot) – sie schützt dich und endet nur durch dich'); }
    if (has(a.safe, uid)) { if (left || a.safe[uid] <= now) hide(a.safe, label); else hidden.kept.push('die laufende Safeword-Pause – sie schützt dich und endet von selbst'); }
    const n = d.nexus || {};
    if (left) { hide(a.granted, 'vom Bot vergebene Rollen'); hide(a.pinged, 'vom Bot vergebene Rollen'); hide(a.retry, 'vom Bot vergebene Rollen'); hide(a.grantedRoles, 'vom Bot vergebene Rollen'); drop(n.sup_granted, 'vom Bot vergebene Rollen'); drop((n.vs || {}).granted, 'vom Bot vergebene Rollen'); }
    else {
        if (has(n.sup_granted, uid) || has((n.vs || {}).granted, uid)) kept.push('die Liste der Rollen, die der Bot dir gegeben hat – nur damit er sie wieder entfernen kann');
        if (has(a.granted, uid) || has(a.pinged, uid)) hidden.kept.push('die Rolle aus dem geschützten Bereich – damit der Bot sie prüfen und entfernen kann');
    }

    // Angaben in Verlaufs-Listen – Zuordnung nur über die ID, nie über Namen
    if (d.wsite && Array.isArray(d.wsite.log)) {
        const mine = d.wsite.log.filter(l => l.uid === uid);
        d.wsite.log = d.wsite.log.filter(l => l.uid !== uid);
        count('Befehls-Verlauf', mine.filter(l => !guarded(d, l)).length); count(label, mine.filter(l => guarded(d, l)).length, hidden.removed);
    }
    for (const s of arr(d.sched)) if (s.by_id === uid) { s.by_id = ''; s.by = GONE; count('geplante Nachrichten: Ersteller-Angabe'); }
    for (const r of arr((d.layout || {}).applies)) if (r.by_id === uid) { r.by_id = ''; r.by = GONE; count('Layout-Verlauf: Ersteller-Angabe'); }

    if (d.gnban && has(d.gnban.bans, uid)) kept.push('ein GhostNode-Bann – bis er aufgehoben wird');
    const audit = arr(a.audit).filter(x => x.by === uid || String(x.what).includes(uid)).length;
    if (audit) hidden.kept.push(audit + ' Protokoll-Einträge der Moderation (höchstens ' + AUDIT_MONTHS + ' Monate, höchstens die neuesten 200)');
    return { removed, kept, hidden };
}

/** alle Daten einer Person als schlichtes Objekt. full = auch der geschützte Bereich (nur hinter dem Tor); sonst weder Schlüssel noch Zahl davon */
function userData(d, uid, { full = false } = {}) {
    uid = String(uid);
    const out = {}, iso = t => (t ? new Date(t).toISOString() : '');
    const put = (k, v) => { if (v !== undefined && v !== null && !(Array.isArray(v) && !v.length)) out[k] = v; };
    const visible = l => full || !guarded(d, l);
    if (has(d.xp, uid)) put('level', { xp: d.xp[uid].xp, nachrichten: d.xp[uid].msgs || 0, zuletzt: iso(d.xp[uid].last) });
    put('geburtstag', (d.bdays || {})[uid]);
    put('verwarnungen', arr((d.warns || {})[uid]).map(w => ({ datum: iso(w.at), grund: w.reason })));
    put('erinnerungen', arr(d.reminders).filter(r => r.uid === uid).map(r => ({ faellig: iso(r.at), text: r.text, kanal: r.ch })));
    put('vorschlaege', Object.values(d.sugg || {}).filter(x => x.by === uid).map(x => ({ datum: iso(x.at), text: x.text })));
    put('vorschlag_stimmen', Object.entries(d.sugg || {}).filter(([, x]) => arr(x.up).includes(uid) || arr(x.down).includes(uid)).map(([id, x]) => ({ nachricht: id, stimme: arr(x.up).includes(uid) ? 'dafür' : 'dagegen' })));
    put('umfragen', Object.values(d.polls || {}).filter(p => has(p.votes, uid) || p.by === uid).map(p => ({ frage: p.q, stimme: has(p.votes, uid) ? arr(p.opts)[p.votes[uid]] : undefined, erstellt_von_dir: p.by === uid })));
    put('gewinnspiele', Object.values(d.giveaways || {}).filter(g => arr(g.entrants).includes(uid) || g.by === uid).map(g => ({ preis: g.prize, teilnahme: arr(g.entrants).includes(uid), erstellt_von_dir: g.by === uid, ende: iso(g.end) })));
    put('tickets', Object.values(d.tickets || {}).filter(t => t.user === uid).map(t => ({ thread: t.thread, erstellt: iso(t.at), geschlossen: iso(t.closed) })));
    put('check_ins', Object.values((d.checkins || {}).items || {}).filter(c => has(c.resp, uid)).map(c => { const r = c.resp[uid]; return { event: c.name, antwort: ({ p: 'pünktlich', l: 'später', n: 'nicht verfügbar' })[r.s] || r.s, grund: r.note, name: r.name, zeit: iso(r.at) }; }));
    put('eigene_sprachkanaele', Object.entries(d.temp || {}).filter(([, o]) => o === uid).map(([ch]) => ch));
    const n = d.nexus || {}, vs = n.vs || {};
    if (has(n.sup_granted, uid) || has(vs.granted, uid)) put('vom_bot_vergebene_rollen', [].concat(has(n.sup_granted, uid) ? ['Supporter'] : [], Object.keys((vs.granted || {})[uid] || {})));
    put('rollen_abgleich_verlauf', arr(vs.log).filter(l => mentions(l, uid) && visible(l)).map(l => ({ zeit: iso(l.at), vorgang: l.what })));
    put('befehls_verlauf', arr((d.wsite || {}).log).filter(l => l.uid === uid && visible(l)).map(l => ({ zeit: iso(l.at), befehl: l.what, hinweis: l.note })));
    put('geplante_nachrichten', arr(d.sched).filter(s => s.by_id === uid).map(s => ({ zeit: iso(s.at), kanal: s.channel })));
    const ban = d.gnban && has(d.gnban.bans, uid) ? d.gnban.bans[uid] : null;
    if (ban) put('bann', { grund: ban.reason, aktenzeichen: ban.ref, seit: iso(ban.at), bis: ban.until ? iso(ban.until * 1000) : 'bis zur Aufhebung' });
    put('bann_verlauf', arr((d.gnban || {}).log).filter(l => mentions(l, uid) && visible(l)).map(l => ({ zeit: iso(l.at), vorgang: l.what })));

    if (!full) return out;
    const a = d.adult || {}, hidden = [];
    if (has(a.cards, uid)) hidden.push(['karte', { text: a.cards[uid].text, stand: iso(a.cards[uid].at) }]);
    if (has(a.lights, uid)) hidden.push(['ampel', a.lights[uid]]);
    if (has(a.safe, uid)) hidden.push(['pause_bis', iso(a.safe[uid])]);
    if (has(a.granted, uid)) hidden.push(['rolle_seit', iso(a.granted[uid])]);
    if (has(a.pinged, uid)) hidden.push(['hinweis_rollen', a.pinged[uid]]);
    if (has(a.retry, uid)) hidden.push(['offener_entzug', { versuche: a.retry[uid].n, naechster: iso(a.retry[uid].next) }]);
    const rsvp = Object.values(a.events || {}).filter(e => has(e.rsvp, uid)).map(e => ({ titel: e.title, antwort: e.rsvp[uid] }));
    if (rsvp.length) hidden.push(['zusagen', rsvp]);
    const audit = arr(a.audit).filter(x => x.by === uid || String(x.what).includes(uid)).map(x => ({ zeit: iso(x.at), vorgang: x.what }));
    if (audit.length) hidden.push(['protokoll', audit]);
    if (hidden.length) out.geschuetzter_bereich = Object.fromEntries(hidden);
    return out;
}

const LABEL = { level: 'Level und XP', geburtstag: 'Geburtstag', verwarnungen: 'Verwarnungen', erinnerungen: 'Erinnerungen', vorschlaege: 'Vorschläge', vorschlag_stimmen: 'Stimmen zu Vorschlägen', umfragen: 'Umfragen', gewinnspiele: 'Gewinnspiele',
    tickets: 'Tickets', check_ins: 'Check-ins', eigene_sprachkanaele: 'eigene Sprachkanäle', vom_bot_vergebene_rollen: 'vom Bot vergebene Rollen', rollen_abgleich_verlauf: 'Verlauf des Rollen-Abgleichs', befehls_verlauf: 'Befehls-Verlauf',
    geplante_nachrichten: 'geplante Nachrichten', bann: 'Bann', bann_verlauf: 'Bann-Verlauf', geschuetzter_bereich: 'Geschützter Bereich' };

/** Fristen aus dem Dashboard prüfen (vor jedem anderen Schreiben). Wirft; e.confirm nennt die nötige Bestätigung. */
function changeRetention(d, p, now) {
    const need = (msg, confirm) => { throw Object.assign(new Error(msg), confirm ? { confirm } : {}); };
    const read = (v, lo, hi, name) => {
        const n = typeof v === 'number' || (typeof v === 'string' && /^\d{1,4}$/.test(v)) ? Number(v) : NaN;
        if (!(Number.isInteger(n) && n >= lo && n <= hi)) need(name + ': bitte eine Zahl von ' + lo + ' bis ' + hi + ' eintragen.');
        return n;
    };
    const c = d.cfg, days = p.retain_left_days === undefined ? null : read(p.retain_left_days, 0, 365, 'Frist für Ausgetretene (Tage)');
    const months = p.warn_months === undefined ? null : read(p.warn_months, 1, 60, 'Verfall der Verwarnungen (Monate)');
    if (days === 0 && leftDays(c) !== 0 && p.confirm_zero !== true) need('0 Tage: Daten von Mitgliedern, die den Server verlassen, werden sofort entfernt. Wirklich?', 'confirm_zero');
    const shortWarn = months !== null && months < warnMonths(c) ? countExpired(d, now, months) : 0;
    const shortLeft = days !== null && days < leftDays(c) ? Object.values(d.left || {}).filter(at => now - at >= days * DAY).length : 0;
    if ((shortWarn || shortLeft) && p.confirm_shorten !== true) need('Kürzere Frist: ' + [shortWarn && shortWarn + ' Verwarnung(en)', shortLeft && 'Daten von ' + shortLeft + ' Ausgetretenen'].filter(Boolean).join(' und ')
        + ' würden gelöscht – frühestens in ' + SHORTEN_DAYS + ' Tagen. Fortfahren?', 'confirm_shorten');
    if (shortWarn) { d.meta.warn_from = Math.max(d.meta.warn_from || 0, now + SHORTEN_DAYS * DAY); delete d.meta.warn_noticed; }
    if (shortLeft) d.meta.left_from = now + SHORTEN_DAYS * DAY;
    if (days !== null) c.retain_left_days = days;
    if (months !== null) c.warn_months = months;
}

function create(core) {
    const { rest, log, store } = core;
    const now = () => (core.now ? core.now() : Date.now());
    const uidOf = it => String(it.member && it.member.user && it.member.user.id || '');
    const tried = new Map();   // gid:uid → letzter vergeblicher Prüfversuch

    function save(gid) { store.save(gid); if (store.flush) store.flush(gid); }
    const boardChanged = async gid => { if (core.adult && core.adult.boardChanged && store.get(gid).adult) await Promise.resolve(core.adult.boardChanged(gid)).catch(e => log('Ampel:', e.message)); };
    /** Löschen samt sofortigem Schreiben auf die Platte */
    function eraseMember(gid, uid, scope) {
        const t = now();
        if (t === null) throw new Error(NO_TIME);
        const d = store.get(gid), r = erase(d, uid, scope, t);
        if (d.left) delete d.left[uid];
        save(gid);
        boardChanged(gid);
        return r;
    }
    /** Tor des geschützten Bereichs für diese Person in diesem Kanal */
    async function gateOpen(it, d) {
        if (!core.adult || !d.adult || !d.adult.on) return false;
        try { return !(await core.adult.check(it.guild_id, { user: uidOf(it), channel: it.channel_id, chHint: it.channel })); } catch (e) { return false; }
    }

    // ---------- Befehl ----------
    async function command(it, subName) {
        const gid = it.guild_id, uid = uidOf(it);
        if (!gid || !uid) return { data: eph('Dieser Befehl geht nur auf Servern.') };
        if (subName === 'loeschen') return { data: eph('Deine gespeicherten Daten auf **diesem Server** löschen? Das lässt sich nicht rückgängig machen.\nVerwarnungen bis zum Verfall, Banne bis zur Aufhebung und offene Tickets bleiben. Nachrichten in Discord löscht der Bot nicht.\n' + NEUTRAL,
            { components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Ja, löschen', custom_id: 'pv:del:' + uid }, { type: 2, style: 2, label: 'Abbrechen', custom_id: 'pv:no:' + uid }] }] }) };
        const d = store.get(gid);
        const data = userData(d, uid, { full: await gateOpen(it, d) }), keys = Object.keys(data);
        const head = keys.length ? 'Zu dir ist auf diesem Server gespeichert: ' + keys.map(k => LABEL[k] || k).join(', ') + '. Alles steht in der Datei.' : 'In dieser Übersicht gibt es keine Einträge zu dir.';
        const text = head + '\nVerwarnungen verfallen nach ' + warnMonths(d.cfg) + ' Monaten; verlässt du den Server, werden deine Daten nach ' + leftDays(d.cfg) + ' Tagen entfernt. Löschen: `/meine-daten loeschen`.\n' + NEUTRAL;
        const file = { hinweis: 'Daten von GhostBot zu dir auf diesem Discord-Server. ' + NEUTRAL, server: d.meta.name || gid, deine_id: uid, erstellt: new Date(now() || Date.now()).toISOString(), daten: data };
        return { data: eph(text), files: keys.length ? [{ name: 'meine-daten.json', type: 'application/json', data: Buffer.from(JSON.stringify(file, null, 2)) }] : [] };
    }
    async function onComponent(it) {
        const m = /^pv:(del|no):(\w+)$/.exec(String(it.data.custom_id || '')), uid = uidOf(it), gid = it.guild_id;
        if (!m || !gid || !uid || m[2] !== uid) return { type: 4, data: eph('Das ist nicht deine Rückfrage.') };
        if (m[1] === 'no') return { type: 7, data: { content: 'Abgebrochen – nichts gelöscht.', components: [] } };
        if (now() === null) return { type: 7, data: { content: NO_TIME, components: [] } };
        const full = await gateOpen(it, store.get(gid)), r = eraseMember(gid, uid, 'self');
        const gone = Object.assign({}, r.removed, full ? r.hidden.removed : {}), keep = r.kept.concat(full ? r.hidden.kept : []);
        const done = Object.entries(gone).map(([k, v]) => k + ' (' + v + ')').join(', ');
        return { type: 7, data: { content: (done ? 'Gelöscht: ' + done + '.' : 'Löschung ausgeführt.') + (keep.length ? '\nErhalten bleibt:\n• ' + keep.join('\n• ') : '') + '\n' + NEUTRAL, components: [], allowed_mentions: { parse: [] } } };
    }

    // ---------- Austritt und Rückkehr ----------
    function onMemberRemove(ev) {
        const gid = ev.guild_id, uid = String(ev.user && ev.user.id || '');
        if (!gid || !uid) return;
        const d = store.get(gid);
        const t = now();
        if (t === null || !userIds(d).has(uid)) return;   // ohne gesicherte Zeit holt es der tägliche Abgleich nach
        (d.left = d.left || {})[uid] = t; save(gid);
    }
    function onMemberAdd(mb) {
        const gid = mb.guild_id, uid = String(mb.user && mb.user.id || '');
        const d = gid && store.get(gid);
        if (d && has(d.left, uid)) { delete d.left[uid]; save(gid); }
    }

    /**
     * Verpasste Austritte (Bot war aus, Intent fehlte, Daten von früher): je Server höchstens 1× täglich die Mitgliederliste in
     * 1000er-Seiten. Nur eine vollständig gelesene Liste merkt jemanden vor – gelöscht wird erst nach der Einzelprüfung.
     */
    async function reconcile(gid, d, t) {
        if (d.meta.left || !d.meta.name || t - (d.meta.recon_at || 0) < RECON_MS) return false;
        const ids = new Set([...userIds(d), ...Object.keys(d.left || {})].filter(x => /^\d{15,22}$/.test(x)));
        d.meta.recon_at = t;
        if (!ids.size) return true;
        const present = new Set();
        let after = '0', complete = false;
        try {
            for (let p = 0; p < MAX_PAGES && !complete; p++) {
                const page = await rest('GET', '/guilds/' + gid + '/members?limit=' + PAGE + '&after=' + after);
                if (!Array.isArray(page)) break;
                for (const m of page) present.add(String(m && m.user && m.user.id));
                complete = page.length < PAGE;
                if (page.length) after = String(page[page.length - 1].user.id);
            }
        } catch (e) {
            if (e && e.status === 403) return soloReconcile(gid, d, t, [...ids]);   // Mitglieder-Intent fehlt
            if (e && e.status === 429) d.meta.recon_at = t - RECON_MS + Math.max(60, Number(e.retryAfter) || 60) * 1000;
            log('Datenschutz-Abgleich:', gid, e.message); return true;
        }
        for (const uid of ids) {
            if (present.has(uid)) { if (d.left) delete d.left[uid]; }
            else if (complete && present.size && !has(d.left, uid)) (d.left = d.left || {})[uid] = t;
        }
        return true;
    }

    /** Ersatz ohne Mitgliederliste: stündlich eine kleine Portion einzeln fragen; vormerken nur bei „Unknown Member“ */
    async function soloReconcile(gid, d, t, ids) {
        const list = ids.filter(x => !has(d.left, x)).sort(), from = String(d.meta.recon_pos || '');
        const part = list.filter(x => x > from).slice(0, SOLO_CHECKS);
        let done = true;
        d.meta.recon_at = t - RECON_MS + RETRY_MS;
        for (const uid of part) {
            try { await rest('GET', '/guilds/' + gid + '/members/' + uid); } catch (e) {
                if (e && e.status === 404 && e.code === UNKNOWN_MEMBER) (d.left = d.left || {})[uid] = t;
                else if (!e || e.status !== 404) { done = false; break; }   // Bremse oder Störung: später an derselben Stelle weiter
            }
            d.meta.recon_pos = uid;
        }
        if (done && part.length < SOLO_CHECKS) { d.meta.recon_pos = ''; d.meta.recon_at = t; }   // einmal durch: morgen wieder
        return true;
    }
    /** Bot vom Server entfernt: nach GUILD_DAYS alles zu diesem Server löschen – erst, wenn Discord direkt davor bestätigt, dass er nicht mehr dort ist. true = gelöscht */
    async function removeGuild(gid, d, t) {
        if (!d.meta.left) return false;
        if (!d.meta.left_at) { d.meta.left_at = t; save(gid); return false; }
        if (t - d.meta.left_at < GUILD_DAYS * DAY) return false;
        if (t - (tried.get(gid) || 0) < RETRY_MS) return false;
        tried.set(gid, t);
        try {
            const g = await rest('GET', '/guilds/' + gid);
            if (g && String(g.id) === String(gid)) { d.meta.left = false; delete d.meta.left_at; save(gid); }   // wieder eingeladen, während der Bot aus war
            return false;
        } catch (e) {
            const weg = e && ((e.status === 404 && e.code === UNKNOWN_GUILD) || (e.status === 403 && e.code === MISSING_ACCESS));
            if (!weg || !d.meta.left) return false;   // Störung, Bremse oder inzwischen zurückgekehrt: nichts löschen
        }
        tried.delete(gid); store.remove(gid); log('Datenschutz-Fristen: Daten eines Servers entfernt, auf dem GhostBot seit ' + GUILD_DAYS + ' Tagen nicht mehr ist.');
        return true;
    }

    /** fällige Ausgetretene: unmittelbar vor dem Löschen bei Discord nachfragen; nur „Unknown Member“ löscht */
    async function removeDue(gid, d, t) {
        if (d.meta.left || t < (d.meta.left_from || 0)) return false;
        const limit = leftDays(d.cfg) * DAY;
        let checks = 0, changed = false, erased = false;
        for (const [uid, at] of Object.entries(d.left || {})) {
            if (t - at < limit || t - (tried.get(gid + ':' + uid) || 0) < RETRY_MS) continue;
            if (++checks > CHECKS_PER_TICK) break;
            try {
                const m = await rest('GET', '/guilds/' + gid + '/members/' + uid);
                if (!m || typeof m !== 'object') { tried.set(gid + ':' + uid, t); continue; }
                if (has(d.left, uid)) { delete d.left[uid]; changed = true; }
            } catch (e) {
                if (!e || e.status !== 404 || e.code !== UNKNOWN_MEMBER) { tried.set(gid + ':' + uid, t); if (e && e.status === 429) break; continue; }
                if (!has(d.left, uid)) continue;   // inzwischen zurückgekehrt
                erase(d, uid, 'left', t); delete d.left[uid]; changed = erased = true;
            }
        }
        if (erased) await boardChanged(gid);
        return changed;
    }

    /** einmalige Meldung im Mod-Kanal, solange die Schonfrist läuft */
    async function notice(gid, d, t) {
        const c = d.cfg.modlog_channel;
        if (d.meta.left || !c || d.meta.warn_noticed || !(d.meta.warn_from > t)) return false;
        const n = countExpired(d, t);
        if (!n) return false;
        await rest('POST', '/channels/' + c + '/messages', { embeds: [{ title: '🗓 Verwarnungen verfallen', color: 0xf3c262,
            description: 'Verwarnungen verfallen jetzt nach ' + warnMonths(d.cfg) + ' Monaten. Ab <t:' + Math.floor(d.meta.warn_from / 1000) + ':D> werden ' + n + ' ältere Verwarnung(en) gelöscht. Die Frist stellt ihr im Dashboard unter Moderation ein.' }], allowed_mentions: { parse: [] } });
        d.meta.warn_noticed = true;
        return true;
    }

    async function tickGuild(gid, t) {
        const d = store.get(gid);
        if (await removeGuild(gid, d, t)) return;
        let changed = !!pruneWarns(d, t);
        if (await notice(gid, d, t).catch(e => { log('Datenschutz-Hinweis:', e.message); return false; })) changed = true;
        if (d.wsite && Array.isArray(d.wsite.log)) {   // alte Einträge ohne ID lassen sich niemandem zuordnen
            const n = d.wsite.log.length;
            d.wsite.log = d.wsite.log.filter(l => l.uid || (l.at || 0) >= t - OLD_LOG_DAYS * DAY);
            if (n !== d.wsite.log.length) changed = true;
        }
        if (d.adult && Array.isArray(d.adult.audit)) {
            const n = d.adult.audit.length, cut = monthsBefore(t, AUDIT_MONTHS);
            d.adult.audit = d.adult.audit.filter(x => (x.at || 0) >= cut);
            if (n !== d.adult.audit.length) changed = true;
        }
        if (await reconcile(gid, d, t)) changed = true;
        if (await removeDue(gid, d, t)) changed = true;
        if (changed) save(gid);
    }
    async function tick(t = now()) {
        if (t === null) { log('Datenschutz-Fristen: noch keine gesicherte Uhrzeit – nichts gelöscht.'); return; }
        if (store.cleanBroken) store.cleanBroken(t, BROKEN_DAYS);
        for (const gid of store.guilds()) await tickGuild(gid, t).catch(e => log('Datenschutz-Fristen:', gid, e.message));
    }
    /** Stand für das Dashboard: laufende Schonfrist */
    function grace(gid, t = now()) {
        if (t === null) return null;
        const d = store.get(gid);
        if (ensureGrace(d, t)) save(gid);
        const count = d.meta.warn_from > t ? countExpired(d, t) : 0;
        return count ? { from: d.meta.warn_from, count } : null;
    }

    return { COMMANDS, command, onComponent, onMemberAdd, onMemberRemove, tick, eraseMember, grace, changeRetention: (gid, p) => { const t = now(); if (t === null) throw new Error(NO_TIME); changeRetention(store.get(gid), p, t); } };
}

module.exports = { create, COMMANDS, NEUTRAL, erase, userData, userIds, pruneWarns, monthsBefore, leftDays, warnMonths, changeRetention, LEFT_DAYS, WARN_MONTHS };
