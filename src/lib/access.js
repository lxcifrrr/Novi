const { PermissionFlagsBits: P, PermissionsBitField } = require('discord.js');
const db = require('./db');

const devIds = () => (process.env.DEV_IDS ?? '').split(/[,\s]+/).filter(Boolean);
const isDev = (id) => devIds().includes(id);
/** the bot owner (OWNER_ID, or the first developer) — for the most sensitive controls */
const isOwner = (id) => (process.env.OWNER_ID ? process.env.OWNER_ID === id : devIds()[0] === id);
const isTrusted = (member) => {
  if (!member) return false;
  const role = db.guild(member.guild.id).trusted;
  return !!role && member.roles.cache.has(role);
};

const STAFF_PERMS = [
  P.Administrator, P.ManageGuild, P.ManageMessages, P.ModerateMembers,
  P.KickMembers, P.BanMembers, P.ManageChannels, P.ManageRoles,
];
/** anyone holding at least one moderation / management permission */
const isStaff = (member) => !!member && STAFF_PERMS.some((p) => member.permissions.has(p));

const requiredBits = (cmd) => {
  const p = cmd.json?.default_member_permissions;
  return p ? BigInt(p) : null;
};
const permNames = (bits) =>
  new PermissionsBitField(bits).toArray().map((n) => n.replace(/([a-z])([A-Z])/g, '$1 $2'));

/** can this person see / use the command? (used by /help filtering) */
function canUse(cmd, member, user) {
  if (cmd.category === 'developer') return isDev(user.id);
  // Batch 2 fake perms: a grant makes the command visible in help for its
  // holder (never for dev-only — handled above — or blocked-grant commands).
  // Lazy require: security.js requires this file, so a top-level require
  // would be circular.
  if (member?.guild && !require('./security').BLOCKED_GRANTS.has(cmd.data.name)
    && require('./security').hasFakePerm(member.guild.id, member, cmd.data.name)) return true;
  if (cmd.category === 'staff' && !isStaff(member)) return false;
  const req = requiredBits(cmd);
  if (req != null && member) return member.permissions.has(req);
  return true;
}

/** gate before running. returns null (ok) or { message, silent } */
function check(cmd, member, user) {
  const name = cmd.data.name;
  if (cmd.category === 'developer' && !isDev(user.id)) {
    return { message: 'that command is for the bot developers only.', silent: true };
  }
  if (!isDev(user.id) && db.global().blacklist.includes(user.id)) {
    return { message: "you've been blocked from using novi.", silent: true };
  }
  if (!isDev(user.id) && db.global().disabled.includes(name)) {
    return { message: 'that command is temporarily disabled. please try again later~' };
  }
  if (cmd.category === 'staff' && !isStaff(member)) {
    return { message: 'this is a **staff** command — you need moderation permissions to use it.' };
  }
  const req = requiredBits(cmd);
  if (req != null && !(member?.permissions.has(req))) {
    return { message: `you need the **${permNames(req).join(' + ')}** permission to use this.` };
  }
  return null;
}

module.exports = { isOwner, isTrusted, isDev, isStaff, canUse, check, devIds, permNames, requiredBits };
