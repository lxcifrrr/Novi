/** keeps the last console lines (secrets redacted) so developers can read them with /dev logs */
const util = require('util');
const lines = [];
const MAX = 300;

const redact = (s) => {
  let t = String(s);
  for (const k of ['DISCORD_TOKEN', 'AI_API_KEY', 'LASTFM_API_KEY']) if (process.env[k]) t = t.replaceAll(process.env[k], `[${k}]`);
  return t.replace(/[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,}/g, '[token]');
};

exports.install = () => {
  for (const level of ['log', 'warn', 'error']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => {
      lines.push(`${new Date().toISOString().slice(11, 19)} ${level === 'log' ? ' ' : level[0].toUpperCase()} ${redact(util.format(...args))}`);
      if (lines.length > MAX) lines.shift();
      orig(...args);
    };
  }
};
exports.tail = (n = 25) => lines.slice(-n);
