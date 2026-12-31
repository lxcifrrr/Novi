const { SlashCommandBuilder, Events, AttachmentBuilder, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const { fromXp } = require('../lib/levels');
const { bar } = require('../lib/ui');
const { ACCENTS, renderRankCard } = require('../lib/rankcard');
const { vcRankInfo, startVoiceTick, setVcXp, addVcXp, setVcLevel, vcConfig } = require('../lib/voice-levels');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');
const privacy = require('../lib/privacy');


function rankInfo(guildId, userId) {
  const g = db.guild(guildId);
  const entry = g.xp[userId] ?? { xp: 0, msgs: 0 };
  const { level, current, needed } = fromXp(entry.xp);
  const sorted = Object.entries(g.xp).sort((a, b) => b[1].xp - a[1].xp);
  const pos = sorted.findIndex(([id]) => id === userId) + 1;
  return { level, current, needed, rank: pos, totalXp: entry.xp, messages: entry.msgs ?? 0, accent: entry.accent };
}

const rankEmbed = (user, r) =>
  embeds.make(
    colors.lilac,
    `**level ${r.level}**${r.rank ? ` ・ rank #${r.rank}` : ''}\n${bar(r.current / r.needed, 14)}\n-# ${r.current} / ${r.needed} xp ・ ${r.totalXp} total ・ ${r.messages} messages`,
    `⭐ ${user.username}`,
  ).setThumbnail(user.displayAvatarURL({ size: 256 }));

const vcRankEmbed = (user, r) =>
  embeds.make(
    colors.lilac,
    `**voice level ${r.level}**${r.rank ? ` ・ rank #${r.rank}` : ''}\n${bar(r.current / r.needed, 14)}\n-# ${r.current} / ${r.needed} xp ・ ${r.totalXp} total ・ ${r.minutes} min in vc`,
    `🎙️ ${user.username}`,
  ).setThumbnail(user.displayAvatarURL({ size: 256 }));

const cooldown = new Map();
const medals = ['🥇', '🥈', '🥉'];

const commands = [
  {
    data: new SlashCommandBuilder().setName('rank').setDescription('see your level card')
      .addUserOption((o) => o.setName('user').setDescription('who? (defaults to you)')),
    async execute(i) {
      const user = i.options.getUser('user') ?? i.user;
      if (user.bot) return i.reply({ embeds: [embeds.warn("bots don't earn xp~")], flags: MessageFlags.Ephemeral });
      await i.deferReply();
      const info = rankInfo(i.guild.id, user.id);
      try {
        const png = await renderRankCard({
          id: user.id, username: user.displayName ?? user.username,
          avatarURL: user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }),
          ...info,
        });
        await i.editReply({ files: [new AttachmentBuilder(png, { name: 'novi-rank.png' })] });
      } catch (err) {
        console.error('[rank card] falling back to embed:', err.message);
        await i.editReply({ embeds: [rankEmbed(user, info)] }); // plain embed if the image can't be drawn
      }
    },
  },
  {
    data: new SlashCommandBuilder().setName('rankcard').setDescription('customize the color of your rank card')
      .addStringOption((o) => o.setName('color').setDescription('pick an accent color').setRequired(true)
        .addChoices(...Object.keys(ACCENTS).map((k) => ({ name: k, value: k })))),
    async execute(i) {
      const color = i.options.getString('color', true);
      const entry = (db.guild(i.guild.id).xp[i.user.id] ??= { xp: 0, msgs: 0 });
      entry.accent = color;
      db.save();
      await i.reply({ embeds: [embeds.success(`your rank card is now **${color}** — check it with \`/rank\``)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('leaderboard').setDescription('the most active members'),
    async execute(i) {
      const top = Object.entries(db.guild(i.guild.id).xp).sort((a, b) => b[1].xp - a[1].xp).slice(0, 10);
      if (!top.length) return i.reply({ embeds: [embeds.info('nobody has earned xp yet — start chatting!')] });
      const lines = top.map(([id, d], n) => `${medals[n] ?? `**${n + 1}.**`} <@${id}>\n-# level ${fromXp(d.xp).level} ・ ${d.xp} xp`);
      await i.reply({
        embeds: [embeds.make(colors.main, lines.join('\n'), `✦ ${i.guild.name} leaderboard`).setThumbnail(i.guild.iconURL({ size: 256 }))],
      });
    },
  },
  {
    slash: false,
    data: new SlashCommandBuilder().setName('vcrank').setDescription('see your voice level card')
      .addUserOption((o) => o.setName('user').setDescription('who? (defaults to you)')),
    async execute(i) {
      const user = i.options.getUser('user') ?? i.user;
      if (user.bot) return i.reply({ embeds: [embeds.warn("bots don't earn voice xp~")], flags: MessageFlags.Ephemeral });
      await i.deferReply();
      const info = vcRankInfo(i.guild.id, user.id);
      try {
        const png = await renderRankCard({
          id: user.id, username: user.displayName ?? user.username,
          avatarURL: user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }),
          ...info, messages: info.minutes, statLabel: 'minutes in vc',
        });
        await i.editReply({ files: [new AttachmentBuilder(png, { name: 'novi-vcrank.png' })] });
      } catch (err) {
        console.error('[vc rank card] falling back to embed:', err.message);
        await i.editReply({ embeds: [vcRankEmbed(user, info)] }); // plain embed if the image can't be drawn
      }
    },
  },
  {
    slash: false,
    data: new SlashCommandBuilder().setName('vcleaderboard').setDescription('the most active in voice'),
    async execute(i) {
      const top = Object.entries(db.guild(i.guild.id).vcxp ?? {}).sort((a, b) => b[1].xp - a[1].xp).slice(0, 10);
      if (!top.length) return i.reply({ embeds: [embeds.info('nobody has earned voice xp yet — hop in a vc!')] });
      const lines = top.map(([id, d], n) => `${medals[n] ?? `**${n + 1}.**`} <@${id}>\n-# voice level ${fromXp(d.xp).level} ・ ${d.xp} xp ・ ${d.minutes ?? 0} min`);
      await i.reply({
        embeds: [embeds.make(colors.main, lines.join('\n'), `🎙️ ${i.guild.name} voice leaderboard`).setThumbnail(i.guild.iconURL({ size: 256 }))],
      });
    },
  },
  {
    category: 'staff',
    slash: false,
    data: new SlashCommandBuilder().setName('vclevels').setDescription('(staff) manage voice levels')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the voice levels help page'))
      .addSubcommand((s) => s.setName('setxp').setDescription('set a member\'s total voice xp')
        .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true))
        .addIntegerOption((o) => o.setName('xp').setDescription('total voice xp').setMinValue(0).setRequired(true)))
      .addSubcommand((s) => s.setName('addxp').setDescription('give a member voice xp')
        .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true))
        .addIntegerOption((o) => o.setName('xp').setDescription('how much').setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName('removexp').setDescription('take voice xp from a member')
        .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true))
        .addIntegerOption((o) => o.setName('xp').setDescription('how much').setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName('setlevel').setDescription('set a member\'s voice level')
        .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true))
        .addIntegerOption((o) => o.setName('level').setDescription('voice level').setMinValue(0).setMaxValue(200).setRequired(true)))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn voice xp on or off'))
      .addSubcommand((s) => s.setName('channel').setDescription('where voice level-up messages go (leave empty to clear)')
        .addChannelOption((o) => o.setName('channel').setDescription('text channel'))),
    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'vclevels');
      const g = db.guild(i.guild.id);
      if (sub === 'toggle') {
        const cfg = vcConfig(g);
        cfg.enabled = !cfg.enabled;
        db.save();
        return i.reply({ embeds: [embeds.success(`voice leveling is now **${cfg.enabled ? 'on' : 'off'}**`)] });
      }
      if (sub === 'channel') {
        const ch = i.options.getChannel('channel');
        vcConfig(g).channel = ch?.id ?? null;
        db.save();
        return i.reply({ embeds: [embeds.success(ch ? `voice level-up messages will go to ${ch}` : 'voice level-up messages cleared — they will use the text levels channel if one is set')] });
      }
      const user = i.options.getUser('user', true);
      if (user.bot) return i.reply({ embeds: [embeds.warn("bots don't earn voice xp~")], flags: MessageFlags.Ephemeral });
      let entry;
      if (sub === 'setxp') entry = setVcXp(i.guild.id, user.id, i.options.getInteger('xp', true));
      else if (sub === 'addxp') entry = addVcXp(i.guild.id, user.id, i.options.getInteger('xp', true));
      else if (sub === 'removexp') entry = addVcXp(i.guild.id, user.id, -i.options.getInteger('xp', true));
      else if (sub === 'setlevel') entry = setVcLevel(i.guild.id, user.id, i.options.getInteger('level', true));
      else return i.reply({ embeds: [embeds.error('unknown subcommand.')], flags: MessageFlags.Ephemeral });
      const { level } = fromXp(entry.xp);
      return i.reply({ embeds: [embeds.success(`${user} now has **${entry.xp}** voice xp ・ voice level **${level}** ・ ${entry.minutes ?? 0} min in vc`)] });
    },
  },
];

const events = {
  [Events.ClientReady]: (client) => startVoiceTick(client), // 1-minute voice xp tick (no-op if already running)
  [Events.MessageCreate]: async (client, msg) => {
    if (!msg.guild || msg.author.bot || msg.webhookId) return;
    const g = db.guild(msg.guild.id);
    if (!isModuleOn(msg.guild.id, 'levels')) return; // Batch 2 module gate
    if (privacy.isOptedOut(msg.author.id)) return; // user opted out of tracking (n!privacy optout on)
    if (!g.levels.enabled) return;

    const key = `${msg.guild.id}:${msg.author.id}`;
    const now = Date.now();
    if (now - (cooldown.get(key) ?? 0) < 60_000) return;
    cooldown.set(key, now);

    const entry = (g.xp[msg.author.id] ??= { xp: 0, msgs: 0 });
    const before = fromXp(entry.xp).level;
    entry.xp += 15 + Math.floor(Math.random() * 11);
    entry.msgs++;
    db.save();

    const after = fromXp(entry.xp).level;
    if (after > before) {
      const ch = (g.levels.channel && msg.guild.channels.cache.get(g.levels.channel)) || msg.channel;
      const earnedRoles = Object.entries(g.levelrewards ?? {}).filter(([lv, role]) => Number(lv) <= after && !msg.member?.roles.cache.has(role)).map(([, role]) => role);
      if (earnedRoles.length) await msg.member.roles.add(earnedRoles, 'level reward').catch(() => {});
      ch.send({
        embeds: [embeds.make(colors.mint, `🌟 ${msg.author} just reached **level ${after}**! keep going ♡${earnedRoles.length ? `\n🎁 new role${earnedRoles.length > 1 ? 's' : ''}: ${earnedRoles.map((r) => `<@&${r}>`).join(' ')}` : ''}`)],
      }).catch(() => {});
    }
  },
};

module.exports = { category: 'community', commands, events };
