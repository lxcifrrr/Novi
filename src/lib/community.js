/** Community automations (Batch 2) — streaks, swear jar, partner tracking,
 *  autothread, autopurge and AutoPFP (Pinterest).
 *
 * State lives lazily under the guild in data/db.json — no db.js changes:
 *   guild.streaks   = { milestones: {days: roleId}, sticky: {channelId, messageId}|null,
 *                       lost: {uid: {count, best, at}}, tokens: {uid: {n, month}} }
 *   guild.swearjar  = { enabled, users: {uid: {total, words: {}}}, customWords: [],
 *                       exemptRoles: [], exemptChannels: [], alert: {on, channel} }
 *   guild.partner   = { servers: {key: {name, managerId, invite, addedAt, addedBy}},
 *                       managers: {uid: {xp, servers}} }
 *   guild.autothread = { enabled, channels: {chId: {name, archive, by}} }
 *   guild.autopurge  = { rules: [{id, channelId, intervalMs, keepMs, nextAt, by}] }
 *   guild.autopfp    = { feeds: [{id, channelId, type, user, board, intervalMs,
 *                       nextAt, posted: [], lastPostAt, fails, enabled, by}] }
 * Global swear-jar totals live in db.global().swearjar.users.
 *
 * Chat streaks themselves are tracked by src/lib/core.js (touchStreak, fed by
 * tracker.js) — this file only adds milestones, the sticky leaderboard, the
 * lost-streak snapshot and restore tokens on top of that single source.
 *
 * AutoPFP is KEYLESS: it uses Pinterest's public widgets API
 * (widgets.pinterest.com/v3/pidgets/…) — no API key, no login. Verified live
 * 2026-12-04 from this VM: user pins + board pins both return 50 pins with
 * image URLs. There is NO keyless search endpoint (the pidgets search method
 * 404s and the web search page is a JS shell with no pin data), so AutoPFP
 * supports profile + board sources only — never a keyword search.
 */
const crypto = require('crypto');
const { ChannelType, ThreadAutoArchiveDuration } = require('discord.js');
const db = require('./db');
const core = require('./core');
const embeds = require('./embeds');
const { colors, prefix } = require('./theme');
const { isModuleOn } = require('./modules');
const { fromXp } = require('./levels');
const { formatDuration } = require('./time');

const newId = () => crypto.randomBytes(3).toString('hex');
const monthKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
const yesterdayKey = () => core.dayKey(Date.now() - 864e5);

// ---------- lazy stores ----------
function streaks(gid) {
  const g = db.guild(gid);
  g.streaks ??= { milestones: {}, sticky: null, lost: {}, tokens: {} };
  g.streaks.milestones ??= {}; g.streaks.lost ??= {}; g.streaks.tokens ??= {};
  return g.streaks;
}
function swearjar(gid) {
  const g = db.guild(gid);
  g.swearjar ??= { enabled: true, users: {}, customWords: [], exemptRoles: [], exemptChannels: [], alert: { on: false, channel: null } };
  return g.swearjar;
}
function partner(gid) {
  const g = db.guild(gid);
  g.partner ??= { servers: {}, managers: {} };
  return g.partner;
}
function autothread(gid) {
  const g = db.guild(gid);
  g.autothread ??= { enabled: true, channels: {} };
  return g.autothread;
}
function autopurge(gid) {
  const g = db.guild(gid);
  g.autopurge ??= { rules: [] };
  return g.autopurge;
}
function autopfp(gid) {
  const g = db.guild(gid);
  g.autopfp ??= { feeds: [] };
  return g.autopfp;
}

// =====================================================================
// Streaks
// =====================================================================

/** top streaks in a server: [{ userId, count, best }] by current streak */
function streakLeaderboard(gid, limit = 10) {
  const stats = db.guild(gid).stats ?? {};
  return Object.entries(stats)
    .map(([userId, s]) => ({ userId, count: s.streak?.count ?? 0, best: s.streak?.best ?? 0 }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count || b.best - a.best)
    .slice(0, limit);
}

/** next milestone (days) strictly above `count`, or null */
function nextMilestone(gid, count) {
  const days = Object.keys(streaks(gid).milestones).map(Number).sort((a, b) => a - b);
  return days.find((d) => d > count) ?? null;
}

/** remember a streak that has lapsed by time (before the next message resets it) */
function snapshotLost(gid) {
  const st = streaks(gid);
  const stats = db.guild(gid).stats ?? {};
  const y = yesterdayKey();
  let changed = false;
  for (const [uid, s] of Object.entries(stats)) {
    const c = s.streak?.count ?? 0;
    const last = s.streak?.last;
    if (c >= 2 && last && last < y && (!st.lost[uid] || st.lost[uid].count < c)) {
      st.lost[uid] = { count: c, best: s.streak.best ?? c, at: Date.now() };
      changed = true;
    }
  }
  if (changed) db.save();
  return changed;
}

/** hand out the milestone role for this exact streak length, if one is mapped */
async function awardMilestone(client, guild, member, count) {
  const roleId = streaks(guild.id).milestones[String(count)];
  if (!roleId || member.roles.cache.has(roleId)) return null;
  const role = guild.roles.cache.get(roleId);
  if (!role) return null;
  await member.roles.add(roleId, `streak milestone ${count} days`).catch(() => null);
  return roleId;
}

const stickyPending = new Map(); // guildId -> timeout (debounced refresh)
/** rebuild the sticky streak leaderboard message in its channel */
async function refreshSticky(client, guild) {
  const st = streaks(guild.id);
  if (!st.sticky?.channelId) return;
  const ch = await client.channels.fetch(st.sticky.channelId).catch(() => null);
  if (!ch?.isTextBased?.()) { st.sticky = null; db.save(); return; }
  const rows = streakLeaderboard(guild.id, 10);
  const medals = ['🥇', '🥈', '🥉'];
  const desc = rows.length
    ? rows.map((r, n) => `${medals[n] ?? `**${n + 1}.**`} <@${r.userId}> — **${r.count}** day${r.count === 1 ? '' : 's'} in a row${r.best > r.count ? ` (best ${r.best})` : ''}`).join('\n')
    : 'no streaks yet — say hi in chat to start one!';
  const embed = embeds.base(`${desc}\n-# chat every day to keep your streak alive 🔥`, '🔥 streak leaderboard');
  if (st.sticky.messageId) {
    const ok = await ch.messages.edit(st.sticky.messageId, { embeds: [embed] }).then(() => true).catch(() => false);
    if (ok) return;
  }
  const msg = await ch.send({ embeds: [embed] }).catch(() => null);
  if (msg) { st.sticky.messageId = msg.id; db.save(); }
  else { st.sticky = null; db.save(); }
}
function queueStickyRefresh(client, guild) {
  if (stickyPending.has(guild.id)) return;
  stickyPending.set(guild.id, setTimeout(() => {
    stickyPending.delete(guild.id);
    refreshSticky(client, guild).catch(() => {});
  }, 5000));
}

// =====================================================================
// Swear jar
// =====================================================================

/** built-in list (common English profanity + frequent variants). Staff can add/remove per server. */
const DEFAULT_WORDS = [
  'fuck', 'fucking', 'fucked', 'fucker', 'shit', 'shitty', 'bitch', 'bitches', 'bastard',
  'damn', 'dammit', 'hell', 'crap', 'dick', 'dickhead', 'cock', 'pussy', 'piss', 'pissed',
  'asshole', 'ass', 'bitchy', 'slut', 'whore', 'cunt', 'wank', 'wanker', 'bollocks',
  'bloody hell', 'goddamn', 'goddammit', 'motherfucker', 'son of a bitch', 'bullshit',
  'dumbass', 'jackass', 'prick', 'twat', 'arse', 'arsehole', 'bugger', 'crap',
];

const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function wordList(gid) {
  const j = swearjar(gid);
  return [...new Set([...DEFAULT_WORDS, ...j.customWords])];
}
/** count whole-word (or phrase) hits in a message: { word: n } */
function countSwears(text, words) {
  const hits = {};
  if (!text) return hits;
  for (const w of words) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${esc(w)}($|[^\\p{L}\\p{N}])`, 'giu');
    const n = (text.match(re) ?? []).length;
    if (n) hits[w.toLowerCase()] = n;
  }
  return hits;
}
function recordSwear(gid, uid, hits) {
  const j = swearjar(gid);
  const u = (j.users[uid] ??= { total: 0, words: {} });
  const g = (db.global().swearjar ??= { users: {} });
  const gu = (g.users[uid] ??= { total: 0, words: {} });
  for (const [w, n] of Object.entries(hits)) {
    u.total += n; u.words[w] = (u.words[w] ?? 0) + n;
    gu.total += n; gu.words[w] = (gu.words[w] ?? 0) + n;
  }
  db.save();
}
function jarLeaderboard(gid, limit = 10) {
  const users = swearjar(gid).users;
  return Object.entries(users)
    .map(([userId, u]) => ({ userId, total: u.total ?? 0 }))
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);
}
function globalJarLeaderboard(limit = 10) {
  const users = db.global().swearjar?.users ?? {};
  return Object.entries(users)
    .map(([userId, u]) => ({ userId, total: u.total ?? 0 }))
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);
}
function jarRank(gid, uid) {
  const rows = jarLeaderboard(gid, 1000);
  const at = rows.findIndex((r) => r.userId === uid);
  return at < 0 ? null : at + 1;
}
function globalJarRank(uid) {
  const rows = globalJarLeaderboard(1000);
  const at = rows.findIndex((r) => r.userId === uid);
  return at < 0 ? null : at + 1;
}
function topWords(gid, uid, limit = 5) {
  const u = swearjar(gid).users[uid];
  if (!u) return [];
  return Object.entries(u.words ?? {}).sort((a, b) => b[1] - a[1]).slice(0, limit);
}
const alertThrottle = new Map(); // `${gid}:${uid}` -> ms of last alert
async function maybeAlert(client, guild, userId, total) {
  const j = swearjar(guild.id);
  if (!j.alert.on || !j.alert.channel) return;
  const key = `${guild.id}:${userId}`;
  if (Date.now() - (alertThrottle.get(key) ?? 0) < 60_000) return;
  alertThrottle.set(key, Date.now());
  const ch = await client.channels.fetch(j.alert.channel).catch(() => null);
  if (!ch?.isTextBased?.()) return;
  await ch.send({
    embeds: [embeds.warn(`<@${userId}> just added to the swear jar — that's **${total}** total in this server 🫙`)],
  }).catch(() => {});
}

// =====================================================================
// Partner
// =====================================================================

function manager(gid, uid) {
  const p = partner(gid);
  return (p.managers[uid] ??= { xp: 0, servers: 0 });
}
function managerLevel(xp) { return fromXp(xp).level; }
function partnerLeaderboard(gid, limit = 10) {
  const p = partner(gid);
  return Object.entries(p.managers)
    .map(([userId, m]) => ({ userId, xp: m.xp ?? 0, level: managerLevel(m.xp ?? 0), servers: m.servers ?? 0 }))
    .filter((r) => r.xp > 0 || r.servers > 0)
    .sort((a, b) => b.xp - a.xp)
    .slice(0, limit);
}
/** set a manager's level exactly: xp = total xp needed to reach that level */
function xpForLevel(level) {
  let total = 0;
  for (let l = 0; l < level; l++) total += 5 * l * l + 50 * l + 100;
  return total;
}

// =====================================================================
// Autothread
// =====================================================================

const ARCHIVE_CHOICES = { '1h': 60, '24h': 1440, '3d': 4320, '7d': 10080 };
function threadName(cfg, msg) {
  const text = (msg.content ?? '').replace(/\s+/g, ' ').trim();
  const base = cfg.name
    ? cfg.name.replaceAll('{user}', msg.author.username).replaceAll('{channel}', msg.channel?.name ?? 'chat')
    : (text || `📎 media from ${msg.author.username}`);
  return base.slice(0, 100) || `chat with ${msg.author.username}`;
}
async function maybeThread(client, msg) {
  if (!msg.guild || msg.author?.bot || msg.webhookId) return;
  if (!isModuleOn(msg.guild.id, 'autothread')) return;
  const cfg = autothread(msg.guild.id);
  if (!cfg.enabled) return;
  const rule = cfg.channels[msg.channelId];
  if (!rule) return;
  if (!msg.channel?.isTextBased?.() || msg.channel.type !== ChannelType.GuildText) return;
  if ((msg.content ?? '').toLowerCase().startsWith(prefix.toLowerCase())) return; // bot commands don't get threads
  if (msg.hasThread) return;
  const perms = msg.channel.permissionsFor?.(msg.guild.members.me);
  if (perms && (!perms.has('CreatePublicThreads') || !perms.has('SendMessagesInThreads'))) return;
  await msg.startThread({
    name: threadName(rule, msg),
    autoArchiveDuration: ARCHIVE_CHOICES[rule.archive] ?? ThreadAutoArchiveDuration.OneDay,
    reason: 'autothread',
  }).catch(() => {});
}

// =====================================================================
// Autopurge
// =====================================================================

const MAX_PURGE_RULES = 5;
async function runPurgeRule(client, guild, rule) {
  const ch = await client.channels.fetch(rule.channelId).catch(() => null);
  if (!ch?.isTextBased?.() || ch.type !== ChannelType.GuildText) return 'gone';
  const perms = ch.permissionsFor?.(guild.members.me);
  if (perms && !perms.has('ManageMessages')) return 'noperm';
  const keepSince = rule.keepMs ? Date.now() - rule.keepMs : 0;
  let deleted = 0;
  for (let pass = 0; pass < 5; pass++) {
    const batch = await ch.messages.fetch({ limit: 100 }).catch(() => null);
    if (!batch?.size) break;
    const targets = [...batch.values()].filter((m) => !m.pinned && m.createdTimestamp < (keepSince || Infinity));
    const ids = targets.map((m) => m.id);
    if (!ids.length) break;
    const done = await ch.bulkDelete(ids, true).catch(() => null);
    deleted += done?.size ?? 0;
    if ((done?.size ?? 0) < ids.length) break; // nothing more deletable this pass
    if (batch.size < 100) break;
  }
  return deleted;
}
async function tickPurge(client) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    if (!isModuleOn(guild.id, 'autopurge')) continue;
    const store = autopurge(guild.id);
    if (!store.rules.length) continue;
    let changed = false;
    for (const rule of [...store.rules]) {
      if (rule.paused || rule.nextAt > now) continue;
      const res = await runPurgeRule(client, guild, rule);
      if (res === 'gone') { store.rules.splice(store.rules.indexOf(rule), 1); changed = true; continue; }
      rule.nextAt = now + rule.intervalMs;
      rule.lastRun = now;
      rule.lastDeleted = typeof res === 'number' ? res : 0;
      changed = true;
    }
    if (changed) db.save();
  }
}

// =====================================================================
// AutoPFP (Pinterest, keyless widgets API)
// =====================================================================

const MAX_AUTOPFP_FEEDS = 3;
const PINTEREST_UA = 'NOVI-bot';
const USER_RE = /^[a-zA-Z0-9_]{1,30}$/;
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,60}$/;

/** fetch up to 50 pins for a profile or board. Throws a friendly error when Pinterest says no. */
async function fetchPins(source) {
  const url = source.type === 'board'
    ? `https://widgets.pinterest.com/v3/pidgets/boards/${encodeURIComponent(source.user)}/${encodeURIComponent(source.board)}/pins/`
    : `https://widgets.pinterest.com/v3/pidgets/users/${encodeURIComponent(source.user)}/pins/`;
  const res = await fetch(url, { headers: { 'user-agent': PINTEREST_UA }, signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!res) throw new Error("i couldn't reach Pinterest — try again in a bit.");
  if (res.status === 404) throw new Error(source.type === 'board' ? "i couldn't find that board on Pinterest — check the username and board name." : "i couldn't find that Pinterest profile — check the username.");
  if (!res.ok) throw new Error(`Pinterest answered with an error (${res.status}) — try again in a bit.`);
  const j = await res.json().catch(() => null);
  if (!j || j.status !== 'success') throw new Error('Pinterest sent back something odd — try again in a bit.');
  return (j.data?.pins ?? []).map((p) => ({
    id: String(p.id),
    title: (p.description ?? '').trim(),
    image: p.images?.['564x']?.url ?? p.images?.['236x']?.url ?? null,
    link: p.link ?? null,
    pinUrl: `https://www.pinterest.com/pin/${p.id}/`,
    board: p.board?.name ?? null,
  })).filter((p) => p.image);
}

function sourceLabel(feed) {
  return feed.type === 'board' ? `board ${feed.user}/${feed.board}` : `profile @${feed.user}`;
}

async function postPin(client, guild, feed, pin) {
  const ch = await client.channels.fetch(feed.channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return false;
  const embed = embeds.base(
    [
      pin.title ? `“${pin.title.slice(0, 200)}”` : null,
      pin.board ? `-# board: ${pin.board}` : null,
      `-# [open on Pinterest](${pin.pinUrl})${pin.link ? ` ・ [source](${pin.link})` : ''}`,
    ].filter(Boolean).join('\n'),
    '📌 fresh from Pinterest',
  ).setImage(pin.image).setURL(pin.pinUrl);
  const msg = await ch.send({ embeds: [embed] }).catch(() => null);
  return !!msg;
}

async function tickAutopfp(client) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    if (!isModuleOn(guild.id, 'autopfp')) continue;
    const store = autopfp(guild.id);
    if (!store.feeds.length) continue;
    let changed = false;
    for (const feed of store.feeds) {
      if (!feed.enabled || feed.nextAt > now) continue;
      try {
        const pins = await fetchPins(feed);
        if (!pins.length) throw new Error('no pins with images came back from Pinterest.');
        let fresh = pins.filter((p) => !(feed.posted ?? []).includes(p.id));
        if (!fresh.length) { feed.posted = []; fresh = pins; } // cycled through them all — start over
        const pin = fresh[Math.floor(Math.random() * fresh.length)];
        const ok = await postPin(client, guild, feed, pin);
        if (!ok) throw new Error('channel gone or no permission to post there.');
        feed.posted = [...(feed.posted ?? []), pin.id].slice(-200);
        feed.lastPostAt = now;
        feed.fails = 0;
        feed.nextAt = now + feed.intervalMs;
      } catch (e) {
        feed.fails = (feed.fails ?? 0) + 1;
        feed.nextAt = now + feed.intervalMs;
        if (feed.fails >= 3) feed.enabled = false; // stop hammering a dead source; staff can re-enable with /autopfp toggle
        console.error('[autopfp]', sourceLabel(feed), e.message);
      }
      changed = true;
    }
    if (changed) db.save();
  }
}

// =====================================================================
// Message handler + sweeps
// =====================================================================

const seen = new Set();
function markSeen(id) { seen.add(id); if (seen.size > 2000) seen.clear(); }

/** one MessageCreate handler for streaks, swear jar and autothread */
async function onMessage(client, msg) {
  if (!msg.guild || msg.author?.bot || msg.webhookId) return;
  if (seen.has(msg.id)) return;
  markSeen(msg.id);
  const gid = msg.guild.id;

  // --- streaks: snapshot a lapsed streak BEFORE it is reset, then touch ---
  if (isModuleOn(gid, 'streaks')) {
    const s = core.stat(gid, msg.author.id);
    if (s.streak.count >= 2 && s.streak.last && s.streak.last < yesterdayKey()) {
      const st = streaks(gid);
      if (!st.lost[msg.author.id] || st.lost[msg.author.id].count < s.streak.count) {
        st.lost[msg.author.id] = { count: s.streak.count, best: s.streak.best ?? s.streak.count, at: Date.now() };
        db.save();
      }
    }
    // touchStreak is idempotent per day, so calling it here is safe even if
    // tracker.js already touched it for this message. Milestones are awarded
    // whenever the member lacks the role (not on a before/after diff), so
    // awarding never depends on which MessageCreate handler ran first.
    const after = core.touchStreak(gid, msg.author.id);
    if (after.last === core.dayKey() && after.count > 0) {
      db.save();
      const member = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null));
      if (member) {
        const roleId = await awardMilestone(client, msg.guild, member, after.count);
        if (roleId) {
          await msg.channel.send({
            embeds: [embeds.make(colors.main, `🔥 ${msg.author} hit a **${after.count}-day** streak and earned <@&${roleId}>!`, '🔥 streak milestone')],
          }).catch(() => {});
        }
      }
      queueStickyRefresh(client, msg.guild);
    }
  }

  // --- swear jar ---
  if (isModuleOn(gid, 'swearjar')) {
    const j = swearjar(gid);
    const content = (msg.content ?? '').trim();
    if (j.enabled && content && !content.toLowerCase().startsWith(prefix.toLowerCase())
      && !j.exemptChannels.includes(msg.channelId)
      && !(msg.member?.roles.cache.some?.((r) => j.exemptRoles.includes(r.id)))) {
      const hits = countSwears(content, wordList(gid));
      if (Object.keys(hits).length) {
        recordSwear(gid, msg.author.id, hits);
        await maybeAlert(client, msg.guild, msg.author.id, j.users[msg.author.id].total);
      }
    }
  }

  // --- autothread ---
  await maybeThread(client, msg);
}

async function hourlySweep(client) {
  for (const guild of client.guilds.cache.values()) {
    if (isModuleOn(guild.id, 'streaks')) {
      snapshotLost(guild.id);
      await refreshSticky(client, guild).catch(() => {});
    }
  }
}

const armed = new WeakSet();
/** arm the autopurge + autopfp sweeps and the hourly streak sweep. Idempotent. */
function register(client) {
  if (armed.has(client)) return false;
  armed.add(client);
  setInterval(() => tickPurge(client).catch((e) => console.error('[autopurge]', e.message)), 10 * 60_000);
  setInterval(() => tickAutopfp(client).catch((e) => console.error('[autopfp]', e.message)), 5 * 60_000);
  setInterval(() => hourlySweep(client).catch((e) => console.error('[community]', e.message)), 60 * 60_000);
  setTimeout(() => tickPurge(client).catch(() => {}), 10_000);
  setTimeout(() => tickAutopfp(client).catch(() => {}), 15_000);
  setTimeout(() => hourlySweep(client).catch(() => {}), 30_000);
  return true;
}

module.exports = {
  MAX_PURGE_RULES, MAX_AUTOPFP_FEEDS, DEFAULT_WORDS, ARCHIVE_CHOICES,
  streaks, swearjar, partner, autothread, autopurge, autopfp,
  streakLeaderboard, nextMilestone, snapshotLost, awardMilestone, refreshSticky,
  wordList, countSwears, recordSwear, jarLeaderboard, globalJarLeaderboard,
  jarRank, globalJarRank, topWords,
  manager, managerLevel, partnerLeaderboard, xpForLevel,
  threadName, maybeThread, runPurgeRule, tickPurge,
  fetchPins, sourceLabel, postPin, tickAutopfp,
  onMessage, hourlySweep, register,
};
