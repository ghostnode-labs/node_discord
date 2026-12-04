# Clean-Room-Spezifikation: Feeds, Benachrichtigungen (Alerts) und Grundfunktionen

Quelle: ausschließlich öffentliche Seiten und Suchtreffer der Lawliet-Webseite (lawlietbot.xyz: Startseite, Befehlsseite, FAQ, Premium).
Nicht genutzt: Quellcode, Repositories, Befehlstexte 1:1. Zusammenfassung in eigenen Worten.

**Wichtige Lücke (unsicher):** Die Webseiten-Abfrage lieferte für Startseite, Befehlsseite und FAQ **leeren Text** (vermutlich per JavaScript
gerendert). Belegt sind nur Ausschnitte aus Suchtreffern. Die vollständige Befehlsliste muss vor dem Bauen nachgeholt werden
(Browser-Ansicht der Webseite durch die Besitzerin oder ein Lauf mit Browser-Werkzeug). Bis dahin ist die Liste unten **unvollständig**.

Spalte „bei uns“: `vorhanden` = gleichwertige Funktion existiert (Befehl aus `bestand.md`), `teilweise` = nur Teil davon, `fehlt` = nicht vorhanden.

## 1. Benachrichtigungen (Alerts) und Feeds

Bereich: Der Bot postet automatisch neue Inhalte in einen Kanal, zum Beispiel Nachrichten-Feeds, Video-/Streamstatus oder Community-Beiträge.

| Lawliet-Funktion (eigene Worte) | Zweck | Optionen / Grenzen laut öffentlicher Seite | bei uns |
|---|---|---|---|
| Alert einrichten (Menü im Kanal) | Pro Kanal einen Alert wählen und im Menü konfigurieren | Menü-geführt; Kanal-Schreib-/Einbettungsrechte nötig | teilweise (Auto-Posts im Dashboard, Tab `autoposts`; kein Chat-Menü) |
| Automatische Beiträge: Anime-News, Crunchyroll-Releases, Reddit-Beiträge, Twitch-Status | Neues aus Quellen in den Kanal | Quellen-Liste auf der Seite genannt; Details unbekannt | teilweise (RSS-Auto-Posts vorhanden; keine Spezial-Quellen) |
| Reddit-Alert (eigener Befehl) | Beiträge eines Subreddits posten | Laut Seite **nur Premium** (Pro/Pro+) | fehlt (RSS-Umweg über die bestehenden RSS-Auto-Posts möglich, `unsicher`, ob das Reddit-Feed-Format trägt) |
| Twitch-Status-Alert | Meldung, wenn ein Kanal live geht | Auf Startseite erwähnt; Details unbekannt | fehlt |
| YouTube-Alert | Neue Videos/Livestreams | keine Details gefunden | fehlt |
| Alert-Texte anpassen | Eigener Text je Alert | **Premium** | teilweise (Auto-Post-Name/Notiz; kein eigener Text je Alert) |
| Limits je Server/Kanal | Anzahl Alerts begrenzt | Free-Grenzen; Premium hebt sie an, verkürzt Mindestintervall | teilweise (Intervall min. 30 min, max. Feeds je Lauf 3; keine Premium-Stufen) |

## 2. Grundfunktionen (mit Bezug zu Lawliet-Themen)

| Lawliet-Funktion | Zweck | bei uns |
|---|---|---|
| Hilfe-Menü (alle Befehle mit Beispielen) | Übersicht im Bot | teilweise (`/hilfe` listet Befehle ohne Beispiele) |
| Moderation (Verwarnen, Stummschalten, Kick, Bann, Löschen) | Mitglieder moderieren | vorhanden (`/warn`, `/timeout`, `/kick`, `/ban`, `/unban`, `/loeschen`) |
| Gewinnspiele | Verlosung mit Teilnahme-Knopf | vorhanden (`/giveaway`) |
| Reaction-Rollen | Rolle per Klick | vorhanden (`/rollenmenue`, Rollen-Knöpfe) |
| Begrüßung | Nachricht bei Eintritt | vorhanden (`/einstellungen willkommen`) |
| Anime-Rollenspiel-Befehle (Umfang unbekannt, laut Startseite erwähnt) | Unterhaltung über Aktionen zwischen Nutzern | fehlt (`unsicher`, Umfang nicht gesehen) |
| Würfeln, Glücksspruch, Zitat, „Ship“, „Sag“ | Unterhaltung | teilweise (`/wuerfel`, `/muenze`, `/8ball`, `/auswahl`, `/zufall` vorhanden; Glücksspruch, Zitat, Ship, „Sag“ fehlen) |
| Zufalls-Themen / Themen-Alerts (Name laut Suche: Topic, NSFW-Topic) | Regelmäßige Gesprächsanregung | fehlt (NSFW-Teil: siehe Abschnitt 3) |
| Wirtschafts-/Auto-Befehle (Premium: Auto-Arbeit, Auto-Verkauf, Auto-Einsammeln) | Spiel-Automatisierung in Lawliet-eigenem Spiel | fehlt, **bewusst nicht übernehmen** (kein Bezug zu unseren Zielen; Entscheidung der Besitzerin offen) |
| Premium-Stufen | Mehr Limits und Anpassungen | fehlt (bewusst nicht; Entscheidung offen) |

## 3. 🔞 ***

Details zu Inhalten mit 18+ folgen in einer separaten, eingeschränkten Spezifikation (`CHANGELOG-NSFW.md` / eigener Lauf). Hier keine Inhalte.

## 4. Priorisierte Liste (fehlt / teilweise, Social-API zuerst)

1. **Reddit-Feed** (Social-API, SFW): Beiträge eines Subreddits als Auto-Post. Bei uns teilweise (RSS). Wichtig: Quelle über die GhostNode Social API, nicht direkt; Kein Befehl-Umbau nötig, Auto-Post-Art erweitern.
2. **Twitch-Live-Status** (fehlt): Meldung bei Livegang über Social-API.
3. **YouTube-Neu-Video/Livestream** (fehlt): Social-API.
4. **Alert-eigener Text und Limits je Alert** (teilweise): Textvorlage je Auto-Post mit Platzhaltern (`{titel}`, `{link}`), Obergrenze je Server.
5. **Hilfe mit Beispielen** (teilweise): `/hilfe` um Kurzbeispiel je Befehl ergänzen.
6. **Unterhaltung**: Glücksspruch, Zitat, „Ship“, „Sag“ (fehlt, geringe Priorität, eigene Texte nötig).
7. **Anime-/Serien-News** (teilweise, RSS-Quellen vorhanden): nur als Auto-Post-Vorlage, keine eigenen Quellen-Scraper.

## 5. Zählung

- Zeilen in Abschnitt 1 und 2 (ohne NSFW-Verweis): 17 · `vorhanden`: 4 · `teilweise`: 6 · `fehlt`: 7 (davon 2 bewusst offen: Premium-Stufen, Wirtschafts-Befehle)
- Zählung **unvollständig** (Befehlsliste der Webseite nicht lesbar): Befehlsliste der Webseite nicht lesbar.
