/** cute progress bar: ▰▰▰▱▱▱ */
exports.bar = (pct, len = 12) => {
  const f = Math.round(Math.max(0, Math.min(1, pct)) * len);
  return '▰'.repeat(f) + '▱'.repeat(len - f);
};
const sec = (d) => Math.floor(new Date(d).getTime() / 1000);
exports.rel = (d) => `<t:${sec(d)}:R>`;
exports.date = (d) => `<t:${sec(d)}:D>`;
