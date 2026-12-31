/** sticky messages + interval timers (auto messages) — persisted per guild in data/db.json, survive restarts.
 *
 * storage (lazy, under the guild's existing config — no db.js changes needed):
 *   guild.stickies = { [channelId]: { text?, embed?, messageId?, by, created } }
 *   guild.timers   = [ { id, channelId, intervalMs, text?, embed?, quiet, nextAt, lastSent, fails, by, created } ]
 *
 * wiring: none needed in index.js — the loader auto-registers this module's events
 * (see src/commands/sticky.js). register(client) arms the timer sweep; it is
 * idempotent, so calling it again (e.g. if index.js ever wires it too) is safe.
 */
const crypto = require('crypto');
const db = require('./db');
const { isModuleOn } = require('./modules');
const kit = require('./embedkit');
const { fill } = require('./vars');

const MAX_STICKIES = 5;               // stickies per server
const MAX_TIMERS = 5;                 // timers per server
const MIN_INTERVAL_MS = 10 * 60_000;  // 10 minutes
const MAX_INTERVAL_MS = 7 * 864e5;    // 7 days
const REPOST_DELAY_MS = 2500;         // coalesce a burst of messages into one repost
const TICK_MS = 60_000;               // timer sweep interval
const MAX_FAILS = 3;                  // consecutive failed sends before a timer is dropped

const newId = () => crypto.randomBytes(2).toString('hex');

/** lazy per-guild stores (created on first use, persisted by db.save()) */
function stickies(guildId) { const g = db.guild(guildId); g.stickies ??= {}; return g.stickies; }
function timers(guildId) { const g = db.guild(guildId); g.timers ??= []; return g.timers; }

/** { text?, embed? } -> discord send payload. variables work with no member:
 *  {server} {channel.*} {date.*} resolve from the guild/channel, user ones stay empty. */
function render(guild, item, channel = null) {
  const out = {};
  const extra = { guild, ...(channel ? { channel } : {}) };
  if (item.text) out.content = fill(item.text, null, extra);
  if (item.embed) {
    const saved = db.guild(guild.id).embeds?.[item.embed];
    if (saved && !kit.isEmpty(saved)) out.embeds = [kit.toEmbed(saved, null, extra)];
  }
  return out;
}

const pending = new Map();     // channelId -> timeout (debounced repost)
const lastActivity = new Map(); // channelId -> ms of the last non-bot message (quiet timers)

function noteActivity(channelId) { lastActivity.set(channelId, Date.now()); }

/** delete the old sticky copy (if any) and post a fresh one at the bottom. */
async function repostSticky(client, guildId, channelId) {
  const list = stickies(guildId);
  const s = list[channelId];
  if (!s) return false;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch?.send) { delete list[channelId]; db.save(); return false; } // channel gone — drop the sticky
  if (s.messageId && ch.lastMessageId === s.messageId) return false; // already the last message
  const me = ch.guild?.members?.me ?? null;
  const perms = me && ch.permissionsFor ? ch.permissionsFor(me) : null;
  if (perms && (!perms.has('SendMessages') || !perms.has('ManageMessages'))) return false;
  if (s.messageId && ch.messages?.delete) {
    const err = await ch.messages.delete(s.messageId).then(() => null).catch((e) => e);
    if (err && err.code !== 10008) { console.error('[sticky] could not delete old sticky:', err.message); return false; }
  }
  const guild = ch.guild ?? { id: guildId, name: 'this server' };
  const msg = await ch.send(render(guild, s, ch)).catch(() => null);
  if (!msg) return false;
  s.messageId = msg.id;
  db.save();
  return true;
}

/** MessageCreate hook — repost the channel's sticky (debounced) after any new message. */
function onMessage(client, message) {
  if (!message.guild || message.author?.bot || message.webhookId) return;
  if (!isModuleOn(message.guild.id, 'sticky')) return; // Batch 2 module gate
  noteActivity(message.channelId);
  if (!stickies(message.guild.id)[message.channelId]) return;
  if (pending.has(message.channelId)) return; // a repost is already queued
  pending.set(message.channelId, setTimeout(() => {
    pending.delete(message.channelId);
    repostSticky(client, message.guild.id, message.channelId).catch((e) => console.error('[sticky]', e.message));
  }, REPOST_DELAY_MS));
}

/** one sweep: send every due timer, drop ones whose channel is gone or keeps failing. */
async function tickTimers(client) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    if (!isModuleOn(guild.id, 'timers')) continue; // Batch 2 module gate
    const list = timers(guild.id);
    if (!list.length) continue;
    let changed = false;
    for (const t of [...list]) {
      if (t.nextAt > now) continue;
      const ch = await client.channels.fetch(t.channelId).catch(() => null);
      if (!ch?.send) { list.splice(list.indexOf(t), 1); changed = true; continue; } // channel gone
      if (t.quiet) {
        const last = lastActivity.get(t.channelId);
        // no activity record (e.g. just restarted) -> send once, then tracking resumes.
        // strict <: activity stamped in the same millisecond as the last send still counts.
        if (last != null && last < (t.lastSent ?? 0)) { t.nextAt = now + t.intervalMs; changed = true; continue; }
      }
      const ok = await ch.send(render(ch.guild ?? guild, t, ch)).then(() => true).catch(() => false);
      if (ok) { t.lastSent = now; t.nextAt = now + t.intervalMs; t.fails = 0; }
      else {
        t.fails = (t.fails ?? 0) + 1;
        t.nextAt = now + t.intervalMs;
        if (t.fails >= MAX_FAILS) list.splice(list.indexOf(t), 1);
      }
      changed = true;
    }
    if (changed) db.save();
  }
}

const armed = new WeakSet(); // clients with a live sweep (idempotent re-register)
/** arm the timer sweep on this client. safe to call again — only the first call arms. */
function register(client) {
  if (armed.has(client)) return false;
  armed.add(client);
  const safe = () => tickTimers(client).catch((e) => console.error('[sticky-timers]', e.message));
  setInterval(safe, TICK_MS);
  setTimeout(safe, 5000); // catch up on timers that came due while offline (one send, then back on schedule)
  return true;
}

module.exports = {
  MAX_STICKIES, MAX_TIMERS, MIN_INTERVAL_MS, MAX_INTERVAL_MS,
  newId, stickies, timers, render, noteActivity, onMessage, repostSticky, tickTimers, register,
};
