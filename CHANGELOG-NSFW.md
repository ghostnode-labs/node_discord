# GhostNode Discord bot – 18+ changelog

This file holds the details of the 18+ area. The public README only says "🔞 ***".
The bot never generates sexual content itself. Images only come from the image sources the website already offered (the website keeps its filters, forced blacklist and API keys). Minors are never involved: every member without website "Verified 18+" is excluded everywhere.

### 2.26.0 – 🔞 Protection in the new platform functions

- Channels & roles, tickets, emotes and templates only work on rooms and groups that pass the existing checks; 🔞 rooms (`dev.ghostnode-labs.adult`), 18+ Telegram groups and encrypted rooms never appear, without any notice.
- A newly created room is checked (invite-only, unencrypted, not 🔞, approved by the website) before anyone is invited; otherwise the bot leaves it again.
- Tickets: protection commands (`/safeword`, `/ampel`) always come first and are never passed on. A team group that turns 18+ is dropped and its open tickets are closed.
- Templates: channels with `nsfw`, whole categories containing one, hidden parts and names marked 🔞, nsfw, 18/18+/ab18 (as a word of their own) and similar are left out and only counted.
- Uploaded pictures (avatar, emotes) are only cleaned technically; the content is the owner's responsibility.

### 2.25.2 – 🔞 Protection follow-up

- **Old ping roles:** known roles are removed first, the member list is read afterwards. The read only counts as done on success or HTTP 403; otherwise it is tried again (from the tick with a growing pause, 1 to 60 minutes; logged once). Changing the ping roles in the dashboard resets it.
- **Giving a role without an answer:** if the call hangs for more than 20 s, or ends unclearly (no 4xx), while a stop is set (safeword, red light, panic, switch-off, removal), the note is restored and the role removed again (18+ role and ping roles).
- **Telegram `/ampel rot`** works at once in every chat, like `/safeword`. „🔴“, „red“, „stop“, „stopp“ after `/ampel` also mean red. `/stop` and commands for other bots do nothing.
- **Replies to red and safeword** (also late ones): detailed only in private chats and in 18+ groups; in other allowed groups just „🔴 Verstanden – du bist pausiert.“; elsewhere nothing. All other `/ampel` input stays silent in normal groups; a late „aus“ there pauses without a reply. The global command list describes `/safeword` without any 18+ hint.
- **Reply brake** per chat, person and colour (the same answer at most every 10 s); a change of colour resets it (red – green – red gets both red answers); the effect is never throttled.
- Punctuation right after `/safeword` or `/ampel` (also with @botname) works like without it.
- **Panic across servers:** known roles are removed on all servers first (and Telegram members removed), only then the member lists are read.
- **Reading the light:** the whole text is read before shortening; 🛑 ⛔ 🟥 count as red; yellow, off and green only with nothing but „.“ or „!“ behind them.
- **Telegram captions, edited, forwarded and anonymous messages:** they can only protect (red, safeword), never loosen or run other commands. Writing as the group or a channel gets a neutral, throttled hint to send a private message.
- **Replies:** at most 5 per person in 10 s across all colours. Red and safeword texts say they apply on Telegram and name Discord as a separate step.
- **Saved at once:** Discord red and safeword are written to disk immediately, together with the pending ping-role removal (made up after a restart).
- **Robustness:** a broken server file no longer stops the tick or panic for other servers; a late refusal no longer removes the note of a newer successful grant; panic removes Telegram members while the Discord removal runs; the member list is read once more (the 2.25.1 marker could be set after a failed read).
- Tests: `test/onebot.test.js`, `test/telegram18.test.js` (mocked).
- **Join requests** always do a fresh check first, so red light or safeword on Discord also stops the first request after a restart; if the check fails, the request is declined.
- **Discord replies** to red and safeword now say that the pause applies to this server only.

### 2.25.1 – 🔞 Protection follow-up

- **Removing roles:** the note about a given role is only deleted once the role is really gone (or role/member no longer exist); otherwise the tick tries again with a growing pause (1 to 60 minutes). A role is noted before it is given. Self-taken 18+ ping roles are noted too and removed on panic, switch-off or lost verification, even if they were since removed from the settings.
- **Right before sending** (also after a rate-limit wait): website posts, own 18+ commands, `/grenzen` shown in the channel (the shown person is checked too), announcements and their buttons. Tag suggestions are checked again after the query. Applying a layout with 18+ channels stops at panic or switch-off.
- A late older "verified" answer no longer overwrites a newer "no".
- Telegram: „rot“ anywhere as a word means red (case and punctuation ignored); yellow, off and green only when they stand alone. A red older than 10 minutes really sets red; an old „aus“ never lifts a red (it pauses like a safeword); old green/yellow do nothing. `/ampel gruen` during the own `/nsfw` gets a short answer. (Discord offers fixed choices only.)
- **One after another per person:** giving, removing and ping roles are queued; the stop mark is set at once, a hanging call holds the queue for at most 20 s, and a late removal never forgets a newer grant.
- **Role changed in the dashboard:** the role ID is noted per person; removal takes every noted role (also after the setting was changed or cleared).
- A retried removal keeps the role if 18+ is on again and the person is verified. A newly taken ping role cancels an old pending ping removal. Pending removals appear in the data export; leftovers are cleaned up; only the first failure and the success are logged. An RSVP stopped by a safeword is taken back. At the first panic or switch-off, people who already hold a configured 18+ ping role are read once from the member list (needs the members intent; otherwise noted in the log).
- A broken settings entry falls back to the default (never "on") and no longer stops the tick for other servers.
- Only one removal run per server at a time: with several hundred members the runs no longer slow each other down.
- Tests: `test/onebot.test.js`, `test/telegram18.test.js`, `test/layout.test.js` (mocked).

### 2.25.0 – 🔞 Whoever waited checks again

- **Old bug:** `/ampel gruen` (Discord and Telegram) waited for the website and then overwrote a `/ampel rot`, `aus`, `gelb`, safeword or panic that had arrived meanwhile. Now every change counts per person (and per server / panic); a late result only applies if nothing changed. The own red light is no longer removed while the check is still running.
- The same rule for: the gate itself (`check`, `tgCheck` look again after their queries), `/verifizieren` and the 18+ ping roles (not given, or taken back), Telegram join requests, the website panic state (a late older answer no longer switches 18+ back on), the verify caches, dashboard save "on" versus "all 18+ off", announcements, the light board, 18+ auto posts (also resume/save in the dashboard).
- **Right before sending:** `/nsfw`, "one more", `/reddit` 18+ posts, `/ghoststrip` and auto posts are checked once more without waiting (also before every rate-limit retry). On Discord a blocked reply is only visible to the person.
- Telegram: red and off take effect the moment they arrive; `/nsfw` and `/ampel gruen` in the fast lane are limited (8 at a time, one per person, nothing is queued); safeword, red, yellow and off are never limited.
- Fixed on the way: the per-server 18+ settings object was copied on every read, so values written after a query could be lost.
- Tests: `test/telegram18.test.js`, `test/onebot.test.js` (mocked).

### 2.18.1 – 🔞 Log in plain text in age-restricted channels (owner, 2026-12-20)

- `siteapi` action `log` (`sitemod.js` → `siteLog`): the website may add a `klartext` part to each 18+ entry. The bot posts it as real text **only** when the request is a 18+ send (`nsfw: true`) and the target channel is confirmed age-restricted by a live `GET /channels/<id>` at send time. Otherwise the entry stays „🔞 ***“; a channel without the flag is refused (`kanal_nicht_18`, nothing posted); a failing channel check is an error (nothing posted, the website retries). `klartext` is dropped for every normal stream.
- Review (2026-12-20): real text also needs 18+ to be on (website panic state from `adult.siteState()`, set at once by `nsfw_off`; check failing → masked). The "real text" mark is an internal symbol, so a `clear` field in the request can never lift the mask. The website sends `detail` only for checked actions (never proof notes, ID-check reasons, application answers or reporter IDs), drops queued 18+ entries on panic and when the 18+ channel changes, and only a 🔞 18+ moderator can pick the channel.
- Tests: `test/banlog.test.js` (real text, digest, masked without `klartext`, lost flag, failed check, normal stream, injected `clear`, panic).

### 2.18.0 – 🔞 Telegram: 18+ groups only by invitation through the website (owner, 2026-12-20)

- **Join requests only:** the 18+ groups (`TELEGRAM_ADULT_CHATS`) use invite links with *join request* (`creates_join_request`). The bot handles every `chat_join_request` in `adult.js` (`tgJoinRequest`; `telegram.js` only executes via `tgBind`) and asks the website (`telegram.join18`, signed): linked GhostID, Verified 18+, not banned, panic off and an **active per-person unlock** created on the website's 18+ side (1–24 h). Approve only on `approve: true`; otherwise decline and send the person a short neutral reason. Website unreachable / no site connection / own red light or safeword / bot account → decline (fail closed). Requests from other groups are never touched. Chosen over one-time invite links because the bot sees who joins and checks that person at that moment; a forwarded link alone gets nobody in.
- **Removal:** the bot remembers whom it saw in the 18+ groups (`data/telegram18.json` → `members`: group → Telegram ID → time; approved requests, messages, `chat_member` updates). Every 5 minutes (from `tick`, first run right after start), on the website's `tg18_sync` push (unlock ended) it asks `telegram.members18` (up to 200 IDs per call) and removes everyone the website does not return (`banChatMember` + `unbanChatMember only_if_banned`, so a new request is possible later). The website exempts the owner only from the timer (panic, lost Verified 18+, ban still remove her). No valid answer → nobody is removed until the next successful check.
- **Panic:** the pushed `nsfw_off` removes all remembered members at once, without asking the website. Polled panic: `telegram.members18` returns nobody → all removed.
- Someone who shows up in an 18+ group without a request (added by an admin, old link) is checked at once and removed if the website does not confirm. Group admins and the creator are never removed (Telegram does not allow it anyway).
- `getUpdates` now also asks for `chat_join_request` and `chat_member` (the bot must be admin in the 18+ groups with „Add members/Invite users“ and „Ban users“).
- Tests: `test/telegram18-einladung.test.js` (mocked Telegram API and website): approve/decline, DM on decline, fail closed, foreign group untouched, safeword, reconcile with ban+unban, no removal without a valid answer, panic, admins kept, joined without request → removed, 5-minute schedule. Website: `tools/tests/tg18_test.php`.

### 2.18.0 – 🔞 Telegram (allow-list)

- **Commands on Telegram** (`telegram.js` → `adult.js` only; `telegram.js` has no 18+ check of its own): `/nsfw [quelle] [tags]` – the same website image sources as the Discord `/nsfw` (default e621; first word may be one of e621, rule34, gelbooru, danbooru, yandere, konachan, waifuim, waifupics), rating „nsfw“. `/ampel gruen|gelb|rot|aus` and `/safeword` (60 min pause) as on Discord. Not mirrored (Discord-only by design): `/verifizieren` (role), `/18plus-ping` (roles), `/grenzen` (cards are stored per Discord server), `/ghoststrip` (the website's stripapi identifies people by Discord ID), 18+ custom commands, announcements.
- **Allow-list `TELEGRAM_ADULT_CHATS`** (comma-separated chat IDs or `@names`; on the GhostNode server `GN_BOT_TELEGRAM_CHATS18` in secrets.env → bot.env). Only groups/supergroups on this list; **empty = nowhere** (fail closed). Direct messages and channels never, even if listed. In every other chat the bot stays silent (no answer at all). The group must additionally be allowed for the bot in general (`TELEGRAM_ALLOWED_CHATS` / website `telegram.chat_allowed`).
- **Gate per request:** website panic off (`nsfw_state`, 2 min; pushed `nsfw_off` clears it at once) → not paused → linked GhostID is Verified 18+ with NSFW on (website `telegram.verify18`, cached 10 min; error/unclear answer = no) → not paused. Checked again after the image request. Pause = own Telegram red light / safeword, or red light / safeword of the same person on any Discord server (the website returns the linked Discord ID only for verified accounts).
- **Linking Telegram ↔ GhostID** comes from the website's „Login mit Telegram“ (GhostID; website branch `work/tg-login`, `ghostid_by_telegram`). The bot has no link command of its own and never accepts a self-claim; without a link → no 18+ with a hint to link on the website.
- **No previews:** link previews are disabled for every message; no inline mode (the bot only receives `message` updates); no buttons. `/nsfw` and `/ampel` appear in Telegram's command menu only in the allow-listed groups (`setMyCommands` with chat scope), never globally.
- Own custom commands (`/befehl neu`) cannot use the names `nsfw`, `ampel`, `safeword`.
- Data: `data/telegram18.json` (red lights, safewords, short audit; written atomically). Website audit only in the 18+ log.
- Tests: `test/telegram18.test.js` (mocks only); website `tools/tests/tg18_test.php`.

### 2.15.0 – 🔞 GhostStrip (closed website API)

- **`/ghoststrip [anzahl]`** (`adult.js`, registered with Discord's `nsfw` flag): shows up to 5 newest GhostStrip posts (18+ Darkroom / Pixelfed) whose authors opted in on the website. Only through the one 18+ gate: website panic off, 18+ switched on for the server, age-restricted channel, Verified 18+, not paused by red light or safeword. The website checks the same member again (linked account, `nsfw.browse`, Verified 18+, Darkroom gate, 2FA on the account) and returns nothing during panic, maintenance or when GhostStrip is off.
- **Visible only to the asking member** (deferred ephemeral reply). No channel feed on purpose: in a feed every member of the channel would see the posts without their own check. (Open question for the owner if a feed is wanted.)
- **Default: links only.** Every post is an embed with name, username, a short caption and a link to `https://<website>/strip.php?p=<id>` – the page behind the website's gate (NSFW gate + Darkroom gate + 2FA). Links that do not point there are dropped; no Darkroom URL is ever shown.
- **Image preview** only when the server switches it on (dashboard → 🔞 18+ → „/ghoststrip: Bild-Vorschau in Discord“, default off, needs the 18+ right) **and** the website owner allows Discord previews. The image is then uploaded to Discord (US provider, CLOUD Act) as an attachment of the ephemeral reply and cannot be recalled by a later opt-out – the dashboard says so.
- Review fixes: requests without a channel are refused; red light and safeword are checked again after the image fetch; shown ephemeral answers are deleted while the interaction token lives (~14 min) on red light, safeword, panic (website or dashboard) or 18+ switched off for the server.
- **Own key:** `GN_STRIP_KEY` (environment only; on the GhostNode server from `/etc/ghostnode/strip-bot.env`, 0640 root:gn-bot, loaded as an optional second environment file). Not derived from `BOT_SSO_SECRET`; requests to `stripapi.php` are signed with HMAC-SHA256 over `gn-strip-v1|` + body (`X-GN-Strip`), with timestamp and one-time nonce (`siteapi.js createStripApi`). Without the key the command says it is not set up.
- Tests: `test/strip.test.js` (mocks only).

### New in 2.12.5

- **Built-in layout "GhostNode Dev 🔞"** (`layouts/ghostnode-dev-18.json`): the developer layout plus a hidden category "˚₊‧ 🔞 AFTER DARK ‧₊˚" (updates, 18+ dev, toys, 18+ tests, assets, chat). Every channel is age-restricted (`nsfw: true`), `@everyone` is denied `ViewChannel`, only the server's configured 18+ role (layout key `adult`, no second role is created) can see it. Applying needs the bot's 18+ gate switched on for the server and the dashboard with Verified 18+ + NSFW right (unchanged rules of `adult.js`/`layout.js`). The plain "GhostNode Dev" layout stays free of 18+.

### New in 2.11.0

- **Website log (`/siteapi` → `log`) with `nsfw: true`:** posted only when the target channel is age-restricted (Discord `nsfw = true`, read fresh from Discord); otherwise the bot answers `{ "error": "kanal_nicht_18" }` and posts nothing. 18+ entries (stream flag, entry flag `nsfw` or an 18+ area) never show any detail – title and text are only "🔞 ***", in any channel and in the summary embed.

### New in 2.9.0

- **Verified 18+ only from the own website profile:** the bot keeps asking the website (`verify18`); since website 9.4 it only answers yes for a status the member confirmed on their own GhostNode profile (`me.php#age`). Rejection texts now point there.
- **18+ role and ping roles** go through the new role protection: must sit below the configurer's and the bot's highest role, no moderation/admin rights without the server owner's approval, checked again on every grant (`/verifizieren`, `/18plus-ping`).

### New in 2.8.0

**One gate for everything 18+** (`adult.js`, used by every 18+ feature, including the former website bot's image command and auto-posts):
1. **Website panic switch** – the bot asks `botapi.php` (`nsfw_state`, cached 2 min). If the website says off, cannot be reached or the connection is not set up, 18+ counts as **off**. The website also pushes the switch to the bot at once (`/siteapi` → `nsfw_off`): all 18+ roles granted by the bot are removed and all 18+ auto-posts are paused.
2. **Per-server switch** – off by default. The dashboard button **"🛑 Alles 18+ aus"** (Moderation and 18+ tab) can be used by anyone with *Manage Server*, removes the bot-granted 18+ roles and pauses 18+ auto-posts.
3. **Age-restricted channel** – only channels Discord marks `nsfw = true` (threads inherit from the parent). `/nsfw`, `/ampel` and `/18plus-ping` are also registered with Discord's `nsfw` flag.
4. **Member** – the linked GhostNode account must be Verified 18+ with the Nexus NSFW switch on (`verify18`, cached 10 min). Never a self-claim. A red light or a safeword pauses all bot 18+ features for that member.

**Who may configure:** only people whose website account is Verified 18+ **and** has the website NSFW permission (`nsfw.browse`). The website puts the right `nsfw18` into the signed SSO ticket; every 18+ change in the dashboard additionally asks the website live (`nsfw_check`, cached 1 min). Without it the 18+ tab, 18+ auto-posts, 18+ custom commands and 18+ sources are hidden and the server rejects the calls. Switching off, pausing, deleting and purging never need the 18+ right.

**Features**
- **18+ role via verification:** `/verifizieren` checks the member's website verification and grants the configured 18+ role. Re-checked every 30 min; revoked/expired verification removes the role (and the 18+ ping roles). Panic removes all bot-granted roles. Use the role as the gate for 18+ channels.
- **Consent light:** `/ampel grün|gelb|rot|aus` with a pinned live board in an age-restricted channel. Red is always possible and pauses every bot 18+ feature for that member and removes their 18+ ping roles; only the member can lift it.
- **Safeword:** `/safeword [hinweis]` works in every channel (also when 18+ is off): ephemeral confirmation, quiet notice to the configured team channel (optionally calling a care role), pause of all 18+ features for that member (5–1440 min, default 60). The optional note only goes to the team channel, never public.
- **Limits card:** `/grenzen setzen|anzeigen|loeschen` – a short limits/likes card stored in the bot data; only the member can write or delete their own card. Viewing needs Verified 18+; public only in age-restricted channels (`oeffentlich`), otherwise ephemeral. Cards of paused members are not shown. *Skipped:* import from the Nexus 18+ profile – the website has no opt-in API for it yet.
- **Opt-in pings:** `/18plus-ping rolle:…` toggles one of the configured ping roles (only verified members, only in age-restricted channels).
- **Announcements with RSVP:** dashboard → 18+ → announcement in an age-restricted channel that `@everyone` cannot see (checked), mentions the 18+ role, buttons ✅/🤔/❌ only for verified, non-paused members.
- **Image command and "one more" button** (from the former website bot): `/nsfw [tags] [quelle] [inhalt]` with tag suggestions – now behind the full gate (before: anyone in an age-restricted channel). Sources: e621, Rule34, Gelbooru, Danbooru, Yande.re, Konachan, waifu.im, waifu.pics; default source per server (18+ right needed).
- **18+ auto-posts:** image sources with rating NSFW/questionable/explicit/all only into age-restricted channels, only while the gate is open; if the channel loses the flag or 18+ is switched off the post pauses itself. Imported website auto-posts with 18+ content always arrive **paused**.
- **18+ custom slash commands** (flag "nur in altersbeschränkten Kanälen") – registered with Discord's `nsfw` flag, gated, editable only with the 18+ right.
- **Website gallery → Discord:** posting an 18+ image from `nsfw.php` goes through the bot and the same gate (age-restricted channel of the website's server, 18+ on).
- **Mod tools:** audit log of all 18+ changes (who/what, last 200), purge of all 18+ posts of the bot, emergency off.
