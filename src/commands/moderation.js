const { SlashCommandBuilder, PermissionFlagsBits: P, EmbedBuilder, ChannelType, MessageFlags } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const { parseDuration, formatDuration } = require('../lib/time');
const { rel } = require('../lib/ui');
const { openCmdHelp } = require('../lib/menu');
const mc = require('../lib/modcases');

const NO_REASON = 'no reason given';
const reasonOpt = (o) => o.setName('reason').setDescription('why?').setMaxLength(300);

function nextCase(guild) {
  const g = db.guild(guild.id);
  g.cases++;
  db.save();
  return g.cases;
}

async function modlog(guild, embed) {
  const id = db.guild(guild.id).logChannel;
  const ch = id && (await guild.channels.fetch(id).catch(() => null));
  ch?.send({ embeds: [embed] }).catch(() => {});
}

/** returns an error string if the action isn't allowed */
function guard(i, member) {
  if (!member) return "i can't find that member in this server.";
  if (member.id === i.user.id) return "you can't do that to yourself~";
  if (member.id === i.client.user.id) return 'nice try, but not me! ♡';
  if (member.id === i.guild.ownerId) return "that's the server owner!";
  if (mc.isImmune(i.guild, member)) return 'that member is on the punishment immunity list.';
  const me = i.guild.members.me;
  if (member.roles.highest.position >= me.roles.highest.position) return "that member's top role is higher than (or equal to) mine.";
  if (i.user.id !== i.guild.ownerId && member.roles.highest.position >= i.member.roles.highest.position)
    return "that member's top role is higher than (or equal to) yours.";
  return null;
}

const fail = (i, msg) => i.editReply({ embeds: [embeds.error(msg)] });

function notify(i, user, verb, reason, color) {
  return user
    .send({
      embeds: [
        new EmbedBuilder().setColor(color).setTitle(`you were ${verb}`)
          .setDescription(`in **${i.guild.name}**\n**reason** ・ ${reason}`).setTimestamp(),
      ],
    })
    .catch(() => {});
}

async function finish(i, { verb, user, reason, extra = '', color = colors.lilac }) {
  const id = nextCase(i.guild);
  const gl = db.guild(i.guild.id);
  gl.caselog.push({ id, type: verb, user: user.id, mod: i.user.id, reason, proof: [], at: Date.now() });
  if (gl.caselog.length > 200) gl.caselog.shift();
  db.save();
  await i.editReply({
    embeds: [
      new EmbedBuilder().setColor(color)
        .setDescription(`✧ **${user.username}** has been **${verb}**${extra}\n-# case #${id} ・ ${reason}`),
    ],
  });
  modlog(
    i.guild,
    new EmbedBuilder().setColor(color).setTitle(`case #${id} ・ ${verb}`)
      .addFields(
        { name: 'member', value: `${user} (${user.id})`, inline: true },
        { name: 'moderator', value: `${i.user}`, inline: true },
        { name: 'reason', value: reason },
      ).setTimestamp(),
  );
}

const commands = [
  {
    data: new SlashCommandBuilder().setName('ban').setDescription('ban a member')
      .setDefaultMemberPermissions(P.BanMembers)
      .addUserOption((o) => o.setName('user').setDescription('who to ban').setRequired(true))
      .addStringOption(reasonOpt)
      .addIntegerOption((o) => o.setName('delete_days').setDescription('days of messages to delete (0-7)').setMinValue(0).setMaxValue(7)),
    async execute(i) {
      await i.deferReply();
      const user = i.options.getUser('user', true);
      const reason = i.options.getString('reason') ?? NO_REASON;
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      if (member) {
        const err = guard(i, member);
        if (err) return fail(i, err);
        if (!member.bannable) return fail(i, "i can't ban that member.");
        await notify(i, user, 'banned', reason, colors.red);
      } else if (user.id === i.user.id) return fail(i, "you can't ban yourself~");
      try {
        await i.guild.members.ban(user, { reason: `${i.user.username}: ${reason}`, deleteMessageSeconds: (i.options.getInteger('delete_days') ?? 0) * 86400 });
      } catch { return fail(i, "i couldn't ban them — check my permissions."); }
      await finish(i, { verb: 'banned', user, reason, color: colors.red });
    },
  },
  {
    data: new SlashCommandBuilder().setName('unban').setDescription('unban a user')
      .setDefaultMemberPermissions(P.BanMembers)
      .addStringOption((o) => o.setName('user_id').setDescription('the id of the banned user').setRequired(true))
      .addStringOption(reasonOpt),
    async execute(i) {
      await i.deferReply();
      const reason = i.options.getString('reason') ?? NO_REASON;
      const ban = await i.guild.bans.fetch(i.options.getString('user_id', true).trim()).catch(() => null);
      if (!ban) return fail(i, "that user isn't banned (or the id is wrong).");
      if (mc.modcfg(i.guild.id).hardbans[ban.user.id]) {
        return fail(i, `**${ban.user.username}** is on the hard-ban list — take them off with \`n!hardban remove ${ban.user.id}\` first.`);
      }
      await i.guild.bans.remove(ban.user, `${i.user.username}: ${reason}`).catch(() => null);
      await finish(i, { verb: 'unbanned', user: ban.user, reason, color: colors.mint });
    },
  },
  {
    data: new SlashCommandBuilder().setName('kick').setDescription('kick a member')
      .setDefaultMemberPermissions(P.KickMembers)
      .addUserOption((o) => o.setName('user').setDescription('who to kick').setRequired(true))
      .addStringOption(reasonOpt),
    async execute(i) {
      await i.deferReply();
      const user = i.options.getUser('user', true);
      const reason = i.options.getString('reason') ?? NO_REASON;
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      const err = guard(i, member);
      if (err) return fail(i, err);
      if (!member.kickable) return fail(i, "i can't kick that member.");
      await notify(i, user, 'kicked', reason, colors.peach);
      await member.kick(`${i.user.username}: ${reason}`).catch(() => null);
      await finish(i, { verb: 'kicked', user, reason, color: colors.peach });
    },
  },
  {
    data: new SlashCommandBuilder().setName('timeout').setDescription('timeout a member')
      .setDefaultMemberPermissions(P.ModerateMembers)
      .addUserOption((o) => o.setName('user').setDescription('who to timeout').setRequired(true))
      .addStringOption((o) => o.setName('duration').setDescription('e.g. 10m, 2h, 1d (max 28d)').setRequired(true))
      .addStringOption(reasonOpt),
    async execute(i) {
      await i.deferReply();
      const user = i.options.getUser('user', true);
      const reason = i.options.getString('reason') ?? NO_REASON;
      const ms = parseDuration(i.options.getString('duration', true));
      if (!ms || ms > 28 * 864e5) return fail(i, 'use a duration like `10m`, `2h` or `1d` (up to 28 days).');
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      const err = guard(i, member);
      if (err) return fail(i, err);
      if (!member.moderatable) return fail(i, "i can't timeout that member.");
      await member.timeout(ms, `${i.user.username}: ${reason}`);
      await notify(i, user, `timed out for ${formatDuration(ms)}`, reason, colors.butter);
      await finish(i, { verb: 'timed out', user, reason, extra: ` for **${formatDuration(ms)}**`, color: colors.butter });
    },
  },
  {
    data: new SlashCommandBuilder().setName('untimeout').setDescription('remove a timeout')
      .setDefaultMemberPermissions(P.ModerateMembers)
      .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)),
    async execute(i) {
      await i.deferReply();
      const user = i.options.getUser('user', true);
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      if (!member) return fail(i, "i can't find that member.");
      if (!member.isCommunicationDisabled()) return fail(i, "they aren't timed out.");
      await member.timeout(null, `${i.user.username}: untimeout`).catch(() => null);
      await finish(i, { verb: 'un-timed out', user, reason: NO_REASON, color: colors.mint });
    },
  },
  {
    data: new SlashCommandBuilder().setName('warn').setDescription('warn a member')
      .setDefaultMemberPermissions(P.ModerateMembers)
      .addUserOption((o) => o.setName('user').setDescription('who to warn').setRequired(true))
      .addStringOption((o) => reasonOpt(o).setRequired(true)),
    async execute(i) {
      await i.deferReply();
      const user = i.options.getUser('user', true);
      const reason = i.options.getString('reason', true);
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      const err = guard(i, member);
      if (err) return fail(i, err);
      const g = db.guild(i.guild.id);
      const list = (g.warns[user.id] ??= []);
      list.push({ mod: i.user.id, reason, at: Date.now() });
      db.save();
      // warn escalation tiers (Batch 2): reaching exactly N warns fires a punishment
      const tier = mc.tierForCount(list.length, mc.modcfg(i.guild.id).warnTiers);
      let tierText = '';
      if (tier) {
        const applied = member ? await mc.applyTier(i.guild, member, user, tier, i.user) : null;
        tierText = applied ? ` ・ tier: ${applied}` : ` ・ tier ${tier.action} failed — check my permissions`;
      }
      await notify(i, user, 'warned', reason, colors.butter);
      await finish(i, { verb: 'warned', user, reason, extra: ` (total: ${list.length})${tierText}`, color: colors.butter });
    },
  },
  {
    data: new SlashCommandBuilder().setName('warnings').setDescription("view a member's warnings")
      .setDefaultMemberPermissions(P.ModerateMembers)
      .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)),
    async execute(i) {
      const user = i.options.getUser('user', true);
      const list = db.guild(i.guild.id).warns[user.id] ?? [];
      if (!list.length) return i.reply({ embeds: [embeds.success(`**${user.username}** has a clean record ♡`)] });
      const lines = list.slice(-10).map((w, n) => `**${list.length - Math.min(10, list.length) + n + 1}.** ${w.reason}\n-# by <@${w.mod}> ・ ${rel(w.at)}`);
      await i.reply({
        embeds: [
          embeds.make(colors.butter, lines.join('\n\n'), `⚠ ${user.username} ・ ${list.length} warning${list.length === 1 ? '' : 's'}`)
            .setThumbnail(user.displayAvatarURL()),
        ],
      });
    },
  },
  {
    data: new SlashCommandBuilder().setName('clearwarns').setDescription("clear a member's warnings")
      .setDefaultMemberPermissions(P.ModerateMembers)
      .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)),
    async execute(i) {
      const user = i.options.getUser('user', true);
      const g = db.guild(i.guild.id);
      const n = g.warns[user.id]?.length ?? 0;
      delete g.warns[user.id];
      db.save();
      await i.reply({ embeds: [embeds.success(`cleared **${n}** warning${n === 1 ? '' : 's'} for **${user.username}**`)] });
    },
  },
  {
    // Batch 2: purge grew from "amount + optional user" to 22 variants.
    // `n!purge 20` / `n!purge 20 @user` still work (defaultSub 'all'); the
    // new filters are subcommands, e.g. `n!purge links 20`, `n!purge contains 20 hello`.
    defaultSub: 'all',
    data: new SlashCommandBuilder().setName('purge').setDescription('bulk delete recent messages')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('all').setDescription('delete recent messages, optionally only one user\u2019s')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addUserOption((o) => o.setName('user').setDescription('only delete this user\'s messages')))
      .addSubcommand((s) => s.setName('bots').setDescription('only bot messages')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('humans').setDescription('only human messages')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('links').setDescription('only messages with links')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('images').setDescription('only messages with images')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('files').setDescription('only messages with file attachments')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('embeds').setDescription('only messages with embeds')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('emoji').setDescription('only messages with emoji')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('stickers').setDescription('only messages with stickers')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('mentions').setDescription('only messages that mention someone / something')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('role').setDescription('only messages from members with a role')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addRoleOption((o) => o.setName('role').setDescription('the role').setRequired(true)))
      .addSubcommand((s) => s.setName('contains').setDescription('only messages containing some text')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addStringOption((o) => o.setName('query').setDescription('text to match').setRequired(true).setMaxLength(200)))
      .addSubcommand((s) => s.setName('startswith').setDescription('only messages starting with some text')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addStringOption((o) => o.setName('query').setDescription('text to match').setRequired(true).setMaxLength(200)))
      .addSubcommand((s) => s.setName('endswith').setDescription('only messages ending with some text')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addStringOption((o) => o.setName('query').setDescription('text to match').setRequired(true).setMaxLength(200)))
      .addSubcommand((s) => s.setName('before').setDescription('messages sent before a message id')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addStringOption((o) => o.setName('message').setDescription('the message id').setRequired(true).setMaxLength(25)))
      .addSubcommand((s) => s.setName('after').setDescription('messages sent after a message id')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addStringOption((o) => o.setName('message').setDescription('the message id').setRequired(true).setMaxLength(25)))
      .addSubcommand((s) => s.setName('between').setDescription('messages between two message ids')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addStringOption((o) => o.setName('first').setDescription('the older message id').setRequired(true).setMaxLength(25))
        .addStringOption((o) => o.setName('second').setDescription('the newer message id').setRequired(true).setMaxLength(25)))
      .addSubcommand((s) => s.setName('upto').setDescription('messages going back up to a message id (inclusive)')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
        .addStringOption((o) => o.setName('message').setDescription('the message id to stop at').setRequired(true).setMaxLength(25)))
      .addSubcommand((s) => s.setName('activity').setDescription('messages from the most active senders (3+ of the last 100)')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('reactions').setDescription('only messages with reactions')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('webhooks').setDescription('only webhook messages')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('self').setDescription('only my own messages')
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (1-100)').setMinValue(1).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the purge help page')),
    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'purge');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const amount = i.options.getInteger('amount', true);
      const isId = (s) => /^\d{15,25}$/.test(String(s ?? '').trim());
      const idArg = (name) => {
        const v = i.options.getString(name, true).trim();
        return isId(v) ? v : null;
      };
      let msgs;
      try {
        if (sub === 'before') {
          const id = idArg('message');
          if (!id) return fail(i, 'give me a message id — right-click / long-press a message → copy message id (developer mode on).');
          msgs = await i.channel.messages.fetch({ limit: 100, before: id });
        } else if (sub === 'after') {
          const id = idArg('message');
          if (!id) return fail(i, 'give me a message id — right-click / long-press a message → copy message id (developer mode on).');
          msgs = await i.channel.messages.fetch({ limit: 100, after: id });
        } else if (sub === 'between') {
          const first = idArg('first'), second = idArg('second');
          if (!first || !second) return fail(i, 'give me two message ids: `n!purge between 20 <older id> <newer id>`');
          msgs = (await i.channel.messages.fetch({ limit: 100, before: second }))
            .filter((m) => BigInt(m.id) > BigInt(first));
        } else {
          msgs = await i.channel.messages.fetch({ limit: 100 });
        }
      } catch { return fail(i, "i couldn't read messages here — check my permissions."); }
      const arr = [...msgs.values()];
      const hasLink = (m) => /(?:https?:\/\/|www\.)[^\s<>()]+|discord(?:app)?\.(?:gg|com\/invite)\/[^\s<>()]+/i.test(m.content ?? '');
      const isImage = (m) => [...(m.attachments?.values() ?? [])].some((a) => (a.contentType ?? '').startsWith('image/') || /\.(png|jpe?g|gif|webp|avif)$/i.test(a.url ?? ''));
      const hasEmoji = (m) => /<a?:\w+:\d+>/.test(m.content ?? '') || /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}]/u.test(m.content ?? '');
      const counts = new Map();
      for (const m of arr) counts.set(m.author.id, (counts.get(m.author.id) ?? 0) + 1);
      const q = (i.options.getString('query') ?? '').toLowerCase();
      const filters = {
        all: () => { const t = i.options.getUser('user'); return t ? arr.filter((m) => m.author.id === t.id) : arr; },
        bots: () => arr.filter((m) => m.author.bot),
        humans: () => arr.filter((m) => !m.author.bot),
        links: () => arr.filter(hasLink),
        images: () => arr.filter(isImage),
        files: () => arr.filter((m) => m.attachments?.size > 0),
        embeds: () => arr.filter((m) => m.embeds?.length > 0),
        emoji: () => arr.filter(hasEmoji),
        stickers: () => arr.filter((m) => m.stickers?.size > 0),
        mentions: () => arr.filter((m) => m.mentions?.users?.size > 0 || m.mentions?.roles?.size > 0 || m.mentions?.everyone),
        role: () => { const r = i.options.getRole('role', true); return arr.filter((m) => m.member?.roles?.cache?.has(r.id)); },
        contains: () => arr.filter((m) => (m.content ?? '').toLowerCase().includes(q)),
        startswith: () => arr.filter((m) => (m.content ?? '').toLowerCase().startsWith(q)),
        endswith: () => arr.filter((m) => (m.content ?? '').toLowerCase().endsWith(q)),
        before: () => arr,
        after: () => arr,
        between: () => arr,
        upto: () => { const id = idArg('message'); if (!id) return []; return arr.filter((m) => BigInt(m.id) <= BigInt(id)); },
        activity: () => arr.filter((m) => (counts.get(m.author.id) ?? 0) >= 3),
        reactions: () => arr.filter((m) => m.reactions?.cache?.size > 0),
        webhooks: () => arr.filter((m) => !!m.webhookId),
        self: () => arr.filter((m) => m.author.id === i.client.user.id),
      };
      if (sub === 'upto' && !idArg('message')) return fail(i, 'give me a message id — right-click / long-press a message → copy message id (developer mode on).');
      const targets = filters[sub]().slice(0, amount);
      if (!targets.length) return fail(i, `nothing to delete for \`${sub}\` in the last 100 messages.`);
      let deleted;
      try { deleted = await i.channel.bulkDelete(targets, true); }
      catch { return fail(i, "i couldn't delete messages here — check my permissions."); }
      await i.editReply({ embeds: [embeds.success(`swept away **${deleted.size}** message${deleted.size === 1 ? '' : 's'} ✦\n-# purge ${sub} ・ messages older than 14 days can't be bulk deleted`)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('role').setDescription('give a member a role — run it again to take it away')
      .setDefaultMemberPermissions(P.ManageRoles)
      .addUserOption((o) => o.setName('user').setDescription('the member').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('the role (type its name, or mention it)').setRequired(true)),
    async execute(i) {
      await i.deferReply();
      const user = i.options.getUser('user', true), role = i.options.getRole('role', true), g = i.guild;
      const target = await g.members.fetch(user.id).catch(() => null);
      if (!target) return fail(i, "that person isn't in this server.");
      const me = g.members.me, mine = i.member.roles.highest.position, owner = i.user.id === g.ownerId;
      if (role.id === g.id) return fail(i, 'everyone already has @everyone.');
      if (role.managed) return fail(i, "that role is managed by an integration or bot, so it can't be handed out manually.");
      if (role.position >= me.roles.highest.position) return fail(i, 'that role is higher than (or equal to) my highest role — move my role above it first.');
      if (!owner && role.position >= mine) return fail(i, 'that role is higher than (or equal to) your highest role.');
      if (!owner && target.id !== i.user.id && target.roles.highest.position >= mine) return fail(i, "that member's top role is higher than (or equal to) yours.");

      const had = target.roles.cache.has(role.id), why = `${i.user.username}: role ${had ? 'removed' : 'added'}`;
      try { await (had ? target.roles.remove(role, why) : target.roles.add(role, why)); }
      catch { return fail(i, "i couldn't change that — check that i have **Manage Roles** and that my role is high enough."); }

      const verb = had ? 'role removed' : 'role added', color = had ? colors.butter : colors.mint, id = nextCase(g), gl = db.guild(g.id);
      gl.caselog.push({ id, type: verb, user: user.id, mod: i.user.id, reason: `@${role.name}`, proof: [], at: Date.now() });
      if (gl.caselog.length > 200) gl.caselog.shift();
      db.save();
      await i.editReply({ embeds: [new EmbedBuilder().setColor(color).setDescription(`✧ **${had ? 'removed' : 'gave'}** ${role} ${had ? 'from' : 'to'} ${user}\n-# case #${id} ・ run it again to ${had ? 'give it back' : 'take it away'}`)] });
      modlog(g, new EmbedBuilder().setColor(color).setTitle(`case #${id} ・ ${verb}`).addFields(
        { name: 'member', value: `${user} (${user.id})`, inline: true }, { name: 'moderator', value: `${i.user}`, inline: true }, { name: 'role', value: `${role}`, inline: true }).setTimestamp());
    },
  },
  {
    data: new SlashCommandBuilder().setName('lock').setDescription('lock this channel')
      .setDefaultMemberPermissions(P.ManageChannels)
      .addStringOption(reasonOpt),
    async execute(i) {
      const reason = i.options.getString('reason') ?? NO_REASON;
      try {
        await i.channel.permissionOverwrites.edit(i.guild.roles.everyone, { SendMessages: false }, { reason: `${i.user.username}: ${reason}` });
        await i.reply({ embeds: [embeds.make(colors.lilac, `🔒 this channel is now **locked**\n-# ${reason}`)] });
      } catch { await i.reply({ embeds: [embeds.error("i couldn't lock this channel.")], flags: MessageFlags.Ephemeral }); }
    },
  },
  {
    data: new SlashCommandBuilder().setName('unlock').setDescription('unlock this channel')
      .setDefaultMemberPermissions(P.ManageChannels),
    async execute(i) {
      try {
        await i.channel.permissionOverwrites.edit(i.guild.roles.everyone, { SendMessages: null }, { reason: `${i.user.username}: unlock` });
        await i.reply({ embeds: [embeds.make(colors.mint, '🔓 this channel is now **unlocked**')] });
      } catch { await i.reply({ embeds: [embeds.error("i couldn't unlock this channel.")], flags: MessageFlags.Ephemeral }); }
    },
  },
  {
    data: new SlashCommandBuilder().setName('slowmode').setDescription('set slowmode for this channel')
      .setDefaultMemberPermissions(P.ManageChannels)
      .addIntegerOption((o) => o.setName('seconds').setDescription('0 to turn off (max 21600)').setMinValue(0).setMaxValue(21600).setRequired(true)),
    async execute(i) {
      const s = i.options.getInteger('seconds', true);
      try {
        await i.channel.setRateLimitPerUser(s);
        await i.reply({ embeds: [embeds.success(s ? `slowmode set to **${formatDuration(s * 1000)}**` : 'slowmode turned **off**')] });
      } catch { await i.reply({ embeds: [embeds.error("i couldn't change slowmode here.")], flags: MessageFlags.Ephemeral }); }
    },
  },
];

module.exports = { category: 'staff', commands };
