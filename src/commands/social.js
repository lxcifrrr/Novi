/** /profile (social card, about me, friends) · /rep · /confess · /marry */
const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder, MessageFlags,
  ChannelType, PermissionFlagsBits: P,
} = require('discord.js');
const crypto = require('crypto');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const core = require('../lib/core');
const E = require('../lib/econ');
const { fromXp } = require('../lib/levels');
const { renderSocialCard } = require('../lib/uicard');
const { ACH, context, earned } = require('./achievements');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const MAX_FRIENDS = 50;
const staffOnly = (i) => !i.member.permissions.has(P.ManageGuild) && !i.member.permissions.has(P.ManageMessages);
const noStaff = (i) => i.reply({ embeds: [embeds.error('this is for **staff** (it needs moderation permissions).')], flags: eph });
const btn = (id, label, style, emoji) => { const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style); if (emoji) b.setEmoji(emoji); return b; };

// ---------- the social card ----------
async function socialCard(guild, user, viewerId) {
  const u = core.user(user.id), style = db.global().uicards[user.id] ?? {};
  const isMe = viewerId === user.id, hidden = !isMe && u.prefs.privacy.profile === 'private';
  const member = await guild.members.fetch(user.id).catch(() => null);
  const partner = u.partner ? await guild.client.users.fetch(u.partner.id).catch(() => null) : null;
  const png = await renderSocialCard({
    id: user.id, username: user.username, displayName: member?.displayName ?? user.displayName ?? user.username,
    avatarURL: (member ?? user).displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }),
    about: u.about, level: fromXp(db.guild(guild.id).xp[user.id]?.xp ?? 0).level, rep: u.rep.count,
    balance: (isMe || u.prefs.privacy.profile === 'public') ? (() => { const a = E.acct(guild.id, user.id); return a.wallet + a.bank; })() : null,
    friends: u.friends.length, partner: partner?.username ?? null, badges: earned(context(guild.id, user.id)).length, private: hidden,
    theme: style.theme, accent: style.accent, ring: style.ring, bgURL: style.bg, dim: style.dim,
  });
  return new AttachmentBuilder(png, { name: 'novi-social.png' });
}

// ---------- confession helpers ----------
const secret = () => (db.global().secret ??= crypto.randomBytes(32).toString('hex'));
const anon = (uid) => crypto.createHmac('sha256', secret()).update(uid).digest('hex').slice(0, 16); // one-way: bans work, identities can't be read back
const lastConfess = new Map();
const reported = new Set();

const commands = [
  // ================= profile =================
  {
    defaultSub: 'view',
    shortcuts: { socialcard: 'view', aboutme: 'aboutme', friend: 'friend', friends: 'friend list' },
    data: new SlashCommandBuilder().setName('profile').setDescription('your social profile')
      .addSubcommand((s) => s.setName('view').setDescription('see a profile card').addUserOption((o) => o.setName('user').setDescription('whose? (defaults to you)')))
      .addSubcommand((s) => s.setName('aboutme').setDescription('write something about yourself')
        .addStringOption((o) => o.setName('text').setDescription('up to 160 characters (leave empty to clear)').setMaxLength(160)))
      .addSubcommandGroup((g) => g.setName('friend').setDescription('friends')
        .addSubcommand((s) => s.setName('add').setDescription('send a friend request').addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
        .addSubcommand((s) => s.setName('remove').setDescription('remove a friend').addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('your friends').addUserOption((o) => o.setName('user').setDescription('whose? (defaults to you)'))))
      .addSubcommand((s) => s.setName('help').setDescription('show the profile help page')),

    async execute(i, client) {
      const group = i.options.getSubcommandGroup(false), sub = i.options.getSubcommand(), me = core.user(i.user.id);
      if (sub === 'help') return openCmdHelp(i, client, 'profile');

      if (group === 'friend') {
        if (sub === 'list') {
          const user = i.options.getUser('user') ?? i.user, u = core.user(user.id);
          if (user.id !== i.user.id && u.prefs.privacy.profile === 'private') return i.reply({ embeds: [embeds.info(`${user.username} keeps their profile private.`)] });
          return i.reply({ embeds: [embeds.base(u.friends.length ? u.friends.map((id) => `• <@${id}>`).join('\n') : 'no friends yet — send a request with `/profile friend add` ♡', `${user.username}'s friends (${u.friends.length}/${MAX_FRIENDS})`)] });
        }
        const other = i.options.getUser('user', true);
        if (other.bot || other.id === i.user.id) return i.reply({ embeds: [embeds.error("pick another person (not yourself or a bot)~")], flags: eph });
        if (sub === 'remove') {
          const them = core.user(other.id);
          me.friends = me.friends.filter((x) => x !== other.id); them.friends = them.friends.filter((x) => x !== i.user.id); db.save();
          return i.reply({ embeds: [embeds.success(`removed ${other.username} from your friends`)], flags: eph });
        }
        if (me.friends.includes(other.id)) return i.reply({ embeds: [embeds.info("you're already friends ♡")], flags: eph });
        if (me.friends.length >= MAX_FRIENDS) return i.reply({ embeds: [embeds.error(`you can have up to ${MAX_FRIENDS} friends.`)], flags: eph });
        return i.reply({
          content: `${other}`, allowedMentions: { users: [other.id] },
          embeds: [embeds.make(colors.peach, `${i.user} wants to be friends with you ♡`, '🤝 friend request')],
          components: [new ActionRowBuilder().addComponents(btn(`fr:yes:${i.user.id}:${other.id}`, 'accept', ButtonStyle.Success, '✅'), btn(`fr:no:${i.user.id}:${other.id}`, 'decline', ButtonStyle.Secondary, '✖️'))],
        });
      }

      if (sub === 'aboutme') {
        const t = i.options.getString('text')?.trim();
        me.about = t || null; db.save();
        return i.reply({ embeds: [embeds.success(t ? 'about me saved ✧' : 'about me cleared')], flags: eph });
      }

      const user = i.options.getUser('user') ?? i.user;
      await i.deferReply();
      try { await i.editReply({ files: [await socialCard(i.guild, user, i.user.id)] }); }
      catch (e) { console.error('[profile card]', e.message); await i.editReply({ embeds: [embeds.base(core.user(user.id).about ?? 'no about me yet', user.username)] }); }
    },
  },

  // ================= reputation =================
  {
    defaultSub: 'give',
    shortcuts: { reputation: 'view' },
    data: new SlashCommandBuilder().setName('rep').setDescription('give someone reputation')
      .addSubcommand((s) => s.setName('give').setDescription('give a member +1 rep (once every 12 hours)')
        .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('why?').setMaxLength(100)))
      .addSubcommand((s) => s.setName('view').setDescription('see reputation').addUserOption((o) => o.setName('user').setDescription('whose? (defaults to you)')))
      .addSubcommand((s) => s.setName('top').setDescription('the most respected members'))
      .addSubcommand((s) => s.setName('help').setDescription('show the reputation help page')),
    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'rep');
      if (sub === 'give') {
        const to = i.options.getUser('user', true), me = core.user(i.user.id), now = Date.now();
        if (to.bot || to.id === i.user.id) return i.reply({ embeds: [embeds.error("you can't rep yourself or a bot~")], flags: eph });
        if (now - me.rep.last < 12 * 3600_000) return i.reply({ embeds: [embeds.warn(`you can give rep again <t:${Math.floor((me.rep.last + 12 * 3600_000) / 1000)}:R>`)], flags: eph });
        if (now - (me.rep.given[to.id] ?? 0) < 7 * 864e5) return i.reply({ embeds: [embeds.warn('you already repped them this week — spread the love!')], flags: eph });
        me.rep.last = now; me.rep.given[to.id] = now;
        for (const k of Object.keys(me.rep.given)) if (now - me.rep.given[k] > 30 * 864e5) delete me.rep.given[k];
        const them = core.user(to.id); them.rep.count++; db.save();
        const reason = i.options.getString('reason');
        return i.reply({ embeds: [embeds.make(colors.peach, `${i.user} gave ${to} **+1 rep** ♡${reason ? `\n-# “${reason}”` : ''}\n-# ${to.username} now has ${them.rep.count}`, '💖 reputation')] });
      }
      if (sub === 'view') {
        const user = i.options.getUser('user') ?? i.user;
        return i.reply({ embeds: [embeds.base(`💖 **${core.user(user.id).rep.count}** reputation`, `${user.username}`)] });
      }
      const rows = Object.entries(db.global().users).filter(([, u]) => u.rep?.count > 0).sort((a, b) => b[1].rep.count - a[1].rep.count).slice(0, 25);
      const here = await i.guild.members.fetch({ user: rows.map(([id]) => id) }).catch(() => null);
      const top = rows.filter(([id]) => here?.has(id)).slice(0, 10), medals = ['🥇', '🥈', '🥉'];
      await i.reply({ embeds: [embeds.base(top.length ? top.map(([id, u], k) => `${medals[k] ?? `**${k + 1}.**`} <@${id}> ・ ${u.rep.count}`).join('\n') : 'nobody has rep yet — give some with `/rep give` ♡', '💖 most respected')] });
    },
  },

  // ================= confessions (anonymous, with safeguards) =================
  {
    defaultSub: 'send',
    data: new SlashCommandBuilder().setName('confess').setDescription('post an anonymous confession')
      .addSubcommand((s) => s.setName('send').setDescription('post anonymously (no links or mentions)')
        .addStringOption((o) => o.setName('text').setDescription('your confession').setRequired(true).setMinLength(5).setMaxLength(1000)))
      .addSubcommand((s) => s.setName('setup').setDescription('(staff) choose where confessions go')
        .addChannelOption((o) => o.setName('channel').setDescription('the confessions channel').addChannelTypes(ChannelType.GuildText).setRequired(true))
        .addChannelOption((o) => o.setName('reports').setDescription('where reports go (staff-only channel)').addChannelTypes(ChannelType.GuildText)))
      .addSubcommand((s) => s.setName('ban').setDescription('(staff) block whoever wrote confession #N — their identity stays hidden')
        .addIntegerOption((o) => o.setName('number').setDescription('confession number').setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName('unban').setDescription('(staff) unblock the author of confession #N')
        .addIntegerOption((o) => o.setName('number').setDescription('confession number').setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName('remove').setDescription('(staff) delete confession #N')
        .addIntegerOption((o) => o.setName('number').setDescription('confession number').setMinValue(1).setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the confessions help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), c = db.guild(i.guild.id).confess;
      if (sub === 'help') return openCmdHelp(i, client, 'confess');
      if (sub !== 'send' && staffOnly(i)) return noStaff(i);

      if (sub === 'setup') {
        c.channel = i.options.getChannel('channel', true).id; c.log = i.options.getChannel('reports')?.id ?? c.log; db.save();
        return i.reply({ embeds: [embeds.success(`confessions go to <#${c.channel}>${c.log ? ` ・ reports to <#${c.log}>` : ''}`)] });
      }
      if (sub === 'ban' || sub === 'unban' || sub === 'remove') {
        const n = i.options.getInteger('number', true), item = c.items[n];
        if (!item) return i.reply({ embeds: [embeds.error(`i can't find confession #${n}.`)], flags: eph });
        if (sub === 'remove') {
          const ch = await i.guild.channels.fetch(item.cid).catch(() => null);
          await (await ch?.messages.fetch(item.mid).catch(() => null))?.delete().catch(() => {});
          return i.reply({ embeds: [embeds.success(`confession #${n} removed`)], flags: eph });
        }
        if (sub === 'ban') { if (!c.banned.includes(item.h)) c.banned.push(item.h); } else c.banned = c.banned.filter((h) => h !== item.h);
        db.save();
        return i.reply({ embeds: [embeds.success(sub === 'ban' ? `the author of #${n} can no longer confess (their identity was not revealed)` : `the author of #${n} can confess again`)], flags: eph });
      }

      // send
      if (!c.channel) return i.reply({ embeds: [embeds.error("confessions aren't set up here — ask staff to run `/confess setup`.")], flags: eph });
      const h = anon(i.user.id);
      if (c.banned.includes(h)) return i.reply({ embeds: [embeds.error("you can't post confessions in this server.")], flags: eph });
      const wait = (lastConfess.get(h) ?? 0) + 60_000 - Date.now();
      if (wait > 0) return i.reply({ embeds: [embeds.warn(`give it a minute before another confession (${Math.ceil(wait / 1000)}s)`)], flags: eph });
      const text = i.options.getString('text', true).trim();
      if (/<@[!&]?\d+>|@everyone|@here/i.test(text)) return i.reply({ embeds: [embeds.error("confessions can't mention people or roles.")], flags: eph });
      if (/https?:\/\/|discord\.gg|discord\.com\/invite|www\./i.test(text)) return i.reply({ embeds: [embeds.error("confessions can't contain links.")], flags: eph });
      const ch = await i.guild.channels.fetch(c.channel).catch(() => null);
      if (!ch?.send) return i.reply({ embeds: [embeds.error("i can't reach the confessions channel.")], flags: eph });
      const n = c.next++;
      lastConfess.set(h, Date.now());
      const msg = await ch.send({
        embeds: [embeds.make(colors.lilac, text, `🤫 confession #${n}`).setFooter({ text: 'anonymous ・ spotted something wrong? use the report button' })],
        components: [new ActionRowBuilder().addComponents(btn(`cf:report:${n}`, 'report', ButtonStyle.Secondary, '🚩'))],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      if (!msg) return i.reply({ embeds: [embeds.error("i couldn't post that — check my permissions in the channel.")], flags: eph });
      c.items[n] = { h, cid: ch.id, mid: msg.id, at: Date.now() }; // only a one-way hash is kept
      const keys = Object.keys(c.items); if (keys.length > 500) delete c.items[keys[0]];
      db.save();
      return i.reply({ embeds: [embeds.success(`posted as confession **#${n}** — nobody can see it was you`)], flags: eph });
    },
  },

  // ================= marriage (just for fun, opt-in) =================
  {
    defaultSub: 'status',
    data: new SlashCommandBuilder().setName('marry').setDescription('opt-in, just-for-fun relationships')
      .addSubcommand((s) => s.setName('optin').setDescription('turn marriage features on or off for yourself').addBooleanOption((o) => o.setName('enabled').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('propose').setDescription('propose to someone who has opted in').addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
      .addSubcommand((s) => s.setName('divorce').setDescription('end your relationship'))
      .addSubcommand((s) => s.setName('status').setDescription('see who you are with').addUserOption((o) => o.setName('user').setDescription('whose? (defaults to you)')))
      .addSubcommand((s) => s.setName('help').setDescription('show the marriage help page')),
    async execute(i, client) {
      const sub = i.options.getSubcommand(), me = core.user(i.user.id);
      if (sub === 'help') return openCmdHelp(i, client, 'marry');
      if (sub === 'optin') {
        me.prefs.privacy.marry = i.options.getBoolean('enabled', true); db.save();
        return i.reply({ embeds: [embeds.success(me.prefs.privacy.marry ? "marriage features are **on** — others can propose to you (you can always say no)" : 'marriage features are **off**')], flags: eph });
      }
      if (sub === 'status') {
        const user = i.options.getUser('user') ?? i.user, p = core.user(user.id).partner;
        return i.reply({ embeds: [embeds.base(p ? `💍 together with <@${p.id}>\n-# since <t:${Math.floor(p.since / 1000)}:D>` : 'not with anyone right now ♡', `${user.username}`)] });
      }
      if (sub === 'divorce') {
        if (!me.partner) return i.reply({ embeds: [embeds.info("you're not with anyone.")], flags: eph });
        const ex = core.user(me.partner.id); if (ex.partner?.id === i.user.id) ex.partner = null;
        const was = me.partner.id; me.partner = null; db.save();
        return i.reply({ embeds: [embeds.make(colors.butter, `${i.user} and <@${was}> are no longer together. take care of yourselves ♡`, '💔 relationship ended')] });
      }
      const other = i.options.getUser('user', true), them = core.user(other.id);
      if (other.bot || other.id === i.user.id) return i.reply({ embeds: [embeds.error('pick another person~')], flags: eph });
      if (!me.prefs.privacy.marry) return i.reply({ embeds: [embeds.warn('turn it on for yourself first: `/marry optin enabled:true`')], flags: eph });
      if (!them.prefs.privacy.marry) return i.reply({ embeds: [embeds.warn(`${other.username} hasn't opted in to marriage features.`)], flags: eph });
      if (me.partner || them.partner) return i.reply({ embeds: [embeds.warn('one of you is already with someone.')], flags: eph });
      await i.reply({
        content: `${other}`, allowedMentions: { users: [other.id] },
        embeds: [embeds.make(colors.peach, `${i.user} is asking ${other}… will you be together? 💍\n-# just for fun — either of you can end it any time`, '💞 proposal')],
        components: [new ActionRowBuilder().addComponents(btn(`mr:yes:${i.user.id}:${other.id}`, 'yes!', ButtonStyle.Success, '💍'), btn(`mr:no:${i.user.id}:${other.id}`, 'no thanks', ButtonStyle.Secondary))],
      });
    },
  },
];

// ---------- buttons ----------
const buttons = {
  fr: async (i) => {
    const [, ans, from, to] = i.customId.split(':');
    if (i.user.id !== to) return i.reply({ embeds: [embeds.warn('this request is for someone else~')], flags: eph });
    if (ans === 'no') return i.update({ content: '', embeds: [embeds.make(colors.butter, 'friend request declined.')], components: [] });
    const a = core.user(from), b = core.user(to);
    if (a.friends.length >= MAX_FRIENDS || b.friends.length >= MAX_FRIENDS) return i.update({ embeds: [embeds.error('one of you has reached the friend limit.')], components: [] });
    if (!a.friends.includes(to)) a.friends.push(to);
    if (!b.friends.includes(from)) b.friends.push(from);
    db.save();
    await i.update({ content: '', embeds: [embeds.make(colors.mint, `<@${from}> and <@${to}> are now friends ♡`, '🤝 friends!')], components: [] });
  },
  mr: async (i) => {
    const [, ans, from, to] = i.customId.split(':');
    if (i.user.id !== to) return i.reply({ embeds: [embeds.warn('this proposal is for someone else~')], flags: eph });
    if (ans === 'no') return i.update({ content: '', embeds: [embeds.make(colors.butter, `<@${to}> said no thanks. that's okay ♡`)], components: [] });
    const a = core.user(from), b = core.user(to);
    if (a.partner || b.partner) return i.update({ content: '', embeds: [embeds.warn('one of you is already with someone.')], components: [] });
    a.partner = { id: to, since: Date.now() }; b.partner = { id: from, since: Date.now() }; db.save();
    await i.update({ content: '', embeds: [embeds.make(colors.peach, `<@${from}> 💞 <@${to}>\ncongratulations! ♡`, '💍 together!')], components: [] });
  },
  'cf:report': async (i) => {
    const n = Number(i.customId.split(':')[2]), c = db.guild(i.guild.id).confess, key = `${i.guild.id}:${n}:${i.user.id}`;
    if (reported.has(key)) return i.reply({ embeds: [embeds.info('you already reported this one — thank you ♡')], flags: eph });
    reported.add(key);
    const log = c.log ? await i.guild.channels.fetch(c.log).catch(() => null) : null;
    await log?.send({ embeds: [embeds.make(colors.red, `confession **#${n}** was reported.\n[jump to it](${i.message.url})\n-# staff: \`/confess remove ${n}\` or \`/confess ban ${n}\``, '🚩 confession reported')] }).catch(() => {});
    await i.reply({ embeds: [embeds.success(log ? 'thanks — staff have been told.' : "thanks! (this server hasn't set a reports channel, so tell a moderator directly)")], flags: eph });
  },
};

module.exports = { category: 'social', commands, buttons };
