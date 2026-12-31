const UNITS = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 };

/** "1h30m" -> ms (or null) */
function parseDuration(str) {
  if (!str) return null;
  const re = /(\d+)\s*([smhdw])/gi;
  let ms = 0, m, found = false;
  while ((m = re.exec(str))) {
    ms += Number(m[1]) * UNITS[m[2].toLowerCase()];
    found = true;
  }
  return found && ms > 0 ? ms : null;
}

function formatDuration(ms) {
  const parts = [];
  for (const [n, u] of [['d', 864e5], ['h', 36e5], ['m', 6e4], ['s', 1e3]]) {
    const v = Math.floor(ms / u);
    if (v) { parts.push(v + n); ms -= v * u; }
  }
  return parts.join(' ') || '0s';
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

module.exports = { parseDuration, formatDuration, ordinal };
