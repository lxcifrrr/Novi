/**
 * NOVI applications — Spite-style application forms (prefix-only).
 *
 * Staff (ManageGuild) build named forms with `n!application create`, add up
 * to 25 questions with `addquestion`, grant roles on approval with
 * `addrole`, and post a panel with `postpanel`. Members pick a form from
 * the panel dropdown and answer 5 questions per modal page (Continue
 * button between pages, 30 minutes total). Each submission is numbered per
 * server (#1, #2, …) and gets a review card in the review channel with
 * Approve / Deny buttons; approving grants the form's role(s) and DMs the
 * applicant the result when DMs are on.
 *
 * Prefix-only: NOVI is at Discord's 100 slash-command cap.
 * Panel dropdowns are handled by the InteractionCreate event below (index.js
 * only routes buttons centrally — same pattern as lib/roles.js).
 */
const {
  SlashCommandBuilder, MessageFlags, PermissionFlagsBits: P, Events,
  ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, EmbedBuilder,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const app = require('../lib/applications');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');

const eph = MessageFlags.Ephemeral;
const choice = (o, name, desc, list) =>
  o.setName(name).setDescription(desc).addChoices(...list.map((x) => ({ name: x, value: x })));

const statusEmoji = { pending: '⏳', approved: '✅', denied: '❌' };

// ---------- modal page flow ----------
// Shows one 5-question modal from `i` (a select or button interaction),
// stores the answers on the session, and either sends the Continue/Cancel
// progress message or finalises the submission on the last page.
async function handlePageSubmit(sub, session, form, client) {
  const page = session.page;
  const qs = form.questions.slice(page * app.PAGE_SIZE, (page + 1) * app.PAGE_SIZE);
  qs.forEach((q, n) => {
    session.answers[page * app.PAGE_SIZE + n] = sub.fields.getTextInputValue(`app:q${page * app.PAGE_SIZE + n}`) ?? '';
  });
  session.page++;
  const total = app.totalPages(form);
  if (session.page < total) {
    const left = Math.ceil(app.sessionLeftMs(session) / 60_000);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`app:next:${session.nonce}`).setLabel('Continue').setEmoji('➡️').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`app:cancel:${session.nonce}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    return sub.reply({
      embeds: [embeds.make(colors.main, `page **${session.page}** of **${total}** done for **${form.name}** — tap **Continue** for the next ${app.PAGE_SIZE} questions.\n-# you have about ${left} minute${left === 1 ? '' : 's'} left (30 minutes total)`, '📝 application in progress')],
      components: [row], flags: eph,
    });
  }
  app.dropSession(session.nonce);
  const res = await app.finalizeSubmission(client, sub.guild, session);
  if (res.error) return sub.reply({ embeds: [embeds.error(res.error)], flags: eph });
  const c = app.cfg(sub.guild.id);
  return sub.reply({
    embeds: [embeds.success(`your **${form.name}** application was submitted as **#${res.sub.id}** ♡\n-# staff will review it${c.reviewChannel ? ` in <#${c.reviewChannel}>` : ''} and you'll get a DM with the result${c.dm ? '' : ' (DMs are off, so check back here)'}`)],
    flags: eph,
  });
}

async function collectPage(i, session, form, client) {
  const modal = app.pageModal(form, session, session.page);
  await i.showModal(modal);
  const sub = await i.awaitModalSubmit({
    time: Math.min(app.MODAL_WAIT_MS, app.sessionLeftMs(session)),
    filter: (m) => m.customId === modal.data.custom_id && m.user.id === session.userId,
  }).catch(() => null);
  if (!sub) {
    app.dropSession(session.nonce);
    await i.followUp({ embeds: [embeds.warn(`your **${form.name}** application timed out — start again from the panel if you still want to apply.`)], flags: eph }).catch(() => {});
    return;
  }
  await handlePageSubmit(sub, session, form, client);
}

/** start (or restart) an application from the panel dropdown */
async function startApplication(i, client, form) {
  const c = app.cfg(i.guild.id);
  if (!form.open) return i.reply({ embeds: [embeds.warn(`**${form.name}** isn't accepting applications right now.`)], flags: eph });
  if (app.pendingFor(c, form.id, i.user.id)) {
    return i.reply({ embeds: [embeds.warn(`you already have a pending **${form.name}** application — wait for a decision first.`)], flags: eph });
  }
  if (!form.questions.length) return i.reply({ embeds: [embeds.warn(`**${form.name}** has no questions yet — ask staff to add some.`)], flags: eph });
  // restart any stale in-progress attempt for this form
  for (const [nonce, s] of app.sessions) {
    if (s.guildId === i.guild.id && s.userId === i.user.id && s.formId === form.id) app.dropSession(nonce);
  }
  const session = app.newSession(i.guild.id, i.user.id, form.id);
  await collectPage(i, session, form, client);
}

// ---------- panel dropdown (select menus need their own listener) ----------
async function onPanelSelect(client, i) {
  if (!i.isStringSelectMenu?.() || !i.customId.startsWith('app:panel:')) return;
  if (i.guildId && !isModuleOn(i.guildId, app.MODULE_KEY)) return;
  const c = app.cfg(i.guild.id);
  const form = app.formById(c, i.values[0]);
  if (!form) return i.reply({ embeds: [embeds.error('that application no longer exists.')], flags: eph });
  await startApplication(i, client, form);
}

// ---------- commands ----------
const commands = [
  {
    section: 'tickets', // staff menu: sits with tickets (Tickets & Appeals)
    slash: false,
    aliases: ['app', 'applications'],
    data: new SlashCommandBuilder().setName('application').setDescription('staff application forms, panels and reviews')
      .addSubcommand((s) => s.setName('help').setDescription('show the applications help page'))
      .addSubcommand((s) => s.setName('create').setDescription('create an application form')
        .addStringOption((o) => o.setName('name').setDescription('one-word form name, e.g. Moderator').setRequired(true).setMaxLength(32))
        .addStringOption((o) => o.setName('emoji').setDescription('emoji for the form (optional)').setMaxLength(64))
        .addStringOption((o) => o.setName('description').setDescription('what this application is for').setMaxLength(500)))
      .addSubcommand((s) => s.setName('addquestion').setDescription('add a question to a form (up to 25)')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32))
        .addStringOption((o) => o.setName('question').setDescription('the question (max 100 characters)').setRequired(true).setMaxLength(100)))
      .addSubcommand((s) => s.setName('removequestion').setDescription('remove a question from a form')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32))
        .addIntegerOption((o) => o.setName('number').setDescription('question number (see n!application list)').setRequired(true).setMinValue(1).setMaxValue(25)))
      .addSubcommand((s) => s.setName('rename').setDescription('rename a form')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32))
        .addStringOption((o) => o.setName('name').setDescription('new one-word name').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('setemoji').setDescription("change a form's emoji")
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32))
        .addStringOption((o) => o.setName('emoji').setDescription('new emoji').setRequired(true).setMaxLength(64)))
      .addSubcommand((s) => s.setName('setdesc').setDescription("change a form's description")
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32))
        .addStringOption((o) => o.setName('description').setDescription('new description').setRequired(true).setMaxLength(500)))
      .addSubcommand((s) => s.setName('addrole').setDescription('grant a role when this form is approved')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32))
        .addRoleOption((o) => o.setName('role').setDescription('role to grant').setRequired(true)))
      .addSubcommand((s) => s.setName('removerole').setDescription('stop granting a role on approval')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32))
        .addRoleOption((o) => o.setName('role').setDescription('role to remove').setRequired(true)))
      .addSubcommand((s) => s.setName('delete').setDescription('delete a form (submissions are kept)')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('list').setDescription('list all application forms'))
      .addSubcommand((s) => s.setName('open').setDescription('start accepting applications for a form')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('close').setDescription('stop accepting applications for a form')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('postpanel').setDescription('post the applications panel here (or in a channel)')
        .addChannelOption((o) => o.setName('channel').setDescription('where to post it (default: here)')))
      .addSubcommand((s) => s.setName('panels').setDescription('list posted application panels'))
      .addSubcommand((s) => s.setName('deletepanel').setDescription('delete a posted panel')
        .addStringOption((o) => o.setName('panel').setDescription('panel id (see n!application panels)').setRequired(true).setMaxLength(32)))
      .addSubcommand((s) => s.setName('setreview').setDescription('set the channel review cards are posted in')
        .addChannelOption((o) => o.setName('channel').setDescription('the review channel').setRequired(true)))
      .addSubcommand((s) => s.setName('settings').setDescription('view settings, or turn result DMs on/off')
        .addBooleanOption((o) => o.setName('dm').setDescription('DM applicants when their application is decided')))
      .addSubcommand((s) => s.setName('addreviewer').setDescription('let a role approve / deny applications')
        .addRoleOption((o) => o.setName('role').setDescription('reviewer role').setRequired(true)))
      .addSubcommand((s) => s.setName('removereviewer').setDescription('remove a reviewer role')
        .addRoleOption((o) => o.setName('role').setDescription('reviewer role').setRequired(true)))
      .addSubcommand((s) => s.setName('review').setDescription('view or decide a submission')
        .addIntegerOption((o) => o.setName('id').setDescription('submission number, e.g. 3').setRequired(true).setMinValue(1))
        .addStringOption((o) => choice(o, 'decision', 'approve or deny it', ['approve', 'deny']).setRequired(false))
        .addStringOption((o) => o.setName('reason').setDescription('note for the applicant (shown in their DM)').setMaxLength(500)))
      .addSubcommand((s) => s.setName('submissions').setDescription('list submissions, optionally for one form / status')
        .addStringOption((o) => o.setName('form').setDescription('form id or name').setMaxLength(32))
        .addStringOption((o) => choice(o, 'status', 'filter by status', ['pending', 'approved', 'denied', 'all']).setRequired(false))),

    async execute(i, client) {
      if (i.guildId && !isModuleOn(i.guild.id, app.MODULE_KEY)) {
        return i.reply({ embeds: [embeds.warn('the **Applications** module is turned off in this server — a staff member can turn it on with `n!setup`')], flags: eph });
      }
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'application');
      const c = app.cfg(i.guild.id);
      const err = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const needForm = () => {
        const f = app.formById(c, i.options.getString('form'));
        if (!f) { err('no form with that id or name — see `n!application list`.'); return null; }
        return f;
      };

      // ---- manage (ManageGuild): everything that creates / changes forms, panels or settings
      const manageSubs = new Set(['create', 'addquestion', 'removequestion', 'rename', 'setemoji', 'setdesc',
        'addrole', 'removerole', 'delete', 'open', 'close', 'postpanel', 'deletepanel',
        'setreview', 'addreviewer', 'removereviewer']);
      if (manageSubs.has(sub) && !app.canManage(i.member)) {
        return err('you need the **Manage Server** permission to manage applications.');
      }
      // ---- review (reviewer roles or ManageGuild)
      if ((sub === 'review' || sub === 'submissions') && !app.isReviewer(i.member, c)) {
        return err('only reviewers can do that — ask staff to add your role with `n!application addreviewer @role`.');
      }

      if (sub === 'create') {
        if (c.forms.length >= app.MAX_FORMS) return err(`you already have ${app.MAX_FORMS} applications — delete one first.`);
        const name = i.options.getString('name', true);
        if (app.formById(c, name)) return err(`there is already an application called "${name}".`);
        let emoji = i.options.getString('emoji');
        let description = i.options.getString('description');
        // prefix quirk: `create Moderator Staff applications` reads "Staff" as the
        // emoji slot — fold it back into the description when it isn't an emoji.
        if (emoji && !app.looksLikeEmoji(emoji)) {
          description = description ? `${emoji} ${description}` : emoji;
          emoji = null;
        }
        const form = {
          id: `f${c.nextForm++}`, name, emoji: emoji ?? null, description: description ?? null,
          questions: [], roleIds: [], open: true, createdBy: i.user.id, createdAt: Date.now(),
        };
        c.forms.push(form);
        db.save();
        await app.refreshPanels(client, i.guild.id).catch(() => {});
        return ok(`application **${name}** created (\`${form.id}\`)\n-# add questions with \`n!application addquestion ${form.id} <question>\` ・ grant a role on approval with \`n!application addrole ${form.id} @role\` ・ post it with \`n!application postpanel\``);
      }

      if (sub === 'addquestion') {
        const form = needForm(); if (!form) return;
        if (form.questions.length >= app.MAX_QUESTIONS) return err(`**${form.name}** already has ${app.MAX_QUESTIONS} questions.`);
        const q = i.options.getString('question', true).trim();
        if (q.length > app.MAX_QUESTION_LEN) return err(`questions are max ${app.MAX_QUESTION_LEN} characters (that one is ${q.length}).`);
        form.questions.push(q);
        db.save();
        await app.refreshPanels(client, i.guild.id).catch(() => {});
        return ok(`question ${form.questions.length} added to **${form.name}**\n-# ${q}`);
      }

      if (sub === 'removequestion') {
        const form = needForm(); if (!form) return;
        const n = i.options.getInteger('number', true);
        if (n > form.questions.length) return err(`**${form.name}** only has ${form.questions.length} question${form.questions.length === 1 ? '' : 's'}.`);
        const [removed] = form.questions.splice(n - 1, 1);
        db.save();
        await app.refreshPanels(client, i.guild.id).catch(() => {});
        return ok(`removed question ${n} from **${form.name}**\n-# ${removed}`);
      }

      if (sub === 'rename') {
        const form = needForm(); if (!form) return;
        const name = i.options.getString('name', true);
        if (app.formById(c, name) && app.formById(c, name).id !== form.id) return err(`there is already an application called "${name}".`);
        const old = form.name;
        form.name = name;
        db.save();
        await app.refreshPanels(client, i.guild.id).catch(() => {});
        return ok(`renamed **${old}** to **${name}**`);
      }

      if (sub === 'setemoji') {
        const form = needForm(); if (!form) return;
        const emoji = i.options.getString('emoji', true);
        if (!app.looksLikeEmoji(emoji)) return err(`"${emoji}" doesn't look like an emoji — use a unicode emoji or a custom one like <:name:id>.`);
        form.emoji = emoji;
        db.save();
        await app.refreshPanels(client, i.guild.id).catch(() => {});
        return ok(`**${form.name}** emoji is now ${emoji}`);
      }

      if (sub === 'setdesc') {
        const form = needForm(); if (!form) return;
        form.description = i.options.getString('description', true);
        db.save();
        await app.refreshPanels(client, i.guild.id).catch(() => {});
        return ok(`**${form.name}** description updated`);
      }

      if (sub === 'addrole' || sub === 'removerole') {
        const form = needForm(); if (!form) return;
        const role = i.options.getRole('role', true);
        if (sub === 'addrole') {
          if (form.roleIds.includes(role.id)) return err(`**${form.name}** already grants <@&${role.id}> on approval.`);
          form.roleIds.push(role.id);
          db.save();
          return ok(`**${form.name}** will now grant <@&${role.id}> when approved`);
        }
        if (!form.roleIds.includes(role.id)) return err(`**${form.name}** doesn't grant <@&${role.id}>.`);
        form.roleIds = form.roleIds.filter((id) => id !== role.id);
        db.save();
        return ok(`**${form.name}** will no longer grant <@&${role.id}>`);
      }

      if (sub === 'delete') {
        const form = needForm(); if (!form) return;
        c.forms = c.forms.filter((f) => f.id !== form.id);
        for (const [nonce, s] of app.sessions) if (s.formId === form.id && s.guildId === i.guild.id) app.dropSession(nonce);
        db.save();
        await app.refreshPanels(client, i.guild.id).catch(() => {});
        return ok(`application **${form.name}** deleted — past submissions are kept for review.`);
      }

      if (sub === 'list') {
        if (!c.forms.length) return i.reply({ embeds: [embeds.warn('no applications yet — make one with `n!application create <name>`.')], flags: eph });
        const lines = c.forms.map((f) => {
          const pending = Object.values(c.submissions).filter((s) => s.formId === f.id && s.status === 'pending').length;
          return `${f.emoji ? `${f.emoji} ` : ''}**${f.name}** ・ \`${f.id}\` ・ ${f.open ? 'open' : 'closed'}\n-# ${f.questions.length} / ${app.MAX_QUESTIONS} questions${f.roleIds.length ? ` ・ grants ${f.roleIds.map((r) => `<@&${r}>`).join(' ')}` : ''}${f.description ? ` ・ ${f.description.slice(0, 60)}` : ''}${pending ? ` ・ **${pending} pending**` : ''}`;
        });
        return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`📝 applications · ${c.forms.length} / ${app.MAX_FORMS}`).setDescription(lines.join('\n'))] });
      }

      if (sub === 'open' || sub === 'close') {
        const form = needForm(); if (!form) return;
        form.open = sub === 'open';
        db.save();
        await app.refreshPanels(client, i.guild.id).catch(() => {});
        return ok(form.open ? `**${form.name}** is now accepting applications` : `**${form.name}** is closed — members can't start new applications`);
      }

      if (sub === 'postpanel') {
        if (!c.forms.some((f) => f.open)) return err('no applications are open — create one and add questions first.');
        const channel = i.options.getChannel('channel') ?? i.channel;
        const panel = { id: `p${c.nextPanel++}`, formIds: null, channelId: channel.id, messageId: null, title: '📝 applications', description: null };
        let msg;
        try { msg = await app.postPanel(channel, c, panel); }
        catch { return err("i couldn't post that panel — check the channel and my permissions there."); }
        panel.messageId = msg.id;
        c.panels.push(panel);
        db.save();
        return ok(`applications panel posted in ${channel}\n-# panel id: \`${panel.id}\` ・ it lists every open application — new forms appear automatically`);
      }

      if (sub === 'panels') {
        if (!c.panels.length) return i.reply({ embeds: [embeds.warn('no panels posted yet — use `n!application postpanel`.')], flags: eph });
        const lines = c.panels.map((p) => `**${p.id}** ・ <#${p.channelId}>\n-# ${p.messageId ? `[jump to panel](https://discord.com/channels/${i.guild.id}/${p.channelId}/${p.messageId})` : 'message missing'} · lists every open application`);
        return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`📝 application panels · ${c.panels.length}`).setDescription(lines.join('\n'))] });
      }

      if (sub === 'deletepanel') {
        const panel = app.panelById(c, i.options.getString('panel', true));
        if (!panel) return err('no panel with that id — see `n!application panels`.');
        c.panels = c.panels.filter((p) => p.id !== panel.id);
        db.save();
        const ch = await i.guild.channels.fetch(panel.channelId).catch(() => null);
        await ch?.messages.fetch(panel.messageId).then((m) => m.delete().catch(() => {})).catch(() => {});
        return ok(`panel **${panel.id}** deleted.`);
      }

      if (sub === 'setreview') {
        const channel = i.options.getChannel('channel', true);
        c.reviewChannel = channel.id;
        db.save();
        const posted = await app.postPendingCards(client, i.guild, c).catch(() => 0);
        return ok(`review cards will go to ${channel}${posted ? `\n-# posted ${posted} pending review card${posted === 1 ? '' : 's'} that were waiting` : ''}`);
      }

      if (sub === 'settings') {
        const dm = i.options.getBoolean('dm');
        if (dm !== null && dm !== undefined) { c.dm = dm; db.save(); }
        const e = new EmbedBuilder().setColor(colors.main).setTitle('📝 application settings')
          .setDescription([
            `**review channel** ・ ${c.reviewChannel ? `<#${c.reviewChannel}>` : 'not set — run `n!application setreview #channel`'}`,
            `**reviewer roles** ・ ${c.reviewerRoles.length ? c.reviewerRoles.map((r) => `<@&${r}>`).join(' ') : 'none — only Manage Server staff can review'}`,
            `**result DMs** ・ ${c.dm ? 'on' : 'off'}`,
            `**forms** ・ ${c.forms.length} / ${app.MAX_FORMS}`,
            `**stored submissions** ・ ${Object.keys(c.submissions).length} / ${app.MAX_SUBMISSIONS}`,
            '',
            '-# reviewers approve / deny from the review card buttons, or with `n!application review <id> approve|deny [reason]`',
          ].join('\n'));
        return i.reply({ embeds: [e] });
      }

      if (sub === 'addreviewer' || sub === 'removereviewer') {
        const role = i.options.getRole('role', true);
        if (sub === 'addreviewer') {
          if (c.reviewerRoles.includes(role.id)) return err(`<@&${role.id}> is already a reviewer role.`);
          c.reviewerRoles.push(role.id);
          db.save();
          return ok(`<@&${role.id}> can now review applications`);
        }
        if (!c.reviewerRoles.includes(role.id)) return err(`<@&${role.id}> isn't a reviewer role.`);
        c.reviewerRoles = c.reviewerRoles.filter((id) => id !== role.id);
        db.save();
        return ok(`<@&${role.id}> can no longer review applications`);
      }

      if (sub === 'review') {
        const s = app.submissionById(c, i.options.getInteger('id', true));
        if (!s) return err("i can't find that submission — see `n!application submissions`.");
        const decision = i.options.getString('decision');
        if (!decision) {
          const form = app.formById(c, s.formId);
          return i.reply({ embeds: app.reviewEmbeds(s, form), components: [app.reviewRow(s)], flags: eph });
        }
        if (decision !== 'approve' && decision !== 'deny') return err('decision must be `approve` or `deny`.');
        const res = await app.decide(client, i.guild, c, s, decision === 'approve' ? 'approved' : 'denied', i.user, i.options.getString('reason'));
        if (res.error) return err(res.error);
        return ok(`application **#${s.id}** (${s.formName}) → **${s.status}**${res.notes.length ? `\n-# ⚠ ${res.notes.join(' ・ ')}` : ''}`);
      }

      if (sub === 'submissions') {
        let formArg = i.options.getString('form');
        let status = i.options.getString('status');
        // `n!application submissions pending` — the status word landed in the form slot
        if (formArg && !status && ['pending', 'approved', 'denied', 'all'].includes(formArg.toLowerCase())) {
          status = formArg.toLowerCase(); formArg = null;
        }
        let rows = Object.values(c.submissions).sort((a, b) => b.id - a.id);
        if (formArg) {
          const form = app.formById(c, formArg);
          if (!form) return err(`no form called "${formArg}" — see \`n!application list\`.`);
          rows = rows.filter((s) => s.formId === form.id);
        }
        if (status && status !== 'all') rows = rows.filter((s) => s.status === status);
        if (!rows.length) return i.reply({ embeds: [embeds.warn('no submissions match that.'), ], flags: eph });
        const lines = rows.slice(0, 10).map((s) => `${statusEmoji[s.status]} **#${s.id}** ・ ${s.formName} ・ <@${s.userId}>\n-# ${s.status}${s.decidedBy ? ` by <@${s.decidedBy}>` : ''} ・ <t:${Math.floor(s.createdAt / 1000)}:R>`);
        if (rows.length > 10) lines.push(`-# and ${rows.length - 10} more…`);
        return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`📝 submissions · ${rows.length}`).setDescription(lines.join('\n'))] });
      }

      return err('unknown application action.');
    },
  },
];

// ---------- buttons (centrally routed: any customId starting `app:`) ----------
const buttons = {
  app: async (i, client) => {
    client ??= i.client;
    if (i.guildId && !isModuleOn(i.guild.id, app.MODULE_KEY)) {
      return i.reply({ embeds: [embeds.warn('the **Applications** module is turned off in this server.')], flags: eph });
    }
    const [, action, arg] = String(i.customId).split(':');
    const c = app.cfg(i.guild.id);

    if (action === 'next' || action === 'cancel') {
      const session = app.getSession(arg);
      if (action === 'cancel') {
        if (session) app.dropSession(arg);
        return i.update({ embeds: [embeds.make(colors.lilac, 'application cancelled — nothing was submitted. Start again from the panel any time ♡')], components: [] }).catch(() => {});
      }
      if (!session) return i.reply({ embeds: [embeds.warn('that application expired (30 minutes) — start again from the panel.')], flags: eph });
      if (session.userId !== i.user.id) return i.reply({ embeds: [embeds.warn('that Continue button is for someone else~')], flags: eph });
      const form = app.formById(c, session.formId);
      if (!form) { app.dropSession(arg); return i.reply({ embeds: [embeds.error('that application no longer exists.')], flags: eph }); }
      if (!form.open) return i.reply({ embeds: [embeds.warn(`**${form.name}** closed while you were applying — your answers weren't submitted.`)], flags: eph });
      await collectPage(i, session, form, client);
      return;
    }

    if (action === 'approve' || action === 'deny') {
      const s = app.submissionById(c, Number(arg));
      if (!s) return i.reply({ embeds: [embeds.error('that submission no longer exists.')], flags: eph });
      if (!app.isReviewer(i.member, c)) {
        return i.reply({ embeds: [embeds.error('only reviewers can decide applications.')], flags: eph });
      }
      if (s.status !== 'pending') return i.reply({ embeds: [embeds.warn(`application #${s.id} was already **${s.status}**.`)], flags: eph });
      if (action === 'approve') {
        const res = await app.decide(client, i.guild, c, s, 'approved', i.user, null);
        if (res.error) return i.reply({ embeds: [embeds.error(res.error)], flags: eph });
        return i.reply({ embeds: [embeds.success(`application **#${s.id}** approved${res.notes.length ? `\n-# ⚠ ${res.notes.join(' ・ ')}` : ''}`)], flags: eph });
      }
      // deny asks for an optional reason in a modal, then decides
      const nonce = Math.random().toString(36).slice(2, 10);
      const modal = new ModalBuilder().setCustomId(`app:denym:${s.id}:${nonce}`).setTitle(`Deny application #${s.id}`)
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('app:reason').setLabel('Reason (optional)')
            .setPlaceholder('shown to the applicant in their DM').setStyle(TextInputStyle.Paragraph)
            .setRequired(false).setMaxLength(500),
        ));
      await i.showModal(modal);
      const sub = await i.awaitModalSubmit({ time: 5 * 60_000, filter: (m) => m.customId === modal.data.custom_id && m.user.id === i.user.id }).catch(() => null);
      if (!sub) return; // reviewer walked away — card stays pending
      const res = await app.decide(client, i.guild, c, s, 'denied', i.user, sub.fields.getTextInputValue('app:reason') || null);
      if (res.error) return sub.reply({ embeds: [embeds.error(res.error)], flags: eph });
      return sub.reply({ embeds: [embeds.success(`application **#${s.id}** denied`)], flags: eph });
    }
    return i.reply({ embeds: [embeds.error('unknown application button.')], flags: eph });
  },
};

// ---------- events (panel dropdowns — same pattern as lib/roles.js) ----------
const events = {
  [Events.InteractionCreate]: (client, i) => onPanelSelect(client, i),
};

module.exports = { category: 'staff', commands, buttons, events };
