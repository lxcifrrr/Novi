const { EmbedBuilder } = require('discord.js');
const { colors, footer } = require('./theme');
const store = require('./ctxstore');
const db = require('./db');

/** the person running the command may have picked their own embed color (/settings theme) */
const userColor = () => {
  const uid = store.userId();
  return uid ? db.global().users?.[uid]?.prefs?.color ?? null : null;
};

const make = (color, desc, title) => {
  const e = new EmbedBuilder().setColor(color === colors.main ? (userColor() ?? color) : color);
  if (title) e.setTitle(title);
  if (desc) e.setDescription(desc);
  return e;
};

module.exports = {
  base: (desc, title) => make(colors.main, desc, title).setFooter({ text: footer }),
  success: (desc) => make(colors.mint, `✧ ${desc}`),
  error: (desc) => make(colors.red, `✖ ${desc}`),
  warn: (desc) => make(colors.butter, `⚠ ${desc}`),
  info: (desc) => make(colors.sky, desc),
  make,
};
