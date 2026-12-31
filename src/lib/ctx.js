/**
 * Prefix-command adapter.
 * Turns "n!ban @user spam" into an object that quacks like a ChatInputCommandInteraction,
 * so every command works the same for /slash, n!prefix and @mention.
 * (No discord.js import on purpose — keeps the parser easy to unit test.)
 */
const { prefix } = require('./theme');

const EPHEMERAL = 64;
const EPHEMERAL_TTL = 20_000;

// ---------- tokenizing ----------
function tokenize(input) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(input))) out.push({ value: m[1] ?? m[2], start: m.index, quoted: m[1] !== undefined });
  return out;
}

function takeWord(input) {
  const m = input.match(/^\s*(\S+)\s*([\s\S]*)$/);
  return m ? { word: m[1].toLowerCase(), rest: m[2] } : { word: null, rest: '' };
}

// ---------- usage strings ----------
const optLabel = (o) => {
  const inner = o.choices?.length && o.choices.length <= 4 ? o.choices.map((c) => c.name).join('|') : o.name;
  return o.required ? `<${inner}>` : `[${inner}]`;
};

/** every way to call a command, as prefix usage lines */
function usageLines(json, pfx = prefix) {
  const base = `${pfx}${json.name}`;
  const opts = json.options ?? [];
  const subs = opts.filter((o) => o.type === 1 || o.type === 2);
  if (!subs.length) return [[base, ...opts.map(optLabel)].join(' ')];
  const lines = [];
  for (const o of subs) {
    if (o.type === 1) lines.push([base, o.name, ...(o.options ?? []).map(optLabel)].join(' '));
    else for (const s of o.options ?? []) lines.push([base, o.name, s.name, ...(s.options ?? []).map(optLabel)].join(' '));
  }
  return lines;
}

// ---------- parsing ----------
const idFrom = (str, re) => (str.match(re) ?? str.match(/^(\d{15,25})$/))?.[1] ?? null;

async function parseOptions(message, defs, input) {
  const values = new Map();
  const tokens = tokenize(input);
  const lastString = defs.map((d, n) => (d.type === 3 ? n : -1)).filter((n) => n >= 0).at(-1);
  let idx = 0;

  for (let n = 0; n < defs.length; n++) {
    const def = defs[n];
    if (def.type === 11) { // attachment option: take it from the message itself
      const file = message.attachments?.first();
      if (file) values.set(def.name, file);
      else if (def.required) return { error: `you're missing **${def.name}** (attach a file to your message)` };
      continue;
    }
    const tok = tokens[idx];
    if (!tok) {
      if (def.required) return { error: `you're missing **${def.name}**` };
      continue;
    }
    const bad = (why) => ({ error: `**${def.name}** — ${why}` });

    switch (def.type) {
      case 3: { // string
        let v;
        // the last free-text option swallows the rest of the message (unless short options still follow, e.g. duration -> winners)
        if (n === lastString && (n === defs.length - 1 || def.max_length)) {
          v = input.slice(tok.start).trim();
          if (tok.quoted && v === `"${tok.value}"`) v = tok.value;
          idx = tokens.length;
        } else { v = tok.value; idx++; }
        if (def.choices?.length) {
          const c = def.choices.find((x) => String(x.value).toLowerCase() === v.toLowerCase() || x.name.toLowerCase() === v.toLowerCase());
          if (!c) return bad(`pick one of: ${def.choices.map((x) => x.name).join(', ')}`);
          v = c.value;
        }
        if (def.max_length && v.length > def.max_length) return bad(`too long (max ${def.max_length} characters)`);
        values.set(def.name, v);
        break;
      }
      case 4: case 10: { // integer / number
        const num = Number(tok.value.replaceAll(',', ''));
        if (!Number.isFinite(num) || (def.type === 4 && !Number.isInteger(num))) return bad(`"${tok.value}" isn't a ${def.type === 4 ? 'whole ' : ''}number`);
        if (def.min_value != null && num < def.min_value) return bad(`must be at least ${def.min_value}`);
        if (def.max_value != null && num > def.max_value) return bad(`must be at most ${def.max_value}`);
        values.set(def.name, num);
        idx++;
        break;
      }
      case 5: { // boolean
        const t = tok.value.toLowerCase();
        if (['true', 'yes', 'on', 'y', '1'].includes(t)) values.set(def.name, true);
        else if (['false', 'no', 'off', 'n', '0'].includes(t)) values.set(def.name, false);
        else return bad('use yes or no');
        idx++;
        break;
      }
      case 6: case 9: { // user / mentionable
        const lfm = def.description?.toLowerCase().includes('last.fm') && tok.value.match(/^lfm:(.+)$/i);
        if (lfm) { values.set(def.name, { id: null, lfm: lfm[1], username: lfm[1] }); idx++; break; }
        const id = idFrom(tok.value, /^<@!?(\d{15,25})>$/);
        const user = id ? await message.client.users.fetch(id).catch(() => null) : null;
        if (!user) return bad(`couldn't find "${tok.value}" — mention them or use their id`);
        values.set(def.name, user);
        idx++;
        break;
      }
      case 7: { // channel
        const id = idFrom(tok.value, /^<#(\d{15,25})>$/);
        const ch = id ? (message.guild.channels.cache.get(id) ?? await message.guild.channels.fetch(id).catch(() => null)) : null;
        if (!ch) return bad(`couldn't find channel "${tok.value}" — mention it like #general`);
        if (def.channel_types?.length && !def.channel_types.includes(ch.type)) return bad('that channel is the wrong type');
        values.set(def.name, ch);
        idx++;
        break;
      }
      case 8: { // role: mention, id, or NAME (case-insensitive; if it's the last option it may be several words)
        const id = idFrom(tok.value, /^<@&(\d{15,25})>$/);
        let role = id ? (message.guild.roles.cache.get(id) ?? await message.guild.roles.fetch(id).catch(() => null)) : null;
        const swallow = n === defs.length - 1;
        if (!role && !id) {
          const name = (swallow ? input.slice(tok.start).trim() : tok.value).replace(/^"|"$/g, '').toLowerCase();
          const all = [...message.guild.roles.cache.values()].filter((r) => r.id !== message.guild.id);
          let hits = all.filter((r) => r.name.toLowerCase() === name);
          if (!hits.length) hits = all.filter((r) => r.name.toLowerCase().startsWith(name));
          if (!hits.length) hits = all.filter((r) => r.name.toLowerCase().includes(name));
          if (hits.length > 1) return bad(`more than one role matches "${name}" (${hits.slice(0, 4).map((r) => r.name).join(', ')}) — be more specific, or mention the role`);
          role = hits[0] ?? null;
        }
        if (!role) return bad(`couldn't find the role "${tok.value}" — type its name, mention it, or use its id`);
        values.set(def.name, role);
        idx = swallow && !id ? tokens.length : idx + 1;
        break;
      }
      default:
        idx++;
    }
  }
  return { values };
}

/** -> { sub, group, values } or { error, usage } */
async function parseCommand(message, json, input, defaultSub = null) {
  let defs = json.options ?? [];
  let remaining = input.trim();
  let group = null, sub = null;
  const nodes = defs.filter((o) => o.type === 1 || o.type === 2);

  if (nodes.length) {
    const usage = usageLines(json);
    const first = takeWord(remaining);
    let node = nodes.find((o) => o.name === first.word);
    if (!node && defaultSub) { // e.g. `n!suggest add dark mode` can be just `n!suggest add dark mode`
      node = nodes.find((o) => o.name === defaultSub);
      if (node) first.rest = remaining;
    }
    if (!node) return { error: `pick a subcommand: ${nodes.map((o) => `\`${o.name}\``).join(', ')}`, usage };
    remaining = first.rest;
    if (node.type === 2) {
      group = node.name;
      const second = takeWord(remaining);
      const s = node.options.find((o) => o.name === second.word);
      if (!s) return { error: `pick one for \`${group}\`: ${node.options.map((o) => `\`${o.name}\``).join(', ')}`, usage: usage.filter((l) => l.includes(` ${group} `)) };
      node = s;
      remaining = second.rest;
    }
    sub = node.name;
    defs = node.options ?? [];
  }

  const res = await parseOptions(message, defs, remaining);
  if (res.error) {
    const lines = usageLines(json).filter((l) => !sub || l.includes(` ${sub}`));
    return { error: res.error, usage: lines };
  }
  return { sub, group, values: res.values };
}

// ---------- the interaction look-alike ----------
class MessageContext {
  constructor(message, command, parsed, input, opts = {}) {
    this.message = message;
    this.client = message.client;
    this.user = message.author;
    this.member = message.member;
    this.guild = message.guild;
    this.guildId = message.guildId;
    this.channel = message.channel;
    this.channelId = message.channelId;
    this.commandName = command.data.name;
    this.createdTimestamp = message.createdTimestamp;
    this.input = input;
    this.isPrefix = true;
    this.dmTo = opts.dmTo ?? message.author; // who receives "private" replies (the executor, for /dev exec)
    this.replied = false;
    this.deferred = false;
    this._ephemeral = false;
    this._reply = null;

    const { sub, group, values } = parsed;
    const get = (name) => values.get(name) ?? null;
    this.options = {
      getString: get, getInteger: get, getNumber: get, getBoolean: get,
      getUser: get, getChannel: get, getRole: get, getMentionable: get, getAttachment: get,
      getMember: (name) => { const u = values.get(name); return u ? (message.guild.members.cache.get(u.id) ?? null) : null; },
      getSubcommand: () => sub,
      getSubcommandGroup: () => group,
    };
  }

  inGuild() { return true; }
  isChatInputCommand() { return true; }

  _normalize(opts) {
    const o = typeof opts === 'string' ? { content: opts } : { ...opts };
    const f = typeof o.flags === 'number' ? o.flags : 0;
    const eph = o.ephemeral === true || (f & EPHEMERAL) !== 0;
    const priv = o.private === true; // sensitive: DM it for prefix commands
    delete o.private;
    const keep = f & ~EPHEMERAL; // e.g. IsComponentsV2 must survive, "ephemeral" can't exist on a normal message
    delete o.flags; delete o.ephemeral; delete o.withResponse; delete o.fetchReply;
    if (keep) o.flags = keep;
    return { o, eph, priv };
  }

  async _send(o, priv = false) {
    if (priv) { // private content: DM the person, leave a short note in the channel
      try {
        const dm = await this.dmTo.send(o);
        this.message.reply({ content: 'sent that to your DMs ♡', failIfNotFound: false }).then((m) => this._expire(m)).catch(() => {});
        return dm;
      } catch { /* DMs closed -> fall through to a short-lived public reply */ }
    }
    try { return await this.message.reply({ ...o, failIfNotFound: false }); }
    catch { return this.channel.send(o); } // original message might be gone (e.g. purge)
  }

  _expire(msg) { setTimeout(() => msg?.delete().catch(() => {}), EPHEMERAL_TTL); }

  async deferReply(opts = {}) {
    this._ephemeral = this._normalize(opts).eph;
    this.deferred = true;
    this.channel.sendTyping?.().catch(() => {});
  }

  async reply(opts) {
    const { o, eph, priv } = this._normalize(opts);
    this.replied = true;
    this._ephemeral ||= eph;
    this._reply = await this._send(o, priv);
    if (this._ephemeral && !priv) this._expire(this._reply);
    return this._reply;
  }

  async editReply(opts) {
    const { o } = this._normalize(opts);
    this.replied = true;
    if (!this._reply) {
      this._reply = await this._send(o);
      if (this._ephemeral) this._expire(this._reply);
    } else await this._reply.edit(o);
    return this._reply;
  }

  async followUp(opts) {
    const { o, eph } = this._normalize(opts);
    const m = await this._send(o);
    if (eph) this._expire(m);
    return m;
  }

  async fetchReply() { return this._reply; }
  async deleteReply() { await this._reply?.delete().catch(() => {}); }
}

module.exports = { tokenize, takeWord, usageLines, parseCommand, MessageContext };
