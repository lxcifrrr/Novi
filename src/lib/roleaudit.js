/**
 * Spite-style role audit + strip / restore / copy / transfer.
 *
 *   audit    — every role with moderation permissions, and who holds it
 *   strip    — take a member's moderation-permission roles off them (remembered,
 *              so `restore` can give them back)
 *   restore  — give a stripped member their remembered roles back
 *   copy     — give a member another member's roles
 *   transfer — move roles from one member to another
 *
 * Never copied, transferred or strip-restored:
 *   - @everyone, managed roles (bot / integration roles)
 *   - jail / mute / verification roles (matched by name — see PROTECTED_NAMES)
 *   - roles above the bot's highest role, or above the invoker's highest
 *     role (unless the invoker is the server owner)
 *   - roles with the Administrator permission (copy / transfer only — strip
 *     can still take them off, that is the point of stripping)
 *
 * Stripped roles are remembered lazily under db.guild(id).roleaudit.stripped
 *   { [userId]: { roles: [roleId], by: modId, reason, at } }
 * No wiring is needed elsewhere: the command file is picked up by the loader.
 */
const { PermissionFlagsBits: P } = require('discord.js');
const db = require('./db');

/** moderation permissions — the same set role menus refuse to hand out (src/lib/roles.js) */
const MOD_PERMS = [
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

/** the moderation-permission labels a role grants (empty = not a mod role) */
function modPermsOf(role) {
  return MOD_PERMS.filter(([bit]) => role.permissions.has(bit)).map(([, label]) => label);
}

/** does this role grant any moderation permission? */
function isModRole(role) {
  return modPermsOf(role).length > 0;
}

/** jail / mute / verification roles — never copied, transferred or strip-restored */
const PROTECTED_NAMES = /\b(jail|jailed|mute|muted|timeout|verif\w*|unverif\w*|quarantine|suspect|punish\w*)\b/i;
function isProtectedRole(role) {
  return PROTECTED_NAMES.test(role.name);
}

/**
 * Why a role may NOT be copied / transferred / strip-restored, or null if it may.
 * `allowAdmin` is true for strip / restore (taking admin away is the point),
 * false for copy / transfer (admin is too powerful to hand out by copying).
 */
function exclusionReason(guild, invoker, role, { allowAdmin = false } = {}) {
  if (!role) return 'that role no longer exists';
  if (role.id === guild.id) return 'the @everyone role';
  if (role.managed) return 'managed by an integration or bot';
  if (isProtectedRole(role)) return 'a jail / mute / verification role';
  const me = guild.members.me;
  if (me && role.position >= me.roles.highest.position) return 'above my highest role';
  if (invoker && invoker.id !== guild.ownerId && role.position >= invoker.roles.highest.position) return 'above your highest role';
  if (!allowAdmin && role.permissions.has(P.Administrator)) return 'has administrator — too powerful to hand out by copying';
  return null;
}

/** the usual "can you do that to this member" guard (mirrors moderation.js) */
function guardTarget(guild, invoker, target) {
  if (!target) return "i can't find that member in this server.";
  if (target.id === invoker.id) return "you can't do that to yourself~";
  if (target.id === guild.client.user.id) return 'nice try, but not me! ♡';
  if (target.id === guild.ownerId) return "that's the server owner!";
  const me = guild.members.me;
  if (me && target.roles.highest.position >= me.roles.highest.position) return "that member's top role is higher than (or equal to) mine.";
  if (invoker.id !== guild.ownerId && target.roles.highest.position >= invoker.roles.highest.position) return "that member's top role is higher than (or equal to) yours.";
  return null;
}

/** every mod role in the server, highest first, with its perms and holders */
function auditRoles(guild) {
  return [...guild.roles.cache.values()]
    .filter(isModRole)
    .sort((a, b) => b.position - a.position)
    .map((role) => ({ role, perms: modPermsOf(role), holders: [...role.members.values()] }));
}

/** a member's roles split into transferable vs skipped (with the reason each was skipped) */
function splitRoles(guild, invoker, member, { allowAdmin = false } = {}) {
  const ok = [], skipped = [];
  for (const role of member.roles.cache.values()) {
    const why = exclusionReason(guild, invoker, role, { allowAdmin });
    if (why) skipped.push({ role, why });
    else ok.push(role);
  }
  return { ok, skipped };
}

/** a member's moderation-permission roles that can actually be stripped */
function strippableRoles(guild, invoker, member) {
  return [...member.roles.cache.values()].filter((r) => isModRole(r) && !exclusionReason(guild, invoker, r, { allowAdmin: true }));
}

// ---------- storage (lazy, under the guild — no db.js change) ----------
function cfg(guildId) {
  const g = db.guild(guildId);
  g.roleaudit ??= { stripped: {} };
  g.roleaudit.stripped ??= {};
  return g.roleaudit;
}

function rememberStrip(guildId, userId, roleIds, byId, reason) {
  cfg(guildId).stripped[userId] = { roles: [...roleIds], by: byId, reason, at: Date.now() };
  db.save();
}

function getStrip(guildId, userId) {
  return cfg(guildId).stripped[userId] ?? null;
}

function clearStrip(guildId, userId) {
  delete cfg(guildId).stripped[userId];
  db.save();
}

module.exports = {
  MOD_PERMS, modPermsOf, isModRole, isProtectedRole, exclusionReason,
  guardTarget, auditRoles, splitRoles, strippableRoles,
  rememberStrip, getStrip, clearStrip,
};
