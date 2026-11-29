'use strict';
/*
 * Server-Verwaltung im Web-Dashboard (2.7): Nachrichten mit Embed-Baukasten, geplante Nachrichten, Mitglieder & Moderation,
 * Rollen, Kanäle & Einladungen, Threads, Webhooks, Server-Events (mit Kalender der Webseite), Emojis, Discord-AutoMod-Regeln,
 * Audit-Log. Alles läuft über den REST-Client des Bots (eigenes Token), ohne Pakete.
 *
 * Rechte: Das Dashboard zeigt nur Server, auf denen die Person „Server verwalten“ hat. Jede Aktion hier prüft ZUSÄTZLICH das
 * passende Discord-Recht der angemeldeten Person auf diesem Server (inkl. Kanal-Überschreibungen und Rollen-Hierarchie) –
 * niemand kann über das Dashboard mehr als im Discord-Client selbst.
 * core = { rest, store, log, site }  – site = Webseiten-Schnittstelle (siteapi.js) oder null
 */
const P = {
    INVITE: 1n << 0n, KICK: 1n << 1n, BAN: 1n << 2n, ADMIN: 1n << 3n, CHANNELS: 1n << 4n, GUILD: 1n << 5n, REACT: 1n << 6n, AUDIT: 1n << 7n,
    VIEW: 1n << 10n, SEND: 1n << 11n, MESSAGES: 1n << 13n, EMBED: 1n << 14n, HISTORY: 1n << 16n, EVERYONE: 1n << 17n, NICKS: 1n << 27n, ROLES: 1n << 28n,
    WEBHOOKS: 1n << 29n, EXPR: 1n << 30n, EVENTS: 1n << 33n, THREADS: 1n << 34n, PUB_THREADS: 1n << 35n, THREAD_SEND: 1n << 38n, MODERATE: 1n << 40n,
    CREATE_EXPR: 1n << 43n, CREATE_EVENTS: 1n << 44n, POLLS: 1n << 49n,
};
const ALL = (1n << 53n) - 1n;
const PNAME = { INVITE: 'Einladung erstellen', KICK: 'Mitglieder kicken', BAN: 'Mitglieder bannen', CHANNELS: 'Kanäle verwalten', GUILD: 'Server verwalten', REACT: 'Reaktionen hinzufügen',
    AUDIT: 'Audit-Log anzeigen', VIEW: 'Kanal ansehen', SEND: 'Nachrichten senden', MESSAGES: 'Nachrichten verwalten', EMBED: 'Links einbetten', HISTORY: 'Nachrichtenverlauf lesen',
    EVERYONE: '@everyone erwähnen', NICKS: 'Spitznamen verwalten', ROLES: 'Rollen verwalten', WEBHOOKS: 'Webhooks verwalten', EXPR: 'Emojis verwalten', EVENTS: 'Events verwalten',
    THREADS: 'Threads verwalten', PUB_THREADS: 'Öffentliche Threads erstellen', THREAD_SEND: 'In Threads schreiben', MODERATE: 'Mitglieder im Timeout', CREATE_EXPR: 'Emojis erstellen',
    CREATE_EVENTS: 'Events erstellen', POLLS: 'Umfragen erstellen' };
const ID = /^\d{15,22}$/;
const THREAD_TYPES = [10, 11, 12];
const CH_TYPES = { 0: ['#', 'Text'], 2: ['🔊', 'Sprache'], 4: ['📁', 'Kategorie'], 5: ['📢', 'Ankündigungen'], 13: ['🎙', 'Bühne'], 15: ['💬', 'Forum'], 16: ['🖼', 'Medien'] };
const AUDIT_NAMES = { 1: 'Server geändert', 10: 'Kanal erstellt', 11: 'Kanal geändert', 12: 'Kanal gelöscht', 13: 'Kanal-Rechte erstellt', 14: 'Kanal-Rechte geändert', 15: 'Kanal-Rechte gelöscht',
    20: 'Mitglied gekickt', 21: 'Mitglieder aussortiert', 22: 'Mitglied gebannt', 23: 'Bann aufgehoben', 24: 'Mitglied geändert', 25: 'Rollen eines Mitglieds geändert', 26: 'Mitglied verschoben',
    27: 'Mitglied getrennt', 28: 'Bot hinzugefügt', 30: 'Rolle erstellt', 31: 'Rolle geändert', 32: 'Rolle gelöscht', 40: 'Einladung erstellt', 41: 'Einladung geändert', 42: 'Einladung gelöscht',
    50: 'Webhook erstellt', 51: 'Webhook geändert', 52: 'Webhook gelöscht', 60: 'Emoji erstellt', 61: 'Emoji geändert', 62: 'Emoji gelöscht', 72: 'Nachricht gelöscht', 73: 'Nachrichten gelöscht',
    74: 'Nachricht angepinnt', 75: 'Nachricht gelöst', 80: 'Integration erstellt', 83: 'Bühne gestartet', 100: 'Event erstellt', 101: 'Event geändert', 102: 'Event gelöscht',
    110: 'Thread erstellt', 111: 'Thread geändert', 112: 'Thread gelöscht', 140: 'AutoMod-Regel erstellt', 141: 'AutoMod-Regel geändert', 142: 'AutoMod-Regel gelöscht', 143: 'AutoMod hat blockiert', 145: 'AutoMod-Timeout' };
const { createRoleGuard, problem } = require('./rolesafe');
const REPEAT = { daily: 86400000, weekly: 7 * 86400000 };

const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const httpsUrl = v => { const u = str(v, 2000); return /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : ''; };
const color = v => { const m = /^#?([0-9a-f]{6})$/i.exec(String(v || '')); return m ? parseInt(m[1], 16) : null; };
const hex = n => (n ? '#' + Number(n).toString(16).padStart(6, '0') : '');
const snowTs = id => Number((BigInt(id) >> 22n) + 1420070400000n);
const uname = u => (u && (u.global_name || u.username)) || '?';
const avatar = u => (u && u.avatar ? 'https://cdn.discordapp.com/avatars/' + u.id + '/' + u.avatar + '.png?size=64' : '');
const bad = msg => { throw Object.assign(new Error(msg), { user: true }); };
const id = (v, what = 'ID') => { v = String(v || ''); if (!ID.test(v)) bad('Ungültige ' + what + '.'); return v; };
const reasonHdr = (reason, who) => ({ 'X-Audit-Log-Reason': encodeURIComponent((str(reason, 300) || 'über das Dashboard') + ' · ' + str(who, 60)) });

/** Nachricht aus den Feldern des Baukastens (JSON) – Text, Embed, Umfrage, Antwort auf */
function buildPayload(b, { mentions = false } = {}) {
    const p = {};
    const content = str(b.content, 2000);
    if (content) p.content = content;
    const e = b.embed;
    if (e && typeof e === 'object') {
        const x = {};
        const t = str(e.title, 256); if (t) x.title = t;
        const u = httpsUrl(e.url); if (u) x.url = u;
        const ds = str(e.desc, 4096); if (ds) x.description = ds;
        const c = color(e.color); if (c !== null) x.color = c;
        const im = httpsUrl(e.image); if (im) x.image = { url: im };
        const th = httpsUrl(e.thumb); if (th) x.thumbnail = { url: th };
        const au = str(e.author, 256); if (au) x.author = { name: au };
        const fo = str(e.footer, 2048); if (fo) x.footer = { text: fo };
        if (e.time) x.timestamp = new Date().toISOString();
        const fields = (Array.isArray(e.fields) ? e.fields : []).map(f => ({ name: str(f && f.name, 256), value: str(f && f.value, 1024), inline: !!(f && f.inline) })).filter(f => f.name && f.value).slice(0, 25);
        if (fields.length) x.fields = fields;
        if (Object.keys(x).some(k => k !== 'color' && k !== 'timestamp')) p.embeds = [x];
    }
    const q = b.poll;
    if (q && typeof q === 'object') {
        const answers = (Array.isArray(q.answers) ? q.answers : []).map(a => str(a, 60)).filter(Boolean).slice(0, 10);
        if (!str(q.q, 300) || answers.length < 2) bad('Eine Umfrage braucht eine Frage und mindestens zwei Antworten.');
        p.poll = { question: { text: str(q.q, 300) }, duration: Math.max(1, Math.min(768, Math.round(Number(q.hours)) || 24)), allow_multiselect: !!q.multi, layout_type: 1,
            answers: answers.map(a => { const m = /^(\p{Extended_Pictographic}(?:️)?(?:‍\p{Extended_Pictographic}(?:️)?)*)\s+(.+)$/u.exec(a); return { poll_media: m ? { text: m[2].slice(0, 55), emoji: { name: m[1] } } : { text: a.slice(0, 55) } }; }) };
    }
    if (!p.content && !p.embeds && !p.poll) bad('Die Nachricht ist leer.');
    p.allowed_mentions = { parse: mentions ? ['users', 'roles', 'everyone'] : ['users'] };
    if (b.reply_to && ID.test(String(b.reply_to))) p.message_reference = { message_id: String(b.reply_to), fail_if_not_exists: false };
    return p;
}

function create({ rest, store, log, site, roleGuard }) {
    const who = new Map(), chans = new Map();
    const guard = roleGuard || createRoleGuard({ rest, log });

    /** Kanäle (roh, mit Rechte-Überschreibungen) – 30 s Zwischenspeicher */
    async function channels(gid, fresh) {
        const c = chans.get(gid);
        if (!fresh && c && Date.now() - c.at < 30000) return c.list;
        const list = await rest('GET', '/guilds/' + gid + '/channels');
        chans.set(gid, { at: Date.now(), list });
        return list;
    }
    /** Wer ist die angemeldete Person auf dem Server? Rechte, höchste Rolle, Inhaber – 20 s Zwischenspeicher */
    async function whoami(gid, uid, fresh) {
        const k = gid + ':' + uid, c = who.get(k);
        if (!fresh && c && Date.now() - c.at < 20000) return c;
        const [g, mem] = await Promise.all([rest('GET', '/guilds/' + gid), rest('GET', '/guilds/' + gid + '/members/' + uid).catch(() => null)]);
        if (!g || !mem) bad('Du bist auf diesem Server kein Mitglied (mehr).');
        const roles = new Map((g.roles || []).map(r => [String(r.id), r]));
        const owner = String(g.owner_id) === String(uid);
        let perm = BigInt((roles.get(gid) || {}).permissions || 0), top = 0;
        for (const r of mem.roles || []) { const x = roles.get(String(r)); if (x) { perm |= BigInt(x.permissions || 0); top = Math.max(top, Number(x.position) || 0); } }
        if (owner || (perm & P.ADMIN) === P.ADMIN) perm = ALL;
        const w = { at: Date.now(), gid, uid, owner, perm, top, roles, memberRoles: (mem.roles || []).map(String), guild: g };
        who.set(k, w);
        return w;
    }
    const missing = (have, need) => Object.keys(P).filter(k => (need & P[k]) === P[k] && (have & P[k]) !== P[k]);
    function need(w, bits) { const m = missing(w.perm, bits); if (m.length) bad('Dafür fehlt dir in Discord das Recht „' + m.map(k => PNAME[k] || k).join('“, „') + '“.'); }
    /** Rechte in einem Kanal (Threads erben vom Elternkanal) – wie Discord: @everyone, Rollen, Mitglied */
    async function chPerm(w, cid) {
        const list = await channels(w.gid);
        let ch = list.find(c => c.id === cid);
        if (!ch) { const t = await rest('GET', '/channels/' + cid).catch(() => null); if (!t || String(t.guild_id) !== w.gid) bad('Kanal gehört nicht zu diesem Server.'); ch = t; }
        if (THREAD_TYPES.includes(ch.type)) { const parent = list.find(c => c.id === ch.parent_id); if (!parent) bad('Kanal nicht gefunden.'); ch = Object.assign({}, parent, { thread: true }); }
        if (w.perm === ALL) return { perm: ALL, ch };
        let p = w.perm;
        const ow = ch.permission_overwrites || [];
        const ev = ow.find(o => String(o.id) === w.gid);
        if (ev) p = (p & ~BigInt(ev.deny || 0)) | BigInt(ev.allow || 0);
        let al = 0n, de = 0n;
        for (const o of ow) if (o.type === 0 && w.memberRoles.includes(String(o.id))) { al |= BigInt(o.allow || 0); de |= BigInt(o.deny || 0); }
        p = (p & ~de) | al;
        const mo = ow.find(o => o.type === 1 && String(o.id) === w.uid);
        if (mo) p = (p & ~BigInt(mo.deny || 0)) | BigInt(mo.allow || 0);
        if ((p & P.VIEW) !== P.VIEW) p = 0n;
        return { perm: p, ch };
    }
    async function needCh(w, cid, bits) {
        const { perm, ch } = await chPerm(w, id(cid, 'Kanal-ID'));
        const m = missing(perm, bits);
        if (m.length) bad('Dafür fehlt dir in #' + (ch.name || cid) + ' das Recht „' + m.map(k => PNAME[k] || k).join('“, „') + '“.');
        return ch;
    }
    /** Rollen-Hierarchie: nur Rollen unterhalb der eigenen höchsten Rolle (außer Inhaber) */
    function below(w, roleId) {
        const r = w.roles.get(String(roleId));
        if (!r || String(roleId) === w.gid) bad('Rolle nicht gefunden.');
        if (r.managed) bad('Diese Rolle gehört zu einer Integration und kann nicht vergeben/geändert werden.');
        if (!w.owner && !(Number(r.position) < w.top)) bad('Die Rolle „' + r.name + '“ steht über oder gleich deiner höchsten Rolle.');
        return r;
    }
    /**
     * 9.4: Rolle, die der Bot AUTOMATISCH vergeben soll (Knöpfe, 18+-Rolle, Ping-Rollen …): unter der eigenen höchsten Rolle,
     * unter der Bot-Rolle und ohne Verwaltungsrechte – außer der Inhaber gibt sie frei (rolesafe.js)
     */
    async function assignable(w, roleId) {
        const r = w.roles.get(String(roleId));
        const why = problem({ role: r, gid: w.gid, userTop: w.top, owner: w.owner, botTop: await guard.botTop(w.gid, true) });
        if (why) bad(why);
        if (w.owner) guard.approve(store, w.gid, r);
        return r;
    }
    /** Ziel-Mitglied muss unter der eigenen höchsten Rolle stehen (außer Inhaber); den Inhaber kann niemand moderieren */
    async function targetOk(w, uid, { allowGone = false } = {}) {
        if (String(uid) === String(w.guild.owner_id)) bad('Den Server-Inhaber kann niemand moderieren.');
        if (String(uid) === w.uid) bad('Das geht nicht bei dir selbst.');
        const m = await rest('GET', '/guilds/' + w.gid + '/members/' + uid).catch(() => null);
        if (!m) { if (allowGone) return null; bad('Mitglied nicht gefunden.'); }
        if (!w.owner) { let top = 0; for (const r of m.roles || []) { const x = w.roles.get(String(r)); if (x) top = Math.max(top, Number(x.position) || 0); } if (!(top < w.top)) bad('Dieses Mitglied steht gleich hoch oder über dir.'); }
        return m;
    }

    const msgView = (m, botId) => ({ id: m.id, author: uname(m.author), author_id: m.author && m.author.id, avatar: avatar(m.author), bot: !!(m.author && m.author.bot), ts: Date.parse(m.timestamp) || 0,
        edited: !!m.edited_timestamp, pinned: !!m.pinned, content: String(m.content || '').slice(0, 2000), webhook: !!m.webhook_id, mine: !!botId && m.author && m.author.id === botId,
        embeds: (m.embeds || []).slice(0, 3).map(e => ({ title: str(e.title, 256), desc: str(e.description, 400), color: hex(e.color) })),
        files: (m.attachments || []).slice(0, 5).map(a => ({ name: str(a.filename, 120), url: httpsUrl(a.url) })),
        reactions: (m.reactions || []).map(r => ((r.emoji && r.emoji.name) || '?') + ' ' + (r.count || 0)),
        poll: m.poll ? { q: str(m.poll.question && m.poll.question.text, 300), final: !!(m.poll.results && m.poll.results.is_finalized), answers: (m.poll.answers || []).map(a => str(a.poll_media && a.poll_media.text, 60)) } : null });
    const memberView = m => ({ id: m.user.id, name: uname(m.user), username: m.user.username || '', nick: m.nick || '', avatar: avatar(m.user), bot: !!m.user.bot, roles: m.roles || [], joined: m.joined_at || '',
        booster: !!m.premium_since, timeout: m.communication_disabled_until && Date.parse(m.communication_disabled_until) > Date.now() ? m.communication_disabled_until : '' });
    let botUser = null;
    const me = async () => botUser || (botUser = await rest('GET', '/users/@me').catch(() => ({})));

    // ---------- Geplante Nachrichten ----------
    const sched = gid => { const d = store.get(gid); if (!Array.isArray(d.sched)) d.sched = []; return d.sched; };
    const nextAt = (at, rep, now) => { if (rep === 'monthly') { const x = new Date(at); while (x.getTime() <= now) x.setMonth(x.getMonth() + 1); return x.getTime(); } const step = REPEAT[rep]; if (!step) return at; while (at <= now) at += step; return at; };
    async function sendOne(gid, s) { return rest('POST', '/channels/' + s.channel + '/messages', s.payload); }
    async function tick(now = Date.now()) {
        let sent = 0;
        for (const gid of store.guilds()) {
            const d = store.get(gid);
            if (!Array.isArray(d.sched) || !d.sched.length) continue;
            let changed = false;
            for (const s of [...d.sched]) {
                if (s.paused || s.at > now) continue;
                changed = true;
                try { await sendOne(gid, s); s.last_sent = now; s.last_error = ''; sent++; } catch (e) { s.last_error = e.message.replace(/^Discord \S+ \S+: /, ''); log('Geplante Nachricht:', s.last_error); }
                if (s.repeat && s.repeat !== 'none') s.at = nextAt(s.at, s.repeat, now);
                else if (s.last_error) s.paused = true;   // einmalige Nachricht nicht verlieren – pausiert mit Fehlerhinweis
                else d.sched.splice(d.sched.indexOf(s), 1);
            }
            if (changed) { d.sched.sort((a, b) => a.at - b.at); store.save(gid); }
        }
        return sent;
    }
    /** Geplante Nachrichten der Webseite (Discord-Zentrale) einmalig übernehmen – nur Kanäle dieses Servers, Webseite prüft das Recht */
    async function importSite(w) {
        if (!site) return 0;
        const r = await site.call('scheduled_list', { uid: w.uid }).catch(e => { log('Webseite (geplant):', e.message); return null; });
        if (!r || !Array.isArray(r.items) || !r.items.length) return 0;
        const list = await channels(w.gid), mine = new Set(list.map(c => c.id)), l = sched(w.gid), have = new Set(l.map(s => s.site_id).filter(Boolean));
        const take = r.items.filter(s => s && /^[\w-]{1,40}$/.test(String(s.id)) && ID.test(String(s.channel)) && mine.has(String(s.channel)) && s.payload && typeof s.payload === 'object');
        if (!take.length) return 0;
        for (const s of take) {
            if (have.has(String(s.id))) continue;
            const payload = Object.assign({}, s.payload); if (payload.content === '') delete payload.content;
            l.push({ id: 's' + String(s.id), site_id: String(s.id), channel: String(s.channel), channel_name: str(s.channel_name, 100), payload, at: Number(s.at) * 1000 || Date.now(),
                repeat: ['daily', 'weekly', 'monthly'].includes(s.repeat) ? s.repeat : 'none', paused: !!s.paused, by: str(s.created_by, 64) + ' (Webseite)', last_sent: (Number(s.last_sent) || 0) * 1000, last_error: str(s.last_error, 300) });
        }
        l.sort((a, b) => a.at - b.at); store.save(w.gid); store.flush(w.gid);
        await site.call('scheduled_ack', { uid: w.uid, guild: w.gid, ids: take.map(s => String(s.id)) }).catch(e => log('Webseite (Übernahme bestätigen):', e.message));
        log('Geplante Nachrichten von der Webseite übernommen:', w.gid, take.length);
        return take.length;
    }

    // ---------- Aktionen ----------
    const A = {
        async info({ w }) {
            const g = await rest('GET', '/guilds/' + w.gid + '?with_counts=true');
            const list = await channels(w.gid);
            let stats = null;
            try {
                const members = await rest('GET', '/guilds/' + w.gid + '/members?limit=1000');
                const now = Date.now(), bots = members.filter(m => m.user && m.user.bot).length;
                stats = { loaded: members.length, bots, humans: members.length - bots, boosters: members.filter(m => m.premium_since).length,
                    timeouts: members.filter(m => m.communication_disabled_until && Date.parse(m.communication_disabled_until) > now).length,
                    recent: [...members].sort((a, b) => String(b.joined_at).localeCompare(String(a.joined_at))).slice(0, 8).map(m => ({ id: m.user.id, name: m.nick || uname(m.user), avatar: avatar(m.user), joined: m.joined_at })) };
            } catch (e) { stats = { error: 'Mitgliederliste nicht lesbar – im Developer-Portal „Server Members Intent“ einschalten.' }; }
            return { guild: { name: g.name, description: g.description || '', members: g.approximate_member_count || 0, online: g.approximate_presence_count || 0, boosts: g.premium_subscription_count || 0,
                tier: g.premium_tier || 0, created: snowTs(w.gid), roles: (g.roles || []).length - 1, channels: list.length, emojis: (g.emojis || []).length, stickers: (g.stickers || []).length }, stats,
                me: { perms: Object.keys(P).filter(k => (w.perm & P[k]) === P[k]), owner: w.owner } };
        },
        /** Kanäle, die die Person sehen kann (mit Art, Kategorie, Thema) */
        async channels({ w, b }) {
            const list = await channels(w.gid, !!b.fresh), out = [];
            for (const c of list) { const { perm } = await chPerm(w, c.id); if ((perm & P.VIEW) !== P.VIEW) continue;
                out.push({ id: c.id, name: c.name, type: c.type, icon: (CH_TYPES[c.type] || ['•'])[0], type_name: (CH_TYPES[c.type] || ['', ''])[1], parent: c.parent_id || '', topic: c.topic || '', nsfw: !!c.nsfw,
                    position: c.position || 0, slowmode: c.rate_limit_per_user || 0, send: (perm & P.SEND) === P.SEND, manage: (perm & P.CHANNELS) === P.CHANNELS }); }
            out.sort((a, b) => (a.type === 4 ? 0 : 1) - (b.type === 4 ? 0 : 1) || a.position - b.position);
            return { channels: out };
        },
        // ----- Nachrichten -----
        async messages({ w, b }) {
            const ch = await needCh(w, b.channel, P.VIEW | P.HISTORY);
            const q = '?limit=50' + (b.before && ID.test(String(b.before)) ? '&before=' + b.before : '');
            const bot = await me();
            const list = await rest('GET', '/channels/' + ch.id + '/messages' + q);
            return { messages: (list || []).map(m => msgView(m, bot.id)), canManage: (await chPerm(w, ch.id)).perm & P.MESSAGES ? true : false };
        },
        async send({ w, b, who: name }) {
            const mentions = !!b.mentions;
            const bits = P.SEND | (b.embed ? P.EMBED : 0n) | (b.poll ? P.POLLS : 0n) | (mentions ? P.EVERYONE : 0n);
            const ch = await needCh(w, b.channel, bits);
            const r = await rest('POST', '/channels/' + ch.id + '/messages', buildPayload(b, { mentions }));
            log('Dashboard', name, w.gid, 'Nachricht gesendet #' + ch.id);
            return { msg: 'Nachricht gesendet.', id: r && r.id };
        },
        async msg_edit({ w, b }) {
            const ch = await needCh(w, b.channel, P.SEND | P.MESSAGES);
            const bot = await me(), m = await rest('GET', '/channels/' + ch.id + '/messages/' + id(b.message, 'Nachrichten-ID'));
            if (!m.author || m.author.id !== bot.id) bad('Nur Nachrichten des Bots lassen sich bearbeiten.');
            const p = buildPayload(b, { mentions: false }); delete p.poll; delete p.message_reference;
            if (!b.embed && m.embeds && m.embeds.length) p.embeds = m.embeds;   // Embed behalten, wenn nur der Text geändert wird
            await rest('PATCH', '/channels/' + ch.id + '/messages/' + m.id, Object.assign({ content: p.content || '' }, p));
            return { msg: 'Nachricht bearbeitet.' };
        },
        async msg_delete({ w, b, who: name }) {
            const ch = await needCh(w, b.channel, P.MESSAGES);
            await rest('DELETE', '/channels/' + ch.id + '/messages/' + id(b.message, 'Nachrichten-ID'), undefined, 0, reasonHdr(b.reason, name));
            return { msg: 'Nachricht gelöscht.' };
        },
        async msg_pin({ w, b }) {
            const ch = await needCh(w, b.channel, P.MESSAGES);
            await rest(b.on ? 'PUT' : 'DELETE', '/channels/' + ch.id + '/pins/' + id(b.message, 'Nachrichten-ID'));
            return { msg: b.on ? 'Angepinnt.' : 'Gelöst.' };
        },
        async msg_react({ w, b }) {
            const ch = await needCh(w, b.channel, P.REACT | P.HISTORY);
            let e = str(b.emoji, 64); const m = /^<a?:(\w+):(\d+)>$/.exec(e); if (m) e = m[1] + ':' + m[2];
            if (!e) bad('Bitte ein Emoji angeben.');
            await rest('PUT', '/channels/' + ch.id + '/messages/' + id(b.message, 'Nachrichten-ID') + '/reactions/' + encodeURIComponent(e) + '/@me');
            return { msg: 'Reaktion hinzugefügt.' };
        },
        async poll_end({ w, b }) {
            const ch = await needCh(w, b.channel, P.MESSAGES);
            await rest('POST', '/channels/' + ch.id + '/polls/' + id(b.message, 'Nachrichten-ID') + '/expire');
            return { msg: 'Umfrage beendet.' };
        },
        async purge({ w, b, who: name }) {
            const ch = await needCh(w, b.channel, P.MESSAGES | P.HISTORY);
            const count = Math.max(1, Math.min(100, Math.round(Number(b.count)) || 20)), filter = String(b.filter || 'all'), needle = str(b.text, 100).toLowerCase(), u = String(b.user || '');
            const bot = await me(), limit = Date.now() - 14 * 86400000 + 3600000;
            const list = await rest('GET', '/channels/' + ch.id + '/messages?limit=100'), ids = [];
            for (const m of list || []) {
                if (ids.length >= count) break;
                if (Date.parse(m.timestamp) < limit || m.pinned) continue;
                if (filter === 'bots' && !(m.author && m.author.bot)) continue;
                if (filter === 'mine' && !(m.author && m.author.id === bot.id)) continue;
                if (filter === 'user' && !(m.author && m.author.id === u)) continue;
                if (filter === 'text' && (!needle || !String(m.content || '').toLowerCase().includes(needle))) continue;
                if (filter === 'links' && !/https?:\/\//.test(String(m.content || ''))) continue;
                if (filter === 'files' && !(m.attachments && m.attachments.length)) continue;
                ids.push(m.id);
            }
            if (!ids.length) bad('Keine passenden Nachrichten (Discord löscht in einem Rutsch nur Nachrichten der letzten 14 Tage, angepinnte bleiben stehen).');
            if (ids.length === 1) await rest('DELETE', '/channels/' + ch.id + '/messages/' + ids[0], undefined, 0, reasonHdr(b.reason || 'Aufräumen', name));
            else await rest('POST', '/channels/' + ch.id + '/messages/bulk-delete', { messages: ids }, 0, reasonHdr(b.reason || 'Aufräumen', name));
            log('Dashboard', name, w.gid, ids.length + ' Nachrichten gelöscht #' + ch.id);
            return { msg: ids.length + ' Nachricht(en) gelöscht.' };
        },
        async thread_create({ w, b, who: name }) {
            const ch = await needCh(w, b.channel, P.PUB_THREADS);
            const n = str(b.name, 100); if (!n) bad('Bitte einen Thread-Namen angeben.');
            const arch = [60, 1440, 4320, 10080].includes(Number(b.archive)) ? Number(b.archive) : 1440;
            const path = '/channels/' + ch.id + (b.message ? '/messages/' + id(b.message, 'Nachrichten-ID') : '') + '/threads';
            await rest('POST', path, Object.assign({ name: n, auto_archive_duration: arch }, b.message ? {} : { type: 11 }), 0, reasonHdr('', name));
            return { msg: 'Thread „' + n + '“ erstellt.' };
        },
        async threads({ w }) {
            const r = await rest('GET', '/guilds/' + w.gid + '/threads/active'), out = [];
            for (const t of (r && r.threads) || []) { const { perm } = await chPerm(w, t.parent_id || t.id).catch(() => ({ perm: 0n })); if ((perm & P.VIEW) !== P.VIEW) continue;
                out.push({ id: t.id, name: t.name, parent: t.parent_id || '', messages: t.message_count || 0, members: t.member_count || 0, archived: !!(t.thread_metadata && t.thread_metadata.archived), locked: !!(t.thread_metadata && t.thread_metadata.locked) }); }
            return { threads: out };
        },
        async thread_edit({ w, b, who: name }) {
            const t = await rest('GET', '/channels/' + id(b.thread, 'Thread-ID'));
            if (!t || String(t.guild_id) !== w.gid || !THREAD_TYPES.includes(t.type)) bad('Thread nicht gefunden.');
            await needCh(w, t.parent_id, P.THREADS);
            const body = {}; for (const k of ['archived', 'locked']) if (k in b) body[k] = !!b[k];
            await rest('PATCH', '/channels/' + t.id, body, 0, reasonHdr('', name));
            return { msg: 'Thread geändert.' };
        },
        // ----- Webhooks & Persona -----
        async webhooks({ w }) {
            need(w, P.WEBHOOKS);
            const list = await rest('GET', '/guilds/' + w.gid + '/webhooks'), names = new Map((await channels(w.gid)).map(c => [c.id, c.name]));
            return { webhooks: (list || []).map(h => ({ id: h.id, name: h.name || '', channel: names.get(h.channel_id) || '', type: h.type || 1, by: h.user ? uname(h.user) : '' })) };
        },
        async webhook_create({ w, b, who: name }) {
            const ch = await needCh(w, b.channel, P.WEBHOOKS);
            const h = await rest('POST', '/channels/' + ch.id + '/webhooks', { name: str(b.name, 80) || 'Webhook' }, 0, reasonHdr('', name));
            return { msg: 'Webhook erstellt – die Adresse wird nur jetzt angezeigt.', url: 'https://discord.com/api/webhooks/' + h.id + '/' + h.token };
        },
        async webhook_delete({ w, b, who: name }) {
            need(w, P.WEBHOOKS);
            const h = await rest('GET', '/webhooks/' + id(b.webhook, 'Webhook-ID'));
            if (!h || String(h.guild_id) !== w.gid) bad('Webhook gehört nicht zu diesem Server.');
            await needCh(w, h.channel_id, P.WEBHOOKS);
            await rest('DELETE', '/webhooks/' + h.id, undefined, 0, reasonHdr('', name));
            const d = store.get(w.gid); if (d.personas) for (const [k, v] of Object.entries(d.personas)) if (v.id === h.id) delete d.personas[k]; store.save(w.gid);
            return { msg: 'Webhook gelöscht.' };
        },
        /** Als „Persona“ senden: eigener Name + Bild über einen Webhook des Kanals (wird bei Bedarf angelegt und gemerkt) */
        async send_webhook({ w, b, who: name }) {
            const ch = await needCh(w, b.channel, P.WEBHOOKS | P.SEND);
            if (ch.thread) bad('Als Persona geht nur in normale Kanäle.');
            const p = buildPayload(b, { mentions: !!b.mentions });
            if (b.mentions) await needCh(w, ch.id, P.EVERYONE);
            delete p.message_reference;
            p.username = str(b.wh_name, 80) || 'GhostNode';
            if (/discord|clyde/i.test(p.username)) bad('Namen mit „Discord“ oder „Clyde“ erlaubt Discord für Webhooks nicht.');
            const av = httpsUrl(b.wh_avatar); if (av) p.avatar_url = av;
            const d = store.get(w.gid); d.personas = d.personas || {};
            for (let i = 0; i < 2; i++) {
                let h = d.personas[ch.id];
                if (!h) { const x = await rest('POST', '/channels/' + ch.id + '/webhooks', { name: 'GhostNode Persona' }, 0, reasonHdr('Persona-Nachrichten', name)); h = d.personas[ch.id] = { id: x.id, token: x.token }; store.save(w.gid); }
                try { await rest('POST', '/webhooks/' + h.id + '/' + h.token + '?wait=true', p); break; }
                catch (e) { if (i || !/HTTP 404|Unknown Webhook/.test(e.message)) throw e; delete d.personas[ch.id]; }
            }
            log('Dashboard', name, w.gid, 'Persona-Nachricht #' + ch.id);
            return { msg: 'Als „' + p.username + '“ gesendet.' };
        },
        // ----- Kanäle & Einladungen -----
        async channel_create({ w, b, who: name }) {
            need(w, P.CHANNELS);
            const n = str(b.name, 100); if (!n) bad('Bitte einen Kanalnamen eingeben.');
            const type = [0, 2, 4, 5, 15].includes(Number(b.type)) ? Number(b.type) : 0, body = { name: n, type };
            if (b.parent && type !== 4) { const par = (await channels(w.gid)).find(c => c.id === String(b.parent) && c.type === 4); if (!par) bad('Unbekannte Kategorie.'); body.parent_id = par.id; }
            const t = str(b.topic, 1024); if (t && type !== 4 && type !== 2) body.topic = t;
            await rest('POST', '/guilds/' + w.gid + '/channels', body, 0, reasonHdr(b.reason, name));
            chans.delete(w.gid);
            return { msg: 'Kanal „' + n + '“ erstellt.' };
        },
        async channel_edit({ w, b, who: name }) {
            const ch = await needCh(w, b.channel, P.CHANNELS);
            const body = {};
            if ('name' in b) { body.name = str(b.name, 100); if (!body.name) bad('Name fehlt.'); }
            if ('topic' in b) body.topic = str(b.topic, 1024);
            if ('slowmode' in b) body.rate_limit_per_user = Math.max(0, Math.min(21600, Math.round(Number(b.slowmode)) || 0));
            if ('nsfw' in b) body.nsfw = !!b.nsfw;
            await rest('PATCH', '/channels/' + ch.id, body, 0, reasonHdr(b.reason, name));
            chans.delete(w.gid);
            return { msg: 'Kanal gespeichert.' };
        },
        async channel_delete({ w, b, who: name }) {
            const ch = await needCh(w, b.channel, P.CHANNELS);
            if (b.confirm !== ch.name) bad('Zum Löschen den Kanalnamen genau eintippen.');
            await rest('DELETE', '/channels/' + ch.id, undefined, 0, reasonHdr(b.reason, name));
            chans.delete(w.gid);
            log('Dashboard', name, w.gid, 'Kanal gelöscht #' + ch.name);
            return { msg: 'Kanal gelöscht.' };
        },
        async invites({ w }) {
            const list = await rest('GET', '/guilds/' + w.gid + '/invites');
            return { invites: (list || []).map(i => ({ code: i.code, channel: (i.channel && i.channel.name) || '', uses: i.uses || 0, max: i.max_uses || 0, inviter: i.inviter ? uname(i.inviter) : '', expires: i.expires_at || null, temporary: !!i.temporary })) };
        },
        async invite_create({ w, b, who: name }) {
            const ch = await needCh(w, b.channel, P.INVITE);
            const r = await rest('POST', '/channels/' + ch.id + '/invites', { max_age: Math.max(0, Math.min(604800, Math.round(Number(b.max_age)) || 0)), max_uses: Math.max(0, Math.min(100, Math.round(Number(b.max_uses)) || 0)), unique: true }, 0, reasonHdr('', name));
            return { msg: 'Einladung erstellt.', url: 'https://discord.gg/' + r.code };
        },
        async invite_delete({ w, b, who: name }) {
            const code = String(b.code || ''); if (!/^[\w-]{2,32}$/.test(code)) bad('Ungültiger Code.');
            const inv = await rest('GET', '/invites/' + code);
            if (!inv || !inv.guild || String(inv.guild.id) !== w.gid) bad('Einladung gehört nicht zu diesem Server.');
            await rest('DELETE', '/invites/' + code, undefined, 0, reasonHdr('', name));
            return { msg: 'Einladung gelöscht.' };
        },
        // ----- Mitglieder & Moderation -----
        async members({ w, b }) {
            const q = str(b.q, 50);
            const list = q ? await rest('GET', '/guilds/' + w.gid + '/members/search?limit=100&query=' + encodeURIComponent(q))
                : await rest('GET', '/guilds/' + w.gid + '/members?limit=200' + (b.after && ID.test(String(b.after)) ? '&after=' + b.after : ''));
            return { members: (list || []).filter(m => m && m.user).map(memberView), me: { top: w.top, owner: w.owner } };
        },
        async member_kick({ w, b, who: name }) {
            need(w, P.KICK); const u = id(b.user, 'Nutzer-ID'); await targetOk(w, u);
            await rest('DELETE', '/guilds/' + w.gid + '/members/' + u, undefined, 0, reasonHdr(b.reason, name));
            log('Dashboard', name, w.gid, 'Kick ' + u);
            return { msg: 'Gekickt.' };
        },
        async member_ban({ w, b, who: name }) {
            need(w, P.BAN); const u = id(b.user, 'Nutzer-ID'); await targetOk(w, u, { allowGone: true });
            await rest('PUT', '/guilds/' + w.gid + '/bans/' + u, { delete_message_seconds: Math.max(0, Math.min(7, Math.round(Number(b.days)) || 0)) * 86400 }, 0, reasonHdr(b.reason, name));
            log('Dashboard', name, w.gid, 'Bann ' + u);
            return { msg: 'Gebannt.' };
        },
        async member_unban({ w, b, who: name }) {
            need(w, P.BAN); const u = id(b.user, 'Nutzer-ID');
            await rest('DELETE', '/guilds/' + w.gid + '/bans/' + u, undefined, 0, reasonHdr(b.reason, name));
            return { msg: 'Bann aufgehoben.' };
        },
        async member_timeout({ w, b, who: name }) {
            need(w, P.MODERATE); const u = id(b.user, 'Nutzer-ID'); const m = await targetOk(w, u);
            let tp = 0n; for (const r of m.roles || []) { const x = w.roles.get(String(r)); if (x) tp |= BigInt(x.permissions || 0); }
            if ((tp & P.ADMIN) === P.ADMIN) bad('Administratoren kann Discord kein Timeout geben.');
            const min = Math.max(0, Math.min(40320, Math.round(Number(b.minutes)) || 0));
            await rest('PATCH', '/guilds/' + w.gid + '/members/' + u, { communication_disabled_until: min ? new Date(Date.now() + min * 60000).toISOString() : null }, 0, reasonHdr(b.reason, name));
            return { msg: min ? 'Timeout gesetzt.' : 'Timeout aufgehoben.' };
        },
        async member_nick({ w, b, who: name }) {
            need(w, P.NICKS); const u = id(b.user, 'Nutzer-ID'); await targetOk(w, u);
            await rest('PATCH', '/guilds/' + w.gid + '/members/' + u, { nick: str(b.nick, 32) || null }, 0, reasonHdr('', name));
            return { msg: 'Spitzname geändert.' };
        },
        async member_role({ w, b, who: name }) {
            need(w, P.ROLES); const u = id(b.user, 'Nutzer-ID'), r = below(w, id(b.role, 'Rollen-ID'));
            if (u !== w.uid) await targetOk(w, u);
            await rest(b.on ? 'PUT' : 'DELETE', '/guilds/' + w.gid + '/members/' + u + '/roles/' + r.id, undefined, 0, reasonHdr('', name));
            return { msg: b.on ? 'Rolle vergeben.' : 'Rolle entzogen.' };
        },
        async bans({ w }) {
            need(w, P.BAN);
            const list = await rest('GET', '/guilds/' + w.gid + '/bans?limit=200');
            return { bans: (list || []).map(x => ({ id: x.user.id, name: uname(x.user), avatar: avatar(x.user), reason: x.reason || '' })) };
        },
        async audit({ w }) {
            need(w, P.AUDIT);
            const r = await rest('GET', '/guilds/' + w.gid + '/audit-logs?limit=60'), users = new Map(((r && r.users) || []).map(u => [u.id, uname(u)]));
            return { entries: ((r && r.audit_log_entries) || []).map(e => ({ ts: snowTs(e.id), action: AUDIT_NAMES[e.action_type] || 'Aktion ' + e.action_type, type: e.action_type,
                user: users.get(e.user_id) || e.user_id || '', target: users.get(e.target_id) || e.target_id || '', reason: e.reason || '' })) };
        },
        // ----- Rollen -----
        async roles({ w }) {
            const list = await rest('GET', '/guilds/' + w.gid + '/roles');
            return { roles: (list || []).sort((a, b) => b.position - a.position).map(r => { const p = BigInt(r.permissions || 0); return { id: r.id, name: r.name, color: hex(r.color), position: r.position, hoist: !!r.hoist,
                mentionable: !!r.mentionable, managed: !!r.managed, everyone: r.id === w.gid, admin: (p & P.ADMIN) === P.ADMIN, mod: (p & (P.KICK | P.BAN | P.MODERATE)) !== 0n,
                editable: !r.managed && r.id !== w.gid && (w.owner || r.position < w.top) && (w.perm & P.ROLES) === P.ROLES }; }), me: { top: w.top, owner: w.owner } };
        },
        async role_save({ w, b, who: name }) {
            need(w, P.ROLES);
            const body = { name: str(b.name, 100), color: color(b.color) || 0, hoist: !!b.hoist, mentionable: !!b.mentionable };
            if (!body.name) bad('Bitte einen Rollennamen angeben.');
            if (b.role) { const r = below(w, id(b.role, 'Rollen-ID')); await rest('PATCH', '/guilds/' + w.gid + '/roles/' + r.id, body, 0, reasonHdr('', name)); }
            else await rest('POST', '/guilds/' + w.gid + '/roles', Object.assign({ permissions: '0' }, body), 0, reasonHdr('', name));   // neue Rollen ohne Rechte
            who.clear(); guard.clear(w.gid);
            return { msg: 'Rolle „' + body.name + '“ gespeichert.' };
        },
        async role_delete({ w, b, who: name }) {
            need(w, P.ROLES); const r = below(w, id(b.role, 'Rollen-ID'));
            if (b.confirm !== r.name) bad('Zum Löschen den Rollennamen genau eintippen.');
            await rest('DELETE', '/guilds/' + w.gid + '/roles/' + r.id, undefined, 0, reasonHdr('', name));
            who.clear(); guard.clear(w.gid); log('Dashboard', name, w.gid, 'Rolle gelöscht ' + r.name);
            return { msg: 'Rolle gelöscht.' };
        },
        // ----- Emojis & Sticker -----
        async emojis({ w }) {
            const [em, st] = await Promise.all([rest('GET', '/guilds/' + w.gid + '/emojis'), rest('GET', '/guilds/' + w.gid + '/stickers').catch(() => [])]);
            return { emojis: (em || []).map(e => ({ id: e.id, name: e.name, animated: !!e.animated, url: 'https://cdn.discordapp.com/emojis/' + e.id + '.' + (e.animated ? 'gif' : 'png') + '?size=96', managed: !!e.managed, by: e.user ? uname(e.user) : '' })),
                stickers: (st || []).map(s => ({ id: s.id, name: s.name, desc: s.description || '', url: 'https://cdn.discordapp.com/stickers/' + s.id + '.png?size=160' })),
                limit: [50, 100, 150, 250][w.guild.premium_tier || 0] || 50, canCreate: (w.perm & (P.CREATE_EXPR | P.EXPR)) !== 0n, canManage: (w.perm & P.EXPR) === P.EXPR };
        },
        async emoji_upload({ w, b, who: name }) {
            if ((w.perm & (P.CREATE_EXPR | P.EXPR)) === 0n) need(w, P.CREATE_EXPR);
            const n = String(b.name || '').trim().replace(/\W/g, '_').slice(0, 32); if (n.length < 2) bad('Name: mindestens 2 Zeichen (Buchstaben, Zahlen, _).');
            const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || ''));
            if (!m) bad('Nur PNG, JPG, GIF oder WebP.');
            if (Buffer.from(m[2], 'base64').length > 256 * 1024) bad('Emojis dürfen höchstens 256 KB groß sein.');
            await rest('POST', '/guilds/' + w.gid + '/emojis', { name: n, image: 'data:' + m[1] + ';base64,' + m[2] }, 0, reasonHdr('', name));
            return { msg: 'Emoji :' + n + ': hochgeladen.' };
        },
        async emoji_rename({ w, b }) {
            need(w, P.EXPR); const n = String(b.name || '').trim().replace(/\W/g, '_').slice(0, 32); if (n.length < 2) bad('Name: mindestens 2 Zeichen.');
            await rest('PATCH', '/guilds/' + w.gid + '/emojis/' + id(b.emoji, 'Emoji-ID'), { name: n });
            return { msg: 'Umbenannt.' };
        },
        async emoji_delete({ w, b, who: name }) {
            need(w, P.EXPR); await rest('DELETE', '/guilds/' + w.gid + '/emojis/' + id(b.emoji, 'Emoji-ID'), undefined, 0, reasonHdr('', name));
            return { msg: 'Emoji gelöscht.' };
        },
        async sticker_delete({ w, b, who: name }) {
            need(w, P.EXPR); await rest('DELETE', '/guilds/' + w.gid + '/stickers/' + id(b.sticker, 'Sticker-ID'), undefined, 0, reasonHdr('', name));
            return { msg: 'Sticker gelöscht.' };
        },
        // ----- Discord-AutoMod-Regeln (zusätzlich zum AutoMod des Bots) -----
        async automod_rules({ w }) {
            need(w, P.GUILD);
            const list = await rest('GET', '/guilds/' + w.gid + '/auto-moderation/rules');
            return { rules: (list || []).map(r => ({ id: r.id, name: r.name, enabled: !!r.enabled, trigger: r.trigger_type, keywords: ((r.trigger_metadata || {}).keyword_filter || []).slice(0, 50),
                presets: (r.trigger_metadata || {}).presets || [], mention_limit: (r.trigger_metadata || {}).mention_total_limit || 0, actions: (r.actions || []).map(a => a.type) })) };
        },
        async automod_create({ w, b, who: name }) {
            need(w, P.GUILD);
            const trigger = Number(b.trigger); if (![1, 3, 4, 5].includes(trigger)) bad('Unbekannte Regel-Art.');
            const meta = {};
            if (trigger === 1) { const kw = String(b.keywords || '').split(/[\n,]+/).map(k => k.trim().slice(0, 60)).filter(Boolean).slice(0, 1000); if (!kw.length) bad('Bitte mindestens ein Wort angeben (Sternchen erlaubt, z. B. *spam*).'); meta.keyword_filter = kw; }
            if (trigger === 4) { const pr = (Array.isArray(b.presets) ? b.presets : []).map(Number).filter(x => [1, 2, 3].includes(x)); meta.presets = pr.length ? pr : [1, 2, 3]; }
            if (trigger === 5) meta.mention_total_limit = Math.max(1, Math.min(50, Math.round(Number(b.mention_limit)) || 5));
            const actions = [{ type: 1, metadata: { custom_message: str(b.block_msg, 150) || 'Diese Nachricht wurde von der Moderation blockiert.' } }];
            if (b.alert) { const known = (await channels(w.gid)).some(c => c.id === String(b.alert)); if (!known) bad('Unbekannter Kanal.'); actions.push({ type: 2, metadata: { channel_id: String(b.alert) } }); }
            const to = Math.round(Number(b.timeout)) || 0;
            if (to > 0 && [1, 5].includes(trigger)) { need(w, P.MODERATE); actions.push({ type: 3, metadata: { duration_seconds: Math.min(2419200, to * 60) } }); }
            await rest('POST', '/guilds/' + w.gid + '/auto-moderation/rules', { name: str(b.name, 100) || 'Regel', event_type: 1, trigger_type: trigger, trigger_metadata: meta, actions, enabled: true }, 0, reasonHdr('', name));
            return { msg: 'AutoMod-Regel erstellt.' };
        },
        async automod_toggle({ w, b, who: name }) {
            need(w, P.GUILD); await rest('PATCH', '/guilds/' + w.gid + '/auto-moderation/rules/' + id(b.rule, 'Regel-ID'), { enabled: !!b.on }, 0, reasonHdr('', name));
            return { msg: b.on ? 'Regel aktiv.' : 'Regel pausiert.' };
        },
        async automod_delete({ w, b, who: name }) {
            need(w, P.GUILD); await rest('DELETE', '/guilds/' + w.gid + '/auto-moderation/rules/' + id(b.rule, 'Regel-ID'), undefined, 0, reasonHdr('', name));
            return { msg: 'Regel gelöscht.' };
        },
        // ----- Server-Events + Kalender der Webseite -----
        async events({ w, s }) {
            const list = await rest('GET', '/guilds/' + w.gid + '/scheduled-events?with_user_count=true');
            const out = { events: (list || []).map(e => ({ id: e.id, name: e.name, desc: e.description || '', start: Date.parse(e.scheduled_start_time) || 0, end: Date.parse(e.scheduled_end_time) || 0,
                location: (e.entity_metadata && e.entity_metadata.location) || '', channel: e.channel_id || '', users: e.user_count || 0, status: e.status || 1 })).sort((a, b) => a.start - b.start),
                canCreate: (w.perm & (P.CREATE_EVENTS | P.EVENTS)) !== 0n, canManage: (w.perm & P.EVENTS) === P.EVENTS, calendar: null, calendarEdit: false, site: !!site };
            if (site && s.via === 'ghostnode') {
                const r = await site.call('calendar', { uid: w.uid, days: 120 }).catch(e => ({ error: e.message }));
                if (r && Array.isArray(r.items)) { out.calendar = r.items.slice(0, 60); out.calendarEdit = !!r.edit; } else out.calendarError = (r && r.error) || 'Kalender nicht erreichbar.';
            }
            return out;
        },
        async event_create({ w, b, who: name }) {
            if ((w.perm & (P.CREATE_EVENTS | P.EVENTS)) === 0n) need(w, P.CREATE_EVENTS);
            const n = str(b.name, 100), start = Number(b.start) || Date.parse(b.start) || 0;
            let end = Number(b.end) || Date.parse(b.end) || 0;
            if (!n || !start) bad('Bitte Name und Beginn angeben.');
            if (start < Date.now() + 60000) bad('Discord-Events müssen in der Zukunft beginnen.');
            if (end <= start) end = start + 3600000;
            const r = await rest('POST', '/guilds/' + w.gid + '/scheduled-events', { name: n, privacy_level: 2, entity_type: 3, scheduled_start_time: new Date(start).toISOString(), scheduled_end_time: new Date(end).toISOString(),
                entity_metadata: { location: str(b.location, 100) || 'Online' }, description: str(b.description, 1000) }, 0, reasonHdr('', name));
            log('Dashboard', name, w.gid, 'Event erstellt ' + n);
            return { msg: 'Event „' + n + '“ auf Discord angelegt.', id: r && r.id };
        },
        async event_delete({ w, b, who: name }) {
            need(w, P.EVENTS);
            await rest('DELETE', '/guilds/' + w.gid + '/scheduled-events/' + id(b.event, 'Event-ID'), undefined, 0, reasonHdr('', name));
            return { msg: 'Event gelöscht.' };
        },
        /** Discord-Event in den Kalender der Webseite – die Webseite prüft „Kalender bearbeiten“ des verknüpften Kontos */
        async event_to_calendar({ w, b, s }) {
            if (!site || s.via !== 'ghostnode') bad('Der Kalender-Abgleich geht nur mit Anmeldung über die GhostNode-Webseite.');
            const e = await rest('GET', '/guilds/' + w.gid + '/scheduled-events/' + id(b.event, 'Event-ID'));
            const start = Date.parse(e.scheduled_start_time), end = Date.parse(e.scheduled_end_time) || start + 3600000;
            const r = await site.call('calendar_add', { uid: w.uid, event: { id: e.id, guild: w.gid, name: str(e.name, 100), start: Math.floor(start / 1000), end: Math.floor(end / 1000),
                location: str((e.entity_metadata && e.entity_metadata.location) || 'Discord', 100), description: str(e.description, 1000) } });
            return { msg: r && r.dup ? 'Steht schon im Kalender.' : 'In den Kalender übernommen.' };
        },
        async countdowns({ s, w }) {
            if (!site || s.via !== 'ghostnode') return { items: [] };
            const r = await site.call('countdowns', { uid: w.uid }).catch(() => null);
            return { items: (r && Array.isArray(r.items) ? r.items : []).slice(0, 30) };
        },
        // ----- Geplante Nachrichten -----
        async scheduled({ w, s }) {
            const imported = s.via === 'ghostnode' ? await importSite(w).catch(e => { log('Übernahme:', e.message); return 0; }) : 0;
            return { imported, items: sched(w.gid).map(x => ({ id: x.id, channel: x.channel, channel_name: x.channel_name || '', at: x.at, repeat: x.repeat || 'none', paused: !!x.paused, by: x.by || '',
                last_sent: x.last_sent || 0, last_error: x.last_error || '', preview: str((x.payload && (x.payload.content || (x.payload.embeds && x.payload.embeds[0] && (x.payload.embeds[0].title || x.payload.embeds[0].description)) || (x.payload.poll && x.payload.poll.question.text))) || '', 120) })) };
        },
        async schedule_save({ w, b, who: name }) {
            const at = Number(b.at) || Date.parse(b.at) || 0;
            if (!at || at < Date.now() - 60000) bad('Bitte einen Zeitpunkt in der Zukunft wählen.');
            const l = sched(w.gid); if (l.length >= 100) bad('Maximal 100 geplante Nachrichten.');
            const mentions = !!b.mentions;
            const ch = await needCh(w, b.channel, P.SEND | (b.embed ? P.EMBED : 0n) | (b.poll ? P.POLLS : 0n) | (mentions ? P.EVERYONE : 0n));
            l.push({ id: require('crypto').randomBytes(6).toString('hex'), channel: ch.id, channel_name: ch.name || '', payload: buildPayload(b, { mentions }), at, repeat: ['daily', 'weekly', 'monthly'].includes(b.repeat) ? b.repeat : 'none',
                paused: false, by: str(name, 64), by_id: w.uid, last_sent: 0, last_error: '' });
            l.sort((x, y) => x.at - y.at); store.save(w.gid);
            return { msg: 'Geplant für ' + new Date(at).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' }) + '.' };
        },
        async schedule_do({ w, b }) {
            const l = sched(w.gid), x = l.find(y => y.id === String(b.id || ''));
            if (!x) bad('Nicht gefunden.');
            const op = String(b.op || '');
            if (op === 'delete') l.splice(l.indexOf(x), 1);
            else if (op === 'toggle') { x.paused = !x.paused; if (!x.paused && x.at < Date.now()) x.at = Date.now() + 60000; if (!x.paused) x.last_error = ''; }
            else if (op === 'now') { await needCh(w, x.channel, P.SEND); await sendOne(w.gid, x); x.last_sent = Date.now(); x.last_error = ''; if (!x.repeat || x.repeat === 'none') l.splice(l.indexOf(x), 1); }
            else bad('Unbekannte Aktion.');
            store.save(w.gid);
            return { msg: { delete: 'Gelöscht.', toggle: 'Geändert.', now: 'Gesendet.' }[op] };
        },
    };

    /** Einstieg aus dashboard.js: Session s, Server gid, Aktion act, Daten b */
    async function handle(s, gid, act, b) {
        const fn = Object.prototype.hasOwnProperty.call(A, act) ? A[act] : null;
        if (!fn) bad('Unbekannte Aktion.');
        const w = await whoami(gid, s.user.id, true);   // 9.4: Mitgliedschaft und Rechte bei jeder Aktion live prüfen
        need(w, P.GUILD);   // Grundrecht des Dashboards bleibt „Server verwalten“
        return fn({ w, b: b || {}, s, who: s.user.name });
    }
    /** 2.8: weitere Dashboard-Aktionen (website.js, adult.js) – gleiche Prüfung (Mitglied + „Server verwalten“) in handle() */
    const helpers = { need, needCh, below, assignable, guard, chPerm, channels, whoami, P, bad, str };
    const extend = more => { for (const [k, f] of Object.entries(more)) { if (Object.prototype.hasOwnProperty.call(A, k)) throw new Error('Aktion doppelt: ' + k); A[k] = f; } };
    return { handle, tick, importSite, A, helpers, extend, _who: who };
}

module.exports = { create, buildPayload, P };
