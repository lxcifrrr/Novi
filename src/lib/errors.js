/**
 * NOVI error console backend.
 * - analyze(): turns any error into "what happened / where to look / how to fix"
 * - report():  logs it, stores it (db.global().errors), and pings the developers
 * - view them with /error-console  (or n!error-console)
 */
const path = require('path');
const crypto = require('crypto');
const { EmbedBuilder } = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const { colors } = require('./theme');

const ROOT = path.resolve(__dirname, '../..');
const MAX_STORED = 50;
const NOTIFY_COOLDOWN = 10 * 60_000;

// ---------- stack parsing ----------
function parseFrames(stack = '') {
  const out = [];
  for (const line of String(stack).split('\n')) {
    const m = line.match(/^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/);
    if (!m) continue;
    const file = m[2].replace(/^file:\/\//, '');
    if (file.includes('node_modules') || file.startsWith('node:') || !path.isAbsolute(file) || !file.startsWith(ROOT)) continue;
    out.push({ fn: m[1] ?? '(anonymous)', file: path.relative(ROOT, file).replaceAll('\\', '/'), line: Number(m[3]), col: Number(m[4]) });
  }
  return out;
}

// flatten discord's "Invalid Form Body" rawError into readable paths
function formErrors(obj, prefix = '', out = []) {
  if (!obj || typeof obj !== 'object') return out;
  if (Array.isArray(obj._errors)) for (const e of obj._errors) out.push(`${prefix || 'body'}: ${e.message ?? e.code}`);
  for (const [k, v] of Object.entries(obj)) if (k !== '_errors') formErrors(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

// ---------- classification ----------
function classify(err) {
  const msg = String(err?.message ?? err);
  const code = err?.code;
  const isApi = err?.constructor?.name === 'DiscordAPIError' || (typeof code === 'number' && err?.status);

  if (isApi) {
    switch (code) {
      case 50013: return {
        title: 'Missing Permissions', severity: 'medium',
        summary: "Discord refused an action because NOVI's role/permissions aren't high enough for it (kicking, banning, managing a role or channel, etc).",
        hints: [
          "Drag NOVI's role **above** the roles/members it needs to manage (Server Settings → Roles).",
          'Check the channel itself for permission overrides that deny NOVI.',
          'Make sure the bot has the needed permission: Manage Roles / Manage Channels / Ban / Kick / Moderate Members / Manage Messages.',
        ],
      };
      case 50001: return {
        title: 'Missing Access', severity: 'medium',
        summary: "NOVI can't see the channel/server it tried to use (or it was removed from it).",
        hints: ['Give NOVI **View Channel** + **Send Messages** in that channel.', 'If it was a whole server, NOVI may have been kicked — check `/dev guilds`.'],
      };
      case 50007: return {
        title: "Can't DM this user", severity: 'low',
        summary: 'The member has DMs from server members turned off, so the direct message could not be sent.',
        hints: ['Harmless — wrap DM sends in `.catch(() => {})` (most already are).'],
      };
      case 10062: return {
        title: 'Unknown interaction (too slow)', severity: 'medium',
        summary: 'A slash command / button was not answered within 3 seconds, so Discord threw the interaction away.',
        hints: [
          'Call `await i.deferReply()` at the **start** of any command that does slow work (fetches, image rendering, DB writes).',
          'Check host CPU/network lag — a restart or a sleeping host causes this too.',
          'Make sure two bot processes are not running with the same token.',
        ],
      };
      case 40060: return {
        title: 'Interaction already acknowledged', severity: 'medium',
        summary: 'The same interaction got answered twice (two replies, or reply after defer).',
        hints: ['After `deferReply()` use `editReply()`; after a reply use `followUp()`.', 'Look for a command that both returns early and falls through to a second `reply()`.', 'Check for a duplicate bot instance running.'],
      };
      case 10008: return {
        title: 'Unknown message', severity: 'low',
        summary: 'NOVI tried to edit/fetch/react to a message that no longer exists (it was deleted).',
        hints: ['Add `.catch(() => {})` to the edit/delete, or check the message still exists first.'],
      };
      case 10003: case 10004: case 10011: case 10013: return {
        title: `Unknown ${({ 10003: 'channel', 10004: 'server', 10011: 'role', 10013: 'user' })[code]}`, severity: 'low',
        summary: 'Something saved in the database points at an object that was deleted or NOVI cannot reach.',
        hints: ['Re-run the matching `/config` command to point it at an existing channel/role.', 'Clean stale ids from `data/db.json` if it keeps happening.'],
      };
      case 50035: {
        const paths = formErrors(err.rawError?.errors).slice(0, 4);
        return {
          title: 'Invalid form body', severity: 'high',
          summary: `Discord rejected the message/command NOVI sent because part of it is invalid.${paths.length ? `\n**Fields:** ${paths.map((p) => `\`${p}\``).join(', ')}` : ''}`,
          hints: [
            'Typical causes: embed description > 4096 chars, field value > 1024, empty message, >10 embeds, bad emoji or URL.',
            'The field paths above (e.g. `embeds[0].description`) tell you exactly which part is invalid.',
          ],
        };
      }
      case 50024: return { title: 'Action not allowed on this channel type', severity: 'low', summary: "NOVI tried something that doesn't work in this kind of channel (e.g. purge in a voice channel).", hints: ['Restrict the command to text channels or catch the error.'] };
      default:
        if (err.status === 429) return { title: 'Rate limited', severity: 'medium', summary: 'NOVI is sending requests too quickly and Discord told it to slow down.', hints: ['Look for loops that send/edit many messages, and add delays or batching.'] };
        if (err.status >= 500) return { title: 'Discord is having issues', severity: 'low', summary: `Discord's API returned ${err.status}. This is on their side.`, hints: ['Check https://discordstatus.com and wait — it usually fixes itself.'] };
        return { title: `Discord API error ${code ?? err.status}`, severity: 'medium', summary: msg, hints: [`Search the code ${code} in the Discord API docs ("JSON error codes").`, 'Read the first project frame under "where to look".'] };
    }
  }

  // discord.js library errors
  if (/disallowed intents/i.test(msg)) return { title: 'Disallowed intents', severity: 'high', summary: "Discord refused to connect because a privileged intent NOVI asks for isn't enabled.", hints: ['Developer Portal → Bot → enable **Server Members Intent** and **Message Content Intent**.', 'Prefix commands (`n!help`) need Message Content; welcomes/autoroles need Server Members.'] };
  if (code === 'TokenInvalid' || /invalid token|An invalid token/i.test(msg)) return { title: 'Invalid bot token', severity: 'high', summary: 'Discord rejected the token in `.env`.', hints: ['Reset the token in the Developer Portal and paste it into `DISCORD_TOKEN`.', 'No quotes or spaces around the token.'] };
  if (code === 'InteractionAlreadyReplied') return { title: 'Interaction already replied', severity: 'medium', summary: 'A command tried to `reply()` after it already replied or deferred.', hints: ['Use `editReply()` after `deferReply()`, and `followUp()` after `reply()`.'] };
  if (code === 'GuildMembersTimeout') return { title: 'Member fetch timed out', severity: 'low', summary: 'Fetching members from a big server took too long.', hints: ['Fetch single members (`members.fetch(id)`) instead of the whole list.'] };

  // node / js errors
  let m;
  if ((m = msg.match(/Cannot read propert(?:y|ies) of (undefined|null) \(reading '(.+?)'\)/))) return {
    title: `Read \`.${m[2]}\` of ${m[1]}`, severity: 'high',
    summary: `Code tried to use \`.${m[2]}\` on something that was \`${m[1]}\`. Usually a missing option, an uncached member/channel, or data that was never saved.`,
    hints: [
      `Open the first frame under "where to look" and find what's before \`.${m[2]}\` — that's the \`${m[1]}\` value.`,
      'Guard it: `thing?.' + m[2] + '` or an early `if (!thing) return`.',
      'If it came from a cache (`cache.get`), use `await fetch(...)` instead, or check the bot has the needed intent.',
      'For database data: check the default object in `src/lib/db.js` includes that field.',
    ],
  };
  if ((m = msg.match(/Cannot set propert(?:y|ies) of (undefined|null) \(setting '(.+?)'\)/))) return { title: `Set \`.${m[2]}\` on ${m[1]}`, severity: 'high', summary: `Tried to assign \`.${m[2]}\` on a \`${m[1]}\` value.`, hints: ['Initialise the object first (`obj ??= {}`).', 'Check the first frame under "where to look".'] };
  if ((m = msg.match(/(.+?) is not a function/))) return { title: `\`${m[1]}\` is not a function`, severity: 'high', summary: `Something was called like a function but isn't one (\`${m[1]}\`).`, hints: ['Typo in a method name, or a wrong import (`const x = require(...)` vs `{ x }`).', 'Check the discord.js docs for the correct method name/version.'] };
  if (err instanceof ReferenceError || /is not defined/.test(msg)) return { title: 'Variable not defined', severity: 'high', summary: msg, hints: ['A typo or a missing `require`/`import` at the frame below.'] };
  if (err instanceof SyntaxError) return { title: 'Syntax / parse error', severity: 'high', summary: msg, hints: ['If it mentions JSON, `data/db.json` may be corrupted — restore a backup or delete it to start fresh.', 'Otherwise run `node --check <file>` on the file in the frame below.'] };
  if (code === 'MODULE_NOT_FOUND' || /Cannot find module/.test(msg)) return { title: 'Missing module', severity: 'high', summary: msg.split('\n')[0], hints: ['Run `npm install`.', 'If it names a local file, check the path/case in the `require()`.'] };
  if (['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code) || /fetch failed/.test(msg)) return { title: 'Network problem', severity: 'medium', summary: 'A request to an outside service failed (no connection, DNS, or timeout).', hints: ['Check the host has internet access / a firewall is not blocking it.', 'If it is the rank card: the avatar download failed (card falls back to a plain avatar-less layout).'] };
  if (['ENOENT', 'EACCES', 'EPERM', 'ENOSPC'].includes(code)) return { title: `File system error (${code})`, severity: 'high', summary: msg, hints: ['Check the path exists and NOVI can write to `data/` (permissions, disk space).', 'Make sure assets (`assets/banner.png`, `assets/fonts`) were uploaded with the bot.'] };
  if (/canvas|Failed to load image|createCanvas|skia/i.test(msg)) return { title: 'Rank card renderer failed', severity: 'medium', summary: 'Drawing the image card failed.', hints: ['Run `npm install` so `@napi-rs/canvas` downloads its binary for your OS.', 'Check `assets/fonts/` exists. The bot falls back to the embed rank if this keeps failing.'] };

  // gateway websocket handshake refused (ws throws this before any project
  // code runs — the stack is all node_modules). On this host these cluster
  // around host restarts / proxy churn and clear on the automatic reconnect,
  // so they are stored quietly instead of paging the developers.
  if ((m = msg.match(/Unexpected server response: (\d{3})/))) return {
    title: `Gateway connection hiccup (${m[1]})`, severity: 'low', transient: true,
    summary: `Discord's gateway (or the host proxy in front of it) refused NOVI's websocket handshake with HTTP ${m[1]} during a reconnect. NOVI retries automatically, and on this host these cluster around host restarts and clear on their own — no NOVI code is involved.`,
    hints: [
      'No fix needed while NOVI comes back within a few minutes — the watchdog covers it.',
      'Only act if NOVI stays offline for more than ~10 minutes: check the host/watchdog first, then https://discordstatus.com.',
      'If these ever start happening constantly with no host restarts, check the proxy/token in the Developer Portal.',
    ],
  };
  if (/^Authentication failed$/i.test(msg.trim())) return {
    title: 'Gateway authentication failed', severity: 'medium',
    summary: 'Discord closed a gateway shard saying authentication failed. If NOVI logged in fine right after, it was a stale session from a restart and is harmless; it only matters if login itself keeps failing.',
    hints: [
      'If NOVI is online now, ignore this — a fresh login already proved the token works.',
      'If login keeps failing: Developer Portal → Bot → reset token, put the new one in `.env` (via an uploaded env file, never pasted in chat), then restart.',
    ],
  };

  return {
    title: `${err?.name ?? 'Error'}: ${msg.slice(0, 60)}`, severity: 'medium', summary: msg.slice(0, 500),
    hints: ['Open the first project frame under "where to look" — that is the line that threw.', 'Read the raw error + stack below, then search the exact message.'],
  };
}

function analyze(err) {
  const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : JSON.stringify(err));
  const base = classify(e);
  const frames = parseFrames(e.stack);
  const norm = String(e.message).replace(/\d+/g, '#').slice(0, 120);
  const id = 'E-' + crypto.createHash('sha1').update(`${e.name}|${e.code}|${norm}|${frames[0]?.file}:${frames[0]?.line}`).digest('hex').slice(0, 6).toUpperCase();
  return { id, ...base, frames, name: e.name, code: e.code ?? null, message: String(e.message).slice(0, 500), stack: String(e.stack ?? '').split('\n').slice(0, 10).join('\n').slice(0, 1500) };
}

// ---------- storing + reporting ----------
const sevColor = { high: colors.red, medium: colors.butter, low: colors.sky };
const sevIcon = { high: '🔴', medium: '🟡', low: '🔵' };

function report(client, err, context = {}) {
  const a = analyze(err);
  const list = db.global().errors;
  let rec = list.find((r) => r.id === a.id);
  if (rec) {
    rec.count++;
    rec.lastAt = Date.now();
    rec.last = context;
    // refresh the classification so improved wording/severity replaces stale
    // text (e.g. an old "503" record becoming a 403 gateway hiccup)
    rec.title = a.title;
    rec.severity = a.severity;
    rec.summary = a.summary;
    rec.hints = a.hints;
    rec.frames = a.frames;
    rec.message = a.message;
    rec.stack = a.stack;
    rec.transient = !!a.transient;
  } else {
    rec = { ...a, count: 1, firstAt: Date.now(), lastAt: Date.now(), resolved: false, last: context };
    list.unshift(rec);
    if (list.length > MAX_STORED) list.length = MAX_STORED;
  }
  db.save();

  const f = a.frames[0];
  console.error(`\n✖ [${a.id}] ${a.title}${rec.count > 1 ? ` (x${rec.count})` : ''}`);
  console.error(`  what : ${a.summary.split('\n')[0]}`);
  if (f) console.error(`  where: ${f.file}:${f.line} in ${f.fn}`);
  if (context.command) console.error(`  from : ${context.source ?? ''} ${context.command}${context.input ? ` "${String(context.input).slice(0, 60)}"` : ''}`);
  console.error(`  fix  : ${a.hints[0]}`);
  // transient gateway hiccups have an all-node_modules stack that only
  // clutters the log; the one-liner above is the whole story
  if (!a.transient) console.error(err?.stack ?? err);

  // transient errors are stored for the console but never page developers
  if (!a.transient) notify(client, rec);
  return rec;
}

async function notify(client, rec) {
  try {
    if (!client?.isReady?.()) return;
    const now = Date.now();
    if (rec.notifiedAt && now - rec.notifiedAt < NOTIFY_COOLDOWN) return;
    rec.notifiedAt = now;
    db.save();
    const embed = detailEmbed(rec, { compact: true });
    const channelId = process.env.ERROR_LOG_CHANNEL_ID;
    if (channelId) {
      const ch = await client.channels.fetch(channelId);
      return void (await ch.send({ embeds: [embed] }));
    }
    const ids = (process.env.DEV_IDS ?? '').split(/[,\s]+/).filter(Boolean);
    for (const id of ids) (await client.users.fetch(id).catch(() => null))?.send({ embeds: [embed] }).catch(() => {});
  } catch (e) {
    console.error('[errors] could not notify developers:', e.message);
  }
}

// ---------- embeds ----------
const cut = (s, n = 1000) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));

function detailEmbed(rec, { compact = false } = {}) {
  const frames = rec.frames.slice(0, compact ? 2 : 4).map((f) => `\`${f.file}:${f.line}\` ・ in \`${f.fn}\``).join('\n');
  const c = rec.last ?? {};
  const via = [
    c.command ? `**triggered by** \`${c.source === 'slash' ? '/' : c.source === 'prefix' ? 'n!' : ''}${c.command}\`${c.source ? ` (${c.source})` : ''}` : c.source ? `**source** ${c.source}` : null,
    c.userId ? `**user** <@${c.userId}>` : null,
    c.guildId ? `**server** \`${c.guildId}\`` : null,
    c.input ? `**input** \`${cut(c.input, 80).replaceAll('`', "'")}\`` : null,
  ].filter(Boolean).join(' ・ ');

  const e = new EmbedBuilder()
    .setColor(sevColor[rec.severity] ?? colors.butter)
    .setTitle(cut(`${sevIcon[rec.severity] ?? '🟡'} ${rec.title}`, 250))
    .setDescription(`error id \`${rec.id}\` ・ seen **${rec.count}×** ・ last <t:${Math.floor(rec.lastAt / 1000)}:R>${rec.resolved ? ' ・ ✅ resolved' : ''}${rec.fixRequestedAt ? ' ・ 🛠️ fix requested' : ''}`)
    .addFields(
      { name: '🔎 what happened', value: cut(rec.summary) },
      { name: '📍 where to look', value: cut((frames || '`no project frames in the stack — start from the trigger below`') + (via ? `\n${via}` : '')) },
      { name: '🛠️ how to fix', value: cut(rec.hints.map((h) => `• ${h}`).join('\n')) },
    );
  if (!compact) {
    e.addFields({ name: '🧾 raw error', value: '```\n' + cut(`${rec.name}${rec.code ? ` [${rec.code}]` : ''}: ${rec.message}`, 900).replaceAll('```', "'''") + '\n```' });
    const short = rec.frames.map((f) => `${f.file}:${f.line}:${f.col}  ${f.fn}`).join('\n');
    if (short) e.addFields({ name: '📚 project stack', value: '```\n' + cut(short, 900) + '\n```' });
    e.setFooter({ text: `first seen ${new Date(rec.firstAt).toISOString().slice(0, 16).replace('T', ' ')} UTC` });
  } else {
    e.setFooter({ text: 'open /error-console (or n!error-console) for the full report' });
  }
  return e;
}

/** what a normal user sees */
function userEmbed(rec, viewerIsDev = false) {
  const e = embeds.error(`something went wrong on my end — sorry! ♡\n-# error id \`${rec.id}\` ・ the developers have been notified`);
  if (viewerIsDev) {
    const f = rec.frames[0];
    e.addFields({ name: 'dev info', value: cut(`**${rec.title}**${f ? `\n\`${f.file}:${f.line}\`` : ''}\n-# open \`/error-console\` for fixes`, 400) });
  }
  return e;
}

const all = () => db.global().errors;
const get = (id) => all().find((r) => r.id === id);

module.exports = { analyze, report, detailEmbed, userEmbed, all, get, sevIcon };
