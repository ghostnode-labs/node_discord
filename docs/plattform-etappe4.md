# Bauplan: GhostChat und Telegram, Etappe 4 (Version 2.26.0)

Interner Plan auf dem Backup-Zweig; vor dem Release entfernen. Ein erster Bau ging mit dem Container verloren; dieser Plan enthält
schon alle Punkte aus den damaligen Prüfungen. Nach jedem Teil committen – der Lead pusht den Backup-Zweig sofort.

## Grundregeln
- Nur Heim-Server (`HOME_GUILD_ID`) + `OWNER_ID` + CSRF; ohne `HOME_GUILD_ID` exakt wie 2.25.1. Je Raum Standard aus.
- Gesperrte und verschlüsselte Räume nirgends, auch kein Hinweis. Unklare oder fehlende Prüfung = nein.
- Jede ändernde Aktion mit Rückfrage; Protokoll auch für Teilerfolge und Fehlschläge, ohne Links und Inhalte. Fehlende Bot-Rechte je Funktion zeigen.
- Nie den Bot anhalten: keine quadratischen Muster, begrenzte Listen, Telegram-Abruf und Matrix-Sync warten auf nichts.
- API-Felder in der echten Doku nachlesen (core.telegram.org/bots/api, spec.matrix.org). Tests nur mit Attrappen; je Punkt ein Test, der ohne die Regel rot ist.

## Teil 0 – Schutz-Nacharbeit (`adult.js`, `telegram.js`), wird vorab als 2.25.2 veröffentlicht
1. Einmalige Suche nach alten Ping-Rollen erst NACH dem Entziehen bekannter Rollen; Haken nur bei Erfolg oder 403; bei geänderten Ping-Rollen zurücksetzen.
2. Vergabe ohne Antwort (> 20 s) bei gesetzter Sperre: Vermerk wiederherstellen und entziehen.
3. Telegram `/ampel rot` wirkt in jeder Gruppe und privat sofort, wie `/safeword`. „🔴“, „red“, „stop“, „stopp“ hinter `/ampel` = Rot. `/stop` und Befehle an andere Bots lösen nichts aus.
4. Antworttext auf Rot und Safeword (auch verspätet): ausführlich nur in Direktnachricht und dafür eingerichteten Gruppen; in anderen freigegebenen Gruppen neutral „🔴 Verstanden – du bist pausiert.“; in nicht freigegebenen nichts. Entscheidung beim Senden, nicht über `null` aus `tgRun` (sonst löst verspätetes Rot ein Safeword samt Antwort aus). Übrige `/ampel`-Eingaben bleiben in normalen Gruppen still.
5. Antwortbremse je Person UND Farbe; die Wirkung ist nie gebremst.

## Teil 1 – Kanäle & Rollen (`struktur.js`, `bild.js`)
- GhostChat: Name, Thema, Bild ändern; Raum oder Space anlegen, in Space einhängen.
  - Anlegen: `preset public_chat` (sonst verschlüsselt der Server private Räume automatisch), `visibility private`, `initial_state` mit `m.room.join_rules` invite, `m.room.guest_access` forbidden, `m.room.history_visibility`, `m.federate` false, `power_level_content_override` invite 50.
  - Danach Zustand lesen: nur per Einladung, unverschlüsselt, nicht gesperrt. ERST DANN einladen, einzeln mit 1 s Abstand, höchstens 10 je Raum. Sonst verlassen und klar melden (Verschlüsselung erzwungen / 403 keine Erlaubnis). Bei gesetztem `MATRIX_ALLOWED_ROOMS` vorher ablehnen.
  - Rollen = Power-Level 0/50/100: nie über dem Bot, nie Gleich- oder Höhergestellte ändern, frischer Stand, je Raum nacheinander, fremde Werte erhalten. Zweite Bestätigung (serverseitig) ab der eigenen Stufe des Bots oder ab 100, Hinweis „nicht rücknehmbar“.
- Telegram: Titel, Beschreibung, Einladungslinks (Ablauf, Höchstzahl, zurückziehen), Forum-Themen anlegen/umbenennen/schließen/öffnen (nie löschen). Admin-Rechte nur, die der Bot selbst hat, nie `can_promote_members`; `is_anonymous` bisherigen Wert übernehmen; eigener Titel vorher prüfen.
- `bild.js`: PNG/WebP/GIF, Größe begrenzt, Metadaten entfernen (auch in ANMF-Unterblöcken von WebP), kein JPEG/SVG, bösartige Dateien schnell ablehnen.

## Teil 2 – Tickets (`tickets.js`)
- GhostChat: `!ticket` ohne Betreff im Ausgangsraum (Text dabei → Nachricht löschen, wenn erlaubt); privater Raum mit Person und Team (höchstens 9 Kennungen), Betreff dort erfragen. Schließen = schreibgeschützt (`events_default` 100, `m.room.redaction` 0), Bot verlässt nach Frist. „Verlassen“ nur bei bestehender Verbindung werten.
- Telegram: `/ticket` in der Direktnachricht, Team antwortet im Thema der Team-Gruppe (Forum, NICHT öffentlich; wird sie öffentlich, gesperrt oder abgelehnt: anhalten und melden; Freigabe in beide Richtungen vor jedem Weiterleiten prüfen).
- NUR Text, höchstens 4000 Zeichen, sonst Hinweis (höchstens alle 30 s). Bearbeitungen, `//` und alle Befehle nie weiterleiten; Schutzbefehle haben Vorrang.
- Kopfzeilen: „👤 Person:“, „🛟 Team:“, „🤖 GhostBot:“; diese Zeichen im weitergeleiteten Text ersetzen (auch ähnliche, unsichtbare Zeichen, Schriftrichtung), `@` entschärfen, keine Formatierung.
- `ticket schliessen` ohne Bremse, Kontingent und Altersgrenze. Weiterleiten nur Nachrichten ab Eröffnung und nicht älter als `MAX_AGE`. Nach Öffnen/Schließen sofort speichern. Bremse auch nach Fehlversuchen.
- Name „Ticket #Nummer“ (fortlaufend, nie doppelt). Höchstens 1 offenes je Person; Sperrliste, Sperren schließt das offene Ticket. Nach 14 Tagen ohne Nachricht mit Hinweis schließen. Halb Angelegtes beim Start aufräumen.
- Keine Inhalte in Datei oder Protokoll; Zuordnung 30 Tage nach dem Schließen (GhostChat höchstens 60). `meinedaten loeschen` schließt und entfernt die Kennung wirklich; nennt auch die Sperre; Ticket-Angaben nur in Direktnachricht oder Ticket-Raum.
- Zuordnung immer über Gruppe UND Thema (Test: fremde Gruppe mit gleicher Themen-ID). Takt einzeln absichern: Erinnerungen und Geplantes dürfen nie stillstehen, auch ohne Matrix.

## Teil 3 – Emotes und Vorlagen (`vorlagen.js`)
- Raum-Emotes (`im.ponies.room_emotes`) ansehen, hinzufügen, entfernen; Vorschaubilder begrenzt und nebeneinander. Telegram: Grund nennen.
- Vorlagen (docs/discord-layout-v1.md) auf Space + Räume bzw. Themen: Vorschau, Anwenden im Hintergrund mit Fortschritt, Neustart setzt nicht von selbst fort; Rückgängig nur für selbst Angelegtes und Leeres (unbekannt = benutzt; Ticket-Themen nicht mitzählen). Gesperrte Teile immer auslassen (Kennzeichen, 🔞, 18/18+/ab18/nsfw als eigenes Teilwort, im Zweifel auslassen), nur als „nicht übertragbar“ zählen.
- Selbst wählbare Rollen gibt es auf beiden nicht: Grund anzeigen.

## Server (Repo ghostenode, Zweig work/bot-raeume)
`ghostnode bot raeume an|aus|status`: Kennung des Bot-Kontos per whoami (Token nie in argv/Ausgabe), im Synapse-Modul `gn_raumrechte.py` eigene Gruppe „bots“ (nicht „immer“): Räume/Spaces anlegen und einladen, nur `join_rules` invite, kein Alias, kein Verzeichnis, keine Widgets, keine additional_creators; `public_chat` nur mit invite im `initial_state` und `visibility private`. Prüfen, dass es kein Zeitfenster mit offenem Raum gibt.

## Oberfläche
Vorhandene Bausteine, 4er-Raster, PC und Handy (hasTouch; vor fullPage-Bildern messen), Standard und Warm. README-Abschnitt mit Tabelle der nötigen Bot-Rechte.
