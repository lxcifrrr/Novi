/** reminders · birthdays · countdowns · timezones · event reminders (all persisted, survive restarts) */
const { SlashCommandBuilder, Events, MessageFlags, ChannelType, PermissionFlagsBits: P } = require('discord.js');
const crypto = require('crypto');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const core = require('../lib/core');
const when = require('../lib/when');
const { colors } = require('../lib/theme');
const { formatDuration } = require('../lib/time');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');

const eph = MessageFlags.Ephemeral;
const MAX_REMINDERS = 25, MIN_MS = 30_000, MAX_MS = 366 * 864e5;
const ts = (ms) => Math.floor(ms / 1000);
const tzOf = (uid) => core.user(uid).tz ?? 'UTC';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const newId = () => crypto.randomBytes(2).toString('hex');

// ---------------- delivery loop ----------------
const inflight = new Set();

async function deliverReminder(client, r) {
  const user = await client.users.fetch(r.uid).catch(() => null);
  if (!user) return true; // can't ever deliver -> drop it
  const late = Date.now() - r.at > 120_000;
  const embed = embeds.make(colors.peach, `${r.text}\n-# set ${`<t:${ts(r.created)}:R>`}${late ? ' ・ delivered late (i was offline)' : ''}`, '⏰ reminder');
  const pref = core.user(r.uid).prefs.notif;
  if (!r.here && pref.reminders === 'dm' && pref.dms !== false) {
    if (await user.send({ embeds: [embed] }).then(() => true).catch(() => false)) return true;
  }
  const ch = r.cid ? await client.channels.fetch(r.cid).catch(() => null) : null;
  if (ch?.send) return ch.send({ content: `<@${r.uid}>`, embeds: [embed], allowedMentions: { users: [r.uid] } }).then(() => true).catch(() => false);
  return false;
}

async function tickReminders(client) {
  const now = Date.now(), list = db.global().reminders;
  for (const r of list.filter((x) => x.at <= now && !inflight.has(x.id))) {
    inflight.add(r.id);
    const done = await deliverReminder(client, r).catch(() => false);
    inflight.delete(r.id);
    r.tries = (r.tries ?? 0) + 1;
    if (done || r.tries >= 3) { const at = list.indexOf(r); if (at >= 0) list.splice(at, 1); }
  }
  db.save();
}

async function tickBirthdays(client) {
  const users = db.global().users, year = new Date().getUTCFullYear();
  for (const [uid, u] of Object.entries(users)) {
    const b = u.birthday;
    if (!b || u.prefs?.notif?.birthday === false || u.prefs?.privacy?.birthday === 'private') continue;
    const local = when.nowIn(u.tz ?? 'UTC');
    if (local.m !== b.m || local.d !== b.d) continue;
    u.bdSent ??= {};
    for (const guild of client.guilds.cache.values()) {
      if (!isModuleOn(guild.id, 'schedule')) continue; // Batch 2 module gate
      const chId = db.guild(guild.id).birthday.channel;
      if (!chId || u.bdSent[guild.id] === year) continue;
      const member = await guild.members.fetch(uid).catch(() => null);
      if (!member) continue;
      u.bdSent[guild.id] = year;
      const ch = guild.channels.cache.get(chId);
      const age = b.y ? ` (turning **${year - b.y}**)` : '';
      await ch?.send({ content: `${member}`, embeds: [embeds.make(colors.peach, `happy birthday ${member}${age}! 🎂✨ hope your day is wonderful ♡`, '🎉 birthday')], allowedMentions: { users: [uid] } }).catch(() => {});
    }
  }
  db.save();
}

async function tickEvents(client) {
  const sent = db.global().evsent, now = Date.now();
  for (const k of Object.keys(sent)) if (sent[k] < now - 864e5) delete sent[k];
  for (const guild of client.guilds.cache.values()) {
    for (const ev of guild.scheduledEvents.cache.values()) {
      const start = ev.scheduledStartTimestamp;
      if (!start || start < now || start - now > 30 * 60_000 || sent[ev.id]) continue;
      sent[ev.id] = start;
      for (const [uid, u] of Object.entries(db.global().users)) {
        if (!u.evsub?.includes(guild.id) || u.prefs?.notif?.dms === false) continue;
        const user = await client.users.fetch(uid).catch(() => null);
        user?.send({ embeds: [embeds.make(colors.sky, `**${ev.name}** starts <t:${ts(start)}:R> in **${guild.name}**${ev.description ? `\n-# ${ev.description.slice(0, 150)}` : ''}`, '📅 event starting soon')] }).catch(() => {});
      }
    }
  }
  db.save();
}

const events = {
  [Events.ClientReady]: (client) => {
    const safe = (fn) => () => fn(client).catch((e) => console.error('[schedule]', e.message));
    setInterval(safe(tickReminders), 20_000);
    setInterval(safe(tickBirthdays), 10 * 60_000);
    setInterval(safe(tickEvents), 60_000);
    for (const g of client.guilds.cache.values()) g.scheduledEvents.fetch().catch(() => {});
    setTimeout(safe(tickReminders), 3000); setTimeout(safe(tickBirthdays), 8000);
  },
};

// ---------------- commands ----------------
const commands = [
  {
    defaultSub: 'add',
    shortcuts: { reminders: 'list', 'reminder-delete': 'delete', 'event-remind': 'event' },
    data: new SlashCommandBuilder().setName('remind').setDescription('set reminders that survive restarts')
      .addSubcommand((s) => s.setName('add').setDescription('e.g. "10m stretch" or "tomorrow 9am call mom"')
        .addStringOption((o) => o.setName('text').setDescription('when + what: "2h30m take out the pizza"').setRequired(true).setMaxLength(300))
        .addBooleanOption((o) => o.setName('here').setDescription('post it in this channel instead of DMing me')))
      .addSubcommand((s) => s.setName('list').setDescription('your upcoming reminders'))
      .addSubcommand((s) => s.setName('delete').setDescription('delete a reminder').addStringOption((o) => o.setName('id').setDescription('the reminder id').setRequired(true).setMaxLength(8)))
      .addSubcommand((s) => s.setName('event').setDescription("get a DM before this server's scheduled events start (toggle)"))
      .addSubcommand((s) => s.setName('help').setDescription('show the reminders help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), uid = i.user.id, list = db.global().reminders;
      if (sub === 'help') return openCmdHelp(i, client, 'remind');

      if (sub === 'add') {
        const tz = tzOf(uid), split = when.splitWhen(i.options.getString('text', true), tz);
        if (!split) return i.reply({ embeds: [embeds.error('i couldn\'t find a time at the start. try `10m stretch`, `2h30m …`, `tomorrow 9am …` or `2030-12-25 18:00 …`')], flags: eph });
        if (split.at - Date.now() < MIN_MS) return i.reply({ embeds: [embeds.error('pick a time at least 30 seconds from now.')], flags: eph });
        if (split.at - Date.now() > MAX_MS) return i.reply({ embeds: [embeds.error('reminders can be at most a year away.')], flags: eph });
        if (list.filter((r) => r.uid === uid).length >= MAX_REMINDERS) return i.reply({ embeds: [embeds.error(`you can have up to ${MAX_REMINDERS} reminders — delete one first.`)], flags: eph });
        const r = { id: newId(), uid, cid: i.channelId, here: !!i.options.getBoolean('here'), at: split.at, text: split.rest.slice(0, 300), created: Date.now(), tries: 0 };
        list.push(r); db.save();
        return i.reply({ embeds: [embeds.success(`ok! i'll remind you <t:${ts(r.at)}:R> (${when.fmtLocal(r.at, tz)})\n-# ${r.text} ・ id \`${r.id}\`${tz === 'UTC' && !core.user(uid).tz ? ' ・ tip: set your timezone with /timezone set' : ''}`)] });
      }

      if (sub === 'list') {
        const mine = list.filter((r) => r.uid === uid).sort((a, b) => a.at - b.at);
        return i.reply({ embeds: [embeds.base(mine.length ? mine.map((r) => `⏰ <t:${ts(r.at)}:R> ・ ${r.text.slice(0, 80)}\n-# id \`${r.id}\``).join('\n') : 'no reminders — try `/remind add 10m stretch` ♡', `reminders (${mine.length}/${MAX_REMINDERS})`)], flags: eph, private: true });
      }

      if (sub === 'delete') {
        const id = i.options.getString('id', true).trim().toLowerCase();
        const at = list.findIndex((r) => r.id === id && r.uid === uid);
        if (at < 0) return i.reply({ embeds: [embeds.error("i can't find a reminder of yours with that id.")], flags: eph });
        list.splice(at, 1); db.save();
        return i.reply({ embeds: [embeds.success('reminder deleted')], flags: eph });
      }

      const u = core.user(uid), on = !u.evsub.includes(i.guild.id);
      u.evsub = on ? [...u.evsub, i.guild.id] : u.evsub.filter((g) => g !== i.guild.id);
      db.save();
      return i.reply({ embeds: [embeds.success(on ? `i'll DM you about **${i.guild.name}** events (about 30 minutes before) 📅` : 'event reminders are off for this server')], flags: eph });
    },
  },

  {
    defaultSub: 'view',
    data: new SlashCommandBuilder().setName('birthday').setDescription('birthdays')
      .addSubcommand((s) => s.setName('set').setDescription('set your birthday')
        .addIntegerOption((o) => o.setName('month').setDescription('1-12').setMinValue(1).setMaxValue(12).setRequired(true))
        .addIntegerOption((o) => o.setName('day').setDescription('1-31').setMinValue(1).setMaxValue(31).setRequired(true))
        .addIntegerOption((o) => o.setName('year').setDescription('optional — shows your age').setMinValue(1950).setMaxValue(new Date().getUTCFullYear() - 5)))
      .addSubcommand((s) => s.setName('view').setDescription("see someone's birthday").addUserOption((o) => o.setName('user').setDescription('whose? (defaults to you)')))
      .addSubcommand((s) => s.setName('remove').setDescription('remove your birthday'))
      .addSubcommand((s) => s.setName('list').setDescription('upcoming birthdays in this server'))
      .addSubcommand((s) => s.setName('channel').setDescription('(staff) where birthday announcements go')
        .addChannelOption((o) => o.setName('channel').setDescription('text channel (leave empty to turn off)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
      .addSubcommand((s) => s.setName('help').setDescription('show the birthdays help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), me = core.user(i.user.id);
      if (sub === 'help') return openCmdHelp(i, client, 'birthday');
      const fmtB = (b, withYear) => `${MONTHS[b.m - 1]} ${b.d}${withYear && b.y ? `, ${b.y}` : ''}`;

      if (sub === 'set') {
        const [m, d, y] = [i.options.getInteger('month', true), i.options.getInteger('day', true), i.options.getInteger('year')];
        if (d > new Date(Date.UTC(y ?? 2024, m, 0)).getUTCDate()) return i.reply({ embeds: [embeds.error(`${MONTHS[m - 1]} doesn't have ${d} days.`)], flags: eph });
        me.birthday = { m, d, ...(y ? { y } : {}) }; me.bdSent = {}; db.save();
        return i.reply({ embeds: [embeds.success(`birthday saved: **${fmtB(me.birthday, false)}** 🎂\n-# who can see it: \`/settings privacy\` ・ set a timezone with \`/timezone set\` so it lands on the right day`)], flags: eph });
      }
      if (sub === 'remove') { me.birthday = null; db.save(); return i.reply({ embeds: [embeds.success('birthday removed')], flags: eph }); }

      if (sub === 'channel') {
        if (!i.member.permissions.has(P.ManageGuild)) return i.reply({ embeds: [embeds.error('only staff with **Manage Server** can change this.')], flags: eph });
        const ch = i.options.getChannel('channel');
        db.guild(i.guild.id).birthday.channel = ch?.id ?? null; db.save();
        return i.reply({ embeds: [embeds.success(ch ? `birthday announcements will go to ${ch} 🎂` : 'birthday announcements are off')] });
      }

      if (sub === 'view') {
        const user = i.options.getUser('user') ?? i.user, u = core.user(user.id);
        const hidden = user.id !== i.user.id && u.prefs.privacy.birthday === 'private';
        if (!u.birthday || hidden) return i.reply({ embeds: [embeds.info(hidden ? `${user.username} keeps their birthday private.` : `${user.username} hasn't set a birthday.`)] });
        const now = when.nowIn(u.tz ?? 'UTC');
        let next = Date.UTC(now.y, u.birthday.m - 1, u.birthday.d);
        if (next < Date.UTC(now.y, now.m - 1, now.d)) next = Date.UTC(now.y + 1, u.birthday.m - 1, u.birthday.d);
        const days = Math.round((next - Date.UTC(now.y, now.m - 1, now.d)) / 864e5);
        return i.reply({ embeds: [embeds.base(`🎂 **${fmtB(u.birthday, user.id === i.user.id)}**\n${days === 0 ? 'it\'s today! 🎉' : `in **${days}** day${days === 1 ? '' : 's'}`}`, `${user.username}'s birthday`)] });
      }

      // list
      const entries = Object.entries(db.global().users).filter(([, u]) => u.birthday && u.prefs?.privacy?.birthday !== 'private');
      const members = await i.guild.members.fetch({ user: entries.map(([id]) => id).slice(0, 100) }).catch(() => null);
      const today = when.nowIn('UTC');
      const rows = entries.filter(([id]) => members?.has(id)).map(([id, u]) => {
        let next = Date.UTC(today.y, u.birthday.m - 1, u.birthday.d);
        if (next < Date.UTC(today.y, today.m - 1, today.d)) next = Date.UTC(today.y + 1, u.birthday.m - 1, u.birthday.d);
        return { id, u, next };
      }).sort((a, b) => a.next - b.next).slice(0, 10);
      await i.reply({ embeds: [embeds.base(rows.length ? rows.map((r) => `🎂 <@${r.id}> ・ ${fmtB(r.u.birthday, false)} ・ <t:${ts(r.next)}:R>`).join('\n') : 'no birthdays yet — add yours with `/birthday set` ♡', 'upcoming birthdays')] });
    },
  },

  {
    defaultSub: 'list',
    data: new SlashCommandBuilder().setName('countdown').setDescription('count down to a date')
      .addSubcommand((s) => s.setName('create').setDescription('add a countdown')
        .addStringOption((o) => o.setName('name').setDescription('what are you counting down to?').setRequired(true).setMaxLength(40))
        .addStringOption((o) => o.setName('date').setDescription('e.g. 2030-12-25 or 2030-12-25 18:00').setRequired(true).setMaxLength(30)))
      .addSubcommand((s) => s.setName('list').setDescription('your countdowns'))
      .addSubcommand((s) => s.setName('delete').setDescription('remove a countdown').addStringOption((o) => o.setName('name').setDescription('its name').setRequired(true).setMaxLength(40)))
      .addSubcommand((s) => s.setName('help').setDescription('show the countdowns help page')),
    async execute(i, client) {
      const sub = i.options.getSubcommand(), u = core.user(i.user.id);
      if (sub === 'help') return openCmdHelp(i, client, 'countdown');
      if (sub === 'create') {
        const at = when.parseWhen(i.options.getString('date', true), tzOf(i.user.id));
        if (!at || at < Date.now()) return i.reply({ embeds: [embeds.error('use a future date like `2030-12-25` or `2030-12-25 18:00`.')], flags: eph });
        if (u.countdowns.length >= 10) return i.reply({ embeds: [embeds.error('you can have up to 10 countdowns.')], flags: eph });
        const name = i.options.getString('name', true);
        u.countdowns = [...u.countdowns.filter((c) => c.name.toLowerCase() !== name.toLowerCase()), { name, at }]; db.save();
        return i.reply({ embeds: [embeds.success(`**${name}** is <t:${ts(at)}:R> (${when.fmtLocal(at, tzOf(i.user.id))})`)] });
      }
      if (sub === 'delete') {
        const name = i.options.getString('name', true).toLowerCase(), before = u.countdowns.length;
        u.countdowns = u.countdowns.filter((c) => c.name.toLowerCase() !== name); db.save();
        return i.reply({ embeds: [u.countdowns.length < before ? embeds.success('countdown removed') : embeds.error("i can't find a countdown with that name.")], flags: eph });
      }
      const live = u.countdowns.filter((c) => c.at > Date.now()).sort((a, b) => a.at - b.at);
      await i.reply({ embeds: [embeds.base(live.length ? live.map((c) => `⏳ **${c.name}** ・ <t:${ts(c.at)}:R>\n-# ${formatDuration(c.at - Date.now()).split(' ').slice(0, 2).join(' ')} left`).join('\n') : 'no countdowns — try `/countdown create`', 'countdowns')] });
    },
  },

  {
    defaultSub: 'view',
    shortcuts: { time: 'now' },
    data: new SlashCommandBuilder().setName('timezone').setDescription('timezones and local time')
      .addSubcommand((s) => s.setName('set').setDescription('set your timezone (e.g. EST, Europe/London, tokyo)').addStringOption((o) => o.setName('timezone').setDescription('a timezone name').setRequired(true).setMaxLength(40)))
      .addSubcommand((s) => s.setName('view').setDescription('see your timezone'))
      .addSubcommand((s) => s.setName('now').setDescription("what time is it somewhere? (or for someone)")
        .addStringOption((o) => o.setName('place').setDescription('a timezone, e.g. tokyo').setMaxLength(40))
        .addUserOption((o) => o.setName('user').setDescription("or a member's local time")))
      .addSubcommand((s) => s.setName('help').setDescription('show the timezone help page')),
    async execute(i, client) {
      const sub = i.options.getSubcommand(), u = core.user(i.user.id);
      if (sub === 'help') return openCmdHelp(i, client, 'timezone');
      if (sub === 'set') {
        const tz = when.resolveTz(i.options.getString('timezone', true));
        if (!tz) return i.reply({ embeds: [embeds.error("i don't know that timezone — try a city like `london` or a name like `America/New_York`.")], flags: eph });
        u.tz = tz; db.save();
        return i.reply({ embeds: [embeds.success(`timezone set to **${tz}** — it's **${when.fmtLocal(Date.now(), tz)}** for you`)], flags: eph });
      }
      if (sub === 'view') return i.reply({ embeds: [u.tz ? embeds.base(`**${u.tz}**\nit's ${when.fmtLocal(Date.now(), u.tz)} there`, 'your timezone') : embeds.info("you haven't set one — use `/timezone set`")], flags: eph });
      const place = i.options.getString('place'), other = i.options.getUser('user');
      let tz, label;
      if (place) { tz = when.resolveTz(place); label = tz; }
      else if (other) { const ou = core.user(other.id); if (ou.prefs.privacy.profile === 'private' && other.id !== i.user.id) return i.reply({ embeds: [embeds.info(`${other.username} keeps their details private.`)], flags: eph }); tz = ou.tz; label = other.username; }
      else { tz = u.tz; label = 'you'; }
      if (!tz) return i.reply({ embeds: [embeds.error(place ? "i don't know that timezone." : 'no timezone set — use `/timezone set` (or give me a place).')], flags: eph });
      await i.reply({ embeds: [embeds.make(colors.sky, `🕒 **${when.fmtLocal(Date.now(), tz)}**\n-# ${label} ・ ${tz}`, 'local time')] });
    },
  },
];

module.exports = { category: 'schedule', commands, events, tickReminders };
