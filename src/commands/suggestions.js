/** /suggest (members) · /suggestion (staff review) — voting buttons, statuses, duplicate protection */
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const core = require('../lib/core');
const { colors } = require('../lib/theme');
const { rel } = require('../lib/ui');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const STATUS = {
  pending: ['⏳', 'pending', colors.lilac], approved: ['✅', 'approved', colors.mint], denied: ['❌', 'denied', colors.red],
  considering: ['🤔', 'being considered', colors.butter], implemented: ['🚀', 'implemented', colors.sky],
};
const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function view(it) {
  const [emoji, label, color] = STATUS[it.status];
  const e = embeds.make(color, it.text, `💡 suggestion #${it.id}`)
    .addFields({ name: 'status', value: `${emoji} ${label}`, inline: true }, { name: 'votes', value: `▲ **${it.up.length}**  ▼ **${it.down.length}**`, inline: true })
    .setFooter({ text: `suggested by ${it.name}` }).setTimestamp(it.at);
  if (it.response) e.addFields({ name: `response${it.by ? ` from ${it.by}` : ''}`, value: it.response.slice(0, 1000) });
  return e;
}
const buttons = (it) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`sg:up:${it.id}`).setEmoji('▲').setLabel(String(it.up.length)).setStyle(ButtonStyle.Success).setDisabled(it.status !== 'pending' && it.status !== 'considering'),
  new ButtonBuilder().setCustomId(`sg:down:${it.id}`).setEmoji('▼').setLabel(String(it.down.length)).setStyle(ButtonStyle.Danger).setDisabled(it.status !== 'pending' && it.status !== 'considering'),
);

const commands = [
  {
    defaultSub: 'new',
    data: new SlashCommandBuilder().setName('suggest').setDescription('share an idea with the server')
      .addSubcommand((s) => s.setName('new').setDescription('post a suggestion').addStringOption((o) => o.setName('text').setDescription('your suggestion').setRequired(true).setMinLength(10).setMaxLength(1000)))
      .addSubcommand((s) => s.setName('status').setDescription('check a suggestion').addIntegerOption((o) => o.setName('id').setDescription('suggestion number').setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('recent suggestions').addStringOption((o) => o.setName('status').setDescription('filter').addChoices(...Object.keys(STATUS).map((k) => ({ name: k, value: k })))))
      .addSubcommand((s) => s.setName('help').setDescription('show the suggestions help page')),
    async execute(i, client) {
      const sub = i.options.getSubcommand(), g = db.guild(i.guild.id), s = g.suggestions;
      if (sub === 'help') return openCmdHelp(i, client, 'suggest');

      if (sub === 'status') {
        const it = s.items[i.options.getInteger('id', true)];
        if (!it) return i.reply({ embeds: [embeds.error("i can't find that suggestion.")], flags: eph });
        return i.reply({ embeds: [view(it)] });
      }
      if (sub === 'list') {
        const f = i.options.getString('status'), rows = Object.values(s.items).filter((x) => !f || x.status === f).slice(-10).reverse();
        return i.reply({ embeds: [embeds.base(rows.length ? rows.map((x) => `${STATUS[x.status][0]} **#${x.id}** ・ ${x.text.slice(0, 60)}\n-# ▲${x.up.length} ▼${x.down.length} ・ ${rel(x.at)}`).join('\n') : 'no suggestions yet ♡', '💡 suggestions')] });
      }

      if (!s.channel) return i.reply({ embeds: [embeds.error("suggestions aren't set up — ask staff to run `/suggestion config`.")], flags: eph });
      const text = i.options.getString('text', true).trim(), n = norm(text);
      const dup = Object.values(s.items).find((x) => (x.status === 'pending' || x.status === 'considering') && norm(x.text) === n);
      if (dup) return i.reply({ embeds: [embeds.warn(`that's already suggested — see **#${dup.id}** and vote on it instead!`)], flags: eph });
      if (Object.values(s.items).filter((x) => x.user === i.user.id && x.status === 'pending').length >= 3) return i.reply({ embeds: [embeds.warn('you already have 3 open suggestions — wait for a response first.')], flags: eph });
      const ch = await i.guild.channels.fetch(s.channel).catch(() => null);
      if (!ch?.send) return i.reply({ embeds: [embeds.error("i can't reach the suggestions channel.")], flags: eph });

      const it = { id: s.next++, user: i.user.id, name: i.member?.displayName ?? i.user.username, text, up: [], down: [], status: 'pending', response: null, by: null, at: Date.now() };
      const msg = await ch.send({ embeds: [view(it)], components: [buttons(it)], allowedMentions: { parse: [] } }).catch(() => null);
      if (!msg) return i.reply({ embeds: [embeds.error("i couldn't post it — check my permissions in that channel.")], flags: eph });
      it.mid = msg.id; it.cid = ch.id; s.items[it.id] = it;
      const ids = Object.keys(s.items); if (ids.length > 300) delete s.items[ids[0]];
      db.save();
      core.bump(i.guild.id, i.user.id, 'suggestions');
      await i.reply({ embeds: [embeds.success(`your suggestion is live as **#${it.id}** in ${ch} ♡`)], flags: eph });
    },
  },

  {
    category: 'staff', section: 'suggestions',
    data: new SlashCommandBuilder().setName('suggestion').setDescription('staff: set up and review suggestions')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('config').setDescription('where suggestions are posted')
        .addChannelOption((o) => o.setName('channel').setDescription('the suggestions channel').addChannelTypes(ChannelType.GuildText))
        .addBooleanOption((o) => o.setName('dm').setDescription('DM authors when a decision is made')))
      .addSubcommand((s) => s.setName('review').setDescription('approve, deny or comment on a suggestion')
        .addIntegerOption((o) => o.setName('id').setDescription('suggestion number').setMinValue(1).setRequired(true))
        .addStringOption((o) => o.setName('status').setDescription('the decision').setRequired(true).addChoices(...Object.keys(STATUS).filter((k) => k !== 'pending').map((k) => ({ name: k, value: k }))))
        .addStringOption((o) => o.setName('response').setDescription('a note for the author').setMaxLength(500)))
      .addSubcommand((s) => s.setName('delete').setDescription('remove a suggestion').addIntegerOption((o) => o.setName('id').setDescription('suggestion number').setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the suggestion setup help page')),
    async execute(i, client) {
      const sub = i.options.getSubcommand(), s = db.guild(i.guild.id).suggestions;
      if (sub === 'help') return openCmdHelp(i, client, 'suggestion');
      if (sub === 'config') {
        const ch = i.options.getChannel('channel'), dm = i.options.getBoolean('dm');
        if (ch) s.channel = ch.id; if (dm !== null) s.dm = dm; db.save();
        return i.reply({ embeds: [embeds.success(`suggestions → ${s.channel ? `<#${s.channel}>` : '`not set`'} ・ dm authors: ${s.dm ? 'on' : 'off'}`)] });
      }
      const it = s.items[i.options.getInteger('id', true)];
      if (!it) return i.reply({ embeds: [embeds.error("i can't find that suggestion.")], flags: eph });
      const ch = await i.guild.channels.fetch(it.cid).catch(() => null), msg = ch ? await ch.messages.fetch(it.mid).catch(() => null) : null;
      if (sub === 'delete') { await msg?.delete().catch(() => {}); delete s.items[it.id]; db.save(); return i.reply({ embeds: [embeds.success(`suggestion #${it.id} removed`)] }); }
      it.status = i.options.getString('status', true); it.response = i.options.getString('response') ?? it.response; it.by = i.member.displayName; db.save();
      await msg?.edit({ embeds: [view(it)], components: [buttons(it)] }).catch(() => {});
      if (s.dm) (await i.client.users.fetch(it.user).catch(() => null))?.send({ embeds: [embeds.make(STATUS[it.status][2], `your suggestion in **${i.guild.name}** was marked **${STATUS[it.status][1]}**.\n> ${it.text.slice(0, 200)}${it.response ? `\n\n${it.response}` : ''}`, `💡 suggestion #${it.id}`)] }).catch(() => {});
      await i.reply({ embeds: [embeds.success(`suggestion #${it.id} → **${STATUS[it.status][1]}**`)], flags: eph });
    },
  },
];

const vote = (dir) => async (i) => {
  const id = Number(i.customId.split(':')[2]), it = db.guild(i.guild.id).suggestions.items[id];
  if (!it) return i.reply({ embeds: [embeds.error('that suggestion no longer exists.')], flags: eph });
  if (it.status !== 'pending' && it.status !== 'considering') return i.reply({ embeds: [embeds.info('voting is closed on this one.')], flags: eph });
  const mine = dir === 'up' ? it.up : it.down, other = dir === 'up' ? it.down : it.up;
  const at = mine.indexOf(i.user.id);
  if (at >= 0) mine.splice(at, 1); else { mine.push(i.user.id); const o = other.indexOf(i.user.id); if (o >= 0) other.splice(o, 1); }
  db.save();
  await i.update({ embeds: [view(it)], components: [buttons(it)] });
};

module.exports = {
  category: 'community', commands,
  buttons: { 'sg:up': vote('up'), 'sg:down': vote('down') },
};
