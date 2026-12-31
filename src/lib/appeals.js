/**
 * NOVI punishment appeals — Ofrenda-style structured appeals (Batch 2).
 *
 * A punished member opens the appeal form (`n!appeal`, button -> modal):
 * which punishment (ban / timeout / warn / other) and why it should be
 * lifted. Staff review each appeal in the configured channel with
 * Approve / Deny buttons. Approving lifts the punishment where one maps
 * cleanly onto NOVI's punishments:
 *   ban     -> unban (guild.bans.remove)
 *   timeout -> untimeout (member.timeout(null))
 *   warn    -> clear warns (delete db warns for the user)
 *   other   -> no automatic action (kick etc. can't be undone — staff
 *              follow up by hand; the appeal is still recorded + decided)
 *
 * Banned / timed-out members can't run in-server commands (Discord blocks
 * them from sending messages while punished), so staff can also file an
 * appeal on someone's behalf with `n!appeals file` — e.g. from a DM the
 * member sent them. The approve path is the same either way.
 *
 * Storage is lazy per-guild state on `db.guild(id).appeals` (never in
 * db.js defaults()): { channel, reviewerRole, next, items: { id: appeal } }
 * An appeal: { id, user, name, type, reason, detail, filedBy, status,
 *   at, decidedBy, decidedAt, decisionReason, mid, cid }
 */
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const { colors, footer } = require('./theme');
const { rel } = require('./ui');
const access = require('./access');

const TYPE_LABEL = { ban: 'Ban', timeout: 'Timeout', warn: 'Warning', other: 'Other' };
const STATUS = {
  pending: ['⏳', 'pending', colors.main],
  approved: ['✅', 'approved', colors.mint],
  denied: ['❌', 'denied', colors.red],
};

/** free-text punishment -> one of ban | timeout | warn | other */
function normalizeType(raw) {
  const t = String(raw ?? '').trim().toLowerCase();
  if (['ban', 'banned', 'unban'].includes(t)) return 'ban';
  if (['timeout', 'mute', 'muted', 'timed out', 'time out'].includes(t)) return 'timeout';
  if (['warn', 'warned', 'warning', 'warnings', 'warns'].includes(t)) return 'warn';
  return 'other';
}

/** lazy per-guild appeals config (created on first use) */
function ensureConfig(guildId) {
  const g = db.guild(guildId);
  g.appeals ??= { channel: null, reviewerRole: null, next: 1, items: {} };
  const c = g.appeals;
  c.channel ??= null;
  c.reviewerRole ??= null;
  c.next ??= 1;
  c.items ??= {};
  return c;
}

/** who can decide appeals: any staff member, or the reviewer role */
function canReview(member, cfg) {
  if (!member) return false;
  if (access.isStaff(member)) return true;
  return !!cfg?.reviewerRole && !!member.roles?.cache?.has(cfg.reviewerRole);
}

function appealEmbed(a) {
  const [emoji, label, color] = STATUS[a.status] ?? STATUS.pending;
  const e = new EmbedBuilder().setColor(color).setTitle(`⚖️ appeal #${a.id} ・ ${label}`)
    .setDescription([
      `**member** ・ <@${a.user}>`,
      `**punishment** ・ ${TYPE_LABEL[a.type] ?? 'Other'}`,
      `**submitted** ・ ${rel(a.at)}${a.filedBy && a.filedBy !== a.user ? ` ・ filed by <@${a.filedBy}>` : ''}`,
      '',
      `**why it should be lifted**`,
      a.reason,
    ].join('\n'))
    .setFooter({ text: footer });
  if (a.detail) e.addFields({ name: 'what happened', value: a.detail.slice(0, 1000) });
  if (a.status !== 'pending') {
    e.addFields({
      name: 'decision',
      value: `${emoji} ${label} by <@${a.decidedBy}> ・ ${rel(a.decidedAt)}${a.decisionReason ? `\n${a.decisionReason}` : ''}${a.liftNote ? `\n-# ${a.liftNote}` : ''}`,
    });
  }
  return e;
}

const reviewRow = (a) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`appeal:approve:${a.id}`).setLabel('Approve').setStyle(ButtonStyle.Success).setDisabled(a.status !== 'pending'),
  new ButtonBuilder().setCustomId(`appeal:deny:${a.id}`).setLabel('Deny').setStyle(ButtonStyle.Danger).setDisabled(a.status !== 'pending'),
);

function configEmbed(cfg) {
  const pending = Object.values(cfg.items).filter((x) => x.status === 'pending').length;
  return new EmbedBuilder().setColor(colors.main).setTitle('⚖️ appeals settings')
    .setDescription([
      `**review channel** ・ ${cfg.channel ? `<#${cfg.channel}>` : 'not set'}`,
      `**reviewer role** ・ ${cfg.reviewerRole ? `<@&${cfg.reviewerRole}>` : 'not set (staff can review)'}`,
      `**pending appeals** ・ ${pending}`,
      `**total appeals** ・ ${Object.keys(cfg.items).length}`,
      '',
      '-# set with `n!appeals config #channel @role` ・ appeals are reviewed with the Approve / Deny buttons',
    ].join('\n'));
}

/**
 * Create + post an appeal. Returns { appeal } or { error }.
 * `filedBy` is the staff member when filed on someone's behalf.
 */
async function createAppeal(client, guild, { userId, name, type, reason, detail, filedBy }) {
  const cfg = ensureConfig(guild.id);
  if (!cfg.channel) return { error: "appeals aren't set up yet — ask staff to run `n!appeals config`." };
  const dup = Object.values(cfg.items).find((x) => x.user === userId && x.status === 'pending');
  if (dup) return { error: `there is already a pending appeal (**#${dup.id}**) for this member.` };
  const a = {
    id: cfg.next++, user: userId, name: name ?? null,
    type: normalizeType(type), reason: String(reason).trim(),
    detail: detail ? String(detail).trim() : null,
    filedBy: filedBy ?? userId, status: 'pending', at: Date.now(),
    decidedBy: null, decidedAt: null, decisionReason: null, liftNote: null,
    mid: null, cid: null,
  };
  cfg.items[a.id] = a;
  db.save();
  const channel = await guild.channels.fetch(cfg.channel).catch(() => null);
  if (!channel?.send) {
    delete cfg.items[a.id];
    db.save();
    return { error: "i couldn't reach the appeals review channel — ask staff to check `n!appeals config`." };
  }
  const msg = await channel.send({ embeds: [appealEmbed(a)], components: [reviewRow(a)], allowedMentions: { parse: [] } }).catch(() => null);
  if (!msg) {
    delete cfg.items[a.id];
    db.save();
    return { error: "i couldn't post the appeal in the review channel — check my permissions there." };
  }
  a.mid = msg.id;
  a.cid = channel.id;
  db.save();
  return { appeal: a };
}

/** re-render the stored review message after a decision (no-op if gone) */
async function syncAppealMessage(client, guild, a, skipMessageId = null) {
  if (!a.mid || !a.cid || a.mid === skipMessageId) return null;
  const ch = await guild.channels.fetch(a.cid).catch(() => null);
  const msg = ch ? await ch.messages.fetch(a.mid).catch(() => null) : null;
  if (!msg) return null;
  return msg.edit({ embeds: [appealEmbed(a)], components: [reviewRow(a)] }).catch(() => null);
}

/** lift the punishment for an approved appeal. Returns { action, note }. */
async function applyLift(guild, a) {
  if (a.type === 'ban') {
    const ban = await guild.bans.fetch(a.user).catch(() => null);
    if (!ban) return { action: 'none', note: 'was not banned — nothing to lift' };
    await guild.bans.remove(a.user, `appeal #${a.id} approved`).catch(() => null);
    return { action: 'unbanned', note: 'unbanned' };
  }
  if (a.type === 'timeout') {
    const member = await guild.members.fetch(a.user).catch(() => null);
    if (!member) return { action: 'none', note: 'not in the server — nothing to lift' };
    if (!member.isCommunicationDisabled()) return { action: 'none', note: 'was not timed out — nothing to lift' };
    await member.timeout(null, `appeal #${a.id} approved`).catch(() => null);
    return { action: 'untimeout', note: 'timeout removed' };
  }
  if (a.type === 'warn') {
    const g = db.guild(guild.id);
    const n = g.warns?.[a.user]?.length ?? 0;
    if (n) { delete g.warns[a.user]; db.save(); }
    return { action: 'warns cleared', note: n ? `cleared ${n} warning${n === 1 ? '' : 's'}` : 'no warnings on record — nothing to lift' };
  }
  return { action: 'none', note: 'no automatic action for this punishment — staff to follow up by hand' };
}

/**
 * Decide a pending appeal. Approving lifts the punishment (see applyLift).
 * Logs a caselog entry + mod-log post and DMs the appellant.
 * Returns { ok, lift } or { ok: false, error }.
 */
async function decide(client, guild, a, { status, reviewer, reason = null }) {
  if (a.status !== 'pending') return { ok: false, error: `appeal #${a.id} was already ${a.status}.` };
  const lift = status === 'approved' ? await applyLift(guild, a) : { action: 'none', note: null };
  a.status = status;
  a.decidedBy = reviewer.id;
  a.decidedAt = Date.now();
  a.decisionReason = reason ? String(reason).trim().slice(0, 500) : null;
  a.liftNote = lift.note;
  db.save();

  const g = db.guild(guild.id);
  g.cases++;
  g.caselog.push({
    id: g.cases, type: status === 'approved' ? `appeal approved (${lift.action})` : 'appeal denied',
    user: a.user, mod: reviewer.id,
    reason: `appeal #${a.id} (${TYPE_LABEL[a.type] ?? 'Other'}) — ${lift.note ?? reason ?? 'no reason given'}`,
    at: Date.now(),
  });
  if (g.caselog.length > 200) g.caselog.shift();
  db.save();

  if (g.logChannel) {
    const ch = await guild.channels.fetch(g.logChannel).catch(() => null);
    ch?.send({
      embeds: [new EmbedBuilder().setColor(STATUS[status][2])
        .setTitle(`appeal #${a.id} ・ ${status}`)
        .addFields(
          { name: 'member', value: `<@${a.user}> (${a.user})`, inline: true },
          { name: 'reviewer', value: `${reviewer}`, inline: true },
          { name: 'punishment', value: TYPE_LABEL[a.type] ?? 'Other', inline: true },
          { name: 'result', value: lift.note ?? reason ?? '—' },
        ).setTimestamp()],
    }).catch(() => {});
  }

  const user = await client.users.fetch(a.user).catch(() => null);
  if (user) {
    const title = status === 'approved' ? `⚖️ appeal #${a.id} approved` : `⚖️ appeal #${a.id} denied`;
    const body = status === 'approved'
      ? `your appeal in **${guild.name}** was **approved**.\n> ${a.reason.slice(0, 200)}\n\n${lift.note}`
      : `your appeal in **${guild.name}** was **denied**.\n> ${a.reason.slice(0, 200)}${a.decisionReason ? `\n\n${a.decisionReason}` : ''}`;
    user.send({ embeds: [embeds.make(STATUS[status][2], body, title)] }).catch(() => {});
  }
  return { ok: true, lift };
}

module.exports = {
  TYPE_LABEL, STATUS, normalizeType, ensureConfig, canReview,
  appealEmbed, reviewRow, configEmbed, createAppeal, syncAppealMessage, applyLift, decide,
};
