/** bump reminders (DISBOARD) + live channel-name counters — shared logic.
 *  Settings live lazily under each guild's config in data/db.json (via db.guild):
 *    g.bump     = { enabled, channel, nextAt, lastBy, lastChannel }
 *    g.counters = [ { type, channelId } ]
 *  Nothing here edits index.js / dispatch.js / db.js — the command module wires
 *  everything through the loader's `events` map (MessageCreate, GuildMemberAdd/
 *  GuildMemberRemove, ClientReady). `register(client)` is also exported so the
 *  coordinator can call it directly if ever needed.
 */
const { ChannelType, Events } = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const { colors } = require('./theme');
const { isModuleOn } = require('./modules');

const DISBOARD_ID = '302050872383242240'; // DISBOARD's bot user id
const BUMP_COOLDOWN_MS = 2 * 60 * 60 * 1000; // DISBOARD lets a server bump again after 2h
const COUNTER_INTERVAL_MS = 10 * 60 * 1000;
const BUMP_TICK_MS = 60_000;

// ---------------------------------------------------------------- config ----
function bumpCfg(gid) {
  const g = db.guild(gid);
  g.bump ??= { enabled: false, channel: null, nextAt: null, lastBy: null, lastChannel: null };
  return g.bump;
}

function counterCfg(gid) {
  const g = db.guild(gid);
  g.counters ??= [];
  return g.counters;
}

// ------------------------------------------------------------- counting -----
const num = (n) => Number(n).toLocaleString('en-US');

/** fetch all members when the cache is incomplete (small servers only — mirrors /insights) */
async function ensureMembers(guild) {
  if (guild.members.cache.size < guild.memberCount && guild.memberCount <= 2000) {
    await guild.members.fetch().catch(() => null);
  }
}

const COUNTER_TYPES = {
  members:  { label: 'Members',  name: (n) => `Members: ${num(n)}`,  count: async (g) => g.memberCount },
  users:    { label: 'Users',    name: (n) => `Users: ${num(n)}`,    count: async (g) => { await ensureMembers(g); return g.members.cache.filter((m) => !m.user.bot).size; } },
  bots:     { label: 'Bots',     name: (n) => `Bots: ${num(n)}`,     count: async (g) => { await ensureMembers(g); return g.members.cache.filter((m) => m.user.bot).size; } },
  boosts:   { label: 'Boosts',   name: (n) => `Boosts: ${num(n)}`,   count: async (g) => g.premiumSubscriptionCount ?? 0 },
  online:   { label: 'Online',   name: (n) => `Online: ${num(n)}`,   count: async (g) => { await ensureMembers(g); return g.members.cache.filter((m) => m.presence?.status && m.presence.status !== 'offline').size; } },
  channels: { label: 'Channels', name: (n) => `Channels: ${num(n)}`, count: async (g) => g.channels.cache.filter((c) => c.type !== ChannelType.GuildCategory).size },
  roles:    { label: 'Roles',    name: (n) => `Roles: ${num(n)}`,    count: async (g) => Math.max(0, g.roles.cache.size - 1) },
};

const counterNames = (type, count) => COUNTER_TYPES[type]?.name(count) ?? `${type}: ${num(count)}`;

/** update every counter channel in one guild. returns { updated, skipped, pruned } */
async function updateCountersForGuild(client, guild) {
  if (!isModuleOn(guild.id, 'counters')) return { updated: 0, skipped: 0 }; // Batch 2 module gate
  const list = counterCfg(guild.id);
  let updated = 0, skipped = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    const ch = guild.channels.cache.get(entry.channelId)
      ?? await client.channels.fetch(entry.channelId).catch(() => null);
    if (!ch || ch.guildId !== guild.id || (ch.type !== ChannelType.GuildVoice && ch.type !== ChannelType.GuildText)) {
      list.splice(i, 1); // channel deleted / moved away — stop tracking it
      continue;
    }
    const def = COUNTER_TYPES[entry.type];
    if (!def) { list.splice(i, 1); continue; }
    let count;
    try { count = await def.count(guild); } catch { skipped++; continue; }
    const name = def.name(count);
    if (ch.name === name) continue;
    const ok = await ch.setName(name, 'novi counter update').then(() => true).catch(() => false);
    if (ok) updated++; else skipped++;
  }
  if (list.length || updated) db.save();
  return { updated, skipped };
}

async function updateAllCounters(client) {
  for (const guild of client.guilds.cache.values()) {
    if (counterCfg(guild.id).length) await updateCountersForGuild(client, guild).catch(() => {});
  }
}

/** refresh one guild's counters shortly after a join/leave (debounced per guild) */
const pendingRefresh = new Map();
function refreshSoon(client, guild) {
  if (!isModuleOn(guild.id, 'counters')) return; // Batch 2 module gate
  if (!counterCfg(guild.id).length) return;
  if (pendingRefresh.has(guild.id)) return;
  pendingRefresh.set(guild.id, setTimeout(() => {
    pendingRefresh.delete(guild.id);
    updateCountersForGuild(client, guild).catch(() => {});
  }, 30_000));
}

// -------------------------------------------------------- bump detection ----
/** DISBOARD's success message: an embed from the DISBOARD bot saying "Bump done!" */
function isBumpSuccess(message) {
  if (!message.guild || message.author?.id !== DISBOARD_ID) return false;
  const text = [message.content, ...message.embeds.map((e) => `${e.title ?? ''}\n${e.description ?? ''}`)].join('\n');
  return /bump done/i.test(text) || /bump.+success/i.test(text);
}

/** who ran !d bump just now? (DISBOARD's own message doesn't name them) */
async function findBumper(channel) {
  try {
    const recent = await channel.messages.fetch({ limit: 10 });
    const hit = recent.find((m) => !m.author.bot && /^\s*!d\s+bump\b/i.test(m.content ?? '')
      && Date.now() - m.createdTimestamp < 2 * 60_000);
    return hit?.author ?? null;
  } catch { return null; }
}

async function sendBumpThankYou(client, message, bumper) {
  const cfg = bumpCfg(message.guild.id);
  const targetId = cfg.channel ?? message.channelId;
  const ch = message.guild.channels.cache.get(targetId)
    ?? await client.channels.fetch(targetId).catch(() => null);
  if (!ch?.send) return;
  const who = bumper ? `${bumper} ` : '';
  await ch.send({
    embeds: [embeds.make(colors.main,
      `${who}thanks for bumping **${message.guild.name}**! ♡\n-# i'll remind you when it's time to bump again <t:${Math.floor((Date.now() + BUMP_COOLDOWN_MS) / 1000)}:R>`,
      '✦ bump done!')],
    allowedMentions: { users: bumper ? [bumper.id] : [] },
  }).catch(() => {});
}

/** MessageCreate handler — arm the reminder when a DISBOARD bump lands. */
async function handleBumpMessage(client, message) {
  if (!isBumpSuccess(message)) return;
  if (!isModuleOn(message.guild.id, 'bump')) return; // Batch 2 module gate
  const cfg = bumpCfg(message.guild.id);
  if (!cfg.enabled) return;
  const bumper = await findBumper(message.channel);
  cfg.nextAt = Date.now() + BUMP_COOLDOWN_MS;
  cfg.lastBy = bumper?.id ?? null;
  cfg.lastChannel = message.channelId;
  db.save();
  await sendBumpThankYou(client, message, bumper);
}

/** send any due bump reminders (runs every minute; also fires right after startup) */
async function tickBump(client) {
  const now = Date.now();
  for (const [gid, g] of Object.entries(db.all())) {
    if (!isModuleOn(gid, 'bump')) continue; // Batch 2 module gate
    const cfg = g.bump;
    if (!cfg?.enabled || !cfg.nextAt || cfg.nextAt > now) continue;
    cfg.nextAt = null;
    db.save();
    const guild = client.guilds.cache.get(gid) ?? await client.guilds.fetch(gid).catch(() => null);
    if (!guild) continue;
    const targetId = cfg.channel ?? cfg.lastChannel;
    const ch = targetId ? guild.channels.cache.get(targetId) ?? await client.channels.fetch(targetId).catch(() => null) : null;
    if (!ch?.send) continue;
    const ping = cfg.lastBy ? `<@${cfg.lastBy}> ` : '';
    await ch.send({
      content: ping || undefined,
      embeds: [embeds.make(colors.main,
        `it's time to bump **${guild.name}** again! ♡\n-# run \`!d bump\` in your bump channel to push the server up the DISBOARD list`,
        '✦ time to bump!')],
      allowedMentions: { users: cfg.lastBy ? [cfg.lastBy] : [] },
    }).catch(() => {});
  }
}

// ----------------------------------------------------------------- wiring ---
/** start the bump ticker + counter interval. safe to call twice (e.g. after a reload). */
function register(client) {
  if (client._noviBumpCountersArmed) return false;
  client._noviBumpCountersArmed = true;
  const safe = (fn) => () => fn(client).catch((e) => console.error('[bump-counters]', e.message));
  setInterval(safe(tickBump), BUMP_TICK_MS);
  setInterval(safe(updateAllCounters), COUNTER_INTERVAL_MS);
  setTimeout(safe(tickBump), 5_000);           // re-arm any reminder that came due while offline
  setTimeout(safe(updateAllCounters), 10_000); // refresh counters shortly after startup
  return true;
}

const events = {
  [Events.ClientReady]: (client) => register(client),
  [Events.MessageCreate]: (client, message) => handleBumpMessage(client, message).catch((e) => console.error('[bump]', e.message)),
  [Events.GuildMemberAdd]: (client, member) => refreshSoon(client, member.guild),
  [Events.GuildMemberRemove]: (client, member) => refreshSoon(client, member.guild),
};

module.exports = {
  DISBOARD_ID, BUMP_COOLDOWN_MS, COUNTER_TYPES, COUNTER_INTERVAL_MS,
  bumpCfg, counterCfg, counterNames, isBumpSuccess, findBumper,
  handleBumpMessage, tickBump, updateCountersForGuild, updateAllCounters, refreshSoon,
  register, events,
};
