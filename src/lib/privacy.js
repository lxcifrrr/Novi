/**
 * Privacy / data controls — Ofrenda-style "your data" helpers.
 *
 * One person's own records only: every function here takes a single
 * Discord user id and never touches another user's data. Nothing in
 * this file creates records — all reads are raw (no core.user() /
 * E.acct() calls, which would create a profile / wallet just by
 * looking). Deletion really deletes: `delete` removes the keys from
 * the JSON db, it does not just hide them.
 *
 * What NOVI stores about a member, per server (guild):
 *   xp          text xp + message count (+ rank-card accent)
 *   vcxp        voice xp + minutes in voice
 *   economy     wallet, bank, streaks, cooldowns, shop inventory
 *   ledger      economy transaction history entries for that user
 *   stats       message / game / work counters, streaks, achievements, quests
 *   counting    successful counts in the counting game
 *   insights    per-user message counts inside the daily analytics (counts only)
 *   polls       that user's votes on open polls
 *   suggestions that user's votes on suggestions (up / down)
 *   giveaways   that user's entries in live giveaways
 *   namehistory nickname changes in that server (global store, guild-tagged)
 *   warns / caselog — moderation records: SHOWN in the summary but
 *     NEVER deleted by this module (staff audit trail; staff clear
 *     warns with n!clearwarns). Same for confessions (only a one-way
 *     hash is kept, so they can't be matched back to a user), authored
 *     suggestions that staff have already decided on, and ticket
 *     records.
 *
 * Global (all servers) per-user stores:
 *   users[user] profile: timezone, birthday, about, prefs, rep,
 *     friends, partner, countdowns, event subs, AI chat history
 *   selfprefixes, lastfm username, fmscripts (custom /fm look),
 *   uicards (profile card style), namehistory, lastnames,
 *   spotify OAuth tokens, reminders, privacyOptOut flag itself.
 *
 * Opt-out (see isOptedOut): a global flag. The passive trackers check
 * it — text XP (commands/levels.js), message counters / streaks /
 * per-user insights (commands/tracker.js), voice XP (lib/voice-levels.js)
 * and name history (commands/profile.js). It does NOT stop things the
 * user starts themselves (economy commands, AI chats, reminders,
 * birthdays) — those only ever create data when the user runs them —
 * and it does not erase history; use `delete` for that.
 */
const db = require('./db');

/** lazy global opt-out map: user id -> true (absent = tracking on) */
const optOutStore = () => (db.global().privacyOptOut ??= {});
const isOptedOut = (uid) => Boolean(optOutStore()[uid]);
function setOptedOut(uid, on) {
  if (on) optOutStore()[uid] = true;
  else delete optOutStore()[uid];
  db.save();
  return on;
}

/** one guild's raw record for a user, without creating anything */
function guildRow(gid, uid) {
  const g = db.all()[gid];
  if (!g) return null;
  const xp = g.xp?.[uid];
  const vcxp = g.vcxp?.[uid];
  const eco = g.economy?.[uid];
  const st = g.stats?.[uid];
  const ledgerN = (g.ledger ?? []).filter((t) => t.u === uid).length;
  const counts = g.counting?.counts?.[uid] ?? 0;
  const insightN = Object.values(g.insights?.days ?? {}).reduce((n, d) => n + (d.u?.[uid] ?? 0), 0);
  const pollN = Object.values(g.polls ?? {}).filter((p) => p.votes?.[uid]?.length).length;
  const sugVotes = Object.values(g.suggestions?.items ?? {}).reduce(
    (n, it) => n + ((it.up ?? []).includes(uid) ? 1 : 0) + ((it.down ?? []).includes(uid) ? 1 : 0), 0);
  const sugAuthored = Object.values(g.suggestions?.items ?? {}).filter((it) => it.user === uid).length;
  const gwN = (g.giveaways ?? []).filter((gw) => (gw.entries ?? []).includes(uid)).length;
  const warnsN = (g.warns?.[uid] ?? []).length;
  const nickN = (db.global().namehistory?.[uid] ?? []).filter((h) => h.t === 'nickname' && h.g === gid).length;
  return { xp, vcxp, eco, st, ledgerN, counts, insightN, pollN, sugVotes, sugAuthored, gwN, warnsN, nickN };
}

/** short human lines for one guild's stored data (empty = nothing stored) */
function guildLines(gid, uid) {
  const r = guildRow(gid, uid);
  if (!r) return [];
  const lines = [];
  if (r.xp) lines.push(`⭐ level xp ・ ${r.xp.xp ?? 0} xp ・ ${r.xp.msgs ?? 0} messages`);
  if (r.vcxp) lines.push(`🎙️ voice xp ・ ${r.vcxp.xp ?? 0} xp ・ ${r.vcxp.minutes ?? 0} min in vc`);
  if (r.eco) {
    const inv = Object.entries(r.eco.inv ?? {}).filter(([, q]) => q > 0).length;
    lines.push(`💎 economy ・ wallet ${r.eco.wallet ?? 0} ・ bank ${r.eco.bank ?? 0}${inv ? ` ・ ${inv} shop item${inv === 1 ? '' : 's'}` : ''}`);
  }
  if (r.ledgerN) lines.push(`🧾 ${r.ledgerN} economy transaction${r.ledgerN === 1 ? '' : 's'} on record`);
  if (r.st) {
    const cmds = Object.keys(r.st.cmds ?? {}).length;
    lines.push(`📊 activity ・ ${r.st.messages ?? 0} messages counted ・ ${cmds} command${cmds === 1 ? '' : 's'} used${Object.keys(r.st.ach ?? {}).length ? ` ・ ${Object.keys(r.st.ach).length} achievements` : ''}`);
  }
  if (r.counts) lines.push(`🔢 counting ・ ${r.counts} successful count${r.counts === 1 ? '' : 's'}`);
  if (r.insightN) lines.push(`📈 insights ・ ${r.insightN} messages in daily counts`);
  if (r.pollN) lines.push(`📊 poll vote${r.pollN === 1 ? '' : 's'} on ${r.pollN} poll${r.pollN === 1 ? '' : 's'}`);
  if (r.sugVotes) lines.push(`💡 ${r.sugVotes} suggestion vote${r.sugVotes === 1 ? '' : 's'}`);
  if (r.sugAuthored) lines.push(`💡 ${r.sugAuthored} suggestion${r.sugAuthored === 1 ? '' : 's'} you wrote`);
  if (r.gwN) lines.push(`🎉 entered in ${r.gwN} giveaway${r.gwN === 1 ? '' : 's'}`);
  if (r.nickN) lines.push(`📜 ${r.nickN} nickname change${r.nickN === 1 ? '' : 's'} recorded`);
  if (r.warnsN) lines.push(`⚠️ ${r.warnsN} warning${r.warnsN === 1 ? '' : 's'} — staff record, not deleted by privacy delete`);
  return lines;
}

/** global (all-server) lines for a user — read-only, creates nothing */
function globalLines(uid) {
  const gl = db.global();
  const u = gl.users?.[uid];
  const lines = [];
  if (u) {
    if (u.tz) lines.push(`🌍 timezone ・ ${u.tz}`);
    if (u.birthday) lines.push(`🎂 birthday ・ ${u.birthday.m}/${u.birthday.d}${u.birthday.y ? `/${u.birthday.y}` : ''}`);
    if (u.about) lines.push(`💖 about me ・ ${String(u.about).slice(0, 60)}`);
    if (u.rep?.count) lines.push(`💖 rep ・ ${u.rep.count} received`);
    if (u.friends?.length) lines.push(`🤝 friends ・ ${u.friends.length}`);
    if (u.partner) lines.push('💍 partnered');
    if (u.countdowns?.length) lines.push(`⏳ ${u.countdowns.length} countdown${u.countdowns.length === 1 ? '' : 's'}`);
    if (u.evsub?.length) lines.push(`📅 event reminders on for ${u.evsub.length} server${u.evsub.length === 1 ? '' : 's'}`);
    if (u.ai?.history?.length) lines.push(`🤖 novi ai chat history ・ ${u.ai.history.length} message${u.ai.history.length === 1 ? '' : 's'}`);
    if (u.prefs?.color != null || (u.prefs && u.prefs.lang !== 'en')) lines.push('⚙️ personal settings (theme / language)');
  }
  const remN = (gl.reminders ?? []).filter((r) => r.uid === uid).length;
  if (remN) lines.push(`⏰ ${remN} reminder${remN === 1 ? '' : 's'}`);
  if (gl.selfprefixes?.[uid]) lines.push(`⌨️ personal prefix ・ \`${gl.selfprefixes[uid]}\``);
  if (gl.lastfm?.[uid]) lines.push(`🎧 last.fm linked ・ ${gl.lastfm[uid]}`);
  if (gl.fmscripts?.[uid]) lines.push('🎧 custom /fm look saved');
  if (gl.uicards?.[uid]) lines.push('🎨 profile card style saved');
  if ((gl.namehistory?.[uid] ?? []).length) lines.push(`📜 name history ・ ${gl.namehistory[uid].length} change${gl.namehistory[uid].length === 1 ? '' : 's'}`);
  if (gl.spotify?.[uid]?.refresh_token) lines.push('🎵 spotify account linked');
  return lines;
}

/** full read-only summary: { optedOut, guilds: [{ gid, lines }], global: [lines] } */
function summarize(uid) {
  const guilds = [];
  for (const gid of Object.keys(db.all())) {
    const lines = guildLines(gid, uid);
    if (lines.length) guilds.push({ gid, lines });
  }
  return { optedOut: isOptedOut(uid), guilds, global: globalLines(uid) };
}

/** labels of what per-server deletion WOULD remove (no writes) */
function describeGuildDeletion(gid, uid) {
  const r = guildRow(gid, uid);
  if (!r) return [];
  const out = [];
  if (r.xp) out.push('text xp & level');
  if (r.vcxp) out.push('voice xp & minutes');
  if (r.eco) out.push('economy (wallet, bank, streaks, inventory)');
  if (r.ledgerN) out.push(`${r.ledgerN} ledger entries`);
  if (r.st) out.push('activity stats (messages, streaks, achievements, quests)');
  if (r.counts) out.push('counting counts');
  if (r.insightN) out.push('per-user insights counts');
  if (r.pollN) out.push(`votes on ${r.pollN} poll${r.pollN === 1 ? '' : 's'}`);
  if (r.sugVotes) out.push(`${r.sugVotes} suggestion vote${r.sugVotes === 1 ? '' : 's'}`);
  if (r.gwN) out.push(`entries in ${r.gwN} giveaway${r.gwN === 1 ? '' : 's'}`);
  if (r.nickN) out.push(`${r.nickN} nickname change${r.nickN === 1 ? '' : 's'}`);
  return out;
}

/** labels of what global deletion WOULD remove (no writes) */
function describeGlobalDeletion(uid) {
  const gl = db.global();
  const out = [];
  if (gl.users?.[uid]) out.push('profile (timezone, birthday, about, prefs, rep, friends, partner, countdowns, ai history)');
  if ((gl.reminders ?? []).some((r) => r.uid === uid)) out.push('reminders');
  if (gl.selfprefixes?.[uid]) out.push('personal prefix');
  if (gl.lastfm?.[uid]) out.push('last.fm link');
  if (gl.fmscripts?.[uid]) out.push('custom /fm look');
  if (gl.uicards?.[uid]) out.push('profile card style');
  if (gl.namehistory?.[uid]) out.push('name history');
  if (gl.lastnames?.[uid]) out.push('last seen names');
  if (gl.spotify?.[uid]) out.push('spotify link & tokens');
  if (optOutStore()[uid]) out.push('tracking opt-out flag');
  return out;
}

/**
 * Delete one user's records in ONE guild. Returns the labels removed.
 * Never touches another user's data, and never touches moderation
 * records (warns / caselog), confessions (hash-only, can't be matched
 * back), authored suggestions staff already decided on, or tickets.
 */
function deleteGuildData(gid, uid) {
  const g = db.all()[gid];
  if (!g) return [];
  const removed = describeGuildDeletion(gid, uid);
  if (!removed.length) return [];
  delete g.xp?.[uid];
  delete g.vcxp?.[uid];
  delete g.economy?.[uid];
  delete g.stats?.[uid];
  if (Array.isArray(g.ledger)) g.ledger = g.ledger.filter((t) => t.u !== uid);
  if (g.counting?.counts) {
    delete g.counting.counts[uid];
    if (g.counting.lastUserId === uid) g.counting.lastUserId = null;
    if (g.counting.lastFail?.userId === uid) g.counting.lastFail = null;
  }
  for (const d of Object.values(g.insights?.days ?? {})) delete d.u?.[uid];
  for (const p of Object.values(g.polls ?? {})) delete p.votes?.[uid];
  for (const it of Object.values(g.suggestions?.items ?? {})) {
    if (Array.isArray(it.up)) it.up = it.up.filter((x) => x !== uid);
    if (Array.isArray(it.down)) it.down = it.down.filter((x) => x !== uid);
  }
  for (const gw of g.giveaways ?? []) if (Array.isArray(gw.entries)) gw.entries = gw.entries.filter((x) => x !== uid);
  const hist = db.global().namehistory?.[uid];
  if (hist) {
    db.global().namehistory[uid] = hist.filter((h) => !(h.t === 'nickname' && h.g === gid));
    if (!db.global().namehistory[uid].length) delete db.global().namehistory[uid];
  }
  db.save();
  return removed;
}

/**
 * Delete one user's GLOBAL records (all servers). Returns labels removed.
 * Per-guild records are NOT touched here — use deleteGuildData per guild
 * (deleteAllData does both).
 */
function deleteGlobalData(uid) {
  const gl = db.global();
  const removed = describeGlobalDeletion(uid);
  if (!removed.length) return [];
  delete gl.users?.[uid];
  delete gl.selfprefixes?.[uid];
  delete gl.lastfm?.[uid];
  delete gl.fmscripts?.[uid];
  delete gl.uicards?.[uid];
  delete gl.namehistory?.[uid];
  delete gl.lastnames?.[uid];
  delete gl.spotify?.[uid];
  gl.reminders = (gl.reminders ?? []).filter((r) => r.uid !== uid);
  delete optOutStore()[uid];
  db.save();
  return removed;
}

/** delete everywhere: every guild + global. Returns { guilds: [{gid, removed}], global: [labels] } */
function deleteAllData(uid) {
  const guilds = [];
  for (const gid of Object.keys(db.all())) {
    const removed = deleteGuildData(gid, uid);
    if (removed.length) guilds.push({ gid, removed });
  }
  return { guilds, global: deleteGlobalData(uid) };
}

module.exports = {
  isOptedOut, setOptedOut,
  summarize, guildLines, globalLines,
  describeGuildDeletion, describeGlobalDeletion,
  deleteGuildData, deleteGlobalData, deleteAllData,
};
