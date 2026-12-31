/** time parsing & timezone helpers for reminders, birthdays, countdowns */
const { parseDuration } = require('./time');

const ABBR = {
  utc: 'UTC', gmt: 'UTC', est: 'America/New_York', edt: 'America/New_York', cst: 'America/Chicago', cdt: 'America/Chicago',
  mst: 'America/Denver', mdt: 'America/Denver', pst: 'America/Los_Angeles', pdt: 'America/Los_Angeles',
  bst: 'Europe/London', cet: 'Europe/Paris', cest: 'Europe/Paris', eet: 'Europe/Athens', ist: 'Asia/Kolkata',
  jst: 'Asia/Tokyo', kst: 'Asia/Seoul', aest: 'Australia/Sydney', aedt: 'Australia/Sydney', nzst: 'Pacific/Auckland',
};

let ZONES = null;
const zones = () => (ZONES ??= (Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : []));
const ok = (tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

/** "EST", "new york", "Europe/London" -> a valid IANA zone (or null) */
exports.resolveTz = (input) => {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  if (ABBR[raw.toLowerCase()]) return ABBR[raw.toLowerCase()];
  if (ok(raw)) return raw;
  const q = raw.toLowerCase().replace(/\s+/g, '_');
  return zones().find((z) => z.toLowerCase() === q) ?? zones().find((z) => z.toLowerCase().split('/').pop() === q) ?? null;
};

const parts = (ts, tz) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const o = Object.fromEntries(f.formatToParts(new Date(ts)).map((p) => [p.type, Number(p.value)]));
  return { y: o.year, m: o.month, d: o.day, h: o.hour, mi: o.minute, s: o.second };
};
const offset = (ts, tz) => { const p = parts(ts, tz); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ts / 1000) * 1000; };

/** wall-clock time in a zone -> UTC milliseconds (DST-aware) */
exports.zonedToUtc = ({ y, m, d, h = 0, mi = 0 }, tz = 'UTC') => {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - offset(guess, tz);
  t = guess - offset(t, tz);
  return t;
};
exports.nowIn = (tz = 'UTC') => parts(Date.now(), tz);

/** "9", "9:30", "9am", "9:30pm", "18:45" -> { h, mi } (or null) */
function clock(str) {
  const m = String(str).trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]); const mi = Number(m[2] ?? 0);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  return h > 23 || mi > 59 ? null : { h, mi };
}
exports.clock = clock;

/**
 * Parse one time expression. Returns UTC ms or null.
 *  10m · 2h30m · in 5 minutes · tomorrow · tomorrow 9am · today 18:30 · 7pm · 2026-12-25 · 2026-12-25 18:00
 */
exports.parseWhen = (text, tz = 'UTC') => {
  const t = String(text).trim().toLowerCase().replace(/^in\s+/, '').replace(/\bat\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const long = t.replace(/(\d+)\s*(seconds?|secs?)/g, '$1s').replace(/(\d+)\s*(minutes?|mins?)/g, '$1m').replace(/(\d+)\s*(hours?|hrs?)/g, '$1h').replace(/(\d+)\s*days?/g, '$1d').replace(/(\d+)\s*weeks?/g, '$1w').replace(/\sand\s|,/g, ' ');
  if (/^(\d+\s*[smhdw]\s*)+$/.test(long.replace(/\s+/g, ' '))) { const ms = parseDuration(long); return ms ? Date.now() + ms : null; }

  const now = exports.nowIn(tz);
  const base = { y: now.y, m: now.m, d: now.d };
  const shift = (days) => { const dt = new Date(Date.UTC(base.y, base.m - 1, base.d + days)); return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() }; };

  let m;
  if ((m = t.match(/^(today|tomorrow)(?:\s+(.+))?$/))) {
    const c = m[2] ? clock(m[2]) : { h: 9, mi: 0 };
    if (!c) return null;
    return exports.zonedToUtc({ ...shift(m[1] === 'tomorrow' ? 1 : 0), ...c }, tz);
  }
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(.+))?$/))) {
    const c = m[4] ? clock(m[4]) : { h: 9, mi: 0 };
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!c || mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null;
    return exports.zonedToUtc({ y, m: mo, d, ...c }, tz);
  }
  const c = clock(t); // bare clock time = the next time it happens
  if (c) {
    let at = exports.zonedToUtc({ ...base, ...c }, tz);
    if (at <= Date.now()) at = exports.zonedToUtc({ ...shift(1), ...c }, tz);
    return at;
  }
  return null;
};

/** "10m take the pizza out" -> { at, rest }  (tries the longest leading words that form a time) */
exports.splitWhen = (text, tz) => {
  const words = String(text).trim().split(/\s+/);
  for (let n = Math.min(5, words.length - 1); n >= 1; n--) {
    const at = exports.parseWhen(words.slice(0, n).join(' '), tz);
    if (at) return { at, rest: words.slice(n).join(' ') };
  }
  return null;
};

exports.fmtLocal = (ts, tz = 'UTC', opts = {}) =>
  new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...opts }).format(new Date(ts));
