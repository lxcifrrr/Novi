/** counting game — state machine + message listener (discord.js v14)
 *
 * Rules (the run):
 *  - members count up 1, 2, 3, … in the counting channel.
 *  - a message that parses as a number / simple maths expression but is NOT
 *    the next number fails the run; the same person counting twice in a row
 *    also fails the run.
 *  - on a fail the count resets to 0, so the next number is 1 again.
 *  - messages that aren't numbers at all (chat, emoji, bot commands) are
 *    ignored — they neither advance nor break the run.
 *  - every 100 is a milestone: celebrated in-channel, and if staff mapped a
 *    role to that exact count (`/counting milestone add`) the counter gets it.
 *
 * State lives lazily under the guild's existing config in data/db.json
 * (`guild.counting`) via the existing db helpers — no db.js changes needed.
 * Pure logic (parseCount / handleCount) has no discord.js dependency so it
 * can be unit-tested offline.
 */
const { Events } = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const { colors, prefix } = require('./theme');
const { isModuleOn } = require('./modules');

const MILESTONE_EVERY = 100;
const MAX_VALUE = 1e9;

/** fresh per-guild counting state (created lazily on first use) */
function defaultCounting() {
  return {
    enabled: false,
    channel: null,      // counting channel id
    count: 0,           // current count (0 = run not started / just failed)
    lastUserId: null,   // who posted the current count
    best: 0,            // highest count ever reached in this server
    total: 0,           // successful counts, all time
    fails: 0,           // failed runs, all time
    counts: {},         // user id -> successful counts (leaderboard)
    milestones: {},     // count ("100", "200", …) -> role id
    lastFail: null,     // { userId, got, expected, reached, at }
  };
}

/** the guild's counting config, created on first use and kept in db.json */
function getConfig(guildId) {
  const g = db.guild(guildId);
  const c = (g.counting ??= defaultCounting());
  for (const [k, v] of Object.entries(defaultCounting())) if (c[k] === undefined) c[k] = v;
  return c;
}

/** top counters, most counts first: [{ userId, count }] */
function leaderboard(cfg, limit = 10) {
  return Object.entries(cfg.counts ?? {})
    .map(([userId, count]) => ({ userId, count }))
    .sort((a, b) => b.count - a.count || a.userId.localeCompare(b.userId))
    .slice(0, limit);
}

// ---------- parsing ----------

/** safe maths evaluator for simple expressions — no eval(), ever.
 *  Only digits, whitespace, + - * / ( ) and . are allowed. */
function evalSimple(text) {
  let i = 0;
  const skip = () => { while (text[i] === ' ') i++; };
  const parseExpr = () => {
    let v = parseTerm();
    for (;;) {
      skip();
      if (text[i] === '+') { i++; v += parseTerm(); }
      else if (text[i] === '-') { i++; v -= parseTerm(); }
      else return v;
    }
  };
  const parseTerm = () => {
    let v = parseFactor();
    for (;;) {
      skip();
      if (text[i] === '*') { i++; v *= parseFactor(); }
      else if (text[i] === '/') { i++; const d = parseFactor(); if (d === 0) throw new Error('divide by zero'); v /= d; }
      else return v;
    }
  };
  const parseFactor = () => {
    skip();
    if (text[i] === '-') { i++; return -parseFactor(); }
    if (text[i] === '+') { i++; return parseFactor(); }
    if (text[i] === '(') {
      i++;
      const v = parseExpr();
      skip();
      if (text[i] !== ')') throw new Error('unbalanced brackets');
      i++;
      return v;
    }
    const m = /^\d+(?:\.\d+)?/.exec(text.slice(i));
    if (!m) throw new Error('expected a number');
    i += m[0].length;
    return Number(m[0]);
  };
  const v = parseExpr();
  skip();
  if (i !== text.length) throw new Error('trailing junk');
  return v;
}

/**
 * What number (if any) is this message trying to count?
 * Returns an integer, or null when the message isn't a count attempt:
 * plain integers ("42", "1,000"), or simple maths ("2+2", "10*3", "(5+5)*2").
 * Anything else — words, emoji, "2+2=4", code, giant numbers — is null.
 */
function parseCount(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().replace(/,/g, '');
  if (!text || text.length > 64) return null;
  if (/^[+-]?\d+$/.test(text)) {
    const n = Number(text);
    return Number.isSafeInteger(n) && Math.abs(n) <= MAX_VALUE ? n : null;
  }
  if (!/^[0-9+\-*/().\s]+$/.test(text) || !/[+\-*/]/.test(text)) return null;
  try {
    const v = evalSimple(text);
    return Number.isFinite(v) && Number.isInteger(v) && Math.abs(v) <= MAX_VALUE ? v : null;
  } catch {
    return null;
  }
}

// ---------- the run ----------

function fail(cfg, userId, value, expected, reason) {
  const reached = cfg.count;
  cfg.fails = (cfg.fails ?? 0) + 1;
  cfg.lastFail = { userId, got: value, expected, reached, reason, at: Date.now() };
  cfg.count = 0;
  cfg.lastUserId = null;
  return { outcome: 'fail', reason, got: value, expected, reached, best: cfg.best ?? 0 };
}

/**
 * Feed one attempted count into the run. Mutates cfg in place.
 * Returns { outcome: 'ok', count, milestone, best } or
 * { outcome: 'fail', reason: 'same-user'|'wrong-number', got, expected, reached, best }.
 */
function handleCount(cfg, userId, value) {
  const expected = cfg.count + 1;
  if (cfg.lastUserId === userId) return fail(cfg, userId, value, expected, 'same-user');
  if (value !== expected) return fail(cfg, userId, value, expected, 'wrong-number');
  cfg.count = value;
  cfg.lastUserId = userId;
  cfg.counts[userId] = (cfg.counts[userId] ?? 0) + 1;
  cfg.total = (cfg.total ?? 0) + 1;
  if (value > (cfg.best ?? 0)) cfg.best = value;
  return { outcome: 'ok', count: value, milestone: value > 0 && value % MILESTONE_EVERY === 0, best: cfg.best };
}

/** hand out the mapped milestone role for this count, if there is one */
async function awardMilestone(msg, cfg, count) {
  const roleId = cfg.milestones?.[String(count)];
  if (!roleId) return null;
  const role = msg.guild.roles.cache.get(roleId);
  if (!role) return null;
  const member = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null));
  if (!member || member.roles.cache.has(roleId)) return null;
  await member.roles.add(roleId, `counting milestone ${count}`).catch(() => null);
  return roleId;
}

// ---------- message listener ----------

// dedupe so a message is only ever counted once, even if this listener
// somehow ends up registered twice (events export + register()).
const seen = new Set();
function markSeen(id) {
  seen.add(id);
  if (seen.size > 2000) seen.clear();
}

async function onMessage(client, msg) {
  if (!msg.guild || msg.author?.bot || msg.webhookId) return;
  if (seen.has(msg.id)) return;
  markSeen(msg.id);
  if (!isModuleOn(msg.guild.id, 'counting')) return; // Batch 2 module gate
  const cfg = getConfig(msg.guild.id);
  if (!cfg.enabled || !cfg.channel || msg.channelId !== cfg.channel) return;

  const content = (msg.content ?? '').trim();
  if (!content) return;
  // bot commands / talking to the bot must never break a run
  if (content.toLowerCase().startsWith(prefix.toLowerCase())) return;
  if (msg.mentions?.has?.(client.user)) return;

  const value = parseCount(content);
  if (value === null) return; // not a count attempt — chat is fine, run survives

  const res = handleCount(cfg, msg.author.id, value);
  db.save();

  if (res.outcome === 'ok') {
    if (res.milestone) {
      await msg.react('🎉').catch(() => {});
      const roleId = await awardMilestone(msg, cfg, res.count);
      await msg.channel.send({
        embeds: [embeds.make(colors.main,
          `🎉 **${res.count}**! ${msg.author} reached **${res.count}** — the run continues, keep it going!${roleId ? `\n🎁 milestone role: <@&${roleId}>` : ''}`,
          '🔢 counting milestone')],
      }).catch(() => {});
    } else {
      await msg.react('✅').catch(() => {});
    }
    return;
  }

  await msg.react('❌').catch(() => {});
  const why = res.reason === 'same-user'
    ? `${msg.author} counted twice in a row!`
    : `${msg.author} sent **${res.got}** but the next number was **${res.expected}**.`;
  await msg.channel.send({
    embeds: [embeds.make(colors.red,
      `💥 **run over!** ${why}\nthe count reached **${res.reached}** (best: **${res.best}**)\nstart again from **1**!`,
      '🔢 counting failed')],
  }).catch(() => {});
}

/**
 * Manual wiring for standalone use: client.on('messageCreate', …).
 * NOT needed when src/commands/counting.js is loaded — the loader already
 * registers its `events` export. Do not call both (the seen-set makes a
 * double registration harmless, but there is no reason to do it).
 */
function register(client) {
  if (!client || client._noviCounting) return false;
  client._noviCounting = true;
  client.on(Events.MessageCreate, (msg) => onMessage(client, msg).catch((e) => console.error('[counting]', e.message)));
  return true;
}

module.exports = {
  MILESTONE_EVERY,
  defaultCounting,
  getConfig,
  leaderboard,
  parseCount,
  handleCount,
  onMessage,
  register,
};
