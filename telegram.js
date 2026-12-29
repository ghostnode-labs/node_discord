'use strict';
/*
 * Telegram für GhostBot – Bot API per fetch (ohne Pakete): getUpdates (Long-Polling), sendMessage, Befehle „/befehl“ (auch „/befehl@botname“).
 * Einstellung nur über die Umgebung: TELEGRAM_BOT_TOKEN, optional TELEGRAM_ALLOWED_CHATS (Chat-IDs oder @Namen), TELEGRAM_API (Test).
 * Das Token steht nur in der Adresse der Anfrage und wird nie protokolliert.
 *
 * Gruppen/Supergruppen werden vor dem Antworten bei der Webseite geprüft (signierte Schnittstelle siteapi.js, Aktion „telegram.chat_allowed“;
 * nur „allowed: true“ erlaubt – Fehler/unbekannt = nein, fail closed). Eindeutiges Nein → Gruppe wird verlassen. Direktnachrichten brauchen keine
 * Prüfung (Weißliste harmloser Befehle, siehe platform.js). Kanäle werden ignoriert.
 * 🔞 *** (Details: CHANGELOG-NSFW.md): diese Befehle laufen ausschließlich durch das Tor in adult.js (tgKnows/tgRun) – hier keine eigene Prüfung.
 * Geschrieben nach https://core.telegram.org/bots/api, eigener Code.
 */
const { split, render, TTL, MAX_AGE } = require('./platform');

function create({ cfg = {}, fetchFn, site, platform, adult, log = () => {}, sleep, now }) {
    const f = fetchFn || ((u, o) => fetch(u, o));
    const wait = sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const clock = now || (() => Date.now());
    const token = String(cfg.token || '').trim();
    const api = String(cfg.api || 'https://api.telegram.org').replace(/\/+$/, '');
    const allowed = split(cfg.allowedChats).map(s => s.toLowerCase());
    const st = { enabled: false, connected: false, user: '', chats: 0, lastError: '', lastPoll: 0, reason: '' };
    if (!token) { st.reason = 'TELEGRAM_BOT_TOKEN nicht gesetzt'; return { enabled: false, start() {}, stop() {}, status: () => Object.assign({}, st) }; }
    if (!/^\d{3,20}:[A-Za-z0-9_-]{20,80}$/.test(token)) { st.reason = 'TELEGRAM_BOT_TOKEN hat kein gültiges Format'; log('Telegram aus:', st.reason); return { enabled: false, start() {}, stop() {}, status: () => Object.assign({}, st) }; }
    if (!/^https:\/\/[^\s/]+$/i.test(api) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(api)) { st.reason = 'TELEGRAM_API muss eine https://-Adresse sein'; log('Telegram aus:', st.reason); return { enabled: false, start() {}, stop() {}, status: () => Object.assign({}, st) }; }
    st.enabled = true;
    /** das Token steht in der Adresse – aus jeder Fehlermeldung entfernen, bevor sie protokolliert oder angezeigt wird */
    const hide = t => String(t || '').split(token).join('<token>');

    let stopped = false, running = null, offset = 0, backoff = 1000, botName = '';
    const cache = new Map(), chats = new Set();
    // Verwaltung (rooms.js): gesehene Gruppen merken, Beitritte melden. Gruppen der 18+-Liste werden nie weitergegeben.
    let hooks = {}, botId = 0;
    /** 18+-Liste ODER je dort erkannt (dauerhaft gemerkt, nur die ID) – Umwandlung oder geänderter @Name ändern daran nichts */
    function adultChat(chat) {
        if (adult && adult.tgChatOk && adult.tgChatOk(chat)) { hook('mark', String(chat.id)); return true; }
        return !!(hooks.isAdult && hooks.isAdult(String(chat.id)));
    }
    const group = chat => !!chat && (chat.type === 'group' || chat.type === 'supergroup');
    const hook = (name, ...a) => { try { if (hooks[name]) hooks[name](...a); } catch (e) { log('Telegram: Verwaltung:', e.message); } };
    const wanted = () => !!(hooks.wanted && hooks.wanted());
    /** Gruppe erst merken (Titel, letzter Kontakt, Beitritte), wenn die Freigabe steht – ohne sie dabei zu verlassen */
    const out = new Set();   // Gruppen, die der Bot verlassen hat: eine späte Antwort der Webseite darf sie nicht wieder eintragen
    const approved = async chat => !!(await chatOk(chat, { quiet: true })).ok && !adultChat(chat) && !out.has(String(chat.id));
    const here = id => { out.delete(id); hook('here', id); }, gone = id => { if (out.size < 5000) out.add(id); hook('gone', id); };
    /** läuft nebenher (nicht abwarten): Safeword und Befehle anderer Gruppen dürfen nicht auf die Webseite warten */
    const remember = (chat, neu) => { memo(chat, neu).catch(e => log('Telegram: Verwaltung:', e.message)); };
    async function memo(chat, neu) {
        if (!wanted() || !(await approved(chat))) return;
        hook('seen', chat);
        if (neu && neu.length) hook('joined', String(chat.id), neu);
    }
    async function track(m) {
        const chat = m && m.chat;
        if (!group(chat)) return;
        const secret = adultChat(chat);   // vor der Umwandlung prüfen: sonst ginge die Eigenschaft mit der alten ID verloren
        const moved = m.migrate_to_chat_id ? [String(chat.id), String(m.migrate_to_chat_id)] : m.migrate_from_chat_id ? [String(m.migrate_from_chat_id), String(chat.id)] : null;
        if (moved) {
            const both = secret || adultChat({ id: moved[0], type: 'group' });
            if (both) { hook('mark', moved[0]); hook('mark', moved[1]); }
            out.add(moved[0]); hook('moved', moved[0], moved[1]);
            here(moved[1]);
            if (both) return hook('hide', moved[1]);
            return remember(m.migrate_to_chat_id ? Object.assign({}, chat, { id: Number(moved[1]), type: 'supergroup' }) : chat);   // die neue Gruppe gleich kennen
        }
        if (m.left_chat_member && botId && m.left_chat_member.id === botId) return gone(String(chat.id));
        here(String(chat.id));
        if (secret) return hook('hide', String(chat.id));   // verborgen, aber der Bot ist drin
        if (chat.is_forum && m.is_topic_message && m.message_thread_id && wanted()) topic(chat, m);
        const neu = (Array.isArray(m.new_chat_members) ? m.new_chat_members : []).filter(u => u && !u.is_bot);
        return remember(chat, m.date && clock() - m.date * 1000 > MAX_AGE ? [] : neu.map(u => ({ id: String(u.id), name: u.first_name || u.username || 'neu' })));
    }
    /** Forum-Themen aus Dienstmeldungen merken; jede andere Nachricht darin heißt „benutzt“ */
    function topic(chat, m) {
        const t = { id: m.message_thread_id };
        if (m.forum_topic_created) t.name = String(m.forum_topic_created.name || '');
        else if (m.forum_topic_edited) t.name = String(m.forum_topic_edited.name || '') || undefined;
        else if (m.forum_topic_closed) t.closed = true;
        else if (m.forum_topic_reopened) t.closed = false;
        else t.used = true;
        hook('topic', String(chat.id), t);
    }
    async function call(method, params, o = {}) {
        if (o.before) o.before();
        let r;
        try { r = await f(api + '/bot' + token + '/' + method, { method: 'POST', redirect: 'error', headers: Object.assign(o.form ? {} : { 'Content-Type': 'application/json' }, { 'User-Agent': 'ghostnode-bot' }), body: o.form ? o.form() : JSON.stringify(params || {}), signal: AbortSignal.timeout(o.timeout || 15000) }); }
        catch (e) { throw Object.assign(new Error('Telegram ' + method + ': ' + hide(e && e.message || 'Netzwerkfehler').slice(0, 120)), { unclear: true }); }   // ohne Antwort: vielleicht doch angekommen
        const j = await r.json().catch(() => null);
        if (r.status === 429 || (j && j.error_code === 429)) {
            const sec = Number(j && j.parameters && j.parameters.retry_after) || 2;
            if ((o.tries || 0) < 3 && sec <= 30) { await wait(sec * 1000 + 100); return call(method, params, Object.assign({}, o, { tries: (o.tries || 0) + 1 })); }
            throw Object.assign(new Error('Telegram ' + method + ': HTTP 429'), { status: 429, retryAfter: sec });
        }
        if (!r.ok || !j || !j.ok) throw Object.assign(new Error('Telegram ' + method + ': ' + (j && j.error_code || r.status) + ' ' + hide(j && j.description || '').slice(0, 120)), { status: (j && j.error_code) || r.status, unclear: !j || r.status >= 500 });
        return j.result;
    }

    /** darf der Bot in diesem Chat antworten? Direktnachricht: ja; Gruppe: Webseite muss „allowed: true“ sagen */
    const asking = new Map();
    async function chatOk(chat, o = {}) {   // quiet: nur fragen, nicht verlassen (das bleibt wie bisher dem ersten Befehl vorbehalten)
        if (chat.type === 'private') return { ok: true };
        if (chat.type !== 'group' && chat.type !== 'supergroup') return { ok: false, reason: 'Kanal/unbekannter Chat' };
        const key = String(chat.id), c = cache.get(key);
        const leave = async x => { if (!x.definitive || x.left || o.quiet) return; x.left = true; log('Telegram: Gruppe verlassen (' + x.reason + ')'); await call('leaveChat', { chat_id: chat.id }).catch(e => log('Telegram: Verlassen fehlgeschlagen:', e.message)); };
        if (c && c.until > clock()) { await leave(c); return c; }
        let v;
        if (allowed.length && !(allowed.includes(key) || (chat.username && allowed.includes('@' + String(chat.username).toLowerCase())))) v = { ok: false, reason: 'nicht in TELEGRAM_ALLOWED_CHATS' };
        else if (!site) v = { ok: false, reason: 'Webseiten-Verbindung nicht eingerichtet (BOT_SSO_SECRET)' };
        else {
            try {
                if (!asking.has(key)) asking.set(key, site.call('telegram.chat_allowed', { chat_id: key, type: chat.type, title: String(chat.title || '').slice(0, 255), username: String(chat.username || '').slice(0, 64) }).finally(() => asking.delete(key)));   // viele Nachrichten zugleich = eine Anfrage
                const r = await asking.get(key);
                if (r && r.allowed === true) v = { ok: true };
                else if (r && r.allowed === false) v = { ok: false, definitive: true, reason: 'Webseite sagt nein' };
                else v = { ok: false, reason: 'Webseite: unklare Antwort' };
            } catch (e) { v = { ok: false, reason: 'Webseite: ' + e.message }; }
        }
        v.until = clock() + (v.ok ? TTL.ok : v.definitive ? TTL.no : TTL.unknown);
        cache.set(key, v);
        if (v.definitive) hook('refused', key);
        await leave(v);
        return v;
    }
    async function send(chat, text, html, replyTo, strict, still) {   // still(): '' oder Grund, es doch nicht zu senden (direkt vor jedem Versuch)
        const v = await chatOk(chat);
        if (!v.ok) { log('Telegram: nicht gesendet (' + v.reason + ')'); return false; }
        // Telegram zählt die Länge nach dem Auswerten der Auszeichnung (1–4096): maskiertes HTML darf länger sein und wird nie abgeschnitten
        const p = Object.assign({ chat_id: chat.id, link_preview_options: { is_disabled: true } }, text.length > 4096 ? { text: text.slice(0, 4096) } : { text: html, parse_mode: 'HTML' });
        if (replyTo && chat.type !== 'private') p.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
        const before = body => () => { const why = still && still(); if (why) { body.text = text = why; delete body.parse_mode; } };
        try { await call('sendMessage', p, { before: before(p) }); return true; }
        catch (e) {
            if (/can't parse|entities/i.test(e.message)) { const plain = { chat_id: chat.id, text: text.slice(0, 4000) }; try { await call('sendMessage', plain, { before: before(plain) }); return true; } catch (x) { e = x; } }
            log('Telegram: Senden fehlgeschlagen:', e.message);
            if (strict && e.unclear) throw e;
            return false;
        }
    }
    async function isAdmin(chat, userId) {
        if (chat.type === 'private') return true;
        try { const m = await call('getChatMember', { chat_id: chat.id, user_id: userId }); return m && (m.status === 'creator' || m.status === 'administrator'); } catch (e) { return false; }
    }
    /** AutoMod und „zuletzt gesehen“: nur Angaben zur Nachricht, nichts davon wird gespeichert; true = gelöscht */
    async function screen(m, edited) {
        if (!hooks.message || !wanted() || !group(m.chat) || adultChat(m.chat) || !m.from || (m.date && clock() - (m.edit_date || m.date) * 1000 > MAX_AGE)) return false;
        // Absender ist ein Chat: anonyme Admins (die Gruppe selbst) und Beiträge des verknüpften Kanals zählen nicht als fremd
        const sc = m.sender_chat, foreign = !!sc && sc.id !== m.chat.id && !m.is_automatic_forward;
        const text = String(m.text || m.caption || '');
        const links = (m.entities || m.caption_entities || []).filter(e => e && (e.type === 'text_link' || e.type === 'url')).map(e => e.url || text.slice(e.offset, e.offset + e.length));
        return !!(await hooks.message(String(m.chat.id), { id: m.message_id, edited: !!edited, approved: approved(m.chat), anonymous: !!sc && !foreign, channel: foreign,
            user: foreign ? { id: String(sc.id), name: sc.title || sc.username || 'Kanal' } : { id: String(m.from.id), name: m.from.first_name || m.from.username || '', username: m.from.username || '', bot: !!m.from.is_bot }, text, links }));
    }
    const CONTENT = ['text', 'caption', 'photo', 'video', 'audio', 'voice', 'document', 'sticker', 'animation', 'video_note', 'poll', 'location', 'contact', 'dice', 'venue', 'story', 'game', 'paid_media'];
    /** „/befehl[@bot] Text“ → [_, befehl, bot, Text]; bei /ampel und /safeword zählt auch ein Satzzeichen direkt dahinter („/ampel, rot“, „/safeword!“) */
    const parseCommand = text => { const s = String(text).trim(); return /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{3,64}))?(?:\s+([\s\S]*))?$/.exec(s) || /^\/(ampel|safeword)(?:@([A-Za-z0-9_]{3,64}))?([^\p{L}\p{N}_@\s][\s\S]*)$/iu.exec(s); };
    const textOf = m => (typeof m.text === 'string' ? m.text : typeof m.caption === 'string' ? m.caption : '');
    const forwarded = m => !!(m.forward_origin || m.forward_date || m.forward_from || m.forward_from_chat || m.forward_sender_name);
    const otherBot = r => !!(r[2] && botName && r[2].toLowerCase() !== botName.toLowerCase());
    /** nur Schutz: 'rot', 'safeword' oder '' */
    function protective(text) {
        const r = adult && adult.tgKnows && parseCommand(text);
        if (!r || otherBot(r) || !adult.tgKnows(r[1])) return '';
        const name = r[1].toLowerCase();
        return name === 'safeword' ? 'safeword' : name === 'ampel' && adult.tgLight && adult.tgLight(r[3]) === 'rot' ? 'rot' : '';
    }
    /* Bildunterschrift, bearbeitete und weitergeleitete Nachricht, Schreiben als Gruppe/Kanal: ausschließlich schützend (rot, Safeword) –
     * nie grün, gelb oder aus, nie ein anderer Befehl. */
    const anon = new Map();
    const ANON = 'Das kann ich hier keinem Konto zuordnen. Schreib mir den Befehl bitte als Direktnachricht, dann wirkt er.';
    async function shield(m) {
        const text = textOf(m), kind = protective(text);
        if (!kind) return;
        if (m.sender_chat || !m.from || m.from.is_bot) {   // wer das war, ist unbekannt: nur ein Hinweis, gebremst
            if (!m.sender_chat || m.is_automatic_forward) return;
            const k = m.chat.id + ':' + m.sender_chat.id;
            if (anon.get(k) > clock() - 10000) return;
            if (anon.size > 5000) anon.clear();
            anon.set(k, clock());
            return void (await send(m.chat, ANON, ANON, m.message_id));
        }
        const msg = Object.assign({}, m, { text });
        if (kind === 'safeword') return safeword(msg);
        await answer(msg, 'rot', await adult.tgRun('ampel', 'rot', { chat: m.chat, user: String(m.from.id), userName: String(m.from.username || '') }));
    }
    /** darf diese Nachricht nur schützen? */
    const shieldOnly = m => !!m.sender_chat || typeof m.text !== 'string' || forwarded(m);
    async function onMessage(m) {
        if (!m || !m.chat || !textOf(m)) return;
        if (adult && shieldOnly(m)) {
            const c = parseCommand(textOf(m));
            // weitergeleitete Befehle außerhalb von adult.js laufen wie bisher
            if (m.sender_chat || typeof m.text !== 'string' || (c && adult.tgKnows(c[1]))) return shield(m);
        }
        if (!m.from || m.from.is_bot || typeof m.text !== 'string') return;
        const r = parseCommand(m.text);
        if (!r) return;
        if (r[2] && botName && r[2].toLowerCase() !== botName.toLowerCase()) return;   // gilt einem anderen Bot
        if (m.date && clock() - m.date * 1000 > MAX_AGE) {
            // verspätetes rot/aus schützt trotzdem (wie Safeword, hebt nie etwas auf); verspätetes grün/gelb und alles andere nie
            const light = adult && adult.tgKnows(r[1]) && r[1].toLowerCase() === 'ampel' && adult.tgLight ? adult.tgLight(r[3]) : '';
            // hebt nie ein Rot auf; in normalen Gruppen pausiert es still
            if (light === 'aus') return safeword(m, !(m.chat.type === 'private' || adult.tgChatOk(m.chat)));
            if (light === 'rot') await answer(m, 'rot', await adult.tgRun('ampel', 'rot', { chat: m.chat, user: String(m.from.id), userName: String(m.from.username || '') }));   // wirklich Rot, nicht nur eine Pause
            return;
        }
        const room = 'telegram:' + m.chat.id;
        if (adult && adult.tgKnows(r[1])) {   // 🔞 *** / Ampel / Safeword: nur über adult.js
            // Schutz (rot/aus) wirkt sofort beim Eintreffen; alles andere merkt sich den Stand, bevor auf die Gruppen-Freigabe gewartet wird
            const off = r[1].toLowerCase() === 'ampel' && !!adult.tgLight && ['rot', 'aus'].includes(adult.tgLight(r[3]));
            const since = !off && adult.watch ? adult.watch('', 't:' + m.from.id) : null;
            if (!off && !(await chatOk(m.chat)).ok) return;
            const res = await adult.tgRun(r[1], r[3] || '', { chat: m.chat, user: String(m.from.id), userName: String(m.from.username || ''), since });
            const name = r[1].toLowerCase();
            if (name === 'nsfw') { if (res) { const o = render(res); await send(m.chat, o.text, o.html, m.message_id, false, res.still); } }
            else await answer(m, name === 'ampel' && adult.tgLight ? adult.tgLight(r[3]) : name, res);
            return;
        }
        if (!platform.knows(room, r[1])) return;
        if (!(await chatOk(m.chat)).ok) return;
        chats.add(String(m.chat.id)); st.chats = chats.size;
        const user = { id: String(m.from.id), name: m.from.username || m.from.first_name || 'du' };
        // nur Antworten auf echte Nachrichten: bei Systemmeldungen („X hat Y hinzugefügt“) ist unklar, wer gemeint ist
        const q = m.reply_to_message, reply = q && CONTENT.some(k => q[k] !== undefined) && !q.sender_chat && q.from ? { id: String(q.from.id), name: q.from.first_name || q.from.username || '' } : null;
        const out = await platform.dispatch({ platform: 'telegram', room, private: m.chat.type === 'private', adult: adultChat(m.chat), roomName: m.chat.title || '', user, prefix: '/', reply: async () => reply, isAdmin: () => isAdmin(m.chat, m.from.id) }, r[1], r[3] || '');
        if (out) await send(m.chat, out.text, out.html, m.message_id);
    }
    // je Chat nacheinander, Chats nebeneinander: eine langsame Freigabe oder AutoMod in einer Gruppe hält keine andere auf
    const chains = new Map(), QUEUE = 200;
    let pressing = 0;
    function queue(id, job, keep) {   // keep: nie verwerfen (Zugehörigkeit des Bots; Reihenfolge bleibt)
        let q = chains.get(id);
        if (!q) chains.set(id, q = { p: Promise.resolve(), n: 0 });
        if (!keep && q.n >= QUEUE) { if (!q.full) log('Telegram: Warteschlange eines Chats voll – Nachrichten werden übersprungen'); q.full = true; return q.p; }
        q.n++;
        q.p = q.p.then(job).catch(e => log('Telegram: Nachricht:', e.message)).finally(() => { if (!--q.n) chains.delete(id); });
        return q.p;
    }
    /** /safeword und alle Befehle aus adult.js warten nie hinter anderen Nachrichten (Schutz) */
    function urgent(m) {
        const r = adult && adult.tgKnows && parseCommand(textOf(m));
        return !!r && adult.tgKnows(r[1]) && !otherBot(r);
    }
    /* Eil-Befehle, die etwas freigeben oder holen (/nsfw, /ampel gruen), sind begrenzt: höchstens 8 zugleich, je Person eines.
     * Kein Nachholen (ein späteres Ausführen könnte ein inzwischen gesetztes Rot aufheben). Safeword und Ampel rot/gelb/aus nie begrenzt. */
    const MAX_HEAVY = 8, running18 = new Set(), told = new Map();
    /** holt oder gibt etwas frei: /nsfw und /ampel gruen */
    const isHeavy = text => { const r = parseCommand(text); return !!r && (r[1].toLowerCase() === 'nsfw' || (r[1].toLowerCase() === 'ampel' && !!adult && !!adult.tgLight && adult.tgLight(r[3]) === 'gruen')); };
    async function heavy(m) {
        const who = String(m.from.id);
        const tell = t => {   // kurze Antwort, je Person höchstens alle 10 s
            const k = m.chat.id + ':' + who;
            if (told.get(k) > clock() - 10000 || !(m.chat.type === 'private' || adult.tgChatOk(m.chat))) return;
            if (told.size > 5000) told.clear();
            told.set(k, clock());
            return send(m.chat, t, t, m.message_id);
        };
        // doppelte /nsfw bleiben still; eine Ampel, die nicht gesetzt wird, muss man aber erfahren
        if (running18.has(who)) return /^\/ampel/i.test(m.text.trim()) ? tell('⏳ Dein letzter Befehl läuft noch – Ampel nicht geändert, bitte gleich noch einmal.') : undefined;
        if (running18.size >= MAX_HEAVY) return tell('⏳ Gerade viel los – bitte gleich noch einmal.');
        running18.add(who);
        try { await onMessage(m); } finally { running18.delete(who); }
    }
    // 18+-Schutz (Beitrittsanfragen, Mitglieder): eigene Reihe je Chat, nie verworfen und nie hinter Befehlen oder AutoMod
    const guards = new Map();
    function protect(id, job) {
        const p = (guards.get(id) || Promise.resolve()).then(job).catch(e => log('Telegram: Mitglied:', e.message)).finally(() => { if (guards.get(id) === p) guards.delete(id); });
        guards.set(id, p);
        return p;
    }
    /* Antworten auf Ampel/Safeword: dieselbe Antwort je Chat, Person und Farbe höchstens alle 10 s; wechselt die Farbe der Person, beginnt die
     * Bremse neu (rot – grün – rot bekommt beide Rot-Antworten). Gebremst wird nur hier – die Wirkung ist in tgRun schon eingetreten. Ob der Chat überhaupt etwas bekommt, prüft send() (Gruppen-Freigabe). */
    const answered = new Map(), CAP = 5;   // je Person höchstens CAP Antworten in 10 s, über alle Farben
    async function answer(m, colour, res) {
        if (!res) return;
        const o = render(res), who = String(m.from.id), k = m.chat.id + ':' + o.text;
        let last = answered.get(who);
        if (!last) {
            if (answered.size > 5000) answered.clear();
            answered.set(who, last = { colour, sent: new Map(), times: [] });
        }
        if (last.colour !== colour) { last.colour = colour; last.sent.clear(); }
        const t = clock();
        last.times = last.times.filter(x => x > t - 10000);
        if (last.sent.get(k) > t - 10000 || last.times.length >= CAP) return;
        if (last.sent.size > 100) last.sent.clear();
        last.sent.set(k, t); last.times.push(t);
        if (!(await send(m.chat, o.text, o.html, m.message_id, false, res.still))) { last.sent.delete(k); last.times = last.times.filter(x => x !== t); }   // nichts gesendet zählt nicht
    }
    /** /safeword: die Wirkung tritt sofort und jedes Mal ein; quiet: ohne Antwort (verspätetes „aus“ in normalen Gruppen) */
    async function safeword(m, quiet) {
        const r = parseCommand(m.text);
        const res = await adult.tgRun('safeword', (r && r[1].toLowerCase() === 'safeword' && r[3]) || '', { chat: m.chat, user: String(m.from.id), userName: String(m.from.username || '') });
        if (!quiet) await answer(m, 'safeword', res);
    }
    async function adultSeen(m) {
        if (!(adult && m.chat && adult.tgChatOk(m.chat))) return;
        const who = [m.from].concat(Array.isArray(m.new_chat_members) ? m.new_chat_members : []).filter(Boolean);
        for (const p of who) await adult.tgSeen(m.chat, p).catch(e => log('Telegram: Mitglied:', e.message));
    }
    /** Tickets (tickets.js): → true = gehört zum Ticket. Schutzbefehle haben immer Vorrang und gehen nie dorthin. */
    async function ticket(m) {
        if (!hooks.ticket || !wanted() || !m.chat || (m.chat.type !== 'private' && !group(m.chat)) || protective(textOf(m)) || (group(m.chat) && adultChat(m.chat))) return false;
        return !!(await hooks.ticket(m, botName));
    }
    async function onCallback(q) {
        const m = q.message, ok = text => call('answerCallbackQuery', Object.assign({ callback_query_id: q.id }, text ? { text: String(text).slice(0, 190) } : {})).catch(() => {});
        if (!hooks.callback || !wanted() || !m || !group(m.chat) || adultChat(m.chat) || !q.from || q.from.is_bot) return ok();
        if (!(await approved(m.chat))) return ok();
        return ok(await hooks.callback(String(m.chat.id), { data: String(q.data || ''), message: m.message_id, user: { id: String(q.from.id), name: q.from.first_name || q.from.username || '' } }));
    }
    /** → fertig, wenn alles aus diesem Abruf abgearbeitet ist (der Abruf selbst wartet nicht darauf) */
    function handle(updates) {
        const waits = [];
        for (const u of updates) {
            offset = Math.max(offset, Number(u.update_id) + 1);
            // 🔞 *** Beitrittsanfragen und Mitglieder der 18+-Gruppen: entschieden wird nur in adult.js (Webseite fragen), hier nur ausgeführt
            if (adult && u.chat_join_request) { const r = u.chat_join_request; waits.push(protect(String(r.chat && r.chat.id), () => adult.tgJoinRequest(r))); continue; }
            if (adult && u.chat_member) { const r = u.chat_member; waits.push(protect(String(r.chat && r.chat.id), () => adult.tgMemberUpdate(r))); continue; }
            if (u.callback_query) {   // Knopfdrücke nicht einreihen (Eintragen dauert nichts); bei extremem Andrang freundlich vertrösten
                const q = u.callback_query;
                if (pressing >= 1000) { call('answerCallbackQuery', { callback_query_id: q.id, text: 'Gerade viel los – bitte gleich noch einmal drücken.' }).catch(() => {}); continue; }
                pressing++; waits.push(onCallback(q).catch(e => log('Telegram: Knopf:', e.message)).finally(() => { pressing--; })); continue;
            }
            if (u.my_chat_member) {   // Bot hinzugefügt oder entfernt – in der Reihenfolge der Gruppe, sonst tragen ältere Nachrichten sie wieder ein
                const c = u.my_chat_member.chat, now2 = u.my_chat_member.new_chat_member;
                if (group(c)) {
                    waits.push(queue(String(c.id), () => {
                        if (!now2 || now2.status === 'left' || now2.status === 'kicked' || (now2.status === 'restricted' && now2.is_member === false)) gone(String(c.id));
                        else { here(String(c.id)); if (adultChat(c)) hook('hide', String(c.id)); else remember(c); }
                    }, true));
                }
                continue;
            }
            if (u.edited_message) {
                const m = u.edited_message;
                if (m.chat && protective(textOf(m))) waits.push(shield(m).catch(e => log('Telegram: Schutz:', e.message)));   // sofort, nur schützend
                waits.push(queue(String(m.chat && m.chat.id), () => screen(m, true))); continue;
            }
            if (!u.message) continue;
            const m = u.message;
            const id = String(m.chat && m.chat.id), eil = urgent(m);
            if (adult && m.chat && adult.tgChatOk(m.chat)) waits.push(protect(id, () => adultSeen(m)));
            const safe = eil && !shieldOnly(m) && m.from && !m.from.is_bot && parseCommand(m.text)[1].toLowerCase() === 'safeword';
            if (safe) waits.push(safeword(m).catch(e => log('Telegram: Safeword:', e.message)));
            else if (eil) waits.push((m.from && isHeavy(m.text) ? heavy(m) : onMessage(m)).catch(e => log('Telegram: Befehl:', e.message)));
            // Eil-Befehle laufen zusätzlich durch die normale Reihe (AutoMod, Flut) – sie sind keine Umgehung
            waits.push(queue(id, async () => {
                await track(m).catch(e => log('Telegram: Verwaltung:', e.message));
                if (await screen(m).catch(e => { log('Telegram: AutoMod:', e.message); return false; })) return;
                if (!eil && !(await ticket(m).catch(e => { log('Telegram: Ticket:', e.message); return true; }))) await onMessage(m).catch(e => log('Telegram: Befehl:', e.message));
            }));
        }
        return Promise.all(waits);
    }
    async function loop() {
        while (!stopped) {
            try {
                const ups = await call('getUpdates', { offset: offset || undefined, timeout: 30, allowed_updates: ['message', 'edited_message', 'chat_join_request', 'chat_member', 'my_chat_member', 'callback_query'] }, { timeout: 45000 });
                st.connected = true; st.lastError = ''; st.lastPoll = clock(); backoff = 1000;
                handle(ups || []).catch(e => log('Telegram:', e.message));
            } catch (e) {
                st.connected = false; st.lastError = e.message;
                if (e.status === 401 || e.status === 404) { log('Telegram: Token ungültig – Telegram bleibt aus.'); st.enabled = false; st.reason = 'Token ungültig'; return; }
                log('Telegram: Abruf-Fehler:', e.message);
                await wait(e.status === 429 ? Math.min((e.retryAfter || 5) * 1000, 60000) : backoff); backoff = Math.min(backoff * 2, 60000);
            }
        }
    }
    async function start() {
        if (running) return running;
        running = (async () => {
            for (;;) {
                if (stopped) return;
                try { const me = await call('getMe'); botName = String(me.username || ''); botId = Number(me.id) || 0; st.user = botName ? '@' + botName : ''; break; }
                catch (e) {
                    st.lastError = e.message;
                    if (e.status === 401 || e.status === 404) { log('Telegram: Token ungültig – Telegram bleibt aus.'); st.enabled = false; st.reason = 'Token ungültig'; return; }
                    log('Telegram: getMe fehlgeschlagen:', e.message); await wait(backoff); backoff = Math.min(backoff * 2, 60000);
                }
            }
            log('Telegram verbunden als', st.user);
            const base = platform.describe().map(([c, d]) => ({ command: c, description: d.slice(0, 250) })).concat([{ command: 'befehl', description: 'Eigene Befehle dieses Chats verwalten' }]);
            const ac = adult ? adult.TG_COMMANDS : {}, pick = f => Object.keys(ac).filter(f).map(c => ({ command: c, description: ac[c].desc.slice(0, 250) }));
            // die globale Liste sehen auch normale Gruppen: Safeword dort ohne Hinweis auf 18+
            await call('setMyCommands', { commands: base.concat(pick(c => c === 'safeword').map(c => Object.assign(c, { description: 'Safeword – sofort Pause für dich' }))) }).catch(e => log('Telegram: Befehlsliste:', e.message));
            // 🔞 *** nur in den freigegebenen Gruppen in der Befehlsliste (Telegram-Bereich „chat“) – nie global, nie in Direktnachrichten
            for (const id of adult ? adult.tgChats() : []) await call('setMyCommands', { commands: base.concat(pick(() => true)), scope: { type: 'chat', chat_id: /^-?\d+$/.test(id) ? Number(id) : id } }).catch(e => log('Telegram: Befehlsliste (Gruppe):', e.message));
            await loop();
        })().catch(e => log('Telegram: beendet:', e.message));
        return running;
    }
    // 🔞 *** Ausführung für adult.js (Beitrittsanfragen, Entfernen aus den 18+-Gruppen) – nur Telegram-Aufrufe, keine Entscheidung
    const cid = c => (/^-?\d+$/.test(String(c)) ? Number(c) : c);
    if (adult && adult.tgBind) adult.tgBind({
        approve: (c, u) => call('approveChatJoinRequest', { chat_id: cid(c), user_id: Number(u) }),
        decline: (c, u) => call('declineChatJoinRequest', { chat_id: cid(c), user_id: Number(u) }),
        async remove(c, u) {   // ban + sofort unban: raus, aber eine neue Beitrittsanfrage geht später wieder
            await call('banChatMember', { chat_id: cid(c), user_id: Number(u), revoke_messages: false });
            await call('unbanChatMember', { chat_id: cid(c), user_id: Number(u), only_if_banned: true });
        },
        dm: (chatId, text) => call('sendMessage', { chat_id: cid(chatId), text: String(text).slice(0, 1000), link_preview_options: { is_disabled: true } }),
        async isAdmin(c, u) { const m = await call('getChatMember', { chat_id: cid(c), user_id: Number(u) }); return !!m && (m.status === 'creator' || m.status === 'administrator'); },
    });
    /**
     * Verwaltung aus dem Dashboard. Vor JEDER Aktion frisch: getChat, 18+-Liste, Freigabe der Webseite (chatOk) – im Zweifel nein.
     * ref = gemerkte Gruppe { id, type, title, username }
     */
    async function lookup(ref) {
        let c;
        try { c = await call('getChat', { chat_id: cid(ref.id) }); }
        catch (e) {
            if (/chat not found|kicked|not a member|upgraded to a supergroup/i.test(e.message) || e.status === 403) gone(String(ref.id));
            return { ok: false, error: e.message };
        }
        if (adultChat(c) || adultChat(ref)) { hook('hide', String(ref.id)); return { ok: false, hidden: true, error: 'Unbekannte Gruppe' }; }
        if (!group(c)) return { ok: false, error: 'Keine Gruppe' };
        const v = await chatOk(c);
        if (!v.ok) { if (v.definitive) gone(String(ref.id)); return { ok: false, error: 'Nicht freigegeben (' + v.reason + ')' }; }
        return { ok: true, chat: c };
    }
    async function guarded(ref, fn) {
        const l = await lookup(ref);
        if (!l.ok) return { ok: false, error: l.error };
        try { await fn(l.chat); return { ok: true }; } catch (e) { return { ok: false, error: e.message, unclear: !!e.unclear }; }
    }
    /** Moderation: nur Aufrufe der Bot-API; wer was darf, entscheidet moderation.js */
    const rightsOf = m => ({ admin: !!m && (m.status === 'creator' || m.status === 'administrator'), creator: !!m && m.status === 'creator', delete: !!(m && (m.status === 'creator' || m.can_delete_messages)), restrict: !!(m && (m.status === 'creator' || m.can_restrict_members)) });
    const OFF = ['can_send_messages', 'can_send_audios', 'can_send_documents', 'can_send_photos', 'can_send_videos', 'can_send_video_notes', 'can_send_voice_notes', 'can_send_polls', 'can_send_other_messages', 'can_add_web_page_previews'];
    // Aufheben laut Bot-API: „Pass True for all permissions to lift restrictions“ (Grundrechte der Gruppe gelten weiter)
    const ALL = OFF.concat('can_react_to_messages', 'can_edit_tag', 'can_change_info', 'can_invite_users', 'can_pin_messages', 'can_manage_topics');
    const who = (chat, uid) => ({ chat_id: chat.id, user_id: Number(uid) });
    const mod = {
        async ready(ref) { const l = await lookup(ref); return l.ok ? { ok: true, room: l.chat } : { ok: false, error: l.error }; },
        async member(chat, uid) {
            const m = await call('getChatMember', who(chat, uid));
            return Object.assign(rightsOf(m), { bot: Number(uid) === botId, name: (m.user && (m.user.first_name || m.user.username)) || '', username: (m.user && m.user.username) || '', status: m.status || '', until: Number(m.until_date) || 0, left: m.status === 'left' || m.status === 'kicked' || (m.status === 'restricted' && m.is_member === false) });
        },
        async self(chat) { return rightsOf(await call('getChatMember', who(chat, botId))); },
        botId: () => String(botId),
        async admins(chat) { return (await call('getChatAdministrators', { chat_id: chat.id }) || []).map(m => ({ id: String(m.user.id), name: m.user.first_name || m.user.username || '', username: m.user.username || '', role: m.status === 'creator' ? 'Ersteller' : m.custom_title || 'Admin', bot: !!m.user.is_bot })); },
        mute(chat, uid, until) {
            if (chat.type !== 'supergroup') throw new Error('Stummschalten geht nur in Supergruppen.');
            return call('restrictChatMember', Object.assign(who(chat, uid), { permissions: Object.fromEntries(OFF.map(k => [k, false])), use_independent_chat_permissions: true, until_date: until }));
        },
        unmute(chat, uid) {
            if (chat.type !== 'supergroup') throw new Error('Stummschalten geht nur in Supergruppen.');
            return call('restrictChatMember', Object.assign(who(chat, uid), { permissions: Object.fromEntries(ALL.map(k => [k, true])), use_independent_chat_permissions: true }));
        },
        /** entfernen; in normalen Gruppen reicht banChatMember (unbanChatMember gibt es dort nicht) → { stillBanned } */
        async kick(chat, uid) {
            await call('banChatMember', who(chat, uid));
            if (chat.type !== 'supergroup') return {};
            try { await call('unbanChatMember', Object.assign(who(chat, uid), { only_if_banned: true })); return {}; }
            catch (e) { log('Telegram: Bann nach dem Entfernen nicht aufgehoben:', e.message); return { stillBanned: true }; }
        },
        removeMany: (chat, ids) => call('deleteMessages', { chat_id: chat.id, message_ids: ids }),
        ban: (chat, uid) => call('banChatMember', who(chat, uid)),
        unban: (chat, uid) => call('unbanChatMember', Object.assign(who(chat, uid), { only_if_banned: true })),
        remove: (chat, msgId) => call('deleteMessage', { chat_id: chat.id, message_id: msgId }),
    };
    // ---- Gruppen gestalten (struktur.js, tickets.js, vorlagen.js): nur Aufrufe; geprüft wird davor mit mod.ready() ----
    const struct = {
        connected: () => st.connected,
        botId: () => String(botId),
        chat: id => call('getChat', { chat_id: cid(id) }),
        member: (chat, uid) => call('getChatMember', who(chat, uid)),
        admins: chat => call('getChatAdministrators', { chat_id: chat.id }),
        setTitle: (chat, title) => call('setChatTitle', { chat_id: chat.id, title }),
        setDescription: (chat, description) => call('setChatDescription', { chat_id: chat.id, description }),
        setPhoto: (chat, img) => call('setChatPhoto', {}, { form: () => { const x = new FormData(); x.set('chat_id', String(chat.id)); x.set('photo', new Blob([img.data], { type: img.type }), 'bild.' + img.ext); return x; }, timeout: 30000 }),
        createLink: (chat, p) => call('createChatInviteLink', Object.assign({ chat_id: chat.id }, p)),
        revokeLink: (chat, link) => call('revokeChatInviteLink', { chat_id: chat.id, invite_link: link }),
        promote: (chat, uid, rights) => call('promoteChatMember', Object.assign(who(chat, uid), rights)),
        adminTitle: (chat, uid, title) => call('setChatAdministratorCustomTitle', Object.assign(who(chat, uid), { custom_title: title })),
        createTopic: (chat, name) => call('createForumTopic', { chat_id: chat.id, name }),
        renameTopic: (chat, id, name) => call('editForumTopic', { chat_id: chat.id, message_thread_id: id, name }),
        closeTopic: (chat, id) => call('closeForumTopic', { chat_id: chat.id, message_thread_id: id }),
        reopenTopic: (chat, id) => call('reopenForumTopic', { chat_id: chat.id, message_thread_id: id }),
        /** reiner Text (keine Formatierung), auch in ein Thema */
        text: (chatId, text, thread) => call('sendMessage', Object.assign({ chat_id: cid(chatId), text: String(text).slice(0, 4096), link_preview_options: { is_disabled: true } }, thread ? { message_thread_id: thread } : {})),
    };
    const keyboard = rows => ({ inline_keyboard: (rows || []).map(r => r.map(b => ({ text: b.text, callback_data: b.data }))) });
    const admin = {
        mod,
        struct,
        /** Nachricht mit Knöpfen → { ok, id } */
        async post(ref, msg, buttons) {
            let id = 0;
            const r = await guarded(ref, async chat => { const m = await call('sendMessage', Object.assign({ chat_id: chat.id, text: msg.html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }, buttons ? { reply_markup: keyboard(buttons) } : {})); id = m && m.message_id; });
            return Object.assign(r, { id });
        },
        buttons: (ref, messageId, rows) => guarded(ref, chat => call('editMessageReplyMarkup', { chat_id: chat.id, message_id: messageId, reply_markup: keyboard(rows) })),
        bind(h) { hooks = h || {}; },
        /** frischer Stand einer Gruppe oder null (dann nicht anzeigen) */
        async info(ref) {
            const l = await lookup(ref);
            if (!l.ok) return null;
            const id = cid(ref.id), out = { title: String(l.chat.title || ''), username: String(l.chat.username || ''), type: l.chat.type, forum: !!l.chat.is_forum, members: null, admin: false, rights: {} };
            try { out.members = await call('getChatMemberCount', { chat_id: id }); } catch (e) { /* nur Zusatz */ }
            try { const m = await call('getChatMember', { chat_id: id, user_id: botId }); out.admin = !!m && m.status === 'administrator'; if (out.admin) out.rights = { delete: !!m.can_delete_messages, restrict: !!m.can_restrict_members, pin: !!m.can_pin_messages }; } catch (e) { /* nur Zusatz */ }
            return out;
        },
        /** msg = { text, html } (platform.render) */
        send: (ref, msg) => guarded(ref, async chat => { if (!(await send(chat, msg.text, msg.html, undefined, true))) throw new Error('Senden fehlgeschlagen.'); }),
        poll: (ref, q) => guarded(ref, chat => call('sendPoll', { chat_id: chat.id, question: q.question, options: q.options.map(t => ({ text: t })), is_anonymous: !!q.anonymous, allows_multiple_answers: !!q.multi })),
        leave: ref => guarded(ref, async chat => { await call('leaveChat', { chat_id: chat.id }); gone(String(ref.id)); }),
        /** Zustellung einer Erinnerung in den Chat, in dem sie gestellt wurde (auch Direktnachricht); gleiche Freigabe-Prüfung wie jede Antwort */
        async deliver(ref, msg, mention) {
            let chat;
            try { chat = await call('getChat', { chat_id: cid(ref.id) }); }   // frisch: die Freigabe kann am @Namen hängen
            catch (e) { log('Telegram: Erinnerung wartet:', e.message); return false; }   // nichts gesendet → später erneut
            return send(chat, msg.text, (mention ? '<a href="tg://user?id=' + Number(mention) + '">Du</a>: ' : '') + msg.html, undefined, true);
        },
    };
    return { enabled: true, start, stop() { stopped = true; }, status: () => Object.assign({}, st), admin, _t: { onMessage, chatOk, handle, call, cache, setName(n) { botName = n; }, setId(n) { botId = n; } } };
}

module.exports = { create };
