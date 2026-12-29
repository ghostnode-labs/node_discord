'use strict';
/*
 * Emotes und Vorlagen für GhostChat und Telegram (Dashboard des Heim-Servers, nur Besitzerin).
 * Emotes: Raum-Zustand „im.ponies.room_emotes“ (MSC2545, von Element-Varianten gelesen); Telegram erlaubt Bots keine eigenen Gruppen-Emojis.
 * Vorlagen: Discord-Layouts (docs/discord-layout-v1.md) → GhostChat-Space mit Räumen bzw. Telegram-Forum-Themen. Vorschau, Anwenden im
 * Hintergrund mit Fortschritt (setzt nach einem Neustart nie von selbst fort), Rückgängig nur für selbst Angelegtes und Leeres –
 * was sich nicht sicher als leer erkennen lässt, gilt als benutzt. Gesperrte Teile werden immer ausgelassen und nur gezählt.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bild = require('./bild');
const { validateLayout } = require('./layout');

const EMOTES = 'im.ponies.room_emotes';
const MAX_EMOTES = 100, MAX_THUMBS = 48, PARALLEL = 6, EMOTE_MAX = 256 * 1024, MAX_ROOMS = 40, KEEP_RUNS = 5, PAUSE = 1000;
const CODE = /^(?!__)[A-Za-z0-9_-]{1,32}$/;
const bad = m => { throw new Error(m); };

/** Kapitälchen (z. B. „ɴsꜰᴡ“) fasst NFKC nicht zusammen */
const SMALL = Object.fromEntries([...'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ'].map((c, i) => [c, 'abcdefghijklmnoprstuvwyz'[i]]));
const AGE = /^\+?(ab|über|ueber|ü|fsk|r|o|e|u|over)?18(\+|plus|er|only)?\+?$/u;
const WORDS = /nsfw|porn|hentai|erotik|erotic|erwachsene|afterdark|kink|lewd|fetisch|fetish|over18|18only/u;
/** gesperrter Name? Im Zweifel ja. Zahlen und Kürzel nur als eigenes Teilwort */
function locked(...texts) {
    return texts.some(v => {
        const t = String(v || '').slice(0, 2000).normalize('NFKC').replace(/[\p{Cf}\uFE00-\uFE0F\u20E3]/gu, '').toLowerCase().replace(/[ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ]/g, c => SMALL[c])
            .split(/\s+/).filter(w => !/^[^\p{L}\p{N}]*\d{1,2}[.,:\/]\d{1,2}[.,:;!?)]*$/u.test(w)).join(' ');   // Datum, Uhrzeit, Version („18.12.“, „1.8“) sind keine Altersangabe
        if (/🔞/u.test(t)) return true;
        // Wörter mit entfernten Trennzeichen („n.s.f.w“, „18-only“); einzeln gesetzte Buchstaben zusammenziehen („n s f w“)
        const words = t.split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}+]+/gu, '')).filter(Boolean);
        const spelled = words.join(' ').replace(/(?<![^ ])([^ ]) (?=[^ ](?![^ ]))/g, '$1').split(' ');
        const parts = t.split(/[^\p{L}\p{N}+]+/u);
        return words.concat(spelled).some(w => WORDS.test(w) || AGE.test(w) || /^adults?$/u.test(w)) || /after ?dark/u.test(parts.join(' '))
            || parts.some(w => AGE.test(w) || /^(adults?|xxx|nsfl)$/u.test(w));
    });
}
const hidden = list => (list || []).some(o => o.role === '@everyone' && o.deny.includes('ViewChannel'));
/** geprüftes Layout → { space, items: [{ name, topic, category, kind }], skipped: Anzahl nicht Übertragbares } */
function translate(layout) {
    const v = validateLayout(layout);
    if (!v.ok) bad('Vorlage ungültig: ' + v.errors.slice(0, 3).join(' · '));
    const l = v.layout, items = [];
    let skipped = l.roles.length;
    const add = (c, cat) => {
        if (c.nsfw || !['text', 'announcement'].includes(c.type) || hidden(c.overwrites) || locked(c.name, c.topic, ...c.aliases) || items.length >= MAX_ROOMS) return void skipped++;
        items.push({ name: c.name, topic: c.topic || '', category: cat, kind: c.type });
    };
    for (const k of l.categories) {
        if (locked(k.name, ...k.aliases) || hidden(k.overwrites) || k.channels.some(c => c.nsfw)) { skipped += k.channels.length + 1; continue; }
        for (const c of k.channels) add(c, k.name);
    }
    for (const c of l.channels) add(c, '');
    return { space: locked(l.name) ? 'Neue Struktur' : l.name, items, skipped };
}
const DIR = path.join(__dirname, 'layouts');
function builtins() {
    const out = [];
    try {
        for (const f of fs.readdirSync(DIR)) {
            const m = /^([a-z0-9-]{1,40})\.json$/.exec(f);
            if (!m) continue;
            try { const l = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); if (!locked(m[1], l.name)) out.push({ id: m[1], name: String(l.name) }); } catch (e) { /* defekte Datei */ }
        }
    } catch (e) { /* kein Ordner */ }
    return out;
}
function source(b) {
    if (b.builtin) {
        const hit = builtins().find(x => x.id === String(b.builtin)) || bad('Unbekannte Vorlage.');
        return JSON.parse(fs.readFileSync(path.join(DIR, hit.id + '.json'), 'utf8'));
    }
    const s = String(b.json || '');
    if (!s.trim()) bad('Keine Vorlage gewählt.');
    return s;
}

/** core = { data(), save, flush, now, log, sleep, audit, active, homeId, adapters(plat), mod, str, need(key), ticketTopics(key) } */
function create(core) {
    const { save, flush, now, log = () => {}, audit } = core;
    const sleep = core.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const boot = crypto.randomBytes(6).toString('hex');
    const d = () => { const x = core.data(); x.tpl = Array.isArray(x.tpl) ? x.tpl.filter(r => r && Array.isArray(r.created)) : []; return x.tpl; };
    const confirmed = b => { if (b.confirm !== true) bad('Bitte bestätigen.'); };
    // Neustart: nichts setzt sich von selbst fort
    let interrupted = false;
    for (const r of d()) if (r.status === 'running' || r.status === 'undoing') { r.status = 'interrupted'; interrupted = true; }
    if (interrupted) save();

    // ---------------- Emotes ----------------
    const thumbs = new Map();
    async function ready(key) {
        const c = await core.mod.ready(key);
        return { plat: c.plat, a: c.a, room: c.room, x: core.adapters(c.plat).struct };
    }
    const read = async c => { const s = (await c.x.state(c.room, EMOTES)) || {}; return { s, images: s.images && typeof s.images === 'object' && !Array.isArray(s.images) ? s.images : {} }; };
    async function emotes(key) {
        const c = await ready(key);
        if (c.plat === 'telegram') return { emotes: { platform: 'telegram', reason: 'Telegram erlaubt Bots nicht, einer Gruppe eigene Emojis hinzuzufügen (eigene Emojis gibt es dort nur als Sticker-Pakete).' } };
        const { images } = await read(c), codes = Object.keys(images).filter(k => images[k] && typeof images[k].url === 'string').sort();
        const list = codes.slice(0, MAX_EMOTES).map(code => ({ code, url: images[code].url, img: thumbs.get(images[code].url) || '' }));
        const todo = list.slice(0, MAX_THUMBS).filter(e => !e.img);
        // Vorschaubilder nebeneinander, begrenzt; ein fehlendes Bild stört nicht
        await Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length) }, async () => {
            for (let e = todo.shift(); e; e = todo.shift()) {
                try { e.img = await c.x.thumb(e.url); } catch (x) { e.img = ''; }
                if (e.img) { if (thumbs.size > 300) thumbs.clear(); thumbs.set(e.url, e.img); }
            }
        }));
        const l = await c.a.levels(c.room), mine = l.of(c.a.botId()), e = l.p.events || {}, need = Number(e[EMOTES] === undefined ? (l.p.state_default === undefined ? 50 : l.p.state_default) : e[EMOTES]);
        return { emotes: { platform: 'matrix', list: list.map(x => ({ code: x.code, img: x.img })), rights: [{ label: 'Emotes ändern', need: 'Power-Level ' + need + ', Bot hat ' + (mine === Infinity ? 'Ersteller' : mine), ok: mine >= need, missing: mine >= need ? '' : 'Power-Level ' + need }] } };
    }
    /** Liste als Ganzes: frisch lesen, fremde Einträge und Felder behalten, je Raum nacheinander */
    async function change(key, who, what, fn) {
        const c = await ready(key);
        if (c.plat !== 'matrix') bad('Emotes gibt es nur in GhostChat.');
        try {
            await core.mod.locked(key, async () => {
                const { s, images } = await read(c), next = Object.assign({}, images);
                await fn(c, next);
                await c.x.putState(c.room, EMOTES, Object.assign({}, s, { images: next }));
            });
        } catch (e) { audit(who, what + ' fehlgeschlagen', key); throw e; }
        audit(who, what, key);
        return emotes(key);
    }
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    async function add(key, b, who) {
        const code = String(b.code || '');
        if (!CODE.test(code)) bad('Kürzel: 1–32 Zeichen, a–z, 0–9, _ oder -.');
        confirmed(b);
        const img = bild.fromBase64(b.image, EMOTE_MAX);
        return change(key, who, 'Emote hinzugefügt', async (c, images) => {
            if (has(images, code)) bad('Dieses Kürzel gibt es schon.');
            if (Object.keys(images).length >= MAX_EMOTES) bad('Höchstens ' + MAX_EMOTES + ' Emotes je Raum.');
            images[code] = { url: await c.x.upload(img.data, img.type), info: { mimetype: img.type, size: img.data.length } };
        });
    }
    async function remove(key, b, who) {
        confirmed(b);
        return change(key, who, 'Emote entfernt', (c, images) => { if (!has(images, String(b.code))) bad('Dieses Emote gibt es nicht.'); delete images[String(b.code)]; });
    }

    // ---------------- Vorlagen ----------------
    let running = null;
    const view = () => ({ builtins: builtins(), runs: d().map(r => ({ id: r.id, platform: r.plat, name: r.name, status: r.status, done: r.done, total: r.total, at: r.at, error: r.error || '', made: r.created.length, report: r.report || '' })).reverse() });
    function preview(b) {
        const t = translate(source(b));
        return { space: t.space, items: t.items.map(i => ({ name: i.name, category: i.category, kind: i.kind })), skipped: t.skipped };
    }
    /** vor jedem Schritt: noch eingeschaltet, nicht angehalten, Ziel noch sichtbar */
    async function still(rec) {
        if (!core.active()) bad('Der Bot ist gerade nicht auf dem Heim-Server.');
        if (rec.stop) bad('Angehalten.');
        if (rec.key) await core.need(rec.key);
    }
    async function telegramForum(key) {
        const c = await ready(key);
        if (c.plat !== 'telegram') bad('Bitte eine Telegram-Gruppe wählen.');
        if (!(await c.x.chat(c.room.id)).is_forum) bad('Diese Gruppe hat keine Forum-Themen.');
        const me = await c.x.member(c.room, c.x.botId());
        if (!me || !(me.status === 'creator' || me.can_manage_topics)) bad('Dem Bot fehlt: Themen verwalten.');
        return { c, admin: ['administrator', 'creator'].includes(me.status) };
    }
    async function job(rec, t, invites) {
        const step = async (i, fn) => { if (i) await sleep(PAUSE); await still(rec); await fn(); rec.done++; flush(); };
        if (rec.plat === 'matrix') {
            await still(rec);
            const failed = new Set();
            /** Raum sofort nach dem Anlegen merken; wurde er gleich wieder verlassen, fällt er heraus */
            const make = async (o, extra) => {
                let id = '';
                try {
                    const r = await core.str.makeRoom(Object.assign({ invites, onId: x => { id = x; rec.created.push(Object.assign({ id: x, name: o.name }, extra)); if (extra) rec.space = x; flush(); } }, o));
                    for (const u of r.failed) failed.add(u);
                    if (r.failed.length) { rec.report = 'Nicht eingeladen: ' + [...failed].join(', '); rec.failedInvites = (rec.failedInvites || 0) + r.failed.length; flush(); }
                    return r;
                } catch (e) { if (e.left) rec.created = rec.created.filter(x => x.id !== id); throw e; }
            };
            const space = await make({ name: t.space, space: true }, { space: true });
            for (const [i, item] of t.items.entries()) await step(i + 1, async () => {
                const r = await make({ name: item.name.slice(0, 100), topic: item.topic.slice(0, 1000), levels: item.kind === 'announcement' ? { events_default: 50 } : undefined });
                await core.str.link(space.id, r.id);
            });
        } else {
            const { c, admin } = await telegramForum(rec.key);
            rec.seeAll = admin;   // nur Admins sehen jede Nachricht – sonst ist „leer“ nie sicher
            for (const [i, item] of t.items.entries()) await step(i, async () => {
                const r = await c.x.createTopic(c.room, item.name.slice(0, 128));
                rec.created.push({ id: r.message_thread_id, name: item.name });
                core.str.remember(rec.key, r.message_thread_id, { name: item.name.slice(0, 128), closed: false });
            });
        }
    }
    function start(key, b, who) {
        confirmed(b);
        if (running) bad('Es läuft schon eine Vorlage.');
        const plat = key ? 'telegram' : 'matrix';
        if (key && !key.startsWith('telegram:')) bad('In GhostChat legt eine Vorlage einen neuen Space an.');
        const t = translate(source(b));
        if (!t.items.length) bad('Aus dieser Vorlage ist nichts übertragbar.');
        const invites = plat === 'matrix' ? core.str.people(b.invites) : [];
        if (plat === 'matrix') core.str.canCreate();
        const rec = { id: crypto.randomBytes(5).toString('hex'), key, plat, name: t.space, status: 'running', done: 0, total: t.items.length, created: [], at: now(), boot, error: '', skipped: t.skipped };
        const runs = d(); runs.push(rec); while (runs.length > KEEP_RUNS) runs.shift();
        flush(); audit(who, 'Vorlage wird angewendet (' + t.items.length + ' Teile, ' + t.skipped + ' nicht übertragbar)', key || undefined);
        running = rec.id;
        (async () => {
            try { if (key) await telegramForum(key); await job(rec, t, invites); rec.status = 'done'; audit(who, 'Vorlage angewendet: ' + rec.done + ' von ' + rec.total + (rec.failedInvites ? ', ' + rec.failedInvites + ' Einladungen fehlgeschlagen' : ''), key || undefined); }
            catch (e) { rec.status = 'error'; rec.error = String(e.message).slice(0, 200); log('Vorlage:', e.message); audit(who, 'Vorlage abgebrochen nach ' + rec.done + ' von ' + rec.total, key || undefined); }
            finally { running = null; delete rec.stop; flush(); }
        })();
        return view();
    }

    // ---------------- Rückgängig: nur selbst Angelegtes und Leeres ----------------
    async function emptyRoom(c, item) {
        const x = c.x, p = await x.people(item.id);
        if (p.joined.length) return null;
        if (item.space) {
            const all = await x.children(item.id);
            if (all.length) return null;
        } else if (await x.used(item.id)) return null;
        return p;
    }
    async function undoRoom(rec, item) {
        const c = await ready('matrix:' + item.id), p = await emptyRoom(c, item);
        if (!p) return false;
        for (const u of p.invited) await c.a.kick(item.id, u, 'Vorlage zurückgenommen');
        await c.x.drop(item.id);   // scheitert das, bleibt der Eintrag samt Verweis im Space
        if (!item.space && rec.space) await c.x.putState(rec.space, 'm.space.child', {}, item.id);
        return true;
    }
    async function undoTopic(rec, item) {
        const { c, admin } = await telegramForum(rec.key);
        const seen = (core.data().topics[rec.key] || {})[item.id];
        // unbekannt = benutzt: nach einem Neustart oder ohne Admin-Sicht lässt sich „leer“ nicht sicher sagen
        if (!rec.seeAll || !admin || rec.boot !== boot || !seen || seen.used || core.ticketTopics(rec.key).has(item.id)) return false;
        await c.x.closeTopic(c.room, item.id);
        core.str.remember(rec.key, item.id, { closed: true });
        return true;
    }
    function undo(b, who) {
        confirmed(b);
        if (running) bad('Es läuft schon eine Vorlage.');
        const rec = d().find(r => r.id === String(b.id)) || bad('Nicht gefunden.');
        if (!rec.created.length || rec.status === 'undone') bad('Da gibt es nichts zurückzunehmen.');
        running = rec.id; rec.status = 'undoing'; rec.report = ''; flush();
        (async () => {
            let gone = 0, kept = 0;
            const left = [];
            try {
                // Räume vor dem Space (er ist der erste Eintrag)
                for (const item of rec.created.slice().reverse()) {
                    if (gone + kept) await sleep(PAUSE);
                    let ok = false;
                    try { if (!core.active()) bad('nicht aktiv'); ok = rec.plat === 'matrix' ? await undoRoom(rec, item) : await undoTopic(rec, item); }
                    catch (e) { log('Vorlage zurücknehmen:', e.message); }
                    if (ok) gone++; else { kept++; left.unshift(item); }
                }
            } finally {
                rec.created = left; rec.status = 'undone';
                if (left.length) rec.status = 'done';
                rec.report = gone + (rec.plat === 'matrix' ? ' Räume zurückgenommen' : ' Themen geschlossen') + (kept ? ', ' + kept + ' bleiben (benutzt, nicht prüfbar oder Verlassen fehlgeschlagen)' : '') + '.';
                audit(who, 'Vorlage zurückgenommen: ' + rec.report, rec.key || undefined);
                running = null; flush();
            }
        })();
        return view();
    }

    const OPS = {
        emo_get: key => emotes(key), emo_add: add, emo_del: remove,
        tpl_get: () => view(),
        tpl_preview: (key, b) => ({ preview: preview(b) }),
        tpl_apply: (key, b, who) => start(key, b, who),
        tpl_undo: (key, b, who) => undo(b, who),
        tpl_stop: (key, b, who) => {
            confirmed(b);
            const r = d().find(x => x.id === String(b.id) && x.id === running && x.status === 'running') || bad('Da läuft nichts.');
            r.stop = true; audit(who, 'Vorlage angehalten', r.key || undefined); return view();
        },
    };
    return { OPS, keyless: ['tpl_get', 'tpl_preview', 'tpl_apply', 'tpl_undo', 'tpl_stop'], translate, locked };
}

module.exports = { create, translate, locked, builtins };
