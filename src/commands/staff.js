const {
  SlashCommandBuilder, PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags, EmbedBuilder,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const { usageLines } = require('../lib/ctx');
const { fromXp } = require('../lib/levels');
const { colors, prefix } = require('../lib/theme');
const { rel, date } = require('../lib/ui');
const { openMenu } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const PAGES = {
  overview: ['🏠', 'overview', 'server snapshot'],
  cases: ['📋', 'recent cases', 'latest moderation actions'],
  setup: ['✅', 'setup check', "what's configured & what's missing"],
  commands: ['📖', 'staff commands', 'everything you can use'],
};
const NEEDED = ['ManageRoles', 'ManageChannels', 'KickMembers', 'BanMembers', 'ModerateMembers', 'ManageMessages', 'EmbedLinks', 'AttachFiles'];
const tick = (b) => (b ? '✧' : '✖');
const mention = (id) => (id ? `<#${id}>` : '`not set`');

// ---------- pages ----------
function overview(i) {
  const g = db.guild(i.guild.id);
  const warns = Object.values(g.warns).reduce((a, l) => a + l.length, 0);
  const tickets = i.guild.channels.cache.filter((c) => c.topic?.startsWith('ticket:')).size;
  const giveaways = g.giveaways.filter((x) => !x.ended).length;
  return embeds.base(null, `🏠 ${i.guild.name} ・ staff console`)
    .setThumbnail(i.guild.iconURL({ size: 256 }))
    .addFields(
      { name: 'members', value: `${i.guild.memberCount}`, inline: true },
      { name: 'channels', value: `${i.guild.channels.cache.size}`, inline: true },
      { name: 'roles', value: `${i.guild.roles.cache.size - 1}`, inline: true },
      { name: 'mod cases', value: `${g.cases}`, inline: true },
      { name: 'active warnings', value: `${warns}`, inline: true },
      { name: 'open tickets', value: `${tickets}`, inline: true },
      { name: 'live giveaways', value: `${giveaways}`, inline: true },
      { name: 'levels', value: g.levels.enabled ? '`on`' : '`off`', inline: true },
      { name: 'mod logs', value: mention(g.logChannel), inline: true },
    );
}

function cases(i) {
  const log = db.guild(i.guild.id).caselog.slice(-8).reverse();
  const body = log.length
    ? log.map((c) => `**#${c.id}** ${c.type} ・ <@${c.user}>\n-# by <@${c.mod}> ・ ${rel(c.at)} ・ ${String(c.reason).slice(0, 80)}`).join('\n\n')
    : 'no moderation actions yet — a quiet server ♡';
  return embeds.base(body, '📋 recent cases');
}

function setup(i) {
  const g = db.guild(i.guild.id);
  const missing = i.guild.members.me.permissions.missing(NEEDED);
  const rows = [
    [!!g.logChannel, 'mod-log channel', `/config logs channel`],
    [g.welcome.enabled && !!g.welcome.channel, 'welcome messages', `/config welcome channel`],
    [g.goodbye.enabled && !!g.goodbye.channel, 'goodbye messages', `/config goodbye channel`],
    [g.autoroles.length > 0, 'autoroles', `/config autorole add`],
    [!!g.starboard.channel, 'starboard', `/config starboard channel`],
    [!!g.tickets.supportRole && !!g.tickets.logChannel, 'tickets (support role + log)', `/ticket panel`],
  ];
  const lines = rows.map(([ok, label, fix]) => `${tick(ok)} **${label}**${ok ? '' : `\n-# fix: \`${fix}\``}`);
  lines.push(`${tick(!missing.length)} **my permissions**${missing.length ? `\n-# missing: ${missing.map((m) => m.replace(/([a-z])([A-Z])/g, '$1 $2')).join(', ')}` : ''}`);
  const done = rows.filter((r) => r[0]).length + (missing.length ? 0 : 1);
  return embeds.base(lines.join('\n'), `✅ setup check ・ ${done}/${rows.length + 1}`);
}

function staffCommands(i, client) {
  const list = [...client.commands.values()].filter((c) => c.category === 'staff' && access.canUse(c, i.member, i.user));
  const body = list.map((c) => `**/${c.data.name}** ・ ${c.json.description}\n-# ${usageLines(c.json).slice(0, 2).join('  ·  ')}`).join('\n');
  return embeds.base(body || 'nothing available with your permissions.', '📖 staff commands');
}

// ---------- member lookup (modal) ----------
async function lookupEmbed(guild, id) {
  const g = db.guild(guild.id);
  const user = await guild.client.users.fetch(id).catch(() => null);
  if (!user) return embeds.error("i couldn't find that user — check the id.");
  const member = await guild.members.fetch(id).catch(() => null);
  const warns = g.warns[id] ?? [];
  const theirCases = g.caselog.filter((c) => c.user === id).slice(-5).reverse();
  const xp = g.xp[id];
  const eco = g.economy[id];
  const e = new EmbedBuilder().setColor(colors.main)
    .setAuthor({ name: user.username, iconURL: user.displayAvatarURL() })
    .setThumbnail(user.displayAvatarURL({ size: 256 }))
    .setDescription(`${user} ・ \`${user.id}\`${member ? '' : '\n-# not currently in this server'}`)
    .addFields(
      { name: 'account created', value: date(user.createdAt), inline: true },
      ...(member ? [{ name: 'joined', value: date(member.joinedAt), inline: true }] : []),
      { name: 'warnings', value: `${warns.length}`, inline: true },
      { name: 'level', value: xp ? `${fromXp(xp.xp).level} (${xp.xp} xp)` : 'none', inline: true },
      { name: 'net worth', value: eco ? `✦ ${eco.wallet + eco.bank}` : 'none', inline: true },
    );
  if (warns.length) e.addFields({ name: 'recent warnings', value: warns.slice(-3).reverse().map((w) => `• ${String(w.reason).slice(0, 80)} ・ ${rel(w.at)}`).join('\n') });
  if (theirCases.length) e.addFields({ name: 'recent cases', value: theirCases.map((c) => `• #${c.id} ${c.type} ・ ${rel(c.at)}`).join('\n') });
  return e;
}

const commands = [
  {
    data: new SlashCommandBuilder().setName('staff-menu').setDescription('every staff command, organised')
      .setDefaultMemberPermissions(P.ManageMessages),
    async execute(i, client) { return openMenu(i, client, 'staff'); },
  },
  {
    data: new SlashCommandBuilder().setName('staff-console').setDescription('the staff control panel')
      .setDefaultMemberPermissions(P.ManageMessages),
    async execute(i, client) {
      let page = 'overview';
      const render = () => ({
        embeds: [({ overview, cases, setup, commands: (x) => staffCommands(x, client) })[page](i)],
        components: [
          new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder().setCustomId('sc:page').setPlaceholder('choose a page')
              .addOptions(Object.entries(PAGES).map(([value, [emoji, label, description]]) => ({ value, emoji, label, description, default: value === page }))),
          ),
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('sc:refresh').setLabel('refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('sc:lookup').setLabel('look up member').setEmoji('🔎').setStyle(ButtonStyle.Primary),
          ),
        ],
      });

      await i.reply(render());
      const msg = await i.fetchReply();
      const collector = msg.createMessageComponentCollector({ time: 5 * 60_000 });

      collector.on('collect', async (x) => {
        if (x.user.id !== i.user.id) return x.reply({ embeds: [embeds.warn('open your own with `/staff-console`~')], flags: eph });
        if (x.isStringSelectMenu()) { page = x.values[0]; return x.update(render()); }
        if (x.customId === 'sc:refresh') return x.update(render());
        if (x.customId === 'sc:lookup') {
          const modal = new ModalBuilder().setCustomId(`sc:modal:${x.id}`).setTitle('look up a member').addComponents(
            new ActionRowBuilder().addComponents(
              new TextInputBuilder().setCustomId('uid').setLabel('user id or @mention').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(40),
            ),
          );
          await x.showModal(modal);
          const sub = await x.awaitModalSubmit({ time: 90_000, filter: (m) => m.customId === `sc:modal:${x.id}` && m.user.id === x.user.id }).catch(() => null);
          if (!sub) return;
          const id = sub.fields.getTextInputValue('uid').match(/\d{15,25}/)?.[0];
          if (!id) return sub.reply({ embeds: [embeds.error("that doesn't look like a user id.")], flags: eph });
          await sub.reply({ embeds: [await lookupEmbed(i.guild, id)], flags: eph });
        }
      });
      collector.on('end', () => i.editReply({ components: [] }).catch(() => {}));
    },
  },
];

module.exports = { category: 'staff', commands };
