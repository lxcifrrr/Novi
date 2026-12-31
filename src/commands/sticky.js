/** sticky messages + interval auto-messages (staff)
 *
 *  /sticky add|embed|remove|list   — keep a message at the bottom of a channel
 *  /timer  add|embed|remove|list   — repeat a message in a channel on an interval
 *  prefix: n!sticky … / n!timer … (same subcommands; n!stickies / n!timers list)
 *
 * no index.js wiring needed: the loader auto-registers this file's events —
 * MessageCreate reposts stickies, ClientReady arms the timer sweep (lib/sticky-timers).
 * content is plain text ({server} works) or a saved /embed — text and embed are
 * separate subcommands so prefix users can type multi-word messages unquoted.
 */
const { SlashCommandBuilder, Events, MessageFlags, ChannelType, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const kit = require('../lib/embedkit');
const { formatDuration, parseDuration } = require('../lib/time');
const st = require('../lib/sticky-timers');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const chOpt = (o, desc) => o.setName('channel').setDescription(desc).addChannelTypes(...TEXT).setRequired(true);
const ts = (ms) => Math.floor(ms / 1000);

const ok = (i, m) => i.reply({ embeds: [embeds.success(m)] });
const bad = (i, m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
const delMsg = (channel, id) => (id && channel.messages?.delete ? channel.messages.delete(id).catch(() => {}) : Promise.resolve());

/** look up a saved embed by name (replies with the error itself when missing) */
function savedEmbed(i, g, name) {
  const saved = g.embeds?.[name];
  if (!saved || kit.isEmpty(saved)) {
    bad(i, `i can't find an embed called \`${name}\` — build one with \`/embed create\`.`);
    return null;
  }
  return saved;
}

/** can i post (and, for stickies, delete) in this channel? unknown -> try anyway. */
function canPost(i, channel, needDelete) {
  const perms = channel.permissionsFor?.(i.guild.members.me);
  if (!perms) return true;
  const need = needDelete ? ['SendMessages', 'ManageMessages'] : ['SendMessages'];
  return need.every((p) => perms.has(p));
}

const preview = (s) => (s.embed
  ? `embed \`${s.embed}\``
  : `“${(s.text ?? '').slice(0, 60)}${(s.text ?? '').length > 60 ? '…' : ''}”`);

async function stickyExec(i, client) {
  const sub = i.options.getSubcommand(), g = db.guild(i.guild.id), list = st.stickies(i.guild.id);
  if (sub === 'help') return openCmdHelp(i, client, 'sticky');

  if (sub === 'list') {
    const rows = Object.entries(list).map(([chId, s]) =>
      `📌 <#${chId}> ・ ${preview(s)}\n-# set by <@${s.by}> ・ <t:${ts(s.created)}:R>`);
    return i.reply({ embeds: [embeds.base(rows.length ? rows.join('\n') : 'no stickies yet — add one with `/sticky add` ♡', `stickies (${Object.keys(list).length}/${st.MAX_STICKIES})`)] });
  }

  const channel = i.options.getChannel('channel', true);
  if (sub === 'remove') {
    const s = list[channel.id];
    if (!s) return bad(i, `there's no sticky in ${channel}.`);
    delete list[channel.id];
    db.save();
    await delMsg(channel, s.messageId);
    return ok(i, `sticky removed from ${channel}`);
  }

  // add / embed — one sticky per channel, replaces the old one
  if (!canPost(i, channel, true)) return bad(i, `i need **Send Messages** + **Manage Messages** in ${channel} to keep a sticky there.`);
  if (!list[channel.id] && Object.keys(list).length >= st.MAX_STICKIES) return bad(i, `you can have up to ${st.MAX_STICKIES} stickies — remove one first.`);
  let item;
  if (sub === 'add') {
    const text = i.options.getString('message', true);
    if (!text.trim()) return bad(i, 'the sticky text can\'t be empty.');
    item = { text };
  } else {
    const name = i.options.getString('name', true).toLowerCase();
    if (!savedEmbed(i, g, name)) return;
    item = { embed: name };
  }
  const old = list[channel.id];
  const msg = await channel.send(st.render(i.guild, item)).catch(() => null);
  if (!msg) return bad(i, `i couldn't post in ${channel} — check my permissions there.`);
  await delMsg(channel, old?.messageId);
  list[channel.id] = { ...item, messageId: msg.id, by: i.user.id, created: Date.now() };
  db.save();
  return ok(i, `${old ? 'replaced the sticky' : '📌 sticky set'} in ${channel} — i'll keep it at the bottom${item.embed ? ` (embed \`${item.embed}\`)` : ''}`);
}

async function timerExec(i, client) {
  const sub = i.options.getSubcommand(), g = db.guild(i.guild.id), list = st.timers(i.guild.id);
  if (sub === 'help') return openCmdHelp(i, client, 'timer');

  if (sub === 'list') {
    const rows = list.map((t) =>
      `⏰ every **${formatDuration(t.intervalMs)}** in <#${t.channelId}> ・ next <t:${ts(t.nextAt)}:R>\n-# ${preview(t)}${t.quiet ? ' ・ quiet (only when the channel is active)' : ''} ・ id \`${t.id}\``);
    return i.reply({ embeds: [embeds.base(rows.length ? rows.join('\n') : 'no timers yet — add one with `/timer add` ♡', `timers (${list.length}/${st.MAX_TIMERS})`)] });
  }

  if (sub === 'remove') {
    const id = i.options.getString('id', true).trim().toLowerCase();
    const at = list.findIndex((t) => t.id === id);
    if (at < 0) return bad(i, `i can't find a timer with id \`${id}\` — see \`/timer list\`.`);
    list.splice(at, 1);
    db.save();
    return ok(i, 'timer removed');
  }

  // add / embed
  const channel = i.options.getChannel('channel', true);
  const ms = parseDuration(i.options.getString('interval', true));
  if (!ms) return bad(i, 'i couldn\'t read that interval — try `30m`, `1h`, `2h30m` or `1d`.');
  if (ms < st.MIN_INTERVAL_MS) return bad(i, 'timers need an interval of at least **10 minutes**.');
  if (ms > st.MAX_INTERVAL_MS) return bad(i, 'timers can repeat at most every **7 days**.');
  if (!canPost(i, channel, false)) return bad(i, `i need **Send Messages** in ${channel} to post timer messages there.`);
  if (list.length >= st.MAX_TIMERS) return bad(i, `you can have up to ${st.MAX_TIMERS} timers — remove one first.`);
  let item = { channelId: channel.id, intervalMs: ms, quiet: false };
  if (sub === 'add') {
    const text = i.options.getString('message', true);
    if (!text.trim()) return bad(i, 'the timer message can\'t be empty.');
    item.text = text;
    item.quiet = !!i.options.getBoolean('quiet');
  } else {
    const name = i.options.getString('name', true).toLowerCase();
    if (!savedEmbed(i, g, name)) return;
    item.embed = name;
  }
  let id = st.newId();
  while (list.some((t) => t.id === id)) id = st.newId();
  const t = { ...item, id, nextAt: Date.now() + ms, lastSent: 0, fails: 0, by: i.user.id, created: Date.now() };
  list.push(t);
  db.save();
  return ok(i, `⏰ timer set — every **${formatDuration(ms)}** in ${channel}, next <t:${ts(t.nextAt)}:R>\n-# id \`${id}\`${t.quiet ? ' ・ quiet: only sends when the channel has been active' : ''}`);
}

const commands = [
  {
    shortcuts: { stickies: 'list' },
    slash: false,
    data: new SlashCommandBuilder().setName('sticky').setDescription('keep a message pinned to the bottom of a channel')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('help').setDescription('show the sticky messages help page'))
      .addSubcommand((s) => s.setName('add').setDescription('set a text sticky in a channel')
        .addChannelOption((o) => chOpt(o, 'the channel for the sticky'))
        .addStringOption((o) => o.setName('message').setDescription('the sticky text — {server} works').setMaxLength(1000).setRequired(true)))
      .addSubcommand((s) => s.setName('embed').setDescription('use a saved /embed as the sticky')
        .addChannelOption((o) => chOpt(o, 'the channel for the sticky'))
        .addStringOption((o) => o.setName('name').setDescription('saved embed name').setMaxLength(16).setRequired(true)))
      .addSubcommand((s) => s.setName('remove').setDescription('remove the sticky from a channel')
        .addChannelOption((o) => chOpt(o, 'the channel')))
      .addSubcommand((s) => s.setName('list').setDescription("see this server's stickies")),
    execute: stickyExec,
  },
  {
    shortcuts: { timers: 'list' },
    slash: false,
    data: new SlashCommandBuilder().setName('timer').setDescription('repeat a message in a channel on an interval')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('help').setDescription('show the timers help page'))
      .addSubcommand((s) => s.setName('add').setDescription('repeat a text message (min every 10m)')
        .addChannelOption((o) => chOpt(o, 'where to post'))
        .addStringOption((o) => o.setName('interval').setDescription('e.g. 30m, 1h, 2h30m, 1d').setMaxLength(20).setRequired(true))
        .addStringOption((o) => o.setName('message').setDescription('the message — {server} works').setMaxLength(1000).setRequired(true))
        .addBooleanOption((o) => o.setName('quiet').setDescription('only send if the channel has been active since the last send')))
      .addSubcommand((s) => s.setName('embed').setDescription('repeat a saved /embed on an interval')
        .addChannelOption((o) => chOpt(o, 'where to post'))
        .addStringOption((o) => o.setName('interval').setDescription('e.g. 30m, 1h, 2h30m, 1d').setMaxLength(20).setRequired(true))
        .addStringOption((o) => o.setName('name').setDescription('saved embed name').setMaxLength(16).setRequired(true)))
      .addSubcommand((s) => s.setName('remove').setDescription('remove a timer')
        .addStringOption((o) => o.setName('id').setDescription('the timer id (see /timer list)').setMaxLength(8).setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription("see this server's timers")),
    execute: timerExec,
  },
];

const events = {
  [Events.ClientReady]: (client) => { st.register(client); },
  [Events.MessageCreate]: (client, message) => { st.onMessage(client, message); },
};

module.exports = { category: 'staff', commands, events };
