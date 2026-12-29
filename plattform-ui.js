/*
 * GhostNode-Bot – Verwaltung für GhostChat (Matrix) und Telegram im Dashboard. Wird nur im Heim-Server und nur an die Besitzerin
 * ausgeliefert (dashboard.js); alle Rechte prüft der Server bei jeder Anfrage. Nutzt die Helfer aus dashboard.html (api, esc, toast …).
 */
'use strict';
window.PLAT = (() => {
    const C = window.GNCTX;   // Helfer und Stand aus dashboard.html (dort in einer eigenen Funktion eingeschlossen)
    const { api, esc, toast, card, fill, errHtml, loadingP, dtl, writable, navList, loadCh, render, $ } = C;
    const NAMES = { discord: 'Discord', matrix: 'GhostChat', telegram: 'Telegram' };
    const S = { plat: 'discord', room: { matrix: '', telegram: '' }, data: null, err: '', detail: null, poll: false };
    const call = (op, data) => api('/guild/' + C.gid + '/platform', Object.assign({ op }, data || {}));
    const rooms = () => (S.data && S.data.rooms[S.plat]) || [];
    const key = () => S.room[S.plat] || (rooms()[0] || {}).key || '';
    const current = () => rooms().find(r => r.key === key());
    const h2 = (t, body, sz, idA) => card(t, body, sz || 'sz-xl', idA);
    const hint = t => '<p class="hint">' + t + '</p>';
    const fail = e => { toast('⚠ ' + e.message, true); };
    const active = () => S.plat !== 'discord';
    const wide = table => '<div style="overflow-x:auto">' + table + '</div>';   // schmale Bildschirme: Tabelle in der Karte verschieben
    // Karten liegen direkt im 4er-Raster (keine Hüllen) – zusammengehörige werden über data-slot gemeinsam ersetzt
    const slot = (name, html) => html.replace(/<div class="card/g, '<div data-slot="' + name + '" class="card');
    function put(name, html) {
        const old = [...document.querySelectorAll('#pane [data-slot="' + name + '"]')];
        if (!old.length) return;
        old[0].insertAdjacentHTML('beforebegin', slot(name, html));
        old.forEach(el => el.remove());
    }

    function switcher() {
        const b = (p) => '<button class="btn sm' + (S.plat === p ? ' gold' : '') + '" data-pa="plat" data-p="' + p + '" aria-pressed="' + (S.plat === p) + '">' + NAMES[p] + '</button>';
        const sel = active() && rooms().length ? '<label class="f" style="margin:0;flex:1;min-width:200px"><span class="sr">Raum wählen</span><select id="pRoom">' + rooms().map(r => '<option value="' + esc(r.key) + '"' + (r.key === key() ? ' selected' : '') + '>' + esc(r.title + ' · ' + r.kind) + '</option>').join('') + '</select></label>' : '';
        return '<div class="row" id="pSwitch" role="group" aria-label="Plattform wählen" style="margin-bottom:14px;flex-wrap:wrap">' + ['discord', 'matrix', 'telegram'].map(b).join('') + sel + '</div>';
    }

    // ---- Bereiche, die es (noch) nicht gibt: sichtbar mit Begründung ----
    const NONE = {
        music: t => (t ? 'Telegram-Bots können keinem Sprach-Chat beitreten.' : 'GhostBot nimmt an GhostChat-Anrufen nicht teil.'),
        tts: t => (t ? 'Telegram-Bots können keinem Sprach-Chat beitreten.' : 'GhostBot nimmt an GhostChat-Anrufen nicht teil.'),
        checkin: 'Check-ins gibt es nur auf Discord (sie hängen an Discord-Threads und -Rollen).',
        nexus: 'Die Verknüpfung mit VRChat arbeitet mit Discord-Rollen und gibt es nur dort.',
        misc: 'Geburtstage gibt es bisher nur auf Discord.',
        adult: '18+-Räume erscheinen hier nicht.',
    };
    const title = () => { const t = navList().flatMap(g => g[1]).find(x => x[0] === C.tab); return t ? t[1] : ''; };

    function pane() {
        const n = NONE[C.tab];
        if (n) return h2(title(), '<p class="muted">' + esc(typeof n === 'function' ? n(S.plat === 'telegram') : n) + '</p>');
        if (!S.data) return h2(title(), S.err ? '<p class="muted">⚠ ' + esc(S.err) + '</p>' : loadingP);
        if (C.tab === 'sched') return h2('⏰ Geplant (GhostChat und Telegram)', '<div id="pSched">' + loadingP + '</div>');
        if (C.tab === 'layout') return slot('detail', h2(title(), loadingP));
        if (C.tab === 'chans' && S.plat === 'matrix') return slot('detail', h2(title(), current() ? loadingP : '<p class="muted">Noch kein Raum – lege unten den ersten an.</p>')) + createCard();
        if (!current()) return h2(title(), '<p class="muted">' + (S.plat === 'telegram'
            ? 'Noch keine Gruppe gesehen. Telegram nennt Bots keine Liste: eine Gruppe erscheint, sobald der Bot dort hinzugefügt wird oder eine Nachricht bzw. einen Befehl bekommt.'
            : 'Der Bot ist in keinem freigegebenen Raum. Lade ihn in GhostChat in einen unverschlüsselten Raum ein.') + '</p>');
        if (C.tab === 'msgs') return compose(false, [key()]);
        if (C.tab === 'events') return slot('detail', h2('🎁 Gewinnspiele', loadingP)) + compose(true, [key()]);
        return slot('detail', h2(title(), loadingP));
    }

    // ---- Senden an ein oder mehrere Ziele ----
    function targets(checked) {
        const box = (k, label) => '<label class="sw"><input type="checkbox" data-target="' + esc(k) + '" data-label="' + esc(label) + '"' + (checked.includes(k) ? ' checked' : '') + '> ' + esc(label) + '</label>';
        const group = (p) => (S.data.rooms[p].length ? '<div><b>' + NAMES[p] + '</b>' + S.data.rooms[p].map(r => box(r.key, NAMES[p] + ': ' + r.title)).join('') + '</div>' : '');
        const dc = (C.SC.ch || []).filter(writable);
        return group('matrix') + group('telegram') + (dc.length ? '<details><summary style="min-height:28px;cursor:pointer">Discord-Kanäle</summary>' + dc.map(c => box('discord:' + c.id, 'Discord: #' + c.name)).join('') + '</details>' : '');
    }
    function compose(isPoll, checked) {
        const form = isPoll
            ? '<label class="f"><span>Frage (höchstens 300 Zeichen)</span><input type="text" id="pQ" maxlength="300"></label><label class="f"><span>Antworten – eine je Zeile (2 bis 10, je höchstens 100 Zeichen)</span><textarea id="pOpts" rows="4"></textarea></label>'
                + '<label class="sw"><input type="checkbox" id="pMulti"> Mehrere Antworten erlaubt</label><label class="sw"><input type="checkbox" id="pAnon"> Anonym</label>' + hint('GhostChat: Umfragen folgen noch dem Entwurf MSC3381; andere Programme als Element zeigen den Text.')
            : '<label class="f"><span>Nachricht (**fett** und `Code`; Telegram höchstens 4000, GhostChat 8000, Discord 2000 Zeichen)</span><textarea id="pText" rows="5" maxlength="8000"></textarea></label><p class="hint"><span id="pCount">0</span> Zeichen</p><div class="prev" id="pPrev" aria-label="Vorschau"></div>';
        return h2(isPoll ? '📊 Umfrage senden' : '💬 Nachricht senden', form
            + '<fieldset style="border:0;padding:0;margin:8px 0"><legend>Ziele</legend>' + targets(checked) + '</fieldset>'
            + '<div class="row"><label class="f"><span>Zeitpunkt (leer = sofort)</span><input type="datetime-local" id="pAt"></label><label class="f"><span>Wiederholen</span><select id="pRep"><option value="none">nie</option><option value="daily">täglich</option><option value="weekly">wöchentlich</option><option value="monthly">alle 30 Tage</option></select></label></div>'
            + '<p><button class="btn gold" data-pa="send" data-poll="' + (isPoll ? 1 : 0) + '">Senden</button></p><div id="pResult" role="status"></div>', 'sz-xl', 'pCompose');
    }
    const preview = () => { const t = $('#pText'); if (!t) return; $('#pCount').textContent = t.value.length;
        $('#pPrev').innerHTML = esc(t.value).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>') || '<span class="muted">Vorschau</span>'; };
    function send(btn) {
        const boxes = [...document.querySelectorAll('#pCompose [data-target]:checked')];
        if (!boxes.length) return toast('Kein Ziel gewählt', true);
        const poll = btn.dataset.poll === '1', at = $('#pAt').value;
        const body = { targets: boxes.map(b => b.dataset.target), repeat: $('#pRep').value, at: at ? new Date(at).getTime() : 0 };
        if (poll) Object.assign(body, { question: $('#pQ').value, options: $('#pOpts').value.split('\n').map(x => x.trim()).filter(Boolean), multi: $('#pMulti').checked, anonymous: $('#pAnon').checked });
        else body.text = $('#pText').value;
        if (boxes.length > 1) { if (!confirm((at ? 'Planen' : 'Senden') + ' an ' + boxes.length + ' Ziele?\n\n' + boxes.map(b => '• ' + b.dataset.label).join('\n'))) return; body.confirm = true; }
        btn.disabled = true;
        call(poll ? 'poll' : 'send', body).then(r => {
            const label = k => (boxes.find(b => b.dataset.target === k) || { dataset: { label: k } }).dataset.label;
            fill('#pResult', '<table>' + r.results.map(x => '<tr><td>' + esc(label(x.key)) + '</td><td>' + (x.ok ? '✅ ' + (x.planned ? 'geplant' : 'gesendet') : '⚠ ' + esc(x.error)) + '</td></tr>').join('') + '</table>');
        }).catch(fail).finally(() => { btn.disabled = false; });
    }

    // ---- Gemeinsame Startansicht (Discord-Übersicht des Heim-Servers) ----
    const STATE = { verbunden: '🟢', getrennt: '🟡', aus: '⚪' };
    const roomTable = list => (list.length ? wide('<table><tr><th>Name</th><th>Art</th><th>Mitglieder</th><th>Bot ist Admin</th><th>Letzter Kontakt</th></tr>' + list.map(r => '<tr><td><button class="btn sm" data-pa="open" data-k="' + esc(r.key) + '">' + esc(r.title) + '</button></td><td>' + esc(r.kind) + '</td><td>' + esc(r.members === null ? '–' : r.members) + '</td><td>' + (r.admin ? 'ja' : 'nein') + '</td><td>' + esc(dtl(r.last)) + '</td></tr>').join('') + '</table>') : '<p class="muted">Keine.</p>');
    function start() {
        const d = S.data;
        if (!d) return h2('🌐 Plattformen', S.err ? '<p class="muted">⚠ ' + esc(S.err) + '</p>' : loadingP);
        const p = d.platforms;
        return h2('🌐 Plattformen', wide('<table>' + ['discord', 'matrix', 'telegram'].map(k => '<tr><td><b>' + NAMES[k] + '</b></td><td>' + (STATE[p[k].state] || '') + ' ' + esc(p[k].state) + (p[k].detail ? '<div class="hint">' + esc(p[k].detail) + '</div>' : '') + '</td></tr>').join('') + '</table>')
                + (d.warnings.length ? '<h3>Warnungen</h3><ul>' + d.warnings.map(w => '<li>⚠ ' + esc(w) + '</li>').join('') + '</ul>' : hint('Keine Warnungen.'))
                + '<p><button class="btn sm" data-pa="many">📨 An mehrere senden</button>' + (d.adminUrl ? ' <a class="btn sm" href="' + esc(d.adminUrl) + '" target="_blank" rel="noopener">GhostChat-Admin in der Zentrale ↗</a>' : '') + '</p>')
            + h2('GhostChat-Räume', roomTable(d.rooms.matrix), 'sz-m') + h2('Telegram-Gruppen', roomTable(d.rooms.telegram) + hint('Direktnachrichten werden nicht aufgelistet.'), 'sz-m')
            + h2('Letzte Moderations-Aktionen', d.modlog.length ? wide('<table>' + d.modlog.map(a => '<tr><td>' + esc(dtl(a.at)) + '</td><td>' + esc(a.room) + '</td><td>' + esc(a.label) + ': ' + esc(a.name) + '</td><td>' + esc(a.by) + '</td></tr>').join('') + '</table>') : '<p class="muted">Noch keine.</p>')
            + h2('Letzte Verwaltungs-Aktionen', (d.audit.length ? wide('<table>' + d.audit.map(a => '<tr><td>' + esc(dtl(a.at)) + '</td><td>' + esc(a.who) + '</td><td>' + esc(a.what) + '</td></tr>').join('') + '</table>') : '<p class="muted">Noch keine.</p>') + hint('Ohne Nachrichtentexte, 90 Tage.'));
    }

    // ---- Bereiche je Raum ----
    function detail() {
        const d = S.detail, r = d.room;
        if (C.tab === 'overview') return h2('📊 ' + esc(r.title), '<div class="stats">' + [[r.kind, 'Art'], [r.members === null ? '–' : r.members, 'Mitglieder'], [r.admin ? 'ja' : 'nein', 'Bot ist Admin'], [dtl(r.last), 'letzter Kontakt']].map(([v, l]) => '<div class="stat"><b>' + esc(v) + '</b><span>' + l + '</span></div>').join('') + '</div>'
            + (r.warnings.length ? '<ul>' + r.warnings.map(w => '<li>⚠ ' + esc(w) + '</li>').join('') + '</ul>' : '') + '<label class="sw"><input type="checkbox" id="pPurge"> Beim Verlassen auch Einstellungen und eigene Befehle löschen</label>' + hint('Ohne Haken bleiben sie 30 Tage gespeichert und gelten beim Wiederbeitritt weiter.') + '<p><button class="btn sm red" data-pa="leave">' + (S.plat === 'telegram' ? 'Gruppe' : 'Raum') + ' verlassen …</button></p>');
        if (C.tab === 'cmds') { const names = Object.keys(d.cmds).sort();
            return h2('⌨ Eigene Befehle', (names.length ? wide('<table>' + names.map(n => '<tr><td><b>' + (S.plat === 'telegram' ? '/' : '!') + esc(n) + '</b></td><td>' + esc(d.cmds[n]) + '</td><td><button class="btn sm" data-pa="cmdedit" data-n="' + esc(n) + '">ändern</button> <button class="btn sm red" data-pa="cmddel" data-n="' + esc(n) + '">löschen</button></td></tr>').join('') + '</table>') : '<p class="muted">Noch keine.</p>')
                + '<label class="f"><span>Name (a–z, 0–9, _)</span><input type="text" id="pCmdName" maxlength="30"></label><label class="f"><span>Antwort ({user}, {room}, {random:a|b})</span><textarea id="pCmdText" rows="3" maxlength="1000"></textarea></label><p><button class="btn gold" data-pa="cmdsave">Befehl speichern</button></p>'); }
        if (C.tab === 'wbot') return h2('🌐 Website- und Info-Befehle', d.info.map(([n, desc]) => '<label class="sw"><input type="checkbox" data-info="' + esc(n) + '"' + (d.off.includes(n) ? '' : ' checked') + '> <b>' + (S.plat === 'telegram' ? '/' : '!') + esc(n) + '</b> – ' + esc(desc) + '</label>').join('') + hint('Abgehakt = an. Gilt nur für diesen Raum.'));
        if (C.tab === 'welcome') return h2('👋 Willkommen und Regeln', '<label class="sw"><input type="checkbox" id="pWelOn"' + (d.welcome.on ? ' checked' : '') + '> Neue Mitglieder begrüßen (höchstens eine Nachricht je Minute)</label>'
            + '<label class="f"><span>Text ({user}, {room}, {count}) – leer = Standard</span><textarea id="pWelText" rows="3" maxlength="1000">' + esc(d.welcome.text) + '</textarea></label>'
            + '<label class="f"><span>Regeln (Antwort auf ' + (S.plat === 'telegram' ? '/' : '!') + 'regeln)</span><textarea id="pRules" rows="6" maxlength="2000">' + esc(d.rules) + '</textarea></label><p><button class="btn gold" data-pa="welsave">Speichern</button></p>');
        if (C.tab === 'autoposts') { const a = d.auto, box = (id, on, t) => '<label class="sw"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '> ' + t + '</label>';
            return h2('📡 Auto-Posts', box('pRel', a.release, 'Neue VRC-Nexus-Versionen') + box('pEv', a.events, 'Neue Termine aus dem Kalender') + box('pStat', a.status, 'Status-Meldungen (Ausfall und wieder erreichbar)')
                + [0, 1, 2].map(i => '<label class="f"><span>RSS-/Atom-Feed ' + (i + 1) + ' (optional)</span><input type="url" data-rss maxlength="500" value="' + esc(a.rss[i] || '') + '"></label>').join('')
                + (S.plat === 'matrix' ? '<p class="hint">⚠ Die Webseite hat bereits einen eigenen GhostChat-Ankündigungs-Bot – prüfe dort, was er schon postet, sonst erscheint es doppelt.</p>' : '')
                + hint('Gemeldet wird nur, was nach dem Einschalten bzw. nach einem Neustart neu dazukommt.') + '<p><button class="btn gold" data-pa="autosave">Speichern</button></p>'); }
        if (C.tab === 'sevents') return eventsView(d);
        if (C.tab === 'levels') return levelsView(d);
        if (C.tab === 'leader') return leaderView(d);
        if (C.tab === 'events') return giveawayView(d);
        if (C.tab === 'extras') return extrasView(d);
        if (C.tab === 'devfeed') return devView(d);
        if (C.tab === 'members') return membersView(d);
        if (C.tab === 'mod') return modView(d);
        if (C.tab === 'automod') return automodView(d);
        if (C.tab === 'chans') return chansView(d);
        if (C.tab === 'roles') return ticketView(d);
        if (C.tab === 'emojis') return emoteView(d);
        if (C.tab === 'layout') return templateView(d);
        return h2(title(), '<p class="muted">Nicht verfügbar.</p>');
    }
    // ---- Mitglieder, Moderation, AutoMod ----
    const btn = (op, id, label, red, name) => '<button class="btn sm' + (red ? ' red' : '') + '" data-pa="mod" data-op="' + op + '" data-u="' + esc(id) + '" data-n="' + esc(name || '') + '">' + label + '</button>';
    function membersView(d) {
        const rows = d.members.map(m => '<tr><td>' + esc(m.name) + '<div class="hint">' + esc(m.id) + '</div></td><td>' + esc(m.role) + '</td><td>' + (m.warns || '–') + '</td><td>' + (m.protected ? '<span class="muted">geschützt</span>'
            : btn('warn', m.id, 'verwarnen') + ' ' + btn('mute', m.id, 'stumm') + ' ' + (m.role === 'stumm' || S.plat === 'telegram' ? btn('unmute', m.id, 'entstummen') + ' ' : '') + btn('kick', m.id, 'entfernen', true, m.name) + ' ' + btn('ban', m.id, 'bannen', true, m.name)) + '</td></tr>').join('');
        return h2('👥 Mitglieder' + (d.room.members === null ? '' : ' (' + esc(d.room.members) + ')'), (d.complete ? '' : hint('Telegram nennt Bots keine Mitgliederliste: hier stehen die Admins und Personen, die der Bot selbst gesehen hat (90 Tage).'))
            + '<div class="row"><label class="f"><span>Grund (optional)</span><input type="text" id="pReason" maxlength="200"></label><label class="f"><span>Stumm für Minuten</span><input type="number" id="pMin" min="1" max="40320" value="10"></label></div>'
            + wide('<table><tr><th>Name</th><th>Rolle</th><th>Verwarnt</th><th>Aktionen</th></tr>' + rows + '</table>'));
    }
    const rightsCard = (d, sz) => h2('Rechte des Bots', wide('<table><tr><th>Funktion</th><th>braucht</th><th>Stand</th></tr>' + d.rights.map(r => '<tr><td>' + esc(r.label) + '</td><td>' + esc(r.need) + '</td><td>' + (r.ok ? '✅ vorhanden' : '⚠ fehlt: ' + esc(r.missing)) + '</td></tr>').join('') + '</table>'), sz);
    function modView(d) {
        const p = S.plat === 'telegram' ? '/' : '!';
        return rightsCard(d)
            + h2('🛡 Moderations-Protokoll', (d.log.length ? wide('<table>' + d.log.map(e => '<tr><td>' + esc(dtl(e.at)) + '</td><td>' + esc(e.label) + '</td><td>' + esc(e.name) + '</td><td>' + esc(e.by) + '</td><td>' + esc(e.reason) + '</td><td>' + (e.action === 'ban' ? btn('unban', e.target, 'Bann aufheben') : e.action === 'mute' ? btn('unmute', e.target, 'entstummen') : e.action === 'warn' ? btn('unwarn', e.target, 'Verwarnungen löschen') : '') + '</td></tr>').join('') + '</table>') : '<p class="muted">Noch nichts.</p>')
                + hint('90 Tage, ohne Nachrichteninhalte. Im Raum: ' + p + 'warnen, ' + p + 'entwarnen, ' + p + 'stumm, ' + p + 'entstummen, ' + p + 'kick, ' + p + 'bann, ' + p + 'entbannen (nur Admins/Moderation, nie gegen sie).'));
    }
    function automodView(d) {
        const a = d.automod, box = (id, on, t) => '<label class="sw"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '> ' + t + '</label>';
        return h2('🤖 AutoMod', box('pAmOn', a.on, 'AutoMod für diesen Raum einschalten')
            + '<label class="f"><span>Verbotene Wörter (eins je Zeile, nur ganze Wörter)</span><textarea id="pAmWords" rows="4">' + esc(a.words.join('\n')) + '</textarea></label>'
            + box('pAmLinks', a.links, 'Links löschen') + '<label class="f"><span>Erlaubte Domains (eine je Zeile, Unterdomains inklusive)</span><textarea id="pAmDom" rows="3">' + esc(a.domains.join('\n')) + '</textarea></label>'
            + box('pAmFlood', a.flood, 'Flut bremsen (ab 6 Nachrichten in 5 Sekunden)') + (S.plat === 'telegram' ? hint('Nachrichten, die jemand im Namen eines fremden Kanals schreibt, werden bei eingeschaltetem AutoMod gelöscht.') : '')
            + '<div class="row"><label class="f"><span>Zusätzlich zum Löschen</span><select id="pAmAct">' + [['delete', 'nichts'], ['warn', 'verwarnen'], ['mute', 'befristet stumm']].map(([v, l]) => '<option value="' + v + '"' + (a.action === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></label><label class="f"><span>Stumm für Minuten</span><input type="number" id="pAmMute" min="1" max="1440" value="' + esc(a.mute) + '"></label></div>'
            + hint('Admins und Moderation sind ausgenommen. Es wird nie automatisch gebannt.') + '<p><button class="btn gold" data-pa="amsave">Speichern</button></p>') + rightsCard(d);
    }
    // ---- Termine, Level, Gewinnspiele, Extras, Entwickler-Feeds ----
    const check = (id, on, t) => '<label class="sw"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '><span>' + t + '</span></label>';
    const saveBtn = (a, t) => '<p><button class="btn gold" data-pa="' + a + '">' + (t || 'Speichern') + '</button></p>';
    const cmd = n => '<code>' + (S.plat === 'telegram' ? '/' : '!') + n + '</code>';
    function eventsView(d) {
        const list = d.events || [];
        return h2('📅 Nächste Termine', d.error ? '<p class="muted">⚠ ' + esc(d.error) + '</p>' : list.length ? wide('<table><tr><th>Wann</th><th>Was</th><th>Wo</th></tr>' + list.map(e => '<tr><td>' + esc(dtl(e.start * 1000)) + '</td><td>' + esc(e.title) + (e.cancelled ? ' <b>(abgesagt)</b>' : '') + '</td><td>' + esc(e.location || '') + '</td></tr>').join('') + '</table>') : '<p class="muted">Keine Termine in den nächsten 90 Tagen.</p>')
            + h2('🔔 In diesem Raum ankündigen', check('pEvRemind', d.cfg.remind, 'Erinnerung vor Beginn') + '<label class="f"><span>Minuten vorher (10 bis 10080)</span><input type="number" id="pEvMin" min="10" max="10080" value="' + esc(d.cfg.minutes) + '"></label>'
                + check('pEvCancel', d.cfg.cancel, 'Absage oder Verschiebung melden') + hint('Neue Termine meldet der Bereich „Auto-Posts“. Quelle ist der öffentliche Kalender der Webseite.') + saveBtn('evsave'));
    }
    const rankTable = (rows, reset) => rows.length ? wide('<table><tr><th>Platz</th><th>Name</th><th>Level</th><th>XP</th><th>Gewertet</th><th></th></tr>' + rows.map(r => '<tr><td>' + r.rank + '</td><td>' + esc(r.name) + '<div class="hint">' + esc(r.id) + '</div></td><td>' + r.level + '</td><td>' + r.xp + '</td><td>' + r.msgs + '</td><td>' + (reset ? '<button class="btn sm red" data-pa="xpreset" data-u="' + esc(r.id) + '" data-n="' + esc(r.name) + '">zurücksetzen</button>' : '') + '</td></tr>').join('') + '</table>') : '<p class="muted">Noch keine Punkte.</p>';
    function levelsView(d) {
        return h2('📈 Levels', check('pLvOn', d.cfg.on, 'Levels in diesem Raum zählen') + check('pLvSay', d.cfg.announce, 'Level-Aufstiege im Raum melden') + hint('Höchstens eine gewertete Nachricht je Minute und Person; gespeichert werden nur Zähler und Name, nie Inhalte. Ohne Aktivität wird der Stand nach 180 Tagen gelöscht. Befehle: ' + cmd('rang') + ', ' + cmd('rangliste') + '.' + (S.plat === 'telegram' ? ' Telegram zeigt dem Bot alle Nachrichten nur, wenn er Admin ist oder der Privacy Mode aus ist.' : '')) + saveBtn('lvsave'));
    }
    const leaderView = d => h2('🏆 Rangliste', rankTable(d.ranking, true) + '<p><button class="btn sm red" data-pa="xpreset">Alle Punkte dieses Raums löschen</button></p>' + (d.cfg.on ? '' : hint('Levels sind in diesem Raum ausgeschaltet.')));
    function giveawayView(d) {
        const rows = d.giveaways.map(g => '<tr><td>' + esc(g.prize) + '<div class="hint">' + g.winners + ' Gewinn(e)</div></td><td>' + (g.done ? 'beendet' : 'bis ' + esc(dtl(g.end))) + '</td><td>' + g.count + '</td><td>' + esc(g.drawn.join(', ') || '–') + '</td><td>'
            + [g.done ? ['gwredraw', 'neu ziehen'] : ['gwend', 'jetzt auslosen'], ['gwdel', 'löschen']].map(([a, l]) => '<button class="btn sm' + (a === 'gwdel' ? ' red' : '') + '" data-pa="' + a + '" data-id="' + esc(g.id) + '">' + l + '</button>').join(' ') + '</td></tr>').join('');
        return h2('🎁 Gewinnspiele', (rows ? wide('<table><tr><th>Preis</th><th>Stand</th><th>Dabei</th><th>Gezogen</th><th></th></tr>' + rows + '</table>') : '<p class="muted">Noch keines.</p>')
            + '<div class="row"><label class="f"><span>Preis</span><input type="text" id="pGwPrize" maxlength="150"></label><label class="f"><span>Gewinne</span><input type="number" id="pGwWin" min="1" max="20" value="1"></label><label class="f"><span>Dauer in Minuten</span><input type="number" id="pGwMin" min="1" max="43200" value="1440"></label></div>'
            + hint((S.plat === 'telegram' ? 'Teilnahme per Knopf unter der Nachricht oder mit ' : 'Teilnahme mit 🎉 als Reaktion oder mit ') + cmd('teilnehmen') + '. Die Liste wird 30 Tage nach dem Ende gelöscht. Die veröffentlichte Zufallszahl macht die Auslosung nachrechenbar.') + saveBtn('gwstart', 'Gewinnspiel starten'), 'sz-xl');
    }
    function extrasView(d) {
        const rows = d.suggestions.map(s => '<tr><td>#' + s.n + '</td><td>' + esc(s.text) + '<div class="hint">' + esc(s.name) + ' · ' + esc(dtl(s.at)) + (S.plat === 'telegram' ? ' · 👍 ' + s.up + ' 👎 ' + s.down : '') + '</div></td><td>' + ({ yes: 'angenommen', no: 'abgelehnt' }[s.state] || 'offen') + '</td><td>'
            + [['yes', 'annehmen'], ['no', 'ablehnen'], ['delete', 'löschen']].map(([w, l]) => '<button class="btn sm' + (w === 'delete' ? ' red' : '') + '" data-pa="sg" data-id="' + esc(s.id) + '" data-op="' + w + '">' + l + '</button>').join(' ') + '</td></tr>').join('');
        return h2('✨ Extras', check('pFun', d.fun, 'Spaß-Befehle (' + cmd('8ball') + ', ' + cmd('auswahl') + ', ' + cmd('zufall') + ')') + check('pSg', d.suggest, 'Vorschläge (' + cmd('vorschlag') + ')') + saveBtn('exsave'))
            + h2('💡 Vorschläge', rows ? wide('<table>' + rows + '</table>') : '<p class="muted">Noch keine.</p>')
            + h2('Gibt es hier nicht', '<p class="muted">Starboard und eigene Sprachkanäle hängen an Discord-Funktionen (Reaktions-Ränge, Kanäle anlegen) und bleiben dort.</p>');
    }
    const devView = d => h2('🤖 Automatik: Entwickler-Feeds', [0, 1, 2].map(i => '<label class="f"><span>GitHub-Repository ' + (i + 1) + ' (besitzer/name)</span><input type="text" data-repo maxlength="140" value="' + esc(d.repos[i] || '') + '"></label>').join('')
        + hint('GitHub ist ein US-Anbieter (CLOUD Act) – abgefragt wird nur, wenn hier ein Repository eingetragen ist. Neue Releases werden mit Titel und Link gemeldet; nach einem Neustart wird nichts nachgeholt. CI- und Status-Kanäle bleiben Discord vorbehalten (Status gibt es unter „Auto-Posts“).') + saveBtn('devsave'));
    // ---- Kanäle & Rollen ----
    const fileIn = (id, t) => '<label class="f"><span>' + t + '</span><input type="file" id="' + id + '" accept="image/png,image/webp,image/gif"></label>';
    /** gewählte Bilddatei als Base64 (ohne Vorsatz) */
    const readFile = (id, max) => new Promise((ok, no) => {
        const f = ($('#' + id) || {}).files && $('#' + id).files[0];
        if (!f) return no(new Error('Erst ein Bild wählen.'));
        if (f.size > max) return no(new Error('Das Bild ist zu groß (höchstens ' + Math.round(max / 1024) + ' KB).'));
        const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Datei nicht lesbar.')); r.readAsDataURL(f);
    });
    const createCard = () => h2('➕ Neuer Raum oder Space', '<label class="f"><span>Name</span><input type="text" id="pNewName" maxlength="100"></label><label class="f"><span>Thema (optional)</span><input type="text" id="pNewTopic" maxlength="1000"></label>'
        + '<label class="f"><span>Einladen (höchstens 10, je Zeile @name:server)</span><textarea id="pNewInv" rows="3"></textarea></label>' + check('pNewSpace', false, 'Als Space anlegen')
        + (current() && S.detail && S.detail.str && S.detail.str.space ? check('pNewIn', true, 'In den gewählten Space einhängen') : '')
        + hint('Neue Räume sind nur per Einladung zugänglich, unverschlüsselt, nicht föderiert und stehen in keinem Verzeichnis. Der Server muss dem Bot das Anlegen erlauben.') + saveBtn('newroom', 'Anlegen'), 'sz-m', 'pNew');
    const nameCard = (x, tg) => h2('✏ Name, Thema und Bild', '<div class="row"><label class="f"><span>' + (tg ? 'Titel' : 'Name') + '</span><input type="text" id="pStrName" maxlength="' + (tg ? 128 : 100) + '" value="' + esc(x.name) + '"></label></div><p><button class="btn sm" data-pa="strset" data-w="name">' + (tg ? 'Titel' : 'Name') + ' speichern</button></p>'
        + '<label class="f"><span>' + (tg ? 'Beschreibung' : 'Thema') + '</span><textarea id="pStrTopic" rows="3" maxlength="' + (tg ? 255 : 1000) + '">' + esc(x.topic) + '</textarea></label><p><button class="btn sm" data-pa="strset" data-w="topic">' + (tg ? 'Beschreibung' : 'Thema') + ' speichern</button></p>'
        + fileIn('pStrImg', 'Neues Bild (PNG, WebP oder GIF, höchstens 512 KB)') + '<p><button class="btn sm" data-pa="strset" data-w="avatar">Bild setzen</button></p>' + hint('Metadaten werden vor dem Hochladen entfernt.' + (tg ? ' Telegram nimmt am zuverlässigsten PNG.' : '')), 'sz-m');
    function chansView(d) {
        const x = d.str; if (!x) return h2(title(), loadingP);
        if (x.platform === 'matrix') {
            const rows = x.people.map(m => '<tr><td>' + esc(m.name) + '<div class="hint">' + esc(m.id) + '</div></td><td>' + esc(m.level) + '</td><td>' + (m.changeable ? [0, 50, 100].filter(l => l <= x.botLevel && l !== m.level).map(l => '<button class="btn sm" data-pa="role" data-u="' + esc(m.id) + '" data-l="' + l + '">' + l + '</button>').join(' ') : '<span class="muted">geschützt</span>') + '</td></tr>').join('');
            return nameCard(x, false) + h2('🎚 Rollen (Machtstufe)', wide('<table><tr><th>Person</th><th>Stufe</th><th>Setzen auf</th></tr>' + rows + '</table>') + hint('0 = Mitglied, 50 = Moderation, 100 = Admin. Höher als der Bot selbst geht nicht; Gleich- oder Höhergestellte ändert er nie.'), 'sz-m') + rightsCard(x, 'sz-m');
        }
        const people = '<label class="f"><span>Person</span><select id="pAdmUser">' + x.people.filter(p => p.changeable).map(p => '<option value="' + esc(p.id) + '">' + esc(p.name + (p.admin ? ' (Admin)' : '') + ' · ' + p.id) + '</option>').join('') + '</select></label>';
        const rights = x.botRights.map(([k, l]) => '<label class="sw"><input type="checkbox" data-right="' + k + '"><span>' + esc(l) + '</span></label>').join('');
        const adminCard = !x.supergroup ? h2('🎚 Admins', '<p class="muted">Geht nur in Supergruppen.</p>', 'sz-m')
            : h2('🎚 Admins', wide('<table>' + x.people.filter(p => p.admin).map(p => '<tr><td>' + esc(p.name) + '<div class="hint">' + esc(p.id) + '</div></td><td>' + esc(p.creator ? 'Ersteller' : p.title || 'Admin') + '</td></tr>').join('') + '</table>') + people
                + '<fieldset style="border:0;padding:0;margin:8px 0"><legend>Rechte (nur die, die der Bot selbst hat; ohne Haken = Admin entziehen)</legend>' + (rights || '<p class="muted">Der Bot hat keine vergebbaren Rechte.</p>') + '</fieldset>'
                + '<label class="f"><span>Eigener Titel (optional, höchstens 16 Zeichen, ohne Emoji)</span><input type="text" id="pAdmTitle" maxlength="16"></label>' + saveBtn('tgadmin', 'Rechte setzen'), 'sz-m');
        const linkRows = x.links.map(l => '<tr><td>' + esc(l.name || '–') + '<div class="hint" style="word-break:break-all">' + esc(l.link) + '</div></td><td>' + (l.expire ? 'bis ' + esc(dtl(l.expire)) : 'ohne Ablauf') + (l.limit ? '<div class="hint">höchstens ' + l.limit + '</div>' : '') + '</td><td><button class="btn sm red" data-pa="unlink" data-id="' + esc(l.id) + '">zurückziehen</button></td></tr>').join('');
        const linkCard = h2('🔗 Einladungslinks', (linkRows ? wide('<table>' + linkRows + '</table>') : '<p class="muted">Noch keine.</p>')
            + '<label class="f"><span>Name (optional)</span><input type="text" id="pLinkName" maxlength="32"></label><div class="row"><label class="f"><span>Gültig (Stunden, 0 = immer)</span><input type="number" id="pLinkH" min="0" max="8760" value="24"></label><label class="f"><span>Höchstens Beitritte (0 = frei)</span><input type="number" id="pLinkL" min="0" max="99999" value="0"></label></div>' + saveBtn('mklink', 'Link erstellen'), 'sz-m');
        const topicRows = x.topics.map(t => '<tr><td>' + esc(t.name) + (t.closed ? '<div class="hint">geschlossen</div>' : '') + '</td><td><button class="btn sm" data-pa="topic" data-op="rename" data-id="' + t.id + '">umbenennen</button> <button class="btn sm" data-pa="topic" data-op="' + (t.closed ? 'reopen' : 'close') + '" data-id="' + t.id + '">' + (t.closed ? 'öffnen' : 'schließen') + '</button></td></tr>').join('');
        const topicCard = !x.forum ? h2('🧵 Themen', '<p class="muted">Diese Gruppe hat keine Forum-Themen.</p>', 'sz-m')
            : h2('🧵 Themen', (topicRows ? wide('<table>' + topicRows + '</table>') : '<p class="muted">Noch keine bekannt.</p>') + '<label class="f"><span>Name (neu oder zum Umbenennen)</span><input type="text" id="pTopic" maxlength="128"></label>' + saveBtn('mktopic', 'Thema anlegen') + hint('Telegram nennt Bots keine Liste: hier stehen Themen, die der Bot angelegt oder gesehen hat. Gelöscht wird nie.'), 'sz-m');
        return nameCard(x, true) + adminCard + linkCard + topicCard + rightsCard(x);
    }
    /** ändernde Aktion nach Rückfrage; danach frisch laden */
    function doAct(btn, question, op, body) {
        if (question && !confirm(question)) return;
        btn.disabled = true;
        return call(op, Object.assign({ key: key(), confirm: true }, body)).then(r => {
            if (r.confirm2) { if (confirm(r.warning)) return doAct(btn, '', op, Object.assign({}, body, { token: r.confirm2 })); return; }
            toast('✅ ' + (r.msg || 'Gespeichert')); return load();
        }).catch(fail).finally(() => { btn.disabled = false; });
    }
    function chanClick(a, b) {
        const room = () => (current() || {}).title || '';
        if (a === 'strset') {
            const what = b.dataset.w;
            if (what !== 'avatar') return doAct(b, 'Wirklich ändern in „' + room() + '“?', 'str_set', { what, value: $(what === 'name' ? '#pStrName' : '#pStrTopic').value });
            return readFile('pStrImg', 512 * 1024).then(image => doAct(b, 'Bild von „' + room() + '“ ersetzen?', 'str_set', { what, image })).catch(fail);
        }
        if (a === 'newroom') {
            const space = $('#pNewSpace').checked, name = $('#pNewName').value;
            if (!confirm((space ? 'Space' : 'Raum') + ' „' + name + '“ anlegen und die genannten Personen einladen?')) return;
            b.disabled = true;
            return call('str_create', { confirm: true, name, space, topic: $('#pNewTopic').value, invites: $('#pNewInv').value.split(/\s+/).filter(Boolean), key: $('#pNewIn') && $('#pNewIn').checked ? key() : '' })
                .then(r => { toast('✅ ' + r.msg); S.room.matrix = r.key || S.room.matrix; S.detail = null; return reload(); }).catch(fail).finally(() => { b.disabled = false; });
        }
        if (a === 'role') return doAct(b, 'Stufe ' + b.dataset.l + ' für ' + b.dataset.u + ' setzen?', 'str_role', { user: b.dataset.u, level: Number(b.dataset.l) });
        if (a === 'tgadmin') { const rights = [...document.querySelectorAll('[data-right]:checked')].map(i => i.dataset.right);
            return doAct(b, (rights.length ? 'Diese Person zum Admin machen bzw. Rechte ändern?' : 'Dieser Person alle Admin-Rechte entziehen?'), 'str_admin', { user: ($('#pAdmUser') || {}).value, rights, title: $('#pAdmTitle').value }); }
        if (a === 'mklink') return doAct(b, 'Neuen Einladungslink für „' + room() + '“ erstellen?', 'str_link', { name: $('#pLinkName').value, hours: Number($('#pLinkH').value), limit: Number($('#pLinkL').value) });
        if (a === 'unlink') return doAct(b, 'Link zurückziehen? Er funktioniert dann nicht mehr.', 'str_unlink', { id: b.dataset.id });
        if (a === 'mktopic') return doAct(b, 'Thema anlegen?', 'str_topic', { action: 'create', name: $('#pTopic').value });
        if (a === 'topic') { const op = b.dataset.op; if (op === 'rename' && !$('#pTopic').value.trim()) { $('#pTopic').focus(); return toast('Erst den neuen Namen eintragen.', true); }
            return doAct(b, 'Thema ' + ({ rename: 'umbenennen', close: 'schließen', reopen: 'öffnen' })[op] + '?', 'str_topic', { action: op, id: Number(b.dataset.id), name: $('#pTopic').value }); }
    }
    // ---- Rollen & Tickets ----
    const NOROLES = { matrix: 'GhostChat kennt nur Machtstufen: wer sich selbst eine geben könnte, bekäme damit Rechte. Stufen vergibst du unter „Kanäle & Rollen“.', telegram: 'Telegram kennt keine Rollen zum Selbstwählen, nur Admins („Kanäle & Rollen“).' };
    function ticketView(d) {
        const x = d.tickets; if (!x) return h2(title(), loadingP);
        const rows = x.list.map(t => '<tr><td>#' + t.n + '</td><td>' + esc(NAMES[t.platform]) + '<div class="hint">' + esc(t.user || 'Kennung entfernt') + '</div></td><td>' + (t.state === 'open' ? 'offen' : t.state === 'creating' ? 'wird angelegt' : 'geschlossen') + (t.halted ? '<div class="hint">⚠ angehalten: ' + esc(t.halted) + '</div>' : '') + '</td><td>' + esc(dtl(t.last)) + '</td><td>'
            + (t.state === 'open' ? '<button class="btn sm" data-pa="tclose" data-n="' + t.n + '">schließen</button> ' : '') + (t.user ? '<button class="btn sm red" data-pa="tblock" data-u="' + esc(t.platform + ':' + t.user) + '">sperren</button>' : '') + '</td></tr>').join('');
        const set = x.platform === 'matrix'
            ? check('pTkOn', x.on, 'Tickets in diesem Raum anbieten (!ticket)') + '<label class="f"><span>Team (höchstens 9, je Zeile @name:server)</span><textarea id="pTkTeam" rows="4">' + esc(x.team.join('\n')) + '</textarea></label>' + hint('Je Ticket ein privater Raum mit der Person und dem Team. Schließen macht ihn schreibgeschützt; der Bot verlässt ihn nach einem Tag.')
            : check('pTkOn', x.on, 'Diese Gruppe ist das Ticket-Team') + hint('Braucht Forum-Themen, darf nicht öffentlich sein, Bot mit „Themen verwalten“. Personen eröffnen mit /ticket in der Direktnachricht; es gibt nur ein Team. Weitergeleitet wird nur Text; Zeilen mit // bleiben intern.');
        return h2('🎭 Rollen zum Selbstwählen', '<p class="muted">' + esc(NOROLES[x.platform]) + '</p>', 'sz-s') + h2('🎫 Tickets einrichten', set + saveBtn('tsave'), 'sz-m')
            + h2('🚫 Sperrliste', (x.blocked.length ? wide('<table>' + x.blocked.map(u => '<tr><td style="word-break:break-all">' + esc(u) + '</td><td><button class="btn sm" data-pa="tunblock" data-u="' + esc(u) + '">aufheben</button></td></tr>').join('') + '</table>') : '<p class="muted">Niemand.</p>'), 'sz-s')
            + h2('🎫 Tickets', (rows ? wide('<table><tr><th>Nr.</th><th>Person</th><th>Stand</th><th>Letzte Nachricht</th><th></th></tr>' + rows + '</table>') : '<p class="muted">Noch keine.</p>') + hint('Ohne Inhalte. Nach 14 Tagen ohne Nachricht wird geschlossen; 30 Tage später verschwindet der Eintrag.'))
            + (x.rights && x.rights.length ? rightsCard(x) : '');
    }
    function ticketClick(a, b) {
        if (a === 'tsave') { const on = $('#pTkOn').checked; return doAct(b, 'Tickets ' + (on ? 'einschalten' : 'ausschalten') + '?', 'ticket_set', { on, team: $('#pTkTeam') ? $('#pTkTeam').value.split(/\s+/).filter(Boolean) : [] }); }
        if (a === 'tclose') return doAct(b, 'Ticket #' + b.dataset.n + ' schließen?', 'ticket_close', { n: Number(b.dataset.n) });
        if (a === 'tblock') return doAct(b, b.dataset.u + ' für Tickets sperren? Ein offenes Ticket wird geschlossen.', 'ticket_block', { user: b.dataset.u });
        if (a === 'tunblock') return doAct(b, 'Sperre für ' + b.dataset.u + ' aufheben?', 'ticket_block', { user: b.dataset.u, off: true });
    }
    // ---- Emotes und Vorlagen ----
    function emoteView(d) {
        const x = d.emotes; if (!x) return h2(title(), loadingP);
        if (x.platform !== 'matrix') return h2('😀 Emotes', '<p class="muted">' + esc(x.reason) + '</p>');
        const list = x.list.length ? '<div style="display:flex;flex-wrap:wrap;gap:12px">' + x.list.map(e => '<figure style="margin:0;text-align:center;max-width:120px">' + (e.img ? '<img src="' + esc(e.img) + '" alt="" width="48" height="48" style="object-fit:contain">' : '<div class="muted" style="height:48px;line-height:48px">–</div>')
            + '<figcaption style="word-break:break-all">:' + esc(e.code) + ':</figcaption><button class="btn sm red" data-pa="emodel" data-n="' + esc(e.code) + '" aria-label="Emote ' + esc(e.code) + ' entfernen">entfernen</button></figure>').join('') + '</div>' : '<p class="muted">Noch keine.</p>';
        return h2('😀 Emotes dieses Raums', list + hint('Sichtbar in Programmen, die Raum-Emotes kennen (z. B. Cinny, FluffyChat).'), 'sz-l')
            + h2('⬆ Emote hinzufügen', '<label class="f"><span>Kürzel (a–z, 0–9, _ -)</span><input type="text" id="pEmoCode" maxlength="32"></label>' + fileIn('pEmoImg', 'Bild (PNG, WebP oder GIF, höchstens 256 KB)') + saveBtn('emoadd', 'Hinzufügen'), 'sz-s') + rightsCard(x);
    }
    const RUN = { running: 'läuft', undoing: 'wird zurückgenommen', done: 'fertig', error: 'abgebrochen', interrupted: 'durch Neustart unterbrochen', undone: 'zurückgenommen' };
    function templateView(d) {
        const tg = S.plat === 'telegram';
        const where = tg ? (current() ? 'Als Themen in „' + esc(current().title) + '“ anlegen.' : 'Erst eine Gruppe mit Forum-Themen wählen.') : 'Legt einen neuen Space mit privaten Räumen an.';
        const form = '<label class="f"><span>Mitgelieferte Vorlage</span><select id="pTplB"><option value="">– eigene (unten einfügen) –</option>' + (d.builtins || []).map(b => '<option value="' + esc(b.id) + '">' + esc(b.name) + '</option>').join('') + '</select></label>'
            + '<label class="f"><span>Eigene Vorlage (Layout-JSON wie bei Discord)</span><textarea id="pTplJson" rows="5"></textarea></label>'
            + (tg ? '' : '<label class="f"><span>Einladen (höchstens 10, je Zeile @name:server)</span><textarea id="pTplInv" rows="3"></textarea></label>')
            + '<p><button class="btn sm" data-pa="tplprev">Vorschau</button></p><div id="pTplPrev" role="status"></div>';
        const runs = (d.runs || []).filter(r => r.platform === S.plat).map(r => '<tr><td>' + esc(r.name) + '<div class="hint">' + esc(dtl(r.at)) + '</div></td><td>' + esc(RUN[r.status] || r.status) + ' (' + r.done + ' von ' + r.total + ')' + (r.error ? '<div class="hint">⚠ ' + esc(r.error) + '</div>' : '') + (r.report ? '<div class="hint">' + esc(r.report) + '</div>' : '') + '</td><td>'
            + (r.status === 'running' ? '<button class="btn sm" data-pa="tplstop" data-id="' + esc(r.id) + '">anhalten</button>' : r.status !== 'undoing' && r.made ? '<button class="btn sm red" data-pa="tplundo" data-id="' + esc(r.id) + '">rückgängig</button>' : '') + '</td></tr>').join('');
        return h2('🧱 Vorlage anwenden', '<p class="muted">' + where + ' Übertragen werden Text- und Ankündigungskanäle; Rollen, Rechte, Sprachkanäle und Verstecktes nicht. ' + (tg ? 'Der Bot braucht „Themen verwalten“.' : 'Der Server muss dem Bot das Anlegen erlauben.') + '</p>' + form, 'sz-m')
            + h2('Zuletzt angewendet', (runs ? wide('<table>' + runs + '</table>') : '<p class="muted">Noch nichts.</p>') + hint('Rückgängig nimmt nur selbst Angelegtes zurück, das leer ist. Themen werden geschlossen, nie gelöscht. Nach einem Neustart wird nichts fortgesetzt.'), 'sz-m');
    }
    let watching = null;
    /** solange etwas läuft: nur den Fortschritt nachladen, Eingaben bleiben */
    function watch() {
        clearTimeout(watching);
        if (C.tab !== 'layout' || !active() || !S.detail || !(S.detail.runs || []).some(r => r.status === 'running' || r.status === 'undoing')) return;
        watching = setTimeout(() => call('tpl_get').then(r => {
            if (C.tab !== 'layout' || !active()) return;
            const keep = ['pTplB', 'pTplJson', 'pTplInv'].map(i => [i, ($('#' + i) || {}).value]);
            S.detail = r; drawDetail(); for (const [i, v] of keep) if ($('#' + i) && v !== undefined) $('#' + i).value = v; watch();
        }).catch(() => {}), 3000);
    }
    const tplBody = () => ({ builtin: $('#pTplB').value, json: $('#pTplB').value ? '' : $('#pTplJson').value });
    function extraClick(a, b) {
        if (a === 'emoadd') return readFile('pEmoImg', 256 * 1024).then(image => doAct(b, 'Emote hinzufügen?', 'emo_add', { code: $('#pEmoCode').value, image })).catch(fail);
        if (a === 'emodel') return doAct(b, 'Emote :' + b.dataset.n + ': entfernen?', 'emo_del', { code: b.dataset.n });
        if (a === 'tplprev') return call('tpl_preview', tplBody()).then(r => {
            const p = r.preview;
            fill('#pTplPrev', '<h3>' + esc(p.space) + ': ' + p.items.length + ' Teile</h3>' + (p.items.length ? wide('<table>' + p.items.map(i => '<tr><td>' + esc(i.category) + '</td><td>' + esc(i.name) + '</td><td>' + (i.kind === 'announcement' ? 'Ankündigungen' : 'Text') + '</td></tr>').join('') + '</table>') : '')
                + hint(p.skipped + ' Teile sind nicht übertragbar.') + (p.items.length && (S.plat === 'matrix' || current()) ? saveBtn('tplgo', 'Anwenden') : ''));
        }).catch(fail);
        const done = r => { S.detail = r; drawDetail(); watch(); };
        if (a === 'tplgo') {
            if (!confirm(S.plat === 'telegram' ? 'Themen in „' + current().title + '“ anlegen?' : 'Neuen Space mit Räumen anlegen und die genannten Personen einladen?')) return;
            b.disabled = true;
            return call('tpl_apply', Object.assign(tplBody(), { confirm: true, key: S.plat === 'telegram' ? key() : '', invites: ($('#pTplInv') ? $('#pTplInv').value.split(/\s+/).filter(Boolean) : []) })).then(done).catch(fail).finally(() => { b.disabled = false; });
        }
        if (a === 'tplstop') { if (!confirm('Anwenden anhalten? Schon Angelegtes bleibt.')) return; return call('tpl_stop', { id: b.dataset.id, confirm: true }).then(done).catch(fail); }
        if (a === 'tplundo') { if (!confirm('Selbst Angelegtes und Leeres zurücknehmen?')) return; return call('tpl_undo', { id: b.dataset.id, confirm: true }).then(done).catch(fail); }
    }
    function drawDetail() { if (S.detail) put('detail', detail()); }

    function schedTable(list) {
        return list.length ? wide('<table><tr><th>Wann</th><th>Ziele</th><th>Inhalt</th><th></th></tr>' + list.map(x => '<tr><td>' + esc(dtl(x.at)) + (x.repeat !== 'none' ? '<div class="hint">wiederholt: ' + ({ daily: 'täglich', weekly: 'wöchentlich', monthly: 'alle 30 Tage' })[x.repeat] + '</div>' : '') + (x.paused ? '<div class="hint">pausiert</div>' : '') + (x.error ? '<div class="hint">⚠ ' + esc(x.error) + '</div>' : '') + '</td><td>' + x.targets.map(t => esc(t.title)).join(', ') + '</td><td>' + (x.kind === 'poll' ? 'Umfrage: ' : '') + esc(x.text) + '</td><td>'
            + [['now', 'jetzt'], ['toggle', x.paused ? 'fortsetzen' : 'pausieren'], ['delete', 'löschen']].map(([o, l]) => '<button class="btn sm" data-pa="sched" data-id="' + esc(x.id) + '" data-op="' + o + '">' + l + '</button>').join(' ') + '</td></tr>').join('') + '</table>') : '<p class="muted">Nichts geplant.</p>';
    }

    /** Inhalte nachladen (nach jedem Zeichnen) */
    function load() {
        preview();
        if (!S.data) return refresh();
        if (C.tab === 'sched') return call('sched').then(r => fill('#pSched', schedTable(r.sched))).catch(fail);
        if (C.tab === 'layout') { const p = S.plat; return call('tpl_get').then(r => { if (p !== S.plat || C.tab !== 'layout') return; S.detail = r; drawDetail(); watch(); }).catch(e => put('detail', h2(title(), errHtml(e)))); }
        if ($('#pane [data-slot="detail"]') && current()) { const k = key(); return call(({ members: 'members', mod: 'mod_info', automod: 'mod_info', sevents: 'events', levels: 'levels', leader: 'levels', events: 'giveaways', extras: 'extras', devfeed: 'devfeed', chans: 'str_get', roles: 'ticket_get', emojis: 'emo_get' })[C.tab] || 'room', { key: k }).then(r => { if (k !== key()) return; S.detail = r; drawDetail(); }).catch(e => put('detail', h2(title(), errHtml(e)))); }
    }
    let loading = null;
    function refresh() {
        if (loading) return loading;
        const g = C.gid;
        loading = Promise.all([call('home'), loadCh().catch(() => null)]).then(([d]) => { S.data = d; S.err = ''; }).catch(e => { S.err = e.message; S.data = null; })
            .then(() => { loading = null; if (C.gid !== g || !C.G || !C.G.home) return; if (active()) { if (S.data) render(); } else if (C.tab === 'overview') put('start', start()); });
        return loading;
    }
    /** Discord-Übersicht: gemeinsame Startansicht */
    function overview() { put('start', start()); refresh(); }
    const reload = () => { S.data = null; return refresh(); };

    document.addEventListener('click', e => {
        const b = e.target.closest && e.target.closest('[data-pa]');
        if (!b || !C.G || !C.G.home) return;
        const a = b.dataset.pa;
        if (a === 'plat') { S.plat = b.dataset.p; S.detail = null; return render(); }
        if (a === 'open') { S.plat = b.dataset.k.split(':')[0]; S.room[S.plat] = b.dataset.k; C.tab = 'overview'; return render(); }
        if (a === 'many') { if (!$('#pCompose')) b.closest('.card').insertAdjacentHTML('afterend', compose(false, [])); return preview(); }
        if (a === 'send') return send(b);
        if (a === 'sched') { if (b.dataset.op === 'delete' && !confirm('Geplante Nachricht löschen?')) return; b.disabled = true; return call('sched_do', { id: b.dataset.id, act: b.dataset.op }).then(load).catch(fail).finally(() => { b.disabled = false; }); }
        if (a === 'leave') { const r = current(), purge = !!($('#pPurge') && $('#pPurge').checked); if (!r || !confirm('Den Bot wirklich aus „' + r.title + '“ entfernen? ' + (purge ? 'Eigene Befehle und Einstellungen dieses Raums werden sofort gelöscht.' : 'Eigene Befehle und Einstellungen bleiben 30 Tage gespeichert.'))) return; return call('leave', { key: r.key, confirm: true, purge }).then(() => { toast('✅ Verlassen'); S.room[S.plat] = ''; S.detail = null; return reload(); }).catch(fail); }
        if (['strset', 'newroom', 'role', 'tgadmin', 'mklink', 'unlink', 'mktopic', 'topic'].includes(a)) return chanClick(a, b);
        if (['tsave', 'tclose', 'tblock', 'tunblock'].includes(a)) return ticketClick(a, b);
        if (['emoadd', 'emodel', 'tplprev', 'tplgo', 'tplstop', 'tplundo'].includes(a)) return extraClick(a, b);
        const done = r => { Object.assign(S.detail, r); toast('✅ Gespeichert'); drawDetail(); };
        if (a === 'cmdsave') return call('cmd_set', { key: key(), name: $('#pCmdName').value, text: $('#pCmdText').value }).then(done).catch(fail);
        if (a === 'cmdedit') { $('#pCmdName').value = b.dataset.n; $('#pCmdText').value = S.detail.cmds[b.dataset.n]; return $('#pCmdText').focus(); }
        if (a === 'cmddel') { if (!confirm('Befehl ' + b.dataset.n + ' löschen?')) return; return call('cmd_set', { key: key(), name: b.dataset.n, remove: true }).then(done).catch(fail); }
        if (a === 'welsave') return call('welcome_set', { key: key(), on: $('#pWelOn').checked, text: $('#pWelText').value, rules: $('#pRules').value }).then(done).catch(fail);
        if (a === 'mod') { const op = b.dataset.op;
            if ((op === 'kick' || op === 'ban') && !confirm((op === 'ban' ? 'Wirklich bannen?' : 'Wirklich aus dem Raum entfernen?') + ' ' + (b.dataset.n ? '„' + b.dataset.n.replace(/\p{C}/gu, '') + '“ ' : '') + '(' + b.dataset.u + ')')) return;
            return call('mod_do', { key: key(), action: op, user: b.dataset.u, reason: ($('#pReason') || {}).value || '', minutes: ($('#pMin') || {}).value || 0, confirm: true }).then(r => { toast('✅ ' + r.msg); load(); }).catch(fail); }
        const send = (op, body) => { b.disabled = true; return call(op, Object.assign({ key: key() }, body)).then(done).catch(fail).finally(() => { b.disabled = false; }); };
        if (a === 'evsave') return send('events_set', { remind: $('#pEvRemind').checked, cancel: $('#pEvCancel').checked, minutes: Number($('#pEvMin').value) }).then(load);
        if (a === 'lvsave') return send('levels_set', { on: $('#pLvOn').checked, announce: $('#pLvSay').checked });
        if (a === 'xpreset') { if (!confirm(b.dataset.u ? 'Punkte von „' + b.dataset.n + '“ löschen?' : 'Wirklich alle Punkte dieses Raums löschen?')) return; return send('xp_reset', { user: b.dataset.u || '', confirm: true }); }
        if (a === 'gwstart') return send('gw_start', { prize: $('#pGwPrize').value, winners: Number($('#pGwWin').value), minutes: Number($('#pGwMin').value) });
        if (a === 'gwend' || a === 'gwredraw') return send(a === 'gwend' ? 'gw_end' : 'gw_redraw', { id: b.dataset.id });
        if (a === 'gwdel') { if (!confirm('Gewinnspiel samt Teilnehmerliste löschen?')) return; return send('gw_delete', { id: b.dataset.id }); }
        if (a === 'exsave') return send('extras_set', { fun: $('#pFun').checked, suggest: $('#pSg').checked });
        if (a === 'sg') { if (b.dataset.op === 'delete' && !confirm('Vorschlag löschen?')) return; return send('sg_do', { id: b.dataset.id, what: b.dataset.op }); }
        if (a === 'devsave') return send('devfeed_set', { repos: [...document.querySelectorAll('[data-repo]')].map(i => i.value.trim()).filter(Boolean) });
        if (a === 'amsave') { const lines = id => $(id).value.split('\n').map(x => x.trim()).filter(Boolean); return call('automod_set', { key: key(), on: $('#pAmOn').checked, words: lines('#pAmWords'), links: $('#pAmLinks').checked, domains: lines('#pAmDom'), flood: $('#pAmFlood').checked, action: $('#pAmAct').value, mute: Number($('#pAmMute').value) }).then(done).catch(fail); }
        if (a === 'autosave') return call('auto_set', { key: key(), release: $('#pRel').checked, events: $('#pEv').checked, status: $('#pStat').checked, rss: [...document.querySelectorAll('[data-rss]')].map(i => i.value.trim()).filter(Boolean) }).then(done).catch(fail);
    });
    document.addEventListener('change', e => {
        if (!C.G || !C.G.home) return;
        if (e.target.id === 'pRoom') { S.room[S.plat] = e.target.value; S.detail = null; return render(); }
        const n = e.target.dataset && e.target.dataset.info;
        if (n) call('info_set', { key: key(), name: n, off: !e.target.checked }).then(r => { Object.assign(S.detail, r); toast('✅ Gespeichert'); }).catch(er => { e.target.checked = !e.target.checked; fail(er); });
    });
    document.addEventListener('input', e => { if (e.target.id === 'pText') preview(); });

    return { active, switcher, pane, load, overview, reset() { Object.assign(S, { plat: 'discord', room: { matrix: '', telegram: '' }, data: null, detail: null, err: '' }); } };
})();
