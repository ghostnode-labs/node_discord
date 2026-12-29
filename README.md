# GhostBot

GhostBot is the community bot for the GhostNode Discord server (Node.js ≥ 22, **no npm packages**) with a **web dashboard**. It connects directly to the Discord gateway and REST API and stores data per server in `data/<server-id>.json`.

## The meaning of GhostNode

- **Ghost** stands for privacy, digital self-determination and independence from big tech companies.
- **Node** stands for networking, decentralised infrastructure and independent digital nodes.
- **Labs** stands for development, research, open source and innovation.

Your **GhostID** is your permanent account number across GhostNode services.

## GhostBot features

Run `node scripts/export-commands.js` offline to rebuild [the public slash command list](docs/commands.json). It includes built-in commands and their Discord options. Server-specific commands are excluded.

Files: `bot.js` (gateway, REST, VRC Nexus commands), `features.js` (community features), `server.js` (server management in the dashboard), `siteapi.js` (signed calls to and from the website), `website.js` (functions of the former website bot), `adult.js` (🔞 ***), `music.js` (music via Lavalink), `rooms.js`, `moderation.js`, `community.js`, `struktur.js`, `tickets.js`, `vorlagen.js`, `bild.js` and `plattform-ui.js` (GhostChat and Telegram in the dashboard), `vorlesen.js` (read-aloud translator), `netsafe.js` (checks for foreign addresses), `relay.js` (fetches own radio links), `localaudio.js` (shared 127.0.0.1 audio server), `extras.js` (info, reminders, suggestions, starboard, temp voice, fun), `clubs.js` (VRC Nexus club sync), `store.js` (storage), `dashboard.js` + `dashboard.html` (web dashboard), `test/` (`npm test`, no dependencies).

| Area | Commands / behaviour |
|---|---|
| 📈 Levels | XP per message (cooldown 60 s), level-up message, role rewards per level · `/rang`, `/rangliste` |
| 👋 Welcome | welcome/goodbye message with `{user} {name} {server} {count}` (optionally as an embed with avatar and colour), auto-roles for new members |
| 🛡 Moderation | `/warn`, `/verwarnungen`, `/timeout`, `/kick`, `/ban`, `/unban`, `/loeschen` – everything logged to a mod-log channel, DM to the member |
| 🤖 AutoMod | banned words (whole words), Discord invites, links, spam, caps · delete + optional timeout + mod log · exempt roles |
| 🎭 Self roles | role buttons from the dashboard (up to 25 per message; modes: several roles, only one of a group, add only) or quickly with `/rollenmenue` (up to 5 roles) |
| 📊 Polls | `/umfrage` – buttons with live bars, votes can be changed; with `stunden`/`mehrfach` or more than 5 answers as a native Discord poll (up to 10 answers) |
| 🌐 Website commands | `/countdown`, `/termine` (website calendar), `/online`, `/wo` (shared VRChat friends of VRC Nexus), `/rechne`, `/wetter` (Open-Meteo), `/waehrung` (ECB rates), `/bild` (safe images with tag suggestions, "one more" button) · own slash commands per server (text or embed, `{user} {name} {text} {channel} {date} {time} {server} {random:A|B}`) · switch single commands off · try commands in the dashboard |
| 📡 Auto-posts | new RSS/Atom entries or an image from the website's image sources every 30 min – 7 days, pause/run now/edit in the dashboard |
| 🔞 *** | 🔞 *** |
| 🎁 Giveaways | `/giveaway` – join button, winners drawn automatically |
| 💬 Custom commands | `/befehl hinzufuegen/entfernen/liste` → `!name` in chat |
| 🎂 Birthdays | `/geburtstag 24.12` – greeting once a day from 9:00 |
| 🎫 Tickets | `/ticket-panel` – button opens a private thread for member + team; close button |
| 📜 Logs | joins/leaves, deleted and edited messages |
| 🏠 Nexus clubs | `/club verbinden <club> <channel> [role] [reminder]` – posts new public events of a VRC Nexus club, a reminder before the start (5 min – 1 day) and cancellations; `/club liste`, `/club jetzt`, `/club trennen`. Up to 5 clubs per server, read-only feed `nexusclubs.php?discord=<club>` (members-only events are never posted), polled every 10 min and every minute shortly before an event. Already planned events are not reposted when connecting. |
| 🥽 VRC Nexus | `/status`, `/release`, `/poster`, `/marktplatz`, `/puls`, automatic release posts |
| 🎵 Music | `/play <title or link>` (YouTube, SoundCloud, Bandcamp, Twitch, Vimeo, radio/HTTP streams without HLS, playlists up to 200 tracks) · `/musik jetzt, warteschlange, pause, skip, stopp, lautstaerke, wiederholen, mischen, entfernen, springen, effekt, verlassen` · "now playing" message with buttons (pause, skip, stop, loop, shuffle, volume, queue) · effects: bass boost, nightcore, vaporwave, 8D, karaoke, slow · optional DJ role, music text channel, default volume, 24/7 mode · leaves by itself after 2 min alone / 3 min idle · live control in the dashboard |
| 🗣 Read aloud | `/ttts de-en` reads your own text messages, translated, in your voice channel until `/ttts aus` · `/vorlesen text sprachen` for a single text · off by default per server – see *Read-aloud translator* |
| 💡 Suggestions | `/vorschlag` – 👍/👎 voting (changeable), team accepts/rejects, optional suggestion channel |
| ⭐ Starboard | messages with N× ⭐ (configurable emoji/threshold) are reposted to a hall-of-fame channel, count kept up to date |
| 🔊 Temp voice | joining the "➕ create" voice channel creates an own voice channel (name `{name}`, optional user limit, owner may manage it); deleted when empty, orphans cleaned after restart |
| ⏰ Reminders | `/erinnerung neu in:2h text:…` (also `18:30`, `morgen 9:00`, `24.12. 18:00`), `/erinnerung liste` (delete buttons) – delivered in the channel, DM as fallback |
| ℹ Info | `/info server`, `/info nutzer`, `/avatar` |
| 🎲 Fun | `/wuerfel` (several dice with `anzahl`), `/muenze`, `/8ball`, `/auswahl`, `/zufall`, `/hilfe` |
| 🔒 Privacy | `/meine-daten anzeigen` (your data of this server as a file, visible only to you) and `/meine-daten loeschen` (with confirmation) – see *Privacy* |

Everything can be configured in the **web dashboard** or in Discord with `/einstellungen …` (needs *Manage Server*); moderation commands are only shown to members with the matching Discord permission and are checked again by the bot.

**Developer Portal → Bot:** switch on **Server Members Intent** and **Message Content Intent** (needed for welcome, auto-roles, AutoMod, `!commands`, logs). Without them the bot still runs with the other features (or set `BOT_PRIVILEGED_INTENTS=0`).

**Invite link permissions:** `1460577332246` (view channels, send messages, embeds, history, manage messages, kick, ban, manage roles, moderate members, private threads, manage channels and move members for temp voice, connect + speak for music). Bots invited with the old link: re-invite with the new link or give the bot role *Connect*, *Speak*, *Manage Channels* and *Move Members*. The bot's role must be **above** the roles it hands out.


## Privacy

Data is kept per server in `data/<server-id>.json` (XP, warnings, birthdays, reminders, suggestions, polls, giveaways, tickets, check-ins and the settings).

- **Members:** `/meine-daten anzeigen` returns what is stored about them on this server; `/meine-daten loeschen` deletes it after a confirmation. 🔞 ***
- **Members who leave:** their data is removed after **30 days** (per server 0–365, dashboard → Moderation); rejoining cancels this. Right before deleting, the bot asks Discord whether the person is still gone (only "Unknown Member" counts). Leaves the bot missed are found through a daily member list check (needs the Server Members Intent; without it the bot asks for up to 25 stored members per hour one by one).
- **Warnings** expire after **12 months** (per server 1–60). On the first run after an update servers with older warnings get a **30 day grace period** (notice in the dashboard and once in the mod log channel). Shortening a period asks for confirmation and takes effect after 7 days.
- **Bot removed from a server:** all data of that server is deleted after **90 days**; inviting the bot again before that keeps it. Right before deleting, the bot asks Discord whether it is really gone. The notes about GhostNode bans go with it: if the bot returns later, those bans count as manual and are lifted by hand.
- **Clock:** deadlines only run on the time Discord sends along – a wrong server clock never deletes anything.
- **Managers** (*Manage Server*) can delete all data of a member in the dashboard.
- **What stays:** open tickets, warnings until they expire, GhostNode bans until they are lifted, the note that the bot gave a role (only while the member is on the server), a command history capped at 80 entries, sync and ban logs capped at 100/50 entries. Some protection settings and records are kept; full information via the privacy contact. Messages posted in Discord are not deleted by the bot.
- Server backups may still contain deleted data until they expire.

## Music (Lavalink)

Discord requires end-to-end encryption (DAVE) in voice channels since March 2026, so the bot does not stream audio itself: it controls a **Lavalink ≥ 4.2** server (Java, supports DAVE) over HTTP + WebSocket – still no npm packages in the bot.

- **Linux server:** `bash ghostnode-root.sh bot` (or `install` / `update`) installs Java, the latest Lavalink and the YouTube plugin as service `ghostnode-lavalink` on `127.0.0.1:2333`, creates a password and writes `LAVALINK_URL` / `LAVALINK_PASSWORD` into the bot's environment. Needs glibc ≥ 2.35 (Ubuntu 22.04 / Debian 12+) and ~512 MB RAM. Skip with `--skip=music`.
- **Elsewhere:** run Lavalink yourself and set `LAVALINK_URL` (e.g. `http://127.0.0.1:2333`) and `LAVALINK_PASSWORD`. Optional `MUSIC_SEARCH` (default `ytsearch`; falls back to YouTube Music and SoundCloud search).
- Plesk/Passenger cannot run Lavalink; the bot then answers music commands with "not set up".
- YouTube playback depends on the community YouTube plugin and may break when YouTube changes things; SoundCloud, Bandcamp, Twitch and direct streams keep working. Only play content you are allowed to share with your server.

## Read-aloud translator

`/ttts <your language>-<spoken language>` (for example `/ttts de-en`; `de-de` reads without translating) switches it on for **you**: your text messages are translated and read out in your voice channel. You must be in a voice channel; leaving or switching it turns it off. `/ttts aus` turns it off, `/ttts status` shows the state, `/musik stopp` only ends the running announcement (to switch reading off use `/ttts stopp` as a moderator or `/ttts aus` for yourself), `/ttts skip` and `/ttts stopp` skip or stop your own announcements (everything with the *Mute Members* permission). `/vorlesen` reads one text.

- **Own services only:** translation by [LibreTranslate](https://github.com/LibreTranslate/LibreTranslate) and speech by [piper-tts](https://github.com/OHF-voice/piper1-gpl) (GPL-3.0-or-later, separate program) running on the same server, bound to `127.0.0.1`. No third-party web API. Set up with `ghostnode translate install` and `ghostnode tts install`; the root script writes `LIBRETRANSLATE_URL`, `LIBRETRANSLATE_KEY`, `TTS_URL` and `TTS_KEY` into the bot's environment. Playback uses Lavalink on the same machine (music is paused for an announcement and resumed at the same position).
- **Per server (dashboard → Vorlesen):** off by default, list of allowed text channels (optionally the voice channel's text chat), languages, announce names, volume.
- **Limits:** one voice channel per server, 300 characters per message (at most about 40 s of speech), queue of 10 (3 per person), rate limits; `/vorlesen` needs *Send Messages* in the channel. Links are read as "Link", mentions as names, code blocks and spoilers are left out. Never: bots, webhooks, messages blocked by AutoMod (also after cleaning and translation) or deleted before playback, muted or timed-out members, age-restricted channels (text or voice).
- **Data:** no text or translation is logged or stored; audio stays in memory and is served once per announcement from a random, short-lived local address. Only the server setting is saved; who switched it on is kept in memory only.

## Web dashboard

`https://<your-bot-domain>/` – log in with Discord; you only see servers where you have *Manage Server* and the bot is present.
Sections, grouped in the sidebar:
- **Server** – overview (members, online, boosts, newest members), **messages** (embed builder with fields, Discord polls, reply, persona via webhook, templates and personas kept in the browser, website countdowns; read the last messages, edit the bot's own, delete, pin, react, end polls, threads, purge with filters), **scheduled** messages (once, daily, weekly, monthly – sent by the bot itself every 30 s, no cron), **members** (search, role filter, nickname, roles, timeout, kick, ban), **channels & roles** (create/edit/delete channels, invites, active threads, webhooks, create/edit/delete roles), **events & calendar** (Discord scheduled events; copy an event into the GhostNode calendar or create an event from a calendar entry), **emojis & stickers**.
- **Protection** – moderation (mod log, logs, warnings, bans, audit log), AutoMod (the bot's own rules plus Discord's native AutoMod rules).
- **Community** – welcome/goodbye (with test message), levels, leaderboard, roles & tickets, custom commands, giveaways & polls, extras, music, birthdays.

Permissions: you see servers where you are owner, administrator or have *Manage Server*. Every server action (`server.js`) additionally checks **your own Discord permission** for it on that server – channel overwrites included for channel actions (send, manage messages, webhooks, invites, threads) and the role hierarchy for members and roles (you can only act on members/roles below your highest role; nobody can act on the owner). So the dashboard never lets anyone do more than the Discord client would.

Security: Discord OAuth2 with `state`, session cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, 7 days), CSRF token on every change, strict Content-Security-Policy, every channel/role ID is checked against the server's real lists.

Setup: Developer Portal → *OAuth2* → **Redirects**: add `https://<your-bot-domain>/callback` · copy the **Client Secret**. Environment: `DISCORD_CLIENT_SECRET` (secret) and `DASHBOARD_URL=https://<your-bot-domain>`.

## Download

Every change on `main` is tested and published as a ZIP: **[latest release](https://github.com/ghostnode-labs/node_discord/releases/latest)** – direct link: `https://github.com/ghostnode-labs/node_discord/releases/latest/download/ghostnode-discord-bot.zip`. Unpack it into the bot's folder; `data/` and the secrets stay untouched.

## Setup

1. Discord Developer Portal → *New Application* → **Bot** → reset/copy the token. Note the *Application ID*.
2. Invite: `https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot+applications.commands&permissions=1460577332246`
3. Environment (never commit these):

| Variable | Required | Meaning |
|---|---|---|
| `HOME_GUILD_ID`, `OWNER_ID` | – | Discord server ID and your own Discord user ID: enables managing GhostChat and Telegram in the dashboard, only there and only for you (GhostNode server: `ghostnode bot heimserver <server-id> --besitzerin=<your-id>`) |
| `DISCORD_TOKEN` | yes | bot token |
| `DISCORD_APP_ID` | yes | application ID |
| `DISCORD_GUILD_ID` | no | your server ID – commands appear instantly (otherwise global, up to an hour) |
| `YTDLP` | no | path to yt-dlp (e.g. `/usr/local/bin/yt-dlp`) – fallback when YouTube refuses a track |
| `YTDLP_COOKIES` | no | cookies file for yt-dlp (secondary account, Netscape format) |
| `RELEASE_CHANNEL_ID` | no | channel for release announcements |
| `NEXUS_BASE` | no | website with `market.php` / `p.php` (default `https://ghostnode-labs.dev`) |
| `HYPERATE_RELAY` | no | HypeRate relay (default `https://hr.ghostnode-labs.dev`) |
| `MATRIX_HOMESERVER`, `MATRIX_TOKEN`, `MATRIX_ALLOWED_ROOMS` | no | GhostChat (Matrix) – see "New in 2.16.0"; off unless homeserver and token are set |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_CHATS` | no | Telegram – off unless the token is set |
| `TELEGRAM_ADULT_CHATS` | no | 🔞 *** (empty = off) |
| `BOT_DATA` | no | folder for server data (default `./data`) |
| `BOT_SSO_SECRET` | for dashboard (recommended) | sign-in through the GhostNode dashboard (`botdash.php` on the website): same key as generated there, at least 32 characters (store as secret); no OAuth2 redirect needed |
| `DISCORD_CLIENT_SECRET` | for dashboard (alternative) | OAuth2 client secret (store as secret) |
| `DASHBOARD_URL` | for dashboard | public address, e.g. `https://discord.ghostnode-labs.dev` |
| `PORT` | no | dashboard + `/health` (set automatically on Plesk/Passenger; `SERVER_PORT` from Pterodactyl is used too) |
| `HOST` | no | bind address, e.g. `127.0.0.1` behind a reverse proxy (set by `server/ghostnode-root.sh` of the website repo); default: all interfaces |

## Run on a Linux server (recommended)

```bash
sudo mkdir -p /opt/ghostnode/discord-bot && sudo chown nexus: /opt/ghostnode/discord-bot
cp bot.js features.js store.js dashboard.js dashboard.html package.json /opt/ghostnode/discord-bot/
sudo install -m 600 /dev/null /etc/ghostnode-bot.env   # then add DISCORD_TOKEN=… etc. with an editor
sudo cp ghostnode-bot.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now ghostnode-bot
journalctl -u ghostnode-bot -f
```

## Run on Plesk (e.g. `discord.ghostnode-labs.dev`)

1. Create the subdomain, SSL (Let's Encrypt), upload `bot.js`, `features.js`, `store.js`, `dashboard.js`, `dashboard.html` and `package.json` into its folder (or use Plesk Git with this repository).
2. *Node.js*: application root and document root = that folder, startup file `bot.js`, Node 22 or newer. No `npm install` needed.
3. *Node.js → Environment → Secrets*: `DISCORD_TOKEN`, `DISCORD_CLIENT_SECRET`; as variables `DISCORD_APP_ID`, `DISCORD_GUILD_ID`, `RELEASE_CHANNEL_ID`, `DASHBOARD_URL`.
4. **Keep it running:** Passenger stops idle apps after a few minutes. In *Apache & nginx settings → Additional nginx directives* add:
   ```
   passenger_min_instances 1;
   passenger_pool_idle_time 0;
   ```
   Then open `https://discord.ghostnode-labs.dev/health` – it shows `{"ok":true,…}` when the bot is connected; `/` is the dashboard.

A root server with systemd (above) is still the most reliable place.

## Dashboard sign-in through GhostNode

On the website, open **Bot-Dashboard** (`botdash.php`). An admin sets two things there:
- the bot address, e.g. `https://discord.ghostnode-labs.dev`, or for now `http://IP:port`
- a shared key, which goes into `BOT_SSO_SECRET` on the bot

After that, anyone with a Discord account linked to their GhostID can open **Discord** on the website (`discord.php`, it forwards to `botdash.php`). The website hands over a signed one-time ticket, valid for 60 s. The bot then checks with its own token which servers the person may manage (owner, administrator or "Manage Server"). No redirect has to be registered in the Discord developer portal.

**Website API** (`siteapi.js` → `botapi.php`): calendar, countdowns and the one-time takeover of the old Discord-Zentrale's scheduled messages stay on the website. The bot signs every call with a key derived from `BOT_SSO_SECRET` (HMAC-SHA256 of `botapi-v1`, so a sign-in ticket is never a valid API call), plus timestamp and nonce. The website maps the Discord ID to the linked GhostID and checks that account's rights itself (*calendar.edit* / *calendar.private* for the calendar, *discord.manage* for countdowns and the takeover). No new secret is needed.

## Run in Pterodactyl

Import [`pterodactyl/egg-ghostnode-discord-bot.json`](pterodactyl/egg-ghostnode-discord-bot.json) under Admin → Nests → *Import Egg*.
Then create a server with that egg:

- **Allocation:** use `127.0.0.1:18092`, so only the reverse proxy can reach the dashboard. `server/ghostnode-root.sh` of the website repo sets up nginx + HTTPS for `discord.<domain>` in front of it.
- **Variables:** enter the token and the other settings as panel variables, never in files.
- **Updates:** with `AUTO_UPDATE = 1` the server runs `git pull` on every restart.

The image is Node.js 22, and no npm packages are installed. The console shows `Web-Dashboard und /health auf Port …` once the bot is ready.

## Troubleshooting

- **Music: "nicht eingerichtet"** – `LAVALINK_URL`/`LAVALINK_PASSWORD` missing → `bash ghostnode-root.sh bot`. **"Musik-Server nicht erreichbar"** → `systemctl status ghostnode-lavalink`, `journalctl -u ghostnode-lavalink -n 50`. **Bot joins but stays silent** → Lavalink older than 4.2 (no DAVE) or the bot role lacks *Speak*.

- **„Es fehlen: DISCORD_TOKEN …“** – open `/health`: it lists which variable *names* the bot sees. Save the variables/secrets in *Node.js → Environment*, then **Restart App**. Do not start the bot via *Run Node.js commands* (`npm start` there gets no app environment). Last resort: a `.env` file next to `bot.js` with `KEY=value` lines (never commit it).
- **Browser shows a certificate error** – issue a Let's Encrypt certificate for the subdomain.
- **Bot goes offline after a few minutes / is slow** – Plesk stops idle apps. With `DASHBOARD_URL` set, the bot pings its own `/health` every minute through the public address and stays awake (disable with `KEEPALIVE=0`). If your hoster allows custom nginx directives, the two `passenger_…` lines above are the cleaner fix; a Plesk *Scheduled task → Fetch URL* every minute also works.
- **Dashboard says „Keine Server gefunden“** – the dashboard now asks Discord directly which servers the bot is on (not only the gateway cache, which is empty right after a restart) and explains the reason under the message:
  - *bot on no server* → invite it with the button,
  - *your Discord account is not a member* → check which Discord account is linked on the GhostNode website (Mein Bereich),
  - *no "Manage Server" right* → you need "Manage Server", "Administrator" or be the owner.
  After inviting the bot or changing roles, click **⟳ Server neu prüfen** – no new sign-in needed.

### New in 2.26.0 – channels, tickets, emotes and templates for GhostChat and Telegram
Home server and bot owner only, as before; without `HOME_GUILD_ID` nothing changes. Every change asks first and is logged (also failures; no links or message contents).

- **Channels & roles:** change name, topic and picture (PNG/WebP/GIF, metadata removed). GhostChat: create private, invite-only rooms and spaces (not federated, unencrypted), add them to a space, set power levels 0/50/100 (never above the bot, never for equals or higher; a second confirmation when it cannot be undone). Telegram: title, description, invite links (expiry, limit, revoke), forum topics (create, rename, close, reopen – never delete), admin rights the bot holds itself (never the right to appoint admins) with custom title.
- **Tickets** (off by default): GhostChat `!ticket` opens a private room with the person and the team (up to 9); closing makes it read-only and the bot leaves a day later. Telegram `/ticket` in a private chat; the team answers in a topic of its non-public forum group. Only text is passed on, never edits, commands or lines starting with `//`. One open ticket per person, block list, closed after 14 days of silence. No contents or names are stored; the link between number and account is removed 30 days after closing (GhostChat: at most 60). `meinedaten loeschen` removes it at once.
- **Limits and storage:** at most 8 forwarded messages per minute and ticket, 15 per team group (team replies are not limited). `rooms.json` is readable by the bot only (0600); the ticket counter and block list are also kept in `rooms-tickets.json`, so they survive a damaged file.
- **Emotes:** view, add and remove GhostChat room emotes (`im.ponies.room_emotes`). Bots cannot add emojis to Telegram groups.
- **Templates:** apply a layout file (docs/discord-layout-v1.md) as a new space with rooms or as forum topics, with preview and progress; a restart never resumes by itself. Undo only takes back what the bot created itself and can tell is empty (topics are closed, never deleted). Some parts are never transferred and only counted.
- Self-selectable roles do not exist on either platform (the dashboard says why).

| Function | GhostChat: the bot needs | Telegram: admin right of the bot |
|---|---|---|
| Name, topic, picture | power level for `m.room.name` / `.topic` / `.avatar` (usually 50) | Change group info |
| Power levels / admins | power level for `m.room.power_levels`, above the person | Add new admins (plus every right it hands out) |
| Create rooms and spaces | permission of the server; `MATRIX_ALLOWED_ROOMS` not set | – |
| Add to a space | power level for `m.space.child` in the space | – |
| Invite links | – | Invite users |
| Forum topics, topic templates | – | Manage topics |
| Tickets | create rooms (see above); redact, to remove a subject typed in the open | Manage topics in the team group (forum, not public) |
| Emotes | power level for `im.ponies.room_emotes` (usually 50) | not possible |
| Templates | create rooms (see above) | Manage topics; admin, so that undo can tell a topic is empty |

### New in 2.25.2 – protection follow-up

- 🔞 *** – details in `CHANGELOG-NSFW.md`.

### New in 2.25.1 – protection follow-up
- 🔞 ***
- One broken settings entry no longer stops the background tasks of other servers.

### New in 2.25.0 – community features for GhostChat and Telegram
- Per room on the home server, **off by default**:
  - **Events:** reminders before events from the website calendar, and a notice when an event is cancelled or moved.
  - **Giveaways:** join by button (Telegram), reaction or `teilnehmen` (GhostChat). A check value is posted at the start and the random number at the end, so everyone can verify the draw. People who left the room are skipped and counted.
  - **Levels:** `rang` and `rangliste`; at most one counted message per minute, never any content.
  - **Extras:** suggestions with voting, `8ball`, `auswahl`, `zufall`.
  - **Developer feeds:** new GitHub releases (US provider, CLOUD Act; only queried when a repository is entered).
- `/termine` marks cancelled events; posts about new events skip them.
- `/meinedaten` also shows and deletes points, giveaway entries, suggestions and votes. Kept: points 180 days without activity, giveaways 30 days after the end, suggestions and votes 90 days.
- AutoMod in GhostChat reads formatted messages more thoroughly; quotes are only ignored if they match the original message. Groups and rooms no longer wait for each other.
- 🔞 ***
- Telegram updates now also include `callback_query`; GhostChat also reads reactions.

### New in 2.24.0 – GhostChat and Telegram in the dashboard
- On **one home server** (`HOME_GUILD_ID`) the bot owner (`OWNER_ID`) can switch the dashboard between **Discord, GhostChat and Telegram**. Other servers and other people see no difference; without `HOME_GUILD_ID` nothing changes.
- **Messages:** send, schedule and repeat messages and polls, also to several rooms at once. A target that already received the message is never sent to twice; if it is unclear whether a message arrived, the dashboard says so.
- **Per room:** own commands, welcome message, `/regeln`, automatic posts (releases, calendar, status, RSS/Atom).
- **Members and moderation:** `/warnen`, `/stumm`, `/kick`, `/bann` and their reverse (GhostChat: `!warnen` …) for room admins who hold that right themselves, or from the dashboard; never against admins or the bot. Telegram gives bots no member list, so only admins and people the bot has seen are shown.
- **AutoMod per room** (off by default): words, links with allowed domains, flooding; deletes, optionally warns or mutes, never bans. When it is on, messages sent in the name of a foreign Telegram channel are deleted.
- **For everyone in these rooms:** `/erinnere` and `/meinedaten` (shows what is stored; `loeschen` removes reminders and the "seen" entry).
- **Stored data** (`data/rooms.json`): reminders until delivered; warnings, moderation log and people seen on Telegram 90 days; settings and commands up to 30 days after the bot left a room. Other messages are not stored. Encrypted rooms are not supported.
- Telegram updates now also include `my_chat_member` and `edited_message`.

### New in 2.23.0 – read-aloud for someone else, own links fetched by the bot
- `/ttts de-en @person`: marks a person in your voice channel. The bot posts a notice in the voice channel's text chat; reading starts with the first message the person writes there after the notice, and only messages from that chat are read. "Nein" or `/ttts aus` ends it and blocks new marks for 6 hours.
- Links you enter yourself (web radio, single audio files) are no longer opened by the music service. The bot fetches the audio itself and hands it to Lavalink over `127.0.0.1`: the name is resolved and every address checked before each request, the checked address is used for the connection, HTTPS certificates are verified and every redirect is checked again (at most 5).
- Only audio and video are passed on; answers that turn out to be a playlist are rejected. Simple M3U and PLS station lists still work (their first station is used). **HLS stations (m3u8) are no longer supported** – use the station's direct MP3, AAC or Ogg link.
- At most 4 such streams per server and 24 in total. Own links need Lavalink on the same host as the bot. YouTube, SoundCloud, Bandcamp, Twitch and Vimeo work as before; the queue and the "now playing" message keep showing your original link.

### New in 2.22.0 – read-aloud translator
- `/ttts` and `/vorlesen`: text messages translated and read out in the voice channel, with the server's own translator and speech service; per-server switch in the dashboard (off by default).
- Music: two `/play` at the same time both end up in the queue, player buttons answer in time (Stop also ends a running announcement), and the voice connection is restored after a restart of the music service even without a track.

### New in 2.21.0 – safer links in /play
- Links from members (radio, playlists) are checked before playback: only public addresses, every redirect and every list entry, with fixed limits for time and size. Known services work as before.
- Very long HLS lists are rejected and Twitch clips are now checked like any other link.
- Music continues correctly after a restart of the music service, even if a track is skipped or stopped during the check.

### New in 2.20.0 – supporter area
- Dashboard → Nexus: one button creates what is missing – the role "Supporter" (no permissions, own colour, listed separately) and a text channel only this role and the server admins can see. Existing roles and channels are not changed.
- Supporter thanks exist **only on Discord**; the website has no supporter benefits. The role is still given only with the person's consent on the website.

### New in 2.19.0 – privacy
- `/meine-daten anzeigen` and `/meine-daten loeschen`: members see and delete their own data; managers can delete a member's data in the dashboard.
- Data of members who left is removed after 30 days, warnings expire after 12 months (both per server, with a 30 day grace period for existing warnings).
- Data of a server is removed 90 days after the bot was removed from it. The bot always asks Discord right before deleting.
- Deadlines run on Discord's time, never on the server clock. Dashboard settings are saved in one step or not at all.

### New in 2.18.1
- Website log: 🔞 *** (details in CHANGELOG-NSFW.md).
- Website log: a request can no longer lift the masking of protected log lines.

### New in 2.18.0
- Telegram: 🔞 *** (details in CHANGELOG-NSFW.md).
- Telegram: accounts are linked only through the website (GhostID → "Login with Telegram"); the bot has no own link command any more.
- GhostChat (Matrix): a clear error message when the homeserver address does not answer with JSON (e.g. the Element address `chat.` was entered instead of `matrix.`).
- Working rules: helper effort levels; security and 18+ work is built by Sonnet and always reviewed by Opus.

### New in 2.17.1
- Dashboard: the "Nexus & VRChat" tab and the settings after it load again (a misplaced closing bracket stopped them).
- Dashboard: sidebar entries no longer overlap or get cut off; long names wrap cleanly next to a fixed icon column.
- Dashboard overview: the "🌐 Platforms" card (Discord · GhostChat · Telegram) is now the first card, full width.

### New in 2.17.0
- **`/regeln`** – public rules from the GhostNode rules centre, with pages and an optional **service choice** (Allgemein, Webseite, GhostSocials, GhostPictures, GhostChat, GhostBot). Shows the service name and a link to all rules (`regeln.php#<service>`). Only family-friendly rules; 🔞 *** unchanged. A rules channel message can be kept in sync automatically (checked every 5 minutes, only edited when the rules change).

### New in 2.16.0
- **One bot, three platforms: Discord, GhostChat (Matrix) and Telegram.** The same bot answers the useful/info commands on all three; Discord-only features (moderation, server management, layouts, music, role menus, 🔞 ***) stay on Discord. Each extra platform runs only when its environment variables are set; an error on one platform never stops the others.
  - **Commands** (`platform.js`, fixed allow-list): `hilfe`, `status`, `release`, `termine`, `countdown`, `rechne`, `wetter`, `waehrung`, `online`, `wo` (friends' locations: only in checked rooms/groups, never in Telegram direct messages), `marktplatz`, `poster`, `puls`, plus per-room/chat **own commands** (`befehl liste|neu|entfernen`, only room admins; names `a-z 0-9 _`, placeholders `{user}`, `{name}`, `{room}`, `{random:a|b}`). Matrix: `!command`, Telegram: `/command` (also `/command@botname`). Replies on Matrix are `m.notice`. Stored in `data/platforms.json`.
  - **GhostChat (Matrix)** – `matrix.js`, Client-Server API via `fetch` (`/sync` long-polling with `since`, `/send`, accepts invites). Create a normal bot account on the Matrix homeserver (e.g. `@ghostbot:matrix.ghostnode-labs.dev`, no admin rights), log in once to obtain an access token, then set:
    - `MATRIX_HOMESERVER` – e.g. `https://matrix.ghostnode-labs.dev` (https only; http only for localhost)
    - `MATRIX_TOKEN` – the bot account's access token (secret)
    - `MATRIX_ALLOWED_ROOMS` – optional, comma-separated room IDs/aliases; empty = every room that passes the checks below
    - Unencrypted rooms only; invites to encrypted rooms are declined (log hint), encrypted rooms are never served.
    - **🔞 protection (fail closed):** the bot never joins or answers in a room that has the room state `dev.ghostnode-labs.adult` (empty state key, any content), or that the website does not explicitly allow (signed `botapi.php` action `matrix.room_allowed`, only `allowed: true` passes). Any error or unknown answer counts as "no". Rooms that clearly fail are left; invites are declined. Needs `BOT_SSO_SECRET` (same as the website link) – without it the bot refuses all rooms.
  - **Telegram** – `telegram.js`, Bot API via `fetch` (`getUpdates` long-polling, `sendMessage`). Create the bot with **@BotFather** (`/newbot`), then set `TELEGRAM_BOT_TOKEN` (secret). Optional: `TELEGRAM_ALLOWED_CHATS` (comma-separated chat IDs or `@names`), `TELEGRAM_API` (tests only). In groups the bot first asks the website (`telegram.chat_allowed`, fail closed; clear "no" = the bot leaves the group); direct messages and channels: DMs work, channels are ignored. 🔞 *** (details in `CHANGELOG-NSFW.md`).
  - Dashboard: new card **🌐 Plattformen** on the overview (Discord / GhostChat / Telegram: aus / verbunden / getrennt); `/health` lists the same states.

### New in 2.15.0
- 🔞 *** (details only for 18+ in `CHANGELOG-NSFW.md`). New optional environment variable `GN_STRIP_KEY` (🔞 ***; on the GhostNode server set automatically from `/etc/ghostnode/strip-bot.env`).

### New in 2.14.0 – 🔗 Discord × Nexus (VRC Nexus 9.9)
- **DC × VRChat Sync** (`nexuslink.js`): a Discord server can be linked with the VRChat group of the GhostNode group account. Only people who have linked **both** Discord and VRChat to their GhostID take part (matched by the website, never by names), and everyone can opt out. The bot sets Discord roles only (VRChat → Discord by default); VRChat roles are written only by the website. Dry run before switching on, a log of every change, at most 10 role changes per server and minute, never kicks or bans. Dangerous and 🔞 *** roles are never synced.
- **Supporter role**: GhostNode supporters (Ko-fi / website role) get the configured role automatically – only with their consent on the website; the bot removes only roles it gave itself.
- **Only for approved servers**: group sync, supporter role and the warn-list notice run only on servers the GhostNode owner has allowed on the website; the bot only ever asks about members of its own server.
- New commands: **`/wer-online`** (who of this server is in VRChat right now – only people who allowed it), **`/welt`** (VRChat world by ID, link or name), **`/melden`** (report someone quietly to the mod channel).
- Optional notice in the mod channel when someone joins whose linked VRChat account is on the Nexus warn list (no reporter, no evidence shown).
- Needs **Server Members Intent** in the Discord Developer Portal.

### New in 2.13.0 – 🤖 Automatik channels
- New dashboard tab **"🤖 Automatik"** (`devfeed.js`): per server, four automatic feeds, each with its own channel and on/off switch:
  - **🚀 Releases** of the configured GitHub repos (release notes shortened, never 18+ lines),
  - **🐙 GitHub feed**: pushes (compare link; latest commit message when a token is set), pull requests opened/merged/closed, issues opened/closed – at most 5 per repo and round,
  - **✅ CI status**: GitHub Actions results, only when a workflow switches green ↔ red,
  - **📡 Server status**: GhostNode services from the website's `status.php?format=json`, only on changes.
- Optional DM to the **server owner** (Discord's own owner, no IDs stored) when a build turns red or a service goes down.
- First run only remembers the current state (no flood of old posts); seen IDs are kept per server.
- GitHub polling is shared by all servers and uses ETags; without a token every 20 min (GitHub allows 60 requests/hour), with an optional read-only `GITHUB_TOKEN` environment variable every 5 min. When GitHub's quota is used up the bot pauses until the reset instead of retrying.
- Repos are set in the dashboard (default: the GhostNode repos); a "Test" button posts a sample message.

### New in 2.12.5
- New built-in layout variant **"GhostNode Dev 🔞"** – 🔞 *** (details only for 18+ in `CHANGELOG-NSFW.md`). The normal "GhostNode Dev" layout is unchanged.

### New in 2.12.4
- Applying a layout is **patient with Discord rate limits** (e.g. a channel may only be renamed twice per 10 minutes): the bot waits the time Discord asks for (up to ~11 min per step) instead of aborting. Long runs continue in the background; the dashboard shows "⏳ läuft …" / the waiting time under "Letztes Anwenden" and refreshes itself.

### New in 2.12.3
- Built-in layout **"GhostNode Dev"** restyled: decorated category names (`˚₊‧ 👻 COMMUNITY ‧₊˚`), channels as `✧💬┃allgemein` (voice: `✧ 🎧 ┃ Dev-Talk`), separator roles (`‧₊˚ ━━ TEAM ━━ ˚₊‧`). Earlier names stay as aliases, so applying it renames instead of duplicating.

### New in 2.12.2
- Layouts on servers **without the Discord Community feature**: announcement, forum and stage channels are created as text/voice channels instead of failing with "Invalid Form Body"; the preview says which ones and how to enable Community.
- Discord errors now name the rejected field (e.g. `type: …`), so a failed step is easier to understand.

### New in 2.12.1
- New built-in layout **"GhostNode Dev"** (`layouts/ghostnode-dev.json`) for the developer server: info, community (help/ideas forums), development channels per project, tests (bug-report forum, beta), automatic feeds, voice/stage, private team area. Appears under "🧱 Layout → Fertige Layouts".
- Dashboard: an expired login (e.g. after a bot restart) now says so clearly with a "Neu anmelden" link instead of "Bitte anmelden." in every card.

### New in 2.12.0 – 🧱 Server layouts
- **`/layout export | vorschau | anwenden | rueckgaengig`** and the dashboard tab **🧱 Layout**: describe categories, channels and permissions as JSON (format `ghostnode-discord-layout` v1, see `docs/discord-layout-v1.md`), export the current server, preview every change, apply, and undo the last apply.
- **Never deletes:** existing channels are matched by name or alias (emoji and separators ignored) and renamed/moved; a backup snapshot is stored before the first change. Undo restores names, positions and permissions and only removes channels the apply created while they are still empty.
- **Safety:** needs *Manage Channels* + *Manage Roles* and passes the same per-channel and role-order checks as the server tools; layouts with administrative permissions only by the server owner after explicit confirmation; exports contain no IDs and only channels the exporting person can see. 🔞 ***
- **Marketplace:** layouts can be loaded by id from the website's new marketplace category „🏗 Discord-Layouts“ (signed `layouts.get`), and the bot ships a built-in tidy layout for the GhostNode server (`layouts/ghostnode.json`).

### New in 2.11.0 – Social feeds, GhostNode bans and website logs
- **`/reddit subreddit sortierung [zeitraum]`**: one random post (no repeats) as an embed with a "Noch einer" button and subreddit autocomplete. 🔞 *** only through the single gate in `adult.js`; otherwise `nsfw=0`.
- **Feed auto-posts** (in the existing auto-post card, next to RSS and image sources): Reddit, Bluesky, Mastodon and YouTube via the Social API; interval from 10 min, de-duplicated by post id, optional own message template (`{title} {url} {author}`).
- **Setup:** `SOCIALAPI_KEY` (required), `SOCIALAPI_URL` (default `http://127.0.0.1:18094`); optional owner access `SOCIALAPI_OWNER_KEY` + `OWNER_ID` – used only for the bot owner in DMs or on servers she enabled in the dashboard. Keys are never logged.
- New module `social.js`; tests in `test/social.test.js` (mocked fetch only).
- **GhostNode bans from the website** (signed `/siteapi`, action `ban`): bans issued by the GhostNode team apply on the website's server and on every server that switched on **„GhostNode-Banne übernehmen“** (Dashboard → website tab, off by default, needs *Ban Members*). The bot remembers which bans came from GhostNode (`gn-ban-…`); an unban only lifts those, never manual bans. Temporary bans are lifted automatically when they expire (stored, survives restarts). Missing *Ban Members* or a bot role below the member is reported as an error; every action lands in the mod log.
- **Website log in Discord** (action `log`): audit and event entries from the website are posted as embeds (colour per level, max. 10 per message, or one summary embed with up to 50 lines). The channel must belong to a server the bot is on; mentions are never sent. 🔞 ***

### New in 2.10.0 – 🛡️ Check-in
- `/checkin` opens a form (event name, date/time, place, extra info) and posts an embed with the buttons ✅ on time · 🕒 later / on call · ❌ unavailable · 📝 reason / edit. Counts update live; a thread on the post keeps a running summary (and optionally a change log).
- Dashboard tab „🛡️ Check-ins“: full form (own title/intro, channel, mention role, answer roles, close time, thread name), templates, active check-ins (details, edit, close/reopen, reminder for people who have not answered, delete), CSV export and defaults (channel, check-in role, logging, thread auto-archive).
- Closed check-ins are pruned after 30 days, at most 50 open check-ins per server.

### New in 2.9.0 – security update
- **Role protection:** roles the bot hands out automatically (auto roles, level rewards, role buttons, `/rollenmenue`) must sit below your own highest role and below the bot's role; roles with moderation or admin rights need the server owner's explicit approval and are checked again every time they are given.
- **Live permission checks:** the dashboard checks "Manage Server" live with Discord (writes always fresh, reads at most 60 s old) instead of trusting a cached login for days.
- **Safe feeds:** RSS auto-posts only fetch public addresses (no internal networks, redirects checked one by one, size and time limits).
- 🔞 ***

### New in 2.8.0
- **One bot for everything:** the website's own "website bot" (HTTP interactions endpoint `discord.php?interactions`, own token) is merged into this bot. Its slash commands and buttons now run over the gateway; nothing was dropped:
  - new: `/countdown`, `/termine`, `/online`, `/wo`, `/rechne`, `/wetter`, `/waehrung`, `/bild` (tag suggestions, "one more" button) and own slash commands per server,
  - merged into existing commands: `/würfel` → `/wuerfel` (+ `anzahl`), `/münze` → `/muenze`, `/wähle` → `/auswahl`, `/zufallszahl` → `/zufall`, `/server` → `/info server`, `/info` → `/info nutzer`, `/umfrage` (+ native Discord poll with `stunden`, `mehrfach`, up to 10 answers), `/erinnerung` (+ clock/date input), `/8ball`, `/avatar`, `/hilfe`,
  - role-button panels and `/rollenmenue` are one feature (dashboard: **Roles & Tickets**), welcome/goodbye/auto-role are one feature (+ embed option),
  - auto-posts (RSS and image sources) and the website's default channel ("share to Discord" from VRC Nexus, gallery) live in the bot.
- **Website → bot API** (`POST /siteapi`): signed with a key derived from `BOT_SSO_SECRET` (`siteapi-v1`), timestamp + nonce; the website uses it for sharing, the Discord widget and the one-time takeover of the website bot's settings (idempotent; the website keeps a backup copy).
- 🔞 *** (details only in `CHANGELOG-NSFW.md`).
- Dashboard: new tabs **Website commands** and **Auto-posts**, role-button editor, welcome embed; audited in default and Warm theme at 1440 and 420 px.

### New in 2.7.0
- **One place for Discord:** the website's Discord-Zentrale is merged into this dashboard – messages with embed builder and polls, scheduled messages, members & moderation, channels, invites, threads, webhooks, roles, server events with the GhostNode calendar, emojis & stickers, bans, audit log and Discord's native AutoMod rules, all in the dashboard design (4-column grid, default and Warm theme).
- Every new action checks the signed-in person's own Discord permission on that server (channel overwrites, role hierarchy); the base requirement stays *Manage Server*.
- Scheduled messages are sent by the bot itself (no cron URL); messages planned in the old Discord-Zentrale are taken over automatically the first time someone with *discord.manage* on the website opens **Scheduled** (they are sent only once, by the bot, from then on).
- New signed website API client (`siteapi.js`) for calendar and countdowns – no new secret, key derived from `BOT_SSO_SECRET`.
- Sidebar grouped into Server / Protection / Community; dialogs open as a card inside the content area so the sidebar stays visible.

### New in 2.6.2
- Dashboard follows Apple HIG principles: text at least 12 px, muted text at least 4.5:1, one system UI font stack plus one mono stack, hit targets of 28 px (44 px on touch), labelled icon-only buttons, keyboard-operable chips and server cards, visible focus ring, underlined links in running text, blur only on the header, and support for reduced motion / reduced transparency / more contrast / forced colors.
- Optional **Warm** theme (switch in the dashboard header, remembered in the browser, applied before first paint); the dark GhostNode look stays the default.

### New in 2.6.1

- Dashboard uses the full width; card grids stack without gaps (masonry).

### New in 2.6.0

- Music: if YouTube refuses a track through Lavalink, the bot now asks **yt-dlp** for the audio stream address and plays it through Lavalink (streaming only, nothing is saved); the title stays the same. Only if that fails too, the SoundCloud fallback from 2.5.1 is used. Set up automatically by the root script (`ghostnode update` / `ghostnode bot`: installs yt-dlp and ffmpeg and keeps yt-dlp up to date). Optional cookies of a secondary Google account: put them as `/etc/ghostnode/yt-cookies.txt` (Netscape format) on the server and run `ghostnode bot`.

### New in 2.5.1

- Music: when YouTube refuses a track (“This video requires login”), the bot plays the same title from SoundCloud instead. Failures are reported once in short form (no stack traces), repeated failures are skipped silently, and after 8 failed tracks in a row the queue stops. Server admins can sign the music service into YouTube with `ghostnode musik-login` (root script).

