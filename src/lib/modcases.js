/** Moderation depth — shared helpers for the Batch 2 moderation commands.
 * Storage is lazy under the guild object (no db.js changes):
 *   g.mod = {
 *     jail:      { role, log, jailed: { [userId]: { roles, by, at, reason } } },
 *     hardbans:  { [userId]: { by, reason, at } },
 *     tempbans:  { [userId]: { until, by, reason, at } },
 *     warnTiers: [ { at, action: 'timeout'|'kick'|'ban', durationMs|null, by } ],
 *     immunity:  { users: [], roles: [] },
 *     mutes:     { [userId]: { image?: rec, reaction?: rec, stream?: rec } },
 *     forcenicks:{ [userId]: { nick, by, at } },
 *     voiceguard:{ enabled, whitelist: { users: [], roles: [] } },
 *     autonuke:  { enabled, jobs: [ { id, channel, everyMs, amount, nextAt, lastRun, fails, by } ] },
 *   }
 * Case proof lives on the caselog entry itself: { ..., proof: [url, ...] }.
 * Pure helpers (voteThreshold, parseTargets, tierForCount) are exported for tests.
 */
const { EmbedBuilder, AuditLogEvent } = require('discord.js');
const db = require('./db');
const { colors } = require('./theme');
const { isModuleOn } = require('./modules');
const { parseDuration, formatDuration } = require('./time');
const { rel } = require('./ui');

const MAX_CASELOG = 200;

/** lazy per-guild moderation-depth config */
function modcfg(guildId) {
  const g = db.guild(guildId);
  g.mod ??= {};
  const m = g.mod;
  m.jail ??= { role: null, log: null, jailed: {} };
  m.jail.jailed ??= {};
  m.hardbans ??= {};
  m.tempbans ??= {};
  m.warnTiers ??= [];
  m.immunity ??= { users: [], roles: [] };
  m.immunity.users ??= [];
  m.immunity.roles ??= [];
  m.mutes ??= {};
  m.forcenicks ??= {};
  m.voiceguard ??= { enabled: false, whitelist: { users: [], roles: [] } };
  m.voiceguard.whitelist ??= { users: [], roles: [] };
  m.autonuke ??= { enabled: true, jobs: [] };
  m.autonuke.jobs ??= [];
  return m;
}

/** next case number for a guild */
function nextCase(guild) {
  const g = db.guild(guild.id);
  g.cases = (g.cases ?? 0) + 1;
  return g.cases;
}

/** push a case to the log, return its id. Proof attaches later via addProof(). */
function logCase(guild, { type, user, mod, reason }) {
  const g = db.guild(guild.id);
  const id = nextCase(guild);
  g.caselog ??= [];
  g.caselog.push({ id, type, user: user?.id ?? user, mod: mod?.id ?? mod, reason, proof: [], at: Date.now() });
  if (g.caselog.length > MAX_CASELOG) g.caselog.shift();
  db.save();
  return id;
}

function getCase(guildId, id) {
  return (db.guild(guildId).caselog ?? []).find((c) => c.id === id) ?? null;
}

function addProof(guildId, caseId, url) {
  const c = getCase(guildId, caseId);
  if (!c) return null;
  c.proof ??= [];
  if (c.proof.length >= 5) return false; // max 5 proof links per case
  c.proof.push(url);
  db.save();
  return c.proof.length;
}

function removeProof(guildId, caseId, index) {
  const c = getCase(guildId, caseId);
  if (!c || !c.proof?.length) return null;
  if (index < 1 || index > c.proof.length) return false;
  c.proof.splice(index - 1, 1);
  db.save();
  return c.proof.length;
}

/** send an embed to the guild's mod-log channel (g.logChannel). Returns true if sent. */
async function modlog(guild, embed) {
  const id = db.guild(guild.id).logChannel;
  if (!id) return false;
  const ch = await guild.channels.fetch(id).catch(() => null);
  if (!ch?.isTextBased()) return false;
  await ch.send({ embeds: [embed] }).catch(() => null);
  return true;
}

function caseEmbed(color, id, verb, user, mod, reason, extra = '') {
  return new EmbedBuilder().setColor(color).setTitle(`case #${id} ・ ${verb}`)
    .addFields(
      { name: 'member', value: `${user} (${user?.id ?? user})`, inline: true },
      { name: 'moderator', value: `${mod}`, inline: true },
      { name: 'reason', value: `${reason}${extra}` },
    ).setTimestamp();
}

function notifyUser(guild, user, verb, reason, color) {
  if (!user?.send) return Promise.resolve(null);
  return user.send({
    embeds: [
      new EmbedBuilder().setColor(color).setTitle(`you were ${verb}`)
        .setDescription(`in **${guild.name}**\n**reason** ・ ${reason}`).setTimestamp(),
    ],
  }).catch(() => null);
}

/** is this member exempt from punishments (immunity list)? Owner is always exempt. */
function isImmune(guild, member) {
  if (!member) return false;
  if (member.id === guild.ownerId) return true;
  const im = modcfg(guild.id).immunity;
  if (im.users.includes(member.id)) return true;
  return member.roles?.cache?.some((r) => im.roles.includes(r.id)) ?? false;
}

/** shared hierarchy guard for the new commands. Returns an error string or null. */
function guardAction(guild, invokerMember, invokerUser, member) {
  if (!member) return "i can't find that member in this server.";
  if (member.id === invokerUser.id) return "you can't do that to yourself~";
  if (member.id === guild.client?.user?.id) return 'nice try, but not me! ♡';
  if (member.id === guild.ownerId) return "that's the server owner!";
  if (isImmune(guild, member)) return 'that member is on the punishment immunity list.';
  const me = guild.members.me;
  if (me && member.roles.highest.position >= me.roles.highest.position) return "that member's top role is higher than (or equal to) mine.";
  if (invokerUser.id !== guild.ownerId && invokerMember && member.roles.highest.position >= invokerMember.roles.highest.position)
    return "that member's top role is higher than (or equal to) yours.";
  return null;
}

// ---------- warn escalation tiers (pure lookup) ----------
/** the tier that fires at exactly this warn count, or null */
function tierForCount(count, tiers) {
  return (tiers ?? []).find((t) => t.at === count) ?? null;
}

/** apply a warn tier's punishment. Returns a human line, or null when nothing applied. */
async function applyTier(guild, member, user, tier, moderator) {
  const reason = `warn tier: ${tier.at} warns → ${tier.action}`;
  try {
    if (tier.action === 'timeout') {
      const ms = tier.durationMs ?? 10 * 60_000;
      await member.timeout(ms, `${moderator.username}: ${reason}`);
      const id = logCase(guild, { type: 'timed out', user, mod: moderator, reason: `${reason} (${formatDuration(ms)})` });
      await modlog(guild, caseEmbed(colors.butter, id, 'timed out', user, moderator, reason));
      return `timed out for **${formatDuration(ms)}**`;
    }
    if (tier.action === 'kick') {
      await notifyUser(guild, user, 'kicked', reason, colors.peach);
      await member.kick(`${moderator.username}: ${reason}`);
      const id = logCase(guild, { type: 'kicked', user, mod: moderator, reason });
      await modlog(guild, caseEmbed(colors.peach, id, 'kicked', user, moderator, reason));
      return 'kicked';
    }
    if (tier.action === 'ban') {
      await notifyUser(guild, user, 'banned', reason, colors.red);
      await guild.members.ban(user, { reason: `${moderator.username}: ${reason}` });
      const id = logCase(guild, { type: 'banned', user, mod: moderator, reason });
      await modlog(guild, caseEmbed(colors.red, id, 'banned', user, moderator, reason));
      return 'banned';
    }
  } catch {
    return null;
  }
  return null;
}

// ---------- voteban / votekick (pure threshold) ----------
/** votes needed: half of the eligible staff + 1, clamped to 2–5 */
function voteThreshold(eligibleCount) {
  return Math.max(2, Math.min(5, Math.floor(eligibleCount / 2) + 1));
}

/** how many members (not bots, not the target) hold this permission? */
async function eligibleVoters(guild, perm, excludeId = null) {
  try {
    const all = await guild.members.fetch();
    return [...all.values()].filter((m) => !m.user.bot && m.id !== excludeId && m.permissions.has(perm)).length;
  } catch {
    return [...guild.members.cache.values()].filter((m) => !m.user.bot && m.id !== excludeId && m.permissions.has(perm)).length;
  }
}

// ---------- multi-target parsing (pure) ----------
/** pull up to 5 user ids (mentions or raw ids) out of free text; the rest is the reason */
function parseTargets(text, max = 5) {
  const ids = [];
  const seen = new Set();
  for (const m of String(text ?? '').matchAll(/<@!?(\d{15,25})>|\b(\d{15,25})\b/g)) {
    const id = m[1] ?? m[2];
    if (!seen.has(id)) { seen.add(id); ids.push(id); }
  }
  const rest = String(text ?? '')
    .replace(/<@!?\d{15,25}>/g, ' ')
    .replace(/\b\d{15,25}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { ids: ids.slice(0, max), overflow: ids.length > max, reason: rest || 'no reason given' };
}

// ---------- mutes (image / reaction / stream) ----------
const MUTE_LABEL = { image: 'image-muted', reaction: 'reaction-muted', stream: 'stream-muted' };
const MUTE_PERM = { image: 'ManageMessages', reaction: 'ManageMessages', stream: 'MuteMembers' };

/** the active (unexpired) mute record for this user+type, or null. Expired ones are cleaned up. */
function activeMute(guildId, userId, type) {
  const m = modcfg(guildId).mutes[userId]?.[type];
  if (!m) return null;
  if (m.until && m.until <= Date.now()) {
    delete modcfg(guildId).mutes[userId][type];
    if (!Object.keys(modcfg(guildId).mutes[userId]).length) delete modcfg(guildId).mutes[userId];
    db.save();
    return null;
  }
  return m;
}

function setMute(guildId, userId, type, { until, by, reason }) {
  const mutes = modcfg(guildId).mutes;
  (mutes[userId] ??= {})[type] = { until: until ?? null, by, reason, at: Date.now() };
  db.save();
}

function clearMute(guildId, userId, type) {
  const mutes = modcfg(guildId).mutes;
  if (!mutes[userId]?.[type]) return false;
  delete mutes[userId][type];
  if (!Object.keys(mutes[userId]).length) delete mutes[userId];
  db.save();
  return true;
}

// ---------- sweeps (armed from ClientReady, survive restarts via db) ----------
/** unban tempbans whose time is up */
async function sweepTempbans(client) {
  for (const [guildId, g] of Object.entries(db.all())) {
    const temp = g.mod?.tempbans;
    if (!temp || !Object.keys(temp).length) continue;
    if (!isModuleOn(guildId, 'moderation')) continue;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    for (const [userId, rec] of Object.entries(temp)) {
      if (rec.until > Date.now()) continue;
      delete temp[userId];
      db.save();
      await guild.bans.remove(userId, 'tempban expired').catch(() => null);
      await modlog(guild, new EmbedBuilder().setColor(colors.mint)
        .setDescription(`✧ <@${userId}>'s tempban expired — unbanned\n-# tempban by <@${rec.by}> ・ ${rel(rec.at)}`).setTimestamp());
    }
  }
}

/** run due autonuke jobs: bulk-delete the channel's recent messages */
async function sweepAutonuke(client) {
  for (const [guildId, g] of Object.entries(db.all())) {
    const auto = g.mod?.autonuke;
    if (!auto?.enabled || !auto.jobs?.length) continue;
    if (!isModuleOn(guildId, 'moderation')) continue;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    for (const job of [...auto.jobs]) {
      if (job.nextAt > Date.now()) continue;
      const ch = await guild.channels.fetch(job.channel).catch(() => null);
      if (!ch?.isTextBased()) { // channel gone — drop the job
        auto.jobs.splice(auto.jobs.indexOf(job), 1);
        db.save();
        continue;
      }
      let ok = false;
      try {
        const deleted = await ch.bulkDelete(Math.min(100, Math.max(1, job.amount ?? 100)), true);
        ok = deleted.size >= 0;
        await ch.send({ embeds: [new EmbedBuilder().setColor(colors.main).setDescription(`✧ autonuke swept **${deleted.size}** messages\n-# next cleanup ${rel(Date.now() + job.everyMs)}`)] }).catch(() => {});
      } catch { ok = false; }
      job.fails = ok ? 0 : (job.fails ?? 0) + 1;
      job.lastRun = Date.now();
      job.nextAt = Date.now() + job.everyMs;
      if (job.fails >= 3) auto.jobs.splice(auto.jobs.indexOf(job), 1); // give up after 3 failed runs
      db.save();
    }
  }
}

const armed = new WeakSet();
/** arm the 60s sweep (tempbans + autonuke). Idempotent — safe to call again. */
function register(client) {
  if (armed.has(client)) return false;
  armed.add(client);
  const safe = () => Promise.all([sweepTempbans(client), sweepAutonuke(client)]).catch((e) => console.error('[modcases]', e.message));
  setInterval(safe, 60_000);
  setTimeout(safe, 10_000); // catch up on anything that came due while offline
  return true;
}

module.exports = {
  modcfg, nextCase, logCase, getCase, addProof, removeProof, modlog, caseEmbed, notifyUser,
  isImmune, guardAction, tierForCount, applyTier, voteThreshold, eligibleVoters,
  parseTargets, MUTE_LABEL, MUTE_PERM, activeMute, setMute, clearMute,
  sweepTempbans, sweepAutonuke, register, parseDuration, formatDuration,
};
