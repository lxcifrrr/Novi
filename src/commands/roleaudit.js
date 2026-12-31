/**
 * n!roleaudit — Spite-style role audit (staff, prefix-only).
 *   n!roleaudit audit                  — every role with moderation permissions, and who holds it
 *   n!roleaudit strip @user [reason]   — take their moderation-permission roles off (remembered)
 *   n!roleaudit restore @user          — give the stripped roles back
 *   n!roleaudit copy @from @to         — give someone another member's roles
 *   n!roleaudit transfer @from @to     — move roles from one member to another
 *   n!roleaudit help                   — the paged help page
 *
 * Never copied, transferred or strip-restored: @everyone, managed roles,
 * jail / mute / verification roles, roles above the bot's or your highest
 * role — and Administrator roles are never handed out by copy / transfer
 * (strip can still take them off). The existing `role` toggler is untouched.
 * Module: moderation. No voteban / votekick here — that belongs to the
 * moderation-depth agent.
 */
const { SlashCommandBuilder, PermissionFlagsBits: P, EmbedBuilder, MessageFlags } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const { isModuleOn } = require('../lib/modules');
const { openCmdHelp } = require('../lib/menu');
const ra = require('../lib/roleaudit');

const eph = MessageFlags.Ephemeral;
const NO_REASON = 'no reason given';
const reasonOpt = (o) => o.setName('reason').setDescription('why?').setMaxLength(300);
const userOpt = (name, desc) => (o) => o.setName(name).setDescription(desc).setRequired(true);

function nextCase(guild) {
  const g = db.guild(guild.id);
  g.cases++;
  db.save();
  return g.cases;
}

async function modlog(guild, embed) {
  const id = db.guild(guild.id).logChannel;
  const ch = id && (await guild.channels.fetch(id).catch(() => null));
  ch?.send({ embeds: [embed] }).catch(() => {});
}

function logCase(guild, { verb, user, mod, reason, roles, color }) {
  const id = nextCase(guild);
  const gl = db.guild(guild.id);
  gl.caselog.push({ id, type: verb, user: user.id, mod: mod.id, reason, at: Date.now() });
  if (gl.caselog.length > 200) gl.caselog.shift();
  db.save();
  modlog(guild, new EmbedBuilder().setColor(color).setTitle(`case #${id} ・ ${verb}`)
    .addFields(
      { name: 'member', value: `${user} (${user.id})`, inline: true },
      { name: 'moderator', value: `${mod}`, inline: true },
      { name: 'reason', value: reason },
      { name: 'roles', value: roles.map((r) => `${r}`).join(' ') || '`none`' },
    ).setTimestamp());
  return id;
}

/** "role — why it was skipped", capped so the reply stays readable */
const skippedLine = (skipped, cap = 5) => skipped.slice(0, cap)
  .map(({ role, why }) => `• ${role} — ${why}`).join('\n')
  + (skipped.length > cap ? `\n-# …and ${skipped.length - cap} more skipped` : '');

const commands = [
  {
    section: 'mod', // staff help menu, with the other moderation commands
    slash: false,
    data: new SlashCommandBuilder().setName('roleaudit').setDescription('audit roles with moderation permissions — strip, restore, copy, transfer')
      .setDefaultMemberPermissions(P.ManageRoles)
      .addSubcommand((s) => s.setName('help').setDescription('show the role audit help page'))
      .addSubcommand((s) => s.setName('audit').setDescription('list every role with moderation permissions and who holds them'))
      .addSubcommand((s) => s.setName('strip').setDescription("take a member's moderation-permission roles off (remembered)")
        .addUserOption(userOpt('user', 'whose mod roles to strip'))
        .addStringOption(reasonOpt))
      .addSubcommand((s) => s.setName('restore').setDescription('give a stripped member their remembered roles back')
        .addUserOption(userOpt('user', 'who to restore')))
      .addSubcommand((s) => s.setName('copy').setDescription("give a member another member's roles")
        .addUserOption(userOpt('from', 'copy roles from this member'))
        .addUserOption(userOpt('to', 'give the roles to this member')))
      .addSubcommand((s) => s.setName('transfer').setDescription('move roles from one member to another')
        .addUserOption(userOpt('from', 'move roles from this member'))
        .addUserOption(userOpt('to', 'move the roles to this member'))),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'roleaudit');
      // dispatch.js gates mapped commands; belt-and-braces until the
      // integration agent adds 'roleaudit' to the moderation module list.
      if (!isModuleOn(i.guild.id, 'moderation')) {
        return i.reply({ embeds: [embeds.warn('the **Moderation** module is turned off in this server — a staff member can turn it on with `n!setup`')], flags: eph });
      }
      if (sub === 'audit') return doAudit(i);
      if (sub === 'strip') return doStrip(i);
      if (sub === 'restore') return doRestore(i);
      if (sub === 'copy') return doCopy(i, false);
      if (sub === 'transfer') return doCopy(i, true);
    },
  },
];

module.exports = { category: 'staff', commands };

// ---------- audit ----------
async function doAudit(i) {
  await i.deferReply();
  // one fetch so holder counts are real, not just who's cached — falls back
  // to the cache on big / slow servers
  await i.guild.members.fetch().catch(() => null);
  const rows = ra.auditRoles(i.guild);
  if (!rows.length) {
    return i.editReply({ embeds: [embeds.success('no roles in this server hold moderation permissions ♡\n-# only @everyone, bots and plain member roles here')] });
  }
  const fields = rows.slice(0, 25).map(({ role, perms, holders }) => {
    const shown = holders.slice(0, 8).map((m) => `${m}`);
    const extra = holders.length > 8 ? ` +${holders.length - 8} more` : '';
    return {
      name: `${role.name} ・ ${holders.length} holder${holders.length === 1 ? '' : 's'}`,
      value: `${role}\n-# ${perms.join(', ')}\n${shown.join(' ') || '`nobody holds it`'}${extra}`,
    };
  });
  const embed = embeds.base(null, `✦ role audit ・ ${rows.length} role${rows.length === 1 ? '' : 's'} with moderation permissions`)
    .addFields(fields);
  if (rows.length > 25) embed.setFooter({ text: `showing the 25 highest roles — ${rows.length - 25} more below them` });
  return i.editReply({ embeds: [embed] });
}

// ---------- strip ----------
async function doStrip(i) {
  await i.deferReply();
  const user = i.options.getUser('user', true);
  const reason = i.options.getString('reason') ?? NO_REASON;
  const target = await i.guild.members.fetch(user.id).catch(() => null);
  const err = ra.guardTarget(i.guild, i.member, target);
  if (err) return i.editReply({ embeds: [embeds.error(err)] });
  const roles = ra.strippableRoles(i.guild, i.member, target);
  if (!roles.length) {
    return i.editReply({ embeds: [embeds.error(`**${user.username}** holds no moderation-permission roles I can remove.\n-# managed, jail / mute / verification and higher roles are never stripped`)] });
  }
  const removed = [];
  for (const role of roles) {
    try {
      await target.roles.remove(role, `${i.user.username}: roleaudit strip — ${reason}`);
      removed.push(role);
    } catch { /* keep going — report what actually came off below */ }
  }
  if (!removed.length) return i.editReply({ embeds: [embeds.error("i couldn't remove any of those roles — check my permissions and role position.")] });
  const prev = ra.getStrip(i.guild.id, user.id);
  ra.rememberStrip(i.guild.id, user.id, removed.map((r) => r.id), i.user.id, reason);
  const id = logCase(i.guild, { verb: 'roles stripped', user, mod: i.user, reason, roles: removed, color: colors.butter });
  return i.editReply({
    embeds: [new EmbedBuilder().setColor(colors.butter)
      .setDescription(`✧ stripped **${removed.length}** moderation role${removed.length === 1 ? '' : 's'} from **${user.username}**\n${removed.map((r) => `${r}`).join(' ')}\n-# case #${id} ・ ${reason}${prev ? `\n-# replaced an older strip record (from ${new Date(prev.at).toLocaleDateString()})` : ''}\n-# give them back any time with \`n!roleaudit restore ${user}\``)],
  });
}

// ---------- restore ----------
async function doRestore(i) {
  await i.deferReply();
  const user = i.options.getUser('user', true);
  const target = await i.guild.members.fetch(user.id).catch(() => null);
  if (!target) return i.editReply({ embeds: [embeds.error("i can't find that member in this server.")] });
  const record = ra.getStrip(i.guild.id, user.id);
  if (!record?.roles?.length) {
    return i.editReply({ embeds: [embeds.error(`i have no stripped roles remembered for **${user.username}** — strip them first with \`n!roleaudit strip ${user}\`.`)] });
  }
  const restored = [], skipped = [];
  for (const roleId of record.roles) {
    const role = i.guild.roles.cache.get(roleId);
    const why = role ? ra.exclusionReason(i.guild, i.member, role, { allowAdmin: true }) : 'that role no longer exists';
    if (why) { skipped.push({ role: role ?? { toString: () => `\`${roleId}\``, name: roleId }, why }); continue; }
    if (target.roles.cache.has(roleId)) { restored.push(role); continue; }
    try {
      await target.roles.add(role, `${i.user.username}: roleaudit restore`);
      restored.push(role);
    } catch { skipped.push({ role, why: "i couldn't give it back — check my permissions" }); }
  }
  const stillMissing = skipped.map((s) => s.role.id).filter((id) => i.guild.roles.cache.has(id));
  if (stillMissing.length) ra.rememberStrip(i.guild.id, user.id, stillMissing, record.by, record.reason);
  else ra.clearStrip(i.guild.id, user.id);
  if (!restored.length) {
    return i.editReply({ embeds: [embeds.error(`nothing to restore for **${user.username}**.\n${skippedLine(skipped)}`)] });
  }
  const id = logCase(i.guild, { verb: 'roles restored', user, mod: i.user, reason: `stripped ${new Date(record.at).toLocaleDateString()} by <@${record.by}>: ${record.reason}`, roles: restored, color: colors.mint });
  return i.editReply({
    embeds: [new EmbedBuilder().setColor(colors.mint)
      .setDescription(`✧ restored **${restored.length}** role${restored.length === 1 ? '' : 's'} to **${user.username}**\n${restored.map((r) => `${r}`).join(' ')}\n-# case #${id}${skipped.length ? `\n${skippedLine(skipped)}` : ''}`)],
  });
}

// ---------- copy / transfer ----------
async function doCopy(i, move) {
  await i.deferReply();
  const fromUser = i.options.getUser('from', true);
  const toUser = i.options.getUser('to', true);
  const from = await i.guild.members.fetch(fromUser.id).catch(() => null);
  const to = await i.guild.members.fetch(toUser.id).catch(() => null);
  if (!from) return i.editReply({ embeds: [embeds.error("i can't find the member to copy from.")] });
  const err = ra.guardTarget(i.guild, i.member, to);
  if (err) return i.editReply({ embeds: [embeds.error(err)] });
  if (from.id === to.id) return i.editReply({ embeds: [embeds.error("copying someone's roles to themself changes nothing~")] });

  const { ok, skipped } = ra.splitRoles(i.guild, i.member, from, { allowAdmin: false });
  const fresh = ok.filter((r) => !to.roles.cache.has(r.id));
  const already = ok.filter((r) => to.roles.cache.has(r.id));
  if (!fresh.length) {
    return i.editReply({ embeds: [embeds.error(`${toUser} already has everything of ${fromUser}'s I can ${move ? 'move' : 'copy'}.\n${skipped.length ? skippedLine(skipped) : '-# managed, jail / mute / verification, higher and administrator roles are never copied'}`)] });
  }
  const added = [];
  for (const role of fresh) {
    try {
      await to.roles.add(role, `${i.user.username}: roleaudit ${move ? 'transfer' : 'copy'} from ${fromUser.username}`);
      added.push(role);
    } catch { skipped.push({ role, why: "i couldn't give it — check my permissions" }); }
  }
  if (move) {
    for (const role of added) {
      await from.roles.remove(role, `${i.user.username}: roleaudit transfer to ${toUser.username}`).catch(() => {});
    }
  }
  if (!added.length) return i.editReply({ embeds: [embeds.error("i couldn't move any roles — check my permissions and role position.")] });
  const verb = move ? 'roles transferred' : 'roles copied';
  const id = logCase(i.guild, { verb, user: toUser, mod: i.user, reason: `${move ? 'from' : 'copied from'} ${fromUser.username}`, roles: added, color: colors.mint });
  const bits = [
    `✧ ${move ? 'moved' : 'copied'} **${added.length}** role${added.length === 1 ? '' : 's'} from **${fromUser.username}** to **${toUser.username}**`,
    added.map((r) => `${r}`).join(' '),
    `-# case #${id}`,
  ];
  if (already.length) bits.push(`-# ${toUser} already had ${already.map((r) => `${r}`).join(' ')}`);
  if (skipped.length) bits.push(skippedLine(skipped));
  return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.mint).setDescription(bits.join('\n'))] });
}
