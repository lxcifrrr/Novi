# NOVI ✦ your all-in-one server companion

discord.js v14 · no database setup (data lives in `data/db.json`)

> **Roadmap update:** NOVI now also has AI chat, schedules (reminders/birthdays), social profiles, creator tools, automod, achievements,
> server insights, polls, suggestions, voice rooms, custom commands and settings. See **`docs/ROADMAP_AUDIT.md`** for the full
> feature-by-feature status, and the sections below for setup.

## three ways to talk to NOVI
| style | example |
|---|---|
| slash | `/help` |
| prefix | `n!help` (change with `PREFIX` in `.env`) |
| mention | `@NOVI help` |

Every command works all three ways. Don't want to type `n!`? Set your own prefix with `/selfprefix set .` (then `.help`, `.fm`, `.bal`…). It follows you into every server, and `n!` + @NOVI keep working. `n!help <command>` shows usage, e.g. `n!help ban`.
Multi-word values that are followed by other options need quotes: `n!giveaway start "Nitro Classic" 1h 2`.
Handy aliases: `n!bal`, `n!lb`, `n!av`, `n!ui`, `n!mute`, `n!clear`, `n!sc`, `n!ec` …

## sections
- 💎 **economy** — `/balance /daily /work /deposit /withdraw /pay /bet /slots /richest` (stardust ✦)
- 🎮 **entertainment** — `/8ball /coinflip /roll /choose /ship /rps /rate /hug /pat`
- 🎧 **music (last.fm)** — `/login` `/fm` `/recent` `/plays` `/profile` `/topartists` `/toptracks` `/topalbums` `/chart` `/whoknows` `/whoknowsalbum` `/whoknowstrack` `/scrobbleleaderboard` `/lastfm` `/fmremove`
- 👥 **community** — `/rank` (image **rank cards**), `/rankcard` (pick your color), `/leaderboard`, starboard ⭐, welcome/goodbye & autoroles (set up by staff)
- 🔧 **utilities** — `/help /ping /avatar /userinfo` (image profile card) `/uicustom` `/serverinfo /about /selfprefix`
- 🛡️ **staff** *(only for people with moderation permissions)* — `/staff-menu`, `/staff-console`, `/ban /unban /kick /timeout /untimeout /warn /warnings /clearwarns /purge /lock /unlock /slowmode`, `/config`, `/ticket`, `/giveaway`, `/embed`, `/createembed`
- 🧪 **developer** *(only for ids in `DEV_IDS`)* — `/dev-menu`, `/error-console`, and `/dev` → `stats` `guilds` `guild` `reload` `toggle` `blacklist` `give` `reset` `say` `status` `db-export` `restart` `test-error`

## profile card — `/userinfo` (`n!ui`)
`/userinfo [user]` draws an image card: avatar with a dotted ring, name, @handle · id, and created / joined / join position / access / nickname / top role. Buttons: 📜 **History** (username, display-name and nickname changes novi has seen) and 🏷️ **Roles**.
`/uicustom` lets everyone style their own card: **6 themes** (cosmic · sakura · midnight · aurora · sunset · mono), **ring** (dots · glow · plain), an **accent color**, and a **custom background image** (direct png/jpg/webp link + how dark it is). Other people see *your* style when they look you up.
Fancy unicode names (𝘕𝘰𝘸 → Now) are converted to plain letters and emoji are dropped so nothing turns into boxes. Background links are fetched safely (public hosts only, 6 MB max). If a background is inappropriate, a developer can wipe it with `/dev reset <user> profile card`.

## embed builder — `/embed create <name>`
A button + form builder with a live preview: **title & text · author · footer · images · color · fields · timestamp**.
Changes save automatically. Then `/embed send <name> [channel]`, `/embed edit`, `/embed update <name> <message link>` (replace an embed NOVI already sent),
`/embed copy` (save the embed from any message), `/embed code` (JSON), `/embed list`, `/embed delete`.
`/createembed` sends an embed straight from JSON code or a `.txt`/`.json` file. Variables: `{user}` `{user.name}` `{user.avatar}` `{server}` `{server.icon}` `{count}` `{newline}`.
Use a saved embed for welcomes: `/config welcome embed <name>` (same for goodbye).

## last.fm (like .fmbot)
1. Get a free API key at https://www.last.fm/api/account/create and put it in `.env` as `LASTFM_API_KEY`.
2. Members run `/login <last.fm username>` once (`/fmremove` to disconnect).
3. `/fm` (also `n!fm`, `n!np`) shows what you're listening to — modes: embed, mini, text. Look at someone else with `@user` or `lfm:username`.
4. Time periods: weekly · monthly · quarterly · half · yearly · alltime. `/chart` makes a 2x2–5x5 album cover grid (covers come from iTunes).
5. `/whoknows` (artist), `/whoknowsalbum`, `/whoknowstrack` rank everyone in the server who linked last.fm. `n!wk`, `n!wka`, `n!wkt`.
### customize your fm — `/fmcustom` (also `n!fmcustom`)
Design your own `/fm` with a script. Presets: minimal · card · stats · buttons — or write your own in the editor (`✏️ write script`), preview it with real data (`👁️ preview`), `♻️ reset` any time.
```
{container}{color: none}{image: https://…}{section: now playing{newline}[{lastfm.track}]({lastfm.track.url}) && thumbnail: {lastfm.album.cover}}{text: scrobbles: {lastfm.scrobbles}}{separator}{button: profile && url: {lastfm.user.url}}
```
- Blocks: `{container}` `{color: #hex|none}` `{image: url}` `{section: text && thumbnail: url}` `{text: …}` `{separator}` `{button: label && url: link}`.
- No `{container}`? You get a classic embed: `{title}` `{description}` `{url}` `{thumbnail}` `{image}` `{footer: text && icon: url}` `{author: name && icon: url}` `{field: name && value: text && inline: true}` `{timestamp}` `{content}`.
- Variables: `{lastfm.track}` `{lastfm.track.url}` `{lastfm.artist}` `{lastfm.artist.plays}` `{lastfm.track.plays}` `{lastfm.album}` `{lastfm.album.cover}` `{lastfm.scrobbles}` `{lastfm.status}` `{lastfm.username}` `{lastfm.previous.track}` … plus `{user}` `{server}` `{newline}`. Tap **variables** in the panel for the full list.
- Your look is used whenever *you* run `/fm` (even when you look up someone else). `/fm mode:embed|mini|text` overrides it once.
- Discord CDN attachment links expire after a while — host images somewhere permanent.

Short names: `n!ta` `n!tt` `n!tab` `n!r` `n!p` `n!c` `n!sblb` `n!lfm`.

## three help menus, one design
| menu | who | open with |
|---|---|---|
| help | everyone | `/help` · `n!help` · `@NOVI help` |
| staff menu | people with moderation perms | `/staff-menu` · `n!staff` |
| dev menu | developers | `/dev-menu` · `n!devhelp` |

Each menu is compact: a title, a 🔥 popular row and one dropdown (categories with command counts). Category pages have numbered pages with ◀ ▶ and a `1/3` counter, 🏠 home and 🔎 search.
Staff and developers also get **🛡️ staff menu / 🧪 dev menu** entries in the dropdown to hop between menus in place. People never see menus they can't use.
`n!help ban` (or `/help command:ban`) shows usage, aliases and required permissions for one command.
The menus use Discord's newer message components, so they need discord.js ≥ 14.19 (already in `package.json`).

## staff console — `/staff-console` · `n!staff-console` · `@NOVI staff-console`
Interactive panel: server overview, recent cases, a **setup checklist** (what's configured / what's missing, incl. NOVI's own permissions), your staff command list, and a **member lookup** (warnings, cases, level, net worth).

## error console — `/error-console` · `n!error-console`
Every crash (commands, buttons, events, unhandled rejections) is analyzed and saved with an id like `E-3F9A21`:
- 🔎 **what happened** in plain english
- 📍 **where to look** — file, line and function, plus the command/user/server that triggered it
- 🛠️ **how to fix** — concrete steps (Missing Permissions → role hierarchy, Unknown interaction → `deferReply`, Invalid form body → which field, …)
- 🧾 raw error + trimmed stack

Users just see "something went wrong · error id `E-…`". Developers get the full report in `ERROR_LOG_CHANNEL_ID` (or a DM) and can mark errors resolved. Try it: `n!dev test-error`, then `n!error-console`.

## setup
1. Create an app at https://discord.com/developers/applications and add a bot.
2. **Bot → Privileged Gateway Intents:** enable **Server Members Intent** *and* **Message Content Intent** (needed for `n!` and `@NOVI` commands).
3. `cp .env.example .env` and fill in:
   - `DISCORD_TOKEN`, `CLIENT_ID`
   - `DEV_IDS` — your user id (developer tools + error alerts)
   - `DEV_GUILD_ID` — your private server (dev slash commands only appear there)
   - optional: `GUILD_ID` (instant command updates while testing), `ERROR_LOG_CHANNEL_ID`, `PREFIX`
4. Run:
   ```
   npm install
   npm run deploy   # register slash commands
   npm run brand    # (optional, once) set the bot avatar to the NOVI mascot
   npm start
   ```
5. Invite with scopes `bot` + `applications.commands` and Administrator (or Manage Roles/Channels, Ban/Kick/Moderate Members, Manage Messages, Embed Links, Attach Files). Keep NOVI's role above any roles it manages.

Tip: upload `assets/banner.png` as the app banner in the developer portal.

## notes
- Rank cards use `@napi-rs/canvas` (prebuilt binaries, installed by `npm install`) and the fonts in `assets/fonts`. If drawing ever fails, `/rank` falls back to an embed and the error lands in the error console.
- Replies that are "ephemeral" for slash commands (private errors, etc.) are sent publicly for prefix commands and auto-delete after 20 seconds.
- `/dev reload` hot-reloads command files; event handlers (welcome, xp, giveaway timers) need a restart.
- `/restart` (`n!restart`) and `/reload` (`n!reload`) post ONE embed that updates itself: "restarting…" → "✅ online! back after 12s" with ping/servers/commands (reload edits the same embed to "reloaded N commands"). Restart exits with code 1 so hosts/pm2/docker bring the bot back automatically — keep auto-restart on.
- `/dev restart` stops the process — your host needs auto-restart on to bring it back. `/dev db-export` DMs you the database file (private data!).
- There is deliberately no `eval` command: it would let anyone who ever gets into `DEV_IDS` run code on your host.

## welcome message variables
`{user}` `{user.name}` `{user.id}` `{server}` `{count}` `{count.ordinal}`

## customizing
- Colors, footer, tagline, sections: `src/lib/theme.js`
- Alias list: `src/lib/aliases.js`
- New command: drop a file in `src/commands/` exporting `{ category, commands, buttons?, events? }` — it's auto-loaded, gets prefix/mention support and shows up in `/help`.


## roadmap features — quick reference
Commands are grouped to stay under Discord's 100-command limit; the old-style names work as prefix shortcuts (`n!ask`, `n!remind`, `n!claim` …).

| area | slash | prefix shortcuts |
|---|---|---|
| 🤖 AI | `/chat` `/ask` `/ai summarise\|translate\|explain\|rewrite\|brainstorm\|personality\|clear\|settings\|server` | `n!summarise` `n!translate` `n!explain` `n!rewrite` `n!brainstorm` `n!personality` `n!clear-chat` `n!ai-settings` · `@NOVI hey!` |
| ⏰ schedule | `/remind` `/birthday` `/countdown` `/timezone` | `n!reminders` `n!reminder-delete` `n!event-remind` `n!time` |
| 💖 social | `/profile` `/rep` `/confess` `/marry` | `n!aboutme` `n!friend` `n!friends` `n!reputation` `n!socialcard` |
| 🎨 creator | `/creator caption\|bio\|username\|quote\|aesthetic\|prompt\|namegen\|writing\|idea` | `n!caption` `n!bio` `n!username` … |
| 🏆 achievements | `/achievements list\|badges\|quests\|claim\|streak\|milestones\|leaderboard` | `n!badges` `n!quests` `n!claim` `n!streak` `n!milestones` |
| 📊 insights | `/insights server\|members\|roles\|activity\|growth\|channels\|engagement\|dashboard` | `n!serverstats` `n!memberstats` `n!rolecount` `n!channelstats` `n!growth` |
| ⚙️ customization | `/settings` `/dashboard` | `n!theme` `n!language` `n!notifications` `n!privacy` `n!preferences` `n!reset-settings` |
| 🛍️ economy | `/weekly` `/beg` `/shop browse\|buy\|sell\|inventory` `/transactions` | `n!buy` `n!sell` `n!inventory` |
| 🎮 games | `/trivia` `/fact` `/meme` `/game wyr\|hangman\|numberguess` | `n!wouldyourather` `n!hangman` `n!numberguess` |
| 🎵 last.fm extras | `/fmstats artist\|track\|album\|taste\|weekly\|monthly` | `n!artist` `n!track` `n!album` `n!taste` |
| 💡 community | `/suggest` `/poll` `/voicemaster` | `n!suggest <idea>` |
| 🛡️ staff | `/automod …` `/modlogs` `/suggestion …` `/customcommand …` `/config levels reward-add` `/config trusted role` `/config currency set` `/config welcome card` | `n!antispam` `n!antilink` `n!antiraid` `n!wordfilter` `n!automod-status` `n!automod-test` |
| 🧪 developer | `/dev health\|cache\|sync\|logs\|debug` (+ everything before) | `n!dev health` … |

### AI setup
1. Get an API key from your provider (OpenAI, OpenRouter, Groq, Anthropic …).
2. In `.env` set `AI_API_KEY`. For Anthropic also set `AI_PROVIDER=anthropic`. For other OpenAI-compatible hosts set `AI_BASE_URL` and `AI_MODEL`.
3. Restart. `/dev health` shows whether AI is configured. Without a key, AI commands say they aren't set up (creator tools still work with built-in generators).

Privacy: only what a member sends to `/chat` or `@NOVI` is kept (and only if they leave memory on); it expires automatically and `/ai clear` deletes it.
Server insights store **counts only**, never message content.


## repost — `/repost <link>` (`n!repost <link>`, or reply to a message with a link)
Reposts a short video with a credit card (author, caption, views · likes · comments) and an "open original" button.
- **TikTok** and **X / Twitter** work out of the box (public lookup services).
- **Instagram, Reddit, YouTube Shorts, Facebook, Threads, Pinterest** need a downloader: set `COBALT_API_URL` (+ `COBALT_API_KEY` if it needs one) in `.env`.
- Videos are uploaded within your server's upload limit (10 MB, or more on boosted servers); HD is used when it fits, otherwise a smaller version.
- If a link can't be fetched, NOVI posts a Discord-friendly "embed fixer" link instead (vxtiktok / fxtwitter / ddinstagram / rxddit) — those third-party sites may not always work.
- Staff can switch it off with `/config repost toggle enabled:false`. The author is always credited; only repost content you have the right to share.


## lucide menu icons — `/dev icons sync`
The `/help`, staff and dev dropdowns can use [Lucide](https://lucide.dev) icons instead of plain emojis. Discord dropdowns can only show emojis, so NOVI draws each icon (from the `lucide-static` package, ISC license) and uploads it as one of the **bot's own application emojis** (`nv_…`), which work in every server.
1. `npm install` (adds `lucide-static`)
2. in Discord, as the owner: `/dev icons sync` (or `n!dev icons sync`)
3. open `/help` — the dropdowns now show the Lucide icons. `/dev icons status` shows what's synced; `/dev icons clear` removes them (menus go back to normal emojis).
Until you sync, everything keeps working with the normal emojis.


## `/dev exec` — run a command as someone else (developers only)
Test exactly what another member would see, with **their** permissions and identity.
- `n!dev exec @user <command>` — run `<command>` as that member. e.g. `n!dev exec @sam balance`, `n!dev exec @sam ban @x spam`
- `n!dev exec! <command>` — run it as the **server owner** (no mention needed). Also `n!exec` / `n!exec!`.
- The command's normal permission checks apply to the person you ran it as (a normal member can't `ban`). Cooldowns and "commands used" stats are skipped.
- Output goes to the channel as usual; anything *private* (DM-style replies) goes to **you**, not them.
- Every use is announced in the channel (`🎭 @you ran **daily** as @sam`) and logged (`/dev logs`, plus `db.global().execlog`). Developer commands can't be run through exec, and bots can't be impersonated.
- Interactive buttons/menus on the result belong to the person you ran as, so you can't click them.
- Want it owner-only? Set `EXEC_OWNER_ONLY=true` in `.env`.


## `n!role @user <role>` — toggle a role (staff, needs Manage Roles)
Gives the role; run it again and it's taken away. Type the role's **name** (any case, partial is fine if unique) or mention it: `n!role @sam Moderator`, `n!role @sam server booster`.
Safe by design: you can't hand out a role above your own, NOVI can't hand out one above hers, managed/bot roles and @everyone are refused, and you can't change a member who outranks you (the server owner bypasses the hierarchy). Each change is logged as a case (`/modlogs`) and in the mod-log channel.
