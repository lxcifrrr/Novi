/** antinuke — rolling-window rate limits on destructive actions, with a configurable punish.
 * Guards: mass bans, mass kicks, role deletes, channel deletes, emoji deletes,
 * webhook create/delete, bot adds, vanity URL changes.
 *
 * Settings live lazily under the guild's existing config (db.guild(id).antinuke).
 * Nothing here touches the database file directly — all persistence goes through
 * the existing db helpers. Snapshot/restore is deliberately OUT of scope.
 *
 * Wiring: none needed. src/commands/antinuke.js exports an `events` map and the
 * loader (src/lib/loader.js) wires every command file's events automatically.
 */
const { AuditLogEvent, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const db = require('./db');
const { colors } = require('./theme');
const { isModuleOn } = require('./modules');
const sec = require('./security');

const TIMEOUT_MS = 60 * 60_000; // 1 hour, for the `timeout` punish
const AUDIT_WINDOW_MS = 10_000; // audit-log entries older than this aren't "the" executor

const PUNISHES = ['ban', 'kick', 'strip', 'timeout'];

// ---------- dangerous-permission watch ----------
// Watches the 12 dangerous permissions being granted to / removed from a
// role or a member. Warn-by-default: a DM to the server owner + a mod-log
// entry. Punishments (ban/kick/strip/timeout) are opt-in per permission,
// and removals are only ever logged — never punished.
const PERM_WATCH = [
  { key: 'administrator', label: 'Administrator', bit: PermissionFlagsBits.Administrator },
  { key: 'ban_members', label: 'Ban Members', bit: PermissionFlagsBits.BanMembers },
  { key: 'kick_members', label: 'Kick Members', bit: PermissionFlagsBits.KickMembers },
  { key: 'moderate_members', label: 'Timeout Members', bit: PermissionFlagsBits.ModerateMembers },
  { key: 'manage_guild', label: 'Manage Server', bit: PermissionFlagsBits.ManageGuild },
  { key: 'manage_channels', label: 'Manage Channels', bit: PermissionFlagsBits.ManageChannels },
  { key: 'manage_roles', label: 'Manage Roles', bit: PermissionFlagsBits.ManageRoles },
  { key: 'manage_webhooks', label: 'Manage Webhooks', bit: PermissionFlagsBits.ManageWebhooks },
  { key: 'manage_expressions', label: 'Manage Expressions', bit: PermissionFlagsBits.ManageGuildExpressions },
  { key: 'manage_nicknames', label: 'Manage Nicknames', bit: PermissionFlagsBits.ManageNicknames },
  { key: 'mention_everyone', label: 'Mention Everyone', bit: PermissionFlagsBits.MentionEveryone },
  { key: 'view_audit_log', label: 'View Audit Log', bit: PermissionFlagsBits.ViewAuditLog },
];
const PERM_WATCH_MODES = ['warn', 'ban', 'kick', 'strip', 'timeout', 'off'];

/** lazy perm-watch settings, stored under the antinuke settings (on by default, warn everywhere) */
function permwatchSettings(guildId) {
  const a = settings(guildId);
  a.permwatch ??= { enabled: true, modes: {} };
  a.permwatch.modes ??= {};
  for (const p of PERM_WATCH) a.permwatch.modes[p.key] ??= 'warn';
  return a.permwatch;
}

/** pure diff of two PermissionsBitFields over the watched permissions */
function permDiff(oldPerms, newPerms) {
  const granted = [], removed = [];
  for (const p of PERM_WATCH) {
    const had = oldPerms.has(p.bit), has = newPerms.has(p.bit);
    if (!had && has) granted.push(p.key);
    if (had && !has) removed.push(p.key);
  }
  return { granted, removed };
}

/**
 * Handle granted/removed dangerous permissions. Grants warn (DM to the owner
 * + mod log) by default, or punish the actor when that permission's mode
 * says so. Removals are only logged. Returns what happened, or null.
 */
async function watchPerms(client, guild, { targetLabel, targetId, granted, removed, actor }) {
  if (!isModuleOn(guild.id, 'antinuke')) return null;
  const pw = permwatchSettings(guild.id);
  if (!pw.enabled || (!granted.length && !removed.length)) return null;
  const out = [];

  for (const key of granted) {
    const perm = PERM_WATCH.find((p) => p.key === key);
    const mode = pw.modes[key] ?? 'warn';
    if (mode === 'off') continue;
    let detail;
    if (mode === 'warn' || !actor || actor.id === guild.ownerId || actor.id === client.user.id) {
      detail = mode === 'warn' ? 'warned the owner' : 'no punish — actor is the owner, NOVI, or unknown';
    } else {
      const member = await guild.members.fetch(actor.id).catch(() => null);
      detail = await sec.punishMember(guild, member, mode, `antinuke perm watch: granted ${perm.label} to ${targetLabel}`);
    }
    const caseId = sec.addCase(client, guild, `permwatch ${key}`, actor?.id ?? targetId, `antinuke perm watch: ${perm.label} granted to ${targetLabel}`);
    const embed = new EmbedBuilder().setColor(colors.red).setTitle(`🛡️ permission watch ・ ${perm.label}`)
      .setDescription(`**${perm.label}** was granted to ${targetLabel}.\n**by** ・ ${actor ? `${actor}` : '`unknown (no audit log entry)`'}\n**action** ・ ${detail}\n-# case #${caseId} ・ mode is \`${mode}\` — change it with \`n!antinuke permwatch set\``)
      .setTimestamp();
    await sec.dmOwner(guild, embed);
    await modlog(guild, embed);
    out.push({ key, mode, detail });
  }

  if (removed.length) {
    const labels = removed.map((k) => PERM_WATCH.find((p) => p.key === k).label);
    await modlog(
      guild,
      new EmbedBuilder().setColor(colors.butter).setTitle('🛡️ permission watch')
        .setDescription(`**${labels.join(', ')}** was removed from ${targetLabel}.\n**by** ・ ${actor ? `${actor}` : '`unknown (no audit log entry)`'}\n-# removals are only ever logged — never punished`)
        .setTimestamp(),
    );
    out.push({ key: removed.join(','), mode: 'logged', detail: 'removal logged' });
  }
  return out.length ? out : null;
}

/** role permissions changed — watch for dangerous grants/removals */
async function permWatchRole(client, guild, oldRole, newRole) {
  const { granted, removed } = permDiff(oldRole.permissions, newRole.permissions);
  if (!granted.length && !removed.length) return null;
  const found = await auditExecutor(guild, [AuditLogEvent.RoleUpdate], newRole.id);
  return watchPerms(client, guild, { targetLabel: `role ${newRole}`, targetId: newRole.id, granted, removed, actor: found?.executor ?? null });
}

/** member's effective permissions changed (usually via a role add/remove) */
async function permWatchMember(client, guild, oldMember, newMember) {
  const { granted, removed } = permDiff(oldMember.permissions, newMember.permissions);
  if (!granted.length && !removed.length) return null;
  const found = await auditExecutor(guild, [AuditLogEvent.MemberRoleUpdate], newMember.id);
  return watchPerms(client, guild, { targetLabel: `member ${newMember}`, targetId: newMember.id, granted, removed, actor: found?.executor ?? null });
}

const MODULES = {
  ban: { label: 'mass bans', audit: [AuditLogEvent.MemberBanAdd], threshold: 3, window: 60 },
  kick: { label: 'mass kicks', audit: [AuditLogEvent.MemberKick], threshold: 3, window: 60 },
  roledelete: { label: 'role deletes', audit: [AuditLogEvent.RoleDelete], threshold: 3, window: 60 },
  channeldelete: { label: 'channel deletes', audit: [AuditLogEvent.ChannelDelete], threshold: 3, window: 60 },
  emojidelete: { label: 'emoji deletes', audit: [AuditLogEvent.EmojiDelete], threshold: 3, window: 60 },
  webhook: { label: 'webhook changes', audit: [AuditLogEvent.WebhookCreate, AuditLogEvent.WebhookDelete], threshold: 3, window: 60 },
  botadd: { label: 'bot adds', audit: [AuditLogEvent.BotAdd], threshold: 2, window: 60 },
  vanity: { label: 'vanity URL changes', audit: [AuditLogEvent.GuildUpdate], threshold: 1, window: 60 },
};

const defaultSettings = () => ({
  enabled: false,
  punish: 'strip', // ban | kick | strip | timeout — reversible by default
  whitelist: { users: [], roles: [] },
  modules: Object.fromEntries(
    Object.entries(MODULES).map(([k, m]) => [k, { on: true, threshold: m.threshold, window: m.window }]),
  ),
});

/** lazy per-guild settings, filled in from defaults without touching other keys */
function settings(guildId) {
  const g = db.guild(guildId);
  if (!g.antinuke) g.antinuke = defaultSettings();
  const a = g.antinuke;
  a.whitelist ??= { users: [], roles: [] };
  a.whitelist.users ??= [];
  a.whitelist.roles ??= [];
  a.modules ??= {};
  const d = defaultSettings().modules;
  for (const [k, v] of Object.entries(d)) a.modules[k] ??= { ...v };
  return a;
}

// ---------- rolling windows (in-memory; a restart resets counts, settings don't) ----------
const windows = new Map(); // `${guildId}:${module}:${executorId}` -> [timestamps]

/** record one action, return how many are inside the rolling window now */
function recordAction(key, windowSecs, now = Date.now()) {
  const list = (windows.get(key) ?? []).filter((t) => now - t < windowSecs * 1000);
  list.push(now);
  windows.set(key, list);
  return list.length;
}
const clearWindows = () => windows.clear();

const isWhitelisted = (cfg, member) =>
  !!member &&
  (cfg.whitelist.users.includes(member.id) ||
    member.roles?.cache?.some((r) => cfg.whitelist.roles.includes(r.id)));

// ---------- audit-log attribution ----------
/** most recent audit entry of one of `types`, for `targetId` if given, fresh enough to be this event */
async function auditExecutor(guild, types, targetId) {
  for (const type of types) {
    let logs;
    try {
      logs = await guild.fetchAuditLogs({ type, limit: 3 });
    } catch {
      continue; // no View Audit Log permission (or API hiccup) — try the next type
    }
    const entry = logs.entries.find(
      (e) => (!targetId || e.target?.id === targetId) && Date.now() - e.createdTimestamp < AUDIT_WINDOW_MS,
    );
    if (entry) return { executor: entry.executor, entry };
  }
  return null;
}

// ---------- punish + log ----------
async function modlog(guild, embed) {
  const id = db.guild(guild.id).logChannel;
  const ch = id && (await guild.channels.fetch(id).catch(() => null));
  await ch?.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

async function punishAndLog(client, guild, cfg, modKey, executor, member, count, mod) {
  const label = MODULES[modKey].label;
  const reason = `antinuke: ${count} ${label} within ${mod.window}s`;
  let detail;

  try {
    const m = member ?? (await guild.members.fetch(executor.id).catch(() => null));
    if (!m) detail = 'executor already left — nothing to punish';
    else if (m.id === guild.ownerId) detail = 'executor is the server owner — no action taken';
    else if (cfg.punish === 'ban') {
      await guild.members.ban(m.id, { reason });
      detail = 'banned';
    } else if (cfg.punish === 'kick') {
      await m.kick(reason);
      detail = 'kicked';
    } else if (cfg.punish === 'strip') {
      const removable = m.roles.cache.filter((r) => !r.managed && r.id !== guild.id);
      if (removable.size) await m.roles.remove(removable, reason);
      detail = removable.size ? `stripped ${removable.size} role${removable.size === 1 ? '' : 's'}` : 'had no roles to strip';
    } else {
      await m.timeout(TIMEOUT_MS, reason);
      detail = `timed out for ${TIMEOUT_MS / 60_000} minutes`;
    }
  } catch (e) {
    detail = `punish failed (${cfg.punish}): ${e.message?.slice(0, 120) ?? e}`;
  }

  const g = db.guild(guild.id);
  g.cases++;
  g.caselog.push({ id: g.cases, type: `antinuke ${modKey}`, user: executor.id, mod: client.user.id, reason, at: Date.now() });
  if (g.caselog.length > 200) g.caselog.shift();
  db.save();

  await modlog(
    guild,
    new EmbedBuilder()
      .setColor(colors.red)
      .setTitle(`🛡️ antinuke ・ ${label}`)
      .setDescription(
        `**${executor}** tripped antinuke — **${count}** ${label} in **${mod.window}s**.\n**action** ・ ${detail}\n-# case #${g.cases} ・ punish is \`${cfg.punish}\` — change it with \`/antinuke punish\``,
      )
      .addFields({ name: 'executor', value: `${executor} (\`${executor.id}\`)`, inline: true })
      .setTimestamp(),
  );
  return detail;
}

// ---------- core check: called once per destructive event ----------
/**
 * @param {object} opts
 * @param {string|null} opts.targetId  audit-log target to match (null = any recent entry)
 * @param {(entry) => boolean} [opts.extraCheck]  extra audit-entry test (e.g. vanity change)
 * @returns the action count, or null when nothing was counted
 */
async function check(client, guild, modKey, { targetId = null, extraCheck = null } = {}) {
  if (!isModuleOn(guild.id, 'antinuke')) return null; // Batch 2 module gate
  const cfg = settings(guild.id);
  const mod = cfg.modules[modKey];
  if (!cfg.enabled || !mod?.on) return null;

  const found = await auditExecutor(guild, MODULES[modKey].audit, targetId);
  if (!found?.executor) return null;
  if (extraCheck && !extraCheck(found.entry)) return null;

  const { executor } = found;
  if (executor.id === guild.ownerId || executor.id === client.user.id) return null;

  const member = await guild.members.fetch(executor.id).catch(() => null);
  if (member ? isWhitelisted(cfg, member) : cfg.whitelist.users.includes(executor.id)) return null;

  const key = `${guild.id}:${modKey}:${executor.id}`;
  const count = recordAction(key, mod.window);
  if (count < mod.threshold) return count;

  windows.delete(key); // re-arm: if they keep going after the punish, it can trip again
  await punishAndLog(client, guild, cfg, modKey, executor, member, count, mod);
  return count;
}

module.exports = { MODULES, PUNISHES, TIMEOUT_MS, defaultSettings, settings, recordAction, clearWindows, isWhitelisted, auditExecutor, check, punishAndLog, PERM_WATCH, PERM_WATCH_MODES, permwatchSettings, permDiff, watchPerms, permWatchRole, permWatchMember };
