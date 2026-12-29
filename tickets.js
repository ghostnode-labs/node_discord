'use strict';
/*
 * Tickets in GhostChat und Telegram – je Raum standardmäßig AUS, eingerichtet nur aus dem Dashboard des Heim-Servers.
 * GhostChat: „!ticket“ im Ausgangsraum legt einen privaten Raum mit der Person und dem Team an (dort wird direkt geschrieben).
 * Telegram: „/ticket“ in der Direktnachricht; das Team antwortet im Thema seiner (nicht öffentlichen) Forum-Gruppe, der Bot reicht
 * nur Text weiter. Vor jedem Weiterleiten wird die Team-Gruppe frisch geprüft.
 * Gespeichert werden nie Inhalte oder Namen – nur Nummer, Kennung, Raum/Thema und Zeiten. Zuordnung 30 Tage nach dem Schließen.
 */
const { MAX_AGE } = require('./platform');

const DAY = 86400000;
const IDLE = 14 * DAY, KEEP = 30 * DAY, KEEP_MX = 60 * DAY, LEAVE_AFTER = DAY, BRAKE = 5 * 60000, NOTICE = 30000;
// Nachrichten an die Team-Gruppe je Minute (Telegram erlaubt etwa 20): je Ticket, insgesamt, neue Tickets. Ab BUSY kommen nur noch
// Tickets durch, die in der letzten Minute weniger als FEW gesendet haben – so blockieren einzelne Vielschreiber niemanden.
const PER_TICKET = 8, PER_GROUP = 18, BUSY = 10, FEW = 2, PER_OPEN = 5, MINUTE = 60000;
const MAX_TEXT = 4000, MAX_TEAM = 9, MAX_OPEN = 200, MAX_BLOCKED = 1000;
const HEAD = { person: '👤 Person: ', team: '🛟 Team: ', bot: '🤖 GhostBot: ' };
const bad = m => { throw new Error(m); };

// Zeichen, mit denen sich eine Kopfzeile nachahmen ließe
const HEADLIKE = /[👤👥🗣🧑👨👩🧒👦👧🧔👱👴👵👮🕵💂👷🤵👰🫅🤴👸🛟⛑🛠🛡🛞⭕🤖👾🦾🔰]/gu;
const UNSEEN = /[\p{Cf}\p{Co}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2800\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
/** fremder Text zum Weiterleiten: ohne unsichtbare Zeichen und Schriftrichtung, keine nachgeahmten Kopfzeilen, „@“ entschärft */
const sanitize = t => String(t).replace(/\r\n?|[\u2028\u2029\u000B\u000C\u0085]/g, '\n').replace(UNSEEN, '').replace(/(?![\n\t])\p{Cc}/gu, '')
    .replace(HEADLIKE, '•').replace(/[@＠﹫]/g, '@\u200B');
const shortName = v => sanitize(String(v || '')).replace(/\s+/g, ' ').replace(/[.:\/\\。．｡]+/g, ' ').trim().slice(0, 40) || 'jemand';
const isClose = t => /^(schliessen|schließen)$/i.test(String(t || '').trim());

/** core = { data(), save, flush, now, log, audit, platform, homeId, active, adapters(plat), mod, str, ref(id) → gemerkte Gruppe } */
function create(core) {
    const { save, flush, now, log = () => {}, audit, platform } = core;
    const d = () => {
        const x = core.data().tickets = core.data().tickets || {};
        x.seq = Number(x.seq) || 0;
        x.list = Array.isArray(x.list) ? x.list.filter(t => t && typeof t === 'object') : [];
        for (const k of ['rooms', 'blocked']) x[k] = x[k] && typeof x[k] === 'object' ? x[k] : {};
        x.team = typeof x.team === 'string' ? x.team : '';
        return x;
    };
    const tg = () => core.adapters('telegram'), mx = () => core.adapters('matrix');
    const who = t => t.plat + ':' + t.user;
    const openOf = (plat, user) => d().list.find(t => t.plat === plat && t.user === user && t.state !== 'closed');
    const openCount = () => d().list.filter(t => t.state !== 'closed').length;
    const brake = new Map(), noticed = new Map();
    /** gebremster Hinweis: je Ziel höchstens alle 30 s */
    function once(k) {
        if (noticed.get(k) > now() - NOTICE) return false;
        if (noticed.size > 2000) noticed.clear();
        noticed.set(k, now());
        return true;
    }
    const passed = new Map();
    /** noch Platz für eine Nachricht an das Team? Zählt je Ticket und je Team-Gruppe; die Antworten des Teams zählen nie mit */
    function room(t) {
        const own = recent('t' + t.n).length, all = recent('g' + t.group).length;
        if (own >= PER_TICKET || all >= PER_GROUP || (all >= BUSY && own >= FEW)) return false;
        count('t' + t.n, 'g' + t.group);
        return true;
    }
    const recent = k => (passed.get(k) || []).filter(x => x > now() - MINUTE);
    const count = (...keys) => { if (passed.size > 2000) passed.clear(); for (const k of keys) passed.set(k, recent(k).concat(now())); };
    const tried = k => { if (brake.get(k) > now() - BRAKE) return true; if (brake.size > 5000) brake.clear(); brake.set(k, now()); return false; };
    // beim Start: halb Angelegtes wird aufgeräumt
    for (const t of d().list) if (t.state === 'creating') { t.state = 'closed'; t.closed = now(); t.cleanup = true; save(); }

    // ---------------- Telegram ----------------
    const say = async (chat, text, thread) => {
        try { await tg().struct.text(chat, HEAD.bot + text, thread); return true; }
        catch (e) { log('Ticket-Nachricht nicht zugestellt:', e.message); return false; }
    };
    /** Team-Gruppe frisch: freigegeben, Forum, NICHT öffentlich → { chat } oder { why } */
    async function team(id) {
        const ref = id && core.ref(id), a = tg();
        if (!ref || !a) return { why: 'Team-Gruppe nicht bekannt' };
        const r = await a.mod.ready(ref);
        if (!r.ok) return { why: 'Team-Gruppe nicht freigegeben' };
        const c = r.room;
        if (c.type !== 'supergroup' || !c.is_forum) return { why: 'Team-Gruppe hat keine Forum-Themen' };
        if (c.username || (Array.isArray(c.active_usernames) && c.active_usernames.length)) return { why: 'Team-Gruppe ist öffentlich' };
        return { chat: c };
    }
    /** nicht weiterleiten und im Dashboard melden */
    function halt(t, why) {
        if (t.halted !== why) { t.halted = why; audit('GhostBot', 'Ticket #' + t.n + ' angehalten: ' + why); flush(); }
    }
    async function openTelegram(m) {
        const chat = m.chat, user = String(m.from.id), k = 'telegram:' + user;
        const tell = text => (once('o:' + k + text) ? say(chat.id, text) : null);
        if (d().blocked[k]) return tell('Du kannst gerade keine Tickets eröffnen.');
        const old = openOf('telegram', user);
        if (old) return tell('Du hast schon Ticket #' + old.n + ' offen. Schreib einfach hier weiter; „/ticket schliessen“ beendet es.');
        const grp = d().team;
        if (recent('o' + grp).length >= PER_OPEN || recent('g' + grp).length >= PER_GROUP) return tell('Gerade ist viel los – bitte in einer Minute noch einmal.');
        if (tried(k)) return tell('Bitte warte ein paar Minuten, bevor du es noch einmal versuchst.');
        if (openCount() >= MAX_OPEN) return tell('Gerade sind zu viele Tickets offen – bitte später noch einmal.');
        count('o' + grp, 'g' + grp);
        // Nummer und Vorgang sofort sichern: nie doppelt, halb Angelegtes wird beim Start aufgeräumt
        const t = { n: ++d().seq, plat: 'telegram', user, group: d().team, thread: 0, opened: now(), last: now(), state: 'creating' };
        d().list.push(t); flush();
        const fail = async why => {
            t.state = 'closed'; t.closed = now(); flush();
            audit('GhostBot', 'Ticket #' + t.n + ' nicht eröffnet: ' + why);
            await tell('Das Ticket konnte gerade nicht eröffnet werden.');
        };
        try {
            const g = await team(t.group);
            if (!g.chat) return fail(g.why);
            const r = await tg().struct.createTopic(g.chat, 'Ticket #' + t.n);
            t.thread = Number(r.message_thread_id); flush();
            if (t.state !== 'creating') return void (await tg().struct.closeTopic(g.chat, t.thread).catch(() => {}));   // inzwischen gelöscht
            await tg().struct.text(g.chat.id, HEAD.bot + 'Neues Ticket #' + t.n + ' von ' + shortName(m.from.first_name || m.from.username) + '. Antworten hier gehen an die Person; Zeilen mit „//“ bleiben intern, „/ticket schliessen“ beendet.', t.thread);
        } catch (e) {
            log('Ticket:', e.message);
            if (t.thread) { t.cleanup = true; }
            return fail('Fehler bei Telegram');
        }
        t.state = 'open'; t.opened = now(); t.last = now(); flush();
        audit('GhostBot', 'Ticket #' + t.n + ' eröffnet (Telegram)');
        await say(chat.id, 'Ticket #' + t.n + ' ist offen. Schreib hier dein Anliegen (nur Text) – das Team antwortet hier. „/ticket schliessen“ beendet es.');
    }
    /** ab der Eröffnung und nicht älter als MAX_AGE */
    const current = (t, m) => !!m.date && m.date >= Math.floor(t.opened / 1000) && now() - m.date * 1000 <= MAX_AGE;
    const MEDIA = ['photo', 'video', 'audio', 'voice', 'document', 'sticker', 'animation', 'video_note', 'poll', 'location', 'contact', 'dice', 'venue', 'story', 'game', 'paid_media', 'checklist'];
    const content = m => typeof m.text === 'string' || MEDIA.some(k => m[k] !== undefined);
    /** zu alt oder vor der Eröffnung: nie still verwerfen */
    async function refuse(t, m, from, text = 'Nicht zugestellt – bitte noch einmal senden.') {
        if (!content(m) || !once('s:' + t.n + from)) return;
        if (from === 'team' && !(await team(t.group)).chat) return;   // Gruppe inzwischen nicht mehr freigegeben: nichts hineinschreiben
        await say(m.chat.id, text, from === 'team' ? t.thread : 0);
    }
    /** eine Richtung weiterleiten; from = 'person' | 'team' */
    async function forward(t, m, from) {
        const person = Number(t.user), back = text => (once('n:' + t.n + from + text) ? say(m.chat.id, text, from === 'team' ? t.thread : 0) : null);
        if (typeof m.text !== 'string') return MEDIA.some(k => m[k] !== undefined) ? back('Hier geht nur Text – Bilder, Dateien und Sprachnachrichten werden nicht weitergeleitet.') : null;
        const out = HEAD[from] + sanitize(m.text);
        if (m.text.length > MAX_TEXT || out.length > 4096) return back('Zu lang: höchstens ' + MAX_TEXT + ' Zeichen je Nachricht.');
        if (from === 'person' && !room(t)) return back('Zu viele Nachrichten – bitte kurz warten und dann noch einmal senden.');
        const g = await team(t.group);
        if (!g.chat) {
            halt(t, g.why);
            if (from === 'person') await back('Deine Nachricht konnte gerade nicht zugestellt werden.');
            return null;
        }
        if (t.state !== 'open') return null;   // während der Prüfung geschlossen
        if (t.halted) { delete t.halted; save(); }
        try {
            if (from === 'person') await tg().struct.text(g.chat.id, out, t.thread);
            else await tg().struct.text(person, out);
        } catch (e) { log('Ticket-Nachricht nicht zugestellt:', e.message); return back(e.unclear ? 'Unklar, ob die Nachricht angekommen ist.' : 'Nicht zugestellt.'); }
        t.last = now(); save();
    }
    /** → true: gehört zum Ticket (telegram.js leitet es sonst nirgends hin) */
    async function telegramMessage(m, botName) {
        const chat = m.chat, text = typeof m.text === 'string' ? m.text : '';
        const c = /^\/ticket(?:@([A-Za-z0-9_]{3,64}))?(?:\s+([\s\S]*))?$/i.exec(text.trim());
        if (c && c[1] && botName && c[1].toLowerCase() !== botName.toLowerCase()) return false;
        const slash = text.trimStart().startsWith('/');
        if (chat.type === 'private') {
            if (!m.from || m.from.is_bot) return false;
            const t = openOf('telegram', String(m.from.id));
            if (c) {
                if (isClose(c[2])) { if (t) await close(t, 'Person'); else if (d().team && once('x:' + chat.id)) await say(chat.id, 'Du hast kein offenes Ticket.'); return !!(t || d().team); }
                if (!d().team || !core.active()) return false;
                if (m.date && now() - m.date * 1000 > MAX_AGE) return true;
                await openTelegram(m); return true;
            }
            if (!t || slash) return false;   // Befehle werden nie weitergeleitet
            if (t.state === 'open' && current(t, m)) await forward(t, m, 'person'); else await refuse(t, m, 'person');
            return true;
        }
        if (!m.is_topic_message || !m.message_thread_id) return false;
        // Zuordnung immer über Gruppe UND Thema
        const here = d().list.filter(x => x.plat === 'telegram' && x.group === String(chat.id) && x.thread === m.message_thread_id);
        const t = here.find(x => x.state === 'open'), sc = m.sender_chat;
        if (!t) {   // geschlossenes Ticket, Thema aber noch beschreibbar: das Team soll wissen, dass nichts mehr ankommt
            const old = here.find(x => x.state === 'closed');
            if (!old || slash || (sc ? sc.id !== chat.id : !m.from || m.from.is_bot)) return false;
            await refuse(old, m, 'team', 'Ticket #' + old.n + ' ist geschlossen – nicht weitergeleitet.');
            return true;
        }
        if (sc && sc.id !== chat.id) return true;                  // fremder Kanal als Absender
        if (!sc && (!m.from || m.from.is_bot)) return true;
        if (c && isClose(c[2])) { await close(t, 'Team'); return true; }
        if (slash) return false;
        if (current(t, m)) await forward(t, m, 'team'); else await refuse(t, m, 'team');
        return true;
    }

    // ---------------- GhostChat ----------------
    const mxSay = async (room, text) => { const r = await mx().send(room, { text: HEAD.bot + text, html: (HEAD.bot + text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }); if (!r.ok) log('Ticket-Nachricht nicht zugestellt:', r.error); return r; };
    const byRoom = room => d().list.find(t => t.plat === 'matrix' && t.room === room);
    const cfg = key => { const c = d().rooms[key]; return c && c.on ? c : null; };
    /** Grund gegen ein neues Ticket oder '' – nur Gemerktes, keine Abfrage */
    function refusal(user) {
        if (d().blocked['matrix:' + user]) return 'Du kannst gerade keine Tickets eröffnen.';
        const old = openOf('matrix', user);
        if (old) return 'Du hast schon Ticket #' + old.n + ' offen.';
        if (tried('matrix:' + user)) return 'Bitte warte ein paar Minuten, bevor du es noch einmal versuchst.';
        return openCount() >= MAX_OPEN ? 'Gerade sind zu viele Tickets offen – bitte später noch einmal.' : '';
    }
    async function openMatrix(roomId, user) {
        const key = 'matrix:' + roomId, c = cfg(key), k = 'matrix:' + user;
        const tell = text => (once('o:' + k + text) ? mxSay(roomId, text) : null);
        if (!c || d().blocked[k] || openOf('matrix', user)) return;   // inzwischen geändert
        const t = { n: ++d().seq, plat: 'matrix', user, room: '', origin: key, opened: now(), last: now(), state: 'creating' };
        d().list.push(t); flush();
        const fail = async (why) => {
            t.state = 'closed'; t.closed = now(); t.cleanup = true; flush();
            audit('GhostBot', 'Ticket #' + t.n + ' nicht eröffnet: ' + why);
            await tell('Das Ticket konnte gerade nicht eröffnet werden.');
        };
        let r;
        try {
            r = await core.str.makeRoom({ name: 'Ticket #' + t.n, invites: [user].concat(c.team.filter(u => u !== user).slice(0, MAX_TEAM)), history: 'invited', onId: id => { t.room = id; flush(); }, stop: () => t.state !== 'creating' });
        } catch (e) { log('Ticket:', e.message); if (e.left) t.left = true; return fail('Raum ließ sich nicht anlegen'); }
        if (t.state !== 'creating') { t.cleanup = true; return save(); }
        if (r.failed.includes(user)) return fail('Einladung fehlgeschlagen');
        t.room = r.id; t.state = 'open'; t.opened = now(); t.last = now(); flush();
        audit('GhostBot', 'Ticket #' + t.n + ' eröffnet (GhostChat)');
        await mxSay(r.id, 'Ticket #' + t.n + '. Worum geht es? Schreib hier dein Anliegen. „!ticket schliessen“ beendet es.' + (r.failed.length ? ' Nicht alle aus dem Team konnten eingeladen werden.' : ''));
    }
    /** „!ticket …“ → true, wenn erledigt. old: Nachricht älter als MAX_AGE (Schließen gilt trotzdem) */
    async function matrixMessage(roomId, ev, rest, old) {
        const t = byRoom(roomId);
        if (t) {
            if (!isClose(rest)) return false;
            if (t.state !== 'closed' && (ev.sender === t.user || (await mayClose(t, ev.sender)))) await close(t, ev.sender === t.user ? 'Person' : 'Team');
            return true;
        }
        const key = 'matrix:' + roomId;
        if (isClose(rest)) {   // Schließen auch außerhalb des Ticket-Raums, ohne Bremse
            const mine = openOf('matrix', ev.sender);
            if (!mine) return !!cfg(key);
            await close(mine, 'Person'); return true;
        }
        if (!cfg(key) || !core.active()) return false;
        if (old) return true;
        const why = refusal(ev.sender);
        // der Betreff soll nicht offen stehen bleiben – auch bei einer Ablehnung
        const tidy = async () => { if (rest && await mx().struct.ok(roomId)) { try { await mx().mod.remove(roomId, ev.event_id); } catch (e) { /* Recht fehlt: Nachricht bleibt */ } } };
        if (why) {   // gebremster Hinweis mit der gemerkten Freigabe
            if (once('o:matrix:' + ev.sender + why)) { await tidy(); await mx().struct.reply(roomId, { text: HEAD.bot + why, html: HEAD.bot + why }); }
            return true;
        }
        try { await core.mod.ready(key); } catch (e) { return true; }
        await tidy();
        openMatrix(roomId, ev.sender).catch(e => log('Ticket:', e.message));   // der Sync wartet nicht darauf
        return true;
    }
    async function mayClose(t, user) {
        const c = d().rooms[t.origin];
        if (c && c.team.includes(user)) return true;
        try { return (await mx().mod.levels(t.room)).of(user) >= 50; } catch (e) { return false; }
    }
    /** Ticket-Raum nur noch lesen (eigene Nachrichten löschen bleibt möglich) */
    async function readOnly(room) {
        const x = mx().struct;
        const p = Object.assign({}, await x.state(room, 'm.room.power_levels'));
        p.events_default = 100;
        p.events = Object.assign({}, p.events, { 'm.room.redaction': 0 });
        delete p.events['m.room.message'];
        await x.putState(room, 'm.room.power_levels', p);
    }

    // ---------------- Schließen ----------------
    /** schon geschlossen oder gelöscht zählt als erledigt */
    const closeTopic = async (chat, thread) => {
        try { await tg().struct.closeTopic(chat, thread); }
        catch (e) { if (!(e.status === 400 && /not.?modified|topic_closed|not found|deleted|TOPIC_ID_INVALID/i.test(e.message))) throw e; }
    };
    async function close(t, by, note, silent) {
        if (t.state === 'closed') return false;
        t.state = 'closed'; t.closed = now(); delete t.halted;
        if (t.plat === 'matrix') { t.leaveAt = now() + LEAVE_AFTER; if (t.room) t.lock = true; }
        flush();   // sofort sichern
        audit('GhostBot', 'Ticket #' + t.n + ' geschlossen (' + by + ')');
        const text = 'Ticket #' + t.n + ' wurde geschlossen' + (note ? ' – ' + note : '') + '.';
        try {
            if (t.plat === 'matrix') {
                if (silent || !t.room || !mx()) return true;
                await mxSay(t.room, text);
                await readOnly(t.room);
                delete t.lock; save();
            } else if (tg()) {
                if (!silent && t.user) await say(Number(t.user), text);
                const g = await team(t.group);
                if (g.chat && t.thread) { await say(g.chat.id, text, t.thread); await closeTopic(g.chat, t.thread); }
                else if (t.thread) t.cleanup = true;
                save();
            }
        } catch (e) { log('Ticket schließen:', e.message); if (t.plat === 'telegram' && t.thread) t.cleanup = true; save(); }
        return true;
    }

    // ---------------- Takt: eigener Lauf, damit Erinnerungen und Geplantes nie darauf warten ----------------
    let busy = false;
    async function tick() {
        if (busy) return;
        busy = true;
        try {
            const x = d();
            for (const t of x.list.slice()) {
                try {
                    // ohne Verbindung sähe der Bot keine Nachrichten: dann nie „wegen Ruhe“ schließen
                    const a = t.plat === 'matrix' ? mx() : tg(), hears = !!a && !!a.struct && a.struct.connected();
                    if (t.state === 'open' && core.active() && hears && now() - t.last > IDLE) await close(t, '14 Tage Ruhe', '14 Tage ohne Nachricht');
                    // Schreibschutz, Verlassen und Themen schließen wiederholen, bis es geklappt hat
                    if (t.state !== 'closed' || t.next > now()) continue;
                    if (t.plat === 'matrix') {
                        if (!hears || !t.room || t.left) continue;
                        if (t.lock && !t.cleanup) {
                            try { await readOnly(t.room); delete t.lock; save(); }
                            catch (e) { if (t.leaveAt > now()) throw e; }   // nach der Frist geht der Bot trotzdem
                        }
                        if (t.cleanup || !(t.leaveAt > now())) { await mx().struct.drop(t.room); t.left = true; delete t.cleanup; delete t.lock; delete t.next; save(); }
                    } else if (t.cleanup && t.thread) {
                        const g = await team(t.group);
                        if (g.chat) { await closeTopic(g.chat, t.thread); delete t.cleanup; delete t.next; save(); }
                        else { t.next = now() + 5 * MINUTE; save(); }   // Gruppe gerade nicht nutzbar: nicht in jedem Takt fragen
                    }
                } catch (e) { log('Ticket-Takt:', e.message); t.next = now() + 5 * MINUTE; save(); }
            }
            const keep = x.list.filter(t => t.state !== 'closed' || now() - t.closed <= (t.plat === 'matrix' && !t.left && t.room ? KEEP_MX : KEEP));
            if (keep.length !== x.list.length) { x.list = keep; save(); }
        } finally { busy = false; }
    }

    // ---------------- Selbstauskunft ----------------
    /** → { show (Satz für Direktnachricht/Ticket-Raum), inRoom } ; erase schließt und entfernt die Kennung */
    async function personal(plat, user, erase) {
        const mine = d().list.filter(t => t.plat === plat && t.user === user), blocked = !!d().blocked[plat + ':' + user];
        if (erase) {
            for (const t of mine) await close(t, 'Daten gelöscht');
            for (const t of mine) t.user = '';
            if (mine.length) flush();
        }
        const parts = [];
        if (mine.length) parts.push(erase ? mine.length + ' Ticket-Zuordnung(en) entfernt' : mine.length + ' Ticket-Zuordnung(en): ' + mine.map(t => '#' + t.n + (t.state === 'closed' ? ' (geschlossen)' : ' (offen)')).join(', '));
        if (blocked) parts.push('du bist für Tickets gesperrt – diese Sperre bleibt gespeichert');
        const history = erase && mine.length ? ' Der Verlauf im Ticket-Raum bzw. im Thema des Teams bleibt dort bestehen.' : '';
        return parts.length ? ' Tickets: ' + parts.join('; ') + '.' + history : '';
    }

    // ---------------- Meldungen der Plattformen ----------------
    const events = {
        /** Person hat den Ticket-Raum verlassen (nur aus dem laufenden Abgleich) */
        async parted(room, user, at) { const t = byRoom(room); if (t && t.state === 'open' && t.user === user && !(at && at < t.opened)) await close(t, 'Person hat den Raum verlassen'); },
        activity(room) { const t = byRoom(room); if (t && t.state === 'open') { t.last = now(); save(); } },
        /** Bot ist nicht mehr im Ticket-Raum */
        gone(room) { const t = byRoom(room); if (!t || t.state === 'creating') return; if (t.state === 'open') close(t, 'Raum nicht mehr erreichbar', '', true); t.left = true; save(); },
        /** Gruppe wurde zur Supergruppe (neue ID) */
        moved(from, to) { const x = d(); if (x.team === from) x.team = to; for (const t of x.list) if (t.group === from) t.group = to; save(); },
        /** Gruppe gesperrt: nichts mehr dorthin */
        hidden(group) {
            const x = d();
            if (x.team === group) x.team = '';
            for (const t of x.list) if (t.plat === 'telegram' && t.group === group) { const open = t.state === 'open'; t.group = ''; t.thread = 0; if (open) close(t, 'Team-Gruppe nicht mehr verfügbar'); }
            save();
        },
    };
    const purge = key => { const x = d(); delete x.rooms[key]; if (key === 'telegram:' + x.team) x.team = ''; save(); };

    const anyOn = () => !!d().team || Object.values(d().rooms).some(c => c.on);
    platform.register('ticket', { desc: 'Ticket ans Team (schliessen beendet)', when: () => !!core.homeId() && anyOn(), roomOn: room => (room.startsWith('matrix:') ? !!cfg(room) || !!byRoom(room.slice(7)) : !!d().team),
        run: (t, c) => ({ content: c.platform === 'telegram' ? 'Schreib mir „/ticket“ als Direktnachricht.' : '' }) });

    // ---------------- Dashboard ----------------
    function view(key) {
        const x = d(), matrix = key.startsWith('matrix:');
        return { tickets: {
            platform: matrix ? 'matrix' : 'telegram',
            on: matrix ? !!cfg(key) : key === 'telegram:' + x.team,
            team: matrix ? ((x.rooms[key] || {}).team || []) : [],
            list: x.list.slice().sort((a, b) => b.n - a.n).slice(0, 100).map(t => ({ n: t.n, platform: t.plat, user: t.user, state: t.state, opened: t.opened, last: t.last, halted: t.halted || '' })),
            blocked: Object.keys(x.blocked),
        } };
    }
    const confirmed = b => { if (b.confirm !== true) bad('Bitte bestätigen.'); };
    /** was der Bot für Tickets braucht (Anzeige) */
    async function rights(key) {
        const c = await core.mod.ready(key);
        if (c.plat === 'telegram') {
            const me = await tg().struct.member(c.room, tg().struct.botId()), ok = !!me && (me.status === 'creator' || !!me.can_manage_topics);
            return [{ label: 'Themen anlegen und schließen', need: 'Admin-Recht „Themen verwalten“', ok, missing: ok ? '' : 'Themen verwalten' }];
        }
        const l = await c.a.levels(c.room), mine = l.of(c.a.botId()), ok = mine >= l.need.delete;
        return [{ label: 'Betreff im Ausgangsraum löschen', need: 'Power-Level ' + l.need.delete + ' (redact)', ok, missing: ok ? '' : 'Power-Level ' + l.need.delete },
            { label: 'Ticket-Räume anlegen', need: 'Erlaubnis des Servers (ohne MATRIX_ALLOWED_ROOMS)', ok: !mx().struct.restricted(), missing: mx().struct.restricted() ? 'MATRIX_ALLOWED_ROOMS ist gesetzt' : '' }];
    }
    const OPS = {
        async ticket_get(key) { const v = view(key); v.tickets.rights = await rights(key).catch(() => []); return v; },
        async ticket_set(key, b, by) {
            confirmed(b);
            const x = d(), on = !!b.on;
            if (key.startsWith('matrix:')) {
                const list = core.str.people(b.team, MAX_TEAM);
                if (on) { if (!list.length) bad('Mindestens eine Person als Team angeben.'); core.str.canCreate(); }
                x.rooms[key] = { on, team: list };
            } else {
                const id = key.slice('telegram:'.length);
                if (on) {
                    const g = await team(id);
                    if (!g.chat) bad(g.why + '.');
                    const me = await tg().struct.member(g.chat, tg().struct.botId());
                    if (!me || !(me.status === 'creator' || me.can_manage_topics)) bad('Dem Bot fehlt: Themen verwalten.');
                    x.team = id;
                } else if (x.team === id) x.team = '';
            }
            flush(); audit(by, 'Tickets ' + (on ? 'an' : 'aus'), key);
            return view(key);
        },
        async ticket_close(key, b, by) {
            confirmed(b);
            const t = d().list.find(y => y.n === Number(b.n) && y.state === 'open') || bad('Kein offenes Ticket mit dieser Nummer.');
            await close(t, by);
            return view(key);
        },
        async ticket_block(key, b, by) {
            confirmed(b);
            const id = String(b.user || '');
            if (!/^(telegram:\d{1,20}|matrix:@[^\s:]{1,120}:[A-Za-z0-9.\-:[\]]{1,120})$/.test(id)) bad('So geht es: telegram:12345 oder matrix:@name:server');
            const x = d();
            if (b.off) delete x.blocked[id];
            else {
                if (Object.keys(x.blocked).length >= MAX_BLOCKED) bad('Die Sperrliste ist voll.');
                x.blocked[id] = now();
                for (const t of x.list.filter(y => who(y) === id)) await close(t, 'gesperrt');
            }
            flush(); audit(by, b.off ? 'Ticket-Sperre aufgehoben' : 'Für Tickets gesperrt', key);
            return view(key);
        },
    };
    const warnings = () => d().list.filter(t => t.state === 'open' && t.halted).map(t => 'Ticket #' + t.n + ' angehalten: ' + t.halted);
    return { OPS, telegramMessage, matrixMessage, events, tick, personal, purge, warnings, isRoom: room => !!byRoom(room), topics: key => new Set(d().list.filter(t => t.plat === 'telegram' && 'telegram:' + t.group === key && t.thread).map(t => t.thread)) };
}

module.exports = { create, sanitize, HEAD };
