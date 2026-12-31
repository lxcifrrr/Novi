/** Channel control — Spite-style channel rules + nuke (discord.js v14)
 *
 *  - nuke: clone a text channel, delete the old one, recreate it in place.
 *    Destructive: the command file asks for a button confirmation first;
 *    this lib does the clone/delete/reposition and logs it to the mod log
 *    + the case log. Clone copies name, topic, permissions, parent,
 *    position, nsfw and slowmode — it does NOT copy messages, pins,
 *    threads or webhooks, and those are gone forever. That is warned
 *    about in the confirmation embed.
 *  - image-only channels: messages with no image are deleted.
 *  - slash-only channels: prefix-command messages (n! / your own prefix /
 *    @Novi) are deleted, so members must use slash commands.
 *
 * State lives lazily under the guild's existing config in data/db.json
 * (`guild.channelcontrol`) via the existing db helpers — no db.js changes.
 * The message listener lives in the `events` export of
 * src/commands/channelcontrol.js, so the loader wires it up automatically.
 * Pure logic (hasImage / isPrefixCommand / deletionKind) has no live
 * Discord dependency beyond the message shape, so it can be unit-tested
 * offline. Module gate: `channelcontrol` (Safety) — checked in execute()
 * and at the top of onMessage().
 */
const { ChannelType, EmbedBuilder } = require('discord.js');
const db = require('./db');
const { colors, prefix } = require('./theme');
const { isModuleOn } = require('./modules');

const MODULE_KEY = 'channelcontrol';
const MAX_PER_KIND = 10; // image-only + slash-only channels each, per server
const NOTICE_COOLDOWN_MS = 10_000; // don't spam the "this channel is…" notice
const NOTICE_DELETE_MS = 5_000; // notices delete themselves after 5s
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif)(\?|#|$)/i;
const IMAGE_URL = /https?:\/\/\S+\.(png|jpe?g|gif|webp|bmp|avif)(\?|#|\s|$)/i;
const NUKEABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const ENFORCEABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

/** fresh per-guild channel-control state (created lazily on first use) */
function defaultConfig() {
  return {
    imageOnly: {}, // channelId -> { by, created }
    slashOnly: {}, // channelId -> { by, created }
    stats: { imageOnly: 0, slashOnly: 0 }, // messages deleted, all time
  };
}

/** the guild's channel-control config, created on first use */
function getConfig(guildId) {
  const g = db.guild(guildId);
  const c = (g.channelcontrol ??= defaultConfig());
  for (const [k, v] of Object.entries(defaultConfig())) if (c[k] === undefined) c[k] = v;
  c.stats ??= { imageOnly: 0, slashOnly: 0 };
  return c;
}

const isImageOnly = (cfg, channelId) => !!cfg.imageOnly?.[channelId];
const isSlashOnly = (cfg, channelId) => !!cfg.slashOnly?.[channelId];

/** add a channel to one kind. Returns null on success or an error string. */
function addChannel(cfg, kind, channelId, byId) {
  const map = kind === 'imageOnly' ? cfg.imageOnly : cfg.slashOnly;
  if (map[channelId]) return 'that channel is already on the list.';
  if (Object.keys(map).length >= MAX_PER_KIND) return `you can have up to ${MAX_PER_KIND} ${kind === 'imageOnly' ? 'image-only' : 'slash-only'} channels — remove one first.`;
  map[channelId] = { by: byId, created: Date.now() };
  return null;
}

/** remove a channel from one kind. Returns true when something was removed. */
function removeChannel(cfg, kind, channelId) {
  const map = kind === 'imageOnly' ? cfg.imageOnly : cfg.slashOnly;
  if (!map[channelId]) return false;
  delete map[channelId];
  return true;
}

/** drop configured channels that no longer exist in the guild (fetch-based). */
async function prune(guild, cfg) {
  for (const kind of ['imageOnly', 'slashOnly']) {
    for (const id of Object.keys(cfg[kind])) {
      const exists = await guild.channels.fetch(id).catch(() => null);
      if (!exists) delete cfg[kind][id];
    }
  }
  db.save();
}

// ---------- pure message checks ----------

/** does this message contain an image? attachments, stickers, image
 *  embeds (pasted links Discord unfurled) or a direct image URL. */
function hasImage(msg) {
  if (!msg) return false;
  for (const a of msg.attachments?.values?.() ?? msg.attachments ?? []) {
    if (a.contentType?.startsWith('image/')) return true;
    if (typeof a.name === 'string' && IMAGE_EXT.test(a.name)) return true;
    if (typeof a.url === 'string' && IMAGE_EXT.test(a.url)) return true;
  }
  if (msg.stickers?.size) return true;
  for (const e of msg.embeds ?? []) {
    if (e.image?.url || e.thumbnail?.url) return true;
  }
  if (typeof msg.content === 'string' && IMAGE_URL.test(msg.content)) return true;
  return false;
}

/** is this message invoking a prefix command? n!, the author's own
 *  prefix, or an @Novi mention prefix. */
function isPrefixCommand(msg, client) {
  const content = msg.content ?? '';
  if (!content) return false;
  const lower = content.toLowerCase();
  if (lower.startsWith(prefix.toLowerCase())) return true;
  const mine = db.global().selfprefixes?.[msg.author?.id];
  if (mine && lower.startsWith(mine.toLowerCase())) return true;
  const botId = client?.user?.id;
  if (botId && (lower.startsWith(`<@${botId}>`) || lower.startsWith(`<@!${botId}>`))) return true;
  return false;
}

/** which rule (if any) says this message must go? Pure decision — the
 *  caller does the deleting. `channelId` is the effective channel:
 *  for threads, pass the parent channel id. */
function deletionKind(msg, cfg, channelId, client) {
  if (!msg.guild || msg.author?.bot || msg.webhookId) return null;
  if (isImageOnly(cfg, channelId) && !hasImage(msg)) return 'imageOnly';
  if (isSlashOnly(cfg, channelId) && isPrefixCommand(msg, client)) return 'slashOnly';
  return null;
}

// ---------- message listener ----------

const lastNotice = new Map(); // channelId -> ms of the last rule notice
async function sendNotice(channel, text) {
  const now = Date.now();
  if (now - (lastNotice.get(channel.id) ?? 0) < NOTICE_COOLDOWN_MS) return;
  lastNotice.set(channel.id, now);
  const m = await channel.send({ content: text }).catch(() => null);
  if (m) setTimeout(() => m.delete().catch(() => {}), NOTICE_DELETE_MS);
}

async function onMessage(client, msg) {
  if (!msg.guild || msg.author?.bot || msg.webhookId) return;
  if (!isModuleOn(msg.guild.id, MODULE_KEY)) return; // Batch 2 module gate
  const cfg = getConfig(msg.guild.id);
  if (!Object.keys(cfg.imageOnly).length && !Object.keys(cfg.slashOnly).length) return;
  // threads inherit their parent channel's rules
  const channelId = msg.channel?.parentId ?? msg.channelId;
  const kind = deletionKind(msg, cfg, channelId, client);
  if (!kind) return;
  const me = msg.guild.members.me;
  const perms = msg.channel.permissionsFor?.(me);
  if (perms && !perms.has('ManageMessages')) return; // can't enforce here
  const deleted = await msg.delete().catch(() => null);
  if (!deleted) return;
  cfg.stats[kind] = (cfg.stats[kind] ?? 0) + 1;
  db.save();
  if (kind === 'imageOnly') {
    await sendNotice(msg.channel, '🖼️ this channel is **image-only** — please only post images here.').catch(() => {});
  } else {
    await sendNotice(msg.channel, '⌨️ this channel is **slash-only** — use `/` commands instead of `n!` commands here.').catch(() => {});
  }
}

// ---------- nuke ----------

/** log a nuke to the case log + mod log. Returns the case number. */
async function logNuke(guild, oldChannel, newChannel, by, reason) {
  const g = db.guild(guild.id);
  g.cases = (g.cases ?? 0) + 1;
  const id = g.cases;
  g.caselog ??= [];
  g.caselog.push({
    id, type: 'nuke', user: by.id, mod: by.id,
    reason: `#${oldChannel.name} nuked${reason ? ` — ${reason}` : ''}`,
    at: Date.now(),
  });
  if (g.caselog.length > 200) g.caselog.shift();
  db.save();
  const logId = g.logChannel;
  if (logId) {
    const ch = await guild.channels.fetch(logId).catch(() => null);
    await ch?.send({
      embeds: [new EmbedBuilder().setColor(colors.red).setTitle(`case #${id} ・ channel nuked`)
        .addFields(
          { name: 'channel', value: `#${oldChannel.name} (${oldChannel.id}) → ${newChannel} (${newChannel.id})`, inline: false },
          { name: 'moderator', value: `${by}`, inline: true },
          { name: 'reason', value: reason || 'no reason given', inline: true },
        ).setTimestamp()],
    }).catch(() => {});
  }
  return id;
}

/**
 * Clone a text channel, delete the old one, put the clone back in place.
 * Throws on a non-text channel or when NOVI lacks Manage Channels.
 * Messages, pins, threads and webhooks are NOT copied — they are gone
 * with the old channel (the command warns about this before confirming).
 */
async function nukeChannel(guild, channel, { by, reason }) {
  if (!NUKEABLE.includes(channel.type)) {
    throw new Error('i can only nuke text channels.');
  }
  const me = guild.members.me;
  if (me && !me.permissions.has('ManageChannels')) {
    throw new Error("i need the **Manage Channels** permission to nuke a channel.");
  }
  const oldPosition = channel.position;
  const old = { id: channel.id, name: channel.name };
  const clone = await channel.clone({ reason: `nuke by ${by.tag ?? by.id}${reason ? ` — ${reason}` : ''}` });
  await channel.delete(`nuked by ${by.tag ?? by.id}${reason ? ` — ${reason}` : ''}`);
  await clone.setPosition(oldPosition).catch(() => {});
  await logNuke(guild, old, clone, by, reason);
  return clone;
}

module.exports = {
  MODULE_KEY,
  MAX_PER_KIND,
  NUKEABLE,
  ENFORCEABLE,
  defaultConfig,
  getConfig,
  isImageOnly,
  isSlashOnly,
  addChannel,
  removeChannel,
  prune,
  hasImage,
  isPrefixCommand,
  deletionKind,
  onMessage,
  logNuke,
  nukeChannel,
};
