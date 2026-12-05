# GhostNode Discord-Layout – Format v1 (gemeinsame Vorgabe für Bot und Webseite)

Datei: JSON, UTF-8, höchstens 256 KB. Unbekannte Felder → ablehnen (nicht still ignorieren).

```json
{
  "format": "ghostnode-discord-layout",
  "version": 1,
  "name": "GhostNode Standard",            // 1–60 Zeichen
  "description": "…",                       // 0–300 Zeichen
  "author": "…",                            // 0–60 Zeichen (Anzeigename, keine E-Mail)
  "adult": false,                           // true, sobald irgendein Kanal "nsfw": true hat (Pflicht, muss stimmen)
  "roles": [                                // optional, höchstens 50
    { "key": "mod", "name": "Moderator", "color": "#3ad8ff", "hoist": true, "mentionable": false,
      "permissions": ["ManageMessages", "MuteMembers"] }
  ],
  "categories": [                           // höchstens 50, Reihenfolge = Position
    { "name": "📢 Info",
      "aliases": ["Info", "Nexus Development"],            // optional: bisherige Namen → wird umbenannt statt neu angelegt
      "overwrites": [ { "role": "@everyone", "allow": ["ViewChannel"], "deny": ["SendMessages"] } ],
      "channels": [
        { "name": "📜・regeln", "type": "text", "aliases": ["regeln", "rules"],
          "topic": "…", "slowmode": 0, "nsfw": false, "sync": true, "overwrites": [] }
      ] }
  ],
  "channels": [ ]                           // Kanäle ohne Kategorie (gleiches Format), höchstens 50
}
```

- Kanal-`type`: `text` | `voice` | `announcement` | `forum` | `stage`. Gesamt höchstens 500 Kanäle. Name 1–100 Zeichen (Discord-Regeln), `topic` ≤ 1024, `slowmode` 0–21600, Sprachkanäle: `user_limit` 0–99, `bitrate` optional.
- `sync: true` = Rechte von der Kategorie übernehmen (dann keine eigenen `overwrites`).
- `overwrites[].role`: `"@everyone"`, ein `key` aus `roles`, oder ein Rollenname. Nie Benutzer-IDs (Layouts sind teilbar).
- Rechte: Namen wie in der Discord-API-Doku (PermissionFlags, z. B. `ViewChannel`, `SendMessages`, `Connect`, `Speak`, `ManageMessages` …), Whitelist im Code. Unbekannter Name → ablehnen.
- **Gefährliche Rechte** (Administrator, ManageGuild, ManageRoles, ManageChannels, ManageWebhooks, BanMembers, KickMembers, ModerateMembers, MentionEveryone, ManageGuildExpressions, ManageEvents, ViewAuditLog, ManageThreads, MuteMembers, DeafenMembers, MoveMembers): in `roles[].permissions` und in `allow` erlaubt, aber beim Anwenden **nur** durch den Server-Inhaber und nur nach ausdrücklicher Bestätigung; der Marktplatz kennzeichnet solche Layouts.
- `nsfw: true` / `adult: true`: nur, wenn der 18+-Bereich des Servers über das bestehende Gate (`adult.js`) freigeschaltet ist; sonst wird das Layout abgelehnt (nicht „ohne 18+ angelegt“). Der Marktplatz zeigt 18+-Layouts nur Verified-18+-Konten (bestehende Regeln der Webseite).
- Keine Geheimnisse, Webhook-URLs, Einladungen, Benutzer-IDs, Server-IDs im Layout.

## Umsetzung im GhostNode-Bot (`layout.js`)

Ergänzungen, die das Format selbst nicht ändern (gleiche Dateien bleiben gültig):

- **Zusätzlich gefährlich** (nur Inhaber + Bestätigung): `ManageMessages`, `ManageNicknames` (wie `rolesafe.js`: diese Rechte vergibt der Bot nie automatisch ohne Freigabe des Inhabers).
- **Rollen-Schlüssel `adult`** ordnet die im Bot eingestellte 18+-Rolle des Servers zu (statt eine zweite Rolle anzulegen). Sonst werden Rollen über den Namen zugeordnet; fehlt eine, wird sie (unter der Bot-Rolle) angelegt. Vorhandene Rollen werden nie verändert.
- **Zuordnung** von Kategorien/Kanälen: Name oder `aliases`, ohne Emoji/Trenner/Groß-Kleinschreibung (`📜・regeln` = `regeln`), gleiche Art (Text ≙ Ankündigung), zuerst in derselben Kategorie, dann überall (verschiebt).
- **overwrites** werden je Rolle zusammengeführt: Einträge der genannten Rollen werden gesetzt, Einträge anderer Rollen/Mitglieder bleiben. `sync: true` ersetzt dagegen alles durch die Rechte der Kategorie. Neue Kanäle ohne eigene Rechte übernehmen die der Kategorie.
- **Bot-Schutz:** wo `@everyone` „Ansehen“ oder „Senden“ verboten wird, bekommt der Bot selbst einen Rechte-Eintrag, damit seine Beiträge weiter ankommen.
- **18+:** ein `nsfw`-Kanal wird nie entschärft (Altersbeschränkung bleibt), ein versteckter 18+-Kanal wird nie sichtbar; `@everyone` darf bei 18+-Kanälen/-Kategorien kein `ViewChannel` bekommen.
- **Nie löschen** beim Anwenden. „Rückgängig“ löscht nur vom Anwenden selbst angelegte Kanäle/Kategorien, und nur wenn sie leer sind (keine Nachrichten, niemand im Sprachkanal); angelegte Rollen bleiben bestehen.
