/** shared per-user helpers: preferences, social data, per-server stats, quest counters */
const db = require('./db');

const merge = (obj, defs) => {
  for (const [k, v] of Object.entries(defs)) {
    if (obj[k] === undefined) obj[k] = structuredClone(v);
    else if (v && typeof v === 'object' && !Array.isArray(v)) merge(obj[k], v);
  }
  return obj;
};

const USER_DEFAULTS = {
  tz: null, birthday: null, about: null,
  prefs: {
    color: null, lang: 'en',
    notif: { reminders: 'dm', birthday: true, dms: true },
    privacy: { birthday: 'server', profile: 'public', whoknows: true, marry: false },
  },
  rep: { count: 0, given: {}, last: 0 },
  friends: [], partner: null, countdowns: [], evsub: [],
  ai: { personality: 'friendly', memory: true, retention: 24, history: [], usage: { day: '', n: 0 } },
};

/** global (all-server) record for one person */
exports.user = (uid) => merge((db.global().users[uid] ??= {}), USER_DEFAULTS);

const STAT_DEFAULTS = {
  messages: 0, gamesWon: 0, works: 0, dailies: 0, cmds: {},
  streak: { last: null, count: 0, best: 0 },
  qd: { date: null, m: 0, g: 0, w: 0, d: 0 }, qw: { week: null, m: 0, g: 0, d: 0 },
  ach: {}, quests: {},
};

/** UTC-day key, or the day in a timezone */
const dayKey = (t = Date.now(), tz) => {
  try { if (tz) return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t)); } catch { /* bad tz */ }
  return new Date(t).toISOString().slice(0, 10);
};
const weekKey = (t = Date.now()) => {
  const d = new Date(t);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // monday
  return d.toISOString().slice(0, 10);
};
exports.dayKey = dayKey;
exports.weekKey = weekKey;

/** per-server counters for one member */
exports.stat = (gid, uid) => {
  const s = merge((db.guild(gid).stats[uid] ??= {}), STAT_DEFAULTS);
  if (s.qd.date !== dayKey()) s.qd = { date: dayKey(), m: 0, g: 0, w: 0, d: 0 };
  if (s.qw.week !== weekKey()) s.qw = { week: weekKey(), m: 0, g: 0, d: 0 };
  return s;
};

const QUEST_KEY = { messages: 'm', gamesWon: 'g', works: 'w', dailies: 'd' };
exports.bump = (gid, uid, key, n = 1) => {
  const s = exports.stat(gid, uid);
  s[key] = (s[key] ?? 0) + n;
  const q = QUEST_KEY[key];
  if (q) { s.qd[q] = (s.qd[q] ?? 0) + n; if (q in s.qw) s.qw[q] += n; }
  db.save();
  return s;
};

exports.noteCommand = (gid, uid, name) => {
  const s = exports.stat(gid, uid);
  if (!s.cmds[name] && Object.keys(s.cmds).length < 80) { s.cmds[name] = 1; db.save(); }
};

/** active chat streak (consecutive days with a message) */
exports.touchStreak = (gid, uid) => {
  const s = exports.stat(gid, uid), today = dayKey();
  if (s.streak.last === today) return s.streak;
  s.streak.count = s.streak.last === dayKey(Date.now() - 864e5) ? s.streak.count + 1 : 1;
  s.streak.last = today;
  s.streak.best = Math.max(s.streak.best, s.streak.count);
  return s.streak;
};

exports.bar = (pct, len = 10) => '▰'.repeat(Math.round(Math.max(0, Math.min(1, pct)) * len)) + '▱'.repeat(len - Math.round(Math.max(0, Math.min(1, pct)) * len));
exports.spark = (vals) => {
  const max = Math.max(1, ...vals), chars = '▁▂▃▄▅▆▇█';
  return vals.map((v) => (v === 0 ? '▁' : chars[Math.min(7, Math.ceil((v / max) * 7))])).join('');
};
