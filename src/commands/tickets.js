/**
 * NOVI tickets — support ticket system (discord.js v14).
 *
 * /ticket panel create|list|post|delete · form create|list|delete ·
 * blacklist add|remove|list · settings · timers · claim · unclaim ·
 * reopen · rename · move · reason · add · remove · close · delete ·
 * list · stats — plus n!ticket … prefix versions of all of them.
 *
 * Panels (up to 15) can each have their own category, support role,
 * button label/emoji and form. Forms ask up to 5 questions when a ticket
 * opens and the answers are shown to staff in the ticket. Closing locks
 * a ticket instead of deleting it, so it can be reopened; closed tickets
 * are auto-deleted after the configured delay (default 60 minutes).
 * Transcripts go to the log channel as .txt AND pretty .html files.
 * Batch 2 extras: /ticket export (CSV), /ticket staff profile|list
 * (staff ticket profiles), /ticket moveto (move to another panel's
 * category), /ticket list with status/owner filters, richer /ticket stats.
 */
const {
  SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, EmbedBuilder, MessageFlags, Events, AttachmentBuilder,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const tk = require('../lib/tickets');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const { isTicket, ownerOf, ensureConfig, isTicketStaff } = tk;

const err = (i, msg) => i.reply({ embeds: [embeds.error(msg)], flags: eph });
const ok = (i, msg) => i.reply({ embeds: [embeds.success(msg)] });
const okEph = (i, msg) => i.reply({ embeds: [embeds.success(msg)], flags: eph });
const needTicket = (i) => (isTicket(i.channel) ? null : 'use this inside a ticket channel~');
const needStaff = (i, t) => (isTicketStaff(i.member, t) ? null : 'only staff can use this — you need a moderation permission or the support / trainee role.');
const mentionOr = (id, kind) => (id ? (kind === 'role' ? `<@&${id}>` : `<#${id}>`) : 'not set');
const mins = (n) => (n > 0 ? `${n} minute${n === 1 ? '' : 's'}` : 'off');

// ---------- slash definition ----------
const ticket = new SlashCommandBuilder().setName('ticket').setDescription('support ticket system')
  .addSubcommandGroup((g) => g.setName('panel').setDescription('ticket panels (up to 15)')
    .addSubcommand((s) => s.setName('create').setDescription('create a panel and post it')
      .addStringOption((o) => o.setName('name').setDescription('panel name (for /ticket panel post)').setRequired(true).setMaxLength(32))
      .addChannelOption((o) => o.setName('channel').setDescription('where to post it (default: here)').addChannelTypes(ChannelType.GuildText))
      .addStringOption((o) => o.setName('title').setDescription('panel title').setMaxLength(100))
      .addStringOption((o) => o.setName('description').setDescription('panel text').setMaxLength(500))
      .addChannelOption((o) => o.setName('category').setDescription('category for tickets from this panel').addChannelTypes(ChannelType.GuildCategory))
      .addRoleOption((o) => o.setName('support_role').setDescription('role that can see tickets from this panel'))
      .addStringOption((o) => o.setName('form').setDescription('form to ask when a ticket opens (see /ticket form list)').setMaxLength(32))
      .addStringOption((o) => o.setName('emoji').setDescription('button emoji').setMaxLength(64))
      .addStringOption((o) => o.setName('button').setDescription('button label').setMaxLength(25)))
    .addSubcommand((s) => s.setName('list').setDescription('list all panels'))
    .addSubcommand((s) => s.setName('post').setDescription('post a panel (default: the classic panel)')
      .addStringOption((o) => o.setName('panel').setDescription('panel id or name (default: classic)').setMaxLength(32))
      .addChannelOption((o) => o.setName('channel').setDescription('where to post it (default: here)').addChannelTypes(ChannelType.GuildText)))
    .addSubcommand((s) => s.setName('delete').setDescription('delete a panel')
      .addStringOption((o) => o.setName('panel').setDescription('panel id or name').setRequired(true).setMaxLength(32))))
  .addSubcommandGroup((g) => g.setName('form').setDescription('ticket forms — questions asked on open')
    .addSubcommand((s) => s.setName('create').setDescription('create a form (up to 5 questions)')
      .addStringOption((o) => o.setName('name').setDescription('form name').setRequired(true).setMaxLength(32))
      .addStringOption((o) => o.setName('q1').setDescription('question 1').setRequired(true).setMaxLength(45))
      .addStringOption((o) => o.setName('q2').setDescription('question 2').setMaxLength(45))
      .addStringOption((o) => o.setName('q3').setDescription('question 3').setMaxLength(45))
      .addStringOption((o) => o.setName('q4').setDescription('question 4').setMaxLength(45))
      .addStringOption((o) => o.setName('q5').setDescription('question 5').setMaxLength(45)))
    .addSubcommand((s) => s.setName('list').setDescription('list all forms'))
    .addSubcommand((s) => s.setName('delete').setDescription('delete a form')
      .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32))))
  .addSubcommandGroup((g) => g.setName('blacklist').setDescription('block people from opening tickets')
    .addSubcommand((s) => s.setName('add').setDescription('block someone from opening tickets')
      .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
    .addSubcommand((s) => s.setName('remove').setDescription('unblock someone')
      .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('list blocked users')))
  .addSubcommandGroup((g) => g.setName('staff').setDescription('staff ticket profiles')
    .addSubcommand((s) => s.setName('profile').setDescription('view a staff ticket profile')
      .addUserOption((o) => o.setName('user').setDescription('whose profile (default: you)')))
    .addSubcommand((s) => s.setName('bio').setDescription('set your own staff ticket bio')
      .addStringOption((o) => o.setName('text').setDescription('your bio').setRequired(true).setMaxLength(200)))
    .addSubcommand((s) => s.setName('list').setDescription('browse all staff ticket profiles')))
  .addSubcommand((s) => s.setName('export').setDescription('export tickets to a CSV file')
    .addStringOption((o) => o.setName('status').setDescription('which tickets (default: all)')
      .addChoices({ name: 'open', value: 'open' }, { name: 'closed', value: 'closed' }, { name: 'all', value: 'all' })))
  .addSubcommand((s) => s.setName('moveto').setDescription("move this ticket to another panel's category")
    .addStringOption((o) => o.setName('panel').setDescription('panel id or name').setRequired(true).setMaxLength(32)))
  .addSubcommand((s) => s.setName('help').setDescription('show the tickets help page'))
  .addSubcommand((s) => s.setName('settings').setDescription('view or change ticket settings')
    .addRoleOption((o) => o.setName('support_role').setDescription('role that can see all tickets'))
    .addRoleOption((o) => o.setName('trainee_role').setDescription('junior staff role — can claim and work tickets'))
    .addChannelOption((o) => o.setName('category').setDescription('category for new tickets').addChannelTypes(ChannelType.GuildCategory))
    .addChannelOption((o) => o.setName('log_channel').setDescription('where transcripts are sent').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('timers').setDescription('view or change inactivity timers (minutes, 0 = off)')
    .addIntegerOption((o) => o.setName('warn').setDescription('warn in the ticket after this many quiet minutes').setMinValue(0).setMaxValue(10080))
    .addIntegerOption((o) => o.setName('close').setDescription('auto-close after this many quiet minutes').setMinValue(0).setMaxValue(10080))
    .addIntegerOption((o) => o.setName('delete').setDescription('delete closed tickets after this many minutes').setMinValue(0).setMaxValue(43200)))
  .addSubcommand((s) => s.setName('claim').setDescription('claim this ticket'))
  .addSubcommand((s) => s.setName('unclaim').setDescription('release your claim on this ticket'))
  .addSubcommand((s) => s.setName('reopen').setDescription('reopen this closed ticket'))
  .addSubcommand((s) => s.setName('rename').setDescription('rename this ticket')
    .addStringOption((o) => o.setName('name').setDescription('new channel name').setRequired(true).setMaxLength(100)))
  .addSubcommand((s) => s.setName('move').setDescription('move this ticket to another category')
    .addChannelOption((o) => o.setName('category').setDescription('destination category').setRequired(true).addChannelTypes(ChannelType.GuildCategory)))
  .addSubcommand((s) => s.setName('reason').setDescription('set the reason for this ticket')
    .addStringOption((o) => o.setName('text').setDescription('what is this ticket about?').setRequired(true).setMaxLength(500)))
  .addSubcommand((s) => s.setName('add').setDescription('add someone to this ticket')
    .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
  .addSubcommand((s) => s.setName('remove').setDescription('remove someone from this ticket')
    .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
  .addSubcommand((s) => s.setName('close').setDescription('close this ticket')
    .addStringOption((o) => o.setName('reason').setDescription('why it is being closed').setMaxLength(500)))
  .addSubcommand((s) => s.setName('delete').setDescription('delete this closed ticket'))
  .addSubcommand((s) => s.setName('list').setDescription('list tickets — filter by status and owner')
    .addStringOption((o) => o.setName('status').setDescription('which tickets (default: open)')
      .addChoices({ name: 'open', value: 'open' }, { name: 'closed', value: 'closed' }, { name: 'all', value: 'all' }))
    .addUserOption((o) => o.setName('owner').setDescription('only tickets opened by this person')))
  .addSubcommand((s) => s.setName('stats').setDescription('ticket stats'));

const settingsEmbed = (t) => new EmbedBuilder().setColor(colors.main)
  .setTitle('🎫 ticket settings')
  .setDescription([
    `**support role** ・ ${mentionOr(t.supportRole, 'role')}`,
    `**trainee role** ・ ${mentionOr(t.traineeRole, 'role')}`,
    `**category** ・ ${mentionOr(t.category, 'channel')}`,
    `**log channel** ・ ${mentionOr(t.logChannel, 'channel')}`,
    `**panels** ・ ${t.panels.length} / ${tk.MAX_PANELS}`,
    '',
    '-# change with `/ticket settings <option>` ・ see `/ticket panel list` for panels',
  ].join('\n'));

const timersEmbed = (t) => new EmbedBuilder().setColor(colors.main)
  .setTitle('🎫 ticket timers')
  .setDescription([
    `**inactivity warning** ・ ${mins(t.timers.warnAfter)}`,
    `**auto-close** ・ ${mins(t.timers.closeAfter)}`,
    `**delete closed tickets** ・ ${mins(t.timers.deleteAfter)}`,
    '',
    '-# timers count quiet minutes in a ticket — any message resets them',
  ].join('\n'));

// ---------- panel / form / blacklist groups ----------
async function panelCmd(i, sub, t) {
  if (sub === 'list') {
    if (!t.panels.length) {
      return i.reply({ embeds: [embeds.warn('no panels yet — post the classic one with `/ticket panel post`, or make one with `/ticket panel create`.')], flags: eph });
    }
    const lines = t.panels.map((p) => {
      const form = p.formId ? tk.formById(t, p.formId) : null;
      return `**${p.name}** ・ \`${p.id}\`\n-# ${p.messageId ? `<#${p.channelId}>` : 'not posted'} · ${form ? `form: ${form.name}` : 'no form'}${p.category ? ` · <#${p.category}>` : ''}${p.supportRole ? ` · <@&${p.supportRole}>` : ''}`;
    });
    return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`🎫 ticket panels · ${t.panels.length} / ${tk.MAX_PANELS}`).setDescription(lines.join('\n'))], flags: eph });
  }

  if (sub === 'create') {
    if (t.panels.length >= tk.MAX_PANELS) return err(i, `you already have ${tk.MAX_PANELS} panels — delete one first.`);
    const name = i.options.getString('name', true);
    if (tk.panelById(t, name)) return err(i, `there is already a panel called "${name}".`);
    const formName = i.options.getString('form');
    let form = null;
    if (formName) {
      form = tk.formById(t, formName);
      if (!form) return err(i, `no form called "${formName}" — see /ticket form list.`);
    }
    const panel = {
      id: `p${t.nextPanel++}`, name,
      title: i.options.getString('title') ?? '🎫 support',
      description: i.options.getString('description') ?? 'need a hand? press the button below and a private channel will open just for you and our team ♡',
      category: i.options.getChannel('category')?.id ?? null,
      supportRole: i.options.getRole('support_role')?.id ?? null,
      formId: form?.id ?? null,
      emoji: i.options.getString('emoji') ?? '🎫',
      button: i.options.getString('button') ?? 'open a ticket',
      channelId: null, messageId: null,
    };
    const channel = i.options.getChannel('channel') ?? i.channel;
    let msg;
    try { msg = await tk.postPanel(channel, panel); }
    catch { return err(i, "i couldn't post that panel — check the channel and the emoji."); }
    panel.channelId = channel.id;
    panel.messageId = msg.id;
    t.panels.push(panel);
    db.save();
    return okEph(i, `panel **${name}** posted in ${channel}\n-# id: \`${panel.id}\` · post it again with \`/ticket panel post ${panel.id}\``);
  }

  if (sub === 'post') {
    const channel = i.options.getChannel('channel') ?? i.channel;
    const arg = i.options.getString('panel');
    const panel = arg ? tk.panelById(t, arg) : tk.defaultPanel(t);
    if (arg && !panel) return err(i, `no panel called "${arg}" — see /ticket panel list.`);
    let msg;
    try { msg = await tk.postPanel(channel, panel); }
    catch { return err(i, "i couldn't post that panel — check the channel and the emoji."); }
    if (panel.id !== 'default') {
      panel.channelId = channel.id;
      panel.messageId = msg.id;
      db.save();
    }
    return okEph(i, `ticket panel posted in ${channel}`);
  }

  if (sub === 'delete') {
    const panel = tk.panelById(t, i.options.getString('panel', true));
    if (!panel) return err(i, 'no panel with that id or name — see /ticket panel list.');
    t.panels = t.panels.filter((p) => p.id !== panel.id);
    db.save();
    if (panel.messageId && panel.channelId) {
      const ch = i.guild.channels.cache.get(panel.channelId);
      ch?.messages.fetch(panel.messageId).then((m) => m.delete().catch(() => {})).catch(() => {});
    }
    return okEph(i, `panel **${panel.name}** deleted.`);
  }
  return err(i, 'unknown panel action.');
}

async function formCmd(i, sub, t) {
  if (sub === 'list') {
    if (!t.forms.length) return i.reply({ embeds: [embeds.warn('no forms yet — make one with `/ticket form create`.')], flags: eph });
    const lines = t.forms.map((f) => `**${f.name}** ・ \`${f.id}\`\n-# ${f.questions.map((q, n) => `${n + 1}. ${q}`).join(' · ')}`);
    return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`🎫 ticket forms · ${t.forms.length}`).setDescription(lines.join('\n'))], flags: eph });
  }
  if (sub === 'create') {
    const name = i.options.getString('name', true);
    if (tk.formById(t, name)) return err(i, `there is already a form called "${name}".`);
    const questions = [1, 2, 3, 4, 5].map((n) => i.options.getString(`q${n}`)).filter(Boolean);
    const form = { id: `f${t.nextForm++}`, name, questions };
    t.forms.push(form);
    db.save();
    return okEph(i, `form **${name}** created with ${questions.length} question${questions.length === 1 ? '' : 's'}\n-# attach it with \`/ticket panel create … form:${name}\``);
  }
  if (sub === 'delete') {
    const form = tk.formById(t, i.options.getString('form', true));
    if (!form) return err(i, 'no form with that id or name — see /ticket form list.');
    t.forms = t.forms.filter((f) => f.id !== form.id);
    for (const p of t.panels) if (p.formId === form.id) p.formId = null;
    db.save();
    return okEph(i, `form **${form.name}** deleted (panels using it no longer ask questions).`);
  }
  return err(i, 'unknown form action.');
}

async function blacklistCmd(i, sub, t) {
  if (sub === 'list') {
    return i.reply({
      embeds: [new EmbedBuilder().setColor(colors.main).setTitle('🎫 ticket blacklist')
        .setDescription(t.blacklist.length ? t.blacklist.map((id) => `<@${id}>`).join('\n') : 'nobody is blocked from opening tickets.')],
      flags: eph,
    });
  }
  const user = i.options.getUser('user', true);
  if (sub === 'add') {
    if (t.blacklist.includes(user.id)) return err(i, `${user} is already blacklisted.`);
    t.blacklist.push(user.id);
    db.save();
    return okEph(i, `${user} can no longer open tickets.`);
  }
  if (sub === 'remove') {
    if (!t.blacklist.includes(user.id)) return err(i, `${user} isn't blacklisted.`);
    t.blacklist = t.blacklist.filter((id) => id !== user.id);
    db.save();
    return okEph(i, `${user} can open tickets again.`);
  }
  return err(i, 'unknown blacklist action.');
}

// ---------- staff profiles ----------
const staffProfileEmbed = (t, user) => {
  const p = tk.staffProfile(t, user.id);
  const s = tk.staffStats(t, user.id);
  return new EmbedBuilder().setColor(colors.main)
    .setTitle(`🎫 ${user.username} — ticket profile`)
    .setDescription([
      p.bio ? `“${p.bio}”` : '-# no bio yet — set one with `/ticket staff bio <text>`',
      '',
      `**tickets claimed** ・ ${s.claims}`,
      `**tickets closed** ・ ${s.closes}`,
      `**claiming now** ・ ${s.claimedNow}`,
    ].join('\n'));
};

async function staffCmd(i, sub, t) {
  if (sub === 'list') {
    const ids = tk.allStaffIds(t);
    if (!ids.length) {
      return i.reply({ embeds: [embeds.warn('no staff ticket activity yet — claim a ticket and you will show up here.')], flags: eph });
    }
    const lines = ids.slice(0, 15).map((id) => {
      const p = tk.staffProfile(t, id);
      const s = tk.staffStats(t, id);
      return `<@${id}> — ${s.claims} claim${s.claims === 1 ? '' : 's'} · ${s.closes} close${s.closes === 1 ? '' : 's'}${s.claimedNow ? ` · claiming ${s.claimedNow} now` : ''}${p.bio ? `\n-# “${p.bio}”` : ''}`;
    });
    if (ids.length > 15) lines.push(`-# and ${ids.length - 15} more…`);
    return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`🎫 staff ticket profiles · ${ids.length}`).setDescription(lines.join('\n'))], flags: eph });
  }
  if (sub === 'profile') {
    const user = i.options.getUser('user') ?? i.user;
    return i.reply({ embeds: [staffProfileEmbed(t, user)], flags: eph });
  }
  if (sub === 'bio') {
    tk.setStaffBio(t, i.user.id, i.options.getString('text', true).trim());
    return i.reply({ embeds: [staffProfileEmbed(t, i.user)], flags: eph });
  }
  return err(i, 'unknown staff action.');
}

// ---------- execute ----------
const commands = [{
  data: ticket,
  async execute(i, client) {
    const group = i.options.getSubcommandGroup?.() ?? null;
    const sub = i.options.getSubcommand();
    if (sub === 'help') return openCmdHelp(i, client, 'ticket');
    const t = ensureConfig(db.guild(i.guild.id).tickets);
    const manage = !!i.member?.permissions?.has(P.ManageChannels);

    // admin-only: panel / form / blacklist groups, settings, timers
    if ((group && group !== 'staff') || sub === 'settings' || sub === 'timers') {
      if (!manage) return err(i, 'you need the **Manage Channels** permission to use this.');
      if (group === 'panel') return panelCmd(i, sub, t);
      if (group === 'form') return formCmd(i, sub, t);
      if (group === 'blacklist') return blacklistCmd(i, sub, t);
    }

    // staff profiles — any ticket staff, not just Manage Channels
    if (group === 'staff') {
      const sErr = needStaff(i, t);
      if (sErr) return err(i, sErr);
      return staffCmd(i, sub, t);
    }

    if (sub === 'settings') {
      const role = i.options.getRole('support_role');
      const trainee = i.options.getRole('trainee_role');
      const category = i.options.getChannel('category');
      const log = i.options.getChannel('log_channel');
      if (!role && !trainee && !category && !log) return i.reply({ embeds: [settingsEmbed(t)], flags: eph });
      if (role) t.supportRole = role.id;
      if (trainee) t.traineeRole = trainee.id;
      if (category) t.category = category.id;
      if (log) t.logChannel = log.id;
      db.save();
      return i.reply({ embeds: [settingsEmbed(t)], flags: eph });
    }

    if (sub === 'timers') {
      const warn = i.options.getInteger('warn');
      const close = i.options.getInteger('close');
      const del = i.options.getInteger('delete');
      if (warn == null && close == null && del == null) return i.reply({ embeds: [timersEmbed(t)], flags: eph });
      if (warn != null) t.timers.warnAfter = warn;
      if (close != null) t.timers.closeAfter = close;
      if (del != null) t.timers.deleteAfter = del;
      if (t.timers.closeAfter && t.timers.warnAfter >= t.timers.closeAfter) {
        return err(i, 'the warning has to come before the auto-close — set warn lower than close.');
      }
      db.save();
      return i.reply({ embeds: [timersEmbed(t)], flags: eph });
    }

    // ticket actions (claim … stats): staff, support role or trainee role
    const staffErr = needStaff(i, t);
    if (staffErr && sub !== 'close') return err(i, staffErr);

    if (sub === 'export') {
      const status = i.options.getString('status') ?? 'all';
      const rows = tk.listTicketRecords(t, { status });
      if (!rows.length) return i.reply({ embeds: [embeds.warn(`no ${status === 'all' ? '' : `${status} `}tickets to export.`)], flags: eph });
      const csv = tk.ticketsToCsv(rows);
      const stamp = new Date().toISOString().slice(0, 10);
      return i.reply({
        embeds: [embeds.success(`exported **${rows.length}** ${status === 'all' ? '' : `${status} `}ticket${rows.length === 1 ? '' : 's'} to CSV`)],
        files: [new AttachmentBuilder(Buffer.from(csv), { name: `tickets-${status}-${stamp}.csv` })],
        flags: eph,
      });
    }

    if (sub === 'list') {
      const status = i.options.getString('status') ?? 'open';
      const owner = i.options.getUser('owner');
      const rows = tk.listTicketRecords(t, { status, ownerId: owner?.id ?? null });
      if (!rows.length) {
        return i.reply({ embeds: [embeds.warn(`no ${status === 'all' ? '' : `${status} `}tickets${owner ? ` from ${owner}` : ''} right now.`)], flags: eph });
      }
      const lines = rows.slice(0, 15).map(({ id, rec }) => {
        const ch = i.guild.channels.cache.get(id);
        const label = ch ? `${ch}` : `#${rec.name ?? 'ticket'}`;
        const bits = [
          rec.claimedBy ? `claimed by <@${rec.claimedBy}>` : null,
          rec.createdAt ? `opened <t:${Math.floor(rec.createdAt / 1000)}:R>` : null,
        ].filter(Boolean).join(' · ');
        return `${label} — <@${rec.owner}>${rec.status === 'closed' ? ' · 🔒 closed' : ''}${bits ? `\n-# ${bits}` : ''}`;
      });
      if (rows.length > 15) lines.push(`-# and ${rows.length - 15} more…`);
      return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`🎫 tickets · ${rows.length} ${status}${owner ? ` · ${owner.username}` : ''}`).setDescription(lines.join('\n'))], flags: eph });
    }

    if (sub === 'stats') {
      const openCount = tk.listTicketRecords(t, { status: 'open' }).length;
      const closedCount = tk.listTicketRecords(t, { status: 'closed' }).length;
      const topClaims = Object.entries(t.stats.claims).sort((a, b) => b[1] - a[1]).slice(0, 5);
      const topCloses = Object.entries(t.stats.closes).sort((a, b) => b[1] - a[1]).slice(0, 5);
      const avgMs = tk.avgCloseMs(t);
      const avg = avgMs == null ? '—' : avgMs < 3_600_000
        ? `~${Math.max(Math.round(avgMs / 60_000), 1)} min`
        : `~${(avgMs / 3_600_000).toFixed(1)} h`;
      const byPanel = Object.entries(t.stats.byPanel)
        .sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([id, n]) => {
          const p = id === 'default' ? null : tk.panelById(t, id);
          return `**${p?.name ?? 'support'}** — ${n} opened`;
        });
      const lines = [
        `**open now** ・ ${openCount}`,
        `**total opened** ・ ${t.stats.opened}`,
        `**closed** ・ ${t.stats.closed} (${closedCount} still on the server)`,
        `**reopened** ・ ${t.stats.reopened}`,
        `**average close time** ・ ${avg}`,
      ];
      if (topClaims.length) lines.push('', '**top claimers**', ...topClaims.map(([id, n]) => `<@${id}> — ${n} claim${n === 1 ? '' : 's'}`));
      if (topCloses.length) lines.push('', '**top closers**', ...topCloses.map(([id, n]) => `<@${id}> — ${n} close${n === 1 ? '' : 's'}`));
      if (byPanel.length) lines.push('', '**tickets by panel**', ...byPanel);
      lines.push('', '-# claims count staff who pick tickets up with /ticket claim');
      return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle('🎫 ticket stats').setDescription(lines.join('\n'))], flags: eph });
    }

    // everything below runs inside a ticket channel
    const chErr = needTicket(i);
    if (chErr) return err(i, chErr);
    const ch = i.channel;
    const rec = tk.recordFor(t, ch);

    if (sub === 'claim') {
      const res = await tk.claimTicket(i.client, i.guild, ch, i.user);
      if (res.error) return err(i, res.error);
      return ok(i, `ticket claimed by ${i.user}\n-# use /ticket unclaim to release it`);
    }
    if (sub === 'unclaim') {
      if (rec.claimedBy && rec.claimedBy !== i.user.id && !manage) return err(i, `only <@${rec.claimedBy}> or staff with Manage Channels can unclaim this.`);
      const res = await tk.unclaimTicket(i.client, i.guild, ch, i.user);
      if (res.error) return err(i, res.error);
      return ok(i, 'ticket unclaimed — anyone on staff can pick it up now.');
    }
    if (sub === 'reopen') {
      const res = await tk.reopenTicket(i.client, i.guild, ch, i.user);
      if (res.error) return err(i, res.error);
      return ok(i, 'ticket reopened ♡');
    }
    if (sub === 'rename') {
      const name = tk.sanitizeChannelName(i.options.getString('name', true));
      try { await ch.setName(name); }
      catch { return err(i, "i couldn't rename that channel."); }
      rec.name = ch.name;
      db.save();
      return ok(i, `ticket renamed to ${ch}`);
    }
    if (sub === 'move') {
      const category = i.options.getChannel('category', true);
      try { await ch.setParent(category.id); }
      catch { return err(i, "i couldn't move that channel — i might be missing permissions in that category."); }
      return ok(i, `ticket moved to **${category.name}**`);
    }
    if (sub === 'moveto') {
      const panel = tk.panelById(t, i.options.getString('panel', true)) ?? (i.options.getString('panel')?.toLowerCase() === 'default' ? tk.defaultPanel(t) : null);
      if (!panel) return err(i, `no panel called "${i.options.getString('panel')}" — see /ticket panel list.`);
      const res = await tk.moveTicketToPanel(i.guild, ch, panel);
      if (res.error) return err(i, res.error);
      return ok(i, `ticket moved to **${res.category.name}** and re-tagged to the **${panel.name}** panel`);
    }
    if (sub === 'reason') {
      rec.reason = i.options.getString('text', true);
      db.save();
      return ok(i, `reason set: ${rec.reason}`);
    }
    if (sub === 'add') {
      const user = i.options.getUser('user', true);
      await ch.permissionOverwrites.edit(user.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true });
      return ok(i, `${user} was added to the ticket`);
    }
    if (sub === 'remove') {
      const user = i.options.getUser('user', true);
      if (user.id === ownerOf(ch)) return err(i, "you can't remove the ticket owner.");
      await ch.permissionOverwrites.delete(user.id);
      return ok(i, `${user} was removed from the ticket`);
    }
    if (sub === 'close') {
      if (i.user.id !== ownerOf(ch) && staffErr) return err(i, staffErr);
      const reason = i.options.getString('reason');
      if (reason) { rec.reason = reason; db.save(); }
      if (rec.status === 'closed') return err(i, 'this ticket is already closed.');
      await i.deferReply();
      await tk.closeTicket(i.client, i.guild, ch, i.user, {});
      const del = t.timers.deleteAfter > 0 ? `it will be deleted in ${mins(t.timers.deleteAfter)}` : 'it will stay here until staff delete it';
      return i.editReply({ embeds: [embeds.make(colors.lilac, `🔒 ticket closed ♡ ${del}.`)] });
    }
    if (sub === 'delete') {
      if (rec.status !== 'closed') return err(i, 'close the ticket first — then delete it.');
      await i.reply({ embeds: [embeds.make(colors.lilac, '🗑️ deleting this ticket…')], flags: eph });
      await tk.deleteTicket(i.guild, ch, `deleted by ${i.user.username}`);
      return;
    }
    return err(i, 'unknown ticket action.');
  },
}];

// ---------- buttons ----------
const buttons = {
  'ticket:open': async (i, client) => {
    client ??= i.client;
    const t = ensureConfig(db.guild(i.guild.id).tickets);
    const panelId = i.customId.startsWith('ticket:open:') ? i.customId.slice('ticket:open:'.length) : null;
    const panel = panelId ? tk.panelById(t, panelId) : tk.defaultPanel(t);
    if (panelId && !panel) return i.reply({ embeds: [embeds.error('that panel no longer exists.')], flags: eph });
    const blocked = tk.canOpenTicket(i.guild, i.user, t);
    if (blocked) return i.reply({ embeds: [embeds.warn(blocked)], flags: eph });

    // panel with a form → ask the questions first
    if (panel?.formId) {
      const form = tk.formById(t, panel.formId);
      if (form) {
        const modal = tk.formModal(form, panel, i.id);
        await i.showModal(modal);
        const sub = await i.awaitModalSubmit({ time: 5 * 60_000, filter: (m) => m.customId === modal.data.custom_id && m.user.id === i.user.id }).catch(() => null);
        if (!sub) return;
        await sub.deferReply({ flags: eph });
        const answers = form.questions.map((q, n) => ({ q, a: sub.fields.getTextInputValue(`ticket:q${n}`) || '—' }));
        const res = await tk.openTicket(client, i.guild, i.user, panel, answers);
        if (res.error) return sub.editReply({ embeds: [embeds.error(res.error)] });
        return sub.editReply({ embeds: [embeds.success(`your ticket is ready: ${res.channel}`)] });
      }
    }

    await i.deferReply({ flags: eph });
    const res = await tk.openTicket(client, i.guild, i.user, panel, null);
    if (res.error) return i.editReply({ embeds: [embeds.error(res.error)] });
    await i.editReply({ embeds: [embeds.success(`your ticket is ready: ${res.channel}`)] });
  },

  'ticket:close': async (i, client) => {
    client ??= i.client;
    const ch = i.channel;
    if (!isTicket(ch)) return i.reply({ embeds: [embeds.error("this isn't a ticket channel.")], flags: eph });
    const t = ensureConfig(db.guild(i.guild.id).tickets);
    const staff = isTicketStaff(i.member, t);
    if (i.user.id !== ownerOf(ch) && !staff) {
      return i.reply({ embeds: [embeds.error('only the ticket owner or staff can close this.')], flags: eph });
    }
    const rec = tk.recordFor(t, ch);
    if (rec.status === 'closed') return i.reply({ embeds: [embeds.warn('this ticket is already closed.')], flags: eph });
    await i.deferReply();
    await tk.closeTicket(client, i.guild, ch, i.user, {});
    const del = t.timers.deleteAfter > 0 ? `it will be deleted in ${mins(t.timers.deleteAfter)}` : 'it will stay here until staff delete it';
    await i.editReply({ embeds: [embeds.make(colors.lilac, `🔒 ticket closed ♡ ${del}.`)] });
  },

  'ticket:claim': async (i, client) => {
    client ??= i.client;
    const ch = i.channel;
    if (!isTicket(ch)) return i.reply({ embeds: [embeds.error("this isn't a ticket channel.")], flags: eph });
    const t = ensureConfig(db.guild(i.guild.id).tickets);
    if (!isTicketStaff(i.member, t)) return i.reply({ embeds: [embeds.error('only staff can claim tickets.')], flags: eph });
    const res = await tk.claimTicket(client, i.guild, ch, i.user);
    if (res.error) return i.reply({ embeds: [embeds.warn(res.error)], flags: eph });
    await i.reply({ embeds: [embeds.success(`${i.user} claimed this ticket`)] });
  },

  'ticket:unclaim': async (i, client) => {
    client ??= i.client;
    const ch = i.channel;
    if (!isTicket(ch)) return i.reply({ embeds: [embeds.error("this isn't a ticket channel.")], flags: eph });
    const t = ensureConfig(db.guild(i.guild.id).tickets);
    const rec = tk.recordFor(t, ch);
    const manage = !!i.member?.permissions?.has(P.ManageChannels);
    if (rec.claimedBy !== i.user.id && !manage) {
      return i.reply({ embeds: [embeds.error('only the person who claimed it (or staff with Manage Channels) can unclaim this.')], flags: eph });
    }
    const res = await tk.unclaimTicket(client, i.guild, ch, i.user);
    if (res.error) return i.reply({ embeds: [embeds.warn(res.error)], flags: eph });
    await i.reply({ embeds: [embeds.success('ticket unclaimed — anyone on staff can pick it up now.')] });
  },

  'ticket:reopen': async (i, client) => {
    client ??= i.client;
    const ch = i.channel;
    if (!isTicket(ch)) return i.reply({ embeds: [embeds.error("this isn't a ticket channel.")], flags: eph });
    const t = ensureConfig(db.guild(i.guild.id).tickets);
    if (!isTicketStaff(i.member, t)) return i.reply({ embeds: [embeds.error('only staff can reopen tickets.')], flags: eph });
    const res = await tk.reopenTicket(client, i.guild, ch, i.user);
    if (res.error) return i.reply({ embeds: [embeds.warn(res.error)], flags: eph });
    await i.reply({ embeds: [embeds.success('ticket reopened ♡')] });
  },

  'ticket:delete': async (i) => {
    const ch = i.channel;
    if (!isTicket(ch)) return i.reply({ embeds: [embeds.error("this isn't a ticket channel.")], flags: eph });
    const t = ensureConfig(db.guild(i.guild.id).tickets);
    if (!isTicketStaff(i.member, t)) return i.reply({ embeds: [embeds.error('only staff can delete tickets.')], flags: eph });
    const rec = tk.recordFor(t, ch);
    if (rec.status !== 'closed') return i.reply({ embeds: [embeds.warn('close the ticket first — then delete it.')], flags: eph });
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:delete-yes').setLabel('yes, delete it').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('ticket:delete-no').setLabel('keep it').setStyle(ButtonStyle.Secondary),
    );
    await i.reply({ embeds: [embeds.warn('delete this ticket now? the channel and its history will be gone.')], components: [row], flags: eph });
  },

  'ticket:delete-yes': async (i, client) => {
    client ??= i.client;
    const ch = i.channel;
    await i.update({ embeds: [embeds.make(colors.lilac, '🗑️ deleting this ticket…')], components: [] }).catch(() => {});
    await tk.deleteTicket(i.guild, ch, `deleted by ${i.user.username}`);
  },

  'ticket:delete-no': async (i) => {
    await i.update({ embeds: [embeds.success('okay, keeping the ticket ♡')], components: [] }).catch(() => {});
  },
};

// ---------- events (wired by src/index.js via the loader — no shared-file change) ----------
const events = {
  [Events.ClientReady]: (client) => tk.startSweeps(client),
  [Events.MessageCreate]: (client, msg) => tk.noteMessage(msg),
};

module.exports = { category: 'staff', commands, buttons, events };
