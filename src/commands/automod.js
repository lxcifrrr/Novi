/** /automod (staff) + /modlogs — spam, link, word and raid protection with escalating, reversible actions */
const { SlashCommandBuilder, Events, MessageFlags, ChannelType, EmbedBuilder, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const { colors } = require('../lib/theme');
const { rel } = require('../lib/ui');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');
const sec = require('../lib/security');

const eph = MessageFlags.Ephemeral;
const STRIKE_WINDOW = 3600_000, TIMEOUT_AFTER = 3, TIMEOUT_MS = 10 * 60_000;
const spamWindows = new Map(), strikes = new Map(), raidJoins = new Map(), lastRaidAlert = new Map();

// ---------- detection (pure, easy to test) ----------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()]+|\bdiscord(?:app)?\.(?:gg|com\/invite)\/[^\s<>()]+/gi;

function hostOf(raw) {
  try { return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
}
function scanText(auto, content) {
  const hits = [];
  const text = String(content ?? '');
  if (auto.words.on && auto.words.list.length) {
    const lower = text.toLowerCase();
    if (auto.words.list.some((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(w)}($|[^\\p{L}\\p{N}])`, 'iu').test(lower))) hits.push('words');
  }
  if (auto.links.on) {
    const bad = (text.match(URL_RE) ?? []).some((u) => {
      const raw = /discord(?:app)?\.(?:gg|com\/invite)/i.test(u) ? (u.toLowerCase().includes('discord.gg') ? 'discord.gg' : 'discord.com/invite') : u;
      const host = hostOf(raw);
      return host && !auto.links.allow.some((a) => host === a || host.endsWith(`.${a}`));
    });
    if (bad) hits.push('links');
  }
  return hits;
}
exports.scanText = scanText;

function spamHit(auto, key, msgId, now = Date.now()) {
  const w = (spamWindows.get(key) ?? []).filter((m) => now - m.t < auto.spam.secs * 1000);
  w.push({ t: now, id: msgId });
  spamWindows.set(key, w);
  return w.length >= auto.spam.count ? w : null;
}

const exempt = (member, channel, auto) =>
  !member || member.user.bot || access.isStaff(member) || auto.exemptChannels.includes(channel.id) || auto.exemptChannels.includes(channel.parentId) ||
  member.roles.cache.some((r) => auto.exemptRoles.includes(r.id));

async function modlog(guild, auto, embed) {
  const ch = auto.log ? await guild.channels.fetch(auto.log).catch(() => null) : null;
  await ch?.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

async function enforce(msg, auto, rule, extraIds = []) {
  const { guild, member, author, channel } = msg;
  const ids = [msg.id, ...extraIds];
  if (ids.length > 1) await channel.bulkDelete(ids, true).catch(() => msg.delete().catch(() => {}));
  else await msg.delete().catch(() => {});

  const key = `${guild.id}:${author.id}`, now = Date.now();
  const list = (strikes.get(key) ?? []).filter((t) => now - t < STRIKE_WINDOW);
  list.push(now); strikes.set(key, list);
  const n = list.length;

  let action = 'message removed + warning';
  if (n >= TIMEOUT_AFTER && member?.moderatable) {
    await member.timeout(TIMEOUT_MS, `automod: ${rule} (strike ${n})`).catch(() => {});
    action = `message removed + **${TIMEOUT_MS / 60000} min timeout** (strike ${n})`;
  } else {
    const note = await channel.send({ content: `${author}`, embeds: [embeds.warn(`that message was removed (${{ words: 'filtered word', links: 'links aren\'t allowed here', spam: 'slow down — too many messages' }[rule]}). strike ${n}/${TIMEOUT_AFTER}`)], allowedMentions: { users: [author.id] } }).catch(() => null);
    if (note) setTimeout(() => note.delete().catch(() => {}), 7000);
  }
  const g = db.guild(guild.id); g.cases++;
  g.caselog.push({ id: g.cases, type: `automod ${rule}`, user: author.id, mod: guild.client.user.id, reason: `automod: ${rule}`, at: now });
  if (g.caselog.length > 200) g.caselog.shift();
  addFilterPoint(auto, author.id, rule, 1);
  db.save();
  await modlog(guild, auto, new EmbedBuilder().setColor(colors.butter).setTitle(`🛡️ automod ・ ${rule}`).addFields(
    { name: 'member', value: `${author} (\`${author.id}\`)`, inline: true }, { name: 'channel', value: `${channel}`, inline: true },
    { name: 'action', value: action }, ...(rule !== 'spam' && msg.content ? [{ name: 'message', value: msg.content.slice(0, 300) }] : []),
  ).setTimestamp());
}

// ---------- filter points + name filter (Batch 2 security depth) ----------
// Filter points persist in db.guild(id).automod.strikes:
//   { userId: { points, log: [{ rule, at }] } } — 1 point per automod hit
// (spam / links / words / name). Staff view them with `n!automod points
// view` and clear them with `n!automod points clear`. They never expire
// on their own and never punish by themselves — they are a paper trail.
function addFilterPoint(auto, userId, rule, points = 1) {
  auto.strikes ??= {};
  const rec = (auto.strikes[userId] ??= { points: 0, log: [] });
  rec.points += points;
  rec.log.push({ rule, at: Date.now() });
  if (rec.log.length > 20) rec.log.shift();
  return rec.points;
}

/** rename a member whose username / nickname matches the name filter. Returns the matched word, or null. */
async function checkName(client, member) {
  if (!member || member.user.bot) return null;
  if (!isModuleOn(member.guild.id, 'automod')) return null;
  const auto = db.guild(member.guild.id).automod;
  auto.names ??= { on: false, list: [] };
  if (!auto.enabled || !auto.names.on || !auto.names.list.length) return null;
  if (access.isStaff(member)) return null;
  const hit = sec.nameHit(member.nickname ?? member.user.username, auto.names.list)
    ?? sec.nameHit(member.user.username, auto.names.list);
  if (!hit) return null;
  const reason = `automod: name filter matched "${hit}"`;
  const renamed = await member.setNickname('moderated nickname', reason).then(() => true).catch(() => false);
  addFilterPoint(auto, member.id, 'name', 1);
  db.save();
  await modlog(member.guild, auto, new EmbedBuilder().setColor(colors.butter).setTitle('🛡️ automod ・ name filter').addFields(
    { name: 'member', value: `${member.user} (\`${member.id}\`)`, inline: true },
    { name: 'matched', value: `\`${hit}\``, inline: true },
    { name: 'action', value: renamed ? 'renamed to `moderated nickname` + 1 filter point' : "couldn't rename (missing Manage Nicknames or hierarchy) + 1 filter point" },
  ).setTimestamp());
  return hit;
}

const events = {
  [Events.MessageCreate]: async (client, msg) => {
    if (!msg.guild || msg.author.bot || msg.webhookId) return;
    if (!isModuleOn(msg.guild.id, 'automod')) return; // Batch 2 module gate
    const auto = db.guild(msg.guild.id).automod;
    if (!auto.enabled || exempt(msg.member, msg.channel, auto)) return;
    const hits = scanText(auto, msg.content);
    if (hits.length) return enforce(msg, auto, hits[0]);
    if (auto.spam.on) {
      const w = spamHit(auto, `${msg.guild.id}:${msg.author.id}`, msg.id);
      if (w) { spamWindows.delete(`${msg.guild.id}:${msg.author.id}`); return enforce(msg, auto, 'spam', w.map((m) => m.id).filter((id) => id !== msg.id)); }
    }
  },
  [Events.GuildMemberAdd]: async (client, member) => {
    if (!isModuleOn(member.guild.id, 'automod')) return; // Batch 2 module gate
    const auto = db.guild(member.guild.id).automod;
    await checkName(client, member).catch(() => {});
    if (!auto.enabled || !auto.raid.on || member.user.bot) return;
    const now = Date.now(), list = (raidJoins.get(member.guild.id) ?? []).filter((j) => now - j.t < auto.raid.secs * 1000);
    list.push({ t: now, id: member.id }); raidJoins.set(member.guild.id, list);
    if (list.length < auto.raid.joins || now - (lastRaidAlert.get(member.guild.id) ?? 0) < 5 * 60_000) return;
    lastRaidAlert.set(member.guild.id, now);
    let handled = 0;
    if (auto.raid.action === 'timeout') {
      for (const j of list) { const m = member.guild.members.cache.get(j.id); if (m?.moderatable && await m.timeout(TIMEOUT_MS, 'automod: possible raid').then(() => true).catch(() => false)) handled++; }
    }
    await modlog(member.guild, auto, new EmbedBuilder().setColor(colors.red).setTitle('🚨 possible raid').setDescription(
      `**${list.length}** members joined within **${auto.raid.secs}s**.\n${auto.raid.action === 'timeout' ? `${handled} of them were timed out for ${TIMEOUT_MS / 60000} minutes (reversible).` : 'no automatic action was taken — review the new members.'}\n-# turn this off with \`/automod toggle raid off\``,
    ).setTimestamp());
  },
  // nickname changes: re-check the name filter whenever a member is updated
  [Events.GuildMemberUpdate]: (client, oldMember, newMember) => checkName(client, newMember),
};

// ---------- commands ----------
const onoff = (b) => (b ? '`on`' : '`off`');
const choice = (o, name, desc, list) => o.setName(name).setDescription(desc).addChoices(...list.map((x) => ({ name: x, value: x })));

const commands = [
  {
    shortcuts: { 'automod-status': 'status', antispam: 'spam', antilink: 'links', antiraid: 'raid', wordfilter: 'words', 'automod-test': 'test' },
    data: new SlashCommandBuilder().setName('automod').setDescription('automatic moderation')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('status').setDescription('see all automod settings'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn automod or one feature on/off')
        .addStringOption((o) => choice(o, 'feature', 'which part', ['all', 'spam', 'links', 'words', 'names', 'raid']).setRequired(true))
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('spam').setDescription('anti-spam: messages allowed in a time window')
        .addIntegerOption((o) => o.setName('count').setDescription('messages that count as spam (3-20)').setMinValue(3).setMaxValue(20))
        .addIntegerOption((o) => o.setName('seconds').setDescription('within how many seconds (3-60)').setMinValue(3).setMaxValue(60)))
      .addSubcommand((s) => s.setName('links').setDescription('anti-link: manage the allowed domains')
        .addStringOption((o) => choice(o, 'action', 'what to do', ['add', 'remove', 'list']).setRequired(true))
        .addStringOption((o) => o.setName('domain').setDescription('e.g. youtube.com').setMaxLength(60)))
      .addSubcommand((s) => s.setName('words').setDescription('word filter: manage blocked words (shown privately)')
        .addStringOption((o) => choice(o, 'action', 'what to do', ['add', 'remove', 'list']).setRequired(true))
        .addStringOption((o) => o.setName('word').setDescription('the word or phrase').setMaxLength(40)))
      .addSubcommand((s) => s.setName('raid').setDescription('anti-raid: how many joins in how long trigger it')
        .addIntegerOption((o) => o.setName('joins').setDescription('joins that count as a raid (3-50)').setMinValue(3).setMaxValue(50))
        .addIntegerOption((o) => o.setName('seconds').setDescription('within how many seconds (5-120)').setMinValue(5).setMaxValue(120))
        .addStringOption((o) => choice(o, 'action', 'alert only, or also timeout the new members', ['alert', 'timeout'])))
      .addSubcommand((s) => s.setName('exempt').setDescription('skip a role or channel')
        .addStringOption((o) => choice(o, 'action', 'add or remove', ['add', 'remove']).setRequired(true))
        .addRoleOption((o) => o.setName('role').setDescription('a role to exempt'))
        .addChannelOption((o) => o.setName('channel').setDescription('a channel to exempt')))
      .addSubcommand((s) => s.setName('log').setDescription('where automod reports go (empty = off)')
        .addChannelOption((o) => o.setName('channel').setDescription('a staff channel').addChannelTypes(ChannelType.GuildText)))
      .addSubcommand((s) => s.setName('test').setDescription('check what the current rules would do to some text (no action taken)')
        .addStringOption((o) => o.setName('text').setDescription('text to test').setRequired(true).setMaxLength(500)))
      .addSubcommandGroup((g) => g.setName('points').setDescription('filter points per member')
        .addSubcommand((s) => s.setName('view').setDescription('see how many filter points a member has')
          .addUserOption((o) => o.setName('user').setDescription('the member to check').setRequired(true)))
        .addSubcommand((s) => s.setName('clear').setDescription('clear filter points — one member, or everyone')
          .addUserOption((o) => o.setName('user').setDescription('the member to clear'))
          .addBooleanOption((o) => o.setName('all').setDescription('clear points for everyone'))))
      .addSubcommandGroup((g) => g.setName('names').setDescription('name filter — bad words in usernames / nicknames')
        .addSubcommand((s) => s.setName('add').setDescription('add a word to the name filter')
          .addStringOption((o) => o.setName('word').setDescription('the word or phrase').setRequired(true).setMaxLength(40)))
        .addSubcommand((s) => s.setName('remove').setDescription('remove a word from the name filter')
          .addStringOption((o) => o.setName('word').setDescription('the word or phrase').setRequired(true).setMaxLength(40)))
        .addSubcommand((s) => s.setName('list').setDescription('see the name filter list (shown privately)'))
        .addSubcommand((s) => s.setName('toggle').setDescription('turn the name filter on or off')
          .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true))))
      .addSubcommand((s) => s.setName('namecleanup').setDescription('rename everyone whose name matches the name filter (preview first)')
        .addBooleanOption((o) => o.setName('dryrun').setDescription('preview only, rename nothing (default: on)')))
      .addSubcommand((s) => s.setName('help').setDescription('show the automod help page')),

    async execute(i, client) {
      const group = i.options.getSubcommandGroup?.() ?? null;
      const sub = i.options.getSubcommand(), g = db.guild(i.guild.id), a = g.automod;
      a.names ??= { on: false, list: [] }; // Batch 2: name filter (older guilds lack it)
      a.strikes ??= {}; // Batch 2: persistent filter points
      if (sub === 'help') return openCmdHelp(i, client, 'automod');
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] }), bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const save = () => db.save();

      if (sub === 'status') {
        const me = i.guild.members.me.permissions, missing = ['ManageMessages', 'ModerateMembers'].filter((p) => !me.has(p));
        return i.reply({ embeds: [embeds.base(null, '🛡️ automod').addFields(
          { name: 'master switch', value: onoff(a.enabled), inline: true },
          { name: 'log', value: a.log ? `<#${a.log}>` : '`not set`', inline: true },
          { name: 'my permissions', value: missing.length ? `⚠ missing ${missing.join(', ')}` : '✧ ok', inline: true },
          { name: 'anti-spam', value: `${onoff(a.spam.on)} ・ ${a.spam.count} msgs / ${a.spam.secs}s`, inline: true },
          { name: 'anti-link', value: `${onoff(a.links.on)} ・ ${a.links.allow.length} allowed domain${a.links.allow.length === 1 ? '' : 's'}`, inline: true },
          { name: 'word filter', value: `${onoff(a.words.on)} ・ ${a.words.list.length} word${a.words.list.length === 1 ? '' : 's'}`, inline: true },
          { name: 'name filter', value: `${onoff(a.names.on)} ・ ${a.names.list.length} word${a.names.list.length === 1 ? '' : 's'}`, inline: true },
          { name: 'filter points', value: `${Object.keys(a.strikes).length} member${Object.keys(a.strikes).length === 1 ? '' : 's'} with points`, inline: true },
          { name: 'anti-raid', value: `${onoff(a.raid.on)} ・ ${a.raid.joins} joins / ${a.raid.secs}s ・ ${a.raid.action}`, inline: true },
          { name: 'exempt', value: [...a.exemptRoles.map((r) => `<@&${r}>`), ...a.exemptChannels.map((c) => `<#${c}>`)].join(' ') || 'staff only (always exempt)' },
        ).setFooter({ text: 'actions: delete + warn, then a 10-minute timeout after 3 strikes in an hour — nothing permanent' })] });
      }
      if (sub === 'toggle') {
        const f = i.options.getString('feature', true), s = i.options.getBoolean('state', true);
        if (f === 'all') a.enabled = s; else { a[f === 'spam' ? 'spam' : f].on = s; if (s) a.enabled = true; }
        save(); return ok(`**${f}** is now ${s ? '**on**' : '**off**'}${f !== 'all' && s ? ' (and the master switch is on)' : ''}`);
      }
      if (sub === 'spam') {
        const c = i.options.getInteger('count'), s = i.options.getInteger('seconds');
        if (c) a.spam.count = c; if (s) a.spam.secs = s; save();
        return ok(`anti-spam: **${a.spam.count}** messages within **${a.spam.secs}s**`);
      }
      if (sub === 'links' || sub === 'words') {
        const action = i.options.getString('action', true), isLinks = sub === 'links';
        const list = isLinks ? a.links.allow : a.words.list;
        if (action === 'list') return i.reply({ embeds: [embeds.base(list.length ? list.map((x) => `• ${x}`).join('\n') : 'nothing yet', isLinks ? 'allowed domains' : 'blocked words')], flags: eph, private: true });
        let v = (i.options.getString(isLinks ? 'domain' : 'word') ?? '').trim().toLowerCase();
        if (isLinks) v = hostOf(v) ?? '';
        if (!v) return bad(isLinks ? 'give me a domain like `youtube.com`.' : 'give me a word or phrase.');
        if (action === 'add') { if (!list.includes(v)) list.push(v); if (list.length > 100) return bad('that list is full (100).'); }
        else { const at = list.indexOf(v); if (at < 0) return bad("that isn't in the list."); list.splice(at, 1); }
        save();
        return i.reply({ embeds: [embeds.success(isLinks ? `${action === 'add' ? 'allowed' : 'removed'} \`${v}\`` : `${action === 'add' ? 'added to' : 'removed from'} the filter`)], flags: eph });
      }
      if (sub === 'raid') {
        const j = i.options.getInteger('joins'), s = i.options.getInteger('seconds'), act = i.options.getString('action');
        if (j) a.raid.joins = j; if (s) a.raid.secs = s; if (act) a.raid.action = act; save();
        return ok(`anti-raid: **${a.raid.joins}** joins within **${a.raid.secs}s** → ${a.raid.action}`);
      }
      if (sub === 'exempt') {
        const add = i.options.getString('action', true) === 'add', role = i.options.getRole('role'), ch = i.options.getChannel('channel');
        if (!role && !ch) return bad('pick a `role` or a `channel`.');
        const apply = (list, id) => (add ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id));
        if (role) a.exemptRoles = apply(a.exemptRoles, role.id);
        if (ch) a.exemptChannels = apply(a.exemptChannels, ch.id);
        save(); return ok(`${add ? 'exempted' : 'no longer exempting'} ${[role, ch].filter(Boolean).join(' ')}`);
      }
      if (sub === 'log') {
        const ch = i.options.getChannel('channel'); a.log = ch?.id ?? null; save();
        return ok(ch ? `automod reports will go to ${ch}` : 'automod logging is off');
      }
      // ---------- filter points (Batch 2) ----------
      if (group === 'points') {
        if (sub === 'view') {
          const user = i.options.getUser('user', true);
          const rec = a.strikes[user.id];
          if (!rec?.points) return i.reply({ embeds: [embeds.base(`${user} has no filter points ♡`, '🛡️ filter points')], flags: eph });
          const rows = rec.log.slice(-5).reverse().map((e) => `• ${e.rule} ・ ${rel(e.at)}`);
          return i.reply({ embeds: [embeds.base(`**${rec.points}** point${rec.points === 1 ? '' : 's'}\n${rows.join('\n')}\n-# 1 point per automod hit — clear them with \`n!automod points clear\``, `🛡️ filter points ・ ${user.username}`)], flags: eph });
        }
        // clear
        if (i.options.getBoolean('all')) {
          a.strikes = {}; save();
          return ok('cleared filter points for everyone');
        }
        const user = i.options.getUser('user');
        if (!user) return bad('pick a `user`, or set `all` to clear everyone.');
        if (!a.strikes[user.id]) return bad(`${user} has no filter points.`);
        delete a.strikes[user.id]; save();
        return ok(`cleared ${user}'s filter points`);
      }
      // ---------- name filter (Batch 2) ----------
      if (group === 'names') {
        if (sub === 'list') {
          return i.reply({ embeds: [embeds.base(a.names.list.length ? a.names.list.map((x) => `• ${x}`).join('\n') : 'nothing yet', 'blocked name words')], flags: eph, private: true });
        }
        if (sub === 'toggle') {
          const s = i.options.getBoolean('state', true);
          a.names.on = s; if (s) a.enabled = true; save();
          return ok(`name filter is now ${s ? '**on**' : '**off**'}${s ? ' (and the master switch is on)' : ''}`);
        }
        const word = (i.options.getString('word', true) ?? '').trim().toLowerCase();
        if (!word) return bad('give me a word or phrase.');
        if (sub === 'add') {
          if (!a.names.list.includes(word)) a.names.list.push(word);
          if (a.names.list.length > 100) return bad('that list is full (100).');
        } else {
          const at = a.names.list.indexOf(word);
          if (at < 0) return bad("that isn't in the list.");
          a.names.list.splice(at, 1);
        }
        save();
        return i.reply({ embeds: [embeds.success(`${sub === 'add' ? 'added to' : 'removed from'} the name filter`)], flags: eph });
      }
      // ---------- bulk name cleanup (Batch 2) ----------
      if (sub === 'namecleanup') {
        if (!a.names.on || !a.names.list.length) return bad('set up the name filter first — `n!automod names add <word>` and turn it on.');
        const dryrun = i.options.getBoolean('dryrun') ?? true;
        await i.deferReply({ flags: eph });
        const all = await i.guild.members.fetch().catch(() => null);
        if (!all) return i.editReply({ embeds: [embeds.error("i couldn't fetch the member list — try again in a bit.")] });
        const hits = [];
        for (const m of all.values()) {
          if (m.user.bot || access.isStaff(m)) continue;
          const hit = sec.nameHit(m.nickname ?? m.user.username, a.names.list) ?? sec.nameHit(m.user.username, a.names.list);
          if (hit) hits.push({ m, hit });
          if (hits.length >= 50) break; // one run caps at 50 renames (rate limits)
        }
        if (!hits.length) return i.editReply({ embeds: [embeds.base('no member names match the filter ♡', '🧹 name cleanup')] });
        const list = (n) => hits.slice(0, n).map(({ m, hit }) => `• ${m.user.username} (\`${hit}\`)`).join('\n');
        if (dryrun) {
          return i.editReply({ embeds: [embeds.base(`**${hits.length}** member${hits.length === 1 ? '' : 's'} would be renamed to \`moderated nickname\`:\n${list(20)}${hits.length > 20 ? `\n-# …and ${hits.length - 20} more` : ''}\n-# run again with \`dryrun off\` to actually rename them`, '🧹 name cleanup (preview)')] });
        }
        let renamed = 0;
        for (const { m, hit } of hits) {
          const done = await m.setNickname('moderated nickname', `automod name cleanup: matched "${hit}"`).then(() => true).catch(() => false);
          if (done) { renamed++; addFilterPoint(a, m.id, 'name', 1); }
        }
        db.save();
        await modlog(i.guild, a, new EmbedBuilder().setColor(colors.butter).setTitle('🛡️ automod ・ name cleanup')
          .setDescription(`bulk name cleanup renamed **${renamed}** of ${hits.length} matching members to \`moderated nickname\` (+1 filter point each).`)
          .setTimestamp());
        return i.editReply({ embeds: [embeds.success(`renamed **${renamed}** of ${hits.length} matching members to \`moderated nickname\``)] });
      }
      // test
      const text = i.options.getString('text', true), hits = scanText({ ...a, words: { ...a.words, on: true }, links: { ...a.links, on: true } }, text);
      await i.reply({ embeds: [embeds.base(hits.length ? `this would trigger: **${hits.join(', ')}**\n-# (tested with every rule on — nothing was deleted)` : 'no rule would trigger on that ✧', '🧪 automod test')], flags: eph });
    },
  },

  {
    data: new SlashCommandBuilder().setName('modlogs').setDescription('view the moderation case log')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addUserOption((o) => o.setName('user').setDescription('only cases for this member'))
      .addStringOption((o) => o.setName('type').setDescription('only this kind (e.g. banned, warned, automod)').setMaxLength(20)),
    async execute(i) {
      const user = i.options.getUser('user'), type = i.options.getString('type')?.toLowerCase();
      const rows = db.guild(i.guild.id).caselog.filter((c) => (!user || c.user === user.id) && (!type || c.type.toLowerCase().includes(type))).slice(-10).reverse();
      await i.reply({ embeds: [embeds.base(rows.length ? rows.map((c) => `**#${c.id}** ${c.type} ・ <@${c.user}>\n-# by <@${c.mod}> ・ ${rel(c.at)} ・ ${String(c.reason).slice(0, 80)}`).join('\n') : 'no matching cases ♡', '📋 moderation log')], flags: eph });
    },
  },
];

module.exports = { category: 'staff', commands, events, scanText, addFilterPoint, checkName };
