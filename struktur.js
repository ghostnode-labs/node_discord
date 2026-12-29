'use strict';
/*
 * „Kanäle & Rollen“ für GhostChat und Telegram (Dashboard des Heim-Servers, nur Besitzerin – Rechte prüft dashboard.js, sichtbare
 * Räume rooms.js). Jede Änderung: Raum frisch prüfen, eigene Rückfrage (b.confirm), Protokoll auch bei Teilerfolg und Fehlschlag –
 * ohne Links und ohne Inhalte. Die Aufrufe der Anbieter stehen in matrix.js/telegram.js (admin.struct).
 * Nach https://spec.matrix.org (createRoom, Zustandsereignisse, Spaces) und https://core.telegram.org/bots/api, eigener Code.
 */
const crypto = require('crypto');
const bild = require('./bild');

const MAX_INVITES = 10, MAX_LINKS = 50, MAX_TOPICS = 300, PHOTO_MAX = 512 * 1024;
const MXID = /^@[^\s:]{1,120}:[A-Za-z0-9.\-:[\]]{1,120}$/;
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Regional_Indicator}\u20E3]/u;
const bad = m => { throw new Error(m); };
const line = (v, max) => String(v === undefined || v === null ? '' : v).replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const need = (v, max, what) => { const s = line(v, max + 1); if (!s) bad(what + ' fehlt.'); if (s.length > max) bad(what + ': höchstens ' + max + ' Zeichen.'); return s; };
const opt = (v, max, what) => { const s = String(v || '').trim(); if (s.length > max) bad(what + ': höchstens ' + max + ' Zeichen.'); return s; };
/** Admin-Rechte in Telegram, die vergeben werden können (nie can_promote_members) */
const TG_RIGHTS = [['can_manage_chat', 'Gruppe verwalten'], ['can_delete_messages', 'Nachrichten löschen'], ['can_restrict_members', 'Mitglieder sperren'], ['can_invite_users', 'Einladen'],
    ['can_pin_messages', 'Anheften'], ['can_manage_topics', 'Themen verwalten'], ['can_change_info', 'Gruppeninfo ändern'], ['can_manage_video_chats', 'Videochats verwalten']];

/** core = { data(), save, flush, now, log, sleep, audit(who, was, key), adapters(plat), mod, need(key) → sichtbarer Raum, ticketTopics(key) → Set } */
function create(core) {
    const { save, now, audit } = core;
    const sleep = core.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const d = () => core.data();
    const confirmed = b => { if (b.confirm !== true) bad('Bitte bestätigen.'); };
    /** Schritt mit Protokoll – auch der Fehlschlag wird festgehalten */
    async function logged(who, what, key, fn) {
        try { const r = await fn(); audit(who, what, key); return r; }
        catch (e) { audit(who, what + ' fehlgeschlagen' + (e.unclear ? ' (unklar, ob ausgeführt)' : ''), key); throw e; }
    }
    /** frisch freigegeben → { plat, a (mod), x (struct), room } */
    async function ready(key) {
        const c = await core.mod.ready(key);
        return { plat: c.plat, id: c.id, a: c.a, room: c.room, x: core.adapters(c.plat).struct };
    }

    // ---------------- GhostChat: Räume anlegen ----------------
    function people(list, max = MAX_INVITES) {
        const l = [...new Set((Array.isArray(list) ? list : String(list || '').split(/[\s,;]+/)).map(s => String(s).trim()).filter(Boolean))];
        if (l.length > max) bad('Höchstens ' + max + ' Personen je Raum.');
        for (const u of l) if (!MXID.test(u)) bad('Keine gültige Kennung: ' + line(u, 60) + ' (so: @name:server)');
        return l;
    }
    /** vor allem anderen: kann hier überhaupt angelegt werden? */
    function canCreate() {
        const a = core.adapters('matrix'), x = a && a.struct;
        if (!x || !x.bot()) bad('GhostChat ist nicht verbunden.');
        if (x.restricted()) bad('Mit gesetztem MATRIX_ALLOWED_ROOMS legt der Bot keine Räume an – neue Räume stünden nicht auf der Liste.');
        return x;
    }
    /**
     * Privaten, nicht föderierten Raum anlegen, prüfen und erst DANN einladen (einzeln, 1 s Abstand).
     * o = { name, topic?, space?, invites[], history?, levels?, onId?, stop? } → { id, invited, failed }
     */
    async function makeRoom(o) {
        const x = canCreate(), invites = people(o.invites);
        const state = (type, content) => ({ type, state_key: '', content });
        const body = Object.assign({
            // public_chat: sonst verschlüsselt der Server private Räume von selbst; die Einladungs-Pflicht setzt initial_state
            preset: 'public_chat', visibility: 'private', name: o.name,
            initial_state: [state('m.room.join_rules', { join_rule: 'invite' }), state('m.room.guest_access', { guest_access: 'forbidden' }), state('m.room.history_visibility', { history_visibility: o.history || 'shared' })],
            creation_content: Object.assign({ 'm.federate': false }, o.space ? { type: 'm.space' } : {}),
            power_level_content_override: Object.assign({ invite: 50 }, o.levels),
        }, o.topic ? { topic: o.topic } : {});
        let id;
        try { id = await x.create(body); }
        catch (e) {
            if (e.status === 403) bad('Keine Erlaubnis: Der Server lässt den Bot keine Räume anlegen.');
            if (e.unclear) bad('Unklar, ob der Raum angelegt wurde – bitte in GhostChat nachsehen.');
            throw e;
        }
        if (o.onId) o.onId(id);
        const why = await x.check(id);
        if (why) {
            try { await x.drop(id); } catch (e) { bad(why + ' Das Verlassen ist fehlgeschlagen – der Bot ist noch in diesem Raum.'); }
            throw Object.assign(new Error(why + ' Der Bot hat den Raum wieder verlassen.'), { left: true });
        }
        const invited = [], failed = [];
        for (const u of invites) {
            if (invited.length || failed.length) await sleep(1000);
            if (o.stop && o.stop()) break;
            try { await x.invite(id, u); invited.push(u); } catch (e) { failed.push(u); }
        }
        return { id, invited, failed };
    }
    async function spaceOf(key) {
        const v = await core.need(key);
        if (v.platform !== 'matrix' || v.kind !== 'Space') bad('Das Ziel ist kein Space.');
        const c = await ready(key), l = await c.a.levels(c.room), p = l.p.events || {};
        if (l.of(c.a.botId()) < Number(p['m.space.child'] === undefined ? (l.p.state_default === undefined ? 50 : l.p.state_default) : p['m.space.child'])) bad('Dem Bot fehlt im Space die Machtstufe zum Einhängen.');
        return c;
    }
    /** Raum in den Space einhängen (und im Raum auf den Space verweisen) */
    async function link(spaceRoom, child) {
        const x = core.adapters('matrix').struct, via = [x.server()];
        await x.putState(spaceRoom, 'm.space.child', { via }, child);
        await x.putState(child, 'm.space.parent', { via, canonical: true }, spaceRoom);
    }

    // ---------------- Anzeige ----------------
    const stateNeed = (l, type) => { const e = l.p.events || {}; const v = Number(e[type] === undefined ? (l.p.state_default === undefined ? 50 : l.p.state_default) : e[type]); return Number.isFinite(v) ? v : 50; };
    async function matrixView(c, key) {
        const l = await c.a.levels(c.room), mine = l.of(c.a.botId());
        const name = await c.x.state(c.room, 'm.room.name'), topic = await c.x.state(c.room, 'm.room.topic'), avatar = await c.x.state(c.room, 'm.room.avatar'), ce = await c.x.state(c.room, 'm.room.create');
        const right = (label, n) => ({ label, need: 'Power-Level ' + n + ', Bot hat ' + (mine === Infinity ? 'Ersteller' : mine), ok: mine >= n, missing: mine >= n ? '' : 'Power-Level ' + n });
        const members = await c.a.members(c.room);
        return { platform: 'matrix', name: String((name && name.name) || ''), topic: String((topic && topic.topic) || ''), avatar: !!(avatar && avatar.url), space: !!ce && ce.type === 'm.space',
            rights: [right('Name ändern', stateNeed(l, 'm.room.name')), right('Thema ändern', stateNeed(l, 'm.room.topic')), right('Bild ändern', stateNeed(l, 'm.room.avatar')), right('Rollen ändern', stateNeed(l, 'm.room.power_levels')), right('In diesen Space einhängen', stateNeed(l, 'm.space.child'))],
            botLevel: mine === Infinity ? 100 : mine,
            people: members.slice(0, 500).map(m => { const lv = l.of(m.id); return { id: m.id, name: m.name, level: lv === Infinity ? 'Ersteller' : lv, changeable: m.id !== c.a.botId() && lv < mine }; }) };
    }
    const links = key => (d().links[key] || []);
    async function telegramView(c, key) {
        const chat = await c.x.chat(c.room.id), me = await c.x.member(c.room, c.x.botId()), sup = c.room.type === 'supergroup';
        const has = k => !!me && (me.status === 'creator' || (me.status === 'administrator' && !!me[k]));
        const right = (label, k, what) => ({ label, need: 'Admin-Recht „' + what + '“', ok: has(k), missing: has(k) ? '' : what });
        const admins = (await c.x.admins(c.room)) || [], ids = new Set(admins.map(a => String(a.user.id)));
        const seen = (await core.mod.members(key)).members.filter(m => !ids.has(m.id)).slice(0, 200);
        const skip = core.ticketTopics(key);
        return { platform: 'telegram', name: String(chat.title || ''), topic: String(chat.description || ''), supergroup: sup, forum: !!chat.is_forum,
            rights: [right('Titel, Beschreibung, Bild', 'can_change_info', 'Gruppeninfo ändern'), right('Einladungslinks', 'can_invite_users', 'Nutzer einladen'), right('Admins ernennen', 'can_promote_members', 'Neue Admins hinzufügen'), right('Themen', 'can_manage_topics', 'Themen verwalten')],
            botRights: TG_RIGHTS.filter(([k]) => has(k)),
            people: admins.map(a => ({ id: String(a.user.id), name: a.user.first_name || a.user.username || '', admin: true, title: a.custom_title || '', rights: TG_RIGHTS.map(r => r[0]).filter(k => a[k]),
                changeable: a.status !== 'creator' && !!a.can_be_edited && String(a.user.id) !== c.x.botId(), creator: a.status === 'creator' }))
                .concat(seen.map(m => ({ id: m.id, name: m.name, admin: false, title: '', rights: [], changeable: true }))),
            links: links(key).map(l => Object.assign({}, l)),
            topics: Object.entries(d().topics[key] || {}).filter(([id]) => !skip.has(Number(id))).map(([id, t]) => ({ id: Number(id), name: t.name || 'Thema ' + id, closed: !!t.closed })) };
    }
    async function view(key) {
        const c = await ready(key);
        return c.plat === 'matrix' ? matrixView(c, key) : telegramView(c, key);
    }

    // ---------------- Ändern ----------------
    const LABEL = { name: 'Name', topic: 'Thema', avatar: 'Bild' };
    async function set(key, b, who) {
        const what = String(b.what);
        if (!LABEL[what]) bad('Unbekannte Aktion.');
        confirmed(b);
        const c = await ready(key), img = what === 'avatar' ? bild.fromBase64(b.image, PHOTO_MAX) : null;
        await logged(who, LABEL[what] + ' geändert', key, async () => {
            if (c.plat === 'matrix') {
                if (what === 'name') await c.x.putState(c.room, 'm.room.name', { name: need(b.value, 100, 'Name') });
                else if (what === 'topic') await c.x.putState(c.room, 'm.room.topic', { topic: opt(b.value, 1000, 'Thema') });
                else await c.x.putState(c.room, 'm.room.avatar', { url: await c.x.upload(img.data, img.type), info: { mimetype: img.type, size: img.data.length } });
            } else {
                if (what === 'name') await c.x.setTitle(c.room, need(b.value, 128, 'Titel'));
                else if (what === 'topic') await c.x.setDescription(c.room, opt(b.value, 255, 'Beschreibung'));
                else await c.x.setPhoto(c.room, img);
            }
        });
        return {};
    }
    /** neuer Raum oder Space in GhostChat; key (optional) = Space, in den er eingehängt wird */
    async function createRoom(key, b, who) {
        confirmed(b);
        const name = need(b.name, 100, 'Name'), topic = opt(b.topic, 1000, 'Thema'), invites = people(b.invites), space = !!b.space, what = space ? 'Space' : 'Raum';
        canCreate();
        const parent = key ? await spaceOf(key) : null;
        const r = await logged(who, what + ' angelegt', key, () => makeRoom({ name, topic, space, invites }));
        const notes = [];
        if (r.failed.length) { audit(who, 'Einladen: ' + r.failed.length + ' von ' + invites.length + ' fehlgeschlagen', 'matrix:' + r.id); notes.push('Nicht eingeladen: ' + r.failed.join(', ')); }
        if (parent) { try { await link(parent.room, r.id); audit(who, 'In den Space eingehängt', key); } catch (e) { audit(who, 'Einhängen in den Space fehlgeschlagen', key); notes.push('Nicht in den Space eingehängt: ' + e.message); } }
        return { msg: what + ' angelegt' + (notes.length ? ' – ' + notes.join(' · ') : '') + '.', key: 'matrix:' + r.id };
    }

    // ---------------- GhostChat: Rollen (Machtstufe 0/50/100) ----------------
    const tokens = new Map();
    async function role(key, b, who) {
        const uid = String(b.user || ''), level = Number(b.level);
        if (!MXID.test(uid) || ![0, 50, 100].includes(level)) bad('Person oder Stufe unbekannt.');
        confirmed(b);
        const c = await ready(key);
        if (c.plat !== 'matrix') bad('Das gibt es nur in GhostChat.');
        return core.mod.locked(key, async () => {
            const l = await c.a.levels(c.room), mine = l.of(c.a.botId()), cur = l.of(uid);
            if (uid === c.a.botId()) bad('Die Stufe des Bots ändert er nicht selbst.');
            if (mine < stateNeed(l, 'm.room.power_levels')) bad('Dem Bot fehlt die Machtstufe zum Ändern von Rollen.');
            if (cur >= mine) bad('Gleich- oder Höhergestellte ändert der Bot nicht.');
            if (level > mine) bad('Höher als die eigene Stufe des Bots geht nicht.');
            if (!['join', 'invite'].includes(await c.a.membership(c.room, uid))) bad('Diese Person ist nicht im Raum.');
            const confirmedHigh = level >= mine || level >= 100;
            if (level >= mine || level >= 100) {   // zweite Bestätigung, serverseitig: gilt nur für genau diesen Schritt, kurz
                const t = tokens.get(String(b.token || ''));
                if (!t || t.until < now() || t.key !== key || t.uid !== uid || t.level !== level) {
                    for (const [k, v] of tokens) if (v.until < now()) tokens.delete(k);
                    if (tokens.size > 50) tokens.clear();
                    const token = crypto.randomBytes(12).toString('hex');
                    tokens.set(token, { key, uid, level, until: now() + 2 * 60000 });
                    return { confirm2: token, warning: 'Stufe ' + level + ' für ' + uid + ' ist vom Bot nicht rücknehmbar. Wirklich setzen?' };
                }
                tokens.delete(String(b.token));
            }
            const def = Number(l.p.users_default) || 0;
            const fresh = f => {
                const m = f.of(c.a.botId()), now2 = f.of(uid);
                if (m < stateNeed(f, 'm.room.power_levels')) bad('Dem Bot fehlt die Machtstufe zum Ändern von Rollen.');
                if (now2 >= m) bad('Gleich- oder Höhergestellte ändert der Bot nicht.');
                if (now2 !== cur || level > m || (!confirmedHigh && level >= m)) bad('Der Stand hat sich gerade geändert – bitte neu laden.');
            };
            await logged(who, 'Rolle auf Stufe ' + level, key, () => c.a.setLevel(c.room, uid, level === def ? null : level, fresh));
            return { msg: 'Stufe ' + level + ' gesetzt.' };
        });
    }

    // ---------------- Telegram: Admins ----------------
    async function admin(key, b, who) {
        const uid = String(b.user || ''), wanted = [...new Set(Array.isArray(b.rights) ? b.rights.map(String) : [])], title = String(b.title || '').trim();
        if (!/^\d{1,20}$/.test(uid)) bad('Unbekannte Person.');
        confirmed(b);
        // alles vorher prüfen, damit nichts halb bleibt
        if (wanted.some(k => !TG_RIGHTS.some(r => r[0] === k))) bad('Dieses Recht kann nicht vergeben werden.');
        if ([...title].length > 16) bad('Eigener Titel: höchstens 16 Zeichen.');
        if (EMOJI.test(title) || /\p{C}/u.test(title)) bad('Eigener Titel: keine Emojis oder Steuerzeichen.');
        if (title && !wanted.length) bad('Einen Titel gibt es nur für Admins.');
        const c = await ready(key);
        if (c.plat !== 'telegram') bad('Das gibt es nur in Telegram.');
        if (c.room.type !== 'supergroup') bad('Das geht nur in Supergruppen.');
        const me = await c.x.member(c.room, c.x.botId()), target = await c.x.member(c.room, uid);
        const has = k => me.status === 'creator' || !!me[k];
        if (!me || !['administrator', 'creator'].includes(me.status) || !has('can_promote_members')) bad('Dem Bot fehlt: Neue Admins hinzufügen.');
        if (uid === c.x.botId()) bad('Das geht nicht beim Bot selbst.');
        if (!target || ['creator', 'left', 'kicked'].includes(target.status) || (target.status === 'restricted' && target.is_member === false)) bad(target && target.status === 'creator' ? 'Beim Ersteller geht das nicht.' : 'Diese Person ist nicht in der Gruppe.');
        const isAdmin = target.status === 'administrator';
        if (isAdmin && !target.can_be_edited) bad('Diese Admin-Rechte hat jemand anders vergeben – der Bot darf sie nicht ändern.');
        for (const k of wanted) if (!has(k)) bad('Der Bot hat dieses Recht selbst nicht: ' + TG_RIGHTS.find(r => r[0] === k)[1] + '.');
        const rights = Object.fromEntries(TG_RIGHTS.map(([k]) => [k, wanted.includes(k)]));
        // Rechte, die hier nicht zur Auswahl stehen (z. B. Stories), bleiben wie sie sind – nie das Ernennen weiterer Admins
        if (wanted.length && isAdmin) for (const k of Object.keys(target)) if (/^can_/.test(k) && !(k in rights) && !['can_be_edited', 'can_promote_members'].includes(k) && target[k] === true && has(k)) rights[k] = true;
        rights.can_promote_members = false;
        rights.is_anonymous = isAdmin && wanted.length ? !!target.is_anonymous : false;
        await logged(who, wanted.length ? 'Admin-Rechte gesetzt' : 'Admin-Rechte entzogen', key, () => c.x.promote(c.room, uid, rights));
        if (!title || title === (target.custom_title || '')) return { msg: wanted.length ? 'Admin-Rechte gesetzt.' : 'Admin-Rechte entzogen.' };
        try { await logged(who, 'Admin-Titel gesetzt', key, () => c.x.adminTitle(c.room, uid, title)); }
        catch (e) { return { msg: 'Admin-Rechte gesetzt, der Titel aber nicht: ' + e.message }; }
        return { msg: 'Admin-Rechte und Titel gesetzt.' };
    }

    // ---------------- Telegram: Einladungslinks ----------------
    async function invite(key, b, who) {
        confirmed(b);
        const name = opt(b.name, 32, 'Name'), hours = Math.round(Number(b.hours) || 0), limit = Math.round(Number(b.limit) || 0);
        if (hours < 0 || hours > 8760) bad('Ablauf: 0 (nie) bis 8760 Stunden.');
        if (limit < 0 || limit > 99999) bad('Höchstzahl: 0 (keine) bis 99999.');
        const c = await ready(key);
        if (c.plat !== 'telegram') bad('Das gibt es nur in Telegram.');
        if (links(key).length >= MAX_LINKS) bad('Zu viele Links – erst alte zurückziehen.');
        const expire = hours ? Math.floor(now() / 1000) + hours * 3600 : 0;
        const r = await logged(who, 'Einladungslink erstellt', key, () => c.x.createLink(c.room, Object.assign(name ? { name } : {}, expire ? { expire_date: expire } : {}, limit ? { member_limit: limit } : {})));
        d().links[key] = links(key).concat({ id: crypto.randomBytes(5).toString('hex'), link: String(r.invite_link), name, expire: expire * 1000, limit, at: now() });
        core.flush();
        return { msg: 'Link erstellt.' };
    }
    async function revoke(key, b, who) {
        confirmed(b);
        const c = await ready(key), l = links(key).find(x => x.id === String(b.id)) || bad('Link nicht gefunden.');
        await logged(who, 'Einladungslink zurückgezogen', key, () => c.x.revokeLink(c.room, l.link));
        d().links[key] = links(key).filter(x => x !== l); save();
        return { msg: 'Link zurückgezogen.' };
    }

    // ---------------- Telegram: Forum-Themen (nie löschen) ----------------
    const TOPIC = { create: 'Thema angelegt', rename: 'Thema umbenannt', close: 'Thema geschlossen', reopen: 'Thema geöffnet' };
    function remember(key, id, patch) {
        const t = d().topics[key] = d().topics[key] || {};
        if (!t[id] && Object.keys(t).length >= MAX_TOPICS) return;
        t[id] = Object.assign({}, t[id], patch); save();
    }
    async function topic(key, b, who) {
        const act = String(b.action);
        if (!TOPIC[act]) bad('Unbekannte Aktion.');
        confirmed(b);
        const c = await ready(key);
        if (c.plat !== 'telegram' || !(await c.x.chat(c.room.id)).is_forum) bad('Themen gibt es nur in Telegram-Gruppen mit Forum.');
        const me = await c.x.member(c.room, c.x.botId());
        if (!me || !(me.status === 'creator' || me.can_manage_topics)) bad('Dem Bot fehlt: Themen verwalten.');
        const id = Number(b.id), name = act === 'create' || act === 'rename' ? need(b.name, 128, 'Name') : '';
        if (act !== 'create' && (!Number.isInteger(id) || !(d().topics[key] || {})[id] || core.ticketTopics(key).has(id))) bad('Dieses Thema kennt der Bot nicht.');
        await logged(who, TOPIC[act], key, async () => {
            if (act === 'create') { const r = await c.x.createTopic(c.room, name); remember(key, r.message_thread_id, { name, closed: false }); }
            else if (act === 'rename') { await c.x.renameTopic(c.room, id, name); remember(key, id, { name }); }
            else { await c.x[act + 'Topic'](c.room, id); remember(key, id, { closed: act === 'close' }); }
        });
        return { msg: TOPIC[act] + '.' };
    }

    const OPS = {
        str_get: async key => ({ str: await view(key) }),
        str_set: set, str_create: createRoom, str_role: role, str_admin: admin, str_link: invite, str_unlink: revoke, str_topic: topic,
    };
    return { OPS, keyless: ['str_create'], makeRoom, canCreate, spaceOf, link, remember, people };
}

module.exports = { create, TG_RIGHTS };
