const fs = require('fs');
const path = require('path');
const aliases = require('./aliases');
const sections = require('./sections');

/**
 * Every file in /commands may export:
 *   category: 'economy' | 'entertainment' | 'community' | 'utilities' | 'staff' | 'developer'
 *   commands: [{ data, execute, category?, aliases? }]
 *   buttons:  { 'customId': handler(interaction, client) }
 *   events:   { [eventName]: handler(client, ...args) }
 */
exports.loadModules = ({ fresh = false } = {}) => {
  const dir = path.join(__dirname, '../commands');
  const out = { commands: [], buttons: new Map(), events: [] };
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const full = path.join(dir, file);
    if (fresh) delete require.cache[require.resolve(full)];
    const mod = require(full);
    const fallback = mod.category ?? path.basename(file, '.js');
    for (const c of mod.commands ?? []) {
      c.category ??= fallback;
      c.json = c.data.toJSON();
      c.section ??= sections[c.data.name];
      c.shortcuts ??= {}; // { 'ask': 'ask', 'clear-chat': 'clear' }  prefix word -> subcommand path
      c.aliases = [...(c.aliases ?? []), ...(aliases[c.data.name] ?? [])];
      out.commands.push(c);
    }
    for (const [k, h] of Object.entries(mod.buttons ?? {})) out.buttons.set(k, h);
    for (const [event, handler] of Object.entries(mod.events ?? {})) out.events.push({ event, handler });
  }
  return out;
};
