/**
 * Shared ticket logic for NOVI's ticket system (src/commands/tickets.js).
 *
 * Settings live in the existing per-guild ticket config in data/db.json
 * (db.guild(id).tickets) — new keys are filled in lazily by ensureConfig(),
 * so servers with the old 4-field config keep working and nothing is wiped.
 *
 * Per-ticket runtime state (last activity) lives in memory; durable state
 * (owner, panel, claimed-by, status, reason, form answers) lives in
 * t.records[channelId] and in the channel topic.
 *
 * Events: the command module exports `events` (clientReady + messageCreate)
 * which src/index.js already wires up via the loader — no shared-file
 * change is needed for the inactivity / auto-close / auto-delete sweep.
 */
const {
  ChannelType, PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, AttachmentBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const { fill } = require('./vars');
const { isModuleOn } = require('./modules');
const access = require('./access');
const { colors } = require('./theme');

const TICKET_PERMS = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
const MAX_PANELS = 15;
const MAX_FORM_QUESTIONS = 5;
const MAX_QUESTION_LEN = 45; // Discord modal label limit
const SWEEP_MS = 60_000;

/** channelId -> timestamp of the last message / ticket action (in-memory) */
const activity = new Map();
/** channelIds already warned about inactivity (reset on new activity) */
const warned = new Set();

const isTicket = (ch) => ch?.topic?.startsWith('ticket:');
const ownerOf = (ch) => ch.topic.split(' ')[0].slice(7);
const hasRole = (member, id) => !!id && !!member?.roles?.cache?.has(id);

/** fill in every newer setting key so old configs keep working */
function ensureConfig(t) {
  t.count ??= 0;
  t.supportRole ??= null;
  t.traineeRole ??= null;
  t.category ??= null;
  t.logChannel ??= null;
  t.panels ??= [];
  t.forms ??= [];
  t.blacklist ??= [];
  t.nextPanel ??= 1;
  t.nextForm ??= 1;
  t.timers ??= { warnAfter: 0, closeAfter: 0, deleteAfter: 60 };
  t.timers.warnAfter ??= 0;
  t.timers.closeAfter ??= 0;
  t.timers.deleteAfter ??= 60;
  t.records ??= {};
  t.stats ??= { opened: 0, closed: 0, claims: {} };
  t.stats.opened ??= 0;
  t.stats.closed ??= 0;
  t.stats.claims ??= {};
  t.stats.reopened ??= 0;
  t.stats.closes ??= {};
  t.stats.totalCloseMs ??= 0;
  t.stats.closeCount ??= 0;
  t.stats.byPanel ??= {};
  t.staffProfiles ??= {};
  return t;
}

/** staff for ticket purposes: any mod perm, or the support / trainee role */
const isTicketStaff = (member, t) =>
  access.isStaff(member) || hasRole(member, t.supportRole) || hasRole(member, t.traineeRole);

const panelById = (t, idOrName) => {
  if (!idOrName) return null;
  const q = String(idOrName).toLowerCase();
  return t.panels.find((p) => p.id === q || p.name.toLowerCase() === q) ?? null;
};
const formById = (t, idOrName) => {
  if (!idOrName) return null;
  const q = String(idOrName).toLowerCase();
  return t.forms.find((f) => f.id === q || f.name.toLowerCase() === q) ?? null;
};

/** durable per-ticket record, created on demand (also rebuilds after restart) */
function recordFor(t, ch) {
  const rec = (t.records[ch.id] ??= {
    owner: ownerOf(ch), panelId: null, status: ch.topic?.includes(' ・ closed') ? 'closed' : 'open',
    createdAt: ch.createdTimestamp ?? Date.now(), claimedBy: null, reason: null,
    answers: null, name: ch.name, welcomeMsgId: null, closedAt: null, closedBy: null,
    lastActivity: null,
  });
  rec.owner ??= ownerOf(ch);
  rec.status ??= 'open';
  return rec;
}

const noteActivity = (channelId) => {
  activity.set(channelId, Date.now());
  warned.delete(channelId);
};

/** buttons shown on the ticket's welcome message — outside the embed */
function ticketRow(status, claimedBy) {
  const row = new ActionRowBuilder();
  if (status === 'closed') {
    row.addComponents(
      new ButtonBuilder().setCustomId('ticket:reopen').setLabel('reopen ticket').setEmoji('🔓').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('ticket:delete').setLabel('delete ticket').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
    );
  } else if (claimedBy) {
    row.addComponents(
      new ButtonBuilder().setCustomId('ticket:unclaim').setLabel('unclaim').setEmoji('🙋').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('ticket:close').setLabel('close ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger),
    );
  } else {
    row.addComponents(
      new ButtonBuilder().setCustomId('ticket:claim').setLabel('claim').setEmoji('✋').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('ticket:close').setLabel('close ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger),
    );
  }
  return row;
}

/** refresh the welcome message's buttons after claim / close / reopen */
async function refreshTicketButtons(ch, rec) {
  if (!rec.welcomeMsgId) return false;
  try {
    const msg = await ch.messages.fetch(rec.welcomeMsgId);
    await msg.edit({ components: [ticketRow(rec.status, rec.claimedBy)] });
    return true;
  } catch { return false; }
}

/** why this person can't open a ticket right now, or null if they can */
function canOpenTicket(guild, user, t) {
  if (t.blacklist.includes(user.id)) return 'you are blocked from opening tickets in this server.';
  const existing = guild.channels.cache.find((c) => c.topic?.startsWith(`ticket:${user.id} `));
  if (existing) return `you already have a ticket open: ${existing}`;
  return null;
}

/** post a panel message (embed + button row) into a channel */
async function postPanel(channel, panel) {
  // the classic panel keeps the plain `ticket:open` id old panels already use
  const customId = panel.id === 'default' ? 'ticket:open' : `ticket:open:${panel.id}`;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(customId).setLabel(panel.button ?? 'open a ticket')
      .setEmoji(panel.emoji || '🎫').setStyle(ButtonStyle.Primary),
  );
  return channel.send({ embeds: [embeds.make(colors.main, panel.description, panel.title)], components: [row] });
}

/** the classic single panel (what the old /ticket panel posted) */
const defaultPanel = (t) => ({
  id: 'default', name: 'support', title: '🎫 support',
  description: 'need a hand? press the button below and a private channel will open just for you and our team ♡',
  category: t.category, supportRole: t.supportRole, formId: null, emoji: '🎫', button: 'open a ticket',
});

/** modal shown when a panel has a form attached (max 5 questions) */
function formModal(form, panel, interactionId) {
  const modal = new ModalBuilder()
    .setCustomId(`ticket:form:${panel.id}:${interactionId}`)
    .setTitle(form.name.slice(0, 45));
  for (const [n, q] of form.questions.entries()) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(`ticket:q${n}`).setLabel(q.slice(0, MAX_QUESTION_LEN))
        .setStyle(TextInputStyle.Short).setRequired(n === 0).setMaxLength(1000),
    ));
  }
  return modal;
}

/** create the ticket channel + welcome message. answers: [{q, a}] or null */
async function openTicket(client, guild, user, panel, answers) {
  const t = ensureConfig(db.guild(guild.id).tickets);
  const support = panel?.supportRole || t.supportRole;
  const supportId = support && guild.roles.cache.has(support) ? support : null;
  const traineeId = t.traineeRole && guild.roles.cache.has(t.traineeRole) ? t.traineeRole : null;
  const parent = panel?.category || t.category;
  const overwrites = [
    { id: guild.id, deny: [P.ViewChannel] },
    { id: user.id, allow: TICKET_PERMS },
    { id: client.user.id, allow: [...TICKET_PERMS, P.ManageChannels] },
  ];
  if (supportId) overwrites.push({ id: supportId, allow: TICKET_PERMS });
  if (traineeId) overwrites.push({ id: traineeId, allow: TICKET_PERMS });

  t.count++;
  db.save();
  let ch;
  try {
    ch = await guild.channels.create({
      name: `ticket-${String(t.count).padStart(4, '0')}`,
      type: ChannelType.GuildText,
      parent: parent && guild.channels.cache.has(parent) ? parent : null,
      topic: `ticket:${user.id} ・ opened by ${user.username}${panel ? ` ・ panel:${panel.id}` : ''}`,
      permissionOverwrites: overwrites,
    });
  } catch {
    t.count--;
    db.save();
    return { error: "i couldn't create your ticket — i might be missing **manage channels**." };
  }

  const rec = recordFor(t, ch);
  rec.panelId = panel?.id ?? null;
  rec.answers = answers?.length ? answers : null;
  rec.name = ch.name;

  const lines = [`hi ${user}, thanks for reaching out ♡`];
  if (panel?.description && panel.id !== 'default') {
    // panel descriptions support {variables} — ticket ones included
    const member = guild.members.cache.get(user.id) ?? await guild.members.fetch(user.id).catch(() => null);
    const ticket = {
      id: ch.id, case: t.count, channelId: ch.id, name: ch.name,
      ownerId: user.id, authorName: user.username, authorDisplay: member?.displayName ?? user.username,
      panelId: panel.id, panelName: panel.name ?? '', status: 'open', createdAt: rec.createdAt ?? Date.now(),
      claimedBy: null, closedAt: null, closedBy: null,
    };
    lines.push(fill(panel.description, member ?? { user, guild }, { channel: ch, ticket }));
  } else lines.push('tell us what you need and someone will be with you soon.');
  lines.push('', "-# press the button below when you're all done");
  const embed = embeds.make(colors.main, lines.join('\n'), '🎫 ticket opened');
  if (rec.answers) {
    for (const { q, a } of rec.answers) embed.addFields({ name: q.slice(0, 256), value: String(a || '—').slice(0, 1024) });
  }

  const msg = await ch.send({
    content: `${user}${supportId ? ` <@&${supportId}>` : ''}`,
    allowedMentions: { users: [user.id], roles: supportId ? [supportId] : [] },
    embeds: [embed],
    components: [ticketRow('open', null)],
  });
  rec.welcomeMsgId = msg.id;
  t.stats.opened++;
  t.stats.byPanel[panel?.id ?? 'default'] = (t.stats.byPanel[panel?.id ?? 'default'] ?? 0) + 1;
  noteActivity(ch.id);
  db.save();
  return { channel: ch, rec };
}

/** fetch up to 500 messages from a ticket, oldest first */
async function fetchTicketMessages(ch) {
  const all = [];
  let before;
  for (let n = 0; n < 5; n++) {
    const batch = await ch.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch?.size) break;
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return all.reverse();
}

const escHtml = (s) => String(s ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** pretty HTML transcript — sent alongside the .txt one */
function buildHtmlTranscript(messages, { ch, rec, closedBy }) {
  const owner = ownerOf(ch);
  const fmt = (ts) => (ts ? new Date(ts).toISOString().replace('T', ' ').slice(0, 19) : '—');
  const meta = [
    ['ticket', escHtml(ch.name)],
    ['owner', `<@${owner}>`],
    ['panel', escHtml(rec?.panelId ?? '—')],
    ['status', escHtml(rec?.status ?? 'open')],
    ['claimed by', rec?.claimedBy ? `<@${rec.claimedBy}>` : '—'],
    ['reason', escHtml(rec?.reason ?? '—')],
    ['opened', `${fmt(rec?.createdAt)} UTC`],
    ['closed', `${fmt(rec?.closedAt)} UTC`],
    ['closed by', escHtml(closedBy?.username ?? String(closedBy ?? '—'))],
    ['messages', String(messages.length)],
  ];
  const answers = (rec?.answers?.length ?? 0)
    ? `<h2>form answers</h2><dl>${rec.answers.map(({ q, a }) => `<dt>${escHtml(q)}</dt><dd>${escHtml(a)}</dd>`).join('')}</dl>` : '';
  const rows = messages.map((m) => {
    const body = escHtml(m.content).replaceAll('\n', '<br>') || '<i>(no text)</i>';
    const atts = [...m.attachments.values()].map((a) => (a.contentType?.startsWith('image/')
      ? `<div class="att"><img src="${escHtml(a.url)}" alt="${escHtml(a.name ?? 'image')}"></div>`
      : `<div class="att"><a href="${escHtml(a.url)}">${escHtml(a.name ?? a.url)}</a></div>`)).join('');
    return `<div class="msg"><div class="meta"><span class="author">${escHtml(m.author.username)}</span><span class="time">${fmt(m.createdTimestamp)} UTC</span></div><div class="text">${body}</div>${atts}</div>`;
  }).join('\n');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>transcript — ${escHtml(ch.name)}</title><style>
body{font-family:system-ui,-apple-system,sans-serif;background:#faf8ff;color:#2b2440;margin:0;padding:24px;max-width:760px}
h1{color:#7c5cff;font-size:22px;margin:0 0 4px}h2{color:#7c5cff;font-size:15px;margin:24px 0 8px}
.sub{color:#8a829e;font-size:13px;margin-bottom:16px}
table{border-collapse:collapse;font-size:13px}td{padding:3px 14px 3px 0;vertical-align:top}
td:first-child{color:#8a829e}.msg{background:#fff;border:1px solid #e8e2ff;border-radius:10px;padding:10px 12px;margin-bottom:8px}
.meta{font-size:12px;margin-bottom:4px}.author{font-weight:700;color:#7c5cff}.time{color:#8a829e;margin-left:8px}
.text{font-size:14px;line-height:1.45;word-break:break-word}.att img{max-width:100%;border-radius:8px;margin-top:6px}
.att a{font-size:12px;color:#7c5cff}dt{font-weight:700;font-size:13px}dd{margin:0 0 8px;font-size:13px}
</style></head><body><h1>🎫 ${escHtml(ch.name)}</h1><div class="sub">ticket transcript · NOVI</div>
<table>${meta.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>${answers}<h2>messages</h2>${rows || '<p><i>(empty)</i></p>'}</body></html>`;
}

/** .txt + .html transcripts to the log channel — same .txt format as before */
async function sendTranscript(guild, ch, closedBy, rec) {
  const t = ensureConfig(db.guild(guild.id).tickets);
  if (!t.logChannel) return;
  const log = await guild.channels.fetch(t.logChannel).catch(() => null);
  if (!log) return;
  const messages = await fetchTicketMessages(ch);
  const text = messages
    .map((m) => `[${m.createdAt.toISOString()}] ${m.author.username}: ${m.content}${m.attachments.size ? ' ' + [...m.attachments.values()].map((a) => a.url).join(' ') : ''}`)
    .join('\n');
  const html = buildHtmlTranscript(messages, { ch, rec, closedBy });
  const embed = embeds.make(colors.lilac, null, '🎫 ticket closed')
    .addFields(
      { name: 'ticket', value: ch.name, inline: true },
      { name: 'owner', value: `<@${ownerOf(ch)}>`, inline: true },
      { name: 'closed by', value: `${closedBy}`, inline: true },
    )
    .setTimestamp();
  if (rec?.claimedBy) embed.addFields({ name: 'claimed by', value: `<@${rec.claimedBy}>`, inline: true });
  if (rec?.reason) embed.addFields({ name: 'reason', value: rec.reason.slice(0, 1024) });
  if (rec?.answers?.length) {
    embed.addFields({ name: 'form answers', value: rec.answers.map(({ q, a }) => `**${q}** — ${a}`).join('\n').slice(0, 1024) });
  }
  log.send({
    embeds: [embed],
    files: [
      new AttachmentBuilder(Buffer.from(text || '(empty)'), { name: `${ch.name}.txt` }),
      new AttachmentBuilder(Buffer.from(html), { name: `${ch.name}.html` }),
    ],
  }).catch(() => {});
}

/**
 * Lock a ticket instead of deleting it, so it can be reopened.
 * Closed tickets are deleted by the sweep once timers.deleteAfter elapses
 * (default 60 minutes), or with /ticket delete / the delete button.
 */
async function closeTicket(client, guild, ch, closedBy, { auto = false, announce = false } = {}) {
  const t = ensureConfig(db.guild(guild.id).tickets);
  const rec = recordFor(t, ch);
  if (rec.status === 'closed') return { already: true, rec };
  rec.status = 'closed';
  rec.closedAt = Date.now();
  rec.closedBy = closedBy?.id ?? null;
  rec.lastActivity = Date.now();
  t.stats.closed++;
  t.stats.totalCloseMs += Math.max(Date.now() - (rec.createdAt ?? Date.now()), 0);
  t.stats.closeCount++;
  if (closedBy?.id) t.stats.closes[closedBy.id] = (t.stats.closes[closedBy.id] ?? 0) + 1;
  db.save();

  const ownerId = ownerOf(ch);
  await ch.permissionOverwrites.edit(ownerId, { SendMessages: false }).catch(() => {});
  const topic = ch.topic ?? '';
  if (!topic.includes(' ・ closed')) await ch.setTopic(`${topic} ・ closed`.slice(0, 1024)).catch(() => {});
  if (!ch.name.startsWith('closed-')) await ch.setName(`closed-${ch.name}`.slice(0, 100)).catch(() => {});
  await sendTranscript(guild, ch, closedBy ?? 'auto-close', rec);
  if (!(await refreshTicketButtons(ch, rec))) {
    await ch.send({
      embeds: [embeds.make(colors.lilac, '🔒 this ticket is closed — reopen it or delete it with the buttons below')],
      components: [ticketRow('closed', null)],
    }).catch(() => {});
  }
  if (announce) {
    await ch.send({
      embeds: [embeds.make(colors.lilac, `🔒 this ticket was closed automatically after ${t.timers.closeAfter} minutes without a reply.`)],
    }).catch(() => {});
  }
  return { rec };
}

async function reopenTicket(client, guild, ch, user) {
  const t = ensureConfig(db.guild(guild.id).tickets);
  const rec = recordFor(t, ch);
  if (rec.status !== 'closed') return { error: 'this ticket is not closed.' };
  rec.status = 'open';
  rec.closedAt = null;
  rec.closedBy = null;
  t.stats.reopened++;
  db.save();

  const ownerId = ownerOf(ch);
  await ch.permissionOverwrites.edit(ownerId, { SendMessages: true, ViewChannel: true }).catch(() => {});
  const topic = ch.topic ?? '';
  if (topic.includes(' ・ closed')) await ch.setTopic(topic.replace(' ・ closed', '').slice(0, 1024)).catch(() => {});
  if (ch.name.startsWith('closed-')) await ch.setName(ch.name.slice(7) || rec.name).catch(() => {});
  else if (rec.name && ch.name !== rec.name) await ch.setName(rec.name).catch(() => {});
  noteActivity(ch.id);
  if (!(await refreshTicketButtons(ch, rec))) {
    await ch.send({
      embeds: [embeds.make(colors.main, `🔓 this ticket was reopened by ${user} — welcome back ♡`)],
      components: [ticketRow('open', rec.claimedBy)],
    }).catch(() => {});
  } else {
    await ch.send({ embeds: [embeds.make(colors.main, `🔓 this ticket was reopened by ${user} — welcome back ♡`)] }).catch(() => {});
  }
  return { rec };
}

async function claimTicket(client, guild, ch, user) {
  const t = ensureConfig(db.guild(guild.id).tickets);
  const rec = recordFor(t, ch);
  if (rec.status === 'closed') return { error: 'this ticket is closed — reopen it first.' };
  if (rec.claimedBy === user.id) return { error: 'you already claimed this ticket.' };
  if (rec.claimedBy) return { error: `this ticket is already claimed by <@${rec.claimedBy}> — ask them to unclaim it first.` };
  rec.claimedBy = user.id;
  t.stats.claims[user.id] = (t.stats.claims[user.id] ?? 0) + 1;
  noteActivity(ch.id);
  db.save();
  // make sure the claimer can see the ticket even without the support role
  await ch.permissionOverwrites.edit(user.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true }).catch(() => {});
  await refreshTicketButtons(ch, rec);
  return { rec };
}

async function unclaimTicket(client, guild, ch, user) {
  const t = ensureConfig(db.guild(guild.id).tickets);
  const rec = recordFor(t, ch);
  if (!rec.claimedBy) return { error: 'nobody has claimed this ticket.' };
  const prev = rec.claimedBy;
  rec.claimedBy = null;
  noteActivity(ch.id);
  db.save();
  // drop the claimer's personal overwrite unless they still have a staff role
  const member = guild.members.cache.get(prev);
  if (member && !hasRole(member, t.supportRole) && !hasRole(member, t.traineeRole) && prev !== rec.owner) {
    await ch.permissionOverwrites.delete(prev).catch(() => {});
  }
  await refreshTicketButtons(ch, rec);
  return { rec, prev };
}

/** delete a closed ticket channel + drop its record */
async function deleteTicket(guild, ch, reason) {
  const t = ensureConfig(db.guild(guild.id).tickets);
  delete t.records[ch.id];
  activity.delete(ch.id);
  warned.delete(ch.id);
  db.save();
  await ch.delete(reason).catch(() => {});
}

// ---------- inactivity sweep ----------

/** one guild's tickets: warn / auto-close / auto-delete by the timers */
async function sweepGuild(client, guild) {
  if (!isModuleOn(guild.id, 'tickets')) return; // Batch 2 module gate
  const t = ensureConfig(db.guild(guild.id).tickets);
  const { warnAfter, closeAfter, deleteAfter } = t.timers;
  if (!warnAfter && !closeAfter && !deleteAfter) return;
  const now = Date.now();
  let dirty = false;
  for (const ch of guild.channels.cache.values()) {
    if (!isTicket(ch)) continue;
    const rec = recordFor(t, ch);
    if (rec.status === 'closed') {
      if (deleteAfter > 0 && rec.closedAt && now - rec.closedAt >= deleteAfter * 60_000) {
        await deleteTicket(guild, ch, 'ticket auto-delete').catch(() => {});
      }
      continue;
    }
    const last = activity.get(ch.id) ?? rec.lastActivity ?? ch.createdTimestamp ?? now;
    if (rec.lastActivity !== last) { rec.lastActivity = last; dirty = true; }
    const idleMin = (now - last) / 60_000;
    if (closeAfter > 0 && idleMin >= closeAfter) {
      await closeTicket(client, guild, ch, client.user, { auto: true, announce: true }).catch(() => {});
      dirty = true;
    } else if (warnAfter > 0 && idleMin >= warnAfter && !warned.has(ch.id)) {
      warned.add(ch.id);
      await ch.send({
        embeds: [embeds.warn(`this ticket has been quiet for ${warnAfter} minutes — reply soon or it will close automatically${closeAfter ? ` in ${Math.max(closeAfter - warnAfter, 1)} minutes` : ''}.`)],
      }).catch(() => {});
    }
  }
  if (dirty) db.save();
}

async function sweepTickets(client) {
  for (const guild of client.guilds.cache.values()) {
    await sweepGuild(client, guild).catch(() => {});
  }
}

/** start the 60s sweep once (ClientReady) + give live tickets a fresh grace period */
function startSweeps(client) {
  if (client._noviTicketSweep) return;
  client._noviTicketSweep = true;
  for (const guild of client.guilds.cache.values()) {
    for (const ch of guild.channels.cache.values()) {
      if (isTicket(ch) && !activity.has(ch.id)) activity.set(ch.id, Date.now());
    }
  }
  setInterval(() => sweepTickets(client).catch(() => {}), SWEEP_MS).unref?.();
}

/** MessageCreate: any message in a ticket counts as activity */
function noteMessage(msg) {
  if (!msg.guild || msg.author?.bot) return;
  if (!isModuleOn(msg.guild.id, 'tickets')) return; // Batch 2 module gate
  if (isTicket(msg.channel)) noteActivity(msg.channel.id);
}

const sanitizeChannelName = (name) =>
  (String(name).toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 100) || 'ticket');

// ---------- batch 2 extras: CSV export, staff profiles, panel moves, filtered lists ----------

/** rows for the CSV export, newest first — from durable records */
function listTicketRecords(t, { status = 'all', ownerId = null } = {}) {
  return Object.entries(t.records)
    .filter(([, r]) => (status === 'all' || r.status === status) && (!ownerId || r.owner === ownerId))
    .sort((a, b) => (b[1].createdAt ?? 0) - (a[1].createdAt ?? 0))
    .map(([id, rec]) => ({ id, rec }));
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/** CSV text for a set of ticket rows (from listTicketRecords) */
function ticketsToCsv(rows) {
  const head = ['channel_id', 'channel', 'owner_id', 'panel', 'status', 'claimed_by', 'reason', 'created_at', 'closed_at', 'closed_by'];
  const lines = rows.map(({ id, rec }) => [
    id, rec.name ?? '', rec.owner ?? '', rec.panelId ?? '', rec.status ?? 'open',
    rec.claimedBy ?? '', rec.reason ?? '',
    rec.createdAt ? new Date(rec.createdAt).toISOString() : '',
    rec.closedAt ? new Date(rec.closedAt).toISOString() : '',
    rec.closedBy ?? '',
  ].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n');
}

/** a staff member's ticket profile (bio), created on demand */
function staffProfile(t, userId) {
  return (t.staffProfiles[userId] ??= { bio: null, updatedAt: null });
}

function setStaffBio(t, userId, bio) {
  const p = staffProfile(t, userId);
  p.bio = bio || null;
  p.updatedAt = Date.now();
  db.save();
  return p;
}

/** claims / closes / currently-claimed tickets for one staff member */
function staffStats(t, userId) {
  return {
    claims: t.stats.claims[userId] ?? 0,
    closes: t.stats.closes[userId] ?? 0,
    claimedNow: Object.values(t.records).filter((r) => r.claimedBy === userId && r.status !== 'closed').length,
  };
}

/** everyone with a profile, a claim or a close — the staff directory */
function allStaffIds(t) {
  return [...new Set([
    ...Object.keys(t.staffProfiles),
    ...Object.keys(t.stats.claims),
    ...Object.keys(t.stats.closes),
  ])];
}

/** average time from open to close, in ms (null when nothing has closed yet) */
const avgCloseMs = (t) => (t.stats.closeCount > 0 ? Math.round(t.stats.totalCloseMs / t.stats.closeCount) : null);

/** move a ticket into another panel's category (and re-tag it to that panel) */
async function moveTicketToPanel(guild, ch, panel) {
  const t = ensureConfig(db.guild(guild.id).tickets);
  const rec = recordFor(t, ch);
  const categoryId = panel.category ?? t.category;
  if (!categoryId) return { error: 'that panel has no category set — give it one with /ticket panel create, or set a default with /ticket settings.' };
  const category = guild.channels.cache.get(categoryId);
  if (!category) return { error: "i can't find that panel's category any more." };
  try { await ch.setParent(categoryId); }
  catch { return { error: "i couldn't move that channel — i might be missing permissions in that category." }; }
  rec.panelId = panel.id;
  db.save();
  return { rec, category };
}

module.exports = {
  TICKET_PERMS, MAX_PANELS, MAX_FORM_QUESTIONS, MAX_QUESTION_LEN,
  isTicket, ownerOf, hasRole, isTicketStaff, ensureConfig, panelById, formById, recordFor,
  noteActivity, canOpenTicket, postPanel, defaultPanel, formModal,
  openTicket, closeTicket, reopenTicket, claimTicket, unclaimTicket, deleteTicket, sendTranscript,
  fetchTicketMessages, buildHtmlTranscript,
  listTicketRecords, ticketsToCsv, staffProfile, setStaffBio, staffStats, allStaffIds, avgCloseMs,
  moveTicketToPanel,
  ticketRow, refreshTicketButtons, sweepTickets, sweepGuild, startSweeps, noteMessage,
  sanitizeChannelName,
};
