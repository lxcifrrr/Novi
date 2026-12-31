# NOVI — roadmap implementation audit

Status key: ✅ already in the bot before this update · 🆕 added in this update · 🔶 partly done / different approach · ⏭️ not built (reason given)

> **Slash-command cap:** Discord allows 100 global slash commands per app. The roadmap lists ~180 commands, so related ones are
> **grouped** (e.g. `/ai summarise`, `/achievements claim`, `/insights growth`). Every roadmap name still works as an `n!` / `@NOVI`
> shortcut (`n!ask`, `n!claim`, `n!reminders`, `n!clear-chat`, `n!serverstats` …). The bot now registers **98 of 100** global commands
> (+5 developer commands that only appear in your dev server).

## Foundation
| Roadmap item | Status | Notes |
|---|---|---|
| Slash + prefix + mention commands | ✅ | one code path for all three, plus personal prefixes (`/selfprefix`) |
| Permission levels (public → member → trusted → mod → admin → developer → owner) | 🆕 | trusted role (`/config trusted role`), moderation/admin via Discord perms, `DEV_IDS`, and `OWNER_ID` for owner-only dev controls |
| Per-command cooldowns | 🆕 | per-user, per-command, "give me a moment…" message; developers bypass |
| Error handling + developer error reports | ✅ | error console with what/where/how-to-fix; unchanged |
| Persistent database | 🔶 | JSON store with atomic writes (single process = race-free). A SQL database (`DATABASE_URL`) was **not** built — see "Not built" |
| Settings per user | 🆕 | `/settings` (theme, language, notifications, privacy) |
| Logging for developers | 🆕 | `/dev logs` (secrets redacted), `/dev health`, `/dev debug` |

## Economy
| balance, daily | ✅ | now use a transaction ledger |
| weekly, beg | 🆕 | |
| work | ✅ | + earning cap + Lucky Charm perk |
| deposit / withdraw / pay (transfer) | ✅ | pay is atomic and ledgered |
| richest (leaderboard), bet, slots | ✅ | |
| shop, buy, sell, inventory | 🆕 | built-in items + staff-made items (optionally granting a role) via `/shop add` |
| transaction history | 🆕 | `/transactions`, ids + balance after each change |
| configurable currency, earning limits | 🆕 | `/config currency` (name, symbol, daily cap) |
| duplicate-action protection | 🆕 | claim flags are set *before* paying; purchases are synchronous check-then-debit |

## Entertainment
| 8ball, coinflip, dice (`roll`), choose, ship (`compatibility`), rps, rate, hug, pat | ✅ | |
| trivia, fact, would-you-rather, hangman, number guess | 🆕 | wins pay out through the economy ledger |
| meme | 🆕 | uses the public meme-api.com; falls back politely if it is down |

## Music (Last.fm)
| login/link, fm / nowplaying, recent, plays, top artists/tracks/albums, chart, whoknows (artist/album/track), unlink | ✅ | |
| fmprofile | ✅ | renamed from `/profile` so the new social `/profile` could exist |
| custom fm look (stain-style scripts) | ✅ | |
| artist / track / album info, taste comparison, weekly & monthly reports | 🆕 | `/fmstats …` |
| music privacy | 🆕 | `/settings privacy whoknows:false` hides you from whoknows lists |

## NOVI AI 🆕
`/chat`, `/ask`, `/ai summarise | translate | explain | rewrite | brainstorm | personality | clear | settings | server`, plus natural `@NOVI how's it going?` replies.
Provider-agnostic (OpenAI-compatible APIs **or** Anthropic) — set `AI_API_KEY` (see README). Per-person daily quota, cooldowns, opt-out conversation memory with
auto-expiry, `/ai clear`, a safety system prompt, per-server on/off, and graceful errors. Summarising recent messages only happens when a member explicitly asks.

## Schedule 🆕
`/remind` (add, list, delete, event reminders), `/birthday` (set, view, remove, list, announcement channel; privacy-aware), `/countdown`, `/timezone` (+ `n!time`).
Reminders and birthdays are stored in the database and delivered by a background loop, so they **survive restarts** (late reminders are marked as late).

## Social 🆕
`/profile` (image social card, about me, friends with accept/decline), `/rep`, `/confess` (anonymous, one-way hashed, links/mentions blocked, report button, staff can
ban/remove by confession number without ever seeing who wrote it), `/marry` (strictly opt-in, both sides confirm, either can end it). Compatibility = `ship`.

## Creator Studio 🆕
`/creator caption | bio | username | quote | aesthetic | prompt | namegen | writing | idea` — AI-powered when configured, otherwise **built-in original generators**.

## Automod 🆕 (staff)
`/automod` status, toggle, anti-spam, anti-link (allow-list), word filter, anti-raid, exemptions, log channel, test — and `/modlogs`.
Escalation is deliberately gentle: delete + warn first, a **10-minute timeout only after 3 strikes in an hour**. Nothing is banned automatically; staff are exempt; raids alert (optionally timeout joiners, reversible).

## Achievements 🆕
`/achievements` (list, badges, quests, claim, streak, milestones, leaderboard): 18 achievements, daily + weekly quests, chat streaks. Rewards can only be claimed once.

## Server insights 🆕
`/insights` (server, members, roles, activity, growth, channels, engagement, dashboard, retention). **Counts only — message content is never stored.** Configurable retention (default 90 days). Detailed views are staff-only.

## Community systems
| Welcome / goodbye messages, autoroles | ✅ | |
| Welcome image cards | 🆕 | `/config welcome card` (6 themes) |
| Level role rewards | 🆕 | `/config levels reward-add` |
| Suggestions (vote buttons, statuses, duplicates, DM authors) | 🆕 | `/suggest` + staff `/suggestion` |
| Polls (timers, multiple choice, anonymous) | 🆕 | `/poll` |
| Temporary voice rooms | 🆕 | `/voicemaster setup` + owner commands |
| Custom commands | 🆕 | `/customcommand` — used with prefixes (`n!hello`) |
| Tickets, giveaways, starboard, moderation, embed builder | ✅ | |

## Customization & dashboard 🆕
`/settings` (embed color theme applied to NOVI's replies for you, language, notifications, privacy, reset) and `/dashboard` (private overview with pages).

## Help & discovery
| Help menus, search, staff/dev menus | ✅ | |
| `/help category:…`, `/commands`, `/botinfo` | 🆕 | `commands` and `botinfo` are prefix aliases |
| Utilities: banner, roleinfo | 🆕 | |

## Developer tools
Already: stats, guilds, guild, reload, restart, toggle, blacklist, give, reset, say, status, db-export, leave, test-error, error console.
Added: **health, cache, sync (re-register slash commands from Discord), logs, debug**. Sensitive ones (`leave`, `db-export`, `sync`, `logs`) are owner-only.

## Not built (and why)
- **SQL database / `DATABASE_URL`** — a migration to PostgreSQL/SQLite is a project of its own; the JSON store is atomic and fine for small/medium bots. Say the word if you want it.
- **Full translation of every message** — the language preference is stored and applied to AI replies; NOVI's built-in messages are English.
- **Charts as images in Insights** — text sparklines are used instead.
- **AI vision / voice, automatic AI moderation** — out of scope; no provider moderation endpoint is called.
- **Custom background images for the welcome card** — themes only (members can still use backgrounds on their own profile card).
