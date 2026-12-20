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

    let stopped = false, running = null, offset = 0, backoff = 1000, botName = '', active = 0;
    const cache = new Map(), chats = new Set();

    async function call(method, params, o = {}) {
        let r;
        try { r = await f(api + '/bot' + token + '/' + method, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'User-Agent': 'ghostnode-bot' }, body: JSON.stringify(params || {}), signal: AbortSignal.timeout(o.timeout || 15000) }); }
        catch (e) { throw new Error('Telegram ' + method + ': ' + hide(e && e.message || 'Netzwerkfehler').slice(0, 120)); }
        const j = await r.json().catch(() => null);
        if (r.status === 429 || (j && j.error_code === 429)) {
            const sec = Number(j && j.parameters && j.parameters.retry_after) || 2;
            if ((o.tries || 0) < 3 && sec <= 30) { await wait(sec * 1000 + 100); return call(method, params, Object.assign({}, o, { tries: (o.tries || 0) + 1 })); }
            throw Object.assign(new Error('Telegram ' + method + ': HTTP 429'), { status: 429, retryAfter: sec });
        }
        if (!r.ok || !j || !j.ok) throw Object.assign(new Error('Telegram ' + method + ': ' + (j && j.error_code || r.status) + ' ' + hide(j && j.description || '').slice(0, 120)), { status: (j && j.error_code) || r.status });
        return j.result;
    }

    /** darf der Bot in diesem Chat antworten? Direktnachricht: ja; Gruppe: Webseite muss „allowed: true“ sagen */
    async function chatOk(chat) {
        if (chat.type === 'private') return { ok: true };
        if (chat.type !== 'group' && chat.type !== 'supergroup') return { ok: false, reason: 'Kanal/unbekannter Chat' };
        const key = String(chat.id), c = cache.get(key);
        if (c && c.until > clock()) return c;
        let v;
        if (allowed.length && !(allowed.includes(key) || (chat.username && allowed.includes('@' + String(chat.username).toLowerCase())))) v = { ok: false, reason: 'nicht in TELEGRAM_ALLOWED_CHATS' };
        else if (!site) v = { ok: false, reason: 'Webseiten-Verbindung nicht eingerichtet (BOT_SSO_SECRET)' };
        else {
            try {
                const r = await site.call('telegram.chat_allowed', { chat_id: key, type: chat.type, title: String(chat.title || '').slice(0, 255), username: String(chat.username || '').slice(0, 64) });
                if (r && r.allowed === true) v = { ok: true };
                else if (r && r.allowed === false) v = { ok: false, definitive: true, reason: 'Webseite sagt nein' };
                else v = { ok: false, reason: 'Webseite: unklare Antwort' };
            } catch (e) { v = { ok: false, reason: 'Webseite: ' + e.message }; }
        }
        v.until = clock() + (v.ok ? TTL.ok : v.definitive ? TTL.no : TTL.unknown);
        cache.set(key, v);
        if (v.definitive) { log('Telegram: Gruppe verlassen (' + v.reason + ')'); await call('leaveChat', { chat_id: chat.id }).catch(e => log('Telegram: Verlassen fehlgeschlagen:', e.message)); }
        return v;
    }
    async function send(chat, text, html, replyTo) {
        const v = await chatOk(chat);
        if (!v.ok) { log('Telegram: nicht gesendet (' + v.reason + ')'); return false; }
        const p = { chat_id: chat.id, text: html.slice(0, 4000), parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
        if (replyTo && chat.type !== 'private') p.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
        try { await call('sendMessage', p); return true; }
        catch (e) {
            if (/can't parse|entities/i.test(e.message)) { try { await call('sendMessage', { chat_id: chat.id, text: text.slice(0, 4000) }); return true; } catch (x) { /* unten */ } }
            log('Telegram: Senden fehlgeschlagen:', e.message); return false;
        }
    }
    async function isAdmin(chat, userId) {
        if (chat.type === 'private') return true;
        try { const m = await call('getChatMember', { chat_id: chat.id, user_id: userId }); return m && (m.status === 'creator' || m.status === 'administrator'); } catch (e) { return false; }
    }
    async function onMessage(m) {
        if (!m || !m.chat || !m.from || m.from.is_bot || typeof m.text !== 'string') return;
        if (m.date && clock() - m.date * 1000 > MAX_AGE) return;
        const r = /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{3,64}))?(?:\s+([\s\S]*))?$/.exec(m.text.trim());
        if (!r) return;
        if (r[2] && botName && r[2].toLowerCase() !== botName.toLowerCase()) return;   // gilt einem anderen Bot
        const room = 'telegram:' + m.chat.id;
        if (adult && adult.tgKnows(r[1])) {   // 🔞 *** / Ampel / Safeword: nur über adult.js
            if (!(await chatOk(m.chat)).ok) return;
            const res = await adult.tgRun(r[1], r[3] || '', { chat: m.chat, user: String(m.from.id), userName: String(m.from.username || '') });
            if (res) { const o = render(res); await send(m.chat, o.text, o.html, m.message_id); }
            return;
        }
        if (!platform.knows(room, r[1])) return;
        if (!(await chatOk(m.chat)).ok) return;
        chats.add(String(m.chat.id)); st.chats = chats.size;
        const user = { id: String(m.from.id), name: m.from.username || m.from.first_name || 'du' };
        const out = await platform.dispatch({ platform: 'telegram', room, private: m.chat.type === 'private', roomName: m.chat.title || '', user, prefix: '/', isAdmin: () => isAdmin(m.chat, m.from.id) }, r[1], r[3] || '');
        if (out) await send(m.chat, out.text, out.html, m.message_id);
    }
    async function handle(updates) {
        for (const u of updates) {
            offset = Math.max(offset, Number(u.update_id) + 1);
            // 🔞 *** Beitrittsanfragen und Mitglieder der 18+-Gruppen: entschieden wird nur in adult.js (Webseite fragen), hier nur ausgeführt
            if (adult && u.chat_join_request) { await adult.tgJoinRequest(u.chat_join_request).catch(e => log('Telegram: Beitrittsanfrage:', e.message)); continue; }
            if (adult && u.chat_member) { await adult.tgMemberUpdate(u.chat_member).catch(e => log('Telegram: Mitglied:', e.message)); continue; }
            if (!u.message) continue;
            if (adult && u.message.chat && adult.tgChatOk(u.message.chat)) {
                const who = [u.message.from].concat(Array.isArray(u.message.new_chat_members) ? u.message.new_chat_members : []).filter(Boolean);
                for (const p of who) await adult.tgSeen(u.message.chat, p).catch(e => log('Telegram: Mitglied:', e.message));
            }
            if (active >= 8) { log('Telegram: zu viele Befehle gleichzeitig – übersprungen'); continue; }
            active++; onMessage(u.message).catch(e => log('Telegram: Befehl:', e.message)).finally(() => { active--; });
        }
    }
    async function loop() {
        while (!stopped) {
            try {
                const ups = await call('getUpdates', { offset: offset || undefined, timeout: 30, allowed_updates: ['message', 'chat_join_request', 'chat_member'] }, { timeout: 45000 });
                st.connected = true; st.lastError = ''; st.lastPoll = clock(); backoff = 1000;
                await handle(ups || []);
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
                try { const me = await call('getMe'); botName = String(me.username || ''); st.user = botName ? '@' + botName : ''; break; }
                catch (e) {
                    st.lastError = e.message;
                    if (e.status === 401 || e.status === 404) { log('Telegram: Token ungültig – Telegram bleibt aus.'); st.enabled = false; st.reason = 'Token ungültig'; return; }
                    log('Telegram: getMe fehlgeschlagen:', e.message); await wait(backoff); backoff = Math.min(backoff * 2, 60000);
                }
            }
            log('Telegram verbunden als', st.user);
            const base = platform.describe().map(([c, d]) => ({ command: c, description: d.slice(0, 250) })).concat([{ command: 'befehl', description: 'Eigene Befehle dieses Chats verwalten' }]);
            const ac = adult ? adult.TG_COMMANDS : {}, pick = f => Object.keys(ac).filter(f).map(c => ({ command: c, description: ac[c].desc.slice(0, 250) }));
            await call('setMyCommands', { commands: base.concat(pick(c => c === 'safeword')) }).catch(e => log('Telegram: Befehlsliste:', e.message));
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
    return { enabled: true, start, stop() { stopped = true; }, status: () => Object.assign({}, st), _t: { onMessage, chatOk, handle, call, cache, setName(n) { botName = n; } } };
}

module.exports = { create };
