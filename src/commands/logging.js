/** /logs — event logging setup (staff only). event listeners live in lib/logging.js
 * and are wired by the loader through the `events` export below — no index.js change needed.
 * settings: guild config `eventlogs` in data/db.json (lazy, via lib/logging.js cfg()). */
const { SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, MessageFlags, EmbedBuilder } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const logging = require('../lib/logging');
const { openCmdHelp } = require('../lib/menu');

const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const eventChoices = logging.EVENTS.map(([value, name]) => ({ name, value }));
const allChoices = [{ name: 'all events', value: 'all' }, ...eventChoices];

const onOff = (b) => (b ? '`on`' : '`off`');
const mention = (id) => (id ? `<#${id}>` : '`not set`');
const ok = (i, m) => i.reply({ embeds: [embeds.success(m)] });
const bad = (i, m) => i.reply({ embeds: [embeds.error(m)], flags: MessageFlags.Ephemeral });

function listEmbed(guild) {
  const el = logging.cfg(guild.id);
  const modlog = db.guild(guild.id).logChannel;
  const dest = el.webhook ? 'webhook ✓' : el.channel ? mention(el.channel) : modlog ? `${mention(modlog)} (mod log)` : '`not set`';
  const rows = logging.EVENTS.map(([k, label]) => `${el.enabled[k] ? '🟢' : '🔴'} **${k}** — ${label}`).join('\n');
  const ignored = [
    ...(el.ignoreChannels ?? []).map((id) => `<#${id}>`),
    ...(el.ignoreUsers ?? []).map((id) => `<@${id}>`),
  ];
  return new EmbedBuilder().setColor(colors.main).setTitle('📋 event logs')
    .setDescription(`-# destination ・ ${dest}\n-# set one with \`/logs setup\` — events stay silent until a destination exists`)
    .addFields(
      { name: 'events', value: rows },
      { name: 'ignored', value: ignored.length ? ignored.join(' ') : '`none` — add with `/logs ignore add`' },
    );
}

const commands = [
  {
    slash: false,
    data: new SlashCommandBuilder().setName('logs').setDescription('set up event logging for this server')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the event logs help page'))
      .addSubcommand((s) => s.setName('setup').setDescription('set where event logs go')
        .addChannelOption((o) => o.setName('channel').setDescription('log channel').addChannelTypes(...TEXT))
        .addStringOption((o) => o.setName('webhook').setDescription('or a webhook url instead of a channel').setMaxLength(300)))
      .addSubcommand((s) => s.setName('enable').setDescription('turn an event log on')
        .addStringOption((o) => o.setName('event').setDescription('which event').setRequired(true).addChoices(...allChoices)))
      .addSubcommand((s) => s.setName('disable').setDescription('turn an event log off')
        .addStringOption((o) => o.setName('event').setDescription('which event').setRequired(true).addChoices(...allChoices)))
      .addSubcommand((s) => s.setName('list').setDescription('see the current event log setup'))
      .addSubcommand((s) => s.setName('test').setDescription('send a test log to check the destination works'))
      .addSubcommandGroup((g) => g.setName('ignore').setDescription('skip logging for a channel or user')
        .addSubcommand((s) => s.setName('add').setDescription('ignore a channel or user')
          .addChannelOption((o) => o.setName('channel').setDescription('channel to ignore').addChannelTypes(...TEXT))
          .addUserOption((o) => o.setName('user').setDescription('user to ignore')))
        .addSubcommand((s) => s.setName('remove').setDescription('stop ignoring a channel or user')
          .addChannelOption((o) => o.setName('channel').setDescription('channel to stop ignoring').addChannelTypes(...TEXT))
          .addUserOption((o) => o.setName('user').setDescription('user to stop ignoring')))
        .addSubcommand((s) => s.setName('list').setDescription('see what is ignored'))),
    section: 'setup',

    async execute(i, client) {
      const group = i.options.getSubcommandGroup(false);
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'logs');
      const g = db.guild(i.guild.id);
      const el = logging.cfg(i.guild.id);

      if (sub === 'list' && !group) return i.reply({ embeds: [listEmbed(i.guild)] });

      if (sub === 'setup') {
        const channel = i.options.getChannel('channel');
        const webhook = i.options.getString('webhook')?.trim();
        if (!channel && !webhook) return bad(i, 'give me a `#channel` or a `webhook` url — `/logs setup channel:#logs`');
        if (webhook && !/^https:\/\/(ptb\.|canary\.)?discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) {
          return bad(i, "that doesn't look like a discord webhook url — copy it from channel settings → integrations → webhooks.");
        }
        if (channel) { el.channel = channel.id; el.webhook = null; }
        if (webhook) { el.webhook = webhook; el.channel = null; }
        db.save();
        await i.reply({ embeds: [embeds.success(`event logs will go to ${channel ? `<#${channel.id}>` : 'that webhook'}\n-# events currently on: ${logging.EVENT_KEYS.filter((k) => el.enabled[k]).join(', ') || 'none'}`)] });
        // confirm the destination actually works
        const sent = await logging.send(i.guild, new EmbedBuilder().setColor(colors.main)
          .setTitle('📋 event logs are on').setDescription(`-# hi! i'll log server events here — see what's on with \`/logs list\``).setTimestamp());
        if (!sent) return i.followUp({ embeds: [embeds.warn("i couldn't post in that destination — check i can see it and send messages there.")], flags: MessageFlags.Ephemeral });
        return;
      }

      if (sub === 'enable' || sub === 'disable') {
        const ev = i.options.getString('event', true);
        const keys = ev === 'all' ? logging.EVENT_KEYS : [ev];
        for (const k of keys) el.enabled[k] = sub === 'enable';
        db.save();
        const dest = el.channel || el.webhook || g.logChannel;
        return ok(i, `${ev === 'all' ? 'all event logs' : `**${ev}** logs`} are now **${sub === 'enable' ? 'on' : 'off'}**${dest ? '' : '\n-# no destination set yet — run `/logs setup` first'}`);
      }

      if (sub === 'test') {
        if (!el.channel && !el.webhook && !g.logChannel) return bad(i, 'no destination set yet — run `/logs setup channel:#logs` first.');
        const sent = await logging.send(i.guild, new EmbedBuilder().setColor(colors.main)
          .setTitle('🧪 test log').setDescription(`-# if you can see this, event logging works! sent by ${i.user}`).setTimestamp());
        if (!sent) return bad(i, "i couldn't post to the log destination — check i can see it and send messages there.");
        return ok(i, 'test log sent ✓');
      }

      if (group === 'ignore') {
        if (sub === 'list') {
          const rows = [
            ...(el.ignoreChannels ?? []).map((id) => `• channel <#${id}>`),
            ...(el.ignoreUsers ?? []).map((id) => `• user <@${id}>`),
          ];
          return i.reply({ embeds: [embeds.base(rows.length ? rows.join('\n') : 'nothing ignored yet — `/logs ignore add` to skip a channel or user', '🙈 ignored')] });
        }
        const channel = i.options.getChannel('channel');
        const user = i.options.getUser('user');
        if (!channel && !user) return bad(i, 'pick a `channel` or a `user` to ignore.');
        const list = channel ? el.ignoreChannels : el.ignoreUsers;
        const id = channel?.id ?? user.id;
        const label = channel ? `<#${id}>` : `${user}`;
        if (sub === 'add') {
          if (list.includes(id)) return bad(i, `${label} is already ignored.`);
          list.push(id);
          db.save();
          return ok(i, `i'll skip logging ${label}`);
        }
        const n = list.length;
        const next = list.filter((x) => x !== id);
        if (channel) el.ignoreChannels = next; else el.ignoreUsers = next;
        db.save();
        if (next.length === n) return bad(i, `${label} wasn't ignored.`);
        return ok(i, `i'll log ${label} again`);
      }
    },
  },
];

module.exports = { category: 'staff', commands, events: logging.handlers };
