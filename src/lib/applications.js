/**
 * Shared applications logic for NOVI's Spite-style application system
 * (src/commands/applications.js).
 *
 * Named forms (up to 25/server, up to 25 questions each, 100 chars per
 * question, answers up to 1,000 chars) are filled in through paginated
 * modals — 5 questions per page, a Continue button between pages, and a
 * 30-minute limit from the first page. Submissions are numbered per server
 * (#1, #2, …); a review card goes to the review channel with Approve /
 * Deny buttons, and approving grants the form's role(s) and DMs the
 * applicant when DMs are enabled.
 *
 * State lives lazily in db.guild(id).applications (nothing in db.js knows
 * the keys); in-progress answers live only in memory (sessions) and are
 * dropped after 30 minutes or a restart.
 */
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, StringSelectMenuBuilder, PermissionFlagsBits: P,
} = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const { colors } = require('./theme');
const { isModuleOn } = require('./modules');

const MODULE_KEY = 'applications';
const MAX_FORMS = 25;
const MAX_QUESTIONS = 25;
const MAX_QUESTION_LEN = 100;
const MAX_ANSWER_LEN = 1000;
const MAX_SUBMISSIONS = 500;
const PAGE_SIZE = 5; // Discord modals hold at most 5 inputs — one page per modal
const SESSION_MS = 30 * 60_000; // 30-minute limit for a whole application
const MODAL_WAIT_MS = 5 * 60_000; // how long one page's modal may sit open

/** fill in every newer setting key so old configs keep working */
function ensureConfig(a) {
  a ??= {};
  a.forms ??= [];
  a.panels ??= [];
  a.submissions ??= {};
  a.nextForm ??= 1;
  a.nextPanel ??= 1;
  a.nextSubmission ??= 1;
  a.reviewChannel ??= null;
  a.reviewerRoles ??= [];
  a.dm ??= true; // DM the applicant when their application is decided (and on submit)
  return a;
}
const cfg = (guildId) => {
  const g = db.guild(guildId);
  // assign back: ensureConfig() builds a fresh object when the key is
  // missing, and a detached copy would lose every mutation (and every
  // later cfg() call would see an empty config again).
  g.applications = ensureConfig(g.applications);
  return g.applications;
};

const formById = (c, idOrName) => {
  if (!idOrName) return null;
  const q = String(idOrName).toLowerCase();
  return c.forms.find((f) => f.id === q || f.name.toLowerCase() === q) ?? null;
};
const panelById = (c, idOrName) => {
  if (!idOrName) return null;
  const q = String(idOrName).toLowerCase();
  return c.panels.find((p) => p.id === q) ?? null;
};
const submissionById = (c, id) => c.submissions[Number(id)] ?? null;

/** staff who may create / manage forms: ManageGuild (per the brief) */
const canManage = (member) => !!member?.permissions?.has(P.ManageGuild);
/** staff who may review: ManageGuild, or any configured reviewer role */
const isReviewer = (member, c) =>
  canManage(member) || (c.reviewerRoles ?? []).some((r) => member?.roles?.cache?.has(r));

/** the applicant's still-open application for this form, if any */
const pendingFor = (c, formId, userId) =>
  Object.values(c.submissions).find((s) => s.formId === formId && s.userId === userId && s.status === 'pending') ?? null;

/** a unicode emoji, or a custom <:name:id> / <a:name:id> emoji — anything else is not an emoji */
const looksLikeEmoji = (s) => {
  if (!s) return false;
  if (/^<a?:[A-Za-z0-9_]+:\d+>$/.test(s)) return true;
  // a single grapheme-ish emoji (unicode emoji are 1–2 code points + modifiers)
  return [...s].length <= 4 && !/[A-Za-z0-9]/.test(s);
};

// ---------- in-progress sessions (memory only) ----------
/** nonce -> { nonce, guildId, userId, formId, answers: [], page, startedAt } */
const sessions = new Map();
let pruneTimer = null;
const pruneSessions = () => {
  const now = Date.now();
  for (const [k, s] of sessions) if (now - s.startedAt >= SESSION_MS) sessions.delete(k);
};
function newSession(guildId, userId, formId) {
  if (!pruneTimer) { pruneTimer = setInterval(pruneSessions, 60_000); pruneTimer.unref?.(); }
  pruneSessions();
  const nonce = Math.random().toString(36).slice(2, 10);
  const s = { nonce, guildId, userId, formId, answers: [], page: 0, startedAt: Date.now() };
  sessions.set(nonce, s);
  return s;
}
const getSession = (nonce) => {
  const s = sessions.get(nonce);
  if (!s) return null;
  if (Date.now() - s.startedAt >= SESSION_MS) { sessions.delete(nonce); return null; }
  return s;
};
const dropSession = (nonce) => sessions.delete(nonce);
const sessionLeftMs = (s) => Math.max(0, SESSION_MS - (Date.now() - s.startedAt));

// ---------- modals ----------
/** one page of a form as a modal (labels cap at 45 chars; the full question rides in the placeholder, max 100) */
function pageModal(form, session, page) {
  const qs = form.questions.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const modal = new ModalBuilder()
    .setCustomId(`app:m:${session.nonce}:${page}`)
    .setTitle(form.name.slice(0, 45));
  for (const [n, q] of qs.entries()) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId(`app:q${page * PAGE_SIZE + n}`)
        .setLabel(q.slice(0, 45))
        .setPlaceholder(q.slice(0, 100))
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(MAX_ANSWER_LEN),
    ));
  }
  return modal;
}
const totalPages = (form) => Math.max(1, Math.ceil(form.questions.length / PAGE_SIZE));

// ---------- panels ----------
function panelEmbed(c, panel) {
  const forms = (panel.formIds?.length ? panel.formIds.map((id) => formById(c, id)).filter(Boolean)
    : c.forms.filter((f) => f.open));
  const lines = forms.length
    ? forms.map((f) => `${f.emoji ? `${f.emoji} ` : ''}**${f.name}**${f.description ? ` — ${f.description}` : ''}\n-# ${f.questions.length} question${f.questions.length === 1 ? '' : 's'}${f.roleIds?.length ? ` ・ grants ${f.roleIds.map((r) => `<@&${r}>`).join(' ')}` : ''}`)
    : ['no applications are open right now — check back soon ♡'];
  return embeds.make(colors.main, lines.join('\n\n'), panel.title || '📝 applications')
    .setFooter({ text: 'pick an application below to apply' });
}
function panelRow(c, panel) {
  const forms = (panel.formIds?.length ? panel.formIds.map((id) => formById(c, id)).filter(Boolean)
    : c.forms.filter((f) => f.open)).slice(0, 25);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`app:panel:${panel.id}`)
    .setPlaceholder('Choose an application to apply for');
  if (!forms.length) menu.setDisabled(true).addOptions([{ label: 'No applications open', value: 'none', description: 'check back soon' }]);
  else {
    for (const f of forms) {
      const opt = { label: f.name.slice(0, 100), value: f.id, description: (f.description || `${f.questions.length} questions`).slice(0, 100) };
      if (f.emoji && looksLikeEmoji(f.emoji)) opt.emoji = f.emoji;
      menu.addOptions(opt);
    }
  }
  return new ActionRowBuilder().addComponents(menu);
}
async function postPanel(channel, c, panel) {
  return channel.send({ embeds: [panelEmbed(c, panel)], components: [panelRow(c, panel)] });
}
/** refresh every posted panel in this guild (after a form opens / closes / changes) */
async function refreshPanels(client, guildId) {
  const c = cfg(guildId);
  for (const panel of c.panels) {
    if (!panel.messageId || !panel.channelId) continue;
    const ch = await client.channels?.fetch?.(panel.channelId).catch(() => null);
    const msg = ch ? await ch.messages.fetch(panel.messageId).catch(() => null) : null;
    if (msg) await msg.edit({ embeds: [panelEmbed(c, panel)], components: [panelRow(c, panel)] }).catch(() => {});
  }
}

// ---------- review cards ----------
/**
 * Review card as one or more embeds. Discord caps an embed at 25 fields
 * and ~6,000 characters, so a 25-question form + header + decided-by
 * (29 fields) is chunked across embeds, each kept under ~5,800 chars so
 * full 1,000-char answers survive instead of being truncated.
 */
function reviewEmbeds(sub, form) {
  const color = sub.status === 'approved' ? colors.mint : sub.status === 'denied' ? colors.red : colors.main;
  const out = [];
  let cur = embeds.make(color, null, `📝 application #${sub.id} — ${form?.name ?? sub.formName}`);
  let len = String(cur.toJSON().title ?? '').length;
  let fields = 0;
  const push = () => { out.push(cur); cur = embeds.make(color, null, null); len = 0; fields = 0; };
  const add = (name, value) => {
    if (fields >= 25 || len + name.length + value.length > 5800) push();
    cur.addFields({ name, value });
    len += name.length + value.length;
    fields++;
  };
  add('applicant', `<@${sub.userId}> (${sub.userTag ?? sub.userId})`);
  add('status', sub.status);
  add('submitted', `<t:${Math.floor(sub.createdAt / 1000)}:R>`);
  for (const { q, a } of sub.answers) {
    add(q.slice(0, 256), String(a || '—').slice(0, 1024));
  }
  if (sub.decidedBy) {
    add('decided by', `<@${sub.decidedBy}>${sub.reason ? ` — ${sub.reason.slice(0, 500)}` : ''}`);
  }
  out.push(cur);
  return out;
}
/** first embed only (handy for single-embed contexts) */
const reviewEmbed = (sub, form) => reviewEmbeds(sub, form)[0];
function reviewRow(sub, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`app:approve:${sub.id}`).setLabel('Approve').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(disabled || sub.status !== 'pending'),
    new ButtonBuilder().setCustomId(`app:deny:${sub.id}`).setLabel('Deny').setEmoji('❌').setStyle(ButtonStyle.Danger).setDisabled(disabled || sub.status !== 'pending'),
  );
}
async function postReviewCard(client, guild, c, sub) {
  if (!c.reviewChannel) return null;
  const ch = await guild.channels.fetch(c.reviewChannel).catch(() => null);
  if (!ch?.send) return null;
  const form = formById(c, sub.formId);
  const msg = await ch.send({
    content: c.reviewerRoles.length ? c.reviewerRoles.map((r) => `<@&${r}>`).join(' ') : undefined,
    embeds: reviewEmbeds(sub, form), components: [reviewRow(sub)],
    allowedMentions: { roles: c.reviewerRoles },
  }).catch(() => null);
  if (msg) { sub.reviewChannelId = ch.id; sub.reviewMessageId = msg.id; db.save(); }
  return msg;
}
async function refreshReviewCard(client, guild, c, sub) {
  if (!sub.reviewMessageId || !sub.reviewChannelId) return;
  const ch = await guild.channels.fetch(sub.reviewChannelId).catch(() => null);
  const msg = ch ? await ch.messages.fetch(sub.reviewMessageId).catch(() => null) : null;
  if (!msg) return;
  const form = formById(c, sub.formId);
  await msg.edit({ embeds: reviewEmbeds(sub, form), components: [reviewRow(sub, true)] }).catch(() => {});
}
/** post review cards for pending submissions that never got one (e.g. review channel was just set) */
async function postPendingCards(client, guild, c) {
  let posted = 0;
  for (const sub of Object.values(c.submissions)) {
    if (sub.status === 'pending' && !sub.reviewMessageId) {
      if (await postReviewCard(client, guild, c, sub)) posted++;
    }
  }
  return posted;
}

// ---------- submissions ----------
/** enforce the 500-submission cap: oldest decided go first, oldest overall if none are decided */
async function pruneSubmissions(client, guild, c) {
  const ids = Object.keys(c.submissions).map(Number).sort((a, b) => a - b);
  while (ids.length > MAX_SUBMISSIONS) {
    const decided = ids.filter((id) => c.submissions[id].status !== 'pending');
    const victim = (decided.length ? decided : ids)[0];
    const sub = c.submissions[victim];
    delete c.submissions[victim];
    ids.splice(ids.indexOf(victim), 1);
    if (client && sub?.reviewMessageId && sub?.reviewChannelId) {
      const ch = await guild.channels.fetch(sub.reviewChannelId).catch(() => null);
      const msg = ch ? await ch.messages.fetch(sub.reviewMessageId).catch(() => null) : null;
      await msg?.delete().catch(() => {});
    }
  }
  db.save();
}

/** create the submission from a finished session, post its review card, DM the applicant */
async function finalizeSubmission(client, guild, session) {
  const c = cfg(guild.id);
  const form = formById(c, session.formId);
  if (!form) return { error: 'that application no longer exists.' };
  if (pendingFor(c, form.id, session.userId)) {
    return { error: `you already have a pending **${form.name}** application — wait for a decision first.` };
  }
  const answers = form.questions.map((q, n) => ({ q, a: (session.answers[n] ?? '').trim() || '—' }));
  const sub = {
    id: c.nextSubmission++, formId: form.id, formName: form.name,
    userId: session.userId, userTag: null, answers,
    status: 'pending', createdAt: Date.now(),
    decidedBy: null, decidedAt: null, reason: null,
    reviewChannelId: null, reviewMessageId: null,
  };
  try {
    const user = await client.users.fetch(session.userId).catch(() => null);
    sub.userTag = user?.tag ?? user?.username ?? null;
  } catch { /* keep the id — the card still works */ }
  c.submissions[sub.id] = sub;
  await pruneSubmissions(client, guild, c);
  db.save();
  await postReviewCard(client, guild, c, sub);
  // private confirmation with the submission id (best effort — DMs may be closed)
  if (c.dm) {
    const user = await client.users.fetch(session.userId).catch(() => null);
    await user?.send({ embeds: [embeds.make(colors.main, `your **${form.name}** application was submitted in **${guild.name}** — staff will review it and DM you the result.\n\n**submission id** ・ \`#${sub.id}\``, '📝 application submitted')] }).catch(() => {});
  }
  return { sub };
}

/** approve / deny a submission: roles on approve, DM the result, refresh the review card */
async function decide(client, guild, c, sub, decision, by, reason) {
  if (sub.status !== 'pending') return { error: `application #${sub.id} was already **${sub.status}**.` };
  const form = formById(c, sub.formId);
  sub.status = decision;
  sub.decidedBy = by.id;
  sub.decidedAt = Date.now();
  sub.reason = reason?.trim() ? reason.trim().slice(0, 500) : null;
  db.save();
  const notes = [];
  if (decision === 'approved' && form?.roleIds?.length) {
    const member = await guild.members.fetch(sub.userId).catch(() => null);
    if (!member) notes.push("couldn't give the role(s) — the applicant has left the server");
    else {
      for (const roleId of form.roleIds) {
        const role = guild.roles.cache.get(roleId);
        if (!role) { notes.push(`role <@&${roleId}> no longer exists`); continue; }
        await member.roles.add(role).catch(() => notes.push(`couldn't give <@&${roleId}> — check my role order / permissions`));
      }
    }
  }
  await refreshReviewCard(client, guild, c, sub);
  if (c.dm) {
    const user = await client.users.fetch(sub.userId).catch(() => null);
    const verdict = decision === 'approved'
      ? `your **${form?.name ?? sub.formName}** application in **${guild.name}** was **approved** 🎉${form?.roleIds?.length ? ' — your new role(s) should be on your profile now.' : ''}`
      : `your **${form?.name ?? sub.formName}** application in **${guild.name}** was **denied**.${sub.reason ? `\n\n> ${sub.reason}` : '\n\nfeel free to apply again later.'}`;
    await user?.send({ embeds: [embeds.make(decision === 'approved' ? colors.mint : colors.red, verdict, `📝 application #${sub.id} — ${decision}`)] }).catch(() => {});
  }
  return { sub, notes };
}

module.exports = {
  MODULE_KEY, MAX_FORMS, MAX_QUESTIONS, MAX_QUESTION_LEN, MAX_ANSWER_LEN,
  MAX_SUBMISSIONS, PAGE_SIZE, SESSION_MS, MODAL_WAIT_MS,
  ensureConfig, cfg, formById, panelById, submissionById,
  canManage, isReviewer, pendingFor, looksLikeEmoji,
  sessions, newSession, getSession, dropSession, sessionLeftMs, pruneSessions,
  pageModal, totalPages, panelEmbed, panelRow, postPanel, refreshPanels,
  reviewEmbed, reviewEmbeds, reviewRow, postReviewCard, refreshReviewCard, postPendingCards,
  pruneSubmissions, finalizeSubmission, decide, isModuleOn,
};
