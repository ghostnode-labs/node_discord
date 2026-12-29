'use strict';
/*
 * GhostChat (Matrix) für GhostBot – Matrix Client-Server-API per fetch (ohne Pakete): /sync mit since-Token (Long-Polling),
 * Einladungen annehmen, Befehle „!befehl …“, Antworten als m.notice. Nur unverschlüsselte Räume.
 * Einstellungen nur über die Umgebung: MATRIX_HOMESERVER, MATRIX_TOKEN (Access-Token des Bot-Kontos), optional MATRIX_ALLOWED_ROOMS.
 *
 * 🔞-SCHUTZ (fail closed): der Bot darf nie in einem 🔞-Raum sein und dort nie senden. Geprüft wird
 *   (a) der Raum-Zustand „dev.ghostnode-labs.adult“ (Zustandsschlüssel „“; ist das Ereignis vorhanden, egal mit welchem Inhalt → Raum gesperrt),
 *   (b) die Webseite über die signierte Schnittstelle (siteapi.js, Aktion „matrix.room_allowed“, nur „allowed: true“ erlaubt),
 *   (c) Verschlüsselung (m.room.encryption) → Raum wird nicht bedient.
 * Jede Prüfung, die fehlschlägt, ist ein „Nein“: kein Beitritt, kein Senden. Eindeutiges Nein (🔞 / Webseite sagt nein / verschlüsselt) → Raum verlassen.
 * Geschrieben nach der Matrix-Spezifikation (https://spec.matrix.org/v1.11/client-server-api/), eigener Code.
 */
const crypto = require('crypto');
const { split, TTL, MAX_AGE } = require('./platform');

const ADULT_EVENT = 'dev.ghostnode-labs.adult';
const ENC = 'm.room.encryption';
const FILTER = JSON.stringify({
    presence: { not_types: ['*'] }, account_data: { not_types: ['*'] },
    room: { ephemeral: { not_types: ['*'] }, account_data: { not_types: ['*'] }, timeline: { limit: 30, types: ['m.room.message', 'm.room.member', 'm.reaction', 'm.room.redaction', ENC, ADULT_EVENT] }, state: { types: [ENC, ADULT_EVENT] } },
});

function create({ cfg = {}, fetchFn, site, platform, log = () => {}, sleep, now }) {
    const f = fetchFn || ((u, o) => fetch(u, o));
    const wait = sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const clock = now || (() => Date.now());
    const base = String(cfg.homeserver || '').trim().replace(/\/+$/, '');
    const token = String(cfg.token || '').trim();
    const allowed = split(cfg.allowedRooms);
    const okBase = /^https:\/\/[^\s/]+$/i.test(base) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(base);
    const st = { enabled: false, connected: false, user: '', rooms: 0, lastError: '', lastSync: 0, reason: '' };
    if (!base && !token) { st.reason = 'MATRIX_HOMESERVER/MATRIX_TOKEN nicht gesetzt'; return off(); }
    if (!base || !token) { st.reason = 'MATRIX_HOMESERVER und MATRIX_TOKEN müssen beide gesetzt sein'; log('GhostChat (Matrix) aus:', st.reason); return off(); }
    if (!okBase) { st.reason = 'MATRIX_HOMESERVER muss eine https://-Adresse sein'; log('GhostChat (Matrix) aus:', st.reason); return off(); }
    st.enabled = true;
    function off() { return { enabled: false, start() {}, stop() {}, status: () => Object.assign({}, st) }; }

    let me = '', since = '', stopped = false, backoff = 1000, running = null;
    // je Raum nacheinander, Räume nebeneinander; begrenzt, statt Nachrichten bei Andrang ungeprüft zu überspringen
    const chains = new Map(), QUEUE = 200;
    function queue(id, job) {
        let q = chains.get(id);
        if (!q) chains.set(id, q = { p: Promise.resolve(), n: 0 });
        if (q.n >= QUEUE) { if (!q.full) log('GhostChat: Warteschlange eines Raums voll – Nachrichten werden übersprungen'); q.full = true; return q.p; }
        q.n++;
        q.p = q.p.then(job).catch(e => log('GhostChat: Nachricht:', e.message)).finally(() => { if (!--q.n) chains.delete(id); });
        return q.p;
    }
    const joined = new Set(), cache = new Map(), pending = new Map();
    let hooks = {};   // Verwaltung (rooms.js): Beitritte und verlassene Räume
    const hook = (name, ...a) => { try { if (hooks[name]) hooks[name](...a); } catch (e) { log('GhostChat: Verwaltung:', e.message); } };

    async function hs(method, path, body, o = {}) {
        // ohne Antwort oder Serverfehler: vielleicht doch angekommen (jede Sendung hat eine neue txnId – nicht wiederholen)
        const unclear = e => Object.assign(e, { unclear: true });
        const r = await f(base + '/_matrix/client/v3' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'User-Agent': 'ghostnode-bot' },
            body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(o.timeout || 15000) }).catch(e => { throw unclear(e); });
        const j = await r.json().catch(() => null);
        if (r.status === 429 && (o.tries || 0) < 3) { await wait(Math.min(Number(j && j.retry_after_ms) || 2000, 30000) + 100); return hs(method, path, body, Object.assign({}, o, { tries: (o.tries || 0) + 1 })); }
        if (!r.ok) throw Object.assign(new Error('Matrix ' + method + ' ' + path.split('?')[0].replace(/\/(![^/]+|%21[^/]+)/g, '/<Raum>') + ': HTTP ' + r.status + (j && j.errcode ? ' ' + j.errcode : '')), { status: r.status, errcode: j && j.errcode, unclear: r.status >= 500 });
        if (j === null) throw Object.assign(new Error('Matrix ' + method + ' ' + path.split('?')[0].replace(/\/(![^/]+|%21[^/]+)/g, '/<Raum>') + ': keine JSON-Antwort – ist MATRIX_HOMESERVER die Adresse des Homeservers (matrix.<domain>, nicht chat.<domain>)?'), { status: r.status });
        return j;
    }
    const rid = id => encodeURIComponent(id);
    /** Zustandsereignis mit leerem Schlüssel: Inhalt, oder null wenn es das nicht gibt (M_NOT_FOUND); jeder andere Fehler wirft → „unklar“ */
    async function state(roomId, type) {
        try { return (await hs('GET', '/rooms/' + rid(roomId) + '/state/' + encodeURIComponent(type) + '/')) || {}; }
        catch (e) { if (e.status === 404 && e.errcode === 'M_NOT_FOUND') return null; throw e; }
    }
    /** nicht mehr bedienen (Merkliste, Meldungen an die Verwaltung) */
    function forgetRoom(roomId, why) {
        joined.delete(roomId); st.rooms = joined.size; if (why === '🔞-Raum') hook('hide', roomId); hook('gone', roomId); cache.set(roomId, { ok: false, definitive: true, until: clock() + TTL.no, reason: why });
    }
    /** → wirft, wenn der Bot danach noch im Raum ist („nicht (mehr) im Raum“ zählt als verlassen) */
    async function leaveCall(roomId) {
        try { await hs('POST', '/rooms/' + rid(roomId) + '/leave', {}); }
        catch (e) { if (e.status !== 403 && e.status !== 404) throw e; }
        await hs('POST', '/rooms/' + rid(roomId) + '/forget', {}).catch(() => {});
    }
    /** Schutz (vet, Abgleich): sofort nicht mehr bedienen, dann verlassen → false, wenn das Verlassen scheiterte */
    async function leave(roomId, why) {
        forgetRoom(roomId, why);
        if (why !== 'über das Dashboard') hook('locked', roomId);
        try { await leaveCall(roomId); log('GhostChat: Raum verlassen/abgelehnt (' + why + ')'); return true; }
        catch (e) { log('GhostChat: Verlassen fehlgeschlagen:', e.message); return false; }
    }
    /** eigenen Wunsch: erst verlassen, erst bei Erfolg vergessen – sonst Fehler */
    async function drop(roomId, why) { await leaveCall(roomId); forgetRoom(roomId, why); log('GhostChat: Raum verlassen (' + why + ')'); }
    function websiteArg(roomId, extra) { return Object.assign({ room_id: roomId }, extra || {}); }
    async function siteAllowed(roomId, extra) {
        if (!site) return { ok: false, definitive: false, reason: 'Webseiten-Verbindung nicht eingerichtet (BOT_SSO_SECRET)' };
        let r;
        try { r = await site.call('matrix.room_allowed', websiteArg(roomId, extra)); } catch (e) { return { ok: false, definitive: false, reason: 'Webseite: ' + e.message }; }
        if (r && r.allowed === true) return { ok: true };
        if (r && r.allowed === false) return { ok: false, definitive: true, reason: 'Webseite sagt nein' + (r.reason ? ' (' + String(r.reason).slice(0, 80) + ')' : '') };
        return { ok: false, definitive: false, reason: 'Webseite: unklare Antwort' };
    }
    async function roomInfo(roomId) {
        const o = {};
        try { const a = await state(roomId, 'm.room.canonical_alias'); if (a && a.alias) o.alias = String(a.alias).slice(0, 255); } catch (e) { /* nur Zusatz */ }
        try { const n = await state(roomId, 'm.room.name'); if (n && n.name) o.name = String(n.name).slice(0, 255); } catch (e) { /* nur Zusatz */ }
        return o;
    }
    /** darf der Bot in diesem (beigetretenen) Raum arbeiten? Ergebnis wird kurz gemerkt; Fehler → nie „ja“ */
    async function vet(roomId, opts = {}) {
        const c = cache.get(roomId);
        if (c && c.until > clock() && !opts.fresh) return c;
        let v;
        try {
            if (await state(roomId, ADULT_EVENT)) v = { ok: false, definitive: true, reason: '🔞-Raum' };
            else if (await state(roomId, ENC)) v = { ok: false, definitive: true, reason: 'verschlüsselter Raum' };
            else {
                const info = await roomInfo(roomId);
                if (allowed.length && !(allowed.includes(roomId) || (info.alias && allowed.includes(info.alias)))) v = { ok: false, definitive: false, reason: 'nicht in MATRIX_ALLOWED_ROOMS' };
                else v = await siteAllowed(roomId, info);
            }
        } catch (e) { v = { ok: false, definitive: false, reason: 'Prüfung fehlgeschlagen: ' + e.message }; }
        v.until = clock() + (v.ok ? TTL.ok : v.definitive ? TTL.no : TTL.unknown);
        cache.set(roomId, v);
        if (!v.ok && v.definitive) hook('locked', roomId);
        if (!v.ok && ((v.definitive && opts.leave) || opts.leave === 'any')) await leave(roomId, v.reason);
        return v;
    }
    const roomKey = roomId => 'matrix:' + roomId;

    async function send(roomId, out) {
        const v = await vet(roomId);
        if (!v.ok) { log('GhostChat: nicht gesendet (' + v.reason + ')'); return false; }
        // m.mentions leer: Antworten (auch eigene Befehle mit „@room“ im Text) lösen nie Erwähnungen/Raum-Benachrichtigungen aus
        const body = { msgtype: 'm.notice', 'm.mentions': {}, body: out.text.slice(0, 8000), format: 'org.matrix.custom.html', formatted_body: out.html.slice(0, 12000).replace(/\n/g, '<br>') };
        try { await hs('PUT', '/rooms/' + rid(roomId) + '/send/m.room.message/' + crypto.randomUUID(), body); return true; }
        catch (e) { log('GhostChat: Senden fehlgeschlagen:', e.message); return false; }
    }
    /** Machtstufe ≥ 50 (Moderation) – ab Raumversion 12 haben die Ersteller (m.room.create: sender + additional_creators) unbegrenzte Stufe
     *  und stehen nicht in m.room.power_levels. Fehler → nein. */
    async function isAdmin(roomId, user) {
        try {
            const all = await hs('GET', '/rooms/' + rid(roomId) + '/state');   // ganzer Zustand (Spezifikation: Liste mit sender)
            if (!Array.isArray(all)) return false;
            const get = t => all.find(e => e && e.type === t && e.state_key === '');
            const ce = get('m.room.create'), cc = (ce && ce.content) || {};
            if (ce && Number(cc.room_version) >= 12 && (ce.sender === user || (Array.isArray(cc.additional_creators) && cc.additional_creators.includes(user)))) return true;
            const p = (get('m.room.power_levels') || {}).content; if (!p || typeof p !== 'object') return false;
            const u = p.users && typeof p.users === 'object' && Object.prototype.hasOwnProperty.call(p.users, user) ? p.users[user] : p.users_default;
            const lv = Number(u === undefined ? 0 : u);
            return Number.isFinite(lv) && lv >= 50;
        } catch (e) { return false; }
    }
    /** AutoMod und „zuletzt gesehen“; true = gelöscht. Nichts vom Inhalt wird gespeichert. */
    const wanted = () => !!(hooks.wanted && hooks.wanted());
    /*
     * Formatierte Fassung Zeichen für Zeichen (linear, auch bei bösartigen Mustern): sichtbarer Text und Link-Ziele.
     * Ein Tag beginnt bei „<“ vor Buchstabe, „/“, „!“ oder „?“ und endet am ersten „>“ außerhalb von Anführungszeichen, ein Kommentar bei „-->“;
     * bleibt etwas offen, zählt es als Text. Eigene Umsetzung.
     */
    const COMMENT_END = /--!?>/g;
    const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '\u00ad', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', zwj: '\u200d', zwnj: '\u200c' };
    const BLOCK = /^\/?(br|p|div|li|ul|ol|h[1-6]|blockquote|tr|td|pre)(?![a-z0-9])/i;
    // Zahlen-Zeichen auch ohne Semikolon (so lesen es Browser)
    const decode = t => t.replace(/&(?:(#x[0-9a-f]{1,6}|#[0-9]{1,7});?|([a-z]{2,6});)/gi, (m, num, e) => (num ? String.fromCodePoint(Math.min(num[1] === 'x' || num[1] === 'X' ? parseInt(num.slice(2), 16) : Number(num.slice(1)), 0x10ffff)) : Object.prototype.hasOwnProperty.call(ENTITY, e) ? ENTITY[e] : m));
    const href = v => { const u = decode(v).replace(/[\t\n\r]/g, '').trim(); return u.startsWith('//') ? 'https:' + u : u; };
    function parseHtml(h) {
        const src = String(h || ''), out = [], links = [], n = src.length;
        let i = 0, plain = 0;
        while (i < n) {
            if (src[i] !== '<' || !/[a-z/!?]/i.test(src[i + 1] || '')) { i++; continue; }
            let end = -1;
            const comment = src.startsWith('<!--', i);
            if (comment) {   // Ende: „-->“, „--!>“ oder sofort „<!-->“
                if (src.startsWith('<!-->', i)) end = i + 4; else if (src.startsWith('<!--->', i)) end = i + 5;
                else { COMMENT_END.lastIndex = i + 4; const hit = COMMENT_END.exec(src); end = hit ? hit.index + hit[0].length - 1 : -1; }
            }
            else {
                let quote = '', eq = false;
                for (let j = i + 1; j < n; j++) {
                    const c = src[j];
                    if (quote) { if (c === quote) quote = ''; continue; }
                    if (c === '>') { end = j; break; }
                    if (eq && (c === '"' || c === "'")) { quote = c; eq = false; continue; }
                    if (c === '=') eq = true; else if (c !== ' ' && c !== '\n' && c !== '\t' && c !== '\r') eq = false;
                }
            }
            if (end < 0) break;   // offen: der Rest ist Text
            out.push(src.slice(plain, i));
            if (!comment) {
                const tag = src.slice(i + 1, end);
                if (BLOCK.test(tag)) out.push(' ');
                if (/^a[\s/]/i.test(tag)) for (const m of tag.matchAll(/([^\s=\/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) if (m[1].toLowerCase() === 'href') links.push(href(m[2] || m[3] || m[4] || ''));
            }
            i = plain = end + 1;
        }
        out.push(src.slice(plain));
        return { text: decode(out.join('')), links: links.filter(u => /^https?:/i.test(u) && !/^https:\/\/matrix\.to\//i.test(u)) };
    }
    const visible = h => parseHtml(h).text;

    /** beantwortetes Ereignis (einmal je Antwort geladen) oder null */
    const parents = new Map();
    function parentEvent(roomId, id) {
        const k = roomId + ' ' + id;
        if (!parents.has(k)) {
            if (parents.size > 200) parents.clear();
            parents.set(k, hs('GET', '/rooms/' + rid(roomId) + '/event/' + encodeURIComponent(id)).catch(() => { parents.delete(k); return null; }));
            const t = setTimeout(() => parents.delete(k), 30000); if (t.unref) t.unref();   // Inhalt nicht länger als nötig im Speicher
        }
        return parents.get(k);
    }
    const squeeze = t => String(t || '').replace(/\s+/g, ' ').trim();
    /** Zitat-Rückfall „> <@wer> …“ am Anfang → [zitierter Text, Rest] */
    function splitQuote(body) {
        if (!/^> (\* )?<@[^>\n]+>/.test(body)) return ['', body];
        const lines = body.split('\n'); let i = 0;
        while (i < lines.length && lines[i].startsWith('>')) i++;
        return [lines.slice(0, i).map((l, n) => l.slice(2).replace(n ? /^$/ : /^(\* )?<@[^>\n]+> ?/, '')).join('\n'), lines.slice(i).join('\n').replace(/^\n+/, '')];
    }
    /** erstes <mx-reply>…</mx-reply> → [Anfang, Länge] – gesucht, nicht mit Abstands-Muster (sonst quadratisch) */
    function findQuote(h) {
        const a = h.search(/<mx-reply>/i), n = a < 0 ? -1 : h.slice(a).search(/<\/mx-reply>/i);
        return n < 0 ? [-1, 0] : [a, n + 11];
    }
    const noQuote = h => { const [a, len] = findQuote(h); return a < 0 ? h : h.slice(0, a) + h.slice(a + len); };
    /**
     * Inhalt ohne Zitat der beantworteten Nachricht, je Ereignis nur einmal berechnet. Entfernt wird nur, was wirklich mit ihr
     * übereinstimmt – selbst gebaute Zitate (oder eine nicht ladbare Nachricht) zählen als eigener Text.
     * Ohne Heim-Server wird nichts nachgeladen (Verhalten wie bisher: Rückfall nach seiner Form entfernen).
     */
    const stripped = new WeakMap();
    function own(roomId, c) {
        if (!stripped.has(c)) stripped.set(c, strip(roomId, c));
        return stripped.get(c);
    }
    async function strip(roomId, c) {
        const rel = c['m.relates_to'] && c['m.relates_to']['m.in_reply_to'];
        const body = String(c.body || ''), formatted = String(c.formatted_body || '');
        if (!rel) return c;
        if (!wanted()) return Object.assign({}, c, { body: splitQuote(body)[1], formatted_body: noQuote(formatted) });
        const [a, len] = findQuote(formatted);
        if (!rel.event_id || (!/^> /.test(body) && a < 0)) return c;
        const p = await parentEvent(roomId, rel.event_id), pc = p && p.content;
        if (!pc || typeof pc.body !== 'string') return c;
        const out = Object.assign({}, c);
        const [quoted, rest] = splitQuote(body), original = squeeze(splitQuote(pc.body)[1]);
        if (quoted && squeeze(quoted) === original) out.body = rest;
        if (a >= 0) {
            const inner = squeeze(visible(formatted.slice(a + 10, a + len - 11))), want = [original, squeeze(visible(noQuote(String(pc.formatted_body || ''))))].filter(Boolean);
            if (want.some(w => inner.endsWith(w) && /^(In reply to\s*@\S+)?\s*$/.test(inner.slice(0, inner.length - w.length)))) out.formatted_body = formatted.slice(0, a) + formatted.slice(a + len);
        }
        return out;
    }
    async function screen(roomId, ev) {
        if (!hooks.message || !wanted() || ev.sender === me || !ev.sender || (ev.origin_server_ts && clock() - ev.origin_server_ts > MAX_AGE)) return false;
        let c = ev.content || {};
        const edited = !!(c['m.relates_to'] && c['m.relates_to'].rel_type === 'm.replace');
        if (edited && c['m.new_content']) c = c['m.new_content']; else if (ev.content) c = await own(roomId, ev.content);
        const h = parseHtml(c.formatted_body);
        return !!(await hooks.message(roomId, { id: ev.event_id, edited, user: { id: ev.sender, name: String(ev.sender).replace(/^@/, '').split(':')[0] }, text: String(c.body || ''), html: () => h.text, links: h.links, approved: vet(roomId).then(v => v.ok && joined.has(roomId)) }));
    }
    async function onMessage(roomId, ev) {
        if (ev.sender === me || !ev.sender || ev.type !== 'm.room.message') return;
        const c = await own(roomId, ev.content || {});
        if (!['m.text', 'm.emote'].includes(c.msgtype) || typeof c.body !== 'string') return;
        if (c['m.relates_to'] && c['m.relates_to'].rel_type === 'm.replace') return;
        const old = !!ev.origin_server_ts && clock() - ev.origin_server_ts > MAX_AGE;
        const tk = hooks.ticket && wanted() && /^!ticket(?:\s+([\s\S]*))?$/i.exec(c.body.trim());   // Tickets (tickets.js): Schließen ohne Altersgrenze und Bremse
        if (tk && await hooks.ticket(roomId, ev, String(tk[1] || '').trim(), old)) return;
        if (old) return;
        const m = /^!([A-Za-z0-9_]{1,32})(?:\s+([\s\S]*))?$/.exec(c.body.trim());
        if (!m || !platform.knows(roomKey(roomId), m[1])) return;
        if (!(await vet(roomId)).ok) return;   // 🔞 / verschlüsselt / Webseite: bevor irgendetwas berechnet wird
        const user = { id: ev.sender, name: String(ev.sender).replace(/^@/, '').split(':')[0] };
        const rel = c['m.relates_to'] || {};   // in Threads verweist der Rückfall nur auf die letzte Nachricht: keine echte Antwort
        const parent = rel.is_falling_back !== true && rel['m.in_reply_to'] && rel['m.in_reply_to'].event_id;
        const reply = async () => {
            if (!parent) return null;
            const e = await hs('GET', '/rooms/' + rid(roomId) + '/event/' + encodeURIComponent(parent));
            return e && e.sender ? { id: e.sender, name: String(e.sender).replace(/^@/, '').split(':')[0] } : null;
        };
        const out = await platform.dispatch({ platform: 'matrix', room: roomKey(roomId), user, prefix: '!', reply, isAdmin: () => isAdmin(roomId, ev.sender) }, m[1], m[2] || '');
        if (out) await send(roomId, out);
    }

    // ---- Einladungen ----
    async function handleInvite(roomId, inv) {
        const evs = (inv && inv.invite_state && inv.invite_state.events) || [];
        if (evs.some(e => e.type === ADULT_EVENT)) return decline(roomId, '🔞-Raum');
        if (evs.some(e => e.type === ENC)) return decline(roomId, 'verschlüsselter Raum (GhostBot unterstützt nur unverschlüsselte Räume)');
        const mem = evs.find(e => e.type === 'm.room.member' && e.state_key === me), alias = (evs.find(e => e.type === 'm.room.canonical_alias') || { content: {} }).content.alias, name = (evs.find(e => e.type === 'm.room.name') || { content: {} }).content.name;
        if (allowed.length && !(allowed.includes(roomId) || (alias && allowed.includes(alias)))) return decline(roomId, 'nicht in MATRIX_ALLOWED_ROOMS');
        const v = await siteAllowed(roomId, { inviter: mem && mem.sender, alias, name, stage: 'invite' });
        if (!v.ok) {
            if (v.definitive) return decline(roomId, v.reason);
            if (!pending.has(roomId) && pending.size >= 50) return decline(roomId, 'zu viele offene Einladungen');
            const p = pending.get(roomId) || { inv, tries: 0 };
            if (++p.tries > 10) { pending.delete(roomId); return decline(roomId, 'Prüfung blieb ohne Antwort'); }
            p.next = clock() + 60000; pending.set(roomId, p); log('GhostChat: Einladung wartet (' + v.reason + ')');
            return;
        }
        pending.delete(roomId);
        try { await hs('POST', '/join/' + rid(roomId), {}); } catch (e) { log('GhostChat: Beitritt fehlgeschlagen:', e.message); return; }
        joined.add(roomId); st.rooms = joined.size;
        const after = await vet(roomId, { fresh: true, leave: 'any' });   // nach dem Beitritt Zustand lesen: im Zweifel sofort wieder raus
        if (after.ok) log('GhostChat: Raum beigetreten');
    }
    async function decline(roomId, why) {
        pending.delete(roomId);
        log('GhostChat: Einladung abgelehnt (' + why + ')');
        try { await hs('POST', '/rooms/' + rid(roomId) + '/leave', {}); } catch (e) { log('GhostChat: Ablehnen fehlgeschlagen:', e.message); }
    }
    async function retryPending() { for (const [id, p] of [...pending]) if (p.next <= clock()) await handleInvite(id, p.inv).catch(e => log('GhostChat:', e.message)); }

    // ---- /sync ----
    async function handleSync(j, initial) {
        const rooms = j.rooms || {};
        for (const id of Object.keys(rooms.leave || {})) { joined.delete(id); cache.delete(id); hook('gone', id); }
        for (const [id, inv] of Object.entries(rooms.invite || {})) await handleInvite(id, inv).catch(e => log('GhostChat: Einladung:', e.message));
        await retryPending();
        for (const [id, r] of Object.entries(rooms.join || {})) {
            joined.add(id);
            const evs = [].concat((r.state && r.state.events) || [], (r.timeline && r.timeline.events) || []);
            if (evs.some(e => e.type === ADULT_EVENT)) { await leave(id, '🔞-Raum'); continue; }
            if (evs.some(e => e.type === ENC)) { await leave(id, 'verschlüsselter Raum'); continue; }
            hook('here', id);
            if (initial) continue;   // alte Nachrichten nicht nachträglich beantworten
            for (const e of (r.timeline && r.timeline.events) || []) {
                if (e.type === 'm.room.member') {   // neu beigetreten (nicht: Name/Bild geändert)
                    const c = e.content || {}, prev = (e.unsigned && e.unsigned.prev_content) || {};
                    if ((c.membership === 'leave' || c.membership === 'ban') && e.state_key && e.state_key !== me) hook('parted', id, e.state_key, e.origin_server_ts);
                    if (c.membership === 'join' && prev.membership !== 'join' && e.state_key && e.state_key !== me && !(e.origin_server_ts && clock() - e.origin_server_ts > MAX_AGE))
                        hook('joined', id, [{ id: e.state_key, name: String(c.displayname || e.state_key.replace(/^@/, '').split(':')[0]).slice(0, 60) }]);
                    continue;
                }
                if (e.type === 'm.reaction') {
                    const rel = (e.content || {})['m.relates_to'];
                    if (rel && rel.rel_type === 'm.annotation' && e.sender !== me && wanted()) queue(id, async () => { if ((await vet(id)).ok && joined.has(id)) hook('reaction', id, { event: e.event_id, target: String(rel.event_id), key: String(rel.key), user: { id: e.sender, name: String(e.sender).replace(/^@/, '').split(':')[0] } }); });
                    continue;
                }
                if (e.type === 'm.room.redaction') { const t = e.redacts || (e.content || {}).redacts; if (t && wanted()) queue(id, () => hook('unreact', id, String(t), e.sender)); continue; }
                if (e.type !== 'm.room.message') continue;
                if (e.sender !== me && wanted()) hook('activity', id);
                if (wanted()) vet(id).then(v => { if (v.ok && joined.has(id)) hook('seen', id); }).catch(() => {});   // erst nach der Freigabe merken
                queue(id, () => screen(id, e).then(gone => (gone ? null : onMessage(id, e))));
            }
        }
        st.rooms = joined.size;
        if (initial) { for (const id of [...joined]) { if (stopped) break; await vet(id, { leave: true }); } }   // schon beigetretene Räume einmal prüfen
    }
    async function loop() {
        while (!stopped) {
            try {
                const q = new URLSearchParams({ timeout: since ? '30000' : '0', filter: FILTER });
                if (since) q.set('since', since);
                const j = await hs('GET', '/sync?' + q.toString(), undefined, { timeout: 70000 });
                const initial = !since;
                if (!st.connected) hook('online');   // Verbindung steht (wieder): aufgeschobene Aufgaben gleich versuchen
                since = String(j.next_batch || since); backoff = 1000; st.connected = true; st.lastError = ''; st.lastSync = clock();
                await handleSync(j, initial);
            } catch (e) {
                st.connected = false; st.lastError = e.message;
                if (e.status === 401 || e.status === 403) { log('GhostChat: Token ungültig – Matrix bleibt aus.'); st.enabled = false; st.reason = 'Token ungültig'; return; }
                log('GhostChat: Sync-Fehler:', e.message);
                await wait(backoff); backoff = Math.min(backoff * 2, 60000);
            }
        }
    }
    async function start() {
        if (running) return running;
        running = (async () => {
            for (;;) {
                if (stopped) return;
                try { const w = await hs('GET', '/account/whoami'); me = String(w.user_id || ''); st.user = me; if (!me) throw new Error('keine Benutzer-ID'); break; }
                catch (e) {
                    st.lastError = e.message;
                    if (e.status === 401 || e.status === 403) { log('GhostChat: Token ungültig – Matrix bleibt aus.'); st.enabled = false; st.reason = 'Token ungültig'; return; }
                    log('GhostChat: Anmeldung beim Homeserver fehlgeschlagen:', e.message); await wait(backoff); backoff = Math.min(backoff * 2, 60000);
                }
            }
            log('GhostChat (Matrix) verbunden als', me);
            await loop();
        })().catch(e => log('GhostChat: beendet:', e.message));
        return running;
    }
    // ---- Verwaltung aus dem Dashboard: vor JEDER Aktion frisch prüfen (vet); 🔞-/verschlüsselte/nicht freigegebene Räume gibt es hier nicht ----
    async function guarded(roomId, fn) {
        if (!joined.has(roomId)) return { ok: false, error: 'Unbekannter Raum' };
        const v = await vet(roomId, { fresh: true, leave: true });
        if (!v.ok) return { ok: false, error: v.reason === '🔞-Raum' ? 'Unbekannter Raum' : 'Nicht freigegeben (' + v.reason + ')' };
        try { const r = await fn(); return { ok: true, id: r && r.event_id }; } catch (e) { return { ok: false, error: e.message, unclear: !!e.unclear }; }
    }
    const put = (roomId, type, content) => hs('PUT', '/rooms/' + rid(roomId) + '/send/' + type + '/' + crypto.randomUUID(), content);
    /** Machtstufen live aus dem ganzen Zustand; Ersteller ab Raumversion 12 stehen über allen */
    async function levels(roomId) {
        const all = await hs('GET', '/rooms/' + rid(roomId) + '/state');
        if (!Array.isArray(all)) throw new Error('Raum-Zustand nicht lesbar.');
        const get = t => all.find(e => e && e.type === t && e.state_key === '');
        const ce = get('m.room.create'), cc = (ce && ce.content) || {}, p = Object.assign({}, (get('m.room.power_levels') || {}).content);
        const creators = ce && Number(cc.room_version) >= 12 ? [ce.sender].concat(Array.isArray(cc.additional_creators) ? cc.additional_creators : []) : [];
        const num = (v, d) => (v === undefined || !Number.isFinite(Number(v)) ? d : Number(v));
        const users = p.users && typeof p.users === 'object' ? p.users : {};
        const of = u => (creators.includes(u) ? Infinity : num(Object.prototype.hasOwnProperty.call(users, u) ? users[u] : undefined, num(p.users_default, 0)));
        const events = p.events && typeof p.events === 'object' ? p.events : {};
        return { p, users, of, need: { kick: num(p.kick, 50), ban: num(p.ban, 50), delete: num(p.redact, 50), mute: num(events['m.room.power_levels'], num(p.state_default, 50)), send: num(events['m.room.message'], num(p.events_default, 0)) } };
    }
    /** check(l): Regeln auf genau dem Stand prüfen, der geschrieben wird (wirft = nichts tun); danach Kontrolllesen */
    async function setLevel(roomId, uid, level, check) {
        const l = await levels(roomId);
        if (check) check(l);
        const users = Object.assign({}, l.users), prev = Object.prototype.hasOwnProperty.call(users, uid) ? users[uid] : null;
        if (level === null) delete users[uid]; else users[uid] = level;
        await hs('PUT', '/rooms/' + rid(roomId) + '/state/m.room.power_levels/', Object.assign({}, l.p, { users }));
        if (check) {
            let after;
            try { after = (await levels(roomId)).users; } catch (e) { throw Object.assign(new Error('Unklar, ob die Änderung übernommen wurde.'), { unclear: true }); }
            if ((Object.prototype.hasOwnProperty.call(after, uid) ? after[uid] : null) !== level) throw Object.assign(new Error('Die Änderung wurde nicht übernommen (inzwischen anders gesetzt).'), { unclear: true });
        }
        return prev;
    }
    const post = (roomId, what, uid, reason) => hs('POST', '/rooms/' + rid(roomId) + '/' + what, Object.assign({ user_id: uid }, reason ? { reason } : {}));
    const mod = {
        async ready(roomId) {
            if (!joined.has(roomId)) return { ok: false, error: 'Unbekannter Raum' };
            const v = await vet(roomId, { fresh: true, leave: true });
            return v.ok ? { ok: true, room: roomId } : { ok: false, error: v.reason === '🔞-Raum' ? 'Unbekannter Raum' : 'Nicht freigegeben (' + v.reason + ')' };
        },
        levels, setLevel,
        async membership(roomId, uid) {
            try { const m = await hs('GET', '/rooms/' + rid(roomId) + '/state/m.room.member/' + encodeURIComponent(uid)); return String((m && m.membership) || ''); }
            catch (e) { if (e.status === 404) return ''; throw e; }
        },
        botId: () => me,
        async members(roomId) { const m = await hs('GET', '/rooms/' + rid(roomId) + '/joined_members'); return Object.entries((m && m.joined) || {}).map(([id, x]) => ({ id, name: String((x && x.display_name) || id.replace(/^@/, '').split(':')[0]).slice(0, 60) })); },
        kick: (roomId, uid, reason) => post(roomId, 'kick', uid, reason),
        ban: (roomId, uid, reason) => post(roomId, 'ban', uid, reason),
        unban: (roomId, uid) => post(roomId, 'unban', uid),
        remove: (roomId, eventId) => hs('PUT', '/rooms/' + rid(roomId) + '/redact/' + encodeURIComponent(eventId) + '/' + crypto.randomUUID(), { reason: 'AutoMod' }),
    };
    // ---- Räume gestalten (struktur.js, tickets.js, vorlagen.js): nur Aufrufe; geprüft wird davor mit mod.ready() ----
    async function media(path, init) {
        const r = await f(base + '/_matrix' + path, Object.assign({ signal: AbortSignal.timeout(20000) }, init, { headers: Object.assign({ Authorization: 'Bearer ' + token, 'User-Agent': 'ghostnode-bot' }, init && init.headers) }));
        if (!r.ok) throw Object.assign(new Error('Matrix Medien: HTTP ' + r.status), { status: r.status });
        return r;
    }
    const statePath = (roomId, type, key) => '/rooms/' + rid(roomId) + '/state/' + encodeURIComponent(type) + '/' + encodeURIComponent(key || '');
    const struct = {
        bot: () => me, server: () => me.split(':').slice(1).join(':'),
        restricted: () => allowed.length > 0, connected: () => st.connected,
        /** Zustandsereignis oder null (gibt es nicht); jeder andere Fehler wirft */
        async state(roomId, type, key) {
            try { return (await hs('GET', statePath(roomId, type, key))) || {}; }
            catch (e) { if (e.status === 404 && e.errcode === 'M_NOT_FOUND') return null; throw e; }
        },
        putState: (roomId, type, content, key) => hs('PUT', statePath(roomId, type, key), content),
        async upload(data, type) {
            const r = await media('/media/v3/upload', { method: 'POST', headers: { 'Content-Type': type }, body: data });
            const j = await r.json().catch(() => null);
            if (!j || !/^mxc:\/\//.test(String(j.content_uri))) throw new Error('Hochladen fehlgeschlagen.');
            return String(j.content_uri);
        },
        /** kleines Vorschaubild als data:-Adresse oder '' */
        async thumb(mxc) {
            const m = /^mxc:\/\/([A-Za-z0-9.\-:\[\]]{1,255})\/([A-Za-z0-9_-]{1,255})$/.exec(String(mxc));
            if (!m) return '';
            const r = await media('/client/v1/media/thumbnail/' + encodeURIComponent(m[1]) + '/' + m[2] + '?width=64&height=64&method=scale', { method: 'GET' });
            const type = String((r.headers && r.headers.get('content-type')) || '').split(';')[0].trim();
            if (!/^image\/(png|jpeg|webp|gif)$/.test(type) || Number(r.headers.get('content-length') || 0) > 65536) return '';
            const b = Buffer.from(await r.arrayBuffer());
            return b.length && b.length <= 65536 ? 'data:' + type + ';base64,' + b.toString('base64') : '';
        },
        async create(body) {
            const r = await hs('POST', '/createRoom', body, { timeout: 30000 });
            const id = String((r && r.room_id) || '');
            if (!id) throw Object.assign(new Error('Keine Raum-Kennung erhalten.'), { unclear: true });
            joined.add(id); st.rooms = joined.size; cache.delete(id);
            return id;
        },
        /** frisch angelegter Raum: nur per Einladung, unverschlüsselt, nicht gesperrt → '' oder der Grund */
        async check(roomId) {
            try {
                if (await state(roomId, ENC)) return 'Der Server erzwingt Verschlüsselung – GhostBot kann solche Räume nicht bedienen.';
                if (await state(roomId, ADULT_EVENT)) return 'Der Raum ist gesperrt.';
                if (((await state(roomId, 'm.room.join_rules')) || {}).join_rule !== 'invite') return 'Der Raum wäre nicht nur per Einladung zugänglich.';
            } catch (e) {
                const c = cache.get(roomId);
                return c && !c.ok && /verschl/.test(c.reason) ? 'Der Server erzwingt Verschlüsselung – GhostBot kann solche Räume nicht bedienen.' : 'Der neue Raum ließ sich nicht prüfen (' + e.message + ').';
            }
            const v = await vet(roomId, { fresh: true });
            return v.ok && joined.has(roomId) ? '' : 'Der neue Raum ist nicht freigegeben (' + (v.reason || 'verlassen') + ').';
        },
        /** eigenen Raum wieder aufgeben */
        drop: roomId => drop(roomId, 'Anlegen zurückgenommen'),
        /** Antwort mit der gemerkten Freigabe (Ablehnungen) */
        reply: (roomId, out) => send(roomId, out),
        ok: async roomId => (await vet(roomId)).ok,
        invite: (roomId, uid) => hs('POST', '/rooms/' + rid(roomId) + '/invite', { user_id: uid }),
        /** gibt es Nachrichten von anderen? Fehler wirft (unbekannt) */
        async used(roomId) {
            // „end“ heißt: es gibt Älteres – weiterlesen, begrenzt; bleibt etwas ungelesen, gilt der Raum als benutzt
            let from = '';
            for (let page = 0; page < 5; page++) {
                const r = await hs('GET', '/rooms/' + rid(roomId) + '/messages?dir=b&limit=100' + (from ? '&from=' + encodeURIComponent(from) : ''));
                if (!r || !Array.isArray(r.chunk)) return true;
                if (r.chunk.some(e => e && ['m.room.message', 'm.room.encrypted', 'm.sticker'].includes(e.type) && e.sender !== me)) return true;
                if (!r.end) return false;
                if (r.end === from) return true;
                from = r.end;
            }
            return true;
        },
        /** Kinder eines Space (mit gültigem Verweis) */
        async children(roomId) {
            const all = await hs('GET', '/rooms/' + rid(roomId) + '/state');
            if (!Array.isArray(all)) throw new Error('Raum-Zustand nicht lesbar.');
            return all.filter(e => e && e.type === 'm.space.child' && e.content && Array.isArray(e.content.via)).map(e => e.state_key);
        },
        /** wer ist beigetreten oder eingeladen (ohne den Bot) */
        async people(roomId) {
            const all = await hs('GET', '/rooms/' + rid(roomId) + '/state');
            if (!Array.isArray(all)) throw new Error('Raum-Zustand nicht lesbar.');
            const of = m => all.filter(e => e && e.type === 'm.room.member' && e.state_key !== me && e.content && e.content.membership === m).map(e => e.state_key);
            return { joined: of('join'), invited: of('invite') };
        },
    };
    const admin = {
        mod,
        struct,
        bind(h) { hooks = h || {}; },
        /** nur geprüfte Räume (vet, kurz gemerkt) */
        async list() {
            const out = [];
            for (const id of [...joined]) if ((await vet(id, { leave: true })).ok) out.push(id);
            return out;
        },
        async info(roomId) {
            if (!joined.has(roomId) || !(await vet(roomId, { leave: true })).ok) return null;
            const i = await roomInfo(roomId), out = { title: i.name || i.alias || roomId, alias: i.alias || '', space: false, members: null, admin: false, level: 0, rights: {} };
            try { const c = await state(roomId, 'm.room.create'); out.space = !!c && c.type === 'm.space'; } catch (e) { /* nur Zusatz */ }
            try { const m = await hs('GET', '/rooms/' + rid(roomId) + '/joined_members'); out.members = Object.keys((m && m.joined) || {}).length; } catch (e) { /* nur Zusatz */ }
            try {
                const p = (await state(roomId, 'm.room.power_levels')) || {};
                out.level = p.users && Object.prototype.hasOwnProperty.call(p.users, me) ? Number(p.users[me]) : Number(p.users_default || 0);
                if (await isAdmin(roomId, me)) { out.admin = true; out.level = Math.max(out.level, 50); }
                const need = (k, d) => (p[k] === undefined ? d : Number(p[k]));
                out.rights = { send: out.level >= need('events_default', 0), delete: out.level >= need('redact', 50), restrict: out.level >= need('kick', 50) && out.level >= need('ban', 50) };
            } catch (e) { /* nur Zusatz */ }
            return out;
        },
        /** msg = { text, html }; opts.mention = Benutzer-ID, die (als einzige) angepingt wird */
        send: (roomId, msg, opts = {}) => guarded(roomId, () => put(roomId, 'm.room.message', { msgtype: 'm.notice', 'm.mentions': opts.mention ? { user_ids: [opts.mention] } : {}, body: msg.text.slice(0, 8000),
            format: 'org.matrix.custom.html', formatted_body: msg.html.replace(/\n/g, '<br>') })),
        /** Reaktion vorgeben (Teilnahme, Abstimmung) */
        react: (roomId, eventId, key) => guarded(roomId, () => put(roomId, 'm.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: eventId, key } })),
        /** Umfrage nach MSC3381 (noch nicht in der Spezifikation; Element zeigt die „unstable“-Form) – mit Textrückfall für andere Clients */
        poll: (roomId, q) => guarded(roomId, () => put(roomId, 'org.matrix.msc3381.poll.start', {
            'm.mentions': {},
            'org.matrix.msc1767.text': q.question + '\n' + q.options.map((o, i) => (i + 1) + '. ' + o).join('\n'),
            'org.matrix.msc3381.poll.start': { kind: 'org.matrix.msc3381.poll.' + (q.anonymous ? 'undisclosed' : 'disclosed'), max_selections: q.multi ? q.options.length : 1,
                question: { 'org.matrix.msc1767.text': q.question }, answers: q.options.map((o, i) => ({ id: 'a' + (i + 1), 'org.matrix.msc1767.text': o })) },
        })),
        leave: roomId => guarded(roomId, async () => { await drop(roomId, 'über das Dashboard'); }),
        /** Zustellung einer Erinnerung in den Raum, in dem sie gestellt wurde */
        async deliver(ref, msg, mention) {
            const r = await admin.send(ref.id, msg, { mention });
            if (r.unclear) throw Object.assign(new Error(r.error), { unclear: true });
            return r.ok;
        },
    };
    return { enabled: true, start, stop() { stopped = true; }, status: () => Object.assign({}, st), admin, _t: { vet, send, handleInvite, handleSync, onMessage, state, cache, joined, setMe(x) { me = x; }, hs } };
}

module.exports = { create, ADULT_EVENT };
