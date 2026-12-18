'use strict';

const { createHash } = require('node:crypto');
// Feste Dienstschlüssel der Webseite (rules.get, Parameter „dienst“). 18+-Dienste gibt es hier nie.
const services = new Map([
    ['allgemein', 'Allgemein'], ['webseite', 'Webseite'], ['mastodon', 'GhostSocials'],
    ['pixelfed', 'GhostPictures'], ['matrix', 'GhostChat'], ['discord', 'GhostBot'],
]);
const command = {
    name: 'regeln', description: 'Jugendfreie Regeln für Discord und die GhostNode-Dienste',
    options: [{ type: 3, name: 'dienst', description: 'Ohne Auswahl: Allgemein und Discord. Oder die Regeln eines Dienstes.',
        choices: Array.from(services, ([value, name]) => ({ name, value })) }],
};

// Eine Seite pro Embed. Absätze und Wörter zusammenhalten, auch bei sehr langen Zeilen keine Emoji zerschneiden.
function paginate(rules) {
    const pages = [];
    let page = '';
    for (const rule of rules) {
        const heading = [rule.icon, rule.title].filter(Boolean).join(' ');
        let block = [heading && '**' + heading + '**', rule.text, rule.hint].filter(Boolean).join('\n');
        if (page && page.length + 2 + block.length > 4096) { pages.push(page); page = ''; }
        while (block.length > 4096) {
            let at = block.lastIndexOf(' ', 4096);
            if (at < 2048) at = /[\uD800-\uDBFF]/.test(block[4095]) ? 4095 : 4096;
            pages.push(block.slice(0, at));
            block = block.slice(at).trimStart();
        }
        page = page ? page + '\n\n' + block : block;
    }
    if (page) pages.push(page);
    return pages;
}

function render(pages, index, stand, meta) {
    index = Math.min(index, pages.length - 1);
    const buttons = [];
    const prefix = meta?.dienst ? 'rules:' + meta.dienst + ':' : 'rules:';
    const button = (label, i) => buttons.push({ type: 2, style: 2, label, custom_id: prefix + i });
    if (index > 0) button('Zurück', index - 1);
    if (index + 1 < pages.length) button('Weiter', index + 1);
    const footer = 'Seite ' + (index + 1) + ' von ' + pages.length + (stand ? ' · Stand ' + stand : '');
    const embed = { title: meta?.dienst ? '📜 Regeln · ' + meta.name : '📜 GhostNode-Regeln für Discord', description: pages[index], color: 0x38d5e6, footer: { text: footer } };
    if (meta?.url) embed.fields = [{ name: 'Alle Regeln', value: '[Regeln auf der Webseite ansehen](' + meta.url + ')' }];
    return { embeds: [embed],
        components: buttons.length ? [{ type: 1, components: buttons }] : [], allowed_mentions: { parse: [] } };
}

function create({ site, store, rest, base, log }) {
    const unknown = 'Diesen Dienst kenne ich nicht. Bitte wähle einen Dienst aus der Liste.';
    const unavailable = 'Die Regeln sind gerade nicht verfügbar. Bitte versuche es später erneut.';
    // Relative Links der Webseite mit der Basis-URL ergänzen; nur http(s) wird zugelassen.
    function absUrl(u) {
        const fallback = base + '/regeln.php';
        if (typeof u !== 'string' || !u.trim() || /[\s()<>]/.test(u.trim())) return fallback;
        u = u.trim();
        if (/^https?:\/\//i.test(u)) return u;
        if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('//')) return fallback;
        return base + '/' + u.replace(/^\/+/, '');
    }
    async function read(dienst) {
        let data;
        try { data = await site.call('rules.get', dienst ? { bereich: 'sfw', dienst } : { bereich: 'sfw' }); }
        catch (e) { if (e && e.message === 'dienst_unbekannt') throw Object.assign(new Error(unknown), { friendly: true }); throw e; }
        if (data && data.ok === false && (data.code === 'dienst_unbekannt' || data.error === 'dienst_unbekannt')) throw Object.assign(new Error(unknown), { friendly: true });
        if (!data || data.ok !== true || data.bereich !== 'sfw' || data.nsfw || data.adult || !Array.isArray(data.rules) || !data.rules.length ||
            (dienst && data.dienst !== dienst) ||
            !data.rules.every(r => r && (r.bereich === undefined || r.bereich === 'sfw') && !r.nsfw && !r.adult &&
                typeof r.text === 'string' && r.text.trim() && [r.icon, r.title, r.hint].every(v => v == null || typeof v === 'string'))) {
            throw new Error(unavailable);
        }
        const out = { pages: paginate(data.rules), stand: /^\d{4}-\d{2}-\d{2}$/.test(data.stand) ? data.stand : '' };
        if (dienst) out.meta = { dienst, name: typeof data.name === 'string' && data.name.trim() ? data.name.trim().slice(0, 80) : services.get(dienst), url: absUrl(data.url) };
        return out;
    }

    // dienst leer = bisheriges Verhalten (Allgemein + Discord). Mit Schlüssel: Regeln dieses Dienstes.
    async function show(dienst, index = 0) {
        if ((dienst != null && !services.has(dienst)) || !Number.isSafeInteger(index) || index < 0) return { content: 'Ungültige Auswahl.', flags: 64 };
        try {
            const { pages, stand, meta } = await read(dienst || undefined);
            return render(pages, index, stand, meta);
        } catch (e) { return { content: e.friendly ? e.message : unavailable, flags: 64 }; }
    }

    // Dashboard und Timer dürfen für denselben Server nicht gleichzeitig eine Nachricht anlegen.
    const pending = new Map();
    function serial(gid, run) {
        const job = (pending.get(gid) || Promise.resolve()).then(run, run);
        pending.set(gid, job);
        return job.finally(() => { if (pending.get(gid) === job) pending.delete(gid); });
    }
    const view = c => ({ on: !!c?.on, channel: c?.channel || '', error: !!c?.error });
    async function publish(gid, channel, data) {
        const d = store.get(gid);
        const messages = d.rules?.messages || {};
        const old = messages[channel];
        const hash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
        const route = '/channels/' + channel + '/messages';
        if (old?.hash === hash && d.rules.on && d.rules.channel === channel && !d.rules.error) return;
        let id = old?.id;
        if (old?.hash !== hash) {
            const body = render(data.pages, 0, data.stand);
            if (id) {
                try { await rest('PATCH', route + '/' + id, body); }
                catch (e) {
                    if (e.code !== 10008) throw e; // Nur bei „Unknown Message“ ersetzen
                    id = null;
                }
            }
            if (!id) {
                // Auch bei einer verlorenen Discord-Antwort innerhalb des Wiederholungsfensters nicht doppelt posten.
                const sent = await rest('POST', route, { ...body, nonce: 'r' + channel, enforce_nonce: true });
                if (!sent?.id) throw new Error('Nachrichten-ID fehlt.');
                id = sent.id;
            }
            messages[channel] = { id, hash };
        }
        d.rules = { on: true, channel, messages };
        store.flush(gid);
    }

    function actions({ need, needCh, bad, P }) {
        return {
            async rules_get({ w }) { return view(store.get(w.gid).rules); },
            async rules_set({ w, b }) {
                need(w, P.GUILD);
                if (typeof b.on !== 'boolean') bad('Bitte die Automatik ein- oder ausschalten.');
                if (b.on) {
                    if (typeof b.channel !== 'string' || !/^\d{15,22}$/.test(b.channel)) bad('Bitte einen Kanal wählen.');
                    const ch = await needCh(w, b.channel, P.VIEW | P.SEND | P.EMBED);
                    if (ch.thread || ![0, 5].includes(ch.type)) bad('Bitte einen Text- oder Ankündigungskanal wählen.');
                }
                return serial(w.gid, async () => {
                    const d = store.get(w.gid);
                    if (!b.on) {
                        if (d.rules) { d.rules.on = false; store.flush(w.gid); }
                    } else {
                        if (!site) bad('Die Verbindung zur Webseite ist nicht eingerichtet.');
                        try { await publish(w.gid, b.channel, await read()); }
                        catch { bad('Regeln konnten nicht veröffentlicht werden. Prüfe die Webseite und die Kanalrechte des Bots.'); }
                    }
                    return view(d.rules);
                });
            },
        };
    }

    let running = false;
    async function tick() {
        if (running || !site) return;
        running = true;
        try {
            const configs = store.guilds().map(g => [g, store.get(g).rules]).filter(([, c]) => c?.on);
            if (!configs.length) return;
            const data = await read().catch(() => null);
            for (const [gid, previous] of configs) await serial(gid, async () => {
                const c = store.get(gid).rules;
                if (!c?.on || c !== previous) return;
                try {
                    if (!data) throw new Error(unavailable);
                    await publish(gid, c.channel, data);
                } catch {
                    c.error = true;
                    store.save(gid);
                    log('Regeln konnten nicht aktualisiert werden', gid);
                }
            });
        } finally { running = false; }
    }
    return { command, show, actions, tick };
}

module.exports = { create };
