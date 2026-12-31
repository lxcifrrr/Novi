/** Community automations (Batch 2) — prefix-only
 *
 *  n!streak …     daily chat streaks, milestone roles, sticky leaderboard, monthly restore tokens
 *  n!swearjar …   profanity/slang jar — server + global leaderboards, profiles, alerts, exemptions
 *  n!partner …    partnership tracking — partner managers earn XP/levels
 *  n!autopfp …    auto-post profile pictures from Pinterest profiles/boards on a timer (keyless)
 *  n!autothread … auto-create a discussion thread on new messages/media in a channel
 *  n!autopurge …  recurring scheduled batch-delete per channel
 *
 * no index.js wiring needed: the loader auto-registers this file's events —
 * MessageCreate (streaks / swear jar / autothread) and ClientReady (arms the
 * autopurge + autopfp sweeps and the hourly streak sweep) via src/lib/community.js.
 * AutoPFP uses Pinterest's public widgets API — no key, no login. Keyword
 * search has no keyless endpoint, so sources are profiles and boards only.
 */
const { SlashCommandBuilder, Events, MessageFlags, ChannelType, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const core = require('../lib/core');
const access = require('../lib/access');
const { isModuleOn } = require('../lib/modules');
const { parseDuration, formatDuration } = require('../lib/time');
const { fromXp } = require('../lib/levels');
const { openCmdHelp } = require('../lib/menu');
const comm = require('../lib/community');

const eph = MessageFlags.Ephemeral;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const chOpt = (o, desc) => o.setName('channel').setDescription(desc).addChannelTypes(...TEXT).setRequired(true);
const ok = (i, m) => i.reply({ embeds: [embeds.success(m)] });
const bad = (i, m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
const ts = (ms) => Math.floor(ms / 1000);

/** staff-only subcommands are gated here (view / leaderboard / profile are public) */
async function needStaff(i) {
  if (access.isStaff(i.member)) return false;
  await i.reply({ embeds: [embeds.error('this is a **staff** command — you need moderation permissions to use it.')], flags: eph }).catch(() => {});
  return true;
}
function canPost(i, channel) {
  const perms = channel.permissionsFor?.(i.guild.members.me);
  return !perms || perms.has('SendMessages');
}
const medals = ['🥇', '🥈', '🥉'];

// =====================================================================
// Streaks
// =====================================================================
async function streakExec(i, client) {
  const group = i.options.getSubcommandGroup(false);
  const sub = i.options.getSubcommand();
  const gid = i.guild.id;
  const st = comm.streaks(gid);
  if (sub === 'help') return openCmdHelp(i, client, 'streak');

  if (group === 'milestone') {
    if (await needStaff(i)) return;
    if (sub === 'list') {
      const rows = Object.entries(st.milestones).sort((a, b) => Number(a[0]) - Number(b[0]));
      return i.reply({ embeds: [embeds.base(rows.length ? rows.map(([d, r]) => `🔥 **${d}** day${d === '1' ? '' : 's'} → <@&${r}>`).join('\n') : 'no milestone roles yet — add one with `/streak milestone add`', '🔥 streak milestones')] });
    }
    const days = i.options.getInteger('days', true);
    if (sub === 'remove') {
      if (!st.milestones[days]) return bad(i, `there's no milestone role at **${days}** days.`);
      delete st.milestones[days];
      db.save();
      return ok(i, `removed the **${days}**-day milestone role`);
    }
    const role = i.options.getRole('role', true);
    if (role.managed || role.id === i.guild.id || role.position >= i.guild.members.me.roles.highest.position) {
      return bad(i, "i can't hand out that role — it must be below my highest role.");
    }
    st.milestones[days] = role.id;
    db.save();
    return ok(i, `members who reach a **${days}**-day streak will get ${role}`);
  }

  if (group === 'sticky') {
    if (await needStaff(i)) return;
    if (sub === 'remove') {
      if (!st.sticky) return bad(i, 'there is no sticky streak leaderboard.');
      const chId = st.sticky.channelId;
      st.sticky = null;
      db.save();
      return ok(i, `sticky streak leaderboard removed from <#${chId}>`);
    }
    const channel = i.options.getChannel('channel', true);
    if (!canPost(i, channel)) return bad(i, `i need **Send Messages** in ${channel} for the leaderboard.`);
    st.sticky = { channelId: channel.id, messageId: null };
    db.save();
    await comm.refreshSticky(client, i.guild);
    return ok(i, `🔥 sticky streak leaderboard set in ${channel} — it updates as streaks change`);
  }

  if (sub === 'leaderboard') {
    const rows = comm.streakLeaderboard(gid, 10);
    return i.reply({ embeds: [embeds.base(
      rows.length ? rows.map((r, n) => `${medals[n] ?? `**${n + 1}.**`} <@${r.userId}> — **${r.count}** day${r.count === 1 ? '' : 's'}${r.best > r.count ? ` (best ${r.best})` : ''}`).join('\n') : 'no streaks yet — say hi in chat to start one!',
      '🔥 streak leaderboard',
    )] });
  }

  if (sub === 'tokens' || sub === 'claim') {
    const tok = (st.tokens[i.user.id] ??= { n: 0, month: null });
    if (sub === 'tokens') {
      return i.reply({ embeds: [embeds.base(
        `you have **${tok.n}** restore token${tok.n === 1 ? '' : 's'}\n-# one token per month — claim it with \`/streak claim\`${tok.month === new Date().toISOString().slice(0, 7) ? '\n-# you already claimed this month’s token' : ''}`,
        '🎟️ restore tokens',
      )] });
    }
    const month = new Date().toISOString().slice(0, 7);
    if (tok.month === month) return bad(i, 'you already claimed this month’s restore token — come back next month.');
    tok.n += 1;
    tok.month = month;
    db.save();
    return ok(i, `🎟️ claimed your monthly restore token — you now have **${tok.n}**${st.lost[i.user.id] ? `\n-# your lost **${st.lost[i.user.id].count}**-day streak is waiting — use \`/streak restore\` to bring it back` : ''}`);
  }

  if (sub === 'restore') {
    const lost = st.lost[i.user.id];
    if (!lost) return bad(i, 'you have no lost streak to restore — streaks are only restorable if they lapsed recently.');
    const tok = (st.tokens[i.user.id] ??= { n: 0, month: null });
    if (tok.n < 1) return bad(i, `restoring your **${lost.count}**-day streak costs 1 token and you have none — claim one with \`/streak claim\` (one per month).`);
    const s = core.stat(gid, i.user.id);
    s.streak.count = lost.count;
    s.streak.best = Math.max(s.streak.best ?? 0, lost.best ?? lost.count);
    s.streak.last = core.dayKey(Date.now() - 864e5); // yesterday — today's message continues it
    tok.n -= 1;
    delete st.lost[i.user.id];
    db.save();
    return ok(i, `🔥 your **${lost.count}**-day streak is back! chat today to keep it going.\n-# tokens left: **${tok.n}**`);
  }

  // view (default)
  const user = i.options.getUser('user') ?? i.user;
  const s = core.stat(gid, user.id);
  const count = s.streak.count ?? 0;
  const next = comm.nextMilestone(gid, count);
  const lost = st.lost[user.id];
  const tok = st.tokens[user.id];
  return i.reply({ embeds: [embeds.base(
    [
      `🔥 current streak: **${count}** day${count === 1 ? '' : 's'}${s.streak.last === core.dayKey() ? ' ・ chatted today ✓' : s.streak.last === core.dayKey(Date.now() - 864e5) ? ' ・ chat today to keep it alive!' : count > 0 ? ' ・ lapsed — chat today to start a new one' : ''}`,
      `🏆 best streak: **${s.streak.best ?? 0}** day${(s.streak.best ?? 0) === 1 ? '' : 's'}`,
      next ? `🎁 next milestone: **${next}** days${st.milestones[next] ? ` → <@&${st.milestones[next]}>` : ''}` : '🎁 no more milestones set — staff can add one with `/streak milestone add`',
      user.id === i.user.id && lost ? `-# 💔 your **${lost.count}**-day streak lapsed — restore it with /streak restore (1 token${tok?.n ? ', you have ' + tok.n : ', claim one with /streak claim first'})` : null,
    ].filter(Boolean).join('\n'),
    `🔥 ${user.username}'s streak`,
  )] });
}

// =====================================================================
// Swear jar
// =====================================================================
async function swearjarExec(i, client) {
  const group = i.options.getSubcommandGroup(false);
  const sub = i.options.getSubcommand();
  const gid = i.guild.id;
  const j = comm.swearjar(gid);
  if (sub === 'help') return openCmdHelp(i, client, 'swearjar');

  if (group === 'word') {
    if (await needStaff(i)) return;
    if (sub === 'list') {
      const rows = [...comm.DEFAULT_WORDS, ...j.customWords];
      return i.reply({ embeds: [embeds.base(rows.length ? rows.map((w) => `• ${w}`).join('\n') : 'no words tracked', `🫙 tracked words (${rows.length})`)], flags: eph });
    }
    const word = i.options.getString('word', true).trim().toLowerCase();
    if (word.length < 2 || word.length > 40) return bad(i, 'words must be 2–40 characters.');
    if (sub === 'add') {
      if (comm.wordList(gid).includes(word)) return bad(i, `\`${word}\` is already tracked.`);
      j.customWords.push(word);
      db.save();
      return ok(i, `\`${word}\` added to the swear jar`);
    }
    if (!j.customWords.includes(word)) return bad(i, `\`${word}\` isn't a custom word — the built-in list can't be removed.`);
    j.customWords.splice(j.customWords.indexOf(word), 1);
    db.save();
    return ok(i, `\`${word}\` removed from the swear jar`);
  }

  if (group === 'exempt') {
    if (await needStaff(i)) return;
    if (sub === 'list') {
      return i.reply({ embeds: [embeds.base(
        `roles: ${j.exemptRoles.length ? j.exemptRoles.map((r) => `<@&${r}>`).join(' ') : 'none'}\nchannels: ${j.exemptChannels.length ? j.exemptChannels.map((c) => `<#${c}>`).join(' ') : 'none'}\n-# exempt roles and channels never feed the jar`,
        '🫙 exemptions',
      )] });
    }
    const role = i.options.getRole('role');
    const channel = i.options.getChannel('channel');
    if (!role && !channel) return bad(i, 'give me a role or a channel to exempt.');
    const apply = (list, id, add) => {
      if (add) { if (!list.includes(id)) list.push(id); }
      else { const at = list.indexOf(id); if (at >= 0) list.splice(at, 1); }
    };
    const add = sub === 'add';
    if (role) apply(j.exemptRoles, role.id, add);
    if (channel) apply(j.exemptChannels, channel.id, add);
    db.save();
    return ok(i, add ? `exempted ${role ?? ''}${role && channel ? ' and ' : ''}${channel ?? ''} from the swear jar` : `removed the exemption for ${role ?? ''}${role && channel ? ' and ' : ''}${channel ?? ''}`);
  }

  if (sub === 'toggle') {
    if (await needStaff(i)) return;
    j.enabled = !j.enabled;
    db.save();
    return ok(i, `swear jar tracking is now **${j.enabled ? 'on' : 'off'}**`);
  }
  if (sub === 'alert') {
    if (await needStaff(i)) return;
    const mode = i.options.getString('mode', true);
    const channel = i.options.getChannel('channel');
    if (mode === 'on') {
      if (!channel && !j.alert.channel) return bad(i, 'pick a channel for the alerts first.');
      j.alert.on = true;
      if (channel) j.alert.channel = channel.id;
    } else j.alert.on = false;
    db.save();
    return ok(i, j.alert.on ? `🫙 swear jar alerts are **on** in <#${j.alert.channel}>` : '🫙 swear jar alerts are **off**');
  }
  if (sub === 'reset') {
    if (await needStaff(i)) return;
    const user = i.options.getUser('user');
    if (user) {
      delete j.users[user.id];
      const g = db.global().swearjar;
      if (g?.users) delete g.users[user.id];
      db.save();
      return ok(i, `cleared ${user}'s swear jar (server + global)`);
    }
    j.users = {};
    db.save();
    return ok(i, 'cleared the whole server swear jar — everyone starts fresh');
  }

  if (sub === 'leaderboard' || sub === 'global') {
    const rows = sub === 'global' ? comm.globalJarLeaderboard(10) : comm.jarLeaderboard(gid, 10);
    return i.reply({ embeds: [embeds.base(
      rows.length ? rows.map((r, n) => `${medals[n] ?? `**${n + 1}.**`} <@${r.userId}> — **${r.total}**`).join('\n') : 'the jar is empty — squeaky clean… for now.',
      sub === 'global' ? '🫙 global swear jar' : '🫙 swear jar leaderboard',
    )] });
  }
  if (sub === 'topwords') {
    const user = i.options.getUser('user') ?? i.user;
    const rows = comm.topWords(gid, user.id, 5);
    return i.reply({ embeds: [embeds.base(
      rows.length ? rows.map(([w, n]) => `• \`${w}\` — **${n}**`).join('\n') : `${user.id === i.user.id ? 'you haven’t' : `${user.username} hasn't`} sworn yet.`,
      `🫙 ${user.username}'s top words`,
    )] });
  }

  // profile (default)
  const user = i.options.getUser('user') ?? i.user;
  const u = j.users[user.id];
  const total = u?.total ?? 0;
  const rank = comm.jarRank(gid, user.id);
  const grank = comm.globalJarRank(user.id);
  const rows = comm.topWords(gid, user.id, 3);
  return i.reply({ embeds: [embeds.base(
    [
      `🫙 total: **${total}**`,
      `🏆 server rank: ${rank ? `**#${rank}**` : '—'} ・ 🌍 global rank: ${grank ? `**#${grank}**` : '—'}`,
      rows.length ? `top words: ${rows.map(([w, n]) => `\`${w}\` ×${n}`).join(', ')}` : null,
      `-# tracking is ${j.enabled ? '**on**' : '**off**'} in this server`,
    ].filter(Boolean).join('\n'),
    `🫙 ${user.username}'s swear jar`,
  )] });
}

// =====================================================================
// Partner
// =====================================================================
async function partnerExec(i, client) {
  const sub = i.options.getSubcommand();
  const gid = i.guild.id;
  const p = comm.partner(gid);
  if (sub === 'help') return openCmdHelp(i, client, 'partner');

  const staffOnly = ['add', 'remove', 'addxp', 'removexp', 'setlevel', 'setservers'];
  if (staffOnly.includes(sub) && (await needStaff(i))) return;

  if (sub === 'add') {
    const name = i.options.getString('name', true).trim();
    const key = name.toLowerCase();
    if (p.servers[key]) return bad(i, `\`${name}\` is already a partner server.`);
    const manager = i.options.getUser('manager');
    const invite = i.options.getString('invite');
    p.servers[key] = { name, managerId: manager?.id ?? null, invite: invite ?? null, addedAt: Date.now(), addedBy: i.user.id };
    if (manager) comm.manager(gid, manager.id).servers += 1;
    db.save();
    return ok(i, `🤝 **${name}** is now a partner${manager ? ` — managed by ${manager}` : ''}${invite ? `\n-# ${invite}` : ''}`);
  }
  if (sub === 'remove') {
    const name = i.options.getString('name', true).trim();
    const key = name.toLowerCase();
    const s = p.servers[key];
    if (!s) return bad(i, `\`${name}\` isn't a partner server — see \`/partner list\`.`);
    if (s.managerId) { const m = comm.manager(gid, s.managerId); m.servers = Math.max(0, (m.servers ?? 1) - 1); }
    delete p.servers[key];
    db.save();
    return ok(i, `removed **${s.name}** from the partners`);
  }
  if (sub === 'list') {
    const rows = Object.values(p.servers).sort((a, b) => a.name.localeCompare(b.name));
    return i.reply({ embeds: [embeds.base(
      rows.length ? rows.map((s) => `🤝 **${s.name}**${s.managerId ? ` — managed by <@${s.managerId}>` : ''}${s.invite ? `\n-# ${s.invite}` : ''}`).join('\n') : 'no partner servers yet — add one with `/partner add`',
      `🤝 partners (${rows.length})`,
    )] });
  }
  if (sub === 'leaderboard') {
    const rows = comm.partnerLeaderboard(gid, 10);
    return i.reply({ embeds: [embeds.base(
      rows.length ? rows.map((r, n) => `${medals[n] ?? `**${n + 1}.**`} <@${r.userId}> — level **${r.level}** ・ **${r.xp}** xp ・ ${r.servers} server${r.servers === 1 ? '' : 's'}`).join('\n') : 'no partner managers yet.',
      '🤝 partner manager leaderboard',
    )] });
  }
  if (sub === 'addxp' || sub === 'removexp') {
    const user = i.options.getUser('manager', true);
    const amount = i.options.getInteger('amount', true);
    const m = comm.manager(gid, user.id);
    m.xp = Math.max(0, (m.xp ?? 0) + (sub === 'addxp' ? amount : -amount));
    db.save();
    const lvl = fromXp(m.xp);
    return ok(i, `${sub === 'addxp' ? 'gave' : 'removed'} **${amount}** xp ${sub === 'addxp' ? 'to' : 'from'} ${user} — now level **${lvl.level}** (${m.xp} xp)`);
  }
  if (sub === 'setlevel') {
    const user = i.options.getUser('manager', true);
    const level = i.options.getInteger('level', true);
    const m = comm.manager(gid, user.id);
    m.xp = comm.xpForLevel(level);
    db.save();
    return ok(i, `${user} is now level **${level}** (${m.xp} xp)`);
  }
  if (sub === 'setservers') {
    const user = i.options.getUser('manager', true);
    const count = i.options.getInteger('count', true);
    const m = comm.manager(gid, user.id);
    m.servers = count;
    db.save();
    return ok(i, `${user} now manages **${count}** partner server${count === 1 ? '' : 's'}`);
  }

  // profile (default)
  const user = i.options.getUser('manager') ?? i.user;
  const m = p.managers[user.id];
  const xp = m?.xp ?? 0;
  const lvl = fromXp(xp);
  const mine = Object.values(p.servers).filter((s) => s.managerId === user.id).map((s) => s.name);
  return i.reply({ embeds: [embeds.base(
    [
      `🤝 partner manager level **${lvl.level}**`,
      `✦ xp: **${xp}** (${lvl.current}/${lvl.needed} to next level)`,
      `🖥️ servers managed: **${m?.servers ?? 0}**${mine.length ? ` — ${mine.join(', ')}` : ''}`,
    ].join('\n'),
    `🤝 ${user.username}'s partner profile`,
  )] });
}

// =====================================================================
// AutoPFP (Pinterest — keyless)
// =====================================================================
async function autopfpExec(i, client) {
  const sub = i.options.getSubcommand();
  const gid = i.guild.id;
  const store = comm.autopfp(gid);
  if (sub === 'help') return openCmdHelp(i, client, 'autopfp');

  if (sub === 'list') {
    return i.reply({ embeds: [embeds.base(
      store.feeds.length ? store.feeds.map((f) => `📌 \`${f.id}\` ・ ${comm.sourceLabel(f)} → <#${f.channelId}>\n-# every **${formatDuration(f.intervalMs)}** ・ next <t:${ts(f.nextAt)}:R> ・ ${f.enabled ? '**on**' : '**off — disabled after failures**'}${f.lastPostAt ? ` ・ last post <t:${ts(f.lastPostAt)}:R>` : ''}`).join('\n') : 'no autopfp feeds yet — add one with `/autopfp add`',
      `📌 autopfp feeds (${store.feeds.length}/${comm.MAX_AUTOPFP_FEEDS})`,
    )] });
  }
  if (sub === 'add') {
    const type = i.options.getString('type', true);
    const value = i.options.getString('value', true).trim();
    const channel = i.options.getChannel('channel', true);
    const ms = parseDuration(i.options.getString('interval', true));
    if (!ms) return bad(i, 'i couldn\'t read that interval — try `30m`, `1h`, `6h` or `1d`.');
    if (ms < 30 * 60_000) return bad(i, 'autopfp needs an interval of at least **30 minutes**.');
    if (ms > 7 * 864e5) return bad(i, 'autopfp can post at most every **7 days**.');
    if (!canPost(i, channel)) return bad(i, `i need **Send Messages** in ${channel} to post pictures there.`);
    if (store.feeds.length >= comm.MAX_AUTOPFP_FEEDS) return bad(i, `you can have up to ${comm.MAX_AUTOPFP_FEEDS} autopfp feeds — remove one first.`);
    let source;
    if (type === 'user') {
      const user = value.replace(/^@/, '').replace(/^https?:\/\/(www\.)?pinterest\.com\//i, '').replace(/\/.*$/, '');
      if (!/^[a-zA-Z0-9_]{1,30}$/.test(user)) return bad(i, 'that doesn\'t look like a Pinterest username — just the name, e.g. `pinterest`.');
      source = { type: 'user', user };
    } else {
      const parts = value.replace(/^https?:\/\/(www\.)?pinterest\.com\//i, '').replace(/\/$/, '').split('/');
      if (parts.length !== 2 || !/^[a-zA-Z0-9_]{1,30}$/.test(parts[0]) || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,60}$/.test(parts[1])) {
        return bad(i, 'boards look like `username/board-name` — e.g. `pinterest/gifts-for-him-on-sale`.');
      }
      source = { type: 'board', user: parts[0], board: parts[1] };
    }
    // validate live (and prove the source works) before saving anything
    let pins;
    try { pins = await comm.fetchPins(source); } catch (e) { return bad(i, e.message); }
    if (!pins.length) return bad(i, 'that source has no pictures I can post.');
    const crypto = require('crypto');
    const feed = { ...source, id: crypto.randomBytes(3).toString('hex'), channelId: channel.id, intervalMs: ms, nextAt: Date.now() + ms, posted: [], lastPostAt: 0, fails: 0, enabled: true, by: i.user.id };
    store.feeds.push(feed);
    db.save();
    return ok(i, `📌 autopfp set — ${comm.sourceLabel(feed)} → ${channel}, every **${formatDuration(ms)}**\n-# id \`${feed.id}\` ・ first post <t:${ts(feed.nextAt)}:R> ・ keyword search isn't available without a Pinterest key, so profiles and boards only`);
  }
  const id = (i.options.getString('id') ?? '').trim().toLowerCase();
  const feed = store.feeds.find((f) => f.id === id);
  if (!feed) return bad(i, `i can't find an autopfp feed with id \`${id}\` — see \`/autopfp list\`.`);
  if (sub === 'remove') {
    store.feeds.splice(store.feeds.indexOf(feed), 1);
    db.save();
    return ok(i, `removed the autopfp feed for ${comm.sourceLabel(feed)}`);
  }
  if (sub === 'toggle') {
    feed.enabled = !feed.enabled;
    if (feed.enabled) { feed.fails = 0; feed.nextAt = Date.now() + feed.intervalMs; }
    db.save();
    return ok(i, `autopfp feed \`${feed.id}\` is now **${feed.enabled ? 'on' : 'off'}**`);
  }
  // test — fetch + post one pin right now
  let pins;
  try { pins = await comm.fetchPins(feed); } catch (e) { return bad(i, e.message); }
  const fresh = pins.filter((p) => !(feed.posted ?? []).includes(p.id));
  const pin = (fresh.length ? fresh : pins)[Math.floor(Math.random() * (fresh.length ? fresh.length : pins.length))];
  const posted = await comm.postPin(client, i.guild, feed, pin);
  if (!posted) return bad(i, `i couldn't post in <#${feed.channelId}> — check my permissions there.`);
  feed.posted = [...(feed.posted ?? []), pin.id].slice(-200);
  feed.lastPostAt = Date.now();
  db.save();
  return ok(i, `📌 posted a test pin from ${comm.sourceLabel(feed)} in <#${feed.channelId}>`);
}

// =====================================================================
// Autothread
// =====================================================================
async function autothreadExec(i, client) {
  const sub = i.options.getSubcommand();
  const gid = i.guild.id;
  const cfg = comm.autothread(gid);
  if (sub === 'help') return openCmdHelp(i, client, 'autothread');

  if (sub === 'list') {
    const rows = Object.entries(cfg.channels);
    return i.reply({ embeds: [embeds.base(
      rows.length ? rows.map(([chId, r]) => `🧵 <#${chId}>${r.name ? ` ・ “${r.name}”` : ''}\n-# archives after ${r.archive}` ).join('\n') : 'no autothread channels yet — add one with `/autothread add`',
      `🧵 autothread (${rows.length}) ・ ${cfg.enabled ? 'on' : 'off'}`,
    )] });
  }
  if (sub === 'toggle') {
    cfg.enabled = !cfg.enabled;
    db.save();
    return ok(i, `autothread is now **${cfg.enabled ? 'on' : 'off'}**`);
  }
  if (sub === 'add') {
    const channel = i.options.getChannel('channel', true);
    if (channel.type !== ChannelType.GuildText) return bad(i, 'autothread only works in regular text channels.');
    const perms = channel.permissionsFor?.(i.guild.members.me);
    if (perms && (!perms.has('CreatePublicThreads') || !perms.has('SendMessagesInThreads'))) {
      return bad(i, `i need **Create Public Threads** + **Send Messages in Threads** in ${channel}.`);
    }
    const name = i.options.getString('name');
    const archive = i.options.getString('archive') ?? '24h';
    cfg.channels[channel.id] = { name: name?.slice(0, 100) ?? null, archive, by: i.user.id };
    db.save();
    return ok(i, `🧵 every new message in ${channel} will open a discussion thread${name ? ` called “${name}”` : ''} (archives after ${archive})\n-# use \`{user}\` in the name for the author's name`);
  }
  // remove
  const channel = i.options.getChannel('channel', true);
  if (!cfg.channels[channel.id]) return bad(i, `autothread isn't set up in ${channel}.`);
  delete cfg.channels[channel.id];
  db.save();
  return ok(i, `autothread removed from ${channel}`);
}

// =====================================================================
// Autopurge
// =====================================================================
async function autopurgeExec(i, client) {
  const sub = i.options.getSubcommand();
  const gid = i.guild.id;
  const store = comm.autopurge(gid);
  if (sub === 'help') return openCmdHelp(i, client, 'autopurge');

  if (sub === 'list') {
    return i.reply({ embeds: [embeds.base(
      store.rules.length ? store.rules.map((r) => `🧹 \`${r.id}\` ・ <#${r.channelId}> every **${formatDuration(r.intervalMs)}**${r.keepMs ? ` ・ keeps messages newer than ${formatDuration(r.keepMs)}` : ' ・ deletes everything'}\n-# next <t:${ts(r.nextAt)}:R>${r.lastRun ? ` ・ last run <t:${ts(r.lastRun)}:R> (${r.lastDeleted ?? 0} deleted)` : ''}`).join('\n') : 'no autopurge rules yet — add one with `/autopurge add`',
      `🧹 autopurge rules (${store.rules.length}/${comm.MAX_PURGE_RULES})`,
    )] });
  }
  if (sub === 'add') {
    const channel = i.options.getChannel('channel', true);
    const ms = parseDuration(i.options.getString('interval', true));
    if (!ms) return bad(i, 'i couldn\'t read that interval — try `6h`, `12h`, `1d` or `7d`.');
    if (ms < 60 * 60_000) return bad(i, 'autopurge needs an interval of at least **1 hour**.');
    if (ms > 7 * 864e5) return bad(i, 'autopurge can run at most every **7 days**.');
    const keepMs = i.options.getString('keep') ? parseDuration(i.options.getString('keep')) : 0;
    if (i.options.getString('keep') && !keepMs) return bad(i, 'i couldn\'t read that keep time — try `1h`, `1d` or leave it out to delete everything.');
    if (keepMs && keepMs >= ms) return bad(i, 'keep has to be shorter than the interval, or nothing would ever be deleted.');
    const perms = channel.permissionsFor?.(i.guild.members.me);
    if (perms && !perms.has('ManageMessages')) return bad(i, `i need **Manage Messages** in ${channel} to purge it.`);
    if (store.rules.length >= comm.MAX_PURGE_RULES) return bad(i, `you can have up to ${comm.MAX_PURGE_RULES} autopurge rules — remove one first.`);
    if (store.rules.some((r) => r.channelId === channel.id)) return bad(i, `${channel} already has an autopurge rule — remove it first to change it.`);
    const crypto = require('crypto');
    const rule = { id: crypto.randomBytes(3).toString('hex'), channelId: channel.id, intervalMs: ms, keepMs: keepMs || 0, nextAt: Date.now() + ms, lastRun: 0, lastDeleted: 0, by: i.user.id };
    store.rules.push(rule);
    db.save();
    return ok(i, `🧹 autopurge set — ${channel} gets cleaned every **${formatDuration(ms)}**${keepMs ? `, keeping messages newer than ${formatDuration(keepMs)}` : ', deleting everything (pinned messages are kept)'}\n-# id \`${rule.id}\` ・ first run <t:${ts(rule.nextAt)}:R> ・ messages older than 14 days can't be bulk-deleted, so those stay`);
  }
  const id = (i.options.getString('id') ?? '').trim().toLowerCase();
  const rule = store.rules.find((r) => r.id === id);
  if (!rule) return bad(i, `i can't find an autopurge rule with id \`${id}\` — see \`/autopurge list\`.`);
  if (sub === 'remove') {
    store.rules.splice(store.rules.indexOf(rule), 1);
    db.save();
    return ok(i, `removed the autopurge rule for <#${rule.channelId}>`);
  }
  if (sub === 'toggle') {
    rule.paused = !rule.paused;
    rule.nextAt = rule.paused ? 0 : Date.now() + rule.intervalMs;
    db.save();
    return ok(i, `autopurge rule \`${rule.id}\` is now **${rule.paused ? 'paused' : 'on'}**`);
  }
  // run — run it right now
  const res = await comm.runPurgeRule(client, i.guild, rule);
  if (res === 'gone') { store.rules.splice(store.rules.indexOf(rule), 1); db.save(); return bad(i, 'that channel is gone — the rule was removed.'); }
  if (res === 'noperm') return bad(i, `i need **Manage Messages** in <#${rule.channelId}> to purge it.`);
  rule.lastRun = Date.now();
  rule.lastDeleted = res;
  rule.nextAt = Date.now() + rule.intervalMs;
  db.save();
  return ok(i, `🧹 purged **${res}** message${res === 1 ? '' : 's'} from <#${rule.channelId}>`);
}

const commands = [
  {
    shortcuts: { streaklb: 'leaderboard' },
    slash: false,
    category: 'community',
    data: new SlashCommandBuilder().setName('streak').setDescription('daily chat streaks — milestones, leaderboard and restore tokens')
      .addSubcommand((s) => s.setName('help').setDescription('show the streaks help page'))
      .addSubcommand((s) => s.setName('view').setDescription('see a streak — yours or someone else’s')
        .addUserOption((o) => o.setName('user').setDescription('whose streak? (defaults to you)')))
      .addSubcommand((s) => s.setName('leaderboard').setDescription('who has the longest chat streaks'))
      .addSubcommand((s) => s.setName('tokens').setDescription('see your restore tokens'))
      .addSubcommand((s) => s.setName('claim').setDescription('claim this month’s restore token'))
      .addSubcommand((s) => s.setName('restore').setDescription('use a token to bring back a lost streak'))
      .addSubcommandGroup((g) => g.setName('milestone').setDescription('roles for hitting streak milestones')
        .addSubcommand((s) => s.setName('add').setDescription('give a role when someone hits a streak (staff)')
          .addIntegerOption((o) => o.setName('days').setDescription('streak length in days').setMinValue(2).setMaxValue(365).setRequired(true))
          .addRoleOption((o) => o.setName('role').setDescription('the reward role').setRequired(true)))
        .addSubcommand((s) => s.setName('remove').setDescription('remove a milestone role (staff)')
          .addIntegerOption((o) => o.setName('days').setDescription('streak length in days').setMinValue(2).setMaxValue(365).setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('see milestone roles')))
      .addSubcommandGroup((g) => g.setName('sticky').setDescription('sticky streak leaderboard')
        .addSubcommand((s) => s.setName('set').setDescription('post a sticky streak leaderboard in a channel (staff)')
          .addChannelOption((o) => chOpt(o, 'the channel for the leaderboard')))
        .addSubcommand((s) => s.setName('remove').setDescription('remove the sticky streak leaderboard (staff)'))),
    execute: streakExec,
  },
  {
    shortcuts: { jarlb: 'leaderboard' },
    slash: false,
    category: 'community',
    data: new SlashCommandBuilder().setName('swearjar').setDescription('the swear jar — track swearing, server + global leaderboards')
      .addSubcommand((s) => s.setName('help').setDescription('show the swear jar help page'))
      .addSubcommand((s) => s.setName('profile').setDescription('see a swear jar profile — totals, ranks, top words')
        .addUserOption((o) => o.setName('user').setDescription('whose jar? (defaults to you)')))
      .addSubcommand((s) => s.setName('leaderboard').setDescription('who swears the most in this server'))
      .addSubcommand((s) => s.setName('global').setDescription('who swears the most across all servers'))
      .addSubcommand((s) => s.setName('topwords').setDescription('someone’s most-sworn words')
        .addUserOption((o) => o.setName('user').setDescription('whose words? (defaults to you)')))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn swear jar tracking on or off (staff)'))
      .addSubcommand((s) => s.setName('alert').setDescription('alert a channel when someone swears (staff)')
        .addStringOption((o) => o.setName('mode').setDescription('on or off').addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' }).setRequired(true))
        .addChannelOption((o) => o.setName('channel').setDescription('channel for the alerts').addChannelTypes(...TEXT)))
      .addSubcommand((s) => s.setName('reset').setDescription('clear a jar — one person, or the whole server (staff)')
        .addUserOption((o) => o.setName('user').setDescription('leave out to clear everyone')))
      .addSubcommandGroup((g) => g.setName('word').setDescription('tracked words (staff)')
        .addSubcommand((s) => s.setName('add').setDescription('track a new word')
          .addStringOption((o) => o.setName('word').setDescription('the word to track').setMaxLength(40).setRequired(true)))
        .addSubcommand((s) => s.setName('remove').setDescription('stop tracking a custom word')
          .addStringOption((o) => o.setName('word').setDescription('the word to remove').setMaxLength(40).setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('see the tracked words (shown privately)')))
      .addSubcommandGroup((g) => g.setName('exempt').setDescription('roles and channels that never feed the jar (staff)')
        .addSubcommand((s) => s.setName('add').setDescription('exempt a role or channel')
          .addRoleOption((o) => o.setName('role').setDescription('the role to exempt'))
          .addChannelOption((o) => o.setName('channel').setDescription('the channel to exempt').addChannelTypes(...TEXT)))
        .addSubcommand((s) => s.setName('remove').setDescription('remove an exemption')
          .addRoleOption((o) => o.setName('role').setDescription('the role to un-exempt'))
          .addChannelOption((o) => o.setName('channel').setDescription('the channel to un-exempt').addChannelTypes(...TEXT)))
        .addSubcommand((s) => s.setName('list').setDescription('see the exemptions'))),
    execute: swearjarExec,
  },
  {
    aliases: ['ptn', 'partners'],
    shortcuts: { partnerlist: 'list' },
    slash: false,
    category: 'community',
    data: new SlashCommandBuilder().setName('partner').setDescription('partnership tracking — partner servers and manager xp/levels')
      .addSubcommand((s) => s.setName('help').setDescription('show the partner help page'))
      .addSubcommand((s) => s.setName('list').setDescription('see the partner servers'))
      .addSubcommand((s) => s.setName('profile').setDescription('a partner manager’s xp, level and servers')
        .addUserOption((o) => o.setName('manager').setDescription('whose profile? (defaults to you)')))
      .addSubcommand((s) => s.setName('leaderboard').setDescription('top partner managers by xp'))
      .addSubcommand((s) => s.setName('add').setDescription('add a partner server (staff)')
        .addStringOption((o) => o.setName('name').setDescription('the partner server’s name').setMaxLength(64).setRequired(true))
        .addUserOption((o) => o.setName('manager').setDescription('the partner manager'))
        .addStringOption((o) => o.setName('invite').setDescription('invite link to the partner server').setMaxLength(200)))
      .addSubcommand((s) => s.setName('remove').setDescription('remove a partner server (staff)')
        .addStringOption((o) => o.setName('name').setDescription('the partner server’s name').setMaxLength(64).setRequired(true)))
      .addSubcommand((s) => s.setName('addxp').setDescription('give a partner manager xp (staff)')
        .addUserOption((o) => o.setName('manager').setDescription('the manager').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('how much xp').setMinValue(1).setMaxValue(100000).setRequired(true)))
      .addSubcommand((s) => s.setName('removexp').setDescription('take xp from a partner manager (staff)')
        .addUserOption((o) => o.setName('manager').setDescription('the manager').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('how much xp').setMinValue(1).setMaxValue(100000).setRequired(true)))
      .addSubcommand((s) => s.setName('setlevel').setDescription('set a partner manager’s level (staff)')
        .addUserOption((o) => o.setName('manager').setDescription('the manager').setRequired(true))
        .addIntegerOption((o) => o.setName('level').setDescription('the level').setMinValue(0).setMaxValue(100).setRequired(true)))
      .addSubcommand((s) => s.setName('setservers').setDescription('set how many partner servers a manager runs (staff)')
        .addUserOption((o) => o.setName('manager').setDescription('the manager').setRequired(true))
        .addIntegerOption((o) => o.setName('count').setDescription('number of servers').setMinValue(0).setMaxValue(100).setRequired(true))),
    execute: partnerExec,
  },
  {
    slash: false,
    category: 'staff',
    data: new SlashCommandBuilder().setName('autopfp').setDescription('auto-post pictures from Pinterest profiles and boards on a timer')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('help').setDescription('show the autopfp help page'))
      .addSubcommand((s) => s.setName('add').setDescription('add a pinterest feed (profile or board)')
        .addStringOption((o) => o.setName('type').setDescription('profile or board').addChoices({ name: 'profile', value: 'user' }, { name: 'board', value: 'board' }).setRequired(true))
        .addStringOption((o) => o.setName('value').setDescription('username, or username/board-name').setMaxLength(100).setRequired(true))
        .addChannelOption((o) => chOpt(o, 'where to post the pictures'))
        .addStringOption((o) => o.setName('interval').setDescription('how often — e.g. 1h, 6h, 1d (min 30m)').setMaxLength(20).setRequired(true)))
      .addSubcommand((s) => s.setName('remove').setDescription('remove a feed')
        .addStringOption((o) => o.setName('id').setDescription('the feed id (see /autopfp list)').setMaxLength(8).setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('see the autopfp feeds'))
      .addSubcommand((s) => s.setName('test').setDescription('post one picture from a feed right now')
        .addStringOption((o) => o.setName('id').setDescription('the feed id (see /autopfp list)').setMaxLength(8).setRequired(true)))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn a feed on or off')
        .addStringOption((o) => o.setName('id').setDescription('the feed id (see /autopfp list)').setMaxLength(8).setRequired(true))),
    execute: autopfpExec,
  },
  {
    slash: false,
    category: 'staff',
    data: new SlashCommandBuilder().setName('autothread').setDescription('auto-create a discussion thread on new messages in a channel')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('help').setDescription('show the autothread help page'))
      .addSubcommand((s) => s.setName('add').setDescription('thread every new message in a channel')
        .addChannelOption((o) => chOpt(o, 'the channel'))
        .addStringOption((o) => o.setName('name').setDescription('thread name — {user} works (defaults to the message)').setMaxLength(100))
        .addStringOption((o) => o.setName('archive').setDescription('when the thread archives').addChoices({ name: '1 hour', value: '1h' }, { name: '24 hours', value: '24h' }, { name: '3 days', value: '3d' }, { name: '7 days', value: '7d' })))
      .addSubcommand((s) => s.setName('remove').setDescription('stop auto-threading a channel')
        .addChannelOption((o) => chOpt(o, 'the channel')))
      .addSubcommand((s) => s.setName('list').setDescription('see the autothread channels'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn autothread on or off')),
    execute: autothreadExec,
  },
  {
    slash: false,
    category: 'staff',
    data: new SlashCommandBuilder().setName('autopurge').setDescription('recurring scheduled batch-delete for a channel')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('help').setDescription('show the autopurge help page'))
      .addSubcommand((s) => s.setName('add').setDescription('schedule a channel to be cleaned on a timer')
        .addChannelOption((o) => chOpt(o, 'the channel to clean'))
        .addStringOption((o) => o.setName('interval').setDescription('how often — e.g. 6h, 12h, 1d (min 1h)').setMaxLength(20).setRequired(true))
        .addStringOption((o) => o.setName('keep').setDescription('keep messages newer than this — e.g. 1d (leave out to delete all)').setMaxLength(20)))
      .addSubcommand((s) => s.setName('remove').setDescription('remove a purge rule')
        .addStringOption((o) => o.setName('id').setDescription('the rule id (see /autopurge list)').setMaxLength(8).setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('see the autopurge rules'))
      .addSubcommand((s) => s.setName('toggle').setDescription('pause or resume a rule')
        .addStringOption((o) => o.setName('id').setDescription('the rule id (see /autopurge list)').setMaxLength(8).setRequired(true)))
      .addSubcommand((s) => s.setName('run').setDescription('run a purge rule right now')
        .addStringOption((o) => o.setName('id').setDescription('the rule id (see /autopurge list)').setMaxLength(8).setRequired(true))),
    execute: autopurgeExec,
  },
];

const events = {
  [Events.ClientReady]: (client) => { comm.register(client); },
  [Events.MessageCreate]: (client, msg) => { comm.onMessage(client, msg); },
};

module.exports = { category: 'community', commands, events };
