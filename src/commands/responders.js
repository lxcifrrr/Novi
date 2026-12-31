/**
 * Auto responders: trigger-based auto replies — `/autoresponder add|edit|remove|list|reset|variables`
 * (prefix: `n!autoresponder …`, also `n!responder …` and `n!ar …`).
 * Fires automatically when a message matches a trigger, no prefix needed.
 * The listener itself lives in lib/responders.js and is wired through the
 * `events` export below (picked up by lib/loader.js — no shared-file edits).
 *
 * Prefix syntax, Spite style: the trigger and reply are split on the first
 * comma — `n!autoresponder add Hi, Hello {user.mention}!` — and --flags
 * turn on the extras: `--delete` (delete the trigger message),
 * `--strict` / `--not-strict`, `--destruct <seconds>`, `--mention`
 * (let the reply actually ping). Legacy positional syntax still works:
 * `n!autoresponder add hello "hi there!"`. Attach an image or gif to
 * the command and it becomes the reply (its URL is sent as the message).
 */
const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits: P, Events, ChannelType } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const responders = require('../lib/responders');
const { openCmdHelp, openVariables } = require('../lib/menu');
const { tokenize } = require('../lib/ctx');

const eph = MessageFlags.Ephemeral;
const MAX = responders.MAX;

/** reply comes right after trigger so prefix users can just do `add <trigger> "<reply>"` */
const extras = (s) => s
  .addStringOption((o) => o.setName('match').setDescription('strict = the whole message must equal the trigger; contains = anywhere in it').addChoices(
    { name: 'contains', value: 'contains' },
    { name: 'strict', value: 'strict' }))
  .addBooleanOption((o) => o.setName('delete-trigger').setDescription('delete the message that triggered the reply'))
  .addIntegerOption((o) => o.setName('self-destruct').setDescription('delete novi’s reply after this many seconds (0 = keep it)').setMinValue(0).setMaxValue(86400))
  .addRoleOption((o) => o.setName('add-role').setDescription('role to give when the trigger fires'))
  .addRoleOption((o) => o.setName('remove-role').setDescription('role to take away when the trigger fires'))
  .addChannelOption((o) => o.setName('channel').setDescription('only fire in this channel (empty = every channel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildPublicThread, ChannelType.GuildPrivateThread))
  .addStringOption((o) => o.setName('embed').setDescription('or send a saved /embed instead of text'))
  .addAttachmentOption((o) => o.setName('image').setDescription('attach an image or gif to send as the reply'));

const triggerOpt = (o, req) => o.setName('trigger').setDescription('word or phrase to watch for (2-100 characters)').setMaxLength(100).setRequired(req);
const replyOpt = (o, req) => o.setName('reply').setDescription('what novi says back (supports {user} {user.mention} {server} {count})').setMaxLength(1500).setRequired(req);

// ---------- Spite-style prefix syntax (via the rewriteInput hook) ----------
// Only engages for add/edit when the input has a top-level comma or a --flag;
// everything else passes through untouched, so legacy positional syntax
// keeps working exactly as before.
//
// Why a marker: the generic parser (lib/ctx.js — do not touch) has no
// "leave this blank" token. `-` works for the reply slot (a free string),
// but it is rejected for the match choices, the delete-trigger boolean and
// the self-destruct integer (verified against parseCommand). So the rewrite
// fills those slots with real values and, for edit, records which ones were
// only bridged to reach a later slot in a ⟦novi:…⟧ marker on the reply
// token; execute() treats bridged slots as unchanged. For add the bridged
// values ARE the defaults, so no marker is needed there — except `mention`,
// which has no slot in the slash definition at all and rides the marker too.
const FLAG_DEFS = {
  '--delete': { key: 'delete', value: true },
  '--no-delete': { key: 'delete', value: false },
  '--strict': { key: 'match', value: 'strict' },
  '--not-strict': { key: 'match', value: 'contains' },
  '--contains': { key: 'match', value: 'contains' },
  '--mention': { key: 'mention', value: true },
  '--no-mention': { key: 'mention', value: false },
  '--destruct': { key: 'destruct', takesValue: true },
  '--self-destruct': { key: 'destruct', takesValue: true },
};
const SLOT_LETTER = { match: 'm', delete: 'd', destruct: 's' };
const q = (s) => `"${String(s).replaceAll('"', "'")}"`;

/** strip the rewrite marker off a reply -> { text, bridged:Set, mention:true|false|null } */
function parseMarker(reply) {
  const out = { text: reply ?? null, bridged: new Set(), mention: null };
  if (typeof reply !== 'string') return out;
  const m = reply.match(/⟦novi:([^⟧]*)⟧$/);
  if (!m) { out.text = reply; return out; }
  out.text = reply.slice(0, m.index);
  for (const part of m[1].split(',')) {
    if (part.startsWith('b=')) for (const c of part.slice(2)) out.bridged.add(c);
    else if (part === 'mention') out.mention = true;
    else if (part === 'nomention') out.mention = false;
  }
  return out;
}

function rewriteInput(input) {
  const head = input.match(/^\s*(\S+)\s*([\s\S]*)$/);
  if (!head) return input;
  const sub = head[1].toLowerCase();
  if (sub !== 'add' && sub !== 'edit') return input;
  const isEdit = sub === 'edit';
  const rest = head[2] ?? '';

  // pull --flags out (quote-aware: a flag inside quotes is reply text)
  const flags = {};
  const content = [];
  const toks = tokenize(rest);
  for (let n = 0; n < toks.length; n++) {
    const t = toks[n];
    if (!t.quoted && t.value.startsWith('--')) {
      const f = FLAG_DEFS[t.value.toLowerCase()];
      if (f) {
        if (f.takesValue) {
          const v = toks[n + 1];
          flags.destruct = v ? v.value : undefined;
          if (v) n++;
        } else flags[f.key] = f.value;
        continue;
      }
    }
    content.push(t);
  }

  const commaAt = content.findIndex((t) => !t.quoted && t.value.includes(','));
  if (commaAt < 0 && !Object.keys(flags).length) return input; // legacy passthrough

  let trigger, reply, leftovers;
  if (commaAt >= 0) {
    // Spite syntax: everything before the first top-level comma is the
    // trigger, everything after it is the reply
    const ct = content[commaAt];
    const at = ct.value.indexOf(',');
    const before = content.slice(0, commaAt).map((t) => t.value);
    if (at > 0) before.push(ct.value.slice(0, at));
    trigger = before.join(' ').trim();
    const after = [];
    if (at < ct.value.length - 1) after.push(ct.value.slice(at + 1));
    after.push(...content.slice(commaAt + 1).map((t) => t.value));
    reply = after.join(' ').trim();
    leftovers = [];
  } else {
    if (!content.length) return input;
    trigger = content[0].value;
    const restToks = content.slice(1);
    if (restToks[0]?.quoted) {
      // legacy shape: the reply is the quoted token, the rest are extras
      reply = restToks[0].value;
      leftovers = restToks.slice(1);
    } else {
      reply = restToks.map((t) => t.value).join(' ');
      leftovers = [];
    }
  }
  if (!trigger) return input;

  // core slots, in slash-definition order: match, delete-trigger, self-destruct
  const defaults = { match: 'contains', delete: 'no', destruct: '0' };
  const given = {
    match: flags.match,
    delete: flags.delete === undefined ? undefined : (flags.delete ? 'yes' : 'no'),
    destruct: flags.destruct,
  };
  const order = ['match', 'delete', 'destruct'];
  const slots = [];
  const bridged = [];
  if (!isEdit) {
    for (const k of order) slots.push(given[k] ?? defaults[k]);
  } else {
    const last = order.reduce((acc, k, i) => (given[k] !== undefined ? i : acc), -1);
    for (let i = 0; i <= last; i++) {
      const k = order[i];
      if (given[k] !== undefined) slots.push(given[k]);
      else { slots.push(defaults[k]); bridged.push(SLOT_LETTER[k]); }
    }
  }

  const marker = [];
  if (bridged.length) marker.push(`b=${bridged.join('')}`);
  if (flags.mention === true) marker.push('mention');
  if (flags.mention === false && isEdit) marker.push('nomention');
  let replyOut = reply || '-';
  if (marker.length) replyOut += `⟦novi:${marker.join(',')}⟧`;

  const tail = leftovers.map((t) => (t.quoted ? q(t.value) : t.value)).join(' ');
  return [sub, q(trigger), q(replyOut), ...slots, tail].filter((p) => p !== '').join(' ');
}

const commands = [
  {
    slash: false,
    data: new SlashCommandBuilder().setName('autoresponder').setDescription('auto replies that fire when someone says a trigger word')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the auto responders help page'))
      .addSubcommand((s) => extras(s.setName('add').setDescription('add an auto responder').addStringOption((o) => triggerOpt(o, true)).addStringOption((o) => replyOpt(o, false))))
      .addSubcommand((s) => extras(s.setName('edit').setDescription('change an auto responder').addStringOption((o) => triggerOpt(o, true)).addStringOption((o) => replyOpt(o, false)))
        .addBooleanOption((o) => o.setName('clear-roles').setDescription('drop the role grant / removal'))
        .addBooleanOption((o) => o.setName('clear-channel').setDescription('fire in every channel again'))
        .addBooleanOption((o) => o.setName('clear-embed').setDescription('stop sending the saved embed')))
      .addSubcommand((s) => s.setName('remove').setDescription('delete an auto responder').addStringOption((o) => triggerOpt(o, true)))
      .addSubcommand((s) => s.setName('list').setDescription('all auto responders'))
      .addSubcommand((s) => s.setName('reset').setDescription('delete ALL auto responders in this server').addStringOption((o) => o.setName('confirm').setDescription('type confirm to go ahead')))
      .addSubcommand((s) => s.setName('variables').setDescription('list the {variables} you can use in replies')),
    aliases: ['responder', 'ar'],
    rewriteInput,

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'autoresponder');
      const g = db.guild(i.guild.id), all = responders.store(i.guild.id);
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

      if (sub === 'list') {
        const entries = Object.values(all);
        const desc = entries.length
          ? entries.map((r) => `\`${r.trigger}\` ・ ${r.match} ・ used ${r.uses ?? 0}×\n-# ${responders.summarize(r)}`).join('\n')
          : 'none yet — add one with `/autoresponder add`';
        return i.reply({ embeds: [embeds.base(desc.slice(0, 4000), `auto responders (${entries.length}/${MAX})`)] });
      }

      if (sub === 'reset') {
        const n = Object.keys(all).length;
        if (!n) return i.reply({ embeds: [embeds.base('no auto responders to reset.', 'auto responders')] });
        if (i.options.getString('confirm') !== 'confirm') {
          return i.reply({ embeds: [embeds.warn(`this deletes all **${n}** auto responder${n === 1 ? '' : 's'} in this server.\nrun \`/autoresponder reset confirm\` to go ahead.`)] });
        }
        for (const k of Object.keys(all)) delete all[k];
        db.save();
        return i.reply({ embeds: [embeds.success(`deleted **${n}** auto responder${n === 1 ? '' : 's'}.`)] });
      }

      if (sub === 'variables') {
        // the full list lives in `n!variables` now — same paged list, always in sync
        return openVariables(i, client);
      }

      const trigger = i.options.getString('trigger', true).trim().toLowerCase();
      if (!responders.validTrigger(trigger)) return bad('triggers are 2-100 characters, one line, and can’t start with the bot prefix.');
      const r = all[trigger];

      if (sub === 'remove') {
        if (!r) return bad(`there’s no responder for \`${trigger}\`.`);
        delete all[trigger];
        db.save();
        return i.reply({ embeds: [embeds.success(`deleted responder \`${trigger}\``)] });
      }

      // shared validation for add + edit — the reply may carry the rewrite
      // marker (⟦novi:…⟧) when --flags were used; strip it first. `-` as
      // the reply means "no reply / leave it" (the only slot `-` survives).
      const rawReply = i.options.getString('reply');
      const mk = parseMarker(rawReply);
      let reply = rawReply === null ? null : (mk.text === '-' ? null : mk.text);
      // an attached image/gif can be the reply: its URL is sent as the
      // message content, which Discord auto-embeds as the image. Text wins
      // when both are given; a non-image attachment is refused.
      const image = i.options.getAttachment('image');
      if (reply === null && image) {
        if (image.contentType && !image.contentType.startsWith('image/')) return bad('that attachment isn’t an image — attach a png, jpg or gif and try again.');
        reply = image.url;
      }
      const emb = i.options.getString('embed')?.toLowerCase();
      const addRole = i.options.getRole('add-role'), removeRole = i.options.getRole('remove-role');
      const channel = i.options.getChannel('channel');
      // bridged slots (edit only) read as "not given" — the rewrite filled
      // them with defaults just to reach a later slot
      const match = mk.bridged.has('m') ? null : i.options.getString('match');
      const del = mk.bridged.has('d') ? null : i.options.getBoolean('delete-trigger');
      const selfDestruct = mk.bridged.has('s') ? null : i.options.getInteger('self-destruct');
      const mention = mk.mention;
      if (reply !== null && reply.length > 1500) return bad('the reply is too long (max 1500 characters).');
      if (emb && !g.embeds[emb]) return bad(`i can’t find a saved embed called \`${emb}\` — see \`/embed list\`.`);
      if (addRole && removeRole && addRole.id === removeRole.id) return bad('add-role and remove-role can’t be the same role.');
      for (const role of [addRole, removeRole]) {
        if (!role) continue;
        const err = responders.roleUsable(i.guild, role.id);
        if (err) return bad(err);
      }

      if (sub === 'add') {
        if (r) return bad(`\`${trigger}\` exists — use \`/autoresponder edit\`.`);
        if (Object.keys(all).length >= MAX) return bad(`a server can have up to ${MAX} auto responders.`);
        if (!reply && !emb) return bad('give it some `reply` text or a saved `embed`.');
        const nr = {
          trigger, match: match ?? 'contains',
          reply: reply ?? undefined, embed: emb ?? undefined,
          deleteTrigger: del ?? false,
          selfDestruct: selfDestruct ?? 0,
          mention: mention === true,
          addRole: addRole?.id, removeRole: removeRole?.id, channel: channel?.id,
          uses: 0, by: i.user.id, at: Date.now(),
        };
        all[trigger] = nr;
        db.save();
        return i.reply({ embeds: [embeds.make(colors.main, `\`${trigger}\` is live ♡\n-# ${responders.summarize(nr)}`, '✧ responder added')] });
      }

      // edit — only the options given change
      if (!r) return bad(`there’s no responder for \`${trigger}\` — add it with \`/autoresponder add\`.`);
      // validate the resulting state before touching the stored responder
      const nextReply = reply !== null ? reply : r.reply;
      const nextEmbed = i.options.getBoolean('clear-embed') ? undefined : (emb ?? r.embed);
      if (!nextReply && !nextEmbed) return bad('a responder needs some `reply` text or a saved `embed` — set one before clearing the other.');
      if (reply !== null) r.reply = reply;
      if (emb) r.embed = emb;
      if (match) r.match = match;
      if (del !== null) r.deleteTrigger = del;
      if (selfDestruct !== null) r.selfDestruct = selfDestruct;
      if (mention !== null) r.mention = mention;
      if (addRole) r.addRole = addRole.id;
      if (removeRole) r.removeRole = removeRole.id;
      if (channel) r.channel = channel.id;
      if (i.options.getBoolean('clear-roles')) { delete r.addRole; delete r.removeRole; }
      if (i.options.getBoolean('clear-channel')) delete r.channel;
      if (i.options.getBoolean('clear-embed')) delete r.embed;
      db.save();
      await i.reply({ embeds: [embeds.make(colors.main, `\`${trigger}\` updated ♡\n-# ${responders.summarize(r)}`, '✧ responder updated')] });
    },
  },
];

module.exports = {
  category: 'staff',
  commands,
  events: {
    [Events.MessageCreate]: (client, message) => responders.handleMessage(client, message),
  },
  rewriteInput, // exported for offline tests
  parseMarker,
};
