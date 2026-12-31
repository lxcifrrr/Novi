/** daily server analytics. stores COUNTS only (never message content) with configurable retention. */
const db = require('./db');
const { dayKey } = require('./core');

const blank = () => ({ m: 0, j: 0, l: 0, r: 0, v: 0, h: Array(24).fill(0), c: {}, u: {}, ru: {}, vm: {} });

exports.today = (gid) => {
  const ins = db.guild(gid).insights;
  return (ins.days[dayKey()] ??= blank());
};

exports.message = (gid, channelId, userId) => {
  const d = exports.today(gid);
  d.m++; d.h[new Date().getUTCHours()]++;
  d.c[channelId] = (d.c[channelId] ?? 0) + 1;
  d.u[userId] = (d.u[userId] ?? 0) + 1;
};
exports.join = (gid) => { exports.today(gid).j++; };
exports.leave = (gid) => { exports.today(gid).l++; };

/** a reaction added (live only — history backfill can only see totals, see analytics.js) */
exports.react = (gid, userId) => {
  const d = exports.today(gid);
  d.r = (d.r ?? 0) + 1;
  d.ru ??= {}; d.ru[userId] = (d.ru[userId] ?? 0) + 1;
};

/** voice minutes for one member (live only — voice has no message history to backfill) */
exports.voiceMinutes = (gid, userId, minutes) => {
  minutes = Math.floor(minutes);
  if (!(minutes > 0)) return 0;
  const d = exports.today(gid);
  d.v = (d.v ?? 0) + minutes;
  d.vm ??= {}; d.vm[userId] = (d.vm[userId] ?? 0) + minutes;
  return minutes;
};

/** analytics charts toggle — lazy, off by default (db.js defaults can't hold it) */
exports.analyticsCfg = (gid) => {
  const ins = db.guild(gid).insights;
  ins.analytics ??= { enabled: false };
  return ins.analytics;
};
exports.analyticsOn = (gid) => !!db.guild(gid).insights.analytics?.enabled;

/** last n days oldest -> newest, zero-filled (old days predate r/v/ru/vm — blank() fills them in) */
exports.range = (gid, n) => {
  const ins = db.guild(gid).insights;
  return Array.from({ length: n }, (_, k) => {
    const key = dayKey(Date.now() - (n - 1 - k) * 864e5);
    return { key, ...blank(), ...(ins.days[key] ?? {}) };
  });
};

exports.prune = (gid) => {
  const ins = db.guild(gid).insights;
  const cutoff = dayKey(Date.now() - ins.retention * 864e5);
  for (const k of Object.keys(ins.days)) if (k < cutoff) delete ins.days[k];
};
exports.pruneAll = () => { for (const gid of Object.keys(db.all())) exports.prune(gid); db.save(); };
