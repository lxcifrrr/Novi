/**
 * Reaction / button / dropdown role menus.
 *
 * Staff post a menu with /roles <kind> create, then members self-assign:
 *   reaction — react to get a role, un-react to lose it
 *   button   — click to toggle a role (exclusive mode: only one at a time)
 *   dropdown — pick from a select menu; the member's roles from this menu
 *              become exactly what they picked (exclusive mode: max 1)
 *
 * Menus live lazily under the guild's existing settings:
 *   db.guild(id).roles = { menus: { [messageId]: menu } }
 * No wiring is needed elsewhere: the command file registers the button
 * handler via `buttons` and the reaction + select-menu handlers via
 * `events`, both of which src/lib/loader.js + src/index.js pick up
 * automatically. Select menus are NOT routed by index.js's button branch,
 * which is why the InteractionCreate listener lives in `events`.
 */
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  EmbedBuilder, MessageFlags, PermissionFlagsBits: P,
} = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const errors = require('./errors');
const { colors, footer } = require('./theme');
const { isModuleOn } = require('./modules');

const eph = MessageFlags.Ephemeral;
const REASON = 'novi role menu';

const MAX_MENUS = 25;
const MAX_REACTION_ROLES = 20; // discord caps reactions on one message at 20
const MAX_BUTTON_ROLES = 25;   // 5 action rows x 5 buttons
const MAX_DROPDOWN_ROLES = 25; // discord caps select options at 25
const LIMITS = { reaction: MAX_REACTION_ROLES, button: MAX_BUTTON_ROLES, dropdown: MAX_DROPDOWN_ROLES };

/** permissions too powerful to hand out through a self-assign menu */
const DANGEROUS = [
  [P.Administrator, 'administrator'],
  [P.ManageGuild, 'manage server'],
  [P.ManageRoles, 'manage roles'],
  [P.ManageChannels, 'manage channels'],
  [P.ManageWebhooks, 'manage webhooks'],
  [P.BanMembers, 'ban members'],
  [P.KickMembers, 'kick members'],
  [P.ModerateMembers, 'timeout members'],
  [P.ManageMessages, 'manage messages'],
  [P.ManageNicknames, 'manage nicknames'],
  [P.ManageEmojisAndStickers, 'manage emojis'],
  [P.ManageThreads, 'manage threads'],
  [P.ManageEvents, 'manage events'],
  [P.MoveMembers, 'move members'],
  [P.MuteMembers, 'mute members'],
  [P.DeafenMembers, 'deafen members'],
  [P.MentionEveryone, 'mention everyone'],
];

// ---------- storage (lazy, under the guild's existing config) ----------
function cfg(guildId) {
  const g = db.guild(guildId);
  if (!g.roles) g.roles = { menus: {} };
  if (!g.roles.menus) g.roles.menus = {};
  return g.roles;
}

function getMenu(guildId, messageId) {
  return cfg(guildId).menus[messageId] ?? null;
}

/** a bare message id, or the id at the end of a discord message link */
function parseMessageRef(str) {
  const m = String(str ?? '').match(/(\d{17,25})\s*$/);
  return m ? m[1] : null;
}

// ---------- validation ----------
async function botMember(guild) {
  return guild.members.me ?? await guild.members.fetchMe().catch(() => null);
}

/** null = safe to hand out, otherwise the reason it isn't */
async function validateRole(guild, role) {
  if (!role) return "i couldn't find that role.";
  if (role.id === guild.id) return 'that is the @everyone role — everyone already has it.';
  if (role.managed) return "that role is managed by an integration (like a bot) and can't be handed out.";
  const me = await botMember(guild);
  if (!me) return "i can't see my own member record in this server right now — try again in a moment.";
  if (!me.permissions.has(P.ManageRoles)) return 'i need the **manage roles** permission to hand out roles.';
  if (role.position >= me.roles.highest.position) return 'that role sits above my highest role — drag my role higher in server settings first.';
  const bad = DANGEROUS.find(([bit]) => role.permissions.has(bit));
  if (bad) return `that role has the **${bad[1]}** permission — too powerful to hand out with a role menu.`;
  return null;
}

// ---------- emoji ----------
const CUSTOM_EMOJI = /^<a?:[a-zA-Z0-9_]+:(\d+)>$/;
const customEmojiId = (str) => (String(str ?? '').trim().match(CUSTOM_EMOJI) ?? [])[1] ?? null;

/** null = usable, otherwise the reason it isn't (unicode can't be checked until discord tries it) */
function validateEmoji(guild, str) {
  const id = customEmojiId(str);
  if (!id) return null;
  if (!guild.emojis.cache.has(id)) return "that custom emoji isn't from this server — use one of this server's emojis, or a unicode emoji.";
  return null;
}

/** does this reaction's emoji match the emoji stored for a menu entry? */
function emojiMatches(reactionEmoji, stored) {
  const id = customEmojiId(stored);
  if (id) return reactionEmoji.id === id;
  return reactionEmoji.id == null && reactionEmoji.name === String(stored).trim();
}

// ---------- rendering (violet theme, classic compact embeds) ----------
const menuTitle = (menu) => (menu.title?.trim() || 'pick your roles');

function liveRoles(menu, guild) {
  return menu.roles
    .map((e) => ({ ...e, role: guild.roles.cache.get(e.roleId) }))
    .filter((e) => e.role);
}

/** roles actually shown — capped at what discord allows per menu kind, so a
 *  stale oversized record can never produce an invalid message */
function shownRoles(menu, guild) {
  return liveRoles(menu, guild).slice(0, LIMITS[menu.kind]);
}

function menuEmbed(menu, guild) {
  const entries = shownRoles(menu, guild);
  const lines = entries.map((e) => {
    const left = e.emoji ? `${e.emoji} ` : '• ';
    return e.label ? `${left}**${e.label}** ・ <@&${e.role.id}>` : `${left}<@&${e.role.id}>`;
  });
  const hint = menu.kind === 'reaction'
    ? '-# react to get a role ・ react again to remove it'
    : menu.kind === 'button'
      ? menu.exclusive ? '-# pick one — clicking another swaps it' : '-# click a button to add or remove a role'
      : menu.exclusive ? '-# pick one role from the menu below' : '-# pick as many as you like from the menu below';
  const desc = lines.length ? [...lines, '', hint].join('\n') : `no roles on this menu yet\n\n${hint}`;
  return new EmbedBuilder().setColor(colors.main).setTitle(`✦ ${menuTitle(menu)}`)
    .setDescription(desc).setFooter({ text: footer });
}

function renderMenu(menu, guild) {
  const entries = shownRoles(menu, guild);
  const components = [];
  if (menu.kind === 'button') {
    for (let i = 0; i < entries.length; i += 5) {
      components.push(new ActionRowBuilder().addComponents(entries.slice(i, i + 5).map((e) => {
        const b = new ButtonBuilder().setCustomId(`roles:btn:${menu.id}:${e.role.id}`)
          .setLabel((e.label || e.role.name).slice(0, 80)).setStyle(ButtonStyle.Secondary);
        if (e.emoji) b.setEmoji(e.emoji);
        return b;
      })));
    }
  } else if (menu.kind === 'dropdown') {
    if (entries.length) {
      const max = menu.exclusive ? 1 : Math.max(1, Math.min(menu.max ?? entries.length, entries.length));
      const min = Math.max(0, Math.min(menu.min ?? 0, max));
      components.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId(`roles:select:${menu.id}`)
          .setPlaceholder(menu.exclusive ? 'pick one role…' : 'pick your roles…')
          .setMinValues(min).setMaxValues(max)
          .addOptions(entries.map((e) => {
            const o = { label: (e.label || e.role.name).slice(0, 100), value: e.role.id };
            if (e.emoji) o.emoji = e.emoji;
            return o;
          })),
      ));
    }
  }
  return { embeds: [menuEmbed(menu, guild)], components };
}

/** re-render a menu message; drops the record if the message was deleted.
 *  @returns the message, or null */
async function refreshMenu(client, menu) {
  try {
    const ch = await client.channels.fetch(menu.channelId);
    if (!ch?.isTextBased?.()) return null;
    const msg = await ch.messages.fetch(menu.id);
    await msg.edit(renderMenu(menu, ch.guild));
    return msg;
  } catch (e) {
    if (e?.code === 10008) { // unknown message — the menu is gone, drop the stale record
      delete cfg(menu.guildId).menus[menu.id];
      db.save();
    }
    return null;
  }
}

// ---------- granting ----------
async function addRole(member, roleId) {
  const role = member.guild.roles.cache.get(roleId);
  if (!role) return { error: 'that role no longer exists.' };
  if (member.roles.cache.has(roleId)) return { already: role };
  try { await member.roles.add(role, REASON); return { added: role }; }
  catch { return { error: `i couldn't give you ${role} — it may sit above my highest role now.` }; }
}

async function removeRole(member, roleId) {
  const role = member.guild.roles.cache.get(roleId);
  if (!role) return { error: 'that role no longer exists.' };
  if (!member.roles.cache.has(roleId)) return { already: role };
  try { await member.roles.remove(role, REASON); return { removed: role }; }
  catch { return { error: `i couldn't remove ${role} — it may sit above my highest role now.` }; }
}

/** toggle one role; exclusive menus drop the member's other roles from this menu first */
async function toggleRole(member, menu, roleId) {
  if (!menu.roles.some((e) => e.roleId === roleId)) return { error: 'that role is no longer on this menu.' };
  if (member.roles.cache.has(roleId)) {
    const r = await removeRole(member, roleId);
    return r.error ? { error: r.error } : { added: [], removed: [r.removed] };
  }
  let removed = [];
  if (menu.exclusive) {
    const others = menu.roles.map((e) => e.roleId).filter((id) => id !== roleId && member.roles.cache.has(id));
    if (others.length) {
      try {
        await member.roles.remove(others, REASON);
        removed = others.map((id) => member.guild.roles.cache.get(id)).filter(Boolean);
      } catch { /* the add below surfaces the real problem */ }
    }
  }
  const a = await addRole(member, roleId);
  if (a.error) return { error: a.error, added: [], removed };
  return { added: [a.added], removed };
}

/** dropdown: the member's roles from this menu become exactly what they picked */
async function syncRoles(member, menu, selectedIds) {
  const wanted = [...new Set(selectedIds)].filter((id) => menu.roles.some((e) => e.roleId === id));
  const current = menu.roles.map((e) => e.roleId).filter((id) => member.roles.cache.has(id));
  const toAdd = wanted.filter((id) => !current.includes(id));
  const toRemove = current.filter((id) => !wanted.includes(id));
  const added = [], removed = [];
  for (const id of toAdd) {
    const r = await addRole(member, id);
    if (r.added) added.push(r.added);
    else if (r.error) return { error: r.error, added, removed };
  }
  if (toRemove.length) {
    try {
      await member.roles.remove(toRemove, REASON);
      removed.push(...toRemove.map((id) => member.guild.roles.cache.get(id)).filter(Boolean));
    } catch {
      return { error: "i couldn't remove some roles — they may sit above my highest role now.", added, removed };
    }
  }
  return { added, removed };
}

const changeSummary = (added = [], removed = []) => {
  const bits = [];
  if (added.length) bits.push(`added ${added.map((r) => `${r}`).join(', ')}`);
  if (removed.length) bits.push(`removed ${removed.map((r) => `${r}`).join(', ')}`);
  return bits.join(' ・ ') || 'nothing changed';
};

// ---------- interaction handlers ----------
async function handleButton(i) {
  const [, , messageId, roleId] = i.customId.split(':');
  const menu = getMenu(i.guild.id, messageId);
  if (!menu || menu.kind !== 'button') {
    return i.reply({ embeds: [embeds.error('this role menu no longer exists.')], flags: eph }).catch(() => {});
  }
  try {
    const res = await toggleRole(i.member, menu, roleId);
    if (res.error) return i.reply({ embeds: [embeds.error(res.error)], flags: eph }).catch(() => {});
    return i.reply({ embeds: [embeds.success(changeSummary(res.added, res.removed))], flags: eph }).catch(() => {});
  } catch (e) {
    errors.report(i.client, e, { source: 'button', command: i.customId, userId: i.user.id, guildId: i.guildId });
    return i.reply({ embeds: [embeds.error('something went wrong on my end — sorry! ♡')], flags: eph }).catch(() => {});
  }
}

async function handleSelect(i) {
  const messageId = i.customId.slice('roles:select:'.length);
  const menu = getMenu(i.guild.id, messageId);
  if (!menu || menu.kind !== 'dropdown') {
    return i.reply({ embeds: [embeds.error('this role menu no longer exists.')], flags: eph }).catch(() => {});
  }
  try {
    const res = await syncRoles(i.member, menu, i.values);
    if (res.error) return i.reply({ embeds: [embeds.error(res.error)], flags: eph }).catch(() => {});
    return i.reply({ embeds: [embeds.success(changeSummary(res.added, res.removed))], flags: eph }).catch(() => {});
  } catch (e) {
    errors.report(i.client, e, { source: 'select', command: i.customId, userId: i.user.id, guildId: i.guildId });
    return i.reply({ embeds: [embeds.error('something went wrong on my end — sorry! ♡')], flags: eph }).catch(() => {});
  }
}

/** registered via the command file's `events` export — index.js only routes
 *  buttons centrally, so select menus need this listener. Ignores everything
 *  that isn't one of ours. */
async function onInteractionCreate(client, i) {
  if (!i.isStringSelectMenu?.() || !i.customId.startsWith('roles:select:')) return;
  if (i.guildId && !isModuleOn(i.guildId, 'roles')) return; // Batch 2 module gate
  await handleSelect(i);
}

// ---------- reaction handlers ----------
async function onReactionAdd(client, reaction, user) {
  if (user.bot) return;
  try {
    if (reaction.partial) reaction = await reaction.fetch().catch(() => null);
    if (!reaction) return;
    const msg = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
    if (!msg?.guild) return;
    if (!isModuleOn(msg.guild.id, 'roles')) return; // Batch 2 module gate
    const menu = getMenu(msg.guild.id, msg.id);
    if (!menu || menu.kind !== 'reaction') return;
    const entry = menu.roles.find((e) => emojiMatches(reaction.emoji, e.emoji));
    if (!entry) return;
    const member = await msg.guild.members.fetch(user.id).catch(() => null);
    if (!member) return;
    const res = await addRole(member, entry.roleId);
    if (res.error) await reaction.users.remove(user.id).catch(() => {}); // don't leave a lying reaction behind
  } catch (e) {
    errors.report(client, e, { source: 'event', command: 'MessageReactionAdd' });
  }
}

async function onReactionRemove(client, reaction, user) {
  if (user.bot) return;
  try {
    if (reaction.partial) reaction = await reaction.fetch().catch(() => null);
    if (!reaction) return;
    const msg = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
    if (!msg?.guild) return;
    if (!isModuleOn(msg.guild.id, 'roles')) return; // Batch 2 module gate
    const menu = getMenu(msg.guild.id, msg.id);
    if (!menu || menu.kind !== 'reaction') return;
    const entry = menu.roles.find((e) => emojiMatches(reaction.emoji, e.emoji));
    if (!entry) return;
    const member = await msg.guild.members.fetch(user.id).catch(() => null);
    if (!member) return;
    await removeRole(member, entry.roleId);
  } catch (e) {
    errors.report(client, e, { source: 'event', command: 'MessageReactionRemove' });
  }
}

module.exports = {
  cfg, getMenu, parseMessageRef, validateRole, validateEmoji, botMember, emojiMatches,
  menuEmbed, renderMenu, refreshMenu,
  toggleRole, syncRoles, changeSummary,
  handleButton, handleSelect, onInteractionCreate, onReactionAdd, onReactionRemove,
  MAX_MENUS, LIMITS,
};
