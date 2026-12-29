'use strict';
/*
 * GhostNode-Bot – 🔞 Bereich (2.8). Details stehen nur in CHANGELOG-NSFW.md, im README steht „🔞 ***“.
 *
 * Ein Tor für ALLES 18+ im Bot (auch die Bild-Quellen und Auto-Posts aus website.js):
 *  1. Webseite: der NSFW-Not-Aus („Panik“) der GhostNode-Webseite ist nicht gesetzt (nachgefragt über botapi.php,
 *     2 min zwischengespeichert; Webseite nicht erreichbar ⇒ gilt als AUS – im Zweifel nichts 18+)
 *  2. Server: 18+ ist auf diesem Server eingeschaltet (Standard: aus; „Alles 18+ aus“ im Dashboard schaltet sofort ab)
 *  3. Kanal: Discord markiert den Kanal als altersbeschränkt (nsfw = true; Threads erben vom Elternkanal)
 *  4. Mitglied: das verknüpfte GhostNode-Konto ist „Verified 18+“ mit eingeschaltetem NSFW (Webseite prüft, 10 min
 *     zwischengespeichert) – nie eine Selbstauskunft; Ampel „rot“ oder ein Safeword pausieren alles für dieses Mitglied.
 *     9.4: Quelle ist NUR der auf der Webseite gespeicherte Verified-18+-Status (siteapi „verify18“, signiert). Gesetzt wird er
 *     ausschließlich auf dem eigenen Profil der Person auf der GhostNode-Webseite; der Bot nimmt nie eine Altersangabe an.
 * Einstellen dürfen nur Personen, deren Webseiten-Konto Verified 18+ ist UND das NSFW-Recht hat (Ticket-Recht „nsfw18“,
 * bei jeder Änderung live bei der Webseite nachgefragt). Abschalten (Not-Aus, Aufräumen) darf jede Person mit „Server verwalten“.
 * core = { rest, log, store, site, botId(), helpers (aus server.js) }
 */
const { createRoleGuard } = require('./rolesafe');
const COLOR = 0xed4245;
const ID = /^\d{15,22}$/;
const THREADS = [10, 11, 12];
const LIGHTS = { gruen: ['🟢', 'Grün – gern'], gelb: ['🟡', 'Gelb – erst fragen'], rot: ['🔴', 'Rot – gerade nicht'] };
const VERIFY_MS = 10 * 60000, STATE_MS = 2 * 60000, RECHECK_MS = 30 * 60000;
const O = { SUB: 1, STR: 3, INT: 4, BOOL: 5, USER: 6, CHANNEL: 7, ROLE: 8 };
const opt = (type, name, description, required = false, extra = {}) => Object.assign({ type, name, description, required }, extra);
const sub = (name, description, options = []) => ({ type: O.SUB, name, description, options });

const COMMANDS = [
    { name: 'verifizieren', description: '🔞 18+-Rolle über dein verifiziertes GhostNode-Konto holen (Verified 18+)' },
    { name: 'ampel', description: '🔞 Deine Ampel: grün, gelb oder rot', nsfw: true, options: [opt(O.STR, 'farbe', 'Farbe', true, { choices: [{ name: '🟢 grün', value: 'gruen' }, { name: '🟡 gelb', value: 'gelb' }, { name: '🔴 rot', value: 'rot' }, { name: 'aus (nicht anzeigen)', value: 'aus' }] })] },
    { name: 'safeword', description: 'Safeword – sofort Pause, das Team wird still benachrichtigt', options: [opt(O.STR, 'hinweis', 'Optional, nur für das Team sichtbar', false, { max_length: 300 })] },
    { name: 'grenzen', description: '🔞 Deine Grenzen-Karte (nur du kannst sie ändern)', options: [
        sub('anzeigen', 'Karte ansehen', [opt(O.USER, 'nutzer', 'Wessen Karte? (leer = deine)'), opt(O.BOOL, 'oeffentlich', 'Im altersbeschränkten Kanal für alle zeigen')]),
        sub('setzen', 'Karte schreiben', [opt(O.STR, 'text', 'Grenzen und Vorlieben (max. 1000 Zeichen)', true, { max_length: 1000 })]),
        sub('loeschen', 'Karte löschen')] },
    { name: '18plus-ping', description: '🔞 Ping-Rolle für 18+-Ankündigungen an/aus', nsfw: true, options: [opt(O.ROLE, 'rolle', 'Ping-Rolle', true)] },
    { name: 'ghoststrip', description: '🔞 GhostStrip: freigegebene Beiträge (nur für dich sichtbar)', nsfw: true, options: [opt(O.INT, 'anzahl', 'Wie viele (1–5)', false, { min_value: 1, max_value: 5 })] },
];
const EPH = new Set(['verifizieren', 'safeword', 'grenzen', '18plus-ping', 'ampel']);

const DEF = () => ({ on: false, role: '', board: '', board_msg: '', modch: '', care_role: '', safe_min: 60, pings: [], lights: {}, safe: {}, cards: {}, granted: {}, posts: [], audit: [], events: {}, checked: 0, strip_preview: false, pinged: {}, retry: {}, grantedRoles: {}, pingScanDone: false });
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
/** Antwort/Nachricht mit Prüfung „direkt vor dem Senden“ (bot.js ruft still() vor jedem Versuch auf) */
const gated = (o, still) => Object.defineProperty(o, 'still', { value: still, configurable: true });
/** Ampel-Farbe aus freiem Text (Telegram): „rot“, „red“, „stop“, „stopp“ als eigenes Wort oder 🔴 🛑 ⛔ 🟥 irgendwo → rot; gelb, aus, gruen
 * nur allein (am Ende nur „.“ und „!“ – „aus?“ oder „gruen ❌“ lockert nichts); sonst '' */
function tgLight(arg) {
    const s = String(arg || '').toLowerCase().replace(/grün/g, 'gruen').trim();
    if (/🔴|🛑|⛔|🟥|(?<![\p{L}\p{N}])(?:rot|red|stopp?)(?![\p{L}\p{N}])/u.test(s)) return 'rot';
    if (s.length > 60) return '';
    const one = s.replace(/[.!\s]+$/u, '');
    return ['gelb', 'aus', 'gruen'].includes(one) ? one : '';
}

function create(core) {
    const { rest, log, store } = core;
    const site = () => core.site || null;
    const guard = core.roleGuard || createRoleGuard({ rest, log, botId: core.botId });
    const now = () => Date.now();
    // immer dasselbe Objekt: eine neue Kopie je Aufruf verlor, was nach einer Abfrage in die alte geschrieben wurde
    // falscher Typ (kaputte oder alte Datei) → Standardwert, im Zweifel aus
    const cfg = gid => {
        const d = store.get(gid), a = isObj(d.adult) ? d.adult : (d.adult = {});
        for (const [k, v] of Object.entries(DEF())) if (Array.isArray(v) ? !Array.isArray(a[k]) : isObj(v) ? !isObj(a[k]) : typeof a[k] !== typeof v) a[k] = v;
        return a;
    };
    const vcache = new Map(), chcache = new Map();
    let looked = 0; const vdone = new Map();   // je Person die neueste schon eingetroffene Abfrage: eine spätere alte Antwort zählt nicht
    const stripApi = () => core.strip || null;   // 🔞 *** geschlossene Schnittstelle der Webseite (siteapi.js createStripApi, Schlüssel GN_STRIP_KEY)
    /**
     * Review 2026-12-13: gezeigte /ghoststrip-Antworten (nur für die Person sichtbar) – solange Discord den Interaktions-Token annimmt (15 min), nimmt
     * der Bot sie bei Not-Aus (Webseite/Dashboard), 18+ auf dem Server aus, Ampel rot und Safeword zurück (DELETE @original). Nur im Speicher.
     */
    const STRIP_RECALL_MS = 14 * 60000, stripShown = [];
    async function stripRecall(match) {
        const app = typeof core.appId === 'function' ? String(core.appId() || '') : '';
        const keep = [], drop = [];
        for (const m of stripShown) (now() - m.at < STRIP_RECALL_MS && !match(m) ? keep : drop).push(m);
        stripShown.splice(0, stripShown.length, ...keep);
        let n = 0;
        for (const m of drop) {
            if (now() - m.at >= STRIP_RECALL_MS || !app) continue;
            try { await rest('DELETE', '/webhooks/' + app + '/' + m.token + '/messages/@original'); n++; } catch (e) { /* schon weg oder Token abgelaufen */ }
        }
        return n;
    }
    let state = { at: 0, on: false, why: 'noch nicht geprüft' };

    // ---------- Wer gewartet hat, prüft neu ----------
    // Jede Änderung (Ampel, Safeword, Entzug, Not-Aus) zählt hoch; ein Ergebnis, das auf eine Abfrage gewartet hat, gilt nur bei unverändertem Zähler.
    let panics = 0, asked = 0, applied = 0;
    const srvStops = new Map(), changes = new Map(), stops = new Map();   // je Server bzw. je Person ('d:'+Discord-ID, 't:'+Telegram-ID)
    const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    const mark = (who, stop) => { bump(changes, who); if (stop) bump(stops, who); };
    /** merkt den Stand: changed() = seither etwas angefasst, stopped() = seither rot, Safeword, Entzug oder Not-Aus */
    function watch(gid, who) {
        const read = m => panics + ':' + (srvStops.get(String(gid || '')) || 0) + ':' + (m.get(who) || 0);
        const c = read(changes), s = read(stops);
        return { changed: () => read(changes) !== c, stopped: () => read(stops) !== s };
    }
    const open = gid => !state.on ? '🔞 ' + state.why : gid && !cfg(gid).on ? '🔞 18+-Funktionen sind auf diesem Server aus.' : '';
    const HALTED = '⏸ Inzwischen angehalten (Ampel, Safeword oder 18+ aus) – nichts gesendet.';
    /** Für „direkt vor dem Senden“: vor der ersten Abfrage anlegen, danach Aufruf → '' oder Grund (ohne Warten) */
    function sendGate(gid, uid) {
        const w = watch(gid, 'd:' + uid);
        return () => open(gid) || (uid && paused(cfg(gid), String(uid)) ? '⏸ ' + paused(cfg(gid), String(uid)) : '') || (w.stopped() ? HALTED : '');
    }

    // ---------- Webseite: Not-Aus und Verified 18+ ----------
    async function siteState(fresh) {
        if (!fresh && now() - state.at < STATE_MS) return state;
        const s = site();
        if (!s) { state = { at: now(), on: false, why: 'Keine Verbindung zur GhostNode-Webseite eingerichtet (BOT_SSO_SECRET).' }; return state; }
        const n = ++asked;
        let next;
        try { const r = await s.call('nsfw_state', {}); next = { at: now(), on: !!(r && r.on), why: r && r.on ? '' : '18+ ist auf der GhostNode-Webseite abgeschaltet (Not-Aus).' }; }
        catch (e) { next = { at: now(), on: false, why: 'GhostNode-Webseite nicht erreichbar – 18+ bleibt solange aus.' }; }
        if (n > applied) { applied = n; state = next; }   // eine ältere, späte Antwort überschreibt weder Not-Aus noch Neueres
        return state;
    }
    /** Sofort-Abschaltung von der Webseite (siteapi „nsfw_off“) */
    async function sitePanic(why) { panics++; applied = ++asked; state = { at: now(), on: false, why: why || '18+ ist auf der GhostNode-Webseite abgeschaltet (Not-Aus).' }; tgvcache.clear();
        let n = 0;
        // Telegram gleichzeitig: ein hängender Discord-Server verzögert es nicht (und umgekehrt)
        const tg = tgRemoveAll('Not-Aus der Webseite').catch(e => log('Telegram 18+: Entfernen beim Not-Aus:', e.message));
        for (const g of store.guilds()) n += await stripSafe(g, 'known');
        for (const g of store.guilds()) n += await stripSafe(g, 'rest');   // die langsame Listen-Suche erst, wenn überall alles Bekannte weg ist
        await tg;
        return n;
    }
    const stripSafe = (g, part) => stripAll(g, 'Not-Aus der Webseite', undefined, part).catch(e => { log('18+ Not-Aus:', g, e.message); return 0; });
    async function verified(uid, fresh) {
        uid = String(uid || '');
        if (!ID.test(uid)) return false;
        const c = vcache.get(uid);
        if (!fresh && c && now() - c.at < VERIFY_MS) return c.ok;
        const s = site();
        let ok = false;
        const p = panics, seq = ++looked;
        if (s) { try { const r = await s.call('verify18', { ids: [uid] }); ok = !!(r && Array.isArray(r.verified) && r.verified.some(x => String(x) === uid)); } catch (e) { ok = false; } }
        if (seq < (vdone.get(uid) || 0)) return !!(vcache.get(uid) || {}).ok;
        vdone.set(uid, seq);
        if (p === panics) vcache.set(uid, { at: now(), ok });
        return ok;
    }
    async function channelNsfw(cid, hint) {
        if (hint && hint.id === cid && typeof hint.nsfw === 'boolean' && !THREADS.includes(hint.type)) return hint.nsfw;
        const c = chcache.get(cid);
        if (c && now() - c.at < 60000) return c.ok;
        let ok = false;
        try {
            let ch = await rest('GET', '/channels/' + cid);
            if (ch && THREADS.includes(ch.type) && ch.parent_id) ch = await rest('GET', '/channels/' + ch.parent_id);
            ok = !!(ch && ch.nsfw);
        } catch (e) { ok = false; }
        chcache.set(cid, { at: now(), ok });
        return ok;
    }
    const paused = (a, uid, noRot) => (!noRot && a.lights[uid] === 'rot' ? 'Deine Ampel steht auf rot – 18+-Funktionen sind für dich pausiert.' : (a.safe[uid] || 0) > now() ? 'Nach deinem Safeword sind 18+-Funktionen für dich bis <t:' + Math.floor(a.safe[uid] / 1000) + ':t> pausiert.' : '');
    /**
     * Das eine Tor. Rückgabe '' = erlaubt, sonst ein deutscher Grund.
     * o.channel (Kanal-ID, optional), o.chHint (Kanalobjekt aus der Interaktion), o.user (Discord-ID, optional)
     */
    async function check(gid, o = {}) {
        const w = watch(gid, 'd:' + String(o.user || ''));
        const st = await siteState();
        if (!st.on) return '🔞 ' + st.why;
        const a = cfg(gid);
        if (!a.on) return '🔞 18+-Funktionen sind auf diesem Server aus (Standard). Einschalten im Dashboard, Reiter „🔞 18+“.';
        if (o.channel && !(await channelNsfw(String(o.channel), o.chHint))) return '🔞 Das geht nur in **altersbeschränkten Kanälen** (Kanal bearbeiten → „Altersbeschränkter Kanal“).';
        if (o.user) {
            const p = paused(a, String(o.user), o.ignoreRot); if (p) return '⏸ ' + p;
            if (!(await verified(o.user))) return '🔞 Dafür brauchst du ein verknüpftes GhostNode-Konto mit **Verified 18+** und eingeschaltetem NSFW. Danach `/verifizieren`.';
        }
        // während der Abfragen kann sich alles geändert haben
        const late = open(gid); if (late) return late;
        if (o.user) { const p = paused(a, String(o.user), o.ignoreRot); if (p) return '⏸ ' + p; }
        return w.stopped() ? HALTED : '';
    }
    function audit(gid, by, what) {
        const a = cfg(gid); a.audit.unshift({ at: require('./zeit').stamp(), by: String(by || '').slice(0, 80), what: String(what).slice(0, 200) }); a.audit = a.audit.slice(0, 200); store.save(gid);
    }
    /** gepostete 18+-Nachrichten merken (für „Aufräumen“) */
    function remember(gid, channel, message) { if (!message) return; const a = cfg(gid); a.posts.unshift({ c: String(channel), m: String(message), at: now() }); a.posts = a.posts.slice(0, 500); store.save(gid); }

    // ---------- Rolle ----------
    /* Rollen: erst merken, dann vergeben; den Merkeintrag erst löschen, wenn die Rolle wirklich weg ist (oder es sie bzw. die Person nicht
     * mehr gibt). Sonst versucht es der Takt wieder, mit wachsendem Abstand (a.retry). a.pinged merkt die selbst genommenen Ping-Rollen. */
    const missing = e => !!e && (e.status === 404 || /HTTP 404|Unknown (Member|Role|Guild)/.test(String(e.message)));
    const refused = e => !!e && e.status >= 400 && e.status < 500;   // sicher nicht vergeben
    const roleRoute = (gid, uid, r) => '/guilds/' + gid + '/members/' + uid + '/roles/' + r;
    async function unrole(gid, uid, r, hdr) {
        try { await rest('DELETE', roleRoute(gid, uid, r), undefined, 0, hdr); return true; }
        catch (e) { if (missing(e)) return true; log('18+-Rolle:', e.message); return false; }
    }
    /** nach einem Entzug: alles weg → nichts offen; sonst nächsten Versuch merken (1, 2, 4 … höchstens 60 Minuten) */
    function settle(gid, uid, why, ok, role) {
        const a = cfg(gid);
        if (ok) delete a.retry[uid];
        else { const n = ((a.retry[uid] || {}).n || 0) + 1; a.retry[uid] = { n, next: now() + Math.min(60, 2 ** (n - 1)) * 60000, why: String(why).slice(0, 100), role: !!role }; }
        store.save(gid);
    }
    /** die Rolle ist wieder gewollt: kein offener Entzug der 18+-Rolle mehr */
    const wanted = (a, uid) => { if (a.retry[uid]) { if (a.pinged[uid]) a.retry[uid].role = false; else delete a.retry[uid]; } };
    function pingNoted(a, uid, r, on) {
        const l = (Array.isArray(a.pinged[uid]) ? a.pinged[uid] : []).filter(x => x !== r);
        if (on) l.push(r);
        if (l.length) a.pinged[uid] = l; else delete a.pinged[uid];
    }
    /* Je Person nacheinander (Vergabe, Entzug, Ping-Rollen), damit ein Entzug nie eine gleichzeitige Vergabe „vergisst“. Die Sperrmarke (Not-Aus,
     * Entzug, Safeword) wird sofort gesetzt, erst dann eingereiht. Hängt ein Aufruf, wartet die Reihe höchstens LINE_MS auf ihn.
     * Die …0-Funktionen laufen schon in der Reihe und reihen sich nie erneut ein. */
    const line = new Map(), LINE_MS = core.lineMs || 20000;
    // zählt jede neue Vergabe: ein Entzug, der erst nach der Zeitgrenze zu Ende kommt, vergisst eine neuere Vergabe nicht
    const given = new Map(), renewed = (gid, uid) => bump(given, gid + '|' + uid), gen = (gid, uid) => given.get(gid + '|' + uid) || 0;
    function serial(gid, uid, fn) {
        const k = gid + '|' + uid, before = line.get(k) || Promise.resolve();
        let release;
        const mine = new Promise(r => { release = r; });
        line.set(k, mine);
        return before.then(() => {
            const limit = setTimeout(release, LINE_MS);
            return Promise.resolve().then(fn).finally(() => { clearTimeout(limit); release(); if (line.get(k) === mine) line.delete(k); });
        });
    }
    const grant = (gid, uid, why, w) => serial(gid, uid, () => (w && w.stopped() ? 'halt' : grant0(gid, uid, why, w)));
    /** → true, wenn alles entfernt ist */
    const revoke = (gid, uid, why) => { mark('d:' + uid, true); return serial(gid, uid, () => revoke0(gid, uid, why)); };
    const dropPings = (gid, uid) => serial(gid, uid, () => dropPings0(gid, uid));
    /** vor dem ersten DELETE (und vor jedem Warten) merken, welche Ping-Rollen weg müssen – nach einem Neustart holt der Takt es nach */
    function pingsPending(gid, uid) {
        const a = cfg(gid);
        for (const r of a.pings) pingNoted(a, uid, r, true);
        if (a.pinged[uid] && !a.retry[uid]) a.retry[uid] = { n: 0, next: now() + 60000, why: 'Pause', role: false };
    }
    /** alle Rollen, die der Bot dieser Person als 18+-Rolle gegeben hat (alte Einträge ohne ID: die eingestellte) */
    const rolesOf = (a, uid) => (Array.isArray(a.grantedRoles[uid]) && a.grantedRoles[uid].length ? a.grantedRoles[uid] : a.role ? [a.role] : []);
    const noteRole = (a, uid) => { if (a.role) a.grantedRoles[uid] = [...new Set([...(Array.isArray(a.grantedRoles[uid]) ? a.grantedRoles[uid] : []), a.role])]; };
    /* Vergabe ohne Antwort: hängt der Aufruf länger als LINE_MS oder endet er unklar und gilt inzwischen eine Sperre, kann die Rolle trotzdem
     * angekommen sein – obwohl ein Entzug den Vermerk schon gelöscht hat. Dann undo (Vermerk zurück + entziehen), in der Reihe der Person.
     * Eine spätere neue Vergabe derselben Rolle (nach der Sperre erlaubt) wird davon nicht angefasst. */
    const puts = new Map();
    async function watchedPut(gid, uid, what, w, put, undo) {
        const k = gid + '|' + uid + '|' + what; bump(puts, k);
        const mine = puts.get(k);
        const halt = () => { if (w && w.stopped() && puts.get(k) === mine) serial(gid, uid, undo).catch(e => log('18+-Rolle:', e.message)); };
        const late = setTimeout(halt, LINE_MS);
        try { await put(); }
        catch (e) { if (!refused(e)) halt(); throw e; }
        finally { clearTimeout(late); }
    }
    async function grant0(gid, uid, why, w) {
        const a = cfg(gid); if (!a.role) return false;
        const role = a.role;
        const no = await guard.canApply(gid, role, store);   // 9.4: auch beim Vergeben prüfen
        if (w && w.stopped()) return 'halt';
        if (no) { audit(gid, 'Bot', '18+-Rolle NICHT vergeben an ' + uid + ': ' + no); return false; }
        const had = a.granted[uid];
        renewed(gid, uid);
        const mine = gen(gid, uid);
        a.granted[uid] = had || now(); a.grantedRoles[uid] = [...new Set([...(had ? rolesOf(a, uid) : []), role])]; wanted(a, uid); store.save(gid);
        const noteAgain = () => { a.granted[uid] = a.granted[uid] || now(); a.grantedRoles[uid] = [...new Set([...(a.grantedRoles[uid] || []), role])]; };
        try {
            await watchedPut(gid, uid, 'role', w, () => rest('PUT', roleRoute(gid, uid, role), undefined, 0, { 'X-Audit-Log-Reason': encodeURIComponent('Verified 18+ (' + why + ')') }),
                () => { noteAgain(); store.save(gid); return revoke0(gid, uid, 'Vergabe ohne Antwort, inzwischen angehalten'); });
        }
        // eine inzwischen neuere Vergabe (nach der Zeitgrenze) braucht den Vermerk: dann nicht löschen
        catch (e) { if (had === undefined && refused(e) && gen(gid, uid) === mine) { delete a.granted[uid]; delete a.grantedRoles[uid]; store.save(gid); } throw e; }
        audit(gid, 'Bot', '18+-Rolle vergeben an ' + uid + ' (' + why + ')');
        if (w && w.stopped()) {
            noteAgain();
            await revoke0(gid, uid, 'während der Vergabe angehalten'); return 'halt';
        }
        return true;
    }
    async function revoke0(gid, uid, why) {
        const a = cfg(gid), first = !(a.retry[uid] && a.retry[uid].n), mine = gen(gid, uid);
        const left = [];
        if (a.granted[uid] !== undefined) for (const r of rolesOf(a, uid)) if (!(await unrole(gid, uid, r, { 'X-Audit-Log-Reason': encodeURIComponent('18+ entzogen (' + why + ')') }))) left.push(r);
        const roleOk = !left.length;
        const pingsOk = await removePings(gid, uid);
        if (gen(gid, uid) !== mine) return false;   // inzwischen neu vergeben: gemerkt lassen
        if (roleOk) { delete a.granted[uid]; delete a.grantedRoles[uid]; } else a.grantedRoles[uid] = left;
        settle(gid, uid, why, roleOk && pingsOk, !roleOk);
        // im Protokoll nur der erste Fehlversuch und der Erfolg
        if (roleOk && pingsOk) audit(gid, 'Bot', '18+-Rolle entzogen bei ' + uid + ' (' + why + ')');
        else if (first) audit(gid, 'Bot', '18+-Rolle noch NICHT entzogen (neuer Versuch folgt) bei ' + uid + ' (' + why + ')');
        return roleOk && pingsOk;
    }
    /* Merker pingScanDone ersetzt „pingsScanned“ aus 2.25.1 (dort auch nach fehlgeschlagener Suche gesetzt) – so wird einmal neu gesucht. */
    /** Einmal nach dem Update bzw. nach geänderten Ping-Rollen: wer eine eingestellte 18+-Ping-Rolle schon trägt, wird mit erfasst (sonst
     * bliebe sie beim Not-Aus). Erledigt ist das nur bei Erfolg oder 403 (Liste nicht erlaubt); sonst neuer Versuch, im Takt mit Abstand. */
    const scanFail = new Map();
    async function scanPings(gid, t) {
        const a = cfg(gid);
        if (a.pingScanDone || !a.pings.length) return;
        const f = scanFail.get(gid);
        if (t !== undefined && f && f.next > t) return;
        const wanted18 = a.pings.join();
        const done = () => { scanFail.delete(gid); if (a.pings.join() === wanted18) a.pingScanDone = true; };
        try {
            let after = '0';
            for (let page = 0; page < 50; page++) {
                const l = await rest('GET', '/guilds/' + gid + '/members?limit=1000&after=' + after);
                if (!Array.isArray(l)) throw new Error('keine Liste');
                for (const m of l) {
                    const uid = String((m && m.user && m.user.id) || '');
                    if (uid) for (const r of (m.roles || []).map(String)) if (a.pings.includes(r)) pingNoted(a, uid, r, true);
                }
                if (l.length < 1000) break;
                after = String(l[l.length - 1].user.id);
            }
            done();
        } catch (e) {
            const forbidden = e.status === 403, n = ((scanFail.get(gid) || {}).n || 0) + 1;
            if (forbidden || n === 1) audit(gid, 'Bot', 'Mitgliederliste nicht lesbar – schon vorhandene 18+-Ping-Rollen bitte von Hand prüfen');
            if (forbidden) done(); else scanFail.set(gid, { n, next: now() + Math.min(60, 2 ** (n - 1)) * 60000 });
            log('18+-Ping-Rollen:', e.message);
        }
        store.save(gid);
    }
    /** alle vom Bot vergebenen 18+-Rollen entfernen (Not-Aus / Server aus); mit t (Takt) nur, was fällig ist */
    const stripping = new Map();   // je Server nur ein Durchlauf zugleich
    function stripAll(gid, why, t, part) {
        if (t !== undefined && stripping.has(gid)) return stripping.get(gid);   // der Takt wartet auf den laufenden
        const p = stripRun(gid, why, t, part).finally(() => { if (stripping.get(gid) === p) stripping.delete(gid); });
        stripping.set(gid, p); return p;
    }
    /** part 'known': nur Bekanntes entziehen; 'rest': nur die Suche und was sie neu findet; ohne: beides */
    async function stripRun(gid, why, t, part) {
        await stripRecall(m => m.gid === String(gid)).catch(() => {});   // 🔞 *** gezeigte Antworten zurücknehmen
        const a = cfg(gid), seen = new Set(part === 'rest' ? [...Object.keys(cfg(gid).granted), ...Object.keys(cfg(gid).pinged)] : []);
        let n = 0;
        const run = async () => {
            const ids = [...new Set([...Object.keys(a.granted), ...Object.keys(a.pinged)])].filter(u => !seen.has(u));
            ids.forEach(u => seen.add(u));
            const due = ids.filter(u => t === undefined || !(a.retry[u] && a.retry[u].next > t));
            due.forEach(u => mark('d:' + u, true));   // wirkt sofort, auch für die, die erst später an der Reihe sind
            for (const uid of due) if (await revoke(gid, uid, why)) n++;
        };
        if (part !== 'rest') await run();   // erst alles Bekannte entziehen, dann erst die (langsame) Suche in der Mitgliederliste
        if (part !== 'known') { await scanPings(gid, t); await run(); }
        return n;
    }
    async function removePings(gid, uid) {
        const a = cfg(gid);
        let ok = true;
        for (const r of [...new Set([...a.pings, ...(Array.isArray(a.pinged[uid]) ? a.pinged[uid] : [])])]) {
            const mine = gen(gid, uid), gone = await unrole(gid, uid, r);
            if (gen(gid, uid) === mine) pingNoted(a, uid, r, !gone); ok = ok && gone;
        }
        store.save(gid);
        return ok;
    }
    /** Ampel rot / Safeword: Ping-Rollen weg; klappt es nicht, holt der Takt es nach */
    async function dropPings0(gid, uid) {
        const ok = await removePings(gid, uid), r = cfg(gid).retry[uid];
        if (!ok) settle(gid, uid, 'Pause', false, r && r.role); else if (r && !r.role) settle(gid, uid, '', true);
    }

    // ---------- Ampel-Tafel ----------
    function boardPayload(gid) {
        const a = cfg(gid), rows = Object.entries(a.lights).filter(([, v]) => LIGHTS[v]).sort((x, y) => Object.keys(LIGHTS).indexOf(x[1]) - Object.keys(LIGHTS).indexOf(y[1]));
        return { embeds: [{ title: '🚦 Ampel', color: COLOR, description: (rows.length ? rows.map(([u, v]) => LIGHTS[v][0] + ' <@' + u + '>').join('\n') : 'Noch niemand hat eine Farbe gesetzt.').slice(0, 4000)
            + '\n\n' + Object.values(LIGHTS).map(l => l[0] + ' ' + l[1]).join(' · ') + '\nSetzen mit `/ampel` – rot pausiert alle 18+-Funktionen des Bots für dich auf diesem Server.', footer: { text: 'Stand' }, timestamp: new Date().toISOString() }], allowed_mentions: { parse: [] } };
    }
    async function updateBoard(gid) {
        const a = cfg(gid);
        if (!a.board || !a.on) return;
        if (!(await channelNsfw(a.board)) || !a.on) return;
        try {
            if (a.board_msg) { await rest('PATCH', '/channels/' + a.board + '/messages/' + a.board_msg, boardPayload(gid)); return; }
        } catch (e) { a.board_msg = ''; }
        const m = await rest('POST', '/channels/' + a.board + '/messages', boardPayload(gid));
        a.board_msg = m && m.id ? String(m.id) : ''; store.save(gid); remember(gid, a.board, a.board_msg);
        if (a.board_msg) await rest('PUT', '/channels/' + a.board + '/pins/' + a.board_msg).catch(() => {});
    }

    // ---------- Befehle ----------
    const eph = content => ({ content, flags: 64, allowed_mentions: { parse: [] } });
    const uidOf = it => String(it.member && it.member.user && it.member.user.id || '');
    const H = {
        async verifizieren(it) {
            const gid = it.guild_id, uid = uidOf(it), a = cfg(gid), w = watch(gid, 'd:' + uid);
            const st = await siteState(); if (!st.on) return eph('🔞 ' + st.why);
            if (!a.on) return eph('🔞 18+-Funktionen sind auf diesem Server aus.');
            if (!a.role) return eph('Auf diesem Server ist noch keine 18+-Rolle eingestellt (Dashboard → „🔞 18+“).');
            const ok = await verified(uid, true);
            const has = (it.member.roles || []).includes(a.role);
            if (!ok) { if (a.granted[uid]) await revoke(gid, uid, 'nicht mehr verifiziert'); return eph('🔞 Nicht freigegeben. Nötig: GhostNode-Konto mit verknüpftem Discord und **Verified 18+**, bestätigt auf deinem eigenen Profil auf der GhostNode-Webseite (nirgendwo sonst), dort NSFW an. Danach nochmal `/verifizieren`.'); }
            const p = paused(a, uid); if (p) return eph('⏸ ' + p);
            const late = open(gid); if (late) return eph(late);
            if (w.stopped()) return eph('⏸ Inzwischen angehalten – keine Rolle vergeben.');
            if (has && !line.has(gid + '|' + uid)) { if (!a.granted[uid]) a.granted[uid] = now(); noteRole(a, uid); wanted(a, uid); store.save(gid); return eph('✅ Du bist verifiziert und hast die 18+-Rolle schon.'); }
            const got = await grant(gid, uid, '/verifizieren', w);
            if (got === 'halt') return eph('⏸ Inzwischen angehalten – keine Rolle vergeben.');
            if (!got) return eph('⚠ Die 18+-Rolle kann der Bot gerade nicht vergeben (Rolle über der Bot-Rolle oder mit Verwaltungsrechten). Bitte das Team, sie im Dashboard neu einzustellen.');
            return eph('✅ Verifiziert – du hast jetzt die Rolle <@&' + a.role + '>. Sie wird regelmäßig neu geprüft.');
        },
        async ampel(it, o) {
            const gid = it.guild_id, uid = uidOf(it), a = cfg(gid), f = String(o.farbe || '');
            if (f === 'rot' || f === 'aus') {   // rot/aus geht immer (Schutz), sobald 18+ auf dem Server an ist
                mark('d:' + uid, true);
                if (f === 'rot') { a.lights[uid] = 'rot'; pingsPending(gid, uid); store.flush(gid); await stripRecall(m => m.gid === String(gid) && m.uid === String(uid)).catch(() => {}); await dropPings(gid, uid); } else delete a.lights[uid];
                store.save(gid); updateBoard(gid).catch(e => log('Ampel:', e.message));
                return eph(f === 'rot' ? '🔴 Ampel auf rot – alle 18+-Funktionen des Bots auf diesem Server sind für dich pausiert. Ping-Rollen werden entfernt. Auf anderen Servern und auf Telegram bitte dort ebenfalls auslösen.' : 'Ampel ausgeblendet.');
            }
            if (!LIGHTS[f]) return eph('Unbekannte Farbe.');
            if ((a.safe[uid] || 0) > now()) return eph('⏸ ' + paused(a, uid));
            mark('d:' + uid);
            const w = watch(gid, 'd:' + uid);
            // grün/gelb hebt das eigene Rot auf – nur durch die Person selbst; bis die Prüfung durch ist, bleibt das Rot stehen
            const why = await check(gid, { channel: it.channel_id, chHint: it.channel, user: uid, ignoreRot: true });
            if (why) return eph(why);
            if (w.changed()) return eph('⏸ Inzwischen wurde Ampel, Safeword oder 18+ geändert – diese Farbe wurde nicht gesetzt.');
            a.lights[uid] = f; store.save(gid); updateBoard(gid).catch(e => log('Ampel:', e.message));
            return eph(LIGHTS[f][0] + ' Ampel gesetzt: ' + LIGHTS[f][1]);
        },
        async safeword(it, o) {
            const gid = it.guild_id, uid = uidOf(it), a = cfg(gid);
            mark('d:' + uid, true);
            a.safe[uid] = now() + Math.max(5, Math.min(1440, a.safe_min || 60)) * 60000;
            pingsPending(gid, uid); store.flush(gid);   // sofort auf die Platte
            await stripRecall(m => m.uid === String(uid)).catch(() => {});   // 🔞 *** gezeigte Antworten dieser Person zurücknehmen (alle Server)
            await dropPings(gid, uid);
            audit(gid, uid, 'Safeword genutzt');
            if (a.modch) {
                const note = String(o.hinweis || '').trim().slice(0, 300);
                await rest('POST', '/channels/' + a.modch + '/messages', { content: '🛑 **Safeword** von <@' + uid + '> in <#' + it.channel_id + '>' + (a.care_role ? ' – <@&' + a.care_role + '> bitte kümmern.' : '.') + (note ? '\n> ' + note.replace(/\n/g, ' ') : ''),
                    allowed_mentions: { roles: a.care_role ? [a.care_role] : [], users: [] } }).catch(e => log('Safeword:', e.message));
            }
            return eph('🛑 Safeword angekommen. ' + (a.modch ? 'Das Team ist still benachrichtigt. ' : '') + '18+-Funktionen des Bots auf diesem Server sind für dich bis <t:' + Math.floor(a.safe[uid] / 1000) + ':t> pausiert. Auf anderen Servern und auf Telegram bitte dort ebenfalls auslösen. Pass auf dich auf. 💙');
        },
        async grenzen(it, o, res, subName) {
            const gid = it.guild_id, uid = uidOf(it), a = cfg(gid);
            if (subName === 'loeschen') { const had = !!a.cards[uid]; delete a.cards[uid]; store.save(gid); return eph(had ? '🗑 Deine Grenzen-Karte ist gelöscht.' : 'Du hattest keine Karte.'); }
            if (subName === 'setzen') {
                const why = await check(gid, { user: uid }); if (why) return eph(why);
                a.cards[uid] = { text: String(o.text || '').trim().slice(0, 1000), at: now() }; store.save(gid);
                return eph('✅ Gespeichert. Nur du kannst sie ändern oder löschen (`/grenzen loeschen`).');
            }
            const target = String(o.nutzer || uid), pub = !!o.oeffentlich;
            const own = sendGate(gid, uid);
            const held = () => own() || (target !== uid && (a.lights[target] === 'rot' || (a.safe[target] || 0) > now()) ? 'Diese Person ist gerade pausiert – die Karte wird nicht gezeigt.' : '')
                || (a.cards[target] ? '' : 'Diese Karte gibt es nicht mehr.');
            const why = await check(gid, { user: uid, channel: pub ? it.channel_id : '', chHint: it.channel }); if (why) return eph(why);
            const c = a.cards[target];
            if (!c) return eph(target === uid ? 'Du hast noch keine Karte – `/grenzen setzen`.' : 'Diese Person hat keine Grenzen-Karte.');
            if (target !== uid && (a.lights[target] === 'rot' || (a.safe[target] || 0) > now())) return eph('Diese Person ist gerade pausiert – die Karte wird nicht gezeigt.');
            const out = { embeds: [{ title: '🧾 Grenzen von ' + ((res && res.users && res.users[target] && (res.users[target].global_name || res.users[target].username)) || 'Mitglied'), color: COLOR, description: c.text, footer: { text: 'Stand' }, timestamp: new Date(c.at).toISOString() }], allowed_mentions: { parse: [] } };
            if (!pub) out.flags = 64;
            return gated(out, held);
        },
        async '18plus-ping'(it, o) {
            const gid = it.guild_id, uid = uidOf(it), a = cfg(gid), r = String(o.rolle || '');
            const w = watch(gid, 'd:' + uid), halted = () => eph('⏸ Inzwischen angehalten – keine Ping-Rolle vergeben.');
            const why = await check(gid, { channel: it.channel_id, chHint: it.channel, user: uid }); if (why) return eph(why);
            if (!a.pings.includes(r)) return eph('Diese Rolle ist keine 18+-Ping-Rolle. Erlaubt: ' + (a.pings.map(x => '<@&' + x + '>').join(' ') || 'keine eingestellt'));
            const has = (it.member.roles || []).includes(r);
            if (!has) { const no = await guard.canApply(gid, r, store); if (no) return eph('⛔ Diese Ping-Rolle vergibt der Bot nicht (mehr): ' + no); }
            const no2 = await serial(gid, uid, async () => {
            if (!has && w.stopped()) return halted();
            const before = Array.isArray(a.pinged[uid]) && a.pinged[uid].includes(r);
            if (!has) { renewed(gid, uid); pingNoted(a, uid, r, true); store.save(gid); }
            const mine = gen(gid, uid);
            const send = () => rest(has ? 'DELETE' : 'PUT', roleRoute(gid, uid, r), undefined, 0, { 'X-Audit-Log-Reason': encodeURIComponent('18+-Ping-Rolle (selbst)') });
            try { await (has ? send() : watchedPut(gid, uid, r, w, send, () => { pingNoted(a, uid, r, true); store.save(gid); return dropPings0(gid, uid); })); }
            catch (e) { if (!has && !before && refused(e) && gen(gid, uid) === mine) { pingNoted(a, uid, r, false); store.save(gid); } throw e; }
            if (has) { pingNoted(a, uid, r, false); store.save(gid); }
            else if (w.stopped()) { pingNoted(a, uid, r, true); await dropPings0(gid, uid); return halted(); }
            else if (a.retry[uid] && !a.retry[uid].role) { delete a.retry[uid]; store.save(gid); }   // neu genommen: kein alter Ping-Entzug mehr
            });
            if (no2) return no2;
            return eph(has ? '🔕 Ping-Rolle <@&' + r + '> entfernt.' : '🔔 Ping-Rolle <@&' + r + '> an.');
        },
    };

    // ---------- 🔞 GhostStrip (Details: CHANGELOG-NSFW.md) ----------
    /**
     * /ghoststrip – nur für die fragende Person sichtbar (ephemeral): jede Person, die etwas sieht, ist einzeln geprüft (kein Kanal-Feed).
     * Tor: check() (Not-Aus der Webseite, 18+ auf dem Server an, altersbeschränkter Kanal, Ampel/Safeword, Verified 18+) UND die Webseite prüft
     * dieselbe Person noch einmal (Verified 18+, NSFW-Recht, Darkroom-Tor, Zwei-Faktor). Standard: nur Links auf die Seite mit Tor der Webseite.
     * Bild-Vorschau nur, wenn der Server sie einschaltet (strip_preview) UND die Besitzerin sie auf der Webseite erlaubt – das Bild liegt dann
     * bei Discord (US-Anbieter, CLOUD Act) und lässt sich nicht zurückholen. → { data, files }
     */
    async function strip(it, o = {}) {
        const gid = it.guild_id, uid = uidOf(it);
        if (!gid || !uid) return { data: eph('Dieser Befehl geht nur auf Servern.') };
        if (!it.channel_id) return { data: eph('🔞 Das geht nur in **altersbeschränkten Kanälen**.') };   // ohne Kanal nie (check() prüft den Kanal nur, wenn er da ist)
        const still = sendGate(gid, uid);
        const why = await check(gid, { channel: it.channel_id, chHint: it.channel, user: uid });
        if (why) return { data: eph(why) };
        const api = stripApi();
        if (!api) return { data: eph('🔞 GhostStrip ist für diesen Bot nicht eingerichtet.') };
        let r;
        try { r = await api.call('feed', { discord: uid, limit: Math.max(1, Math.min(5, Math.round(Number(o.anzahl)) || 3)) }); }
        catch (e) { return { data: eph('🔞 GhostStrip ist gerade nicht erreichbar.') }; }
        if (!r || r.on !== true) return { data: eph('🔞 GhostStrip ist gerade geschlossen.') };
        if (r.allowed !== true) return { data: eph('🔞 ' + String(r.text || 'Kein Zugang.').slice(0, 300)) };
        const a = cfg(gid);
        if (paused(a, uid)) return { data: eph('⏸ ' + paused(a, uid)) };   // Ampel/Safeword während der Abfrage gesetzt
        const okUrl = new RegExp('^' + api.base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/strip\\.php\\?p=[0-9a-f]{24}$');
        const posts = (Array.isArray(r.posts) ? r.posts : []).filter(p => p && /^[0-9a-f]{24}$/.test(String(p.id)) && okUrl.test(String(p.url || ''))).slice(0, 5);
        if (!posts.length) return { data: eph('🔞 Noch keine freigegebenen Beiträge.') };
        const preview = a.strip_preview === true && r.preview === true;
        const files = [], embeds = [];
        for (const p of posts) {
            const at = Number(p.at) > 0 ? new Date(Number(p.at) * 1000).toISOString() : undefined;
            const cap = String(p.caption || '').trim();
            const e = { title: (String(p.name || p.user || 'Beitrag').slice(0, 80) + ' (@' + String(p.user || '').slice(0, 64) + ')').slice(0, 256), url: String(p.url), color: COLOR,
                description: ((cap.length > 300 ? cap.slice(0, 299) + '…' : cap) + '\n\n🔒 Ansehen nur auf der GhostNode-Webseite (Verified 18+, Zwei-Faktor).').trim().slice(0, 4000),
                footer: { text: 'GhostStrip · ' + Math.max(1, Number(p.n) || 1) + ' Bild(er)' }, timestamp: at };
            if (preview) {
                try {
                    const m = await api.call('media', { discord: uid, id: String(p.id), i: 0 });
                    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }[m && m.mime];
                    const data = ext && typeof m.b64 === 'string' ? Buffer.from(m.b64, 'base64') : null;
                    if (data && data.length > 0 && data.length <= 8388608) { const name = 'ghoststrip-' + files.length + '.' + ext; files.push({ name, data, type: m.mime }); e.image = { url: 'attachment://' + name }; }
                } catch (err) { /* ohne Bild – der Link bleibt */ }
            }
            embeds.push(e);
        }
        const late = still(); if (late) return { data: eph(late) };   // während der Bild-Abfragen geändert
        if (it.token) { stripShown.push({ gid: String(gid), uid: String(uid), token: String(it.token), at: now() }); if (stripShown.length > 500) stripShown.shift(); }
        return { data: { content: preview ? '' : '🔗 Nur Links – Bilder siehst du auf der Webseite.', embeds, flags: 64, allowed_mentions: { parse: [] } }, files, still };
    }

    // ---------- Knöpfe: Zusagen zu 18+-Ankündigungen ----------
    function eventPayload(gid, id) {
        const a = cfg(gid), e = a.events[id];
        const list = k => Object.entries(e.rsvp).filter(([, v]) => v === k).map(([u]) => '<@' + u + '>');
        const fields = [['y', '✅ Dabei'], ['m', '🤔 Vielleicht'], ['n', '❌ Nicht dabei']].map(([k, l]) => ({ name: l + ' (' + list(k).length + ')', value: list(k).slice(0, 30).join(' ').slice(0, 1000) || '–', inline: true }));
        return { content: a.role ? '<@&' + a.role + '>' : '', embeds: [{ title: '🔞 ' + e.title, color: COLOR, description: e.desc + (e.start ? '\n\n🕒 <t:' + Math.floor(e.start / 1000) + ':F> (<t:' + Math.floor(e.start / 1000) + ':R>)' : '') + (e.place ? '\n📍 ' + e.place : ''), fields }],
            components: [{ type: 1, components: [['y', '✅', 'Dabei', 3], ['m', '🤔', 'Vielleicht', 2], ['n', '❌', 'Nicht dabei', 4]].map(([k, em, l, s]) => ({ type: 2, style: s, label: l, emoji: { name: em }, custom_id: 'ad:rsvp:' + id + ':' + k })) }],
            allowed_mentions: { roles: a.role ? [a.role] : [], users: [] } };
    }
    async function onComponent(it) {
        const cid = String(it.data.custom_id || ''), gid = it.guild_id, uid = uidOf(it);
        const m = /^ad:rsvp:(\w{1,20}):([ymn])$/.exec(cid);
        if (!m || !gid || !uid) return { type: 4, data: eph('Unbekannter Knopf.') };
        const a = cfg(gid), e = a.events[m[1]];
        if (!e) return { type: 4, data: eph('Diese Ankündigung ist abgelaufen.') };
        const still = sendGate(gid, uid);
        const why = await check(gid, { channel: it.channel_id, chHint: it.channel, user: uid });
        if (why) return { type: 4, data: eph(why) };
        const before = e.rsvp[uid];
        e.rsvp[uid] = m[2]; store.save(gid);
        const out = gated({ type: 7, data: eventPayload(gid, m[1]) }, still);
        // kam das Safeword (o. Ä.) dazwischen: Zusage zurücknehmen und kurz antworten
        return Object.defineProperty(out, 'undo', { value: () => {
            if (before === undefined) delete e.rsvp[uid]; else e.rsvp[uid] = before;
            store.save(gid);
            return { type: 4, data: eph('⏸ Inzwischen angehalten – deine Antwort wurde nicht gespeichert.') };
        } });
    }

    // ---------- Zeitsteuerung: Neu-Prüfung, Safeword-Ende, Not-Aus ----------
    async function tick(t = now()) {
        const st = await siteState();
        let tch = false; for (const [u, until] of Object.entries(tgs.safe)) if (until < t) { delete tgs.safe[u]; tch = true; }
        if (tch) tgSave();
        if (t - tgLastSync >= TG_SYNC_MS) { tgLastSync = t; await tgReconcile('Zeitplan').catch(e => log('Telegram 18+: Abgleich:', e.message)); }
        // Not-Aus: erst auf allen Servern das Bekannte entziehen, danach je Server der Rest (samt Listen-Suche)
        if (!st.on) for (const gid of store.guilds()) {
            try { if (store.get(gid).adult !== undefined) await stripAll(gid, 'Not-Aus der Webseite', t, 'known'); }
            catch (e) { log('18+-Takt:', gid, e.message); }
        }
        // je Server einzeln: ein kaputter Eintrag stoppt nie den Takt der anderen
        for (const gid of store.guilds()) await tickServer(gid, st, t).catch(e => log('18+-Takt:', gid, e.message));
    }
    async function tickServer(gid, st, t) {
        const d = store.get(gid); if (d.adult === undefined) return;
        const a = cfg(gid);
        for (const [u, until] of Object.entries(a.safe)) if (until < t) delete a.safe[u];
        for (const [k, e] of Object.entries(a.events)) if (!e || (e.start || e.at) < t - 7 * 86400000) delete a.events[k];
        if (!st.on || !a.on) {
            if (Object.keys(a.granted).length || Object.keys(a.pinged).length || (a.pings.length && !a.pingScanDone)) await stripAll(gid, !st.on ? 'Not-Aus der Webseite' : '18+ auf dem Server aus', t); else await stripRecall(m => m.gid === String(gid)).catch(() => {});
            return;
        }
        // übrig gebliebene Merker ohne Rolle wegräumen
        for (const uid of Object.keys(a.grantedRoles)) if (a.granted[uid] === undefined) delete a.grantedRoles[uid];
        for (const uid of Object.keys(a.retry)) if (a.granted[uid] === undefined && !a.pinged[uid]) delete a.retry[uid];
        for (const [uid, r] of Object.entries(a.retry)) {
            if (r && r.next > t) continue;
            if (!r || !r.role) { await dropPings(gid, uid); continue; }
            // später Entzug: ist 18+ wieder an und die Person (sicher) verifiziert, bleibt die Rolle; bei unklarer Antwort wird entzogen
            const still = watch(gid, 'd:' + uid), ok = await verified(uid, true);
            if (ok && !still.stopped() && !open(gid)) { delete a.retry[uid]; store.save(gid); if (paused(a, uid)) await dropPings(gid, uid); }
            else await revoke(gid, uid, r.why);
        }
        if (t - a.checked < RECHECK_MS) return;
        a.checked = t; store.save(gid);
        for (const uid of new Set([...Object.keys(a.granted), ...Object.keys(a.pinged)])) if (!(await verified(uid, true))) await revoke(gid, uid, 'Verifizierung abgelaufen oder widerrufen');
    }

    // ---------- Dashboard ----------
    /** Live-Prüfung des Einstell-Rechts: Ticket-Recht „nsfw18“ UND die Webseite bestätigt es jetzt */
    async function mayConfigure(s) {
        if (!s || s.via !== 'ghostnode' || !(s.site || []).includes('nsfw18')) return false;
        const c = s._n18; if (c && now() - c.at < 60000) return c.ok;
        let ok = false;
        try { const r = site() ? await site().call('nsfw_check', { uid: s.user.id }) : null; ok = !!(r && r.ok); } catch (e) { ok = false; }
        s._n18 = { at: now(), ok };
        return ok;
    }
    const refuse = () => { throw Object.assign(new Error('🔞 Nur für Konten mit Verified 18+ und dem NSFW-Recht der GhostNode-Webseite (Anmeldung über die Webseite).'), { user: true }); };
    function actions(hp) {
        const { need, needCh, assignable, P, bad } = hp;
        const idOk = v => ID.test(String(v || ''));
        return {
            /** nur „an/aus“ für alle Verwalter (für den Not-Aus-Knopf) – Einzelheiten nur mit 18+-Recht */
            async adult_get({ w, s }) {
                const a = cfg(w.gid), st = await siteState();
                if (!(await mayConfigure(s))) return { allowed: false, on: a.on, site: st.on };
                return { allowed: true, site: st.on, site_why: st.why, cfg: { on: a.on, role: a.role, board: a.board, modch: a.modch, care_role: a.care_role, safe_min: a.safe_min, pings: a.pings, strip_preview: a.strip_preview === true },
                    granted: Object.keys(a.granted).length, lights: Object.keys(a.lights).length, cards: Object.keys(a.cards).length, posts: a.posts.length, audit: a.audit.slice(0, 60),
                    events: Object.entries(a.events).map(([id, e]) => ({ id, title: e.title, start: e.start, yes: Object.values(e.rsvp).filter(v => v === 'y').length })) };
            },
            async adult_save({ w, b, s, who }) {
                const since = watch(w.gid, '');
                if (!(await mayConfigure(s))) refuse();
                const a = cfg(w.gid), ch = [];
                if (b.on && !(await siteState(true)).on) bad('🔞 Die GhostNode-Webseite hat 18+ abgeschaltet – Einschalten geht erst wieder, wenn der Not-Aus dort aufgehoben ist.');
                if (b.role !== undefined) { if (b.role) { need(w, P.ROLES); await assignable(w, b.role); } if (a.role !== String(b.role || '')) ch.push('18+-Rolle');
                    // alte Einträge ohne Rollen-ID gehören zur bisherigen Rolle – festhalten, bevor sie überschrieben (oder geleert) wird
                    if (a.role && a.role !== String(b.role || '')) for (const uid of Object.keys(a.granted)) if (!a.grantedRoles[uid]) a.grantedRoles[uid] = [a.role];
                    a.role = idOk(b.role) ? String(b.role) : ''; }
                if (b.care_role !== undefined) { a.care_role = idOk(b.care_role) ? String(b.care_role) : ''; ch.push('Betreuungs-Rolle'); }
                if (b.pings !== undefined) { const l = [...new Set((Array.isArray(b.pings) ? b.pings : []).map(String).filter(idOk))].slice(0, 10); if (l.length) need(w, P.ROLES); for (const r of l) await assignable(w, r); if ([...l].sort().join() !== [...a.pings].sort().join()) a.pingScanDone = false; a.pings = l; ch.push('Ping-Rollen'); }
                if (b.board !== undefined) { if (b.board) { await needCh(w, b.board, P.SEND | P.EMBED); if (!(await channelNsfw(String(b.board)))) bad('Die Ampel-Tafel muss in einem altersbeschränkten Kanal stehen.'); } if (a.board !== String(b.board || '')) { a.board_msg = ''; ch.push('Ampel-Kanal'); } a.board = idOk(b.board) ? String(b.board) : ''; }
                if (b.modch !== undefined) { if (b.modch) await needCh(w, b.modch, P.SEND); a.modch = idOk(b.modch) ? String(b.modch) : ''; ch.push('Team-Kanal'); }
                if (b.strip_preview !== undefined) { if (a.strip_preview !== (b.strip_preview === true)) ch.push(b.strip_preview === true ? 'GhostStrip-Vorschau an (Bilder bei Discord)' : 'GhostStrip nur Links'); a.strip_preview = b.strip_preview === true; }
                if (b.safe_min !== undefined) a.safe_min = Math.max(5, Math.min(1440, Math.round(Number(b.safe_min)) || 60));
                if (b.on && since.stopped()) bad('🛑 Während des Speicherns wurde 18+ abgeschaltet – nicht wieder eingeschaltet.');
                if (b.on !== undefined && !b.on) bump(srvStops, String(w.gid));
                if (b.on !== undefined) { if (a.on !== !!b.on) ch.push(b.on ? 'eingeschaltet' : 'ausgeschaltet'); a.on = !!b.on; }
                store.save(w.gid); audit(w.gid, who, 'Einstellungen: ' + (ch.join(', ') || 'gespeichert'));
                if (!a.on) await stripAll(w.gid, '18+ auf dem Server aus');
                else updateBoard(w.gid).catch(() => {});
                return { msg: 'Gespeichert.' };
            },
            /** 🛑 Alles 18+ aus – darf jede Person mit „Server verwalten“ (Abschalten braucht nie das 18+-Recht) */
            async adult_panic({ w, who }) {
                bump(srvStops, String(w.gid));
                const a = cfg(w.gid); a.on = false; store.save(w.gid);
                const n = await stripAll(w.gid, 'Not-Aus im Dashboard');
                if (core.onPanic) await core.onPanic(w.gid);
                audit(w.gid, who, '🛑 Alles 18+ aus (' + n + ' Rollen entfernt)');
                return { msg: '🛑 18+ auf diesem Server ist aus. ' + n + ' 18+-Rollen entfernt, 18+-Auto-Posts pausiert.' };
            },
            /** Aufräumen: alle 18+-Beiträge des Bots löschen (Abschalten/Aufräumen geht ohne 18+-Recht) */
            async adult_purge({ w, who }) {
                need(w, P.MESSAGES);
                const a = cfg(w.gid); let n = 0;
                for (const p of a.posts) { try { await rest('DELETE', '/channels/' + p.c + '/messages/' + p.m); n++; } catch (e) { /* schon weg */ } }
                a.posts = []; a.board_msg = ''; a.events = {}; store.save(w.gid); audit(w.gid, who, '18+-Beiträge des Bots gelöscht (' + n + ')');
                return { msg: n + ' 18+-Beiträge gelöscht.' };
            },
            async adult_event({ w, b, s, who }) {
                if (!(await mayConfigure(s))) refuse();
                const still = sendGate(w.gid);
                const why = await check(w.gid, {}); if (why) bad(why);
                const ch = await needCh(w, b.channel, P.SEND | P.EMBED | P.EVENTS);
                if (!(await channelNsfw(ch.id))) bad('Ankündigungen nur in altersbeschränkte Kanäle.');
                const a = cfg(w.gid);
                if (!a.role) bad('Erst eine 18+-Rolle einstellen – nur sie soll den Kanal sehen.');
                const ow = ch.permission_overwrites || [], ev = ow.find(o => String(o.id) === w.gid);
                if (!ev || (BigInt(ev.deny || 0) & P.VIEW) !== P.VIEW) bad('Der Kanal ist für @everyone sichtbar. Bitte „Kanal ansehen“ für @everyone verbieten und nur der 18+-Rolle erlauben.');
                const title = String(b.title || '').trim().slice(0, 200); if (!title) bad('Titel fehlt.');
                const late = open(w.gid); if (late) bad(late);   // Not-Aus während der Prüfungen
                const id = Date.now().toString(36);
                a.events[id] = { title, desc: String(b.desc || '').trim().slice(0, 1500), place: String(b.place || '').trim().slice(0, 100), start: Number(b.start) || 0, at: now(), rsvp: {}, channel: ch.id };
                let m;
                try { m = await rest('POST', '/channels/' + ch.id + '/messages', gated(eventPayload(w.gid, id), still)); }
                catch (e) { if (e.halted) { delete a.events[id]; store.save(w.gid); } throw e; }
                remember(w.gid, ch.id, m && m.id); store.save(w.gid); audit(w.gid, who, 'Ankündigung „' + title + '“');
                return { msg: 'Angekündigt.' };
            },
        };
    }

    // ---------- Telegram (🔞 ***, Details: CHANGELOG-NSFW.md) ----------
    /*
     * Dasselbe Tor für GhostBot auf Telegram (telegram.js ruft nur tgKnows/tgRun auf – keine eigene 18+-Prüfung daneben):
     *  1. Chat: nur Gruppen/Supergruppen auf der Weißliste TELEGRAM_ADULT_CHATS (Chat-ID oder @Name); leer = nirgends. Direktnachrichten
     *     und Kanäle nie. (Zusätzlich muss telegram.js die Gruppe allgemein erlauben – Webseite „telegram.chat_allowed“.)
     *  2. Webseite: Not-Aus nicht gesetzt (siteState, wie Discord).
     *  3. Person: Telegram-Konto mit einer GhostID verknüpft (auf der Webseite über „Login mit Telegram“; nie eine Selbstauskunft)
     *     und diese GhostID ist Verified 18+ mit NSFW an (Webseite „telegram.verify18“, 10 min gemerkt; Fehler = nein).
     *  4. Pause: eigene Telegram-Ampel rot / Safeword, und – falls die GhostID mit Discord verknüpft ist – Ampel rot / Safeword derselben
     *     Person auf irgendeinem Discord-Server.
     */
    const tgList = [...new Set(String(core.telegramAdultChats || '').split(/[,\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean))];
    const TG_ID = /^[1-9]\d{0,19}$/;
    let tgs = { lights: {}, safe: {}, members: {}, audit: [] };
    if (core.tgFile) {
        const fs = require('fs');
        let raw = null;
        try { raw = fs.readFileSync(core.tgFile, 'utf8'); } catch (e) { /* neu */ }
        if (raw !== null) {
            try { const j = JSON.parse(raw); if (j && typeof j === 'object' && !Array.isArray(j)) tgs = Object.assign(tgs, j); else throw new Error('kein Objekt'); }
            catch (e) {
                // kaputte Datei: Kopie behalten (sonst überschreibt das nächste Speichern sie) und laut melden – die gemerkten Mitglieder
                // der 18+-Gruppen sind dann unbekannt; wer in einer Gruppe schreibt oder beitritt, wird neu geprüft (tgSeen)
                try { fs.copyFileSync(core.tgFile, core.tgFile + '.kaputt-' + Date.now()); } catch (e2) { /* egal */ }
                (log || (() => {}))('Telegram-18+-Daten unlesbar – Kopie behalten, Mitglieder neu erfassen:', e.message);
            }
        }
    }
    for (const k of ['lights', 'safe', 'members']) if (!tgs[k] || typeof tgs[k] !== 'object' || Array.isArray(tgs[k])) tgs[k] = {};
    // nur gültige Gruppen-/Telegram-IDs übernehmen (kaputte Einträge nie als Ziel für ban/unban benutzen)
    for (const [cid, m] of Object.entries(tgs.members)) {
        if (!/^-?\d{1,20}$/.test(cid) || !m || typeof m !== 'object' || Array.isArray(m)) { delete tgs.members[cid]; continue; }
        for (const tid of Object.keys(m)) if (!/^[1-9]\d{0,19}$/.test(tid)) delete m[tid];
        if (!Object.keys(m).length) delete tgs.members[cid];
    }
    if (!Array.isArray(tgs.audit)) tgs.audit = [];
    let tgTimer = null;
    function tgFlush() {
        if (!core.tgFile) return;
        const fs = require('fs'), path = require('path');
        try { fs.mkdirSync(path.dirname(core.tgFile), { recursive: true }); fs.writeFileSync(core.tgFile + '.tmp', JSON.stringify(tgs)); fs.renameSync(core.tgFile + '.tmp', core.tgFile); } catch (e) { log('Telegram-18+-Daten nicht speicherbar:', e.message); }
    }
    const tgSave = () => { clearTimeout(tgTimer); tgTimer = setTimeout(tgFlush, 1000); if (tgTimer.unref) tgTimer.unref(); };
    function tgAudit(what) { tgs.audit.unshift({ at: now(), what: String(what).slice(0, 200) }); tgs.audit = tgs.audit.slice(0, 200); tgSave(); }
    const tgvcache = new Map();
    /** ist dieser Telegram-Chat für 18+ freigegeben? (nur Gruppe/Supergruppe auf der Weißliste) */
    function tgChatOk(chat) {
        if (!chat || (chat.type !== 'group' && chat.type !== 'supergroup') || !tgList.length) return false;
        const id = String(chat.id), name = chat.username ? '@' + String(chat.username).toLowerCase() : '';
        return tgList.includes(id) || (!!name && tgList.includes(name));
    }
    async function tgVerified(tid, fresh) {
        tid = String(tid || '');
        if (!TG_ID.test(tid)) return { ok: false, linked: false };
        const c = tgvcache.get(tid);
        if (!fresh && c && now() - c.at < VERIFY_MS) return c.v;
        let v = { ok: false, linked: false };
        const s = site();
        const n = panics, seq = ++looked;
        if (s) {
            try { const r = await s.call('telegram.verify18', { tg_id: tid }); v = { ok: !!(r && r.verified === true), linked: !!(r && r.linked === true), discord: r && r.verified === true && ID.test(String(r.discord_id || '')) ? String(r.discord_id) : '' }; }
            catch (e) { v = { ok: false, linked: false, error: true }; }
        }
        if (seq < (vdone.get('t:' + tid) || 0)) return (tgvcache.get(tid) || {}).v || { ok: false, linked: false };
        vdone.set('t:' + tid, seq);
        if (n === panics) tgvcache.set(tid, { at: now(), v });
        return v;
    }
    /** Pause auf Telegram (eigene Ampel/Safeword) oder – über die verknüpfte Discord-ID – auf einem Discord-Server */
    function tgPaused(tid, discord) {
        if (tgs.lights[tid] === 'rot') return 'Deine Ampel steht auf rot – 18+-Funktionen sind für dich pausiert.';
        if ((tgs.safe[tid] || 0) > now()) return 'Nach deinem Safeword sind 18+-Funktionen für dich bis ' + new Date(tgs.safe[tid]).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) + ' Uhr pausiert.';
        let unknown = '';
        if (discord) for (const gid of store.guilds()) {
            try { if (store.get(gid).adult) { const p = paused(cfg(gid), discord); if (p) return p; } }
            catch (e) { log('18+-Pause:', gid, e.message); unknown = 'Deine Pause ist gerade nicht prüfbar – 18+ bleibt solange aus.'; }   // im Zweifel pausiert
        }
        return unknown;
    }
    /** Discord-ID derselben Person (aus der letzten verify18-Antwort), damit Ampel rot/Safeword auf Discord auch Beitritte stoppt */
    const tgDiscordOf = tid => { const c = tgvcache.get(String(tid)); return (c && c.v && c.v.discord) || ''; };
    const TG_PAUSED = '🔴 Verstanden – du bist pausiert.';   // neutral für Gruppen, die nicht für 18+ eingerichtet sind
    const TG_LINK_HINT = '🔞 Dafür muss dein Telegram-Konto mit einer GhostID mit **Verified 18+** (NSFW an) verknüpft sein – auf der GhostNode-Webseite mit „Mit Telegram anmelden“ verknüpfen.';
    /**
     * Das Tor für Telegram. ctx = { chat: {id, type, username}, user: Telegram-Nutzer-ID }.
     * '' = erlaubt, null = falscher Chat (gar nicht antworten), sonst ein deutscher Grund.
     */
    async function tgCheck(ctx) {
        if (!tgChatOk(ctx && ctx.chat)) return null;
        const w = watch('', 't:' + String(ctx.user || ''));
        const st = await siteState();
        if (!st.on) return '🔞 ' + st.why;
        const tid = String(ctx.user || '');
        if (!TG_ID.test(tid)) return TG_LINK_HINT;
        const p0 = tgPaused(tid, ''); if (p0) return '⏸ ' + p0;
        const v = await tgVerified(tid);
        if (v.error) return '🔞 GhostNode-Webseite nicht erreichbar – 18+ bleibt solange aus.';
        if (!v.ok) return TG_LINK_HINT;
        const p = tgPaused(tid, v.discord); if (p) return '⏸ ' + p;
        return open('') || (w.stopped() ? HALTED : '');
    }
    const TG_NSFW = ['e621', 'rule34', 'gelbooru', 'danbooru', 'yandere', 'konachan', 'waifuim', 'waifupics'];   // wie website.js (/nsfw)
    /** Bild-Nachricht der Webseite → nur Titel, Beschreibung, Link, Bild-Adresse (keine Knöpfe) */
    function tgImage(p) {
        const out = { content: p && p.content ? String(p.content).slice(0, 1000) : '', embeds: [] };
        for (const e of (p && Array.isArray(p.embeds) ? p.embeds : []).slice(0, 1)) {
            if (!e || typeof e !== 'object') continue;
            const x = {};
            if (e.title) x.title = String(e.title).slice(0, 200);
            if (e.description) x.description = String(e.description).slice(0, 800);
            if (/^https:\/\/\S+$/.test(String(e.url || ''))) x.url = String(e.url);
            if (e.image && /^https:\/\/\S+$/.test(String(e.image.url || ''))) x.image = { url: String(e.image.url) };
            out.embeds.push(x);
        }
        return out;
    }

    // ---------- Telegram: 18+-Gruppen nur mit Einladung über die Webseite (🔞 ***, Details: CHANGELOG-NSFW.md) ----------
    /*
     * Die 18+-Gruppen (TELEGRAM_ADULT_CHATS) haben nur Einladungs-Links mit Beitrittsanfrage. Jede Anfrage (chat_join_request) fragt die
     * Webseite („telegram.join18“, signiert): Telegram ↔ GhostID verknüpft, Verified 18+, kein Bann, kein Not-Aus und eine aktive Freischaltung
     * der Person auf der Webseite – sonst ablehnen. Webseite nicht erreichbar → ablehnen (fail closed). Eigene Ampel rot/Safeword → ablehnen.
     * Abgleich alle 5 Minuten, beim Not-Aus (sofort alle raus, ohne Rückfrage) und auf Zuruf der Webseite („tg18_sync“): wen die Webseite nicht
     * mehr nennt („telegram.members18“), entfernt der Bot (ban + unban, eine neue Anfrage geht später). Ohne gültige Antwort wird niemand
     * entfernt, bis zur nächsten erfolgreichen Prüfung. Gruppen-Admins und der Gruppen-Ersteller werden nie entfernt (geht in Telegram auch nicht).
     * Gemerkt (telegram18.json → members): Gruppe → Telegram-ID → Zeitpunkt. telegram.js führt nur aus (tgBind) – entschieden wird hier.
     */
    const TG_SYNC_MS = 5 * 60000, TG_BATCH = 200;
    let tgApi = null, tgLastSync = 0, tgSyncing = null;
    /** telegram.js bindet die Ausführung: { approve, decline, remove (ban+unban), dm, isAdmin } – alle (chatId, userId) */
    function tgBind(api) { tgApi = api || null; }
    const tgKey = chat => String(chat && chat.id);
    function tgRemember(chatId, tid) {
        chatId = String(chatId); tid = String(tid);
        if (!/^-?\d{1,20}$/.test(chatId) || !TG_ID.test(tid)) return false;
        const m = tgs.members[chatId] || (tgs.members[chatId] = {});
        const fresh = !m[tid];
        m[tid] = now(); tgSave();
        return fresh;
    }
    function tgForget(chatId, tid) { const m = tgs.members[String(chatId)]; if (m && m[String(tid)]) { delete m[String(tid)]; if (!Object.keys(m).length) delete tgs.members[String(chatId)]; tgSave(); } }
    async function tgRemove(chatId, tid, why) {
        if (!tgApi) return false;
        // Admins/Ersteller: nie entfernen und vergessen (sonst bei jedem Abgleich erneut gefragt); wird jemand zurückgestuft, meldet chat_member ihn neu (tgSeen)
        try { if (await tgApi.isAdmin(chatId, tid)) { tgForget(chatId, tid); log('Telegram 18+: Admin/Ersteller wird nicht entfernt (' + why + ')'); return false; } } catch (e) { /* unten versuchen */ }
        try { await tgApi.remove(chatId, tid); tgForget(chatId, tid); tgAudit('Telegram 18+: entfernt (' + why + ')'); return true; }
        catch (e) { log('Telegram 18+: Entfernen fehlgeschlagen:', e.message); return false; }
    }
    /** Not-Aus: alle gemerkten Mitglieder sofort entfernen (ohne Rückfrage – der Not-Aus kam von der Webseite) */
    async function tgRemoveAll(why) {
        let n = 0;
        for (const [cid, m] of Object.entries(tgs.members)) for (const tid of Object.keys(m)) if (await tgRemove(cid, tid, why)) n++;
        if (n) log('Telegram 18+: ' + n + ' Mitglied(er) entfernt (' + why + ')');
        return n;
    }
    /** Abgleich mit der Webseite. Ohne gültige Antwort: niemand wird entfernt (fail closed nur für Beitritte) */
    async function tgReconcile(why = 'Abgleich') {
        if (tgSyncing) return tgSyncing;
        tgSyncing = (async () => {
            const ids = [...new Set(Object.values(tgs.members).flatMap(m => Object.keys(m)))].filter(x => TG_ID.test(x));
            if (!ids.length || !tgApi) return { checked: 0, removed: 0 };
            const s = site();
            if (!s) return { checked: 0, removed: 0, error: 'keine Webseiten-Verbindung' };
            const keep = new Set();
            for (let i = 0; i < ids.length; i += TG_BATCH) {
                let r;
                try { r = await s.call('telegram.members18', { ids: ids.slice(i, i + TG_BATCH) }); }
                catch (e) { log('Telegram 18+: Abgleich nicht möglich – niemand wird entfernt:', e.message); return { checked: 0, removed: 0, error: e.message }; }
                if (!r || !Array.isArray(r.keep)) { log('Telegram 18+: Abgleich – unklare Antwort, niemand wird entfernt'); return { checked: 0, removed: 0, error: 'unklare Antwort' }; }
                for (const k of r.keep) keep.add(String(k));
            }
            // nur die geprüften IDs: wer während der Abfrage neu angenommen wurde, ist nicht in ids und bleibt bis zum nächsten Abgleich
            const checked = new Set(ids);
            let removed = 0;
            for (const [cid, m] of Object.entries(tgs.members)) for (const tid of Object.keys(m)) if (checked.has(tid) && !keep.has(tid) && await tgRemove(cid, tid, why)) removed++;
            return { checked: ids.length, removed };
        })();
        try { return await tgSyncing; } finally { tgSyncing = null; }
    }
    /**
     * Beitrittsanfrage (Telegram-Update chat_join_request). Nur für 18+-Gruppen der Weißliste – sonst null (nicht anfassen).
     * true = angenommen, false = abgelehnt.
     */
    async function tgJoinRequest(req) {
        if (!req || !req.chat || !req.from || !tgChatOk(req.chat) || !tgApi) return null;
        const cid = req.chat.id, tid = String(req.from.id || '');
        let ok = false, why = '';
        const w = watch('', 't:' + tid), before = panics;
        if (req.from.is_bot || !TG_ID.test(tid)) why = 'Bots und unbekannte Konten werden nicht aufgenommen.';
        else if (tgPaused(tid, tgDiscordOf(tid))) why = tgPaused(tid, tgDiscordOf(tid));
        else if (!site()) why = 'GhostNode-Webseite nicht verbunden – Beitritt gerade nicht möglich.';
        else {
            try {
                const r = await site().call('telegram.join18', { tg_id: tid, chat_id: String(cid), chat_username: String(req.chat.username || '').slice(0, 64) });
                ok = !!(r && r.approve === true);
                if (!ok) why = String((r && r.text) || 'Beitritt nur mit Freischaltung über die GhostNode-Webseite.').slice(0, 300);
            } catch (e) { ok = false; why = 'GhostNode-Webseite nicht erreichbar – Beitritt gerade nicht möglich, bitte später erneut anfragen.'; }
            /* Erst die frische Prüfung nennt die Discord-ID: ohne sie bliebe Rot/Safeword auf Discord unbemerkt (leerer Zwischenspeicher). Unklar = ablehnen. */
            if (ok && !(await tgVerified(tid, true)).ok) { ok = false; why = 'Prüfung gerade nicht möglich – bitte später erneut anfragen.'; }
            if (ok && (w.stopped() || tgPaused(tid, tgDiscordOf(tid)))) { ok = false; why = tgPaused(tid, tgDiscordOf(tid)) || 'Inzwischen angehalten – bitte später erneut anfragen.'; }
        }
        try {
            if (ok) { await tgApi.approve(cid, tid); tgRemember(cid, tid); tgAudit('Telegram 18+: Beitritt angenommen'); if (before !== panics) await tgRemove(cid, tid, 'Not-Aus während des Beitritts'); }
            else { await tgApi.decline(cid, tid); tgAudit('Telegram 18+: Beitritt abgelehnt'); }
        } catch (e) { log('Telegram 18+: Beitrittsanfrage:', e.message); return false; }
        if (!ok && req.user_chat_id && tgApi.dm) await tgApi.dm(req.user_chat_id, '⛔ Beitritt abgelehnt: ' + why).catch(() => {});
        return ok;
    }
    /**
     * Jemand ist (auf welchem Weg auch immer) in einer 18+-Gruppe aufgetaucht: Nachricht, neues Mitglied, chat_member-Update.
     * Neu bekannte Personen werden sofort geprüft (nicht über eine Anfrage gekommen → sonst sofort raus); Fehler → beim nächsten Abgleich.
     */
    async function tgSeen(chat, user) {
        if (!tgChatOk(chat) || !user || user.is_bot) return;
        const tid = String(user.id || '');
        if (!tgRemember(chat.id, tid) || !site()) return;
        try {
            const r = await site().call('telegram.members18', { ids: [tid] });
            if (r && Array.isArray(r.keep) && !r.keep.map(String).includes(tid)) await tgRemove(chat.id, tid, 'ohne Freischaltung in der Gruppe');
        } catch (e) { /* beim nächsten Abgleich */ }
    }
    /** chat_member-Update: Beitritt → tgSeen, Austritt/Entfernung → vergessen */
    async function tgMemberUpdate(cm) {
        if (!cm || !cm.chat || !cm.new_chat_member || !cm.new_chat_member.user || !tgChatOk(cm.chat)) return;
        const st = cm.new_chat_member.status, u = cm.new_chat_member.user;
        if (st === 'left' || st === 'kicked') { tgForget(cm.chat.id, u.id); return; }
        if (st === 'member' || st === 'restricted') await tgSeen(cm.chat, u);
    }
    const TG_COMMANDS = {
        nsfw: { adult: true, desc: '🔞 Zufälliges Bild (nur freigegebene Gruppen, Verified 18+)' },
        ampel: { adult: false, desc: 'Deine Ampel: gruen, gelb, rot oder aus' },
        safeword: { adult: false, desc: 'Safeword – sofort Pause aller 18+-Funktionen auf Telegram für dich' },
    };
    const tgKnows = name => Object.prototype.hasOwnProperty.call(TG_COMMANDS, String(name || '').toLowerCase());
    /**
     * Telegram-Befehl ausführen. ctx = { chat, user (Telegram-ID), userName } → Discord-artige Nachricht ({content, embeds}) oder null (still).
     * Antworten nur in diesem Chat; 18+-Inhalte nur, wenn tgCheck '' liefert.
     * Rot und Safeword wirken aus jedem Chat und liefern immer eine Antwort (ausführlich nur privat und in 18+-Gruppen, sonst neutral);
     * ob in diesem Chat überhaupt gesendet wird, entscheidet telegram.js beim Senden (Gruppen-Freigabe).
     */
    async function tgRun(name, arg, ctx) {
        name = String(name || '').toLowerCase();
        const light = tgLight(arg);   // vor dem Kürzen: ein „rot“ am Ende darf nicht verloren gehen
        arg = String(arg || '').trim().slice(0, 300);
        const chat = (ctx && ctx.chat) || {}, tid = String((ctx && ctx.user) || '');
        const priv = chat.type === 'private', detail = priv || tgChatOk(chat);
        if (name === 'safeword') {   // geht immer (Schutz)
            if (!TG_ID.test(tid)) return null;
            mark('t:' + tid, true);
            tgs.safe[tid] = now() + 60 * 60000; tgAudit('Safeword (Telegram)'); tgFlush();
            log('Telegram: Safeword genutzt');
            return { content: detail ? '🛑 Safeword angenommen – alle 18+-Funktionen des Bots auf Telegram sind für dich 60 Minuten pausiert. Auf Discord bitte dort ebenfalls /safeword auslösen.' : TG_PAUSED };
        }
        if (name === 'ampel') {
            if (!TG_ID.test(tid)) return null;
            const f = light;
            if (f === 'rot') {   // wirkt wie das Safeword aus jedem Chat
                mark('t:' + tid, true); tgs.lights[tid] = 'rot'; tgAudit('Ampel rot (Telegram)'); tgFlush();
                return { content: detail ? '🔴 Ampel auf rot – alle 18+-Funktionen des Bots auf Telegram sind für dich pausiert. Auf Discord bitte dort ebenfalls /ampel rot auslösen.' : TG_PAUSED };
            }
            if (!detail) return null;   // alles andere bleibt in normalen Gruppen still und ohne Wirkung
            if (f === 'aus') { mark('t:' + tid, true); delete tgs.lights[tid]; tgAudit('Ampel aus (Telegram)'); tgSave(); return { content: 'Ampel ausgeblendet.' }; }
            if (!LIGHTS[f]) return { content: 'So geht es: `/ampel gruen|gelb|rot|aus`' };
            if ((tgs.safe[tid] || 0) > now()) return { content: '⏸ ' + tgPaused(tid, '') };
            // seit dem Eintreffen (vor dem Warten auf die Gruppen-Freigabe) rot, aus, Safeword oder Not-Aus → nichts setzen
            if (ctx.since && ctx.since.stopped()) return { content: '⏸ Inzwischen wurde Ampel, Safeword oder 18+ geändert – diese Farbe wurde nicht gesetzt.' };
            mark('t:' + tid);
            const w = watch('', 't:' + tid);
            // grün/gelb hebt das eigene Rot auf – nur durch die Person selbst; bis die Prüfung durch ist, bleibt das Rot stehen
            const st = await siteState();
            if (!st.on) return { content: '🔞 ' + st.why };
            const v = await tgVerified(tid);
            if (!v.ok) return { content: v.error ? '🔞 GhostNode-Webseite nicht erreichbar – 18+ bleibt solange aus.' : TG_LINK_HINT };
            if (w.changed() || !state.on) return { content: '⏸ Inzwischen wurde Ampel, Safeword oder 18+ geändert – diese Farbe wurde nicht gesetzt.' };
            tgs.lights[tid] = f; tgSave();
            return { content: LIGHTS[f][0] + ' Ampel gesetzt: ' + LIGHTS[f][1] };
        }
        if (name === 'nsfw') {
            const w = ctx.since || watch('', 't:' + tid);
            const still = () => open('') || (tgPaused(tid, tgDiscordOf(tid)) ? '⏸ ' + tgPaused(tid, tgDiscordOf(tid)) : '') || (w.stopped() ? HALTED : '');
            const why = await tgCheck({ chat, user: tid });
            if (why === null) return null;
            if (why) return { content: why };
            if (w.stopped()) return { content: HALTED };
            const words = arg.split(/\s+/).filter(Boolean);
            const prov = words.length && TG_NSFW.includes(words[0].toLowerCase()) ? words.shift().toLowerCase() : 'e621';
            const tags = words.join(' ').slice(0, 200);
            let r;
            try { r = await site().call('img_random', { provider: prov, q: tags, rating: 'nsfw' }); }
            catch (e) { return { content: '⚠ ' + String(e.message || 'Webseite nicht erreichbar.').slice(0, 200) }; }
            const again = await tgCheck({ chat, user: tid });   // Ampel/Safeword/Not-Aus während der Abfrage
            if (again === null) return null;
            if (again) return { content: again };
            if (!r || !r.payload) return { content: '🔍 Nichts gefunden für `' + (tags || '–') + '`.' };
            return Object.assign(tgImage(r.payload), { still });
        }
        return null;
    }

    return { tgLight, boardChanged: updateBoard, COMMANDS, H, EPH, strip, stripRecall, tgKnows, tgRun, tgCheck, tgChatOk, tgBind, tgJoinRequest, tgSeen, tgMemberUpdate, tgReconcile, tgRemoveAll, TG_COMMANDS, tgChats: () => tgList.slice(), onComponent, tick, check, verified, siteState, sitePanic, sendGate, watch, open, channelNsfw, mayConfigure, actions, audit, remember, stripAll, cfg, _test: { vcache, chcache, stripShown, tgvcache, tgs: () => tgs, reset: () => { state = { at: 0, on: false, why: '' }; vcache.clear(); chcache.clear(); tgvcache.clear(); } } };
}

module.exports = { create, COMMANDS, LIGHTS };
