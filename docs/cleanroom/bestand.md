# Bestand des GhostNode-Bots – Prüfliste („nichts darf entfallen“)

Stand: Bot 2.10.0 (`package.json`), Branch `work/cleanroom-spec`. Quelle: nur unser eigener Code in diesem Repository.
Diese Liste ist der Bestandsschutz nach `docs/plan-cleanroom-lawliet.md`: jeder Punkt muss nach dem Umbau noch vorhanden und funktionsfähig sein
(Befehl, Name und bestehende Einstellungen bleiben; Verbesserungen sind erlaubt, Ersetzen nicht).

Legende: „Dashboard“ = Bot-Dashboard (`dashboard.js` + `dashboard.html`). „Aktion“ = Dashboard-Aktion (Schlüssel, die die Oberfläche sendet).
`unsicher` = im Code nicht eindeutig nachvollzogen, bitte vor dem Umbau prüfen.

## 1. Slash-Befehle

Zählung: **49** feste Slash-Befehle (ohne Befehle, die je Server dazukommen).
Dazu: eigene Befehle je Server über `/befehl` (dynamisch, werden per `store` gespeichert) und Nachrichten-Befehle `!name` (Kern von `features.js`).

### `bot.js` (6)

| Befehl | Optionen | Zweck | Datei |
|---|---|---|---|
| `/status` | – | Status VRC Nexus, Website, HypeRate-Weiterleitung | bot.js |
| `/release` | – | Neueste VRC-Nexus-Version mit Download | bot.js |
| `/poster` | `name` (Pflicht, max. 64) | Aktuelles Bild eines VRChat-Posters (Slug) | bot.js |
| `/marktplatz` | `suche` (optional, max. 60) | Plugins aus dem VRC-Nexus-Marktplatz | bot.js |
| `/puls` | `id` (Pflicht, max. 40) | Live-Puls über HypeRate (Device-ID) | bot.js |
| `/hilfe` | – | Übersicht der Befehle (ohne 🔞) | bot.js |

### `features.js` (18)

| Befehl | Optionen | Zweck | Berechtigung |
|---|---|---|---|
| `/rang` | `nutzer` | Level und XP | – |
| `/rangliste` | – | Aktivste Mitglieder | – |
| `/warn` | `nutzer`*, `grund`* (max. 300) | Mitglied verwarnen | Moderieren |
| `/verwarnungen` | `nutzer`*, `loeschen` (bool) | Verwarnungen anzeigen / löschen | Moderieren |
| `/timeout` | `nutzer`*, `minuten`* (1–40320), `grund` | Stummschalten | Moderieren |
| `/kick` | `nutzer`*, `grund` | Entfernen | Kick |
| `/ban` | `nutzer`*, `grund`, `tage` (0–7 Nachrichten löschen) | Bannen | Bann |
| `/unban` | `id`* (max. 22) | Bann aufheben | Bann |
| `/loeschen` | `anzahl`* (2–100), `nutzer` | Letzte Nachrichten löschen | Nachrichten verwalten |
| `/rollenmenue` | `titel`*, `rolle1`–`rolle5` | Knopf-Panel zum Selbst-Vergeben von Rollen | Rollen verwalten |
| `/umfrage` | `frage`*, `optionen` (`;`-getrennt, 2–10), `stunden` (1–768), `mehrfach` | Umfrage mit Knöpfen oder Discord-Umfrage | – |
| `/giveaway` | `preis`*, `minuten`* (1–43200), `gewinner` (1–20) | Gewinnspiel mit Teilnahme-Knopf | Server verwalten |
| `/befehl` | Unterbefehle `hinzufuegen`, `entfernen`, `liste` | Eigene `!`-Befehle verwalten | Server verwalten |
| `/geburtstag` | `datum` (TT.MM, leer = entfernen) | Geburtstag eintragen | – |
| `/ticket-panel` | – | Knopf „Ticket öffnen“ in diesen Kanal | Kanäle verwalten |
| `/wuerfel` | `seiten` (2–1000), `anzahl` (1–20) | Würfeln | – |
| `/muenze` | – | Kopf oder Zahl | – |
| `/einstellungen` | Unterbefehle `anzeigen`, `willkommen`, `abschied`, `autorolle`, `levels`, `belohnung`, `modlog`, `logs`, `automod`, `geburtstage`, `tickets` | Bot einrichten (Kurzform des Dashboards) | Server verwalten |

`*` = Pflichtoption.

### `extras.js` (7)

| Befehl | Optionen | Zweck | Datei |
|---|---|---|---|
| `/info` | Unterbefehle `server`, `nutzer` (optional Mitglied) | Infos über Server bzw. Mitglied | extras.js |
| `/avatar` | `nutzer` | Profilbild groß | extras.js |
| `/erinnerung` | Unterbefehle `neu` (`in`*, `text`*), `liste` | Erinnerungen setzen/anzeigen | extras.js |
| `/vorschlag` | `text`* (max. 1000) | Vorschlag mit Abstimmung (👍/👎, Annehmen/Ablehnen) | extras.js |
| `/8ball` | `frage`* (max. 200) | Magische Kugel | extras.js |
| `/auswahl` | `optionen`* (Komma-Liste, max. 400) | Bot wählt eine Option | extras.js |
| `/zufall` | `von`, `bis` | Zufallszahl (Standard 1–100) | extras.js |

### `clubs.js` (1)

| Befehl | Unterbefehle / Optionen | Zweck |
|---|---|---|
| `/club` | `verbinden` (`club`*, `kanal`*, `rolle`, `erinnerung` in Minuten), `trennen` (`club`*), `liste`, `jetzt` | VRC-Nexus-Club mit Kanal verbinden; Events & Erinnerungen (Berechtigung Server verwalten) |

### `music.js` (2)

| Befehl | Optionen / Unterbefehle | Zweck |
|---|---|---|
| `/play` | `suche`* (max. 300), `vorne` (bool) | Musik spielen (Titel, Suche oder Link) |
| `/musik` | `jetzt`, `warteschlange` (`seite`), `pause`, `skip` (`bis`), `stopp`, `lautstaerke` (1–150), `wiederholen` (aus/Titel/Warteschlange), `mischen`, `entfernen` (`platz`), `springen` (`zeit`), `effekt` (`name`), `verlassen` | Musik steuern (DJ-Rechte je nach Einstellung) |

### `website.js` (9)

| Befehl | Optionen | Zweck |
|---|---|---|
| `/countdown` | – | Nächste Countdowns (Webseite) |
| `/termine` | `anzahl` (1–10) | Nächste Termine aus dem Webseiten-Kalender |
| `/online` | – | Freigegebene VRChat-Freunde im Spiel |
| `/wo` | `name`* (max. 64) | Wo ist ein freigegebener Freund |
| `/rechne` | `ausdruck`* (max. 200) | Taschenrechner |
| `/wetter` | `ort`* (max. 80) | Wetter und Vorhersage |
| `/waehrung` | `betrag`*, `von`*, `nach`* | Währungsumrechnung (EZB-Tageskurs) |
| `/bild` | `tags` (Autocomplete), `quelle` (nur jugendfreie Quellen) | Zufallsbild, jugendfrei |
| `/nsfw` | `tags`, `quelle`, `inhalt` (beides/fragwürdig/explizit) | 🔞 Zufallsbild (nur altersbeschränkte Kanäle) – Details in `CHANGELOG-NSFW.md` |

### `adult.js` (5) – 🔞

| Befehl | Optionen | Zweck |
|---|---|---|
| `/verifizieren` | – | 18+-Rolle über verifiziertes Konto holen (ephemeral) |
| `/ampel` | `farbe`* (grün/gelb/rot/aus) | 🔞 Ampel setzen |
| `/safeword` | `hinweis` (max. 300) | Sofort-Pause, Team wird still benachrichtigt |
| `/grenzen` | `anzeigen` (`nutzer`, `oeffentlich`), `setzen` (`text`*, max. 1000), `loeschen` | 🔞 Grenzen-Karte |
| `/18plus-ping` | `rolle`* | 🔞 Ping-Rolle für 18+-Ankündigungen an/aus |

### `checkin.js` (1)

| Befehl | Zweck |
|---|---|
| `/checkin` | Check-in-Formular für ein Event (Team meldet sich per Knopf; Rest im Dashboard) |

## 2. Dashboard

Navigation (Tabs, `dashboard.html` / `TABS`): Übersicht · Nachrichten (`msgs`) · Geplant (`sched`) · Mitglieder (`members`) · Kanäle & Rollen (`chans`) · Events & Kalender (`sevents`) · Emojis (`emojis`) · Moderation (`mod`) · AutoMod (`automod`) · Willkommen (`welcome`) · Levels (`levels`) · Rangliste (`leader`) · Rollen & Tickets (`roles`) · Befehle (`cmds`) · Website-Befehle (`wbot`) · Auto-Posts (`autoposts`) · Giveaways & Umfragen (`events`) · Extras (`extras`) · Musik (`music`) · Check-ins (`checkin`) · Sonstiges (`misc`) · 18+ (`adult`) · Einladungen/Links (`invites`, `unsicher` ob eigener Tab oder Teil von `chans`).

Die Tabs `rechne`/`waehrung` in `dashboard.html` sind Schalter für die Website-Befehle (`unsicher`, ob eigener Tab).

### 2a. Einstellungen (`applyCfg` in `dashboard.js`, Schlüssel der Konfiguration)

| Bereich | Schlüssel |
|---|---|
| Kanäle | `welcome_channel`, `goodbye_channel`, `level_channel`, `modlog_channel`, `log_channel`, `birthday_channel`, `ticket_channel` |
| Begrüßung/Abschied | `welcome_text` (max. 1000), `welcome_embed`, `welcome_color` (#rrggbb), `goodbye_text` (max. 1000) |
| Levels | `levels`, `level_text` (max. 500), `xp_min` (1–100), `xp_max` (1–200), `xp_cooldown` (0–3600 s), `xp_ignore_channels` (max. 50), `level_rewards` (Level 1–500 → Rolle, max. 50) |
| Rollen | `autoroles` (max. 10, mit Rollen-Schutz), `ticket_roles` (max. 10) |
| AutoMod | `automod.words`, `automod.invites`, `automod.links`, `automod.caps`, `automod.spam` (≥ 6 Nachrichten in 5 s), `automod.timeout_min`, `automod.exempt_roles` |
| Sonstige Bereiche | Geburtstage, Giveaways, Umfragen, Musik, Extras (Starboard, Temp-Sprachkanäle, Vorschläge), Check-ins, Website-Befehle, Auto-Posts, 18+ – je eigener Tab, Aktionen unten |

Weitere Schlüssel (AutoMod-Details, Starboard-Kanal, Temp-Kanal-Kategorie u. a.) stehen in den jeweiligen `cfg`-Objekten; vollständige Liste `unsicher` – beim Umbau aus `features.js`/`extras.js`/`music.js` ergänzen.

### 2b. Dashboard-Aktionen (Server-Verwaltung, `server.js`)

| Gruppe | Aktionen |
|---|---|
| Nachrichten | `log`, `info`, `channels`, `messages`, `send`, `msg_edit`, `msg_delete`, `msg_pin`, `msg_react`, `poll_end`, `purge` |
| Threads & Webhooks | `thread_create`, `threads`, `thread_edit`, `webhooks`, `webhook_create`, `webhook_delete`, `send_webhook` (Persona-Nachrichten) |
| Kanäle & Rollen | `channel_create`, `channel_edit`, `channel_delete`, `roles`, `role_save`, `role_delete` |
| Einladungen | `invites`, `invite_create`, `invite_delete` |
| Mitglieder | `members`, `member_kick`, `member_ban`, `member_unban`, `member_timeout`, `member_nick`, `member_role`, `bans`, `audit` |
| Emojis & Sticker | `emojis`, `emoji_upload`, `emoji_rename`, `emoji_delete`, `sticker_delete` |
| Discord-AutoMod | `automod_rules`, `automod_create`, `automod_toggle`, `automod_delete` |
| Events & Kalender | `events`, `event_create`, `event_delete`, `event_to_calendar`, `countdowns` |
| Geplante Nachrichten | `scheduled`, `schedule_save`, `schedule_do` |

Jede Aktion prüft die Rechte des angemeldeten Nutzers (`need`, `needCh`, Rollen-Hierarchie).

### 2c. Dashboard-Aktionen der Module

| Modul | Aktionen |
|---|---|
| `dashboard.js` (Grundrouten) | `cfg`, `cmd`, `warns`, `xp`, `music`, `music_cfg`, `extras`, `test` (Probe-Nachricht) |
| `website.js` | `wsite`, `wsite_cfg`, `wcmd_save`, `wcmd_delete`, `wcmd_test`, `panels`, `panel_save`, `panel_delete`, `autoposts`, `autopost_save`, `autopost_do`, `_test` |
| `adult.js` | `adult_get`, `adult_save`, `adult_panic`, `adult_purge`, `adult_event` |
| `checkin.js` | `ck_state`, `ck_create`, `ck_edit`, `ck_close`, `ck_remind`, `ck_delete`, `ck_detail`, `ck_export` (CSV), `ck_tpl_save`, `ck_tpl_delete`, `ck_cfg` |
| `music.js` (Steuerung aus dem Dashboard) | `dashPlay`, `dashControl` (wie die Knöpfe im Kanal) |

## 3. Automatische Abläufe (Timer und Ereignisse)

### 3a. Zeitgesteuert (`bot.js`, Intervalle)

| Ablauf | Intervall | Datei | Was passiert |
|---|---|---|---|
| Release-Prüfung | 15 s nach Start, dann alle 10 min | bot.js `checkRelease` | Neue VRC-Nexus-Version (GitHub-Release) in den Kanal `RELEASE_CHANNEL_ID` posten (`🎉 Neue VRC-Nexus-Version!`) |
| Zeitsteuerung | 30 s | features.js `tick` | Giveaways beenden (Gewinner ziehen, Nachricht aktualisieren), alte Giveaways aufräumen |
| Erinnerungen | 20 s | extras.js `tick` | Fällige Erinnerungen im Kanal, bei weg gefallenem Kanal per DM |
| Club-Abgleich | 60 s (nah am Start schneller) | clubs.js `tick` | VRC-Nexus-Events holen, Posts/Erinnerungen/Absagen |
| Check-in-Zeitplan | 30 s | checkin.js `tick` | Check-ins zur Schließzeit schließen, alte aufräumen |
| Geplante Nachrichten | 30 s | server.js `tick` | Geplante Nachrichten senden (Ack an Webseite über `scheduled_ack`) |
| Auto-Posts | 60 s | website.js `runAutoposts` | RSS-Feeds (neue Einträge, max. 3 je Lauf) und Bild-Auto-Posts; Intervall je Eintrag (min. 30 min) |
| 18+-Prüfung | 60 s (Neuprüfung alle `RECHECK_MS`) | adult.js `tick` | Verifizierung prüfen, 18+-Rollen entziehen bei Not-Aus/abgelaufen, Safe-Einträge aufräumen |
| Keep-alive | 60 s (nur wenn `selfUrl` gesetzt) | bot.js | HTTP-Selbstaufruf gegen Schlafmodus (Hosting) |
| Gateway-Heartbeat | laut Discord | bot.js `Gateway` | Heartbeat, Resume, Neuverbindung |
| Temp-Kanäle | ereignisgesteuert | extras.js `onVoiceState` | leere Temp-Sprachkanäle löschen |
| Musik-Timer | ereignisgesteuert | music.js | Alleinbleiben-Pause, Leerlauf-Stopp (`IDLE_MS`, `ALONE_MS`), Lavalink-Neuverbindung |
| Ticket-Archivierung | 1,5 s nach Schließen | features.js | Ticket-Thread archivieren und sperren |

### 3b. Ereignisgesteuert (Gateway-Ereignisse)

| Ereignis | Datei | Funktion |
|---|---|---|
| Nachricht (neu) | features.js `onMessage`, `giveXp`, `automod` | XP/Levels, AutoMod, `!`-Befehle, Level-Up-Nachricht |
| Mitglied beigetreten | features.js `onMemberAdd` | Willkommen (Text/Embed), Autorollen, Protokoll |
| Mitglied verlassen | features.js `onMemberRemove` | Abschied (Text), Protokoll |
| Nachricht gelöscht / bearbeitet | features.js `onMessageDelete`, `onMessageUpdate` | Logs-Kanal |
| Moderation | features.js (Mod-Log `modlog`) | Protokoll-Einträge für Verwarnungen, Timeouts, Kicks, Banns, Löschungen |
| Reaktion | extras.js `onReaction` | Starboard (⭐-Ehrenkanal) |
| Sprachkanal-Wechsel | extras.js `onVoiceState` | Eigene Sprachkanäle („➕ Kanal erstellen“) |
| Knopf/Menü (Komponenten) | features.js `onComponent` (`gn:gw`, `gn:poll:`, `gn:role:`, `gn:ticket`, `gn:ticket:close`), extras.js (`gx:sg:*`, `gx:rm:`), music.js (`mu:*`), website.js (`rp:`), adult.js (`ad:rsvp:`), checkin.js (`ck:*`) | Giveaway-Teilnahme, Umfragen, Rollen-Knöpfe, Tickets, Vorschläge, Musik-Knöpfe, Rollen-Panels, RSVP, Check-in-Knöpfe |
| Modal | checkin.js `onModal` | Check-in-Formular |
| Autovervollständigung | website.js `autocomplete` (`/bild`, `/nsfw`) | Tags |
| Eigener Befehl | website.js `custom`, `features.js` `befehl` | Eigene Slash-Befehle je Server (`/`-Befehl aus Dashboard) |
| Mitglieder-Geburtstage | features.js `geburtstag` + Zeitsteuerung | Geburtstagsgrüße im Geburtstags-Kanal (`unsicher`: genaue Auslösezeit) |

## 4. Webseite ↔ Bot (`siteapi.js`, `website.js` `siteHandle`)

### 4a. Webseite → Bot (eingehend, `POST /siteapi`, `siteHandle`)

| Aktion | Zweck | Datei |
|---|---|---|
| `status` | Standard-Server, Standard-Kanal, Import-Stand, Version | website.js |
| `guild_info` | Server-Name, Icon, Mitglieder, Online, Boosts, nächstes Event | website.js |
| `channels` | Text- und Ankündigungskanäle des Servers | website.js |
| `send` | Nachricht in einen Kanal senden (18+ nur mit `adult.check`) | website.js |
| `import` | Übernahme der Einstellungen aus dem früheren Website-Bot (einmalig, idempotent) | website.js `importSite` |
| `nsfw_off` | 18+-Not-Aus: Rollen entziehen, Auto-Posts anhalten | website.js + adult.js `sitePanic` |

Prüfung: HMAC-SHA256 mit eigenem Schlüssel („siteapi-v1“), Zeitstempel ±120 s, Einmal-Nummer.

### 4b. Bot → Webseite (ausgehend, `siteapi.js` `call`, botapi.php)

| Aktion | Aufrufer | Zweck |
|---|---|---|
| `nsfw_state` | adult.js `siteState` | Stand der 18+-Schaltung der Webseite |
| `nsfw_check` | adult.js `check` | Live-Prüfung 18+ (Schalter + Verifizierung) |
| `verified` | adult.js `verified` (`unsicher`: Aktionsname im Code nicht eindeutig) | Verified-18+-Status eines Kontos |
| `scheduled_list` | server.js `tick` | Geplante Nachrichten von der Webseite abholen |
| `scheduled_ack` | server.js | Rückmeldung nach dem Senden |
| `calendar` | server.js (Events) | Kalender der Webseite lesen |
| `calendar_add` | server.js `event_to_calendar` | Discord-Event in den Webseiten-Kalender |
| `countdowns` | server.js | Countdowns für die Webseite |
| `svc_countdowns` | website.js `/countdown` | Countdown-Liste |
| `svc_calendar` | website.js `/termine` | Termine |
| `svc_online` | website.js `/online`, `/wo` | Freigegebene VRChat-Freunde |
| `img_random` | website.js (`/bild`, `/nsfw`, Auto-Posts) | Zufallsbild inkl. Payload (Filter und Schlüssel liegen auf der Webseite) |
| `img_tags` | website.js (Autocomplete) | Tag-Vorschläge |

Hinweis: Die Verbindung ist optional (`BOT_SSO_SECRET` mind. 32 Zeichen); ohne sie sagen die Befehle, dass die Webseite nicht eingerichtet ist.

Externe Dienste ohne Webseiten-Schnittstelle (für die Vollständigkeit): Wetter (Open-Meteo-artig, `website.js` `/wetter`, `unsicher`: genauer Anbieter), EZB-Kurse (`/waehrung`), Lavalink + yt-dlp (`music.js`), HypeRate-Relay (`/puls`), VRC-Nexus-Marktplatz und Poster (`/marktplatz`, `/poster`), GitHub-Release (`/release`, Release-Prüfung), Discord-API.

## 5. Zählung

- Feste Slash-Befehle: **49** (bot 6 · features 18 · extras 7 · clubs 1 · music 2 · website 9 · adult 5 · checkin 1)
- Dazu dynamisch: eigene Befehle je Server (`/befehl`) und `!`-Befehle
- Dashboard-Aktionen Server: 53 · Grundrouten 8 · website 12 · adult 5 · checkin 11 · music 2
- Zeitgesteuerte Abläufe: 7 `setInterval`-Jobs + Gateway/Release-Prüfung
- Webseiten-Aktionen: 6 eingehend, 13 ausgehend
