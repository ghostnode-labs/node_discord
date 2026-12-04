# Bot-Ausbau nach dem Vorbild Lawliet – Clean-Room (Besitzerin, 2026-12-04)

Besitzerin: „das mit Discord und Lawliet kannste nachcoden bzw. Clean-Room Development betreiben“.
Lawliet (github.com/Aninoss/lawliet-bot) ist GPL-3.0 – deshalb wird **kein Code übernommen**, sondern sauber getrennt nachgebaut.

## Ablauf (zwei getrennte Rollen)
1. **Beschreiben (Haiku, Recherche):** liest nur öffentliche Quellen – Lawliets Befehlsliste, Hilfeseiten, Dashboard, Doku, Screenshots,
   und das Verhalten im Repo – und schreibt eine **Funktions-Spezifikation** in eigenen Worten: Befehl, Optionen, was passiert,
   Grenzen, Fehlermeldungen. **Keine Code-Ausschnitte, keine Klassen-/Funktionsnamen, keine Texte 1:1.** Ablage `docs/cleanroom/spec-*.md`.
2. **Prüfen der Spezifikation (Sonnet):** entfernt alles, was nach Code oder wörtlicher Übernahme aussieht, gleicht mit unseren Regeln ab
   (18+ nur über `adult.js`, Deutsch, eigenes Design) und priorisiert.
3. **Bauen (Sonnet, ohne Zugang zum Lawliet-Repo):** setzt nur nach der geprüften Spezifikation um, in unserem eigenen Stil
   (`bot.js`/`features.js`/`extras.js`/`website.js`, nur eingebaute Node-Module), mit Mock-Tests.
4. **Sicherheitsteile (Opus):** alles mit 18+, Rechten, Moderation/Bann, Tokens – gebaut und geprüft von Opus.
5. Jede neue Datei nennt im Kopf: „Funktionsidee angelehnt an Lawliet (Clean-Room nach docs/cleanroom/spec-…), eigener Code“.

## Reihenfolge
- Nach den 9.6-Punkten der Webseite (Social API, Statusseite, Bann/Sperren, Backups, Mastodon, Logs).
- Zuerst: Reddit/Bluesky/YouTube/X-Feeds und -Befehle über die **GhostNode Social API** (SFW für alle; 🔞 nur über `adult.js`,
  Grauzonen-Quellen nur für die Besitzerin), dann weitere Lawliet-Funktionen nach der Spezifikation.
- Bann-Ereignisse und Log-Versand der Webseite (Aktionen `ban` und `log` über `siteapi`) kommen im selben Umbau.

## Bestandsschutz (Besitzerin, 2026-12-04)
- **Alles, was heute im Bot ist, bleibt drin** – keine Funktion, kein Befehl, keine Dashboard-Einstellung wird entfernt oder ersetzt.
  Neue Funktionen kommen dazu, **vorhandene dürfen verbessert werden** (besser, schneller, mehr Optionen, schöneres Embed) – solange Befehl,
  Name und bestehende Einstellungen weiter funktionieren; wo sich etwas mit Lawliet-Funktionen überschneidet, wird das Vorhandene verbessert, nicht ausgetauscht.
- Bestehende Server-Einstellungen in `data/` gelten unverändert weiter (Format nur additiv erweitern, Lader liest das alte Format).
- Vor dem Umbau: Liste aller heutigen Befehle/Funktionen als Prüfliste; nach dem Umbau muss jeder Punkt noch funktionieren (Tests).
