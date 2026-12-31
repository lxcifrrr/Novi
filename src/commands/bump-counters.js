/** /bumpreminder + /counter — DISBOARD bump reminders and live channel-name counters.
 *  Staff only (Manage Guild). Settings live under the guild's config in data/db.json:
 *    g.bump     = { enabled, channel, nextAt, lastBy, lastChannel }
 *    g.counters = [ { type, channelId } ]
 *  Detection + timers live in ../lib/counters — this file only wires commands and
 *  re-exports its events (MessageCreate / GuildMemberAdd / GuildMemberRemove /
 *  ClientReady), which the loader picks up automatically. No index.js change needed.
 */
const { SlashCommandBuilder, ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const counters = require('../lib/counters');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const COUNTER_CHANNELS = [ChannelType.GuildVoice, ChannelType.GuildText];
const MAX_COUNTERS = 10;

const typeChoices = Object.entries(counters.COUNTER_TYPES)
  .map(([value, def]) => ({ name: def.label.toLowerCase(), value }));
const on = (b) => (b ? '`on`' : '`off`');
const mention = (id) => (id ? `<#${id}>` : '`not set`');
const ts = (ms) => Math.floor(ms / 1000);

const commands = [
  {
    shortcuts: { bump: 'status' },
    slash: false,
    data: new SlashCommandBuilder().setName('bumpreminder').setDescription('remind the server when it\'s time to bump again (DISBOARD)')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the bump reminder help page'))
      .addSubcommand((s) => s.setName('config').setDescription('where to send bump reminders (turns them on)')
        .addChannelOption((o) => o.setName('channel').setDescription('text channel for the reminders').addChannelTypes(...TEXT).setRequired(true)))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn bump reminders on or off'))
      .addSubcommand((s) => s.setName('status').setDescription('see the bump reminder setup and the next reminder')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'bumpreminder');
      const cfg = counters.bumpCfg(i.guild.id);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

      if (sub === 'config') {
        cfg.channel = i.options.getChannel('channel', true).id;
        cfg.enabled = true;
        db.save();
        return ok(`bump reminders are now **on** — i'll ping <#${cfg.channel}> about 2 hours after each successful bump`);
      }
      if (sub === 'toggle') {
        cfg.enabled = !cfg.enabled;
        db.save();
        return ok(cfg.enabled
          ? `bump reminders are now **on**${cfg.channel ? ` — reminders go to <#${cfg.channel}>` : ' — reminders go to the channel the bump happened in'}`
          : 'bump reminders are now **off**');
      }
      // status
      const next = cfg.nextAt
        ? (cfg.nextAt > Date.now() ? `next reminder <t:${ts(cfg.nextAt)}:R>` : 'a reminder is due — i\'ll send it within a minute')
        : 'no reminder armed — bump with `!d bump` and i\'ll set one';
      return i.reply({
        embeds: [embeds.base(
          [
            `status ・ ${on(cfg.enabled)}`,
            `channel ・ ${mention(cfg.channel)}`,
            cfg.lastBy ? `last bump by ・ <@${cfg.lastBy}>` : null,
            '',
            next,
            '-# i watch for DISBOARD\'s "Bump done!" message, then remind the server ~2 hours later',
            '-# set a channel with `/bumpreminder config` or i\'ll use the bump channel',
          ].filter(Boolean).join('\n'),
          '✦ bump reminder',
        )],
      });
    },
  },
  {
    shortcuts: { counters: 'list' },
    slash: false,
    data: new SlashCommandBuilder().setName('counter').setDescription('live counters in channel names, e.g. "Members: 123"')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the live counters help page'))
      .addSubcommand((s) => s.setName('add').setDescription('track a count in a channel name')
        .addStringOption((o) => o.setName('type').setDescription('what to count').addChoices(...typeChoices).setRequired(true))
        .addChannelOption((o) => o.setName('channel').setDescription('voice or text channel to rename').addChannelTypes(...COUNTER_CHANNELS).setRequired(true)))
      .addSubcommand((s) => s.setName('remove').setDescription('stop tracking a counter channel')
        .addChannelOption((o) => o.setName('channel').setDescription('the counter channel').addChannelTypes(...COUNTER_CHANNELS).setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('see all live counters in this server'))
      .addSubcommand((s) => s.setName('refresh').setDescription('update all counters right now')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'counter');
      const list = counters.counterCfg(i.guild.id);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

      if (sub === 'add') {
        const type = i.options.getString('type', true);
        const ch = i.options.getChannel('channel', true);
        if (!ch.manageable) return bad(`i can't rename <#${ch.id}> — give me the **Manage Channels** permission for it.`);
        const existing = list.find((c) => c.channelId === ch.id);
        if (existing) {
          existing.type = type;
        } else {
          if (list.length >= MAX_COUNTERS) return bad(`you can have up to ${MAX_COUNTERS} counters per server.`);
          list.push({ type, channelId: ch.id });
        }
        db.save();
        await counters.updateCountersForGuild(i.client, i.guild);
        const def = counters.COUNTER_TYPES[type];
        return ok(`<#${ch.id}> will now show **${def.label}** — it updates every 10 minutes and when members join or leave`);
      }

      if (sub === 'remove') {
        const ch = i.options.getChannel('channel', true);
        const at = list.findIndex((c) => c.channelId === ch.id);
        if (at < 0) return bad(`<#${ch.id}> isn't a counter channel.`);
        list.splice(at, 1);
        db.save();
        return ok(`stopped tracking <#${ch.id}> — the channel keeps its current name`);
      }

      if (sub === 'refresh') {
        await i.deferReply();
        const { updated, skipped } = await counters.updateCountersForGuild(i.client, i.guild);
        return i.editReply({ embeds: [embeds.success(`counters updated — **${updated}** renamed${skipped ? `, ${skipped} couldn't be updated (check my permissions)` : ''}`)] });
      }

      // list
      if (!list.length) {
        return i.reply({ embeds: [embeds.base('no counters yet — add one with `/counter add`\n-# e.g. `/counter add type: members channel: #members`', '✦ live counters')] });
      }
      const rows = list.map((c) => {
        const ch = i.guild.channels.cache.get(c.channelId);
        const def = counters.COUNTER_TYPES[c.type];
        return ch ? `**${def?.label ?? c.type}** ・ <#${c.channelId}>\n-# currently \`${ch.name}\`` : `**${def?.label ?? c.type}** ・ \`deleted channel\``;
      });
      return i.reply({
        embeds: [embeds.base(
          `${rows.join('\n')}\n-# updates every 10 minutes, plus shortly after joins and leaves\n-# the online counter needs the Server Members + Presence intents to be exact`,
          '✦ live counters',
        )],
      });
    },
  },
];

module.exports = { category: 'staff', commands, events: counters.events, register: counters.register };
