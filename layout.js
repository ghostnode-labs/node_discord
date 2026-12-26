'use strict';
/*
 * Server-Layouts (JSON, Format v1 – docs/discord-layout-v1.md): prüfen, aus dem Server exportieren, als Vorschau planen,
 * anwenden (mit Sicherung) und rückgängig machen. Eigene Umsetzung für GhostNode, nur eingebaute Module.
 * Rechte-Namen und -Bits stammen aus der Discord-API-Dokumentation (Permissions).
 *
 * Grundsätze:
 *  - Es wird NIE etwas gelöscht, außer beim „Rückgängig“: dort nur Kanäle/Kategorien, die das Anwenden selbst angelegt hat und die noch leer sind.
 *  - Bestehende Rollen werden nicht verändert (nur zugeordnet); neue Rollen entstehen unten in der Rollenliste (immer unter der Bot-Rolle).
 *  - Rechte-Einträge je Rolle werden zusammengeführt: Einträge anderer Rollen/Mitglieder bleiben; nur `sync: true` ersetzt alles durch die Kategorie.
 *  - Jede Änderung prüft die Rechte der anwendenden Person über die Helfer aus server.js (whoami/chPerm: Kanal-Überschreibungen, Rollen-Reihenfolge).
 *  - Gefährliche Rechte: nur Server-Inhaber + ausdrückliche Bestätigung. 18+ (nsfw/adult): nur wenn das Tor in adult.js offen ist, sonst wird alles abgelehnt.
 *  - Ein 18+-Kanal wird nie „entschärft“ (Altersbeschränkung bleibt, versteckte Kanäle werden nicht sichtbar).
 * core = { rest, form(method, route, payload, files), log, store, site, adult, roleGuard, server (create() aus server.js), botId(), app, fetch, sleep, voiceCount(gid, cid) }
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createRoleGuard, DANGER: ROLE_DANGER } = require('./rolesafe');

const FORMAT = 'ghostnode-discord-layout';
const MAX_BYTES = 256 * 1024;
const ID = /^\d{15,22}$/;
const COLOR = 0x38d5e6;
const ARCHIVE_NAME = '🗄 Archiv';

// ---------------- Rechte (Namen wie PermissionFlags der Discord-API-Doku → Bit-Nummer) ----------------
const PERM = { CreateInstantInvite: 0, KickMembers: 1, BanMembers: 2, Administrator: 3, ManageChannels: 4, ManageGuild: 5, AddReactions: 6, ViewAuditLog: 7, PrioritySpeaker: 8, Stream: 9,
    ViewChannel: 10, SendMessages: 11, SendTTSMessages: 12, ManageMessages: 13, EmbedLinks: 14, AttachFiles: 15, ReadMessageHistory: 16, MentionEveryone: 17, UseExternalEmojis: 18,
    ViewGuildInsights: 19, Connect: 20, Speak: 21, MuteMembers: 22, DeafenMembers: 23, MoveMembers: 24, UseVAD: 25, ChangeNickname: 26, ManageNicknames: 27, ManageRoles: 28,
    ManageWebhooks: 29, ManageGuildExpressions: 30, UseApplicationCommands: 31, RequestToSpeak: 32, ManageEvents: 33, ManageThreads: 34, CreatePublicThreads: 35, CreatePrivateThreads: 36,
    UseExternalStickers: 37, SendMessagesInThreads: 38, UseEmbeddedActivities: 39, ModerateMembers: 40, ViewCreatorMonetizationAnalytics: 41, UseSoundboard: 42, CreateGuildExpressions: 43,
    CreateEvents: 44, UseExternalSounds: 45, SendVoiceMessages: 46, SetVoiceChannelStatus: 48, SendPolls: 49, UseExternalApps: 50 };
const BIT = Object.fromEntries(Object.entries(PERM).map(([k, n]) => [k, 1n << BigInt(n)]));
/** laut Format-Vorgabe gefährlich (+ alles, was rolesafe.js ebenfalls nie ohne Freigabe des Inhabers vergibt: Nachrichten/Spitznamen verwalten) */
const SPEC_DANGER = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'BanMembers', 'KickMembers', 'ModerateMembers', 'MentionEveryone', 'ManageGuildExpressions',
    'ManageEvents', 'ViewAuditLog', 'ManageThreads', 'MuteMembers', 'DeafenMembers', 'MoveMembers'];
const DANGER_BITS = SPEC_DANGER.reduce((a, n) => a | BIT[n], 0n) | ROLE_DANGER;
const ALL = (1n << 53n) - 1n;
const isDangerous = name => (BIT[name] & DANGER_BITS) !== 0n;
const toBits = names => (names || []).reduce((a, n) => a | (BIT[n] || 0n), 0n);
const toNames = bits => Object.keys(BIT).filter(k => (bits & BIT[k]) !== 0n);
const big = v => { try { return BigInt(v || 0); } catch (e) { return 0n; } };

const TYPES = { text: 0, voice: 2, announcement: 5, stage: 13, forum: 15 };
const TYPE_NAME = { 0: 'text', 2: 'voice', 5: 'announcement', 13: 'stage', 15: 'forum' };
const TEXTLIKE = [0, 5, 15];

// ---------------- Namen ----------------
const DECOR = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Regional_Indicator}︎️‍⃣]/gu;
const SEPS = /[\s・･｜|·•∙●○◆◇▪▫■□★☆»«›‹:;,._\-–—~=+*#/\\()[\]{}<>!?'"`´^]+/g;
/** Vergleichsname: ohne Emoji/Trenner/Groß-Kleinschreibung („📜・Regeln“ = „regeln“, „Nexus Development“ = „nexus-development“) */
function norm(s) {
    const raw = String(s == null ? '' : s).normalize('NFKC').toLowerCase().trim();
    const t = raw.replace(DECOR, '').replace(SEPS, '-').replace(/^-+|-+$/g, '');
    return t || raw;
}
/** Name, wie Discord ihn speichert (Text-Kanäle: klein, Leerzeichen → Bindestrich) – damit ein erneutes Anwenden nicht dauernd „umbenennt“ */
function discordName(type, name) {
    let n = String(name || '').trim();
    if (TEXTLIKE.includes(type)) n = n.toLowerCase().replace(/\s+/g, '-');
    return n.slice(0, 100);
}

// ---------------- Prüfung ----------------
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const KEYS = {
    top: ['format', 'version', 'name', 'description', 'author', 'adult', 'roles', 'categories', 'channels'],
    role: ['key', 'name', 'color', 'hoist', 'mentionable', 'permissions'],
    cat: ['name', 'aliases', 'overwrites', 'channels'],
    ch: ['name', 'type', 'aliases', 'topic', 'slowmode', 'nsfw', 'sync', 'overwrites', 'user_limit', 'bitrate'],
    ow: ['role', 'allow', 'deny'],
};

/**
 * validateLayout(obj | JSON-Text) → { ok, errors[] (deutsch), dangerous[] (Rechte-Namen), adult (berechnet: irgendein Kanal nsfw), layout (bereinigte Kopie) }
 * Unbekannte Felder werden abgelehnt, Grenzen laut Format-Vorgabe.
 */
function validateLayout(input) {
    const errors = [], E = (p, m) => { if (errors.length < 60) errors.push((p ? p + ': ' : '') + m); };
    let o = input;
    if (typeof input === 'string') {
        if (Buffer.byteLength(input, 'utf8') > MAX_BYTES) return { ok: false, errors: ['Die Datei ist größer als 256 KB.'], dangerous: [], adult: false };
        try { o = JSON.parse(input); } catch (e) { return { ok: false, errors: ['Kein gültiges JSON.'], dangerous: [], adult: false }; }
    } else if (isObj(input)) {
        try { if (Buffer.byteLength(JSON.stringify(input), 'utf8') > MAX_BYTES) return { ok: false, errors: ['Das Layout ist größer als 256 KB.'], dangerous: [], adult: false }; } catch (e) { return { ok: false, errors: ['Ungültiges Layout.'], dangerous: [], adult: false }; }
    }
    if (!isObj(o)) return { ok: false, errors: ['Das Layout muss ein JSON-Objekt sein.'], dangerous: [], adult: false };
    const unknown = (obj, keys, p) => { for (const k of Object.keys(obj)) if (!keys.includes(k)) E(p, 'Unbekanntes Feld „' + k + '“.'); };
    const str = (v, p, min, max, f, optional) => { if (v === undefined && optional) return ''; if (typeof v !== 'string') { E(p, f + ' muss Text sein.'); return ''; } const t = v.trim(); if (t.length < min || t.length > max) E(p, f + ' muss ' + min + '–' + max + ' Zeichen lang sein.'); return t; };
    const bool = (v, p, f) => { if (v !== undefined && typeof v !== 'boolean') E(p, f + ' muss wahr oder falsch sein.'); return v === true; };
    const dangerous = new Set(), clean = {};
    unknown(o, KEYS.top, '');
    if (o.format !== FORMAT) E('format', 'Muss „' + FORMAT + '“ sein.');
    if (o.version !== 1) E('version', 'Nur Version 1 wird unterstützt.');
    clean.format = FORMAT; clean.version = 1;
    clean.name = str(o.name, 'name', 1, 60, 'Der Name');
    clean.description = str(o.description, 'description', 0, 300, 'Die Beschreibung', true);
    clean.author = str(o.author, 'author', 0, 60, 'Der Autor', true);
    const keys = new Map(), roleNames = new Set(), roleRefs = new Set(['@everyone']);
    clean.roles = [];
    if (o.roles !== undefined && !Array.isArray(o.roles)) E('roles', 'Muss eine Liste sein.');
    else if ((o.roles || []).length > 50) E('roles', 'Höchstens 50 Rollen.');
    else (o.roles || []).forEach((r, i) => {
        const p = 'roles[' + i + ']';
        if (!isObj(r)) return E(p, 'Muss ein Objekt sein.');
        unknown(r, KEYS.role, p);
        const key = typeof r.key === 'string' ? r.key.trim() : '', name = str(r.name, p + '.name', 1, 100, 'Der Rollenname');
        if (!/^[a-z0-9_-]{1,32}$/.test(key)) E(p + '.key', 'Der Schlüssel besteht aus 1–32 Zeichen a–z, 0–9, _ oder -.');
        if (keys.has(key)) E(p + '.key', 'Schlüssel „' + key + '“ doppelt.');
        if (name === '@everyone' || norm(name) === 'everyone') E(p + '.name', '@everyone kann nicht als Rolle angelegt werden.');
        if (roleNames.has(norm(name))) E(p + '.name', 'Rollenname „' + name + '“ doppelt.');
        const c = { key, name };
        if (r.color !== undefined) { if (typeof r.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(r.color)) E(p + '.color', 'Farbe als #RRGGBB.'); else c.color = r.color.toLowerCase(); }
        c.hoist = bool(r.hoist, p + '.hoist', 'hoist'); c.mentionable = bool(r.mentionable, p + '.mentionable', 'mentionable');
        c.permissions = [];
        if (r.permissions !== undefined) {
            if (!Array.isArray(r.permissions) || r.permissions.length > 64) E(p + '.permissions', 'Muss eine Liste (höchstens 64) sein.');
            else for (const n of r.permissions) { if (typeof n !== 'string' || !Object.prototype.hasOwnProperty.call(PERM, n)) E(p + '.permissions', 'Unbekanntes Recht „' + String(n).slice(0, 40) + '“.'); else { if (!c.permissions.includes(n)) c.permissions.push(n); if (isDangerous(n)) dangerous.add(n); } }
        }
        keys.set(key, c); roleNames.add(norm(name)); roleRefs.add(key); clean.roles.push(c);
    });
    const owList = (list, p, hasNsfw) => {
        const out = [];
        if (list === undefined) return out;
        if (!Array.isArray(list) || list.length > 50) { E(p, 'Muss eine Liste (höchstens 50 Einträge) sein.'); return out; }
        const seen = new Set();
        list.forEach((w, i) => {
            const q = p + '[' + i + ']';
            if (!isObj(w)) return E(q, 'Muss ein Objekt sein.');
            unknown(w, KEYS.ow, q);
            const role = str(w.role, q + '.role', 1, 100, 'Die Rolle');
            if (ID.test(role) || /^<@/.test(role)) E(q + '.role', 'Keine IDs oder Erwähnungen – nur „@everyone“, ein Rollen-Schlüssel oder ein Rollenname.');
            const lists = {};
            for (const k of ['allow', 'deny']) {
                lists[k] = [];
                if (w[k] === undefined) continue;
                if (!Array.isArray(w[k]) || w[k].length > 64) { E(q + '.' + k, 'Muss eine Liste sein.'); continue; }
                for (const n of w[k]) { if (typeof n !== 'string' || !Object.prototype.hasOwnProperty.call(PERM, n)) E(q + '.' + k, 'Unbekanntes Recht „' + String(n).slice(0, 40) + '“.'); else if (!lists[k].includes(n)) lists[k].push(n); }
            }
            for (const n of lists.allow) { if (lists.deny.includes(n)) E(q, 'Recht „' + n + '“ steht in allow und deny.'); if (isDangerous(n)) dangerous.add(n); }
            if (!lists.allow.length && !lists.deny.length) E(q, 'Ein Rechte-Eintrag braucht mindestens ein Recht.');
            const rk = role === '@everyone' ? role : norm(role);
            if (seen.has(rk)) E(q + '.role', 'Rolle „' + role + '“ kommt in dieser Liste doppelt vor.'); seen.add(rk);
            if (role === '@everyone' && hasNsfw && lists.allow.includes('ViewChannel')) E(q, '18+-Bereiche dürfen für @everyone nicht sichtbar gemacht werden (ViewChannel).');
            out.push({ role, allow: lists.allow, deny: lists.deny });
        });
        return out;
    };
    const aliases = (v, p) => {
        if (v === undefined) return [];
        if (!Array.isArray(v) || v.length > 10) { E(p, 'Höchstens 10 frühere Namen.'); return []; }
        return v.map((a, i) => str(a, p + '[' + i + ']', 1, 100, 'Der frühere Name')).filter(Boolean);
    };
    let total = 0, anyNsfw = false;
    const chList = (list, p, hasParent, catNames) => {
        const out = [];
        if (list === undefined) return out;
        if (!Array.isArray(list) || list.length > 50) { E(p, 'Höchstens 50 Kanäle.'); return out; }
        const seen = new Set();
        list.forEach((c, i) => {
            const q = p + '[' + i + ']';
            if (!isObj(c)) return E(q, 'Muss ein Objekt sein.');
            total++; unknown(c, KEYS.ch, q);
            const name = str(c.name, q + '.name', 1, 100, 'Der Kanalname');
            const type = c.type === undefined ? 'text' : c.type;
            if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(TYPES, type)) E(q + '.type', 'Art muss text, voice, announcement, forum oder stage sein.');
            const t = TYPES[type];
            const k = t + ':' + norm(name);
            if (seen.has(k)) E(q + '.name', 'Kanalname „' + name + '“ kommt in dieser Ebene doppelt vor.'); seen.add(k);
            const x = { name, type: typeof type === 'string' ? type : 'text', aliases: aliases(c.aliases, q + '.aliases') };
            if (c.topic !== undefined) { x.topic = str(c.topic, q + '.topic', 0, 1024, 'Das Thema'); if (![0, 5, 15].includes(t)) E(q + '.topic', 'Thema gibt es nur bei text, announcement und forum.'); }
            if (c.slowmode !== undefined) { if (!Number.isInteger(c.slowmode) || c.slowmode < 0 || c.slowmode > 21600) E(q + '.slowmode', 'Muss eine ganze Zahl 0–21600 sein.'); else x.slowmode = c.slowmode; }
            if (c.nsfw !== undefined) { x.nsfw = bool(c.nsfw, q + '.nsfw', 'nsfw'); if (x.nsfw) anyNsfw = true; }
            if (c.user_limit !== undefined) { if (!Number.isInteger(c.user_limit) || c.user_limit < 0 || c.user_limit > 99 || t !== 2) E(q + '.user_limit', 'Nur bei voice, ganze Zahl 0–99.'); else x.user_limit = c.user_limit; }
            if (c.bitrate !== undefined) { if (!Number.isInteger(c.bitrate) || c.bitrate < 8000 || c.bitrate > 384000 || ![2, 13].includes(t)) E(q + '.bitrate', 'Nur bei voice/stage, 8000–384000.'); else x.bitrate = c.bitrate; }
            if (c.sync !== undefined) x.sync = bool(c.sync, q + '.sync', 'sync');
            x.overwrites = owList(c.overwrites, q + '.overwrites', x.nsfw === true);
            if (x.sync && x.overwrites.length) E(q, 'Mit „sync“ darf der Kanal keine eigenen overwrites haben.');
            if (x.sync && !hasParent) E(q + '.sync', 'Nur Kanäle in einer Kategorie können „sync“ nutzen.');
            out.push(x);
        });
        return out;
    };
    clean.categories = [];
    if (o.categories !== undefined && !Array.isArray(o.categories)) E('categories', 'Muss eine Liste sein.');
    else if ((o.categories || []).length > 50) E('categories', 'Höchstens 50 Kategorien.');
    else {
        const seen = new Set();
        (o.categories || []).forEach((c, i) => {
            const p = 'categories[' + i + ']';
            if (!isObj(c)) return E(p, 'Muss ein Objekt sein.');
            unknown(c, KEYS.cat, p);
            const name = str(c.name, p + '.name', 1, 100, 'Der Kategoriename');
            if (seen.has(norm(name))) E(p + '.name', 'Kategorie „' + name + '“ doppelt.'); seen.add(norm(name));
            total++;
            const before = anyNsfw;
            anyNsfw = false;
            const channels = chList(c.channels, p + '.channels', true);
            const hasN = anyNsfw; anyNsfw = before || hasN;
            const overwrites = owList(c.overwrites, p + '.overwrites', hasN);
            clean.categories.push({ name, aliases: aliases(c.aliases, p + '.aliases'), overwrites, channels });
        });
    }
    clean.channels = chList(o.channels, 'channels', false);
    if (total > 500) E('', 'Höchstens 500 Kanäle und Kategorien insgesamt.');
    // Rollen-Verweise in den overwrites: @everyone, Schlüssel oder Name – ob der Name auf dem Server existiert, zeigt erst die Vorschau
    const adult = anyNsfw;
    if (o.adult !== undefined && typeof o.adult !== 'boolean') E('adult', 'Muss wahr oder falsch sein.');
    else if ((o.adult === true) !== adult) E('adult', adult ? 'Es gibt 18+-Kanäle (nsfw: true) – „adult“ muss true sein.' : '„adult“ ist true, aber kein Kanal hat „nsfw: true“.');
    clean.adult = adult;
    return { ok: errors.length === 0, errors, dangerous: [...dangerous].sort(), adult, layout: errors.length ? null : clean };
}

// ---------------- Export ----------------
const overwriteView = raw => (raw || []).map(o => ({ type: Number(o.type), id: String(o.id), allow: big(o.allow), deny: big(o.deny) })).filter(o => o.allow || o.deny);
const sameOw = (a, b) => {
    const k = x => x.map(o => o.type + ':' + o.id + ':' + o.allow + ':' + o.deny).sort().join('|');
    return k(a) === k(b);
};
const slug = (s, used) => {
    let b = norm(s).replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'rolle', k = b, i = 2;
    while (used.has(k)) k = b.slice(0, 28 - String(i).length - 1) + '-' + (i++);
    used.add(k); return k;
};
/** Aktueller Server → Layout-JSON (keine IDs, keine Mitglieder-Rechte). st = { guildName, roles[], channels[], gid } */
function exportLayout(st) {
    const notes = [], gid = String(st.gid);
    const roleById = new Map(st.roles.map(r => [String(r.id), r]));
    const used = new Set(), keyOf = new Map(), roles = [];
    let memberOw = 0, managedSkip = 0, unknownRole = 0;
    const roleKey = id => {
        if (id === gid) return '@everyone';
        if (keyOf.has(id)) return keyOf.get(id);
        const r = roleById.get(id);
        if (!r) { unknownRole++; return null; }
        if (r.managed) { managedSkip++; return null; }
        const key = slug(r.name, used), e = { key, name: String(r.name).slice(0, 100) };
        const c = Number(r.color) || 0; if (c) e.color = '#' + c.toString(16).padStart(6, '0');
        e.hoist = !!r.hoist; e.mentionable = !!r.mentionable;
        e.permissions = toNames(big(r.permissions));
        keyOf.set(id, key); roles.push(e); return key;
    };
    const owOut = list => {
        const out = [];
        for (const o of overwriteView(list)) {
            if (o.type === 1) { memberOw++; continue; }
            const k = roleKey(o.id); if (!k) continue;
            const allow = toNames(o.allow), deny = toNames(o.deny);
            if (allow.length || deny.length) out.push({ role: k, allow, deny });
        }
        return out;
    };
    const list = st.channels.filter(c => !c.thread);
    const bySort = (a, b) => (Number(a.position) || 0) - (Number(b.position) || 0) || String(a.id).localeCompare(String(b.id));
    const cats = list.filter(c => c.type === 4).sort(bySort);
    const skipped = list.filter(c => c.type !== 4 && !(c.type in TYPE_NAME));
    if (skipped.length) notes.push(skipped.length + ' Kanal/Kanäle mit nicht unterstützter Art (z. B. Medien, Verzeichnis) wurden übersprungen.');
    const chOut = (c, parent) => {
        const x = { name: String(c.name || '?').slice(0, 100), type: TYPE_NAME[c.type] };
        if (TEXTLIKE.includes(c.type) && c.topic) x.topic = String(c.topic).slice(0, 1024);
        if (c.rate_limit_per_user) x.slowmode = Math.min(21600, Number(c.rate_limit_per_user));
        if (c.nsfw) x.nsfw = true;
        if (c.type === 2 && c.user_limit) x.user_limit = Math.min(99, Number(c.user_limit));
        if ([2, 13].includes(c.type) && c.bitrate) x.bitrate = Math.max(8000, Math.min(384000, Number(c.bitrate)));
        const own = overwriteView(c.permission_overwrites);
        if (parent && sameOw(own, overwriteView(parent.permission_overwrites))) x.sync = true; else x.overwrites = owOut(c.permission_overwrites);
        return x;
    };
    const kids = pid => list.filter(c => c.type !== 4 && c.type in TYPE_NAME && (pid ? String(c.parent_id) === String(pid) : !c.parent_id))
        .sort((a, b) => (TEXTLIKE.includes(a.type) ? 0 : 1) - (TEXTLIKE.includes(b.type) ? 0 : 1) || bySort(a, b));
    const categories = cats.slice(0, 50).map(c => ({ name: String(c.name || '?').slice(0, 100), overwrites: owOut(c.permission_overwrites), channels: kids(c.id).slice(0, 50).map(k => chOut(k, c)) }));
    if (cats.length > 50) notes.push('Nur die ersten 50 Kategorien wurden exportiert.');
    const top = kids(null).slice(0, 50).map(k => chOut(k, null));
    if (memberOw) notes.push(memberOw + ' Rechte-Einträge für einzelne Mitglieder wurden übersprungen (Layouts sind teilbar, keine Benutzer-IDs).');
    if (managedSkip) notes.push(managedSkip + ' Rechte-Einträge für Bot-/Integrations-Rollen wurden übersprungen.');
    if (unknownRole) notes.push(unknownRole + ' Rechte-Einträge für unbekannte Rollen wurden übersprungen.');
    const adult = [...categories.flatMap(c => c.channels), ...top].some(c => c.nsfw);
    const layout = { format: FORMAT, version: 1, name: String(st.guildName || 'Server-Layout').trim().slice(0, 60) || 'Server-Layout', description: '', author: '', adult, roles, categories, channels: top };
    if (roles.some(r => r.permissions.some(isDangerous))) notes.push('Das Layout enthält Rollen mit gefährlichen Rechten – sie lassen sich später nur vom Server-Inhaber mit Bestätigung anwenden.');
    return { layout, notes };
}

// ---------------- Plan (Trockenlauf) ----------------
const kindLabel = t => ({ 0: 'Textkanal', 2: 'Sprachkanal', 5: 'Ankündigungskanal', 13: 'Bühne', 15: 'Forum', 4: 'Kategorie' })[t] || 'Kanal';
const BOT_GRANT = BIT.ViewChannel | BIT.SendMessages | BIT.EmbedLinks | BIT.AttachFiles | BIT.ReadMessageHistory | BIT.AddReactions | BIT.SendMessagesInThreads | BIT.UseExternalEmojis;

/**
 * planLayout(layout, st, { mode }) – reine Planung ohne Netzwerk, nichts wird gelöscht.
 * st = { gid, roles[], channels[], botId, botTop, botPerm, adultOk, adultRoleId, protect:Set, w:{owner,perm,top}, chPerm:Map(cid → Rechte) }
 * Ergebnis: { ok, errors[], warnings[], notes[], actions[], summary{}, needs{owner,confirmDangerous,adult}, dangerous[], adult, name }
 */
function planLayout(layout, st, opts = {}) {
    const v = validateLayout(layout);
    const plan = { ok: false, errors: [], warnings: [], notes: [], actions: [], summary: {}, needs: { owner: false, confirmDangerous: false, adult: false }, dangerous: v.dangerous, adult: v.adult, name: (layout && layout.name) || '', mode: opts.mode === 'aufraeumen' ? 'aufraeumen' : 'normal' };
    if (!v.ok) { plan.errors = v.errors.slice(); return plan; }
    const L = v.layout, E = m => { if (!plan.errors.includes(m)) plan.errors.push(m); }, Wn = m => plan.warnings.push(m), N = m => plan.notes.push(m);
    const w = st.w, owner = !!w.owner, gid = String(st.gid);
    const need = (have, bits) => (have & bits) === bits;
    const tag = k => { plan.summary[k] = (plan.summary[k] || 0) + 1; };
    const act = a => { plan.actions.push(a); tag(a.kind); };

    if (v.adult) { plan.needs.adult = true; if (!st.adultOk) E('🔞 Das Layout enthält 18+-Bereiche (Kanäle mit Altersbeschränkung), der 18+-Bereich dieses Servers ist aber nicht freigeschaltet. Das ganze Layout wird abgelehnt.'); }
    if (v.dangerous.length) { plan.needs.owner = true; plan.needs.confirmDangerous = true; if (!owner) E('Das Layout enthält gefährliche Rechte (' + v.dangerous.join(', ') + '). Nur der Server-Inhaber darf es anwenden – und nur nach ausdrücklicher Bestätigung.'); }
    if (!need(w.perm, BIT.ManageChannels)) E('Dir fehlt in Discord das Recht „Kanäle verwalten“.');
    if (!need(w.perm, BIT.ManageRoles)) E('Dir fehlt in Discord das Recht „Rollen verwalten“.');
    if (!(st.botTop >= 0)) E('Die Rolle des Bots konnte nicht ermittelt werden.');
    if (!need(st.botPerm || 0n, BIT.ManageChannels | BIT.ManageRoles)) E('Dem Bot fehlen die Rechte „Kanäle verwalten“ und „Rollen verwalten“.');

    // ----- Rollen -----
    const guildRoles = st.roles.filter(r => String(r.id) !== gid);
    const claimedRoles = new Set(), rmap = new Map(), roleChecked = new Set();
    const roleOk = (r, where) => {
        if (roleChecked.has(r.id)) return; roleChecked.add(r.id);
        const n = '„' + r.name + '“';
        if (r.managed) E(where + ': Die Rolle ' + n + ' gehört zu einer Integration und kann nicht verwendet werden.');
        else if (!owner && !(Number(r.position) < Number(w.top || 0))) E(where + ': Die Rolle ' + n + ' steht über oder gleich deiner höchsten Rolle.');
        else if (!(Number(r.position) < Number(st.botTop))) E(where + ': Die Rolle ' + n + ' steht über oder gleich der höchsten Rolle des Bots – zieh die Bot-Rolle in den Server-Einstellungen höher.');
    };
    for (const r of L.roles) {
        let ex = null;
        if (r.key === 'adult' && st.adultRoleId) ex = guildRoles.find(x => x.id === st.adultRoleId && !claimedRoles.has(x.id));   // die 18+-Rolle des Servers (adult.js)
        if (!ex) ex = guildRoles.find(x => !x.managed && !claimedRoles.has(x.id) && norm(x.name) === norm(r.name));
        if (ex) { claimedRoles.add(ex.id); rmap.set(r.key, { id: ex.id }); N('Rolle „' + ex.name + '“ ist vorhanden und bleibt unverändert.'); continue; }
        const bits = toBits(r.permissions);
        if (!owner && (bits & ~w.perm) !== 0n) E('Rolle „' + r.name + '“: Du kannst keine Rechte vergeben, die du selbst nicht hast.');
        rmap.set(r.key, { ref: 'role:' + r.key });
        act({ kind: 'role_create', key: r.key, name: r.name, color: r.color || '', hoist: !!r.hoist, mentionable: !!r.mentionable, permissions: bits.toString(), text: 'Rolle „' + r.name + '“ anlegen' + (r.permissions.length ? ' (' + r.permissions.length + ' Rechte)' : '') });
    }
    const resolveRole = token => {
        if (token === '@everyone') return { id: gid, everyone: true };
        if (rmap.has(token)) return rmap.get(token);
        const byName = L.roles.find(r => norm(r.name) === norm(token));
        if (byName) return rmap.get(byName.key);
        const ex = guildRoles.find(x => norm(x.name) === norm(token));
        return ex ? { id: ex.id, role: ex } : null;
    };
    const buildOw = (list, where) => {
        const out = [];
        for (const o of list) {
            const res = resolveRole(o.role);
            if (!res) { E(where + ': Rolle „' + o.role + '“ gibt es auf dem Server nicht und sie ist im Layout nicht unter „roles“ angelegt.'); continue; }
            if (res.id && !res.everyone) { const r = guildRoles.find(x => x.id === res.id); if (r) roleOk(r, where); }
            const allow = toBits(o.allow), deny = toBits(o.deny);
            if (!owner && ((allow | deny) & ~w.perm) !== 0n) E(where + ': Du kannst keine Rechte einstellen, die du selbst nicht hast (' + toNames((allow | deny) & ~w.perm).join(', ') + ').');
            out.push({ type: 0, id: res.id || null, ref: res.ref || null, allow, deny });
        }
        return out;
    };
    /** Bot-Schutz: wo @everyone Sehen/Senden verboten wird, bekommt der Bot selbst ein Recht, damit seine Beiträge (Updates, 18+-Posts) ankommen */
    const withBot = entries => {
        if (!st.botId) return entries;
        const ev = entries.find(e => e.id === gid);
        if (!ev || !(ev.deny & (BIT.ViewChannel | BIT.SendMessages))) return entries;
        const grant = ((ev.deny & BIT.ViewChannel) ? BIT.ViewChannel | BOT_GRANT : BIT.SendMessages | BOT_GRANT) & st.botPerm;
        const rest = entries.filter(e => !(e.type === 1 && e.id === String(st.botId)));
        return rest.concat([{ type: 1, id: String(st.botId), ref: null, allow: grant, deny: 0n }]);
    };
    const eKey = e => e.type + ':' + (e.id || e.ref);
    const exOw = c => overwriteView(c.permission_overwrites).map(o => ({ type: o.type, id: o.id, ref: null, allow: o.allow, deny: o.deny }));
    const hidden = list => { const e = list.find(x => x.type === 0 && x.id === gid); return !!(e && (e.deny & BIT.ViewChannel)); };
    /** zusammenführen: Einträge der genannten Rollen ersetzen, alles andere bleibt */
    const merge = (cur, want) => {
        const out = cur.slice(); let changed = false;
        for (const e of want) {
            const i = out.findIndex(x => eKey(x) === eKey(e));
            if (i < 0) { if (e.allow || e.deny) { out.push(e); changed = true; } }
            else if (out[i].allow !== e.allow || out[i].deny !== e.deny) { out[i] = e; changed = true; }
        }
        return { list: out, changed };
    };
    const chPermOf = cid => (st.chPerm && st.chPerm.has(cid) ? st.chPerm.get(cid) : (w.perm === ALL ? ALL : w.perm));
    const mayManage = (c, bits) => (chPermOf(c.id) & (BIT.ViewChannel | bits)) === (BIT.ViewChannel | bits);
    const encode = list => list.map(x => ({ type: x.type, id: x.id, ref: x.ref, allow: x.allow.toString(), deny: x.deny.toString() }));

    // ----- Kanäle zuordnen -----
    const existing = st.channels.filter(c => !c.thread);
    const claimed = new Set();
    /** Zuordnung nach Name/frühere Namen; anywhere=false: nur in derselben Ebene (Kategorie), true: überall (verschiebt dann) */
    const pick = (spec, type, parentId, anywhere) => {
        const names = [spec.name, ...(spec.aliases || [])].map(norm);
        const ok = c => !claimed.has(c.id) && (type === 4 ? c.type === 4 : (c.type === type || (TEXTLIKE.slice(0, 2).includes(c.type) && TEXTLIKE.slice(0, 2).includes(type))));
        const scope = c => anywhere || parentId === undefined || (parentId ? String(c.parent_id) === String(parentId) : !c.parent_id);
        for (const n of names) { const f = existing.find(c => ok(c) && scope(c) && norm(c.name) === n); if (f) return f; }
        return null;
    };
    const catFinal = new Map(), catRef = new Map();
    const lc = L.categories.map((c, i) => ({ spec: c, ref: 'cat:' + i, ex: null }));
    for (const c of lc) { c.ex = pick(c.spec, 4); if (c.ex) claimed.add(c.ex.id); }
    const nsfwOf = (spec, ex) => spec.nsfw === true || (ex && ex.nsfw === true);
    const guardLeak = (where, c, ex, nsfw, finalList) => {
        if (nsfw && ex && hidden(exOw(ex)) && !hidden(finalList)) E(where + ': Der versteckte 18+-Kanal würde für alle sichtbar. Das wird nicht gemacht.');
        if (nsfw && finalList.some(x => x.type === 0 && x.id === gid && (x.allow & BIT.ViewChannel))) E(where + ': 18+-Kanäle dürfen für @everyone nicht sichtbar gemacht werden.');
    };

    // ----- Kategorien -----
    for (const c of lc) {
        const where = 'Kategorie „' + c.spec.name + '“';
        const want = withBot(buildOw(c.spec.overwrites, where));
        const hasNsfw = c.spec.channels.some(x => x.nsfw === true);
        if (c.ex) {
            catRef.set(c.ref, { id: c.ex.id });
            const m = merge(exOw(c.ex), want), ch = {};
            const nn = discordName(4, c.spec.name);
            if (c.ex.name !== nn) ch.name = nn;
            if (m.changed) { ch.overwrites = encode(m.list); if (!mayManage(c.ex, BIT.ManageRoles | BIT.ManageChannels)) E(where + ': Dir fehlen in dieser Kategorie die Rechte „Rollen verwalten“/„Kanäle verwalten“.'); }
            if (ch.name && !mayManage(c.ex, BIT.ManageChannels)) E(where + ': Dir fehlt in dieser Kategorie „Kanäle verwalten“.');
            if (hasNsfw) guardLeak(where, c.spec, c.ex, true, m.list);
            catFinal.set(c.ref, m.list);
            if (Object.keys(ch).length) act({ kind: 'category_update', id: c.ex.id, changes: ch, text: (ch.name ? 'Kategorie „' + c.ex.name + '“ → „' + nn + '“ umbenennen' : 'Kategorie „' + c.ex.name + '“: Rechte anpassen') + (ch.name && ch.overwrites ? ' + Rechte' : '') });
            else N('Kategorie „' + c.ex.name + '“ ist bereits passend.');
        } else {
            catRef.set(c.ref, { ref: c.ref });
            if (hasNsfw) guardLeak(where, c.spec, null, true, want);
            catFinal.set(c.ref, want);
            act({ kind: 'category_create', ref: c.ref, name: discordName(4, c.spec.name), overwrites: encode(want), text: 'Kategorie „' + c.spec.name + '“ anlegen' });
        }
    }

    // ----- Kanäle -----
    const items = [];   // { spec, ref, ex, parent: catRef-Eintrag|null, parentKey }
    const topSpecs = L.channels.map((s, j) => ({ spec: s, ref: 'ch:top:' + j, parentKey: 'top', cat: null, catSpec: null }));
    const catSpecs = lc.flatMap(c => c.spec.channels.map((s, j) => ({ spec: s, ref: 'ch:' + c.ref.slice(4) + ':' + j, parentKey: c.ref, cat: c, catSpec: c.spec })));
    for (const it of topSpecs.concat(catSpecs)) items.push(it);
    // Ankündigungs-, Forum- und Bühnenkanäle gibt es nur auf Community-Servern – sonst lehnt Discord sie mit „Invalid Form Body“ ab.
    // Dann als Text- bzw. Sprachkanal anlegen und in der Vorschau sagen (Server-Einstellungen → Community aktivieren, danach erneut anwenden).
    if (st.community === false) {
        const down = { announcement: 'text', forum: 'text', stage: 'voice' }, changed = [];
        for (const it of items) {
            const to = down[it.spec.type]; if (!to) continue;
            const ns = Object.assign({}, it.spec, { type: to });
            if (to === 'voice') delete ns.topic;
            changed.push('„' + it.spec.name + '“ (' + it.spec.type + ' → ' + to + ')');
            it.spec = ns;
        }
        if (changed.length) plan.warnings.push('Dieser Server ist kein Community-Server – Ankündigungs-, Forum- und Bühnenkanäle werden als normale Kanäle angelegt: ' + changed.slice(0, 8).join(', ') + (changed.length > 8 ? ' …' : '') + '. Tipp: Server-Einstellungen → Community aktivieren und das Layout erneut anwenden.');
    }
    for (const anywhere of [false, true]) {
        for (const it of items) {
            if (it.ex) continue;
            const parentId = it.cat ? (it.cat.ex ? it.cat.ex.id : '__none__') : null;
            if (parentId === '__none__' && !anywhere) continue;
            it.ex = pick(it.spec, TYPES[it.spec.type], parentId === '__none__' ? undefined : parentId, anywhere);
            if (it.ex) claimed.add(it.ex.id);
        }
    }
    for (const it of items) {
        const s = it.spec, t = TYPES[s.type], where = 'Kanal „' + s.name + '“';
        const wantOw = withBot(buildOw(s.overwrites, where));
        const catEntries = it.cat ? catFinal.get(it.cat.ref) || [] : [];
        const nn = discordName(t, s.name);
        const parentTarget = it.cat ? catRef.get(it.cat.ref) : null;
        if (!it.ex) {
            const nsfw = s.nsfw === true;
            const body = { name: nn, type: t };
            if (s.topic) body.topic = s.topic;
            if (s.slowmode) body.rate_limit_per_user = s.slowmode;
            if (nsfw) body.nsfw = true;
            if (s.user_limit) body.user_limit = s.user_limit;
            if (s.bitrate) body.bitrate = s.bitrate;
            // eigene Rechte, sonst (auch bei „sync“) die der Kategorie übernehmen
            const final = s.sync || !wantOw.length ? catEntries.map(x => ({ ...x })) : wantOw.slice();
            if (nsfw) guardLeak(where, s, null, true, final);
            act({ kind: 'channel_create', ref: it.ref, body, parentRef: parentTarget ? (parentTarget.ref || null) : null, parentId: parentTarget ? (parentTarget.id || null) : null, overwrites: final.length ? encode(final) : null,
                text: kindLabel(t) + ' „' + s.name + '“ anlegen' + (it.cat ? ' in „' + it.cat.spec.name + '“' : '') });
            continue;
        }
        const c = it.ex, ch = {}, why = [];
        if (c.name !== nn) { ch.name = nn; why.push('umbenennen'); }
        if (parentTarget) {
            if (parentTarget.id) { if (String(c.parent_id || '') !== String(parentTarget.id)) { ch.parentId = parentTarget.id; why.push('verschieben'); } }
            else { ch.parentRef = parentTarget.ref; why.push('verschieben'); }
        } else if (c.parent_id) { ch.unparent = true; why.push('aus der Kategorie lösen'); }
        if (s.topic !== undefined && TEXTLIKE.includes(c.type) && (c.topic || '') !== s.topic) { ch.topic = s.topic; why.push('Thema'); }
        if (s.slowmode !== undefined && Number(c.rate_limit_per_user || 0) !== s.slowmode) { ch.rate_limit_per_user = s.slowmode; why.push('Langsammodus'); }
        if (s.nsfw === true && !c.nsfw) { ch.nsfw = true; why.push('18+-Kennzeichnung'); }
        else if (s.nsfw !== true && c.nsfw && s.nsfw === false) N('Kanal „' + c.name + '“ bleibt altersbeschränkt – das Layout schaltet 18+-Kennzeichnungen nie ab.');
        if (s.user_limit !== undefined && c.type === 2 && Number(c.user_limit || 0) !== s.user_limit) { ch.user_limit = s.user_limit; why.push('Limit'); }
        if (s.bitrate !== undefined && [2, 13].includes(c.type) && Number(c.bitrate || 0) !== s.bitrate) { ch.bitrate = s.bitrate; why.push('Bitrate'); }
        if (c.type !== t && (c.type === 0 || c.type === 5)) N('Kanal „' + c.name + '“ ist ein ' + kindLabel(c.type) + ' – die Art wird nicht geändert.');
        // Rechte
        const nsfw = nsfwOf(s, c), cur = exOw(c);
        let finalList = null;
        if (s.sync && it.cat) {
            const target = catEntries.filter(x => x.allow || x.deny);
            if (!sameOw(cur.map(x => ({ ...x })), target.map(x => ({ ...x, id: x.id || x.ref })))) { finalList = target.map(x => ({ ...x })); const drop = cur.filter(x => !target.some(y => eKey(y) === eKey(x))).length; why.push('Rechte der Kategorie übernehmen'); if (drop) Wn(where + ': „sync“ entfernt ' + drop + ' abweichende Rechte-Einträge (mit „Rückgängig“ wieder herstellbar).'); }
        } else if (wantOw.length) { const m = merge(cur, wantOw); if (m.changed) { finalList = m.list; why.push('Rechte'); } }
        if (finalList) {
            if (!mayManage(c, BIT.ManageRoles | BIT.ManageChannels)) E(where + ': Dir fehlen in diesem Kanal die Rechte „Rollen verwalten“/„Kanäle verwalten“.');
            guardLeak(where, s, c, nsfw, finalList);
            ch.overwrites = encode(finalList);
        } else if (nsfw) guardLeak(where, s, c, nsfw, cur);
        if (Object.keys(ch).length) {
            if (!mayManage(c, BIT.ManageChannels)) E(where + ': Dir fehlt in diesem Kanal das Recht „Kanäle verwalten“.');
            if (ch.parentId) { const par = existing.find(x => x.id === ch.parentId); if (par && !mayManage(par, BIT.ManageChannels)) E(where + ': Dir fehlt in der Ziel-Kategorie „Kanäle verwalten“.'); }
            if (c.parent_id && (ch.parentId || ch.parentRef || ch.unparent)) { const old = existing.find(x => x.id === c.parent_id); if (old && !mayManage(old, BIT.ManageChannels)) E(where + ': Dir fehlt in der bisherigen Kategorie „Kanäle verwalten“.'); }
            act({ kind: 'channel_update', id: c.id, ref: it.ref, changes: ch, text: kindLabel(c.type) + ' „' + c.name + '“: ' + why.join(', ') + (ch.name ? ' → „' + nn + '“' : '') });
        } else N(kindLabel(c.type) + ' „' + c.name + '“ ist bereits passend.');
    }

    // ----- Reihenfolge -----
    const claimedIds = new Set(items.map(i => i.ex && i.ex.id).filter(Boolean).concat(lc.map(c => c.ex && c.ex.id).filter(Boolean)));
    const sortPos = (a, b) => (Number(a.position) || 0) - (Number(b.position) || 0) || String(a.id).localeCompare(String(b.id));
    const groups = [];
    const topTarget = [...topSpecs.map(i => ({ ref: i.ref, ex: i.ex })), ...lc.map(c => ({ ref: c.ref, ex: c.ex }))];
    const topRest = existing.filter(c => !claimedIds.has(c.id) && !c.parent_id).sort(sortPos);
    groups.push({ cur: existing.filter(c => !c.parent_id).sort(sortPos), target: topTarget.concat(topRest.map(c => ({ ref: null, ex: c }))) });
    for (const c of lc) {
        const mine = items.filter(i => i.parentKey === c.ref).map(i => ({ ref: i.ref, ex: i.ex }));
        const rest = c.ex ? existing.filter(x => String(x.parent_id) === String(c.ex.id) && !claimedIds.has(x.id)).sort(sortPos) : [];
        // Kanäle, die laut Layout in diese Kategorie wandern, stehen in `mine`; wer die Kategorie verlässt, ist in einer anderen Gruppe
        groups.push({ cur: c.ex ? existing.filter(x => String(x.parent_id) === String(c.ex.id)).sort(sortPos) : [], target: mine.concat(rest.map(x => ({ ref: null, ex: x }))) });
    }
    const order = [];
    for (const g of groups) {
        const tgtEx = g.target.filter(t => t.ex).map(t => t.ex.id), curEx = g.cur.map(x => x.id);
        if (!g.target.some(t => !t.ex) && curEx.join() === tgtEx.join()) continue;   // schon in der richtigen Reihenfolge, nichts Neues
        g.target.forEach((t, i) => order.push(t.ex ? { id: t.ex.id, position: i } : { ref: t.ref, position: i }));
    }
    if (order.length) act({ kind: 'reorder', order, text: 'Reihenfolge von ' + order.length + ' Einträgen anpassen' });

    // ----- Aufräumen (nur verschieben, nie löschen) -----
    if (plan.mode === 'aufraeumen') {
        const loose = existing.filter(c => c.type !== 4 && !claimed.has(c.id) && !st.protect.has(c.id));
        let arch = existing.find(c => c.type === 4 && !claimed.has(c.id) && norm(c.name) === norm(ARCHIVE_NAME));
        const move = loose.filter(c => !arch || String(c.parent_id) !== String(arch.id));
        if (move.length) {
            if (!arch) act({ kind: 'category_create', ref: 'cat:archiv', name: ARCHIVE_NAME, overwrites: [], archive: true, text: 'Kategorie „' + ARCHIVE_NAME + '“ anlegen' });
            for (const c of move) {
                if (!mayManage(c, BIT.ManageChannels)) { Wn('Kanal „' + c.name + '“ kann nicht ins Archiv verschoben werden (dir fehlt dort „Kanäle verwalten“).'); continue; }
                act({ kind: 'archive_move', id: c.id, parentId: arch ? arch.id : null, parentRef: arch ? null : 'cat:archiv', text: kindLabel(c.type) + ' „' + c.name + '“ ins Archiv verschieben' });
            }
        }
        if (existing.some(c => c.type === 4 && !claimed.has(c.id) && norm(c.name) !== norm(ARCHIVE_NAME))) N('Kategorien, die nicht im Layout stehen, bleiben unverändert.');
    } else if (existing.some(c => !claimed.has(c.id) && c.type !== 4 && !st.protect.has(c.id))) N('Kanäle, die nicht im Layout stehen, bleiben unverändert (Modus „aufräumen“ verschiebt sie ins Archiv).');
    if (!plan.actions.length && !plan.errors.length) N('Der Server entspricht dem Layout bereits – es gibt nichts zu tun.');
    plan.ok = plan.errors.length === 0;
    return plan;
}

const SUM_LABEL = { role_create: 'Rollen anlegen', category_create: 'Kategorien anlegen', category_update: 'Kategorien ändern', channel_create: 'Kanäle anlegen', channel_update: 'Kanäle ändern', reorder: 'Reihenfolge', archive_move: 'ins Archiv verschieben' };
/** Kurzfassung für Discord-Nachrichten (≤ ~1800 Zeichen) */
function planText(plan, max = 1800) {
    const out = [];
    out.push((plan.ok ? '🧱 **Vorschau „' + plan.name + '“**' : '⛔ **„' + plan.name + '“ kann so nicht angewendet werden**'));
    if (plan.errors.length) out.push('', '**Probleme**', ...plan.errors.slice(0, 8).map(e => '• ' + e));
    if (plan.ok) {
        const s = Object.entries(plan.summary).map(([k, n]) => n + '× ' + (SUM_LABEL[k] || k)).join(' · ');
        out.push('', s || 'Keine Änderungen nötig.');
        out.push(...plan.actions.slice(0, 14).map(a => '• ' + a.text));
        if (plan.actions.length > 14) out.push('… und ' + (plan.actions.length - 14) + ' weitere');
        if (plan.warnings.length) out.push('', ...plan.warnings.slice(0, 4).map(x => '⚠ ' + x));
        out.push('', '_Es wird nichts gelöscht. Vor dem Anwenden wird eine Sicherung gespeichert, „Rückgängig“ stellt sie wieder her._');
    }
    if (plan.needs.confirmDangerous && plan.ok) out.push('⚠ **Enthält gefährliche Rechte** (' + plan.dangerous.join(', ') + ') – nur der Server-Inhaber kann bestätigen.');
    const t = out.join('\n');
    return t.length > max ? t.slice(0, max - 3) + '…' : t;
}

// ---------------- Betrieb (Discord) ----------------
function create(core) {
    const { rest, store } = core, rest0 = core.rest;   // rest0: für die geduldige Variante beim Anwenden
    const log = core.log || (() => {});
    const hp = core.server && core.server.helpers;
    const guard = core.roleGuard || (hp && hp.guard) || createRoleGuard({ rest, log, botId: core.botId });
    const sleep = core.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const doFetch = core.fetch || ((u, o) => fetch(u, o));
    const running = new Set(), pending = new Map();
    const userErr = (msg) => Object.assign(new Error(msg), { user: true });
    const bad = hp && hp.bad ? hp.bad : m => { throw userErr(m); };
    const reason = who => ({ 'X-Audit-Log-Reason': encodeURIComponent('Server-Layout · ' + String(who || '').slice(0, 60)) });
    const botIdOf = () => String((typeof core.botId === 'function' ? core.botId() : core.botId) || '');

    async function loadState(gid, w) {
        const g = await guard.guild(gid, true);
        const channels = await hp.channels(gid, true);
        const botId = botIdOf() || await rest('GET', '/users/@me').then(u => String(u && u.id || '')).catch(() => '');
        const botTop = await guard.botTop(gid, true);
        let botPerm = 0n;
        try {
            const mem = await rest('GET', '/guilds/' + gid + '/members/' + botId);
            botPerm = big((g.roles.get(gid) || {}).permissions);
            for (const r of (mem && mem.roles) || []) { const x = g.roles.get(String(r)); if (x) botPerm |= big(x.permissions); }
            if ((botPerm & BIT.Administrator) !== 0n || g.owner_id === botId) botPerm = ALL;
        } catch (e) { botPerm = 0n; }
        const chPerm = new Map();
        for (const c of channels) { try { chPerm.set(c.id, (await hp.chPerm(w, c.id)).perm); } catch (e) { chPerm.set(c.id, 0n); } }
        const d = store.get(gid), protect = new Set(Object.keys(d.temp || {}));
        if (d.extras && d.extras.tempHub) protect.add(String(d.extras.tempHub));
        let adultOk = false, adultRoleId = '';
        if (core.adult) { try { adultOk = (await core.adult.check(gid, {})) === ''; adultRoleId = String(core.adult.cfg(gid).role || ''); } catch (e) { adultOk = false; } }
        const feats = g.raw && Array.isArray(g.raw.features) ? g.raw.features : null;
        return { gid, roles: [...g.roles.values()], channels, botId, botTop, botPerm, adultOk, adultRoleId, protect, w, chPerm, guildName: (g.raw && g.raw.name) || '', community: feats ? feats.includes('COMMUNITY') : null };
    }

    async function exportGuild(gid, w) {
        if (!hp) throw new Error('Server-Verwaltung nicht verfügbar.');
        if ((w.perm & BIT.ManageChannels) !== BIT.ManageChannels) bad('Dafür fehlt dir in Discord das Recht „Kanäle verwalten“.');
        const st = await loadState(gid, w);
        // nur, was die Person selbst sehen darf (sonst verrät der Export Namen versteckter Kanäle, z. B. des 18+-Bereichs)
        const visible = c => (st.chPerm.has(c.id) ? st.chPerm.get(c.id) : 0n) & BIT.ViewChannel;
        const hidden = w.owner ? 0 : st.channels.filter(c => !visible(c)).length;
        if (hidden) st.channels = st.channels.filter(c => visible(c));
        const r = exportLayout(st);
        if (hidden) r.notes.push(hidden + ' Kanäle/Kategorien, die du nicht sehen kannst, sind nicht im Export.');
        const v = validateLayout(r.layout);
        if (!v.ok) r.notes.push('Hinweis: Der Export entspricht nicht ganz dem Format (' + v.errors[0] + ').');
        return { layout: r.layout, notes: r.notes, json: JSON.stringify(r.layout, null, 2), dangerous: v.dangerous, adult: v.adult };
    }

    /** Layout aus Marktplatz holen (signierter Aufruf der Webseite, botapi.php action „layouts.get“) */
    async function fetchLayout(id, uid) {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(id || ''))) throw userErr('Ungültige Marktplatz-ID.');
        if (!core.site) throw userErr('Keine Verbindung zur GhostNode-Webseite eingerichtet.');
        const r = await core.site.call('layouts.get', Object.assign({ id: String(id) }, uid ? { uid: String(uid) } : {}));
        if (!r || r.ok === false || !r.layout) throw userErr('Layout nicht gefunden oder nicht freigegeben.');
        let layout = r.layout;
        if (typeof layout === 'string') { try { layout = JSON.parse(layout); } catch (e) { throw userErr('Das Layout der Webseite ist kein gültiges JSON.'); } }
        return { layout, name: String(r.name || (layout && layout.name) || ''), version: r.version, flags: { adult: !!r.adult, dangerous: r.dangerous } };
    }
    const BUILTIN_DIR = path.join(__dirname, 'layouts');
    function builtins() {
        const out = [];
        try { for (const f of fs.readdirSync(BUILTIN_DIR)) { const m = /^([a-z0-9-]{1,40})\.json$/.exec(f); if (!m) continue;
            try { const l = JSON.parse(fs.readFileSync(path.join(BUILTIN_DIR, f), 'utf8')), v = validateLayout(l); out.push({ id: m[1], name: l.name, description: l.description || '', adult: v.adult, dangerous: v.dangerous, ok: v.ok }); } catch (e) { /* defekte Datei ignorieren */ } } } catch (e) { /* kein Ordner */ }
        return out;
    }
    function builtin(id) {
        if (!/^[a-z0-9-]{1,40}$/.test(String(id || ''))) throw userErr('Unbekanntes eingebautes Layout.');
        try { return JSON.parse(fs.readFileSync(path.join(BUILTIN_DIR, id + '.json'), 'utf8')); } catch (e) { throw userErr('Unbekanntes eingebautes Layout.'); }
    }

    async function preview(gid, w, layout, opts = {}) {
        const st = await loadState(gid, w);
        return planLayout(layout, st, opts);
    }

    // ----- Anwenden -----
    const pickBefore = c => { const o = { id: c.id, name: c.name, type: c.type, parent_id: c.parent_id || null, position: Number(c.position) || 0, permission_overwrites: (c.permission_overwrites || []).map(x => ({ id: String(x.id), type: Number(x.type), allow: String(x.allow || 0), deny: String(x.deny || 0) })) };
        if (c.topic != null) o.topic = c.topic; o.nsfw = !!c.nsfw; o.rate_limit_per_user = Number(c.rate_limit_per_user) || 0; if (c.user_limit != null) o.user_limit = c.user_limit; if (c.bitrate != null) o.bitrate = c.bitrate; return o; };
    const records = gid => { const d = store.get(gid); if (!d.layout || !Array.isArray(d.layout.applies)) d.layout = { applies: [] }; return d.layout.applies; };

    /**
     * Anwenden. b = { layout, mode, confirm:true, confirmDangerous, who, uid, adultAllowed }
     * Rückgabe { ok, plan, record:{ id, steps, … } } – bei Ablehnung ok:false mit plan.errors.
     */
    async function applyLayout(gid, w, layout, b = {}) {
        if (running.has(gid)) bad('Auf diesem Server läuft gerade schon ein Layout-Vorgang.');
        running.add(gid);
        let bgStarted = false;
        try {
            const since = core.adult && core.adult.watch ? core.adult.watch(gid, '') : null;
            const st = await loadState(gid, w);
            const plan = planLayout(layout, st, { mode: b.mode });
            if (plan.needs.adult && b.adultAllowed === false) plan.errors.push('🔞 Layouts mit 18+-Bereichen können nur im Dashboard (mit Verified 18+ und NSFW-Recht) angewendet werden.');
            if (plan.needs.confirmDangerous && b.confirmDangerous !== true && !plan.errors.some(e => /gefährliche/.test(e))) plan.errors.push('Gefährliche Rechte (' + plan.dangerous.join(', ') + ') brauchen deine ausdrückliche Bestätigung.');
            plan.ok = plan.errors.length === 0;
            if (!plan.ok) return { ok: false, plan };
            if (b.confirm !== true) return { ok: false, plan: Object.assign(plan, { ok: false, errors: ['Bitte das Anwenden bestätigen.'] }) };
            if (!plan.actions.length) return { ok: true, plan, record: null };
            const rec = { id: crypto.randomBytes(5).toString('hex'), at: Date.now(), by: String(b.who || '').slice(0, 80), by_id: String(w.uid || ''), name: plan.name, mode: plan.mode, status: 'running', steps: 0, total: plan.actions.length,
                before: { channels: st.channels.filter(c => !c.thread).map(pickBefore), roles: st.roles.map(r => r.id) }, created: { roles: [], channels: [] }, changed: [], error: '' };
            const list = records(gid); list.push(rec); while (list.length > 5) list.shift();
            store.save(gid); store.flush(gid);   // Sicherung steht auf der Platte, bevor etwas geändert wird
            const refs = {}, rawById = new Map(st.channels.map(c => [c.id, c]));
            const idOf = e => String(e.id || refs[e.ref] || '');
            const owOut = l => l.map(e => ({ id: idOf(e), type: e.type, allow: String(e.allow), deny: String(e.deny) })).filter(e => ID.test(e.id));
            const touch = id => { if (!rec.changed.includes(id)) rec.changed.push(id); };
            // Läuft im Hintergrund weiter, falls es länger dauert (Rate-Limits): nach 20 s antwortet die Anfrage mit „läuft“,
            // der Fortschritt steht in „Letztes Anwenden“ (rec.status / rec.steps).
            bgStarted = true;
            const job = (async () => {
                try {
                    const hdr = reason(b.who);
                    // Geduldig bei Discord-Rate-Limits (z. B. Kanäle nur 2× je 10 min umbenennen): die verlangte Zeit abwarten (je Schritt höchstens 3×, je bis 11 min),
                    // Stand im Protokoll zeigen statt abzubrechen.
                    // Layouts mit geschütztem Bereich: nach einem Not-Aus (oder „aus“) kein weiterer Schritt
                    const stopCheck = () => {
                        if (plan.adult && core.adult && core.adult.open && (core.adult.open(gid) || (since && since.stopped()))) throw new Error('🔞 18+ wurde abgeschaltet – Anwenden abgebrochen.');
                    };
                    const rest = async (m, r, body, t, h) => {
                        for (let i = 0; ; i++) {
                            stopCheck();
                            try { return await rest0(m, r, body, t, h); }
                            catch (e) {
                                if (e && e.status === 429 && i < 3 && Number(e.retryAfter) > 0 && Number(e.retryAfter) <= 660) {
                                    rec.status = 'wartet auf Discord (Rate-Limit, ' + Math.ceil(Number(e.retryAfter)) + ' s)'; store.save(gid);
                                    await sleep(Math.ceil(Number(e.retryAfter) * 1000) + 500);
                                    rec.status = 'running'; store.save(gid);
                                    continue;
                                }
                                throw e;
                            }
                        }
                    };
                    try {
                        for (const a of plan.actions) {
                            if (rec.steps) await sleep(core.pause === undefined ? 250 : core.pause);
                            if (a.kind === 'role_create') {
                                const body = { name: a.name, hoist: a.hoist, mentionable: a.mentionable, permissions: a.permissions };
                                if (a.color) body.color = parseInt(a.color.slice(1), 16);
                                const r = await rest('POST', '/guilds/' + gid + '/roles', body, 0, hdr);
                                refs['role:' + a.key] = String(r.id); rec.created.roles.push({ id: String(r.id), name: a.name });
                            } else if (a.kind === 'category_create' || a.kind === 'channel_create') {
                                const body = a.kind === 'category_create' ? { name: a.name, type: 4 } : Object.assign({}, a.body);
                                if (a.kind === 'channel_create') { const pid = a.parentId || refs[a.parentRef]; if (pid) body.parent_id = pid; }
                                if (a.overwrites) body.permission_overwrites = owOut(a.overwrites);
                                const r = await rest('POST', '/guilds/' + gid + '/channels', body, 0, hdr);
                                refs[a.ref] = String(r.id); rec.created.channels.push({ id: String(r.id), type: a.kind === 'category_create' ? 4 : a.body.type, name: body.name });
                            } else if (a.kind === 'category_update' || a.kind === 'channel_update') {
                                const c = a.changes, body = {};
                                if (c.name) body.name = c.name; if (c.topic !== undefined) body.topic = c.topic;
                                if (c.rate_limit_per_user !== undefined) body.rate_limit_per_user = c.rate_limit_per_user;
                                if (c.nsfw) body.nsfw = true; if (c.user_limit !== undefined) body.user_limit = c.user_limit; if (c.bitrate !== undefined) body.bitrate = c.bitrate;
                                if (c.unparent) body.parent_id = null; else if (c.parentId || c.parentRef) body.parent_id = c.parentId || refs[c.parentRef];
                                if (c.overwrites) body.permission_overwrites = owOut(c.overwrites);
                                touch(a.id);
                                await rest('PATCH', '/channels/' + a.id, body, 0, hdr);
                            } else if (a.kind === 'archive_move') {
                                touch(a.id);
                                await rest('PATCH', '/channels/' + a.id, { parent_id: a.parentId || refs[a.parentRef] }, 0, hdr);
                            } else if (a.kind === 'reorder') {
                                const body = a.order.map(o => ({ id: String(o.id || refs[o.ref] || ''), position: o.position })).filter(o => ID.test(o.id));
                                if (body.length) await rest('PATCH', '/guilds/' + gid + '/channels', body, 0, hdr);
                                rec.reordered = true;
                            }
                            rec.steps++; store.save(gid);
                        }
                        rec.status = 'done';
                    } catch (e) {
                        rec.status = 'failed'; rec.error = String(e.message || e).replace(/^Discord \S+ \S+: /, '').slice(0, 300);
                        log('Layout anwenden:', gid, rec.error);
                    }
                    store.save(gid); store.flush(gid);
                    if (hp && hp.channels) await hp.channels(gid, true).catch(() => {});
                } finally { running.delete(gid); }
            })();
            const finished = await Promise.race([job.then(() => true), new Promise(r => { const t = setTimeout(() => r(false), 20000); if (t.unref) t.unref(); })]);
            if (!finished) return { ok: true, background: true, plan, record: { id: rec.id, status: 'running', steps: rec.steps, total: rec.total, error: '' } };
            return { ok: rec.status === 'done', plan, record: { id: rec.id, status: rec.status, steps: rec.steps, total: rec.total, error: rec.error } };
        } finally { if (!bgStarted) running.delete(gid); }
    }

    // ----- Rückgängig -----
    async function isEmpty(gid, c, all) {
        try {
            if (c.type === 4) return !all.some(x => String(x.parent_id) === String(c.id));
            if (core.voiceCount && [2, 13].includes(c.type) && core.voiceCount(gid, c.id) > 0) return false;
            if (c.type === 15) {
                const act = await rest('GET', '/guilds/' + gid + '/threads/active');
                if (((act && act.threads) || []).some(t => String(t.parent_id) === String(c.id))) return false;
                const ar = await rest('GET', '/channels/' + c.id + '/threads/archived/public?limit=1');
                return !((ar && ar.threads) || []).length;
            }
            const m = await rest('GET', '/channels/' + c.id + '/messages?limit=1');
            return Array.isArray(m) && m.length === 0;
        } catch (e) { return false; }   // im Zweifel nicht löschen
    }
    async function undoLast(gid, w, b = {}) {
        if (running.has(gid)) bad('Auf diesem Server läuft gerade schon ein Layout-Vorgang.');
        running.add(gid);
        try {
            const list = records(gid), rec = [...list].reverse().find(r => r.status !== 'undone');
            if (!rec) bad('Es gibt kein Anwenden, das sich rückgängig machen lässt.');
            if ((w.perm & (BIT.ManageChannels | BIT.ManageRoles)) !== (BIT.ManageChannels | BIT.ManageRoles)) bad('Dafür brauchst du in Discord die Rechte „Kanäle verwalten“ und „Rollen verwalten“.');
            const botTop = await guard.botTop(gid, true); if (!(botTop >= 0)) bad('Die Rolle des Bots konnte nicht ermittelt werden.');
            const hdr = reason(b.who), report = { restored: 0, deleted: 0, kept: [], skipped: [], roles: rec.created.roles.map(r => r.name) };
            await hp.channels(gid, true);
            const now = await rest('GET', '/guilds/' + gid + '/channels'), byId = new Map(now.map(c => [c.id, c]));
            const before = new Map(rec.before.channels.map(c => [c.id, c]));
            const may = async (cid, bits) => { try { const { perm } = await hp.chPerm(w, cid); return (perm & (BIT.ViewChannel | bits)) === (BIT.ViewChannel | bits); } catch (e) { return false; } };
            // 1. geänderte Kanäle zurücksetzen (nur Felder, die wir kennen)
            for (const id of [...rec.changed].reverse()) {
                const cur = byId.get(id), old = before.get(id);
                if (!cur || !old) { report.skipped.push('„' + (old ? old.name : id) + '“ gibt es nicht mehr'); continue; }
                if (!(await may(id, BIT.ManageChannels | BIT.ManageRoles))) { report.skipped.push('„' + cur.name + '“: dir fehlen dort die Rechte'); continue; }
                const body = { name: old.name, permission_overwrites: old.permission_overwrites };
                if (old.type !== 4) body.parent_id = old.parent_id;
                if (TEXTLIKE.includes(old.type)) { body.topic = old.topic || ''; }
                if (old.type !== 4) { body.nsfw = !!old.nsfw; body.rate_limit_per_user = old.rate_limit_per_user || 0; }
                if (old.type === 2 && old.user_limit != null) body.user_limit = old.user_limit;
                if ([2, 13].includes(old.type) && old.bitrate) body.bitrate = old.bitrate;
                try { await rest('PATCH', '/channels/' + id, body, 0, hdr); report.restored++; } catch (e) { report.skipped.push('„' + cur.name + '“: ' + String(e.message).replace(/^Discord \S+ \S+: /, '')); }
                await sleep(core.pause === undefined ? 250 : core.pause);
            }
            // 2. Reihenfolge zurück
            const pos = rec.before.channels.filter(c => byId.has(c.id)).map(c => ({ id: c.id, position: c.position }));
            if (pos.length && rec.reordered) { try { await rest('PATCH', '/guilds/' + gid + '/channels', pos, 0, hdr); } catch (e) { report.skipped.push('Reihenfolge: ' + String(e.message).replace(/^Discord \S+ \S+: /, '')); } }
            // 3. selbst angelegte, noch leere Kanäle löschen (Kategorien zuletzt)
            const created = [...rec.created.channels].reverse().sort((a, b2) => (a.type === 4 ? 1 : 0) - (b2.type === 4 ? 1 : 0));
            const deleted = new Set();
            for (const c of created) {
                const all = (await rest('GET', '/guilds/' + gid + '/channels')).filter(x => !deleted.has(x.id));
                const cur = all.find(x => x.id === c.id);
                if (!cur) continue;
                if (!(await isEmpty(gid, cur, all))) { report.kept.push('„' + cur.name + '“ (nicht leer)'); continue; }
                if (!(await may(cur.id, BIT.ManageChannels))) { report.kept.push('„' + cur.name + '“ (dir fehlt „Kanäle verwalten“)'); continue; }
                try { await rest('DELETE', '/channels/' + cur.id, undefined, 0, hdr); deleted.add(cur.id); report.deleted++; } catch (e) { report.kept.push('„' + cur.name + '“ (' + String(e.message).replace(/^Discord \S+ \S+: /, '') + ')'); }
                await sleep(core.pause === undefined ? 250 : core.pause);
            }
            rec.status = 'undone'; rec.undone_at = Date.now(); rec.undone_by = String(b.who || '').slice(0, 80);
            store.save(gid); store.flush(gid);
            return report;
        } finally { running.delete(gid); }
    }
    const lastInfo = gid => { const r = [...records(gid)].reverse().find(x => x.status !== 'undone'); return r ? { id: r.id, at: r.at, by: r.by, name: r.name, status: r.status, steps: r.steps, total: r.total, error: r.error, created: r.created.channels.length, roles: r.created.roles.length } : null; };

    // ----- Eingabe: Datei / Marktplatz / eingebaut / JSON -----
    async function loadInput({ layout, json, id, builtinId, uid, attachment }) {
        if (builtinId) return { layout: builtin(builtinId), source: 'eingebaut' };
        if (id) { const r = await fetchLayout(id, uid); return { layout: r.layout, source: 'Marktplatz ' + id, market: r }; }
        if (attachment) return { layout: await readAttachment(attachment), source: 'Datei' };
        if (typeof json === 'string' && json.trim()) return { layout: json, source: 'Text' };
        if (isObj(layout)) return { layout, source: 'Text' };
        throw userErr('Bitte ein Layout angeben (Datei, JSON-Text, Marktplatz-ID oder eingebautes Layout).');
    }
    async function readAttachment(a) {
        let u; try { u = new URL(String(a.url || '')); } catch (e) { throw userErr('Ungültiger Anhang.'); }
        if (u.protocol !== 'https:' || !/^(cdn\.discordapp\.com|media\.discordapp\.net)$/.test(u.hostname)) throw userErr('Nur Anhänge von Discord werden gelesen.');
        if (Number(a.size) > MAX_BYTES) throw userErr('Die Datei ist größer als 256 KB.');
        const r = await doFetch(u.href, { signal: AbortSignal.timeout(10000), redirect: 'error' });   // keine Weiterleitung zu anderen Hosts
        if (!r.ok) throw userErr('Anhang nicht lesbar (HTTP ' + r.status + ').');
        const txt = await r.text();
        if (Buffer.byteLength(txt, 'utf8') > MAX_BYTES) throw userErr('Die Datei ist größer als 256 KB.');
        return txt;
    }

    // ----- Dashboard-Aktionen (server.js: extend) -----
    function actions(h) {
        const adultNeeded = async (s, layoutObj) => { const v = validateLayout(layoutObj); if (!v.ok || !v.adult) return; if (!core.adult || !(await core.adult.mayConfigure(s))) throw userErr('🔞 Layouts mit 18+-Bereichen brauchen ein Webseiten-Konto mit Verified 18+ und NSFW-Recht (Anmeldung über die Webseite).'); };
        const parsed = async (b, s, uid) => {
            const inp = await loadInput({ layout: b.layout, json: b.json, id: b.id, builtinId: b.builtin, uid: s && s.via === 'ghostnode' ? uid : '' });
            let obj = inp.layout;
            if (typeof obj === 'string') { const v = validateLayout(obj); if (!v.ok) throw userErr('Layout ungültig: ' + v.errors.slice(0, 5).join(' · ')); obj = JSON.parse(obj); }
            await adultNeeded(s, obj);
            return { obj, inp };
        };
        const planView = p => ({ ok: p.ok, errors: p.errors, warnings: p.warnings, notes: p.notes.slice(0, 30), actions: p.actions.slice(0, 200).map(a => ({ kind: a.kind, text: a.text })), summary: p.summary, needs: p.needs, dangerous: p.dangerous, adult: p.adult, name: p.name, mode: p.mode, more: Math.max(0, p.actions.length - 200) });
        return {
            async layout_info({ w }) { return { builtins: builtins(), last: lastInfo(w.gid) }; },
            async layout_export({ w }) { const r = await exportGuild(w.gid, w); return { json: r.json, notes: r.notes, adult: r.adult, dangerous: r.dangerous, filename: 'layout-' + (norm(r.layout.name).replace(/[^a-z0-9-]/g, '') || 'server') + '.json' }; },
            async layout_preview({ w, b, s }) { const { obj } = await parsed(b, s, w.uid); return { plan: planView(await preview(w.gid, w, obj, { mode: b.mode })) }; },
            async layout_apply({ w, b, s, who }) {
                const { obj } = await parsed(b, s, w.uid);
                const r = await applyLayout(w.gid, w, obj, { mode: b.mode, confirm: b.confirm === true, confirmDangerous: b.confirm_dangerous === true, who, adultAllowed: true });
                if (!r.ok && r.plan.errors.length) return { applied: false, plan: planView(r.plan) };
                log('Dashboard', who, w.gid, 'Layout angewendet:', r.plan.name, r.record ? r.record.status : 'nichts zu tun');
                const rr = r.record;
                return { applied: r.ok, background: !!r.background, plan: planView(r.plan), record: rr, msg: !rr ? 'Der Server entspricht dem Layout bereits.' : rr.status === 'running' ? 'Läuft im Hintergrund weiter (Discord bremst gerade, z. B. beim Umbenennen) – Stand unter „Letztes Anwenden“, aktualisiert sich selbst.' : rr.status === 'done' ? 'Layout angewendet (' + rr.steps + ' Schritte). „Rückgängig“ stellt den alten Zustand wieder her.' : 'Abgebrochen nach ' + rr.steps + ' von ' + rr.total + ' Schritten: ' + rr.error + ' – „Rückgängig“ setzt zurück.' };
            },
            async layout_undo({ w, who }) {
                const r = await undoLast(w.gid, w, { who });
                log('Dashboard', who, w.gid, 'Layout rückgängig');
                return { report: r, msg: 'Rückgängig gemacht: ' + r.restored + ' Kanäle zurückgesetzt, ' + r.deleted + ' leere neue Kanäle gelöscht' + (r.kept.length ? ', ' + r.kept.length + ' bleiben bestehen' : '') + '.' };
            },
        };
    }

    // ----- Slash-Befehl /layout -----
    const eph = (content, extra) => Object.assign({ content, flags: 64, allowed_mentions: { parse: [] } }, extra || {});
    async function patchOriginal(it, data, files) {
        const route = '/webhooks/' + (core.app || '') + '/' + it.token + '/messages/@original';
        if (files && files.length && core.form) return core.form('PATCH', route, data, files);
        return rest('PATCH', route, data);
    }
    const clean = e => String(e && e.message || e).replace(/^Discord \S+ \S+: /, '');
    async function onCommand(it, sub, o, resolved) {
        const cb = '/interactions/' + it.id + '/' + it.token + '/callback';
        if (!it.guild_id || !it.member) return rest('POST', cb, { type: 4, data: eph('Dieser Befehl geht nur auf Servern.') });
        await rest('POST', cb, { type: 5, data: { flags: 64 } });
        let out;
        try { out = await runCommand(it, sub, o || {}, resolved || {}); } catch (e) { out = { data: eph('⚠ ' + clean(e)) }; }
        const d = Object.assign({}, out.data); delete d.flags;
        return patchOriginal(it, d, out.files);
    }
    async function runCommand(it, sub, o, resolved) {
        const gid = it.guild_id, uid = it.member.user.id;
        const w = await hp.whoami(gid, uid, true);
        if (sub === 'export') {
            const r = await exportGuild(gid, w);
            const text = '🧱 **Layout-Export** · ' + r.layout.categories.length + ' Kategorien, ' + (r.layout.categories.reduce((n, c) => n + c.channels.length, 0) + r.layout.channels.length) + ' Kanäle' + (r.notes.length ? '\n' + r.notes.map(n => '• ' + n).join('\n') : '') + '\n_Enthält keine IDs und keine Mitglieder-Rechte._';
            const data = eph(text.slice(0, 1900));
            if (core.form) return { data: Object.assign(data, { attachments: [{ id: 0, filename: 'layout.json' }] }), files: [{ name: 'layout.json', data: r.json, type: 'application/json' }] };
            return { data: eph(text.slice(0, 900) + '\n```json\n' + r.json.slice(0, 900) + '\n```\n(Dateianhang nicht verfügbar – komplett im Dashboard unter „🧱 Layout“.)') };
        }
        if (sub === 'rueckgaengig') {
            const r = await undoLast(gid, w, { who: it.member.user.username || uid });
            return { data: eph('↩ **Rückgängig gemacht**: ' + r.restored + ' Kanäle zurückgesetzt, ' + r.deleted + ' leere neue Kanäle gelöscht.' + (r.kept.length ? '\nBleiben bestehen: ' + r.kept.slice(0, 8).join(', ') : '') + (r.skipped.length ? '\nÜbersprungen: ' + r.skipped.slice(0, 5).join('; ') : '') + (r.roles.length ? '\nNeu angelegte Rollen bleiben bestehen (bitte bei Bedarf selbst löschen): ' + r.roles.slice(0, 8).join(', ') : '')) };
        }
        if (sub !== 'vorschau' && sub !== 'anwenden') throw userErr('Unbekannter Unterbefehl.');
        const att = o.datei && resolved.attachments && resolved.attachments[o.datei];
        if (!att && !o.markt_id) throw userErr('Bitte eine Datei anhängen (`datei`) oder eine Marktplatz-ID angeben (`markt_id`).');
        if (att && o.markt_id) throw userErr('Entweder Datei oder Marktplatz-ID – nicht beides.');
        const inp = await loadInput({ id: o.markt_id, attachment: att, uid });
        let obj = inp.layout;
        const v = validateLayout(obj);
        if (!v.ok) return { data: eph('⛔ **Layout ungültig**\n' + v.errors.slice(0, 10).map(e => '• ' + e).join('\n')) };
        obj = typeof obj === 'string' ? JSON.parse(obj) : obj;
        if (v.adult && core.adult && (await core.adult.check(gid, { user: uid })) !== '') return { data: eph('🔞 Dieses Layout enthält 18+-Bereiche. Dafür muss der 18+-Bereich des Servers aktiv und dein Konto Verified 18+ sein – das Layout wird abgelehnt.') };
        const mode = o.modus === 'aufraeumen' ? 'aufraeumen' : 'normal';
        const plan = await preview(gid, w, obj, { mode });
        let text = planText(plan);
        if (sub === 'vorschau' || !plan.ok || !plan.actions.length) return { data: eph(text) };
        if (plan.needs.adult) return { data: eph(text + '\n\n🔞 Layouts mit 18+-Bereichen werden nur im Dashboard angewendet (Reiter „🧱 Layout“).') };
        const token = crypto.randomBytes(8).toString('hex');
        pending.set(token, { gid, uid, layout: obj, mode, dangerous: plan.needs.confirmDangerous, exp: Date.now() + 10 * 60000 });
        for (const [k, p] of pending) if (p.exp < Date.now()) pending.delete(k);
        text += plan.needs.confirmDangerous ? '\n\n⚠ **Bestätigst du das Anwenden mit gefährlichen Rechten?**' : '\n\n**Jetzt anwenden?**';
        return { data: eph(text.slice(0, 1990), { components: [{ type: 1, components: [
            { type: 2, style: plan.needs.confirmDangerous ? 4 : 3, label: plan.needs.confirmDangerous ? '⚠ Ja, mit gefährlichen Rechten anwenden' : '✅ Anwenden', custom_id: 'ly:ok:' + token },
            { type: 2, style: 2, label: 'Abbrechen', custom_id: 'ly:no:' + token }] }] }) };
    }
    async function onComponent(it) {
        const cb = '/interactions/' + it.id + '/' + it.token + '/callback';
        const m = /^ly:(ok|no):([0-9a-f]{16})$/.exec(String(it.data && it.data.custom_id || ''));
        const p = m && pending.get(m[2]);
        const uid = it.member && it.member.user && it.member.user.id;
        if (!p || p.exp < Date.now()) return rest('POST', cb, { type: 7, data: { content: 'Diese Anfrage ist abgelaufen – bitte `/layout anwenden` neu aufrufen.', components: [] } });
        if (p.uid !== uid || p.gid !== it.guild_id) return rest('POST', cb, { type: 4, data: eph('Das ist nicht deine Anfrage.') });
        pending.delete(m[2]);
        if (m[1] === 'no') return rest('POST', cb, { type: 7, data: { content: 'Abgebrochen – es wurde nichts geändert.', components: [] } });
        await rest('POST', cb, { type: 6 });
        let text;
        try {
            const w = await hp.whoami(p.gid, uid, true);
            const r = await applyLayout(p.gid, w, p.layout, { mode: p.mode, confirm: true, confirmDangerous: p.dangerous, who: it.member.user.username || uid, adultAllowed: false });
            if (!r.ok && r.plan.errors.length) text = '⛔ Nicht angewendet:\n' + r.plan.errors.slice(0, 8).map(e => '• ' + e).join('\n');
            else if (!r.record) text = 'Der Server entspricht dem Layout bereits.';
            else if (r.record.status === 'running') text = '⏳ **Läuft im Hintergrund weiter** (Discord bremst gerade). Stand: `/layout` im Dashboard unter „Letztes Anwenden“.';
            else text = r.record.status === 'done' ? '✅ **Layout angewendet** (' + r.record.steps + ' Schritte). Mit `/layout rueckgaengig` stellst du den alten Zustand wieder her.' : '⚠ Abgebrochen nach ' + r.record.steps + ' von ' + r.record.total + ' Schritten: ' + r.record.error + '\n`/layout rueckgaengig` setzt zurück.';
        } catch (e) { text = '⚠ ' + clean(e); }
        return patchOriginal(it, { content: text.slice(0, 1990), components: [], allowed_mentions: { parse: [] } });
    }

    return { COMMANDS, actions, onCommand, onComponent, exportGuild, preview, applyLayout, undoLast, fetchLayout, builtins, builtin, loadInput, lastInfo, loadState, _test: { pending, running } };
}

const O = { SUB: 1, STR: 3, ATT: 11 };
const modeOpt = { type: O.STR, name: 'modus', description: 'normal (nichts verschieben) oder aufräumen (Übriges ins Archiv)', required: false, choices: [{ name: 'normal', value: 'normal' }, { name: 'aufräumen (Übriges ins Archiv)', value: 'aufraeumen' }] };
const srcOpts = () => [{ type: O.ATT, name: 'datei', description: 'Layout-Datei (.json, höchstens 256 KB)', required: false }, { type: O.STR, name: 'markt_id', description: 'Layout-ID aus dem GhostNode-Marktplatz', required: false, max_length: 64 }, modeOpt];
const COMMANDS = [{ name: 'layout', description: '🧱 Server-Layout: exportieren, Vorschau, anwenden, rückgängig', dm_permission: false, default_member_permissions: String(BIT.ManageChannels | BIT.ManageRoles), options: [
    { type: O.SUB, name: 'export', description: 'Aktuellen Server als Layout-Datei (JSON) exportieren', options: [] },
    { type: O.SUB, name: 'vorschau', description: 'Zeigt, was ein Layout ändern würde (ändert nichts)', options: srcOpts() },
    { type: O.SUB, name: 'anwenden', description: 'Layout anwenden (mit Sicherung und Bestätigung, nichts wird gelöscht)', options: srcOpts() },
    { type: O.SUB, name: 'rueckgaengig', description: 'Das zuletzt angewendete Layout rückgängig machen', options: [] }] }];

module.exports = { create, validateLayout, exportLayout, planLayout, planText, norm, discordName, PERM, BIT, DANGER_BITS, isDangerous, toBits, toNames, COMMANDS, FORMAT, ARCHIVE_NAME };
