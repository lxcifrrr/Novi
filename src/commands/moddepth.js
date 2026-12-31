/** Moderation depth (Batch 2) — Ofrenda-style: jail, ban variants, multiban /
 * multikick, warn tiers, immunity, numbered cases with proof, modhistory /
 * modstats, image / reaction / stream mutes, forcenick, VoiceGuard, autonuke
 * and staff voteban / votekick.
 * All commands are PREFIX-ONLY (slash: false) — NOVI is at Discord's 100
 * slash-command cap. Module: `moderation` (staff help section `mod`).
 * Shared state + sweeps live in src/lib/modcases.js. */
const {
  SlashCommandBuilder, EmbedBuilder, Events, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  PermissionFlagsBits: P, ChannelType, AuditLogEvent,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const { parseDuration, formatDuration } = require('../lib/time');
const { rel } = require('../lib/ui');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');
const mc = require('../lib/modcases');

const eph = MessageFlags.Ephemeral;
const NO_REASON = 'no reason given';
const onoff = (b) => (b ? '`on`' : '`off`');
const choice = (o, name, desc, list) => o.setName(name).setDescription(desc).addChoices(...list.map((x) => ({ name: x, value: x })));
const userOpt = (o, name = 'user', desc = 'who') => o.setName(name).setDescription(desc).setRequired(true);
const reasonOpt = (o) => o.setName('reason').setDescription('why?').setMaxLength(300);

/** module gate for every new command (dispatch gates too once the module
 *  table lists these commands — this is the belt-and-braces check). */
const modOff = (i) => {
  if (isModuleOn(i.guild.id, 'moderation')) return false;
  i.reply({ embeds: [embeds.warn('the **Moderation** module is turned off in this server — turn it on with `n!setup`')], flags: eph }).catch(() => {});
  return true;
};
const ok = (i, m) => i.reply({ embeds: [embeds.success(m)] });
const bad = (i, m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

async function fetchMember(guild, user) {
  return guild.members.fetch(user.id).catch(() => null);
}

// ---------- jail ----------
async function jailAdd(i) {
  const cfg = mc.modcfg(i.guild.id).jail;
  if (!cfg.role) return bad(i, 'no jail role is set yet — run `n!jail setup` first (it can make one for you).');
  const user = i.options.getUser('user', true);
  const reason = i.options.getString('reason') ?? NO_REASON;
  const member = await fetchMember(i.guild, user);
  const err = mc.guardAction(i.guild, i.member, i.user, member);
  if (err) return bad(i, err);
  if (cfg.jailed[user.id]) return bad(i, `**${user.username}** is already jailed.`);
  const role = i.guild.roles.cache.get(cfg.role) ?? await i.guild.roles.fetch(cfg.role).catch(() => null);
  if (!role) return bad(i, 'the jail role is gone — run `n!jail setup` again to pick a new one.');
  const me = i.guild.members.me;
  const keepable = member.roles.cache.filter((r) => r.id !== i.guild.id && !r.managed && r.position < me.roles.highest.position);
  cfg.jailed[user.id] = { roles: [...keepable.keys()], by: i.user.id, at: Date.now(), reason };
  db.save();
  try {
    if (keepable.size) await member.roles.remove([...keepable.values()], `${i.user.username}: jailed`);
    await member.roles.add(role, `${i.user.username}: jailed`);
  } catch { delete cfg.jailed[user.id]; db.save(); return bad(i, "i couldn't change their roles — check that my role is above theirs and the jail role."); }
  const id = mc.logCase(i.guild, { type: 'jailed', user, mod: i.user, reason });
  await mc.modlog(i.guild, mc.caseEmbed(colors.lilac, id, 'jailed', user, i.user, `${reason}\n-# ${keepable.size} role${keepable.size === 1 ? '' : 's'} stripped and stored`));
  return ok(i, `**${user.username}** is jailed ${role}\n-# case #${id} ・ ${reason}`);
}

async function jailRemove(i, viaRejoin = false) {
  const cfg = mc.modcfg(i.guild.id).jail;
  const user = i.options.getUser('user', true);
  const reason = i.options.getString('reason') ?? NO_REASON;
  const rec = cfg.jailed[user.id];
  const member = await fetchMember(i.guild, user);
  if (!member) return bad(i, "i can't find that member in this server.");
  const role = cfg.role ? (i.guild.roles.cache.get(cfg.role) ?? await i.guild.roles.fetch(cfg.role).catch(() => null)) : null;
  const me = i.guild.members.me;
  const restore = (rec?.roles ?? []).map((id) => i.guild.roles.cache.get(id)).filter((r) => r && !r.managed && r.position < me.roles.highest.position);
  try {
    if (role && member.roles.cache.has(role.id)) await member.roles.remove(role, `${i.user.username}: unjailed`);
    if (restore.length) await member.roles.add(restore, `${i.user.username}: unjailed — roles restored`);
  } catch { return bad(i, "i couldn't change their roles — check my permissions."); }
  if (rec) { delete cfg.jailed[user.id]; db.save(); }
  if (viaRejoin) return true;
  const id = mc.logCase(i.guild, { type: 'unjailed', user, mod: i.user, reason });
  await mc.modlog(i.guild, mc.caseEmbed(colors.mint, id, 'unjailed', user, i.user, `${reason}\n-# ${restore.length} role${restore.length === 1 ? '' : 's'} restored`));
  return ok(i, `**${user.username}** is free again — ${restore.length} role${restore.length === 1 ? '' : 's'} restored\n-# case #${id}`);
}

// ---------- ban variants ----------
async function hardbanAdd(i) {
  const user = i.options.getUser('user', true);
  const reason = i.options.getString('reason') ?? NO_REASON;
  const member = await fetchMember(i.guild, user);
  const err = mc.guardAction(i.guild, i.member, i.user, member);
  if (err && member) return bad(i, err);
  if (user.id === i.user.id) return bad(i, "you can't ban yourself~");
  try {
    await mc.notifyUser(i.guild, user, 'hard-banned', reason, colors.red);
    await i.guild.members.ban(user, { reason: `${i.user.username}: hardban — ${reason}`, deleteMessageSeconds: 86400 });
  } catch { return bad(i, "i couldn't ban them — check my permissions."); }
  mc.modcfg(i.guild.id).hardbans[user.id] = { by: i.user.id, at: Date.now(), reason };
  db.save();
  const id = mc.logCase(i.guild, { type: 'hard-banned', user, mod: i.user, reason });
  await mc.modlog(i.guild, mc.caseEmbed(colors.red, id, 'hard-banned', user, i.user, `${reason}\n-# on the hard-ban list — normal unban won't lift it`));
  return ok(i, `**${user.username}** is hard-banned\n-# case #${id} ・ ${reason}`);
}

// ---------- multi-target bans / kicks ----------
async function multiAction(i, action) {
  const text = i.options.getString('targets', true);
  const { ids, overflow, reason } = mc.parseTargets(text);
  if (!ids.length) return bad(i, 'mention up to 5 members, e.g. `n!multiban @a @b @c spam`');
  if (overflow) return bad(i, 'up to 5 members at a time — split it into two runs.');
  const done = [], failed = [];
  for (const id of ids) {
    const user = await i.client.users.fetch(id).catch(() => null);
    if (!user) { failed.push(`\`${id}\` (not found)`); continue; }
    const member = await i.guild.members.fetch(id).catch(() => null);
    if (member) {
      const err = mc.guardAction(i.guild, i.member, i.user, member);
      if (err) { failed.push(`${user} — ${err}`); continue; }
    } else if (id === i.user.id || id === i.client.user.id) { failed.push(`${user} — not doing that`); continue; }
    try {
      if (action === 'ban') {
        await mc.notifyUser(i.guild, user, 'banned', reason, colors.red);
        await i.guild.members.ban(user, { reason: `${i.user.username}: multiban — ${reason}` });
        mc.logCase(i.guild, { type: 'banned', user, mod: i.user, reason: `multiban: ${reason}` });
      } else {
        await mc.notifyUser(i.guild, user, 'kicked', reason, colors.peach);
        await member.kick(`${i.user.username}: multikick — ${reason}`);
        mc.logCase(i.guild, { type: 'kicked', user, mod: i.user, reason: `multikick: ${reason}` });
      }
      done.push(`${user}`);
    } catch { failed.push(`${user} — couldn't ${action} them`); }
  }
  const lines = [];
  if (done.length) lines.push(`**${action === 'ban' ? 'banned' : 'kicked'} (${done.length})**\n${done.join(' ')}`);
  if (failed.length) lines.push(`**couldn't (${failed.length})**\n-# ${failed.join('\n-# ')}`);
  return i.reply({ embeds: [embeds.make(done.length && !failed.length ? colors.mint : colors.butter, lines.join('\n\n') || 'nothing happened', `multi${action}`)] });
}

// ---------- image / reaction / stream mutes ----------
async function muteCmd(i, type) {
  const user = i.options.getUser('user', true);
  const durRaw = i.options.getString('duration');
  const reason = i.options.getString('reason') ?? NO_REASON;
  const member = await fetchMember(i.guild, user);
  const err = mc.guardAction(i.guild, i.member, i.user, member);
  if (err) return bad(i, err);
  if (durRaw && /^(off|remove|clear|none)$/i.test(durRaw.trim())) {
    if (!mc.clearMute(i.guild.id, user.id, type)) return bad(i, `**${user.username}** isn't ${mc.MUTE_LABEL[type]}.`);
    const id = mc.logCase(i.guild, { type: `${mc.MUTE_LABEL[type]} removed`, user, mod: i.user, reason });
    await mc.modlog(i.guild, mc.caseEmbed(colors.mint, id, `${mc.MUTE_LABEL[type]} removed`, user, i.user, reason));
    return ok(i, `**${user.username}** is no longer ${mc.MUTE_LABEL[type]}\n-# case #${id}`);
  }
  const ms = durRaw ? parseDuration(durRaw) : 60 * 60_000;
  if (!ms || ms > 28 * 864e5) return bad(i, 'use a duration like `30m`, `2h` or `1d` (up to 28 days), or `off` to remove it.');
  mc.setMute(i.guild.id, user.id, type, { until: Date.now() + ms, by: i.user.id, reason });
  const id = mc.logCase(i.guild, { type: mc.MUTE_LABEL[type], user, mod: i.user, reason: `${reason} (${formatDuration(ms)})` });
  await mc.modlog(i.guild, mc.caseEmbed(colors.butter, id, mc.MUTE_LABEL[type], user, i.user, `${reason} (${formatDuration(ms)})`));
  const what = { image: 'their messages with images will be deleted', reaction: 'their reactions will be removed', stream: 'they will be server-muted if they go live' }[type];
  return ok(i, `**${user.username}** is ${mc.MUTE_LABEL[type]} for **${formatDuration(ms)}** — ${what}\n-# case #${id} ・ ${reason}`);
}

// ---------- voteban / votekick ----------
const votes = new Map(); // messageId -> { guildId, channelId, targetId, action, reason, starterId, yes:Set, no:Set, threshold, endsAt, timer }
const VOTE_MS = 10 * 60_000;

function voteEmbed(v, target) {
  return new EmbedBuilder().setColor(colors.lilac)
    .setTitle(`🗳️ vote${v.action} — ${target?.username ?? v.targetId}`)
    .setDescription(`started by <@${v.starterId}>\n**reason** ・ ${v.reason}`)
    .addFields(
      { name: `✅ yes (${v.yes.size}/${v.threshold})`, value: [...v.yes].map((id) => `<@${id}>`).join(' ') || '—', inline: true },
      { name: `❌ no (${v.no.size})`, value: [...v.no].map((id) => `<@${id}>`).join(' ') || '—', inline: true },
      { name: 'closes', value: `<t:${Math.floor(v.endsAt / 1000)}:R>`, inline: true },
    )
    .setFooter({ text: `passes at ${v.threshold} yes votes from staff who could ${v.action} them` });
}
function voteRow(v, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`vote${v.action}:${v.msgId}:yes`).setLabel('Yes').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`vote${v.action}:${v.msgId}:no`).setLabel('No').setEmoji('❌').setStyle(ButtonStyle.Danger).setDisabled(disabled),
  );
}

async function closeVote(client, msgId, why) {
  const v = votes.get(msgId);
  if (!v) return;
  votes.delete(msgId);
  clearTimeout(v.timer);
  const guild = client.guilds.cache.get(v.guildId);
  const ch = guild ? await guild.channels.fetch(v.channelId).catch(() => null) : null;
  const msg = ch?.isTextBased() ? await ch.messages.fetch(msgId).catch(() => null) : null;
  const target = await client.users.fetch(v.targetId).catch(() => null);
  const passed = v.yes.size >= v.threshold;
  let line;
  if (passed && guild && target) {
    try {
      if (v.action === 'ban') {
        await mc.notifyUser(guild, target, 'banned', `voteban passed: ${v.reason}`, colors.red);
        await guild.members.ban(target, { reason: `voteban passed (${v.yes.size}/${v.threshold}): ${v.reason}` });
      } else {
        const member = await guild.members.fetch(v.targetId).catch(() => null);
        await mc.notifyUser(guild, target, 'kicked', `votekick passed: ${v.reason}`, colors.peach);
        await member?.kick(`votekick passed (${v.yes.size}/${v.threshold}): ${v.reason}`);
      }
      const id = mc.logCase(guild, { type: v.action === 'ban' ? 'banned' : 'kicked', user: target, mod: client.user, reason: `vote${v.action} passed ${v.yes.size}/${v.threshold}: ${v.reason}` });
      await mc.modlog(guild, mc.caseEmbed(v.action === 'ban' ? colors.red : colors.peach, id, v.action === 'ban' ? 'banned' : 'kicked', target, client.user, `vote${v.action} passed ${v.yes.size}/${v.threshold}: ${v.reason}`));
      line = `passed — **${target.username}** has been ${v.action === 'ban' ? 'banned' : 'kicked'} (${v.yes.size}/${v.threshold} yes votes)\n-# case #${id}`;
    } catch { line = `passed, but i couldn't ${v.action} them — check my permissions.`; }
  } else if (why === 'time') {
    line = `closed — only **${v.yes.size}/${v.threshold}** yes votes, so nothing happened`;
  } else {
    line = 'closed';
  }
  if (!msg) return;
  const embed = voteEmbed(v, target).setColor(passed ? colors.mint : colors.butter)
    .setDescription(`${msg.embeds[0]?.description ?? ''}\n\n${passed ? '✅' : '❌'} ${line}`);
  await msg.edit({ embeds: [embed], components: [voteRow(v, true)] }).catch(() => {});
}

async function startVote(i, client, action) {
  const perm = action === 'ban' ? P.BanMembers : P.KickMembers;
  const user = i.options.getUser('user', true);
  const reason = i.options.getString('reason') ?? NO_REASON;
  const member = await fetchMember(i.guild, user);
  const err = mc.guardAction(i.guild, i.member, i.user, member);
  if (err) return bad(i, err);
  for (const v of votes.values()) {
    if (v.guildId === i.guild.id && v.targetId === user.id && v.action === action) return bad(i, `a vote${action} for **${user.username}** is already running.`);
  }
  const eligible = await mc.eligibleVoters(i.guild, perm, user.id);
  const threshold = mc.voteThreshold(eligible);
  const v = {
    guildId: i.guild.id, channelId: i.channelId, targetId: user.id, action, reason,
    starterId: i.user.id, yes: new Set(), no: new Set(), threshold,
    endsAt: Date.now() + VOTE_MS, msgId: null, timer: null,
  };
  await i.reply({ embeds: [voteEmbed(v, user)] });
  const msg = await i.fetchReply();
  v.msgId = msg.id;
  await msg.edit({ embeds: [voteEmbed(v, user)], components: [voteRow(v)] }).catch(() => {});
  v.timer = setTimeout(() => closeVote(client, v.msgId, 'time'), VOTE_MS);
  votes.set(v.msgId, v);
  return null;
}

function voteButton(action) {
  return async (interaction, client) => {
    const [, msgId, pick] = String(interaction.customId).split(':');
    const v = votes.get(msgId);
    if (!v) return interaction.reply({ embeds: [embeds.warn('this vote is over.')], flags: eph });
    const perm = action === 'ban' ? P.BanMembers : P.KickMembers;
    const member = interaction.member;
    if (!member?.permissions?.has(perm)) {
      return interaction.reply({ embeds: [embeds.warn(`only staff who can ${action} may vote.`)], flags: eph });
    }
    if (interaction.user.id === v.targetId) {
      return interaction.reply({ embeds: [embeds.warn("you can't vote on your own case~")], flags: eph });
    }
    if (pick === 'yes') { v.no.delete(interaction.user.id); v.yes.add(interaction.user.id); }
    else { v.yes.delete(interaction.user.id); v.no.add(interaction.user.id); }
    const target = await client.users.fetch(v.targetId).catch(() => null);
    if (v.yes.size >= v.threshold) {
      await interaction.update({ embeds: [voteEmbed(v, target)], components: [voteRow(v, true)] }).catch(() => {});
      return closeVote(client, msgId, 'passed');
    }
    return interaction.update({ embeds: [voteEmbed(v, target)], components: [voteRow(v)] }).catch(() => {});
  };
}

// ---------- commands ----------
const commands = [
  {
    section: 'mod', slash: false, defaultSub: 'add', shortcuts: { unjail: 'remove' },
    data: new SlashCommandBuilder().setName('jail').setDescription('strip a member\u2019s roles and jail them — unjail restores them')
      .setDefaultMemberPermissions(P.ManageRoles)
      .addSubcommand((s) => s.setName('add').setDescription('jail a member')
        .addUserOption((o) => userOpt(o)).addStringOption(reasonOpt))
      .addSubcommand((s) => s.setName('remove').setDescription('unjail a member and restore their roles')
        .addUserOption((o) => userOpt(o)).addStringOption(reasonOpt))
      .addSubcommand((s) => s.setName('setup').setDescription('set the jail role and log channel (no role = I make one)')
        .addRoleOption((o) => o.setName('role').setDescription('the jail role'))
        .addChannelOption((o) => o.setName('channel').setDescription('where jailings are logged').addChannelTypes(ChannelType.GuildText)))
      .addSubcommand((s) => s.setName('status').setDescription('see the jail setup'))
      .addSubcommand((s) => s.setName('list').setDescription('who is jailed right now'))
      .addSubcommand((s) => s.setName('help').setDescription('show the jail help page')),
    async execute(i) {
      if (modOff(i)) return;
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, clientRef, 'jail');
      if (sub === 'add') return jailAdd(i);
      if (sub === 'remove') return jailRemove(i);
      const cfg = mc.modcfg(i.guild.id).jail;
      if (sub === 'setup') {
        let role = i.options.getRole('role');
        const ch = i.options.getChannel('channel');
        if (!role) {
          try { role = await i.guild.roles.create({ name: 'Jailed', color: 0x808080, permissions: [], reason: `${i.user.username}: jail setup` }); }
          catch { return bad(i, "i couldn't create a jail role — give me **Manage Roles**, or pick an existing role."); }
        }
        cfg.role = role.id;
        if (ch) cfg.log = ch.id;
        db.save();
        return ok(i, `jail role is now ${role}${ch ? `, logging to ${ch}` : ''}\n-# jailed members lose all their roles (stored) and get this one instead`);
      }
      if (sub === 'status') {
        const role = cfg.role ? (i.guild.roles.cache.get(cfg.role) ?? 'gone — run `n!jail setup` again') : 'not set';
        return i.reply({ embeds: [embeds.base(`**role** ・ ${role}\n**log** ・ ${cfg.log ? `<#${cfg.log}>` : (db.guild(i.guild.id).logChannel ? `<#${db.guild(i.guild.id).logChannel}> (mod log)` : 'not set')}\n**jailed now** ・ ${Object.keys(cfg.jailed).length}`, '🔒 jail')] });
      }
      // list
      const entries = Object.entries(cfg.jailed);
      if (!entries.length) return i.reply({ embeds: [embeds.success('nobody is jailed right now ♡')] });
      return i.reply({ embeds: [embeds.base(entries.map(([id, r]) => `<@${id}> — ${r.reason}\n-# by <@${r.by}> ・ ${rel(r.at)} ・ ${r.roles.length} roles stored`).join('\n'), '🔒 jailed members')] });
    },
  },
  {
    section: 'mod', slash: false, defaultSub: 'add',
    data: new SlashCommandBuilder().setName('hardban').setDescription('ban someone onto the hard-ban list — normal unban won\u2019t lift it')
      .setDefaultMemberPermissions(P.BanMembers)
      .addSubcommand((s) => s.setName('add').setDescription('hard-ban a member')
        .addUserOption((o) => userOpt(o)).addStringOption(reasonOpt))
      .addSubcommand((s) => s.setName('remove').setDescription('take someone off the hard-ban list (does not unban them)')
        .addStringOption((o) => o.setName('user_id').setDescription('their user id').setRequired(true).setMaxLength(25)))
      .addSubcommand((s) => s.setName('list').setDescription('see the hard-ban list'))
      .addSubcommand((s) => s.setName('help').setDescription('show the hardban help page')),
    async execute(i) {
      if (modOff(i)) return;
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, clientRef, 'hardban');
      if (sub === 'add') return hardbanAdd(i);
      const list = mc.modcfg(i.guild.id).hardbans;
      if (sub === 'remove') {
        const id = i.options.getString('user_id', true).trim();
        if (!list[id]) return bad(i, "that id isn't on the hard-ban list.");
        delete list[id]; db.save();
        return ok(i, `removed <@${id}> from the hard-ban list\n-# they are still banned — unban them with \`n!unban ${id}\` if you want them back`);
      }
      const entries = Object.entries(list);
      if (!entries.length) return i.reply({ embeds: [embeds.success('the hard-ban list is empty ♡')] });
      return i.reply({ embeds: [embeds.base(entries.map(([id, r]) => `<@${id}> (\`${id}\`) — ${r.reason}\n-# by <@${r.by}> ・ ${rel(r.at)}`).join('\n'), '🔨 hard-ban list')] });
    },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('tempban').setDescription('ban someone for a while — they are unbanned automatically')
      .setDefaultMemberPermissions(P.BanMembers)
      .addUserOption((o) => userOpt(o))
      .addStringOption((o) => o.setName('duration').setDescription('e.g. 7d, 2h (up to 365d)').setRequired(true))
      .addStringOption(reasonOpt),
    async execute(i) {
      if (modOff(i)) return;
      const user = i.options.getUser('user', true);
      const ms = parseDuration(i.options.getString('duration', true));
      const reason = i.options.getString('reason') ?? NO_REASON;
      if (!ms || ms > 365 * 864e5) return bad(i, 'use a duration like `7d` or `2h` (up to 365 days).');
      const member = await fetchMember(i.guild, user);
      const err = mc.guardAction(i.guild, i.member, i.user, member);
      if (err && member) return bad(i, err);
      if (user.id === i.user.id) return bad(i, "you can't ban yourself~");
      try {
        await mc.notifyUser(i.guild, user, `banned for ${formatDuration(ms)}`, reason, colors.red);
        await i.guild.members.ban(user, { reason: `${i.user.username}: tempban ${formatDuration(ms)} — ${reason}`, deleteMessageSeconds: 86400 });
      } catch { return bad(i, "i couldn't ban them — check my permissions."); }
      mc.modcfg(i.guild.id).tempbans[user.id] = { until: Date.now() + ms, by: i.user.id, reason, at: Date.now() };
      db.save();
      const id = mc.logCase(i.guild, { type: 'temp-banned', user, mod: i.user, reason: `${reason} (${formatDuration(ms)})` });
      await mc.modlog(i.guild, mc.caseEmbed(colors.red, id, 'temp-banned', user, i.user, `${reason} (${formatDuration(ms)})`));
      return ok(i, `**${user.username}** is banned for **${formatDuration(ms)}** — auto-unban <t:${Math.floor((Date.now() + ms) / 1000)}:R>\n-# case #${id} ・ ${reason}`);
    },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('softban').setDescription('ban and instantly unban — wipes their messages without keeping them banned')
      .setDefaultMemberPermissions(P.BanMembers)
      .addUserOption((o) => userOpt(o)).addStringOption(reasonOpt),
    async execute(i) {
      if (modOff(i)) return;
      const user = i.options.getUser('user', true);
      const reason = i.options.getString('reason') ?? NO_REASON;
      const member = await fetchMember(i.guild, user);
      const err = mc.guardAction(i.guild, i.member, i.user, member);
      if (err && member) return bad(i, err);
      if (user.id === i.user.id) return bad(i, "you can't ban yourself~");
      try {
        await i.guild.members.ban(user, { reason: `${i.user.username}: softban — ${reason}`, deleteMessageSeconds: 7 * 86400 });
        await i.guild.bans.remove(user, `${i.user.username}: softban — immediate unban`);
      } catch { return bad(i, "i couldn't softban them — check my permissions."); }
      const id = mc.logCase(i.guild, { type: 'soft-banned', user, mod: i.user, reason });
      await mc.modlog(i.guild, mc.caseEmbed(colors.peach, id, 'soft-banned', user, i.user, `${reason}\n-# banned + instantly unbanned, 7 days of messages wiped`));
      return ok(i, `**${user.username}** was soft-banned — their last 7 days of messages are gone, and they can rejoin\n-# case #${id} ・ ${reason}`);
    },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('multiban').setDescription('ban up to 5 members at once')
      .setDefaultMemberPermissions(P.BanMembers)
      .addStringOption((o) => o.setName('targets').setDescription('@user @user … [reason]').setRequired(true).setMaxLength(500)),
    async execute(i) { if (!modOff(i)) return multiAction(i, 'ban'); },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('multikick').setDescription('kick up to 5 members at once')
      .setDefaultMemberPermissions(P.KickMembers)
      .addStringOption((o) => o.setName('targets').setDescription('@user @user … [reason]').setRequired(true).setMaxLength(500)),
    async execute(i) { if (!modOff(i)) return multiAction(i, 'kick'); },
  },
  {
    section: 'mod', slash: false, defaultSub: 'list',
    data: new SlashCommandBuilder().setName('warntiers').setDescription('punishments that fire automatically at warn counts')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('add').setDescription('add a tier: at N warns, do this')
        .addIntegerOption((o) => o.setName('count').setDescription('warn count that triggers it (1-20)').setMinValue(1).setMaxValue(20).setRequired(true))
        .addStringOption((o) => choice(o, 'action', 'what happens', ['timeout', 'kick', 'ban']).setRequired(true))
        .addStringOption((o) => o.setName('duration').setDescription('for timeout: e.g. 10m, 1h (default 10m)')))
      .addSubcommand((s) => s.setName('remove').setDescription('remove the tier at this warn count')
        .addIntegerOption((o) => o.setName('count').setDescription('warn count').setMinValue(1).setMaxValue(20).setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('see the warn tiers'))
      .addSubcommand((s) => s.setName('help').setDescription('show the warn tiers help page')),
    async execute(i) {
      if (modOff(i)) return;
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, clientRef, 'warntiers');
      const tiers = mc.modcfg(i.guild.id).warnTiers;
      if (sub === 'list') {
        if (!tiers.length) return i.reply({ embeds: [embeds.base('no warn tiers yet — e.g. `n!warntiers add 3 timeout 1h`\n-# tiers fire when a member reaches exactly that warn count', '⚠ warn tiers')] });
        return i.reply({ embeds: [embeds.base(tiers.map((t) => `**${t.at} warns** → ${t.action}${t.action === 'timeout' ? ` (${formatDuration(t.durationMs ?? 10 * 60_000)})` : ''}`).join('\n'), '⚠ warn tiers')] });
      }
      if (sub === 'add') {
        const count = i.options.getInteger('count', true);
        const action = i.options.getString('action', true);
        let durationMs = null;
        if (action === 'timeout') {
          durationMs = parseDuration(i.options.getString('duration') ?? '10m');
          if (!durationMs || durationMs > 28 * 864e5) return bad(i, 'use a timeout duration like `10m` or `1h` (up to 28 days).');
        }
        const at = tiers.findIndex((t) => t.at === count);
        const tier = { at: count, action, durationMs, by: i.user.id };
        if (at >= 0) tiers[at] = tier; else tiers.push(tier);
        tiers.sort((a, b) => a.at - b.at);
        db.save();
        return ok(i, `at **${count} warns** → ${action}${action === 'timeout' ? ` for **${formatDuration(durationMs)}**` : ''}`);
      }
      const count = i.options.getInteger('count', true);
      const at = tiers.findIndex((t) => t.at === count);
      if (at < 0) return bad(i, `there's no tier at ${count} warns.`);
      tiers.splice(at, 1);
      db.save();
      return ok(i, `removed the tier at **${count} warns**`);
    },
  },
  {
    section: 'mod', slash: false, defaultSub: 'list',
    data: new SlashCommandBuilder().setName('immune').setDescription('members and roles exempt from punishments')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('add').setDescription('exempt a member or role')
        .addUserOption((o) => o.setName('user').setDescription('a member to exempt'))
        .addRoleOption((o) => o.setName('role').setDescription('a role to exempt')))
      .addSubcommand((s) => s.setName('remove').setDescription('remove an exemption')
        .addUserOption((o) => o.setName('user').setDescription('a member'))
        .addRoleOption((o) => o.setName('role').setDescription('a role')))
      .addSubcommand((s) => s.setName('list').setDescription('see who is immune'))
      .addSubcommand((s) => s.setName('help').setDescription('show the immunity help page')),
    async execute(i) {
      if (modOff(i)) return;
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, clientRef, 'immune');
      const im = mc.modcfg(i.guild.id).immunity;
      if (sub === 'list') {
        const lines = [...im.users.map((u) => `• <@${u}>`), ...im.roles.map((r) => `• <@&${r}>`)];
        return i.reply({ embeds: [embeds.base(lines.join('\n') || 'nobody is immune yet\n-# the server owner is always immune', '🛡️ punishment immunity')] });
      }
      const user = i.options.getUser('user'), role = i.options.getRole('role');
      if (!user && !role) return bad(i, 'pick a `user` or a `role`.');
      const add = sub === 'add';
      const apply = (list, id) => (add ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id));
      if (user) im.users = apply(im.users, user.id);
      if (role) im.roles = apply(im.roles, role.id);
      db.save();
      return ok(i, `${add ? 'now immune from punishments' : 'no longer immune'}: ${[user, role].filter(Boolean).join(' ')}`);
    },
  },
  {
    section: 'mod', slash: false, defaultSub: 'view',
    data: new SlashCommandBuilder().setName('case').setDescription('numbered moderation cases — view one, attach proof to it')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('view').setDescription('show a case by number')
        .addIntegerOption((o) => o.setName('id').setDescription('case number').setMinValue(1).setRequired(true)))
      .addSubcommandGroup((g) => g.setName('proof').setDescription('proof on a case')
        .addSubcommand((s) => s.setName('add').setDescription('attach proof (a link, or an attached image)')
          .addIntegerOption((o) => o.setName('id').setDescription('case number').setMinValue(1).setRequired(true))
          .addStringOption((o) => o.setName('link').setDescription('a link to a screenshot or message').setMaxLength(500))
          .addAttachmentOption((o) => o.setName('file').setDescription('attach the proof image')))
        .addSubcommand((s) => s.setName('remove').setDescription('remove proof from a case')
          .addIntegerOption((o) => o.setName('id').setDescription('case number').setMinValue(1).setRequired(true))
          .addIntegerOption((o) => o.setName('index').setDescription('which proof (1-5)').setMinValue(1).setMaxValue(5).setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('list the proof on a case')
          .addIntegerOption((o) => o.setName('id').setDescription('case number').setMinValue(1).setRequired(true))))
      .addSubcommand((s) => s.setName('help').setDescription('show the case help page')),
    async execute(i) {
      if (modOff(i)) return;
      const sub = i.options.getSubcommand(), group = i.options.getSubcommandGroup();
      if (sub === 'help') return openCmdHelp(i, clientRef, 'case');
      const id = i.options.getInteger('id', true);
      const c = mc.getCase(i.guild.id, id);
      if (!c) return bad(i, `there's no case #${id} in this server.`);
      if (group !== 'proof') {
        const proof = (c.proof ?? []).map((p, n) => `${n + 1}. ${p}`).join('\n') || 'none yet — add some with `n!case proof add ' + id + ' <link>`';
        return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`case #${c.id} ・ ${c.type}`)
          .addFields(
            { name: 'member', value: `<@${c.user}> (\`${c.user}\`)`, inline: true },
            { name: 'moderator', value: `<@${c.mod}>`, inline: true },
            { name: 'when', value: rel(c.at), inline: true },
            { name: 'reason', value: String(c.reason ?? 'no reason given').slice(0, 500) },
            { name: 'proof', value: proof.slice(0, 1000) },
          )] });
      }
      if (sub === 'list') {
        const proof = c.proof ?? [];
        return i.reply({ embeds: [embeds.base(proof.length ? proof.map((p, n) => `${n + 1}. ${p}`).join('\n') : 'no proof on this case yet', `📎 proof ・ case #${id}`)] });
      }
      if (sub === 'add') {
        const file = i.options.getAttachment('file');
        const url = file?.url ?? i.options.getString('link');
        if (!url) return bad(i, 'give me a `link`, or attach the proof image to your message.');
        const n = mc.addProof(i.guild.id, id, url);
        if (n === false) return bad(i, 'that case already has 5 proof links — remove one first.');
        if (n === null) return bad(i, `there's no case #${id}.`);
        return ok(i, `proof added to case #${id} (${n}/5)`);
      }
      // proof remove
      const left = mc.removeProof(i.guild.id, id, i.options.getInteger('index', true));
      if (left === false) return bad(i, 'that proof number doesn\u2019t exist — check `n!case proof list ' + id + '`');
      return ok(i, `removed proof from case #${id} (${left} left)`);
    },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('modhistory').setDescription("a member's warnings and cases")
      .setDefaultMemberPermissions(P.ModerateMembers)
      .addUserOption((o) => userOpt(o)),
    async execute(i) {
      if (modOff(i)) return;
      const user = i.options.getUser('user', true);
      const g = db.guild(i.guild.id);
      const warns = g.warns[user.id] ?? [];
      const cases = (g.caselog ?? []).filter((c) => c.user === user.id).slice(-10).reverse();
      const lines = [];
      if (warns.length) lines.push(`**warnings (${warns.length})**\n${warns.slice(-5).map((w) => `• ${w.reason}\n-# by <@${w.mod}> ・ ${rel(w.at)}`).join('\n')}`);
      lines.push(`**cases (${(g.caselog ?? []).filter((c) => c.user === user.id).length})**\n${cases.length ? cases.map((c) => `**#${c.id}** ${c.type} — ${String(c.reason).slice(0, 80)}\n-# by <@${c.mod}> ・ ${rel(c.at)}${c.proof?.length ? ` ・ 📎 ${c.proof.length} proof` : ''}`).join('\n') : 'none'}`);
      return i.reply({ embeds: [embeds.make(colors.main, lines.join('\n\n'), `📋 ${user.username} ・ mod history`).setThumbnail(user.displayAvatarURL())] });
    },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('modstats').setDescription('moderation stats — for a member, or the whole server')
      .setDefaultMemberPermissions(P.ModerateMembers)
      .addUserOption((o) => o.setName('user').setDescription('a member (empty = whole server)')),
    async execute(i) {
      if (modOff(i)) return;
      const g = db.guild(i.guild.id);
      const cases = g.caselog ?? [];
      const user = i.options.getUser('user');
      const byType = (list) => {
        const m = new Map();
        for (const c of list) m.set(c.type, (m.get(c.type) ?? 0) + 1);
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
      };
      if (user) {
        const mine = cases.filter((c) => c.user === user.id);
        const warns = g.warns[user.id] ?? [];
        const rows = byType(mine);
        return i.reply({ embeds: [embeds.make(colors.main,
          `**cases** ・ ${mine.length} ・ **warnings** ・ ${warns.length}\n${rows.length ? rows.map(([t, n]) => `• ${t} — **${n}**`).join('\n') : 'a clean record ♡'}`,
          `📊 ${user.username} ・ mod stats`).setThumbnail(user.displayAvatarURL())] });
      }
      const rows = byType(cases);
      const perMember = new Map(), perMod = new Map();
      for (const c of cases) {
        perMember.set(c.user, (perMember.get(c.user) ?? 0) + 1);
        perMod.set(c.mod, (perMod.get(c.mod) ?? 0) + 1);
      }
      const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([id, x]) => `• <@${id}> — **${x}**`).join('\n') || '—';
      return i.reply({ embeds: [embeds.base(
        `**total cases** ・ ${cases.length}\n${rows.slice(0, 8).map(([t, n]) => `• ${t} — **${n}**`).join('\n') || 'no cases yet'}\n\n**most moderated**\n${top(perMember, 5)}\n\n**most active mods**\n${top(perMod, 3)}`,
        '📊 server mod stats')] });
    },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('imagemute').setDescription('mute a member\u2019s images — their messages with images get deleted')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addUserOption((o) => userOpt(o))
      .addStringOption((o) => o.setName('duration').setDescription('e.g. 1h, 1d — or off to remove (default 1h)'))
      .addStringOption(reasonOpt),
    async execute(i) { if (!modOff(i)) return muteCmd(i, 'image'); },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('reactionmute').setDescription('mute a member\u2019s reactions — any reaction they add gets removed')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addUserOption((o) => userOpt(o))
      .addStringOption((o) => o.setName('duration').setDescription('e.g. 1h, 1d — or off to remove (default 1h)'))
      .addStringOption(reasonOpt),
    async execute(i) { if (!modOff(i)) return muteCmd(i, 'reaction'); },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('streammute').setDescription('mute a member\u2019s streams — they get server-muted if they go live')
      .setDefaultMemberPermissions(P.MuteMembers)
      .addUserOption((o) => userOpt(o))
      .addStringOption((o) => o.setName('duration').setDescription('e.g. 1h, 1d — or off to remove (default 1h)'))
      .addStringOption(reasonOpt),
    async execute(i) { if (!modOff(i)) return muteCmd(i, 'stream'); },
  },
  {
    section: 'mod', slash: false, defaultSub: 'set',
    data: new SlashCommandBuilder().setName('forcenick').setDescription('force a member\u2019s nickname — it gets put back if they change it')
      .setDefaultMemberPermissions(P.ManageNicknames)
      .addSubcommand((s) => s.setName('set').setDescription('force a nickname')
        .addUserOption((o) => userOpt(o))
        .addStringOption((o) => o.setName('nickname').setDescription('the nickname they keep').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('remove').setDescription('stop forcing a nickname (their current one stays)')
        .addUserOption((o) => userOpt(o)))
      .addSubcommand((s) => s.setName('list').setDescription('see the forced nicknames'))
      .addSubcommand((s) => s.setName('help').setDescription('show the forcenick help page')),
    async execute(i) {
      if (modOff(i)) return;
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, clientRef, 'forcenick');
      const fn = mc.modcfg(i.guild.id).forcenicks;
      if (sub === 'list') {
        const entries = Object.entries(fn);
        if (!entries.length) return i.reply({ embeds: [embeds.success('no forced nicknames ♡')] });
        return i.reply({ embeds: [embeds.base(entries.map(([id, r]) => `<@${id}> → \`${r.nick}\`\n-# by <@${r.by}> ・ ${rel(r.at)}`).join('\n'), '🏷️ forced nicknames')] });
      }
      const user = i.options.getUser('user', true);
      const member = await fetchMember(i.guild, user);
      if (!member) return bad(i, "i can't find that member in this server.");
      if (!member.manageable) return bad(i, "i can't change their nickname — my role needs to be above theirs.");
      if (sub === 'remove') {
        if (!fn[user.id]) return bad(i, `**${user.username}** doesn't have a forced nickname.`);
        delete fn[user.id]; db.save();
        return ok(i, `stopped forcing **${user.username}**'s nickname (their current one stays)`);
      }
      const nick = i.options.getString('nickname', true);
      fn[user.id] = { nick, by: i.user.id, at: Date.now() };
      db.save();
      await member.setNickname(nick, `${i.user.username}: forcenick`).catch(() => null);
      return ok(i, `**${user.username}** is now stuck as \`${nick}\` — if they change it, i'll put it back`);
    },
  },
  {
    section: 'mod', slash: false, defaultSub: 'status',
    data: new SlashCommandBuilder().setName('voiceguard').setDescription('revert voice mutes/deafens made by people who shouldn\u2019t')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('status').setDescription('see the VoiceGuard setup'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn VoiceGuard on or off')
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('whitelist').setDescription('exempt a user or role from VoiceGuard')
        .addStringOption((o) => choice(o, 'action', 'what to do', ['add', 'remove', 'list']).setRequired(true))
        .addUserOption((o) => o.setName('user').setDescription('a user to exempt'))
        .addRoleOption((o) => o.setName('role').setDescription('a role to exempt')))
      .addSubcommand((s) => s.setName('help').setDescription('show the VoiceGuard help page')),
    async execute(i) {
      if (modOff(i)) return;
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, clientRef, 'voiceguard');
      const vg = mc.modcfg(i.guild.id).voiceguard;
      if (sub === 'status') {
        const wl = [...vg.whitelist.users.map((u) => `<@${u}>`), ...vg.whitelist.roles.map((r) => `<@&${r}>`)].join(' ') || 'nobody';
        return i.reply({ embeds: [embeds.base(`**VoiceGuard** ・ ${onoff(vg.enabled)}\n**whitelist** ・ ${wl}\n-# when it's on, a server mute/deafen by someone without Moderate Members (and not whitelisted) gets reverted and logged. my own mutes are never reverted.`, '🎙️ VoiceGuard')] });
      }
      if (sub === 'toggle') {
        vg.enabled = i.options.getBoolean('state', true);
        db.save();
        return ok(i, vg.enabled
          ? 'VoiceGuard is now **on** — unauthorised voice mutes/deafens will be reverted'
          : 'VoiceGuard is now **off**');
      }
      const action = i.options.getString('action', true);
      if (action === 'list') {
        const lines = [...vg.whitelist.users.map((u) => `• <@${u}>`), ...vg.whitelist.roles.map((r) => `• <@&${r}>`)];
        return i.reply({ embeds: [embeds.base(lines.join('\n') || 'nobody whitelisted yet\n-# the server owner and anyone with Moderate Members are always allowed', '🎙️ VoiceGuard whitelist')] });
      }
      const user = i.options.getUser('user'), role = i.options.getRole('role');
      if (!user && !role) return bad(i, 'pick a `user` or a `role`.');
      const add = action === 'add';
      const apply = (list, id) => (add ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id));
      if (user) vg.whitelist.users = apply(vg.whitelist.users, user.id);
      if (role) vg.whitelist.roles = apply(vg.whitelist.roles, role.id);
      db.save();
      return ok(i, `${add ? 'whitelisted' : 'removed from the VoiceGuard whitelist'} ${[user, role].filter(Boolean).join(' ')}`);
    },
  },
  {
    section: 'mod', slash: false, defaultSub: 'list',
    data: new SlashCommandBuilder().setName('autonuke').setDescription('schedule a channel to be cleaned out on a timer')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('add').setDescription('schedule cleanups for a channel')
        .addChannelOption((o) => o.setName('channel').setDescription('the channel to clean').addChannelTypes(ChannelType.GuildText).setRequired(true))
        .addStringOption((o) => o.setName('interval').setDescription('how often: e.g. 1h, 1d (10m–7d)').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('messages per cleanup (1-100, default 100)').setMinValue(1).setMaxValue(100)))
      .addSubcommand((s) => s.setName('remove').setDescription('stop cleaning a channel')
        .addChannelOption((o) => o.setName('channel').setDescription('the channel').addChannelTypes(ChannelType.GuildText).setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('see the scheduled cleanups'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn all autonuke jobs on or off')
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the autonuke help page')),
    async execute(i) {
      if (modOff(i)) return;
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, clientRef, 'autonuke');
      const auto = mc.modcfg(i.guild.id).autonuke;
      if (sub === 'list') {
        if (!auto.jobs.length) return i.reply({ embeds: [embeds.base('no autonuke jobs yet — e.g. `n!autonuke add #spam 1d`\n-# jobs clean the channel on a timer and survive restarts', '🧹 autonuke')] });
        return i.reply({ embeds: [embeds.base(auto.jobs.map((j) => `<#${j.channel}> — every **${formatDuration(j.everyMs)}** ・ ${j.amount ?? 100} msgs\n-# next ${rel(j.nextAt)}${j.lastRun ? ` ・ last ${rel(j.lastRun)}` : ''}`).join('\n'), `🧹 autonuke ・ ${onoff(auto.enabled)}`)] });
      }
      if (sub === 'toggle') {
        auto.enabled = i.options.getBoolean('state', true);
        db.save();
        return ok(i, `autonuke jobs are now **${auto.enabled ? 'on' : 'off'}**`);
      }
      if (sub === 'add') {
        const ch = i.options.getChannel('channel', true);
        const everyMs = parseDuration(i.options.getString('interval', true));
        if (!everyMs || everyMs < 10 * 60_000 || everyMs > 7 * 864e5) return bad(i, 'use an interval like `1h` or `1d` (between 10 minutes and 7 days).');
        if (auto.jobs.length >= 5 && !auto.jobs.some((j) => j.channel === ch.id)) return bad(i, 'up to 5 autonuke jobs per server — remove one first.');
        const amount = i.options.getInteger('amount') ?? 100;
        const at = auto.jobs.findIndex((j) => j.channel === ch.id);
        const job = { id: ch.id, channel: ch.id, everyMs, amount, nextAt: Date.now() + everyMs, lastRun: null, fails: 0, by: i.user.id };
        if (at >= 0) auto.jobs[at] = job; else auto.jobs.push(job);
        db.save();
        return ok(i, `${ch} will be cleaned every **${formatDuration(everyMs)}** (${amount} messages at a time)\n-# first cleanup ${rel(job.nextAt)}`);
      }
      const ch = i.options.getChannel('channel', true);
      const at = auto.jobs.findIndex((j) => j.channel === ch.id);
      if (at < 0) return bad(i, `${ch} has no autonuke job.`);
      auto.jobs.splice(at, 1);
      db.save();
      return ok(i, `stopped cleaning ${ch}`);
    },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('voteban').setDescription('staff vote to ban a member — passes at half the eligible staff + 1')
      .setDefaultMemberPermissions(P.BanMembers)
      .addUserOption((o) => userOpt(o)).addStringOption(reasonOpt),
    async execute(i, client) { if (!modOff(i)) return startVote(i, client, 'ban'); },
  },
  {
    section: 'mod', slash: false,
    data: new SlashCommandBuilder().setName('votekick').setDescription('staff vote to kick a member — passes at half the eligible staff + 1')
      .setDefaultMemberPermissions(P.KickMembers)
      .addUserOption((o) => userOpt(o)).addStringOption(reasonOpt),
    async execute(i, client) { if (!modOff(i)) return startVote(i, client, 'kick'); },
  },
];

// `openCmdHelp` needs the client; dispatch passes it as the 2nd execute arg,
// but several executes above only take (i) — stash the client here instead.
// (Set on first execute of any command in this file.)
let clientRef = null;
for (const c of commands) {
  const orig = c.execute;
  c.execute = async (i, client) => { if (client) clientRef = client; return orig(i, client); };
}

// ---------- buttons ----------
const buttons = {
  voteban: voteButton('ban'),
  votekick: voteButton('kick'),
};

// ---------- events ----------
const streamingMuted = new Set(); // "<guild>:<user>" already logged this stream

const events = {
  [Events.ClientReady]: (client) => { clientRef = client; mc.register(client); },

  [Events.GuildMemberAdd]: async (client, member) => {
    if (!isModuleOn(member.guild.id, 'moderation')) return;
    const cfg = mc.modcfg(member.guild.id);
    // jail evasion: they rejoin still jailed
    const rec = cfg.jail.jailed[member.id];
    if (rec && cfg.jail.role) {
      const role = member.guild.roles.cache.get(cfg.jail.role);
      if (role) {
        await member.roles.set([role], 'jail: rejoin while jailed').catch(() => {});
        return;
      }
    }
    const fn = cfg.forcenicks[member.id];
    if (fn) await member.setNickname(fn.nick, 'forcenick: rejoin').catch(() => {});
  },

  [Events.GuildMemberUpdate]: async (client, oldM, newM) => {
    if (!isModuleOn(newM.guild.id, 'moderation')) return;
    const fn = mc.modcfg(newM.guild.id).forcenicks[newM.id];
    if (fn && newM.nickname !== fn.nick) {
      await newM.setNickname(fn.nick, 'forcenick: reverted nickname change').catch(() => {});
    }
  },

  [Events.MessageCreate]: async (client, msg) => {
    if (!msg.guild || msg.author.bot || msg.webhookId) return;
    if (!isModuleOn(msg.guild.id, 'moderation')) return;
    const rec = mc.activeMute(msg.guild.id, msg.author.id, 'image');
    if (rec && msg.attachments?.size) await msg.delete().catch(() => {});
  },

  [Events.MessageReactionAdd]: async (client, reaction, user) => {
    if (user.bot) return;
    const guild = reaction.message.guild;
    if (!guild) return;
    if (!isModuleOn(guild.id, 'moderation')) return;
    if (mc.activeMute(guild.id, user.id, 'reaction')) {
      await reaction.users.remove(user.id).catch(() => {});
    }
  },

  [Events.VoiceStateUpdate]: async (client, oldS, newS) => {
    const member = newS.member ?? oldS.member;
    if (!member || member.user.bot) return;
    const guild = member.guild;
    if (!isModuleOn(guild.id, 'moderation')) return;

    // stream-mute: server-mute them the moment they go live
    const key = `${guild.id}:${member.id}`;
    if (newS.streaming && mc.activeMute(guild.id, member.id, 'stream')) {
      if (!newS.serverMute) await member.voice.setMute(true, 'stream-muted: went live').catch(() => {});
      if (!streamingMuted.has(key)) {
        streamingMuted.add(key);
        await mc.modlog(guild, new EmbedBuilder().setColor(colors.butter)
          .setDescription(`🎙️ ${member} went live while stream-muted — server-muted\n-# ${mc.activeMute(guild.id, member.id, 'stream')?.reason ?? ''}`).setTimestamp());
      }
    } else if (!newS.streaming) {
      streamingMuted.delete(key);
    }

    // VoiceGuard: revert server mute/deafen applied by someone unauthorised
    const vg = mc.modcfg(guild.id).voiceguard;
    if (!vg.enabled) return;
    const muteOn = !oldS.serverMute && newS.serverMute;
    const deafOn = !oldS.serverDeaf && newS.serverDeaf;
    if (!muteOn && !deafOn) return;
    let executor = null;
    try {
      const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberUpdate, limit: 5 });
      const entry = logs.entries.find((e) => e.target?.id === member.id
        && e.changes?.some((c) => (muteOn && c.key === 'mute') || (deafOn && c.key === 'deaf'))
        && Date.now() - e.createdTimestamp < 15_000);
      executor = entry?.executor ?? null;
    } catch { return; } // no audit-log access — don't guess, don't revert
    if (!executor || executor.id === client.user.id) return; // unknown, or my own mute
    const execMember = await guild.members.fetch(executor.id).catch(() => null);
    const allowed = executor.id === guild.ownerId
      || execMember?.permissions.has(P.ModerateMembers)
      || vg.whitelist.users.includes(executor.id)
      || execMember?.roles.cache.some((r) => vg.whitelist.roles.includes(r.id));
    if (allowed) return;
    const what = [muteOn ? 'mute' : null, deafOn ? 'deafen' : null].filter(Boolean).join(' + ');
    try {
      if (muteOn) await member.voice.setMute(false, 'VoiceGuard: unauthorised voice mute');
      if (deafOn) await member.voice.setDeafen(false, 'VoiceGuard: unauthorised voice deafen');
    } catch { return; }
    const id = mc.logCase(guild, { type: 'voiceguard revert', user: member.user, mod: client.user, reason: `${executor} ${what} ${member} without permission — reverted` });
    await mc.modlog(guild, mc.caseEmbed(colors.butter, id, 'voiceguard revert', member.user, client.user, `${executor} ${what} ${member} without permission — reverted`));
  },
};

module.exports = { category: 'staff', commands, buttons, events };
