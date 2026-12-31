const {
  SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, EmbedBuilder, Events, MessageFlags,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const { parseDuration } = require('../lib/time');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');

const eph = MessageFlags.Ephemeral;
const unix = (ms) => Math.floor(ms / 1000);

const row = (disabled = false) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('giveaway:enter').setLabel('enter').setEmoji('🎉').setStyle(ButtonStyle.Primary).setDisabled(disabled),
  );

const liveEmbed = (gw) =>
  new EmbedBuilder().setColor(colors.peach).setTitle(`🎉 ${gw.prize}`)
    .setDescription(`press the button to enter ♡\n\n**ends** ・ <t:${unix(gw.endsAt)}:R>\n**hosted by** ・ <@${gw.host}>\n**winners** ・ ${gw.winners}`)
    .setFooter({ text: `${gw.entries.length} entered` });

function draw(pool, n) {
  const p = [...pool], out = [];
  while (out.length < n && p.length) out.push(p.splice(Math.floor(Math.random() * p.length), 1)[0]);
  return out;
}

async function endGiveaway(guild, gw) {
  gw.ended = true;
  gw.winnerIds = draw(gw.entries, gw.winners);
  db.save();

  const ch = await guild.channels.fetch(gw.channelId).catch(() => null);
  if (!ch) return gw.winnerIds;
  const msg = await ch.messages.fetch(gw.id).catch(() => null);
  const mentions = gw.winnerIds.map((w) => `<@${w}>`).join(', ');

  await msg?.edit({
    embeds: [new EmbedBuilder().setColor(colors.lilac).setTitle(`🎉 ${gw.prize}`)
      .setDescription(`**winner${gw.winnerIds.length === 1 ? '' : 's'}** ・ ${mentions || 'nobody entered 🥀'}\n**hosted by** ・ <@${gw.host}>`)
      .setFooter({ text: `ended ・ ${gw.entries.length} entered` })],
    components: [row(true)],
  }).catch(() => {});

  ch.send({
    content: mentions ? `congratulations ${mentions}! you won **${gw.prize}** ♡` : `nobody entered the giveaway for **${gw.prize}** 🥀`,
    allowedMentions: { users: gw.winnerIds },
    reply: msg ? { messageReference: msg.id, failIfNotFound: false } : undefined,
  }).catch(() => {});
  return gw.winnerIds;
}

const find = (i, id) => db.guild(i.guild.id).giveaways.find((x) => x.id === id);
const idOpt = (o) => o.setName('message_id').setDescription('the giveaway message id').setRequired(true);

const commands = [
  {
    data: new SlashCommandBuilder().setName('giveaway').setDescription('host giveaways')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('start').setDescription('start a giveaway')
        .addStringOption((o) => o.setName('prize').setDescription('what are they winning?').setMaxLength(100).setRequired(true))
        .addStringOption((o) => o.setName('duration').setDescription('e.g. 30m, 2h, 1d').setRequired(true))
        .addIntegerOption((o) => o.setName('winners').setDescription('how many winners (default 1)').setMinValue(1).setMaxValue(20))
        .addChannelOption((o) => o.setName('channel').setDescription('where to host it (default: here)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
      .addSubcommand((s) => s.setName('end').setDescription('end a giveaway now').addStringOption(idOpt))
      .addSubcommand((s) => s.setName('reroll').setDescription('pick a new winner').addStringOption(idOpt))
      .addSubcommand((s) => s.setName('list').setDescription('active giveaways'))
      .addSubcommand((s) => s.setName('help').setDescription('show the giveaways help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'giveaway');
      const g = db.guild(i.guild.id);

      if (sub === 'start') {
        const ms = parseDuration(i.options.getString('duration', true));
        if (!ms || ms < 10_000) return i.reply({ embeds: [embeds.error('use a duration like `30m`, `2h` or `1d` (at least 10 seconds).')], flags: eph });
        const channel = i.options.getChannel('channel') ?? i.channel;
        const gw = {
          id: null, channelId: channel.id, prize: i.options.getString('prize', true),
          endsAt: Date.now() + ms, winners: i.options.getInteger('winners') ?? 1,
          host: i.user.id, entries: [], ended: false, winnerIds: [],
        };
        let msg;
        try { msg = await channel.send({ embeds: [liveEmbed(gw)], components: [row()] }); }
        catch { return i.reply({ embeds: [embeds.error("i can't send messages in that channel.")], flags: eph }); }
        gw.id = msg.id;
        g.giveaways.push(gw);
        db.save();
        return i.reply({ embeds: [embeds.success(`giveaway started in ${channel} ・ [jump](${msg.url})`)], flags: eph });
      }

      if (sub === 'list') {
        const live = g.giveaways.filter((x) => !x.ended);
        return i.reply({
          embeds: [embeds.base(
            live.length ? live.map((x) => `🎉 **${x.prize}** ・ <#${x.channelId}>\n-# ends <t:${unix(x.endsAt)}:R> ・ ${x.entries.length} entered ・ \`${x.id}\``).join('\n\n') : 'no active giveaways right now~',
            '🎉 active giveaways',
          )],
        });
      }

      const gw = find(i, i.options.getString('message_id', true).trim());
      if (!gw) return i.reply({ embeds: [embeds.error("i can't find a giveaway with that message id.")], flags: eph });

      if (sub === 'end') {
        if (gw.ended) return i.reply({ embeds: [embeds.warn('that giveaway already ended.')], flags: eph });
        await i.deferReply({ flags: eph });
        await endGiveaway(i.guild, gw);
        return i.editReply({ embeds: [embeds.success('giveaway ended!')] });
      }

      if (sub === 'reroll') {
        if (!gw.ended) return i.reply({ embeds: [embeds.warn("that giveaway hasn't ended yet.")], flags: eph });
        const pool = gw.entries.filter((e) => !gw.winnerIds.includes(e));
        const [winner] = draw(pool, 1);
        if (!winner) return i.reply({ embeds: [embeds.error('no one else to pick!')], flags: eph });
        gw.winnerIds.push(winner);
        db.save();
        return i.reply({ content: `<@${winner}>`, embeds: [embeds.make(colors.peach, `🎉 new winner for **${gw.prize}**: <@${winner}> ♡`)], allowedMentions: { users: [winner] } });
      }
    },
  },
];

const buttons = {
  'giveaway:enter': async (i) => {
    const gw = find(i, i.message.id);
    if (!gw || gw.ended) return i.reply({ embeds: [embeds.error('this giveaway has ended~')], flags: eph });
    const idx = gw.entries.indexOf(i.user.id);
    let text;
    if (idx === -1) { gw.entries.push(i.user.id); text = "you're in! good luck ♡"; }
    else { gw.entries.splice(idx, 1); text = 'you left the giveaway.'; }
    db.save();
    await i.reply({ embeds: [embeds.success(text)], flags: eph });
    i.message.edit({ embeds: [liveEmbed(gw)] }).catch(() => {});
  },
};

const events = {
  [Events.ClientReady]: (client) => {
    setInterval(() => {
      const now = Date.now();
      for (const [guildId, g] of Object.entries(db.all())) {
        if (!isModuleOn(guildId, 'giveaways')) continue; // Batch 2 module gate
        const due = g.giveaways.filter((x) => !x.ended && x.endsAt <= now);
        if (!due.length) continue;
        const guild = client.guilds.cache.get(guildId);
        if (!guild) continue;
        due.forEach((gw) => endGiveaway(guild, gw).catch((e) => console.error('[giveaway]', e)));
      }
    }, 15_000);
  },
};

module.exports = { category: 'staff', commands, buttons, events };
