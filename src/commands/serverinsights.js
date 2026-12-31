/** /insights — server statistics. public views are aggregate-only; deeper views are for staff. */
const { SlashCommandBuilder, ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const core = require('../lib/core');
const insights = require('../lib/insights');
const { rel, date } = require('../lib/ui');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const num = (n) => Number(n).toLocaleString('en-US');
const sum = (a) => a.reduce((x, y) => x + y, 0);

const STAFF_SUBS = new Set(['activity', 'growth', 'channels', 'engagement', 'dashboard', 'retention']);
const note = (g) => {
  const first = Object.keys(g.insights.days).sort()[0];
  return first ? `tracking since ${first} ・ counts only, never message content` : 'no data yet — i start counting from now ♡';
};
const week = (gid) => insights.range(gid, 7);

const commands = [
  {
    defaultSub: 'server',
    shortcuts: { serverstats: 'server', memberstats: 'members', rolecount: 'roles', activity: 'activity', growth: 'growth', channelstats: 'channels', engagement: 'engagement', insights: 'dashboard' },
    data: new SlashCommandBuilder().setName('insights').setDescription('server statistics and analytics')
      .addSubcommand((s) => s.setName('server').setDescription('a quick overview of this server'))
      .addSubcommand((s) => s.setName('members').setDescription('member counts (aggregate only)'))
      .addSubcommand((s) => s.setName('roles').setDescription('which roles have the most members'))
      .addSubcommand((s) => s.setName('activity').setDescription('(staff) messages over the last 7 days'))
      .addSubcommand((s) => s.setName('growth').setDescription('(staff) joins and leaves'))
      .addSubcommand((s) => s.setName('channels').setDescription('(staff) the busiest channels'))
      .addSubcommand((s) => s.setName('engagement').setDescription('(staff) how active the community is'))
      .addSubcommand((s) => s.setName('dashboard').setDescription('(staff) everything in one view'))
      .addSubcommand((s) => s.setName('retention').setDescription('(staff) how many days of statistics to keep')
        .addIntegerOption((o) => o.setName('days').setDescription('7-365 (default 90)').setMinValue(7).setMaxValue(365).setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the server insights help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), g = db.guild(i.guild.id), guild = i.guild;
      if (sub === 'help') return openCmdHelp(i, client, 'insights');
      if (STAFF_SUBS.has(sub) && !access.isStaff(i.member)) {
        return i.reply({ embeds: [embeds.error('this view is for **staff** (it needs moderation permissions).')], flags: eph });
      }

      if (sub === 'server') {
        const ch = guild.channels.cache, count = (...t) => ch.filter((c) => t.includes(c.type)).size;
        return i.reply({ embeds: [embeds.base(guild.description ?? null, guild.name).setThumbnail(guild.iconURL({ size: 256 })).addFields(
          { name: 'members', value: num(guild.memberCount), inline: true },
          { name: 'created', value: rel(guild.createdAt), inline: true },
          { name: 'boosts', value: `${guild.premiumSubscriptionCount ?? 0} (tier ${guild.premiumTier})`, inline: true },
          { name: 'channels', value: `💬 ${count(ChannelType.GuildText, ChannelType.GuildAnnouncement)}  🔊 ${count(ChannelType.GuildVoice, ChannelType.GuildStageVoice)}  📁 ${count(ChannelType.GuildCategory)}`, inline: true },
          { name: 'roles', value: num(guild.roles.cache.size - 1), inline: true },
          { name: 'emojis', value: num(guild.emojis.cache.size), inline: true },
        )] });
      }

      if (sub === 'members') {
        const all = guild.members.cache, bots = all.filter((m) => m.user.bot).size;
        const since = (d) => all.filter((m) => m.joinedTimestamp && Date.now() - m.joinedTimestamp < d * 864e5).size;
        const cov = all.size < guild.memberCount ? `\n-# based on ${num(all.size)} cached members of ${num(guild.memberCount)}` : '';
        return i.reply({ embeds: [embeds.base(`👥 **${num(guild.memberCount)}** members${all.size ? ` (${num(all.size - bots)} people · ${num(bots)} bots in cache)` : ''}\n🆕 joined in the last 7 days · **${num(since(7))}**\n🗓️ joined in the last 30 days · **${num(since(30))}**${cov}`, 'member stats')] });
      }

      if (sub === 'roles') {
        if (guild.memberCount <= 2000 && guild.members.cache.size < guild.memberCount) await guild.members.fetch().catch(() => null);
        const roles = guild.roles.cache.filter((r) => r.id !== guild.id).sort((a, b) => b.members.size - a.members.size).first(15);
        return i.reply({ embeds: [embeds.base(roles.length ? roles.map((r) => `${r} ・ **${num(r.members.size)}**`).join('\n') : 'no roles yet', 'role counts')] });
      }

      if (sub === 'retention') {
        g.insights.retention = i.options.getInteger('days', true);
        insights.prune(guild.id); db.save();
        return i.reply({ embeds: [embeds.success(`i'll keep **${g.insights.retention}** days of statistics`)] });
      }

      const days = week(guild.id);
      if (sub === 'activity') {
        const msgs = days.map((d) => d.m), hours = Array(24).fill(0);
        for (const d of days) d.h.forEach((v, k) => { hours[k] += v; });
        const peak = hours.map((v, h) => [h, v]).sort((a, b) => b[1] - a[1]).slice(0, 3).filter(([, v]) => v > 0).map(([h]) => `${String(h).padStart(2, '0')}:00`);
        return i.reply({ embeds: [embeds.base(`\`${core.spark(msgs)}\`  last 7 days\n💬 **${num(sum(msgs))}** messages ・ ~${num(Math.round(sum(msgs) / 7))}/day\n🕒 busiest hours (UTC) ・ ${peak.join(' · ') || '—'}\n\n${days.map((d) => `-# ${d.key.slice(5)} ・ ${num(d.m)}`).join('\n')}\n\n-# ${note(g)}`, 'activity')] });
      }

      if (sub === 'growth') {
        const d14 = insights.range(guild.id, 14), joins = d14.map((d) => d.j), leaves = d14.map((d) => d.l);
        return i.reply({ embeds: [embeds.base(`📈 joins \`${core.spark(joins)}\` **${num(sum(joins))}**\n📉 leaves \`${core.spark(leaves)}\` **${num(sum(leaves))}**\n**net (14 days)** ・ ${sum(joins) - sum(leaves) >= 0 ? '+' : ''}${num(sum(joins) - sum(leaves))}\n**members now** ・ ${num(guild.memberCount)}\n-# ${note(g)}`, 'growth')] });
      }

      if (sub === 'channels') {
        const totals = {};
        for (const d of days) for (const [c, n] of Object.entries(d.c)) totals[c] = (totals[c] ?? 0) + n;
        const rows = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 10);
        return i.reply({ embeds: [embeds.base(rows.length ? rows.map(([c, n], k) => `**${k + 1}.** <#${c}> ・ ${num(n)}`).join('\n') + `\n-# last 7 days ・ ${note(g)}` : `no data yet\n-# ${note(g)}`, 'busiest channels')] });
      }

      const users = {};
      for (const d of days) for (const [u, n] of Object.entries(d.u)) users[u] = (users[u] ?? 0) + n;
      const active = Object.keys(users).length, total = sum(Object.values(users));
      const top = Object.entries(users).sort((a, b) => b[1] - a[1]).slice(0, 5);

      if (sub === 'engagement') {
        return i.reply({ embeds: [embeds.base(`👥 **${num(active)}** active members this week (${guild.memberCount ? Math.round((active / guild.memberCount) * 100) : 0}% of the server)\n💬 ~**${active ? (total / active).toFixed(1) : 0}** messages per active member\n\n**top chatters**\n${top.map(([u, n], k) => `${k + 1}. <@${u}> ・ ${num(n)}`).join('\n') || '—'}\n-# ${note(g)}`, 'engagement')] });
      }

      // dashboard
      const joins = sum(days.map((d) => d.j)), leaves = sum(days.map((d) => d.l));
      const topCh = Object.entries(days.reduce((acc, d) => { for (const [c, n] of Object.entries(d.c)) acc[c] = (acc[c] ?? 0) + n; return acc; }, {})).sort((a, b) => b[1] - a[1])[0];
      await i.reply({ embeds: [embeds.base(null, `📊 ${guild.name} ・ insights`).setThumbnail(guild.iconURL({ size: 256 })).addFields(
        { name: 'messages (7d)', value: `\`${core.spark(days.map((d) => d.m))}\` **${num(sum(days.map((d) => d.m)))}**`, inline: false },
        { name: 'members', value: num(guild.memberCount), inline: true },
        { name: 'joined / left', value: `+${num(joins)} / −${num(leaves)}`, inline: true },
        { name: 'active (7d)', value: num(active), inline: true },
        { name: 'busiest channel', value: topCh ? `<#${topCh[0]}> (${num(topCh[1])})` : '—', inline: true },
        { name: 'top chatter', value: top[0] ? `<@${top[0][0]}>` : '—', inline: true },
      ).setFooter({ text: note(g) })] });
    },
  },
];

module.exports = { category: 'insights', commands };
