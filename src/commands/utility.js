const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ChannelType, MessageFlags, version,
} = require('discord.js');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const { openMenu, renderDetail, openDevHelp, openCmdHelp, CMD_HELP } = require('../lib/menu');
const { colors, footer, tagline } = require('../lib/theme');
const { rel, date } = require('../lib/ui');

const commands = [
  {
    data: new SlashCommandBuilder().setName('help').setDescription('see everything i can do ♡')
      .addStringOption((o) => o.setName('command').setDescription('get usage for one command').setMaxLength(40))
      .addStringOption((o) => o.setName('category').setDescription('jump to a category, e.g. economy, ai, social').setMaxLength(20)),
    async execute(i, client) {
      const wanted = i.options.getString('command')?.toLowerCase().replace(/^[/]|^n!/, '').trim();
      if (wanted) {
        const cmd = client.commands.get(wanted) ?? client.aliases.get(wanted);
        if (!cmd || !access.canUse(cmd, i.member, i.user)) {
          return i.reply({ embeds: [embeds.error(`i don't know a command called \`${wanted}\` — try \`/help\``)], flags: MessageFlags.Ephemeral });
        }
        // /dev has 23 subcommands — its detail page was just a giant usage
        // code block, so it gets the clean grouped (paginated) dev help page instead
        if (cmd.data.name === 'dev') return openDevHelp(i, client);
        // first-batch commands with clean paginated help pages — same idea
        if (CMD_HELP[cmd.data.name]) return openCmdHelp(i, client, cmd.data.name);
        return i.reply({ embeds: [renderDetail(cmd)] });
      }
      const cat = i.options.getString('category')?.toLowerCase().trim();
      if (cat) {
        const { menus } = require('../lib/theme');
        const scope = ['staff', 'dev'].includes(cat) ? cat : 'public';
        if (scope !== 'public') return openMenu(i, client, scope);
        const hit = Object.keys(menus.public.sections).find((k) => k === cat || menus.public.sections[k][1] === cat);
        if (!hit) return i.reply({ embeds: [embeds.error(`i don't have a category called \`${cat}\` — try: ${Object.keys(menus.public.sections).join(', ')}`)], flags: MessageFlags.Ephemeral });
        return openMenu(i, client, 'public', hit);
      }
      return openMenu(i, client, 'public');
    },
  },

  {
    data: new SlashCommandBuilder().setName('ping').setDescription('check how fast i am'),
    async execute(i, client) {
      await i.reply({ embeds: [embeds.base('pinging…')] });
      const sent = await i.fetchReply();
      await i.editReply({
        embeds: [
          embeds.base(null, '🏓 pong!').addFields(
            { name: 'roundtrip', value: `\`${sent.createdTimestamp - i.createdTimestamp}ms\``, inline: true },
            { name: 'websocket', value: `\`${Math.round(client.ws.ping)}ms\``, inline: true },
          ),
        ],
      });
    },
  },

  {
    data: new SlashCommandBuilder()
      .setName('avatar').setDescription("show someone's avatar")
      .addUserOption((o) => o.setName('user').setDescription('who? (defaults to you)')),
    async execute(i) {
      const user = i.options.getUser('user') ?? i.user;
      const url = (ext) => user.displayAvatarURL({ extension: ext, size: 2048 });
      const row = new ActionRowBuilder().addComponents(
        ...['png', 'jpg', 'webp'].map((x) => new ButtonBuilder().setLabel(x).setStyle(ButtonStyle.Link).setURL(url(x))),
      );
      await i.reply({
        embeds: [embeds.base(null, `✦ ${user.username}'s avatar`).setImage(user.displayAvatarURL({ size: 1024 }))],
        components: [row],
      });
    },
  },

  {
    data: new SlashCommandBuilder().setName('banner').setDescription("show someone's profile banner")
      .addUserOption((o) => o.setName('user').setDescription('who? (defaults to you)')),
    async execute(i) {
      const user = await (i.options.getUser('user') ?? i.user).fetch(true).catch(() => null);
      const url = user?.bannerURL({ size: 1024 });
      if (!url) return i.reply({ embeds: [embeds.info(`${user?.username ?? 'that user'} doesn't have a banner.`)] });
      await i.reply({ embeds: [embeds.base(null, `${user.username}'s banner`).setImage(url)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('roleinfo').setDescription('learn about a role')
      .addRoleOption((o) => o.setName('role').setDescription('which role?').setRequired(true)),
    async execute(i) {
      const r = i.options.getRole('role', true);
      await i.reply({ embeds: [embeds.make(r.color || colors.main, null, `@${r.name}`).addFields(
        { name: 'members', value: `${r.members?.size ?? '—'}`, inline: true },
        { name: 'color', value: r.hexColor, inline: true },
        { name: 'position', value: `${r.position}`, inline: true },
        { name: 'created', value: rel(r.createdAt), inline: true },
        { name: 'mentionable', value: r.mentionable ? 'yes' : 'no', inline: true },
        { name: 'shown separately', value: r.hoist ? 'yes' : 'no', inline: true },
      ).setFooter({ text: `id ${r.id}` })] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('serverinfo').setDescription('learn about this server'),
    async execute(i) {
      const g = i.guild;
      const owner = await g.fetchOwner().catch(() => null);
      const ch = g.channels.cache;
      const count = (...t) => ch.filter((c) => t.includes(c.type)).size;
      const e = embeds.base(g.description ?? null, `✦ ${g.name}`)
        .setThumbnail(g.iconURL({ size: 256 }))
        .addFields(
          { name: 'owner', value: owner ? `${owner.user}` : 'unknown', inline: true },
          { name: 'created', value: rel(g.createdAt), inline: true },
          { name: 'members', value: `${g.memberCount}`, inline: true },
          {
            name: 'channels',
            value: `💬 ${count(ChannelType.GuildText, ChannelType.GuildAnnouncement)}  🔊 ${count(ChannelType.GuildVoice, ChannelType.GuildStageVoice)}  📁 ${count(ChannelType.GuildCategory)}`,
            inline: true,
          },
          { name: 'roles', value: `${g.roles.cache.size - 1}`, inline: true },
          { name: 'boosts', value: `${g.premiumSubscriptionCount ?? 0} (tier ${g.premiumTier})`, inline: true },
        );
      if (g.bannerURL()) e.setImage(g.bannerURL({ size: 1024 }));
      await i.reply({ embeds: [e] });
    },
  },

  {
    data: new SlashCommandBuilder().setName('about').setDescription('a little about me'),
    async execute(i, client) {
      // relative "x ago" string, so it can sit in an inline-code pill like Spite's
      const ago = (d) => {
        const s = Math.max(1, Math.floor((Date.now() - new Date(d).getTime()) / 1000));
        const units = [[31536000, 'year'], [2592000, 'month'], [86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
        for (const [len, name] of units) {
          const n = Math.floor(s / len);
          if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
        }
        return 'just now';
      };
      const num = (n) => n.toLocaleString('en-US');
      // developer = the bot owner (OWNER_ID, else the first dev id) — Kian
      const ownerId = process.env.OWNER_ID || access.devIds()[0];
      const owner = ownerId ? await client.users.fetch(ownerId).catch(() => null) : null;
      const dev = owner ? owner.username : (ownerId ? `<@${ownerId}>` : 'kian');
      const users = client.guilds.cache.reduce((n, g) => n + (g.memberCount ?? 0), 0);
      const shards = client.shard?.count ?? 1;
      const desc = [
        "hey! i'm novi, your all-in-one server companion, here to help ♡",
        '',
        `Developed and maintained by ${dev}`,
        `Utilizing \`${num(client.commands.size)}\` commands across \`${shards}\` shard${shards === 1 ? '' : 's'}`,
        '────────────────────',
        '**Bot**',
        `**Users:** \`${num(users)}\``,
        `**Servers:** \`${num(client.guilds.cache.size)}\``,
        `**Created:** \`${ago(client.user.createdAt)}\``,
        '',
        '**System**',
        `**Latency:** \`${Math.round(client.ws.ping)}ms\``,
        `**Launched:** \`${ago(Date.now() - (client.uptime ?? 0))}\``,
      ].join('\n');
      await i.reply({
        embeds: [
          embeds.base(desc, 'novi')
            .setThumbnail(client.user.displayAvatarURL({ size: 128 }))
            .setFooter({ text: `built with discord.js (v${version}) • Node ${process.version}` }),
        ],
      });
    },
  },
];

module.exports = { category: 'utilities', commands };
