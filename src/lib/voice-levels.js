/** voice levels — a SEPARATE xp track for time spent in voice channels.
 *  stain-style: ~25 xp per credited minute, same level curve as text levels.
 *  stored in data/db.json under guild.vcxp[userId] = { xp, minutes }, next to guild.xp.
 *  accrual is a 1-minute tick (no session state, so restarts lose nothing):
 *  every 60s each eligible member in a voice channel earns 25 xp + 1 minute.
 *
 *  who earns (anti-farm rules, stated in /vcrank help):
 *   - not a bot, not in the server AFK channel
 *   - not muted or deafened (self or server) — muted/deafened time earns nothing
 *   - at least one other real person in the same channel — sitting alone earns nothing
 *  a partial minute (joining/leaving mid-tick) earns nothing for that tick.
 */
const { ChannelType } = require('discord.js');
const { fromXp } = require('./levels');
const db = require('./db');
const embeds = require('./embeds');
const { colors } = require('./theme');
const { isModuleOn } = require('./modules');
const privacy = require('./privacy');

const VC_XP_PER_MINUTE = 25;
const TICK_MS = 60_000;

/** xp needed to *reach* a level from 0 (cumulative text-level curve) */
const xpForLevel = (level) => {
  let xp = 0;
  for (let l = 0; l < level; l++) xp += 5 * l * l + 50 * l + 100;
  return xp;
};

/** lazy per-guild stores (db.js defaults can't hold them — created on first use, saved with the guild) */
const vcStore = (g) => (g.vcxp ??= {});
const vcConfig = (g) => {
  g.vclevels ??= { enabled: true, channel: null };
  if (g.vclevels.enabled == null) g.vclevels.enabled = true;
  return g.vclevels;
};
const vcEntry = (g, userId) => (vcStore(g)[userId] ??= { xp: 0, minutes: 0 });

/** voice rank info for one member — mirrors rankInfo() in commands/levels.js */
function vcRankInfo(guildId, userId) {
  const g = db.guild(guildId);
  const entry = vcStore(g)[userId] ?? { xp: 0, minutes: 0 };
  const { level, current, needed } = fromXp(entry.xp);
  const sorted = Object.entries(vcStore(g)).sort((a, b) => b[1].xp - a[1].xp);
  const pos = sorted.findIndex(([id]) => id === userId) + 1;
  return {
    level, current, needed, rank: pos,
    totalXp: entry.xp, minutes: entry.minutes ?? 0,
    accent: entry.accent ?? g.xp[userId]?.accent, // shares the user's /rankcard colour
  };
}

/** staff helpers — all clamp at 0 xp, never touch text xp */
function setVcXp(guildId, userId, xp) {
  const entry = vcEntry(db.guild(guildId), userId);
  entry.xp = Math.max(0, Math.floor(xp));
  db.save();
  return entry;
}
function addVcXp(guildId, userId, delta) {
  const entry = vcEntry(db.guild(guildId), userId);
  entry.xp = Math.max(0, entry.xp + Math.floor(delta));
  db.save();
  return entry;
}
function setVcLevel(guildId, userId, level) {
  return setVcXp(guildId, userId, xpForLevel(Math.max(0, Math.floor(level))));
}

/** is this member earning voice xp right now? (member.voice may be a partial in tests) */
function isEarning(member, channel) {
  if (!member || member.user?.bot) return false;
  const vs = member.voice;
  if (!vs) return false;
  if (vs.selfMute || vs.serverMute || vs.mute) return false; // muted (self or server) earns nothing
  if (vs.selfDeaf || vs.serverDeaf || vs.deaf) return false; // deafened earns nothing
  if (channel.id === member.guild?.afkChannelId) return false; // AFK channel earns nothing
  // needs at least one other real person in the room — sitting alone earns nothing
  const others = [...channel.members.values()].filter((m) => !m.user.bot && m.id !== member.id);
  return others.length > 0;
}

/** grant text-system level rewards for a voice level-up (same levelrewards map as /config levels) */
async function onVoiceLevelUp(guild, g, member, level) {
  const earnedRoles = Object.entries(g.levelrewards ?? {})
    .filter(([lv, role]) => Number(lv) <= level && !member.roles.cache.has(role))
    .map(([, role]) => role);
  if (earnedRoles.length) await member.roles.add(earnedRoles, 'voice level reward').catch(() => {});
  // level-up message goes to the voice-levels channel, else the text-levels channel, else nowhere (silent)
  const chId = vcConfig(g).channel ?? g.levels.channel;
  const ch = chId && guild.channels.cache.get(chId);
  if (!ch?.isTextBased?.()) return;
  await ch.send({
    embeds: [embeds.make(colors.mint, `🎙️ ${member} just reached **voice level ${level}**! keep chatting ♡${earnedRoles.length ? `\n🎁 new role${earnedRoles.length > 1 ? 's' : ''}: ${earnedRoles.map((r) => `<@&${r}>`).join(' ')}` : ''}`)],
  }).catch(() => {});
}

/** one tick: credit every eligible member in every voice channel. exported for tests. */
async function creditTick(client) {
  for (const guild of client.guilds.cache.values()) {
    const g = db.guild(guild.id);
    if (!isModuleOn(guild.id, 'voice-levels')) continue; // Batch 2 module gate
    if (!vcConfig(g).enabled) continue;
    let changed = false;
    for (const channel of guild.channels.cache.values()) {
      if (channel.type !== ChannelType.GuildVoice) continue;
      if (channel.id === guild.afkChannelId) continue;
      const humans = [...channel.members.values()].filter((m) => !m.user.bot);
      if (humans.length < 2) continue; // nobody to talk to — no xp
      for (const member of humans) {
        if (!isEarning(member, channel)) continue;
        if (privacy.isOptedOut(member.id)) continue; // user opted out of tracking (n!privacy optout on)
        const entry = vcEntry(g, member.id);
        const before = fromXp(entry.xp).level;
        entry.xp += VC_XP_PER_MINUTE;
        entry.minutes = (entry.minutes ?? 0) + 1;
        changed = true;
        const after = fromXp(entry.xp).level;
        if (after > before) await onVoiceLevelUp(guild, g, member, after);
      }
    }
    if (changed) db.save();
  }
}

let timer = null;
/** start the 1-minute credit tick. safe to call twice (e.g. reload) — only one timer runs. */
function startVoiceTick(client) {
  if (timer) return;
  timer = setInterval(() => creditTick(client).catch((e) => console.error('[voice levels]', e.message)), TICK_MS);
  timer.unref?.();
}

module.exports = {
  VC_XP_PER_MINUTE, TICK_MS, xpForLevel,
  vcStore, vcConfig, vcEntry, vcRankInfo,
  setVcXp, addVcXp, setVcLevel,
  isEarning, creditTick, startVoiceTick,
  register: startVoiceTick, // alias: start the tick from a ClientReady handler
};
