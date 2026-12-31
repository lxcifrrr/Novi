/** security — shared helpers for NOVI's Batch 2 security depth:
 * fake permissions, honeypot, join gate, role guard / role cap.
 *
 * Storage is lazy per-guild state on db.guild(id) (never touches db.js
 * defaults): `fakeperms`, `honeypot`, `joingate`, `roleguard`.
 * Nothing here logs the bot in or touches the real database file directly.
 */
const { PermissionFlagsBits: P, PermissionsBitField } = require('discord.js');
const db = require('./db');
const access = require('./access');
const { colors } = require('./theme');
const { isModuleOn, moduleForCommand } = require('./modules');

const TIMEOUT_MS = 60 * 60_000; // 1 hour, for the `timeout` punish
const PUNISHES = ['ban', 'kick', 'strip', 'timeout', 'warn']; // warn = log only, no punish

// ---------- lazy per-guild settings ----------
function fakepermsSettings(guildId) {
  const g = db.guild(guildId);
  g.fakeperms ??= { grants: {} }; // targetId (user or role) -> [command names]
  g.fakeperms.grants ??= {};
  return g.fakeperms;
}

function honeypotSettings(guildId) {
  const g = db.guild(guildId);
  g.honeypot ??= { enabled: false, channel: null, punish: 'kick', exemptUsers: [], exemptRoles: [], hits: [] };
  const h = g.honeypot;
  h.exemptUsers ??= [];
  h.exemptRoles ??= [];
  h.hits ??= [];
  return h;
}

function joingateSettings(guildId) {
  const g = db.guild(guildId);
  g.joingate ??= {
    enabled: false, channel: null, verifiedRole: null,
    questions: ['Why do you want to join this server?', 'How did you find us?', 'Anything else we should know?'],
    pending: {}, // userId -> { answers: [], at }
  };
  const j = g.joingate;
  j.questions ??= [];
  j.pending ??= {};
  return j;
}

function roleguardSettings(guildId) {
  const g = db.guild(guildId);
  g.roleguard ??= {
    enabled: false, punish: 'strip',
    sensitiveRoles: [], authorisedUsers: [], authorisedRoles: [], blacklist: [],
    caps: {}, // roleId -> max members
  };
  const r = g.roleguard;
  r.sensitiveRoles ??= [];
  r.authorisedUsers ??= [];
  r.authorisedRoles ??= [];
  r.blacklist ??= [];
  r.caps ??= {};
  return r;
}

// ---------- shared punish + logging ----------
/** apply one punish to a member. 'warn' logs only. Returns a short detail string. */
async function punishMember(guild, member, punish, reason) {
  if (!member) return 'member already left — nothing to punish';
  if (member.id === guild.ownerId) return 'member is the server owner — no action taken';
  if (punish === 'warn') return 'logged only (punish is `warn`)';
  try {
    if (punish === 'ban') {
      await guild.members.ban(member.id, { reason });
      return 'banned';
    }
    if (punish === 'kick') {
      await member.kick(reason);
      return 'kicked';
    }
    if (punish === 'strip') {
      const removable = member.roles.cache.filter((r) => !r.managed && r.id !== guild.id);
      if (removable.size) await member.roles.remove(removable, reason);
      return removable.size ? `stripped ${removable.size} role${removable.size === 1 ? '' : 's'}` : 'had no roles to strip';
    }
    // timeout
    await member.timeout(TIMEOUT_MS, reason);
    return `timed out for ${TIMEOUT_MS / 60_000} minutes`;
  } catch (e) {
    return `punish failed (${punish}): ${(e.message ?? e).toString().slice(0, 120)}`;
  }
}

/** send an embed to the server's mod-log channel (db.guild(id).logChannel), if set */
async function modlog(guild, embed) {
  const id = db.guild(guild.id).logChannel;
  const ch = id && (await guild.channels.fetch(id).catch(() => null));
  await ch?.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

/** append one entry to the moderation case log. Returns the case number. */
function addCase(client, guild, type, userId, reason) {
  const g = db.guild(guild.id);
  g.cases++;
  g.caselog.push({ id: g.cases, type, user: userId, mod: client.user.id, reason, at: Date.now() });
  if (g.caselog.length > 200) g.caselog.shift();
  db.save();
  return g.cases;
}

/** DM the server owner (best effort — returns false when DMs are closed) */
async function dmOwner(guild, embed) {
  try {
    const owner = await guild.fetchOwner();
    await owner.send({ embeds: [embed] });
    return true;
  } catch {
    return false;
  }
}

// ---------- fake permissions ----------
/** commands that can never be granted by fake perms (dev / core / itself) */
const BLOCKED_GRANTS = new Set([
  'help', 'setup', 'fakeperms', 'dev', 'restart', 'reload', 'dev-menu',
  'error-console', 'fix', 'staff-menu', 'staff-console',
]);

/** does this member hold a fake-perm grant for `cmdName` (directly or via a role)? */
function hasFakePerm(guildId, member, cmdName) {
  if (!member) return false;
  const grants = fakepermsSettings(guildId).grants;
  for (const [targetId, cmds] of Object.entries(grants)) {
    if (!cmds.includes(cmdName)) continue;
    if (targetId === member.id) return true;
    if (member.roles?.cache?.has(targetId)) return true;
  }
  return false;
}

/** which grants cover this member for this command: [{ id, kind: 'user'|'role' }] */
function fakeGrantsFor(guildId, member, cmdName) {
  const out = [];
  const grants = fakepermsSettings(guildId).grants;
  for (const [targetId, cmds] of Object.entries(grants)) {
    if (!cmds.includes(cmdName)) continue;
    if (targetId === member.id) out.push({ id: targetId, kind: 'user' });
    else if (member.roles?.cache?.has(targetId)) out.push({ id: targetId, kind: 'role' });
  }
  return out;
}

/**
 * Full effective-permission breakdown for one member + one command:
 * real Discord permissions vs fake-perm grants vs owner/dev.
 * `cmd` is a loaded command object (with .data.name, .json, .category).
 */
function commandAccess(guildId, member, cmd) {
  const req = cmd.json?.default_member_permissions ? BigInt(cmd.json.default_member_permissions) : null;
  const realBits = req != null ? new PermissionsBitField(req).toArray() : [];
  const staffOk = cmd.category !== 'staff' || access.isStaff(member);
  const bitsOk = req == null || member.permissions.has(req);
  const hasReal = staffOk && bitsOk;
  const isOwner = member.id === member.guild.ownerId;
  const isDev = access.isDev(member.id);
  const fake = fakeGrantsFor(guildId, member, cmd.data.name);
  const key = moduleForCommand(cmd.data.name);
  return {
    allowed: isDev || isOwner || hasReal || fake.length > 0,
    via: isDev ? 'dev' : isOwner ? 'owner' : hasReal ? 'real' : fake.length ? 'fake' : 'none',
    hasReal, staffOk, bitsOk, realBits, fake,
    moduleKey: key, moduleOn: key ? isModuleOn(guildId, key) : true,
  };
}

// ---------- name filter (shared by automod) ----------
/** substring match, case-insensitive — usernames usually embed the word, so no word boundaries */
function nameHit(text, list) {
  const lower = String(text ?? '').toLowerCase();
  return (list ?? []).find((w) => w && lower.includes(String(w).toLowerCase())) ?? null;
}

module.exports = {
  TIMEOUT_MS, PUNISHES,
  fakepermsSettings, honeypotSettings, joingateSettings, roleguardSettings,
  punishMember, modlog, addCase, dmOwner,
  BLOCKED_GRANTS, hasFakePerm, fakeGrantsFor, commandAccess,
  nameHit,
  // re-exported so command files need only this lib for the permission bits
  P,
};
