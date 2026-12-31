/**
 * NOVI scripts — the {block} scripting language for embeds & components.
 *
 *  /script save|show|send|list|delete|syntax|variables
 *  /script sequence create|add|list|send|remove   — multi-page saved
 *    embeds / scripts, posted with ◀ ▶ buttons
 *  /script schedule add|list|remove               — publish a saved script,
 *    embed or sequence to a channel on a repeat interval
 *  prefix: n!script … (same subcommands; scripts are prefix-only)
 *
 * Storage (lazy per-guild keys, created on first use — no db.js changes):
 *   guild.scripts         = { [name]: { script, by, at, uses } }   (max 25)
 *   guild.scriptSeqs      = { [name]: { pages: [{kind, name}], by, at } } (max 10, 10 pages each)
 *   guild.scriptSchedules = [ { id, kind, name, channelId, everyMs, nextAt, by, created, sends, fails } ] (max 10)
 *
 * Module: `embeds` (staff section: embeds). The select-menu listener and
 * the schedule sweep both gate on it, like every other Batch 2 handler.
 * No index.js wiring needed: the loader auto-registers this file's events
 * (InteractionCreate for selects, ClientReady arms the schedule sweep).
 */
const crypto = require('crypto');
const {
  SlashCommandBuilder, PermissionFlagsBits: P, MessageFlags, ChannelType, Events,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const kit = require('../lib/embedkit');
const script = require('../lib/noviscript');
const { parseDuration, formatDuration } = require('../lib/time');
const { prefix } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');

const eph = MessageFlags.Ephemeral;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const MAX_SCRIPTS = 25;
const MAX_SEQS = 10;
const MAX_PAGES = 10;
const MAX_SCHEDULES = 10;
const MIN_EVERY_MS = 10 * 60_000; // 10 minutes
const MAX_EVERY_MS = 7 * 864e5;   // 7 days
const MAX_FAILS = 3;
const TICK_MS = 60_000;

// ---------- lazy stores ----------
function scripts(guildId) { const g = db.guild(guildId); g.scripts ??= {}; return g.scripts; }
function seqs(guildId) { const g = db.guild(guildId); g.scriptSeqs ??= {}; return g.scriptSeqs; }
function schedules(guildId) { const g = db.guild(guildId); g.scriptSchedules ??= []; return g.scriptSchedules; }

const nameOpt = (o, desc = 'name (letters/numbers, up to 16, no spaces)') =>
  o.setName('name').setDescription(desc).setMaxLength(16).setRequired(true);
const validName = (n) => kit.validName(n ?? '');

/** render a saved script / embed / sequence page to a send payload */
function renderTarget(guild, kind, name, member, channel) {
  if (kind === 'embed') {
    const saved = db.guild(guild.id).embeds?.[name];
    if (!saved || kit.isEmpty(saved)) throw new Error(`i can't find a saved embed called \`${name}\`.`);
    return { v2: false, payload: { embeds: [kit.toEmbed(saved, member, channel ? { channel } : {})] } };
  }
  if (kind === 'sequence') {
    const seq = seqs(guild.id)[name];
    if (!seq || !seq.pages.length) throw new Error(`i can't find a sequence called \`${name}\`.`);
    return renderPage(guild, seq, 0, member, channel);
  }
  const saved = scripts(guild.id)[name];
  if (!saved) throw new Error(`i can't find a script called \`${name}\` — see \`${prefix}script list\`.`);
  return script.render(saved.script, member, {}, { channel, guildId: guild.id, scriptName: name, guild });
}

/** one page of a sequence -> { v2, payload, total } (nav buttons added by the caller when classic) */
function renderPage(guild, seq, idx, member, channel) {
  const page = seq.pages[idx];
  if (!page) throw new Error('that page doesn\'t exist.');
  const out = renderTarget(guild, page.kind, page.name, member, channel);
  return { ...out, total: seq.pages.length, page: idx };
}

function navRow(seqName, idx, total) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`novi:seq:${seqName}:${idx - 1}`).setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(idx <= 0),
    new ButtonBuilder().setCustomId(`novi:seq:${seqName}:${idx}`).setLabel(`${idx + 1} / ${total}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(`novi:seq:${seqName}:${idx + 1}`).setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(idx >= total - 1),
  );
}

/** payload for a sequence page, with nav buttons when the page is classic (V2 pages can't take classic rows) */
function pagePayload(guild, seqName, idx, member, channel) {
  const seq = seqs(guild.id)[seqName];
  const { v2, payload, total } = renderPage(guild, seq, idx, member, channel);
  if (v2) return payload; // V2 card as-is; jump pages with `n!script sequence send <name> <page>`
  return { ...payload, components: [...(payload.components ?? []), navRow(seqName, idx, total)] };
}

// ---------- schedules ----------
const newId = () => crypto.randomBytes(3).toString('hex');

/** one sweep: send every due schedule, drop ones whose channel is gone or keeps failing */
async function tickSchedules(client) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    if (!isModuleOn(guild.id, 'embeds')) continue;
    const list = schedules(guild.id);
    if (!list.length) continue;
    let changed = false;
    for (const s of [...list]) {
      if (s.nextAt > now) continue;
      const ch = await client.channels.fetch(s.channelId).catch(() => null);
      if (!ch?.send) { list.splice(list.indexOf(s), 1); changed = true; continue; } // channel gone
      let ok = false;
      try {
        const member = guild.members?.me ?? null;
        const out = s.kind === 'sequence'
          ? pagePayload(guild, s.name, 0, member, ch)
          : renderTarget(guild, s.kind, s.name, member, ch).payload;
        await ch.send(out);
        ok = true;
      } catch { ok = false; }
      if (ok) { s.sends = (s.sends ?? 0) + 1; s.fails = 0; s.nextAt = now + s.everyMs; }
      else {
        s.fails = (s.fails ?? 0) + 1;
        s.nextAt = now + s.everyMs;
        if (s.fails >= MAX_FAILS) list.splice(list.indexOf(s), 1);
      }
      changed = true;
    }
    if (changed) db.save();
  }
}

const armed = new WeakSet();
function armSchedules(client) {
  if (armed.has(client)) return false;
  armed.add(client);
  const safe = () => tickSchedules(client).catch((e) => console.error('[script-schedules]', e.message));
  setInterval(safe, TICK_MS);
  setTimeout(safe, 5000); // catch up on schedules that came due while offline
  return true;
}

// ---------- select-menu picks ----------
// A {select:} in a SAVED script re-renders that script with {selected} set
// to the picked value. Preview selects (unsaved) can't re-render — the
// handler says so instead of failing silently.
async function handleSelect(client, i) {
  if (!i.isStringSelectMenu?.() || !i.customId.startsWith('novi:script-select:')) return;
  if (i.guildId && !isModuleOn(i.guildId, 'embeds')) return;
  const rest = i.customId.slice('novi:script-select:'.length);
  const fail = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph }).catch(() => {});
  if (rest.startsWith('preview:')) return fail('that select belongs to a preview — save the script first with `n!script save`, then send it.');
  const [guildId, name] = rest.split(':'); // customId is guildId:scriptName:selectId
  if (guildId !== i.guildId) return fail('that select belongs to another server.');
  const saved = scripts(i.guildId)[name];
  if (!saved) return fail('that script no longer exists.');
  const picked = i.values?.[0] ?? '';
  try {
    const out = script.render(saved.script, i.member, { selected: picked, 'selected.label': picked }, {
      channel: i.channel, guildId: i.guildId, scriptName: name, guild: i.guild,
    });
    await i.reply({ ...out.payload, flags: out.payload.flags, ephemeral: true }).catch(() => {});
  } catch (e) {
    return fail(e.message);
  }
}

// ---------- sequence page buttons ----------
async function handleSeqButton(i, client) {
  const parts = i.customId.split(':'); // novi:seq:<seqName>:<page>
  const name = parts[2];
  const idx = Number(parts[3]);
  if (!Number.isInteger(idx)) return;
  if (i.guildId && !isModuleOn(i.guildId, 'embeds')) return;
  const seq = seqs(i.guildId)[name];
  if (!seq || !seq.pages[idx]) {
    return i.reply({ embeds: [embeds.error('that sequence no longer exists.')], flags: eph }).catch(() => {});
  }
  try {
    await i.update(pagePayload(i.guild, name, idx, i.member, i.channel));
  } catch {
    await i.reply({ embeds: [embeds.error('something went wrong flipping that page.')], flags: eph }).catch(() => {});
  }
}

// ---------- the command ----------
const kindChoices = [
  { name: 'script', value: 'script' },
  { name: 'embed', value: 'embed' },
  { name: 'sequence', value: 'sequence' },
];
const seqKindChoices = [
  { name: 'embed', value: 'embed' },
  { name: 'script', value: 'script' },
];

const commands = [
  {
    slash: false,
    data: new SlashCommandBuilder().setName('script').setDescription('novi scripts — embeds & components from {blocks}')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('help').setDescription('show the scripts help page'))
      .addSubcommand((s) => s.setName('save').setDescription('save a script (the script text is everything after the name)')
        .addStringOption((o) => nameOpt(o))
        .addStringOption((o) => o.setName('script').setDescription('the script — {container} {text: …} {if: …} …').setMaxLength(4000).setRequired(true)))
      .addSubcommand((s) => s.setName('show').setDescription('preview a saved script here').addStringOption((o) => nameOpt(o)))
      .addSubcommand((s) => s.setName('send').setDescription('send a saved script')
        .addStringOption((o) => nameOpt(o))
        .addChannelOption((o) => o.setName('channel').setDescription('where (default: here)').addChannelTypes(...TEXT)))
      .addSubcommand((s) => s.setName('delete').setDescription('delete a saved script').addStringOption((o) => nameOpt(o)))
      .addSubcommand((s) => s.setName('syntax').setDescription('list the {blocks} you can use'))
      .addSubcommand((s) => s.setName('variables').setDescription('list the {variables} you can use'))
      .addSubcommandGroup((g) => g.setName('sequence').setDescription('multi-page saved embeds / scripts')
        .addSubcommand((s) => s.setName('create').setDescription('start a new page sequence').addStringOption((o) => nameOpt(o, 'sequence name')))
        .addSubcommand((s) => s.setName('add').setDescription('add a page (a saved embed or script)')
          .addStringOption((o) => o.setName('seq').setDescription('sequence name').setMaxLength(16).setRequired(true))
          .addStringOption((o) => o.setName('type').setDescription('what kind of page').addChoices(...seqKindChoices).setRequired(true))
          .addStringOption((o) => o.setName('item').setDescription('saved embed / script name').setMaxLength(16).setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('your sequences (or one sequence\'s pages)')
          .addStringOption((o) => o.setName('seq').setDescription('sequence name').setMaxLength(16)))
        .addSubcommand((s) => s.setName('send').setDescription('post a sequence with page buttons')
          .addStringOption((o) => o.setName('seq').setDescription('sequence name').setMaxLength(16).setRequired(true))
          .addChannelOption((o) => o.setName('channel').setDescription('where (default: here)').addChannelTypes(...TEXT))
          .addIntegerOption((o) => o.setName('page').setDescription('start on this page (default: 1)').setMinValue(1).setMaxValue(MAX_PAGES)))
        .addSubcommand((s) => s.setName('remove').setDescription('remove a page, or the whole sequence')
          .addStringOption((o) => o.setName('seq').setDescription('sequence name').setMaxLength(16).setRequired(true))
          .addIntegerOption((o) => o.setName('index').setDescription('page number to remove (empty = the whole sequence)').setMinValue(1).setMaxValue(MAX_PAGES))))
      .addSubcommandGroup((g) => g.setName('schedule').setDescription('publish a saved script / embed / sequence on a repeat')
        .addSubcommand((s) => s.setName('add').setDescription('publish on a repeat (min every 10m)')
          .addStringOption((o) => nameOpt(o, 'saved script / embed / sequence name'))
          .addChannelOption((o) => o.setName('channel').setDescription('where to publish').addChannelTypes(...TEXT).setRequired(true))
          .addStringOption((o) => o.setName('every').setDescription('how often — e.g. 1h, 30m, 1d, 1w').setMaxLength(16).setRequired(true))
          .addStringOption((o) => o.setName('kind').setDescription('what the name is (default: script)').addChoices(...kindChoices)))
        .addSubcommand((s) => s.setName('list').setDescription('your scheduled publishes'))
        .addSubcommand((s) => s.setName('remove').setDescription('stop a scheduled publish').addStringOption((o) => o.setName('id').setDescription('schedule id (from list)').setRequired(true)))),

    async execute(i, client) {
      if (!isModuleOn(i.guild.id, 'embeds')) {
        return i.reply({ embeds: [embeds.warn(`the **Embed builder** module is turned off in this server — a staff member can turn it on with \`${prefix}setup\``)], flags: eph });
      }
      const group = i.options.getSubcommandGroup(false);
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'script');
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const all = scripts(i.guild.id);
      const ts = (ms) => Math.floor(ms / 1000);

      // ---------- scripts ----------
      if (!group) {
        if (sub === 'list') {
          const rows = Object.entries(all).map(([n, s]) =>
            `• \`${n}\` ・ ${s.script.length} chars ・ used ${s.uses ?? 0}×\n-# \`${s.script.replace(/\n/g, ' ').slice(0, 80)}${s.script.length > 80 ? '…' : ''}\``);
          const seqCount = Object.keys(seqs(i.guild.id)).length;
          const schCount = schedules(i.guild.id).length;
          return i.reply({ embeds: [embeds.base(
            (rows.length ? rows.join('\n') : 'nothing saved yet — try `n!script save welcome {container}{text: hi {user}!}`') +
            `\n\n-# ${seqCount} sequence${seqCount === 1 ? '' : 's'} ・ ${schCount} scheduled publish${schCount === 1 ? '' : 'es'}`,
            `scripts (${Object.keys(all).length}/${MAX_SCRIPTS})`)] });
        }
        if (sub === 'syntax') return i.reply({ embeds: [embeds.base(script.SYNTAX, 'script blocks')] });
        if (sub === 'variables') return i.reply({ embeds: [embeds.base(script.VARIABLES, 'script variables')] });

        const name = i.options.getString('name', true).toLowerCase();
        if (!validName(name)) return bad('names can only use letters, numbers, `_` and `-` (up to 16, no spaces).');

        if (sub === 'save') {
          const raw = i.options.getString('script', true);
          try { script.validate(raw, i.member); }
          catch (e) { return bad(e.message); }
          if (!all[name] && Object.keys(all).length >= MAX_SCRIPTS) return bad(`you've reached the limit of ${MAX_SCRIPTS} saved scripts. delete one first.`);
          all[name] = { script: raw, by: i.user.id, at: Date.now(), uses: all[name]?.uses ?? 0 };
          db.save();
          return ok(`saved script \`${name}\` — preview it with \`${prefix}script show ${name}\``);
        }
        if (!all[name]) return bad(`i can't find a script called \`${name}\` — see \`${prefix}script list\`.`);

        if (sub === 'delete') {
          delete all[name];
          db.save();
          return ok(`deleted script \`${name}\``);
        }
        if (sub === 'show' || sub === 'send') {
          let out;
          try { out = script.render(all[name].script, i.member, {}, { channel: i.channel, guildId: i.guild.id, scriptName: name, guild: i.guild }); }
          catch (e) { return bad(e.message); }
          all[name].uses = (all[name].uses ?? 0) + 1;
          db.save();
          if (sub === 'show') return i.reply(out.payload);
          const ch = i.options.getChannel('channel') ?? i.channel;
          try { await ch.send(out.payload); }
          catch { return bad("i can't send messages in that channel."); }
          return i.reply({ embeds: [embeds.success(`sent \`${name}\` to ${ch}`)], flags: eph });
        }
        return undefined;
      }

      // ---------- sequences ----------
      if (group === 'sequence') {
        const list = seqs(i.guild.id);
        if (sub === 'list') {
          const seqName = i.options.getString('seq')?.toLowerCase();
          if (seqName) {
            const seq = list[seqName];
            if (!seq) return bad(`i can't find a sequence called \`${seqName}\`.`);
            const rows = seq.pages.map((p, n) => `${n + 1}. \`${p.name}\` (${p.kind})`);
            return i.reply({ embeds: [embeds.base(rows.join('\n'), `sequence \`${seqName}\` (${seq.pages.length}/${MAX_PAGES} pages)`)] });
          }
          const rows = Object.entries(list).map(([n, s]) => `• \`${n}\` ・ ${s.pages.length} page${s.pages.length === 1 ? '' : 's'}`);
          return i.reply({ embeds: [embeds.base(rows.length ? rows.join('\n') : 'no sequences yet — start one with `n!script sequence create intro`', `sequences (${Object.keys(list).length}/${MAX_SEQS})`)] });
        }
        const seqName = i.options.getString('seq', true).toLowerCase();
        if (!validName(seqName)) return bad('sequence names can only use letters, numbers, `_` and `-` (up to 16, no spaces).');

        if (sub === 'create') {
          if (list[seqName]) return bad(`\`${seqName}\` already exists.`);
          if (Object.keys(list).length >= MAX_SEQS) return bad(`you can have up to ${MAX_SEQS} sequences.`);
          list[seqName] = { pages: [], by: i.user.id, at: Date.now() };
          db.save();
          return ok(`sequence \`${seqName}\` started — add pages with \`${prefix}script sequence add ${seqName} embed <name>\``);
        }
        const seq = list[seqName];
        if (!seq) return bad(`i can't find a sequence called \`${seqName}\`.`);

        if (sub === 'add') {
          const kind = i.options.getString('type', true);
          const item = i.options.getString('item', true).toLowerCase();
          if (seq.pages.length >= MAX_PAGES) return bad(`a sequence can have up to ${MAX_PAGES} pages.`);
          if (kind === 'embed') {
            const saved = db.guild(i.guild.id).embeds?.[item];
            if (!saved || kit.isEmpty(saved)) return bad(`i can't find a saved embed called \`${item}\`.`);
          } else if (!all[item]) {
            return bad(`i can't find a script called \`${item}\`.`);
          }
          seq.pages.push({ kind, name: item });
          db.save();
          return ok(`added \`${item}\` (${kind}) as page ${seq.pages.length} of \`${seqName}\``);
        }
        if (sub === 'remove') {
          const index = i.options.getInteger('index');
          if (!index) {
            delete list[seqName];
            db.save();
            return ok(`deleted sequence \`${seqName}\``);
          }
          if (index < 1 || index > seq.pages.length) return bad(`\`${seqName}\` only has ${seq.pages.length} page${seq.pages.length === 1 ? '' : 's'}.`);
          const [gone] = seq.pages.splice(index - 1, 1);
          db.save();
          return ok(`removed page ${index} (\`${gone.name}\`) from \`${seqName}\` — ${seq.pages.length} page${seq.pages.length === 1 ? '' : 's'} left`);
        }
        if (sub === 'send') {
          if (!seq.pages.length) return bad(`\`${seqName}\` has no pages yet — add one first.`);
          const page = Math.min(i.options.getInteger('page') ?? 1, seq.pages.length) - 1;
          const ch = i.options.getChannel('channel') ?? i.channel;
          let payload;
          try { payload = pagePayload(i.guild, seqName, page, i.member, ch); }
          catch (e) { return bad(e.message); }
          try { await ch.send(payload); }
          catch { return bad("i can't send messages in that channel."); }
          return i.reply({ embeds: [embeds.success(`sent sequence \`${seqName}\` to ${ch}`)], flags: eph });
        }
        return undefined;
      }

      // ---------- schedules ----------
      if (group === 'schedule') {
        const list = schedules(i.guild.id);
        if (sub === 'list') {
          const rows = list.map((s) =>
            `• \`${s.id}\` ・ ${s.kind} \`${s.name}\` → <#${s.channelId}> every ${formatDuration(s.everyMs)}\n-# next <t:${ts(s.nextAt)}:R> ・ sent ${s.sends ?? 0}×`);
          return i.reply({ embeds: [embeds.base(rows.length ? rows.join('\n') : 'nothing scheduled — add one with `n!script schedule add welcome #announcements 1d`', `scheduled publishes (${list.length}/${MAX_SCHEDULES})`)] });
        }
        if (sub === 'remove') {
          const id = i.options.getString('id', true);
          const at = list.findIndex((s) => s.id === id);
          if (at < 0) return bad(`i can't find a schedule called \`${id}\` — see \`${prefix}script schedule list\`.`);
          list.splice(at, 1);
          db.save();
          return ok(`stopped schedule \`${id}\``);
        }
        // add
        const name = i.options.getString('name', true).toLowerCase();
        const kind = i.options.getString('kind') ?? 'script';
        const everyMs = parseDuration(i.options.getString('every', true));
        if (!everyMs) return bad('i couldn\'t read that interval — try something like `30m`, `1h` or `1d`.');
        if (everyMs < MIN_EVERY_MS) return bad('the shortest repeat is every 10 minutes.');
        if (everyMs > MAX_EVERY_MS) return bad('the longest repeat is every 7 days.');
        if (list.length >= MAX_SCHEDULES) return bad(`you can have up to ${MAX_SCHEDULES} scheduled publishes.`);
        try { renderTarget(i.guild, kind, name, i.member, i.options.getChannel('channel', true)); }
        catch (e) { return bad(e.message); }
        const ch = i.options.getChannel('channel', true);
        const perms = ch.permissionsFor?.(i.guild.members.me);
        if (perms && !perms.has('SendMessages')) return bad(`i can't send messages in ${ch}.`);
        const s = { id: newId(), kind, name, channelId: ch.id, everyMs, nextAt: Date.now() + everyMs, by: i.user.id, created: Date.now(), sends: 0, fails: 0 };
        list.push(s);
        db.save();
        return ok(`scheduled \`${name}\` (${kind}) to <#${ch.id}> every ${formatDuration(everyMs)} — first post <t:${ts(s.nextAt)}:R> ・ id \`${s.id}\``);
      }
      return undefined;
    },
  },
];

module.exports = {
  category: 'staff',
  commands,
  buttons: { 'novi:seq': handleSeqButton },
  events: {
    [Events.InteractionCreate]: (client, i) => handleSelect(client, i),
    [Events.ClientReady]: (client) => { armSchedules(client); },
  },
  // exported for offline tests
  scripts, seqs, schedules, renderTarget, renderPage, pagePayload, tickSchedules, armSchedules, handleSelect, handleSeqButton,
  MAX_SCRIPTS, MAX_SEQS, MAX_PAGES, MAX_SCHEDULES,
};
