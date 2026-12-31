/**
 * NOVI punishment appeals — Ofrenda-style (Batch 2, prefix-only).
 *
 *  n!appeal            -> open the appeal form (button -> modal: which
 *                         punishment, why it should be lifted)
 *  n!appeals config    -> staff: set the review channel + reviewer role
 *  n!appeals list      -> staff: list appeals (pending by default)
 *  n!appeals view <id> -> staff: view one appeal (+ Approve / Deny)
 *  n!appeals file      -> staff: file an appeal on someone's behalf
 *                         (banned / timed-out members can't send messages
 *                         in the server, so they appeal via staff)
 *
 * Split like suggest / suggestion: `appeal` is public (any punished
 * member can submit), `appeals` is staff-only at dispatch. The reviewer
 * role also grants Approve / Deny on the review buttons.
 */
const {
  SlashCommandBuilder, PermissionFlagsBits: P, ChannelType,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');
const access = require('../lib/access');
const ap = require('../lib/appeals');

const eph = MessageFlags.Ephemeral;
const err = (i, msg) => i.reply({ embeds: [embeds.error(msg)], flags: eph });
const moduleOff = (i) => i.reply({ embeds: [embeds.warn('the **Appeals** module is turned off in this server — a staff member can turn it on with `n!setup`')], flags: eph });

const appealModal = (nonce) => new ModalBuilder().setCustomId(`appeal:modal:${nonce}`).setTitle('Appeal a punishment')
  .addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('type').setLabel('Punishment (ban, timeout or warn)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20).setPlaceholder('ban')),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('reason').setLabel('Why should it be lifted?').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('detail').setLabel('What happened? (optional)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)),
  );

const commands = [
  {
    defaultSub: 'new',
    slash: false,
    data: new SlashCommandBuilder().setName('appeal').setDescription('appeal a punishment — ban, timeout or warning')
      .addSubcommand((s) => s.setName('new').setDescription('open the appeal form'))
      .addSubcommand((s) => s.setName('help').setDescription('show the appeals help page')),
    async execute(i, client) {
      if (!isModuleOn(i.guild.id, 'appeals')) return moduleOff(i);
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'appeal');
      const cfg = ap.ensureConfig(i.guild.id);
      if (!cfg.channel) return err(i, "appeals aren't set up yet — ask staff to run `n!appeals config`.");
      const pending = Object.values(cfg.items).find((x) => x.user === i.user.id && x.status === 'pending');
      if (pending) return err(i, `you already have a pending appeal (**#${pending.id}**) — staff will get back to you.`);
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('appeal:open').setLabel('open appeal form').setStyle(ButtonStyle.Primary));
      return i.reply({
        embeds: [embeds.base('punished with a ban, timeout or warning and think it should be lifted? press the button and tell us why — staff will review it.\n\n-# one pending appeal at a time ・ you\'ll get a DM when staff decide', '⚖️ appeal a punishment')],
        components: [row],
      });
    },
  },

  {
    category: 'staff', section: 'tickets',
    slash: false,
    data: new SlashCommandBuilder().setName('appeals').setDescription('staff: review punishment appeals')
      .addSubcommand((s) => s.setName('help').setDescription('show the appeal review help page'))
      .addSubcommand((s) => s.setName('config').setDescription('set the appeals channel and reviewer role')
        .addChannelOption((o) => o.setName('channel').setDescription('where appeals go for review').addChannelTypes(ChannelType.GuildText))
        .addRoleOption((o) => o.setName('reviewer_role').setDescription('role that can approve / deny appeals')))
      .addSubcommand((s) => s.setName('list').setDescription('list appeals')
        .addStringOption((o) => o.setName('status').setDescription('filter by status').addChoices(
          { name: 'pending', value: 'pending' }, { name: 'approved', value: 'approved' },
          { name: 'denied', value: 'denied' }, { name: 'all', value: 'all' })))
      .addSubcommand((s) => s.setName('view').setDescription('view one appeal')
        .addIntegerOption((o) => o.setName('id').setDescription('appeal number').setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName('file').setDescription("file an appeal on someone's behalf (e.g. a banned member)")
        .addUserOption((o) => o.setName('user').setDescription('who the appeal is for').setRequired(true))
        .addStringOption((o) => o.setName('type').setDescription('the punishment').setRequired(true).addChoices(
          { name: 'ban', value: 'ban' }, { name: 'timeout', value: 'timeout' },
          { name: 'warn', value: 'warn' }, { name: 'other', value: 'other' }))
        .addStringOption((o) => o.setName('reason').setDescription('why it should be lifted').setRequired(true).setMaxLength(1000))),
    async execute(i, client) {
      if (!isModuleOn(i.guild.id, 'appeals')) return moduleOff(i);
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'appeals');
      const cfg = ap.ensureConfig(i.guild.id);

      if (sub === 'config') {
        if (!i.member?.permissions?.has(P.ManageGuild)) return err(i, 'you need the **Manage Guild** permission to set up appeals.');
        const channel = i.options.getChannel('channel');
        const role = i.options.getRole('reviewer_role');
        if (!channel && !role) return i.reply({ embeds: [ap.configEmbed(cfg)], flags: eph });
        if (channel) cfg.channel = channel.id;
        if (role) cfg.reviewerRole = role.id;
        db.save();
        return i.reply({ embeds: [ap.configEmbed(cfg)], flags: eph });
      }

      if (!ap.canReview(i.member, cfg)) return err(i, 'only staff or the appeals reviewer role can do that.');

      if (sub === 'list') {
        const f = i.options.getString('status') ?? 'pending';
        const rows = Object.values(cfg.items)
          .filter((x) => f === 'all' || x.status === f)
          .sort((a, b) => b.id - a.id);
        if (!rows.length) return i.reply({ embeds: [embeds.warn(`no ${f === 'all' ? '' : `${f} `}appeals.`)], flags: eph });
        const lines = rows.slice(0, 10).map((a) => {
          const [emoji] = ap.STATUS[a.status];
          return `${emoji} **#${a.id}** ・ <@${a.user}> ・ ${ap.TYPE_LABEL[a.type] ?? 'Other'}\n-# ${a.reason.slice(0, 80)}${a.reason.length > 80 ? '…' : ''}`;
        });
        if (rows.length > 10) lines.push(`-# and ${rows.length - 10} more…`);
        return i.reply({ embeds: [embeds.base(lines.join('\n'), `⚖️ appeals ・ ${f} (${rows.length})`)], flags: eph });
      }

      if (sub === 'view') {
        const a = cfg.items[i.options.getInteger('id', true)];
        if (!a) return err(i, "i can't find that appeal — see `n!appeals list`.");
        return i.reply({
          embeds: [ap.appealEmbed(a)],
          components: a.status === 'pending' ? [ap.reviewRow(a)] : [],
          flags: eph,
        });
      }

      if (sub === 'file') {
        const user = i.options.getUser('user', true);
        const res = await ap.createAppeal(client, i.guild, {
          userId: user.id, name: user.username,
          type: i.options.getString('type', true),
          reason: i.options.getString('reason', true),
          detail: null, filedBy: i.user.id,
        });
        if (res.error) return err(i, res.error);
        return i.reply({ embeds: [embeds.success(`appeal **#${res.appeal.id}** filed for ${user} in <#${cfg.channel}>`)], flags: eph });
      }
      return err(i, 'unknown appeals action.');
    },
  },
];

// ---------- buttons ----------
const buttons = {
  'appeal:open': async (i, client) => {
    if (!isModuleOn(i.guild.id, 'appeals')) return i.reply({ embeds: [embeds.warn('appeals are turned off in this server.')], flags: eph });
    const cfg = ap.ensureConfig(i.guild.id);
    if (!cfg.channel) return i.reply({ embeds: [embeds.error("appeals aren't set up yet — ask staff to run `n!appeals config`.")], flags: eph });
    const pending = Object.values(cfg.items).find((x) => x.user === i.user.id && x.status === 'pending');
    if (pending) return i.reply({ embeds: [embeds.warn(`you already have a pending appeal (**#${pending.id}**) — staff will get back to you.`)], flags: eph });
    const modal = appealModal(i.id);
    await i.showModal(modal);
    const sub = await i.awaitModalSubmit({ time: 5 * 60_000, filter: (m) => m.customId === modal.data.custom_id && m.user.id === i.user.id }).catch(() => null);
    if (!sub) return;
    await sub.deferReply({ flags: eph });
    const res = await ap.createAppeal(client, i.guild, {
      userId: i.user.id, name: i.user.username,
      type: sub.fields.getTextInputValue('type'),
      reason: sub.fields.getTextInputValue('reason'),
      detail: sub.fields.getTextInputValue('detail') || null,
      filedBy: i.user.id,
    });
    if (res.error) return sub.editReply({ embeds: [embeds.error(res.error)] });
    await i.message.edit({ embeds: [embeds.success(`appeal **#${res.appeal.id}** sent to staff ♡`)], components: [] }).catch(() => {});
    return sub.editReply({ embeds: [embeds.success(`appeal **#${res.appeal.id}** sent to staff — you'll get a DM when they decide ♡`)] });
  },

  'appeal:approve': async (i, client) => {
    if (!isModuleOn(i.guild.id, 'appeals')) return i.reply({ embeds: [embeds.warn('appeals are turned off in this server.')], flags: eph });
    const cfg = ap.ensureConfig(i.guild.id);
    const a = cfg.items[Number(i.customId.split(':')[2])];
    if (!a) return i.reply({ embeds: [embeds.error('that appeal no longer exists.')], flags: eph });
    if (!ap.canReview(i.member, cfg)) return i.reply({ embeds: [embeds.error('only staff or the appeals reviewer role can decide appeals.')], flags: eph });
    if (a.status !== 'pending') return i.reply({ embeds: [embeds.warn(`appeal #${a.id} was already ${a.status}.`)], flags: eph });
    await i.deferReply({ flags: eph });
    const res = await ap.decide(client, i.guild, a, { status: 'approved', reviewer: i.user });
    if (!res.ok) return i.editReply({ embeds: [embeds.warn(res.error)] });
    await ap.syncAppealMessage(client, i.guild, a).catch(() => {});
    return i.editReply({ embeds: [embeds.success(`appeal **#${a.id}** approved — ${res.lift.note}`)] });
  },

  'appeal:deny': async (i, client) => {
    if (!isModuleOn(i.guild.id, 'appeals')) return i.reply({ embeds: [embeds.warn('appeals are turned off in this server.')], flags: eph });
    const cfg = ap.ensureConfig(i.guild.id);
    const a = cfg.items[Number(i.customId.split(':')[2])];
    if (!a) return i.reply({ embeds: [embeds.error('that appeal no longer exists.')], flags: eph });
    if (!ap.canReview(i.member, cfg)) return i.reply({ embeds: [embeds.error('only staff or the appeals reviewer role can decide appeals.')], flags: eph });
    if (a.status !== 'pending') return i.reply({ embeds: [embeds.warn(`appeal #${a.id} was already ${a.status}.`)], flags: eph });
    const modal = new ModalBuilder().setCustomId(`appeal:deny-modal:${a.id}:${i.id}`).setTitle(`Deny appeal #${a.id}`)
      .addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('reason').setLabel('Why is it denied? (optional)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500)));
    await i.showModal(modal);
    const sub = await i.awaitModalSubmit({ time: 5 * 60_000, filter: (m) => m.customId === modal.data.custom_id && m.user.id === i.user.id }).catch(() => null);
    if (!sub) return; // closed the modal — appeal stays pending
    await sub.deferReply({ flags: eph });
    const res = await ap.decide(client, i.guild, a, { status: 'denied', reviewer: i.user, reason: sub.fields.getTextInputValue('reason') || null });
    if (!res.ok) return sub.editReply({ embeds: [embeds.warn(res.error)] });
    await ap.syncAppealMessage(client, i.guild, a).catch(() => {});
    return sub.editReply({ embeds: [embeds.success(`appeal **#${a.id}** denied.`) ] });
  },
};

module.exports = { category: 'community', commands, buttons };
