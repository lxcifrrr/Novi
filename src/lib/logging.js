/** event logging — server events -> a log channel (or webhook), with per-event toggles.
 * settings live lazily under the guild's existing config (g.eventlogs) via db helpers.
 * destination priority: webhook url -> eventlogs.channel -> the mod-log channel (g.logChannel).
 * never logs DMs, and channels/users on the ignore list are skipped entirely.
 * wired automatically by the loader via the `events` export in src/commands/logging.js;
 * register(client) below is the same wiring for manual use — use one or the other, never both.
 */
const { Events, EmbedBuilder, WebhookClient, AuditLogEvent, ChannelType } = require('discord.js');
const db = require('./db');
const { colors } = require('./theme');
const { isModuleOn } = require('./modules');

const VIOLET = colors.main; // 0x9b7bff

/** toggle key -> label shown in /logs */
const EVENTS = [
  ['message', 'message edits & deletes'],
  ['member', 'member joins & leaves'],
  ['memberupdate', 'nickname, role & timeout changes'],
  ['role', 'role create / update / delete'],
  ['channel', 'channel create / update / delete'],
  ['voice', 'voice join / leave / move'],
  ['invite', 'invite creates & deletes'],
  ['emoji', 'emoji & sticker changes'],
  ['moderation', 'bans & unbans (outside novi)'],
  ['server', 'server settings changes'],
];
const EVENT_KEYS = EVENTS.map(([k]) => k);
/** what turns on when a log channel is first set */
const DEFAULT_ON = ['message', 'member', 'role', 'channel', 'voice', 'moderation'];

const defaults = () => ({
  channel: null,
  webhook: null,
  enabled: Object.fromEntries(EVENT_KEYS.map((k) => [k, DEFAULT_ON.includes(k)])),
  ignoreChannels: [],
  ignoreUsers: [],
});

/** lazy settings for a guild — fills in anything missing, never wipes other data */
function cfg(guildId) {
  const g = db.guild(guildId);
  g.eventlogs ??= defaults();
  const el = g.eventlogs;
  el.enabled ??= {};
  for (const k of EVENT_KEYS) el.enabled[k] ??= DEFAULT_ON.includes(k);
  el.ignoreChannels ??= [];
  el.ignoreUsers ??= [];
  return el;
}

const clip = (s, n = 1000) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const ignored = (el, channelId, userId) =>
  (channelId && el.ignoreChannels.includes(channelId)) || (userId && el.ignoreUsers.includes(userId));
const on = (el, key) => el.enabled[key] !== false;

const webhooks = new Map();
function webhookClient(url) {
  if (!webhooks.has(url)) webhooks.set(url, new WebhookClient({ url }));
  return webhooks.get(url);
}

/** resolve the destination channel (event log channel, else the mod-log channel) */
async function destChannel(guild) {
  const el = cfg(guild.id);
  const id = el.channel || db.guild(guild.id).logChannel;
  if (!id) return null;
  return guild.channels.fetch(id).catch(() => null);
}

/** send one embed to the guild's log destination. returns true if it went out. */
async function send(guild, embed) {
  const el = cfg(guild.id);
  if (el.webhook) {
    try {
      await webhookClient(el.webhook).send({ embeds: [embed] });
      return true;
    } catch (e) {
      console.error('[eventlogs] webhook send failed, falling back to channel:', e.message);
    }
  }
  const ch = await destChannel(guild);
  if (!ch || !ch.isTextBased()) return false;
  try {
    await ch.send({ embeds: [embed] });
    return true;
  } catch (e) {
    console.error('[eventlogs] send failed:', e.message);
    return false;
  }
}

/** gate + send. key = toggle, channelId/userId = ignore-list checks (skip either if n/a). */
async function log(guild, key, embed, { channelId = null, userId = null } = {}) {
  if (!guild) return false;
  if (!isModuleOn(guild.id, 'logging')) return false; // Batch 2 module gate
  const el = cfg(guild.id);
  if (!on(el, key) || ignored(el, channelId, userId)) return false;
  if (!el.channel && !el.webhook && !db.guild(guild.id).logChannel) return false;
  return send(guild, embed);
}

const base = (title, desc) =>
  new EmbedBuilder().setColor(VIOLET).setTitle(title).setDescription(desc).setTimestamp();

const userLine = (u) => `${u} (\`${u.id}\`)`;
const attachLine = (m) => (m.attachments?.size ? `\n-# 📎 ${m.attachments.size} attachment${m.attachments.size === 1 ? '' : 's'}` : '');

/** permission names that changed between two role snapshots */
function permDiff(a, b) {
  const before = new Set(a.permissions.toArray());
  const after = new Set(b.permissions.toArray());
  const added = [...after].filter((p) => !before.has(p));
  const removed = [...before].filter((p) => !after.has(p));
  const fmt = (list) => list.map((p) => `\`${p.replace(/([a-z])([A-Z])/g, '$1 $2')}\``).join(', ');
  const out = [];
  if (added.length) out.push(`+ ${fmt(added)}`);
  if (removed.length) out.push(`− ${fmt(removed)}`);
  return out.join('\n') || null;
}

const handlers = {
  // ---------- messages ----------
  [Events.MessageUpdate]: async (client, oldMsg, newMsg) => {
    if (!newMsg.guild || newMsg.author?.bot || newMsg.webhookId) return;
    let old = oldMsg;
    if (old.partial) old = await old.fetch().catch(() => old);
    const before = old.content ?? '';
    const after = newMsg.content ?? '';
    if (before === after) return; // embed-only / pin update, nothing to show
    const embed = base('✏️ message edited', `${userLine(newMsg.author)} edited a message in ${newMsg.channel}`)
      .addFields(
        { name: 'before', value: before ? clip(before) : '*no text (or not cached)*' },
        { name: 'after', value: after ? clip(after) : '*no text*' },
      )
      .setFooter({ text: `message ${newMsg.id} ・ jump: ${newMsg.url}` });
    await log(newMsg.guild, 'message', embed, { channelId: newMsg.channelId, userId: newMsg.author.id });
  },

  [Events.MessageDelete]: async (client, msg) => {
    if (!msg.guild || msg.author?.bot || msg.webhookId) return;
    const embed = base('🗑️ message deleted', `${msg.author ? userLine(msg.author) : 'an unknown user'}'s message was deleted in ${msg.channel}`)
      .addFields({
        name: 'content',
        value: msg.content ? clip(msg.content) : '*content not cached — the message was sent before i started, or too long ago*',
      })
      .setFooter({ text: `message ${msg.id}` });
    if (msg.attachments?.size) embed.setDescription(`${embed.data.description}${attachLine(msg)}`);
    await log(msg.guild, 'message', embed, { channelId: msg.channelId, userId: msg.author?.id });
  },

  [Events.MessageBulkDelete]: async (client, messages) => {
    const first = messages.first();
    if (!first?.guild) return;
    const embed = base('🧹 messages bulk deleted', `**${messages.size}** messages were deleted in ${first.channel}`)
      .setFooter({ text: `channel ${first.channelId}` });
    await log(first.guild, 'message', embed, { channelId: first.channelId });
  },

  // ---------- members ----------
  [Events.GuildMemberAdd]: async (client, member) => {
    const embed = base('📥 member joined', `${userLine(member.user)} joined the server`)
      .setThumbnail(member.user.displayAvatarURL({ size: 128 }))
      .setFooter({ text: `account created ${member.user.createdAt.toDateString()} ・ ${member.guild.memberCount} members` });
    await log(member.guild, 'member', embed, { userId: member.id });
  },

  [Events.GuildMemberRemove]: async (client, member) => {
    const roles = member.roles?.cache?.filter((r) => r.id !== member.guild.id).map((r) => `${r}`).join(' ') || '`none`';
    const embed = base('📤 member left', `${userLine(member.user)} left the server`)
      .addFields({ name: 'roles they had', value: roles })
      .setFooter({ text: `they joined ${member.joinedAt?.toDateString() ?? 'unknown'}` });
    await log(member.guild, 'member', embed, { userId: member.id });
  },

  [Events.GuildMemberUpdate]: async (client, oldM, newM) => {
    const lines = [];
    if (oldM.nickname !== newM.nickname) {
      lines.push(`nickname: \`${oldM.nickname ?? oldM.user.username}\` → \`${newM.nickname ?? newM.user.username}\``);
    }
    const added = newM.roles.cache.filter((r) => !oldM.roles.cache.has(r));
    const removed = oldM.roles.cache.filter((r) => !newM.roles.cache.has(r));
    if (added.size) lines.push(`roles added: ${[...added.values()].map((r) => `${r}`).join(' ')}`);
    if (removed.size) lines.push(`roles removed: ${[...removed.values()].map((r) => `${r}`).join(' ')}`);
    const wasTimed = !!oldM.communicationDisabledUntilTimestamp && oldM.communicationDisabledUntilTimestamp > Date.now();
    const isTimed = !!newM.communicationDisabledUntilTimestamp && newM.communicationDisabledUntilTimestamp > Date.now();
    if (isTimed && !wasTimed) lines.push(`timed out until <t:${Math.floor(newM.communicationDisabledUntilTimestamp / 1000)}:f>`);
    if (!isTimed && wasTimed) lines.push('timeout removed');
    if (!lines.length) return;
    const embed = base('👤 member updated', `${userLine(newM.user)}\n-# ${lines.join('\n-# ')}`);
    await log(newM.guild, 'memberupdate', embed, { userId: newM.id });
  },

  // ---------- roles ----------
  [Events.GuildRoleCreate]: async (client, role) => {
    const embed = base('✨ role created', `${role} was created\n-# color \`${role.hexColor}\` ・ hoisted ${role.hoist ? 'yes' : 'no'} ・ mentionable ${role.mentionable ? 'yes' : 'no'}`);
    await log(role.guild, 'role', embed);
  },

  [Events.GuildRoleUpdate]: async (client, oldR, newR) => {
    const lines = [];
    if (oldR.name !== newR.name) lines.push(`name: \`${oldR.name}\` → \`${newR.name}\``);
    if (oldR.hexColor !== newR.hexColor) lines.push(`color: \`${oldR.hexColor}\` → \`${newR.hexColor}\``);
    if (oldR.hoist !== newR.hoist) lines.push(`hoisted: ${oldR.hoist ? 'yes' : 'no'} → ${newR.hoist ? 'yes' : 'no'}`);
    if (oldR.mentionable !== newR.mentionable) lines.push(`mentionable: ${oldR.mentionable ? 'yes' : 'no'} → ${newR.mentionable ? 'yes' : 'no'}`);
    const perms = permDiff(oldR, newR);
    if (perms) lines.push(`permissions:\n${perms}`);
    if (!lines.length) return;
    const embed = base('🎨 role updated', `${newR}\n-# ${lines.join('\n-# ')}`);
    await log(newR.guild, 'role', embed);
  },

  [Events.GuildRoleDelete]: async (client, role) => {
    const embed = base('💥 role deleted', `\`${role.name}\` was deleted\n-# ${role.hexColor} ・ ${role.members?.size ?? 0} members had it`);
    await log(role.guild, 'role', embed);
  },

  // ---------- channels ----------
  [Events.ChannelCreate]: async (client, channel) => {
    if (channel.guildId == null) return;
    const embed = base('🆕 channel created', `${channel} was created\n-# ${ChannelType[channel.type] ?? channel.type}`);
    await log(channel.guild, 'channel', embed, { channelId: channel.id });
  },

  [Events.ChannelUpdate]: async (client, oldC, newC) => {
    if (newC.guildId == null) return;
    const lines = [];
    if (oldC.name !== newC.name) lines.push(`name: \`#${oldC.name}\` → \`#${newC.name}\``);
    if (oldC.topic !== newC.topic) lines.push(`topic: \`${clip(oldC.topic ?? '', 200) || 'none'}\` → \`${clip(newC.topic ?? '', 200) || 'none'}\``);
    if (oldC.nsfw !== newC.nsfw) lines.push(`nsfw: ${oldC.nsfw ? 'yes' : 'no'} → ${newC.nsfw ? 'yes' : 'no'}`);
    if (oldC.rateLimitPerUser !== newC.rateLimitPerUser) lines.push(`slowmode: ${oldC.rateLimitPerUser ?? 0}s → ${newC.rateLimitPerUser ?? 0}s`);
    if (oldC.parentId !== newC.parentId) lines.push(`category: ${oldC.parentId ? `<#${oldC.parentId}>` : 'none'} → ${newC.parentId ? `<#${newC.parentId}>` : 'none'}`);
    if (!lines.length) return;
    const embed = base('🔧 channel updated', `${newC}\n-# ${lines.join('\n-# ')}`);
    await log(newC.guild, 'channel', embed, { channelId: newC.id });
  },

  [Events.ChannelDelete]: async (client, channel) => {
    if (channel.guildId == null) return;
    const embed = base('🗑️ channel deleted', `\`#${channel.name}\` was deleted\n-# ${ChannelType[channel.type] ?? channel.type}`);
    await log(channel.guild, 'channel', embed, { channelId: channel.id });
  },

  // ---------- voice ----------
  [Events.VoiceStateUpdate]: async (client, oldS, newS) => {
    const member = newS.member ?? oldS.member;
    if (!member || member.user.bot) return;
    const oldCh = oldS.channel, newCh = newS.channel;
    if (oldCh?.id === newCh?.id) return; // mute / deafen / stream only — not worth logging
    let title, desc;
    if (!oldCh && newCh) { title = '🔊 joined voice'; desc = `${userLine(member.user)} joined ${newCh}`; }
    else if (oldCh && !newCh) { title = '🔇 left voice'; desc = `${userLine(member.user)} left ${oldCh}`; }
    else { title = '🔀 moved voice'; desc = `${userLine(member.user)} moved from ${oldCh} to ${newCh}`; }
    const embed = base(title, desc);
    await log(member.guild, 'voice', embed, { channelId: newCh?.id ?? oldCh?.id, userId: member.id });
  },

  // ---------- invites (needs the GuildInvites intent — see report) ----------
  [Events.InviteCreate]: async (client, invite) => {
    const embed = base('🔗 invite created', `${invite.inviter ? userLine(invite.inviter) : 'someone'} created an invite for ${invite.channel}\n-# code \`${invite.code}\` ・ max uses ${invite.maxUses || '∞'} ・ expires ${invite.maxAge ? `in ${Math.round(invite.maxAge / 60)}m` : 'never'} ・ temporary ${invite.temporary ? 'yes' : 'no'}`);
    await log(invite.guild, 'invite', embed, { channelId: invite.channelId, userId: invite.inviter?.id });
  },

  [Events.InviteDelete]: async (client, invite) => {
    const embed = base('✂️ invite deleted', `invite \`${invite.code}\` for ${invite.channel} was deleted`);
    await log(invite.guild, 'invite', embed, { channelId: invite.channelId });
  },

  // ---------- emoji & stickers (needs the GuildEmojisAndStickers intent — see report) ----------
  [Events.GuildEmojiCreate]: async (client, emoji) => {
    const embed = base('😀 emoji added', `\`:${emoji.name}:\` was added`).setThumbnail(emoji.imageURL());
    await log(emoji.guild, 'emoji', embed);
  },

  [Events.GuildEmojiUpdate]: async (client, oldE, newE) => {
    if (oldE.name === newE.name) return;
    const embed = base('✏️ emoji renamed', `\`:${oldE.name}:\` → \`:${newE.name}:\``).setThumbnail(newE.imageURL());
    await log(newE.guild, 'emoji', embed);
  },

  [Events.GuildEmojiDelete]: async (client, emoji) => {
    const embed = base('🗑️ emoji deleted', `\`:${emoji.name}:\` was deleted`).setThumbnail(emoji.imageURL());
    await log(emoji.guild, 'emoji', embed);
  },

  [Events.GuildStickerCreate]: async (client, sticker) => {
    const embed = base('🖼️ sticker added', `\`${sticker.name}\` was added`);
    await log(sticker.guild, 'emoji', embed);
  },

  [Events.GuildStickerUpdate]: async (client, oldS, newS) => {
    if (oldS.name === newS.name) return;
    const embed = base('✏️ sticker renamed', `\`${oldS.name}\` → \`${newS.name}\``);
    await log(newS.guild, 'emoji', embed);
  },

  [Events.GuildStickerDelete]: async (client, sticker) => {
    const embed = base('🗑️ sticker deleted', `\`${sticker.name}\` was deleted`);
    await log(sticker.guild, 'emoji', embed);
  },

  // ---------- moderation (bans/unbans from outside novi — novi's own bans already get a case log) ----------
  [Events.GuildBanAdd]: async (client, ban) => {
    // skip bans novi itself issued — those already have a case # in the mod log
    try {
      const logs = await ban.guild.fetchAuditLogs({ type: AuditLogEvent.MemberBanAdd, limit: 1 });
      if (logs.entries.first()?.executor?.id === client.user.id) return;
    } catch { /* no audit-log access — log it anyway, better safe than silent */ }
    const embed = base('🔨 member banned', `${userLine(ban.user)} was banned\n-# reason: ${ban.reason ?? 'no reason given'}`);
    await log(ban.guild, 'moderation', embed, { userId: ban.user.id });
  },

  [Events.GuildBanRemove]: async (client, ban) => {
    const embed = base('🕊️ member unbanned', `${userLine(ban.user)} was unbanned`);
    await log(ban.guild, 'moderation', embed, { userId: ban.user.id });
  },

  // ---------- server ----------
  [Events.GuildUpdate]: async (client, oldG, newG) => {
    const lines = [];
    if (oldG.name !== newG.name) lines.push(`name: \`${oldG.name}\` → \`${newG.name}\``);
    if (oldG.icon !== newG.icon) lines.push('server icon changed');
    if (oldG.verificationLevel !== newG.verificationLevel) lines.push(`verification level: ${oldG.verificationLevel} → ${newG.verificationLevel}`);
    if (oldG.afkChannelId !== newG.afkChannelId) lines.push(`afk channel: ${oldG.afkChannelId ? `<#${oldG.afkChannelId}>` : 'none'} → ${newG.afkChannelId ? `<#${newG.afkChannelId}>` : 'none'}`);
    if (oldG.afkTimeout !== newG.afkTimeout) lines.push(`afk timeout: ${oldG.afkTimeout}s → ${newG.afkTimeout}s`);
    if (!lines.length) return;
    const embed = base('🏰 server updated', lines.join('\n-# '));
    if (newG.iconURL()) embed.setThumbnail(newG.iconURL({ size: 128 }));
    await log(newG, 'server', embed);
  },
};

/** attach every event listener to a client (manual wiring — do NOT use together with the loader's events export). */
function register(client) {
  for (const [event, handler] of Object.entries(handlers)) {
    client.on(event, (...args) =>
      Promise.resolve(handler(client, ...args)).catch((e) => console.error(`[eventlogs] ${event} failed:`, e.message)),
    );
  }
  return Object.keys(handlers).length;
}

module.exports = { EVENTS, EVENT_KEYS, DEFAULT_ON, cfg, defaults, isEnabled: (guildId, key) => on(cfg(guildId), key), log, send, handlers, register };
