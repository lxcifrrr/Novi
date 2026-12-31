/** per-user, per-command cooldowns ("give me a moment before trying that again") */
const last = new Map();
const DEFAULT = 2;
const TABLE = { chat: 6, ask: 6, ai: 6, creator: 5, meme: 5, trivia: 6, fact: 3, fm: 3, chart: 10, whoknows: 5, whoknowsalbum: 5, whoknowstrack: 5, confess: 20, rep: 4, game: 5, suggest: 8, poll: 5, uicustom: 3, userinfo: 3, profile: 3, repost: 15 };

/** 0 when allowed, otherwise the seconds left to wait */
exports.check = (name, userId, secs) => {
  const s = secs ?? TABLE[name] ?? DEFAULT;
  const key = `${userId}:${name}`, now = Date.now();
  const wait = (last.get(key) ?? 0) + s * 1000 - now;
  if (wait > 0) return Math.ceil(wait / 1000);
  last.set(key, now);
  if (last.size > 5000) for (const [k, t] of last) if (now - t > 60_000) last.delete(k);
  return 0;
};
