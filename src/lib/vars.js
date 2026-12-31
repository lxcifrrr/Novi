/**
 * NOVI variables — {user.mention}, {server}, {count} … and everything else.
 *
 * One canonical resolver + one canonical catalogue. `fill()` is used by
 * autoresponders, welcome/goodbye, saved embeds, custom commands, sticky
 * messages and the script engine's fallback; `VARIABLES` is the single
 * source of truth for `n!variables` (rendered by lib/menu.js).
 *
 *   fill(text, member, extra) — extra is optional and carries context:
 *     { guild, channel, message, ticket, args, spotify }
 *     guild    — fallback guild when member is null (sticky messages)
 *     channel  — the channel the message is about (for {channel.*})
 *     message  — the trigger message (for {message.*} and {arg.*})
 *     ticket   — ticket record-ish object (for {ticket.*})
 *     args     — the words after a custom command, as one string
 *     spotify  — now-playing track data (for {spotify.*}, see below)
 *       extra.spotify: { track, trackId, artists, artistId, album, cover,
 *       url, progressMs, durationMs, device, deviceType, isPlaying }
 *       — see lib/spotifycard.js spData().
 *   A variable whose context is missing resolves to '' — never a crash,
 *   never another server's or ticket's data.
 *
 * Existing behaviour is preserved: the original 9 variables output exactly
 * what they did before, and the script engine's {member.joined} stays ISO
 * (see lib/noviscript.js buildVars, which overrides that one key after
 * delegating here).
 */
const { ordinal } = require('./time');
const db = require('./db');
const econ = require('./econ');
const { fromXp } = require('./levels');
const { prefix } = require('./theme');
const { progressBar, msToTime } = require('./spotify');
const spotifyPlays = require('./spotify-plays');
const icons = require('./icons');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad2 = (n) => String(n).padStart(2, '0');
/** Date -> 'December 05, 2026' (UTC, stain style); '' when the date is missing/invalid */
const fmtDate = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? `${MONTHS[d.getUTCMonth()]} ${pad2(d.getUTCDate())}, ${d.getUTCFullYear()}` : '');
const fmtNum = (n) => Math.floor(Number(n) || 0).toLocaleString('en-US');
const asDate = (v) => {
  if (!v && v !== 0) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** work out who/what this fill is about, from the member and the extra context */
function deriveCtx(member, extra = {}) {
  const user = member?.user ?? member ?? extra.user ?? extra.message?.author ?? null;
  const guild = member?.guild ?? extra.guild ?? extra.message?.guild ?? extra.channel?.guild ?? null;
  const channel = extra.channel ?? extra.message?.channel ?? null;
  const message = extra.message ?? null;
  const ticket = extra.ticket ?? null;
  const words = String(extra.args ?? message?.content ?? '').trim().split(/\s+/).filter(Boolean);
  return { user, guild, channel, message, ticket, words, gid: guild?.id ?? null, userId: user?.id ?? null };
}

/** find a shop item by id or display name (case-insensitive) */
function findItem(gid, name) {
  if (!gid || !name) return null;
  const q = String(name).trim().toLowerCase();
  if (!q) return null;
  const cat = econ.catalog(gid);
  for (const [id, it] of Object.entries(cat)) {
    if (id === q || String(it.name ?? '').toLowerCase() === q) return [id, it];
  }
  return null;
}

/** resolve every literal variable for this context -> { '{key}': value } */
function resolveVars(member, extra = {}) {
  const { user, guild, channel, message, ticket, words, gid, userId } = deriveCtx(member, extra);
  const vars = {};
  const now = new Date();

  // ---------- user / member ----------
  const displayName = member?.displayName ?? user?.displayName ?? user?.username ?? '';
  const joinedAt = asDate(member?.joinedTimestamp ?? member?.joinedAt ?? null);
  const createdAt = asDate(user?.createdAt ?? (user?.createdTimestamp ? new Date(user.createdTimestamp) : null));
  const memberColor = member?.displayHexColor ?? '';
  const topRole = member?.roles?.highest?.name ?? '';
  vars['user.mention'] = userId ? `<@${userId}>` : '';
  vars['user'] = vars['user.mention'];
  vars['user.name'] = user?.username ?? '';
  vars['user.display'] = displayName;
  vars['user.nick'] = member?.nickname ?? displayName;
  vars['user.id'] = userId ? String(userId) : '';
  vars['user.avatar'] = user?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? '';
  vars['user.joined'] = joinedAt ? fmtDate(joinedAt) : '';
  vars['user.created'] = createdAt ? fmtDate(createdAt) : '';
  vars['user.color'] = memberColor;
  vars['user.top'] = topRole;
  vars['user.boostsince'] = member?.premiumSince ? fmtDate(asDate(member.premiumSince)) : 'Not a Booster';
  vars['user.bot'] = String(!!user?.bot);
  vars['member.mention'] = vars['user.mention'];
  vars['member.display'] = displayName;
  vars['member.name'] = displayName;
  vars['member.id'] = vars['user.id'];
  vars['member.avatar'] = vars['user.avatar'];
  vars['member.joined'] = vars['user.joined'];
  vars['member.created'] = vars['user.created'];
  vars['member.color'] = memberColor;
  vars['member.top'] = topRole;

  // ---------- server ----------
  const count = guild?.memberCount ?? 0;
  const boosts = guild?.premiumSubscriptionCount ?? 0;
  const tier = guild?.premiumTier ?? 0;
  const nextTierAt = { 0: 2, 1: 7, 2: 14 }[tier] ?? null;
  const cur = gid ? (econ.cur(gid) ?? {}) : {};
  vars['server'] = guild?.name ?? '';
  vars['server.name'] = vars['server'];
  vars['guild.name'] = vars['server'];
  vars['server.id'] = gid ? String(gid) : '';
  vars['guild.id'] = vars['server.id'];
  vars['guild.owner'] = guild?.ownerId ? `<@${guild.ownerId}>` : '';
  vars['guild.owner.id'] = guild?.ownerId ? String(guild.ownerId) : '';
  vars['guild.count'] = guild ? fmtNum(count) : '';
  vars['guild.count.format'] = vars['guild.count'];
  vars['guild.count.ordinal'] = guild ? ordinal(count) : '';
  vars['count'] = guild ? String(count) : '';
  vars['count.ordinal'] = guild ? ordinal(count) : '';
  vars['guild.memberCount'] = vars['count'];
  vars['guild.created'] = guild?.createdAt ? fmtDate(asDate(guild.createdAt)) : '';
  vars['guild.boosts'] = guild ? String(boosts) : '';
  vars['guild.boosts.format'] = guild ? fmtNum(boosts) : '';
  vars['guild.boosts.ordinal'] = guild ? ordinal(boosts) : '';
  vars['guild.tier'] = guild ? `Level ${tier}` : '';
  vars['server.nextboostlevel'] = nextTierAt == null ? 'Max Level Reached' : `Level ${tier + 1}`;
  vars['server.nextboostlevel.required'] = nextTierAt == null ? 'Max Level Reached' : String(nextTierAt);
  vars['server.nextboostlevel.until'] = nextTierAt == null ? 'Max Level Reached' : `${Math.max(0, nextTierAt - boosts)} more`;
  vars['guild.vanity'] = guild?.vanityURLCode ?? '';
  vars['guild.icon'] = guild?.iconURL?.({ extension: 'png', size: 256 }) ?? '';
  vars['server.icon'] = vars['guild.icon'];
  vars['guild.banner'] = guild?.bannerURL?.({ extension: 'png', size: 1024 }) ?? '';
  vars['guild.splash'] = guild?.splashURL?.({ extension: 'png', size: 1024 }) ?? '';
  vars['server.prefix'] = prefix;
  vars['server.rolecount'] = guild?.roles?.cache ? String(Math.max(0, guild.roles.cache.size - 1)) : '';
  vars['server.channelcount'] = guild?.channels?.cache ? String(guild.channels.cache.size) : '';
  vars['server.currency'] = gid ? (cur.symbol ?? '✦') : '';
  vars['server.currency.name'] = gid ? (cur.name ?? 'stardust') : '';

  // ---------- bot ----------
  const bot = member?.client?.user ?? extra.client?.user ?? null;
  vars['bot.name'] = bot?.username ?? '';
  vars['bot.id'] = bot?.id ? String(bot.id) : '';
  vars['bot.avatar'] = bot?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? '';

  // ---------- channel ----------
  const chCreated = asDate(channel?.createdAt ?? (channel?.createdTimestamp ? new Date(channel.createdTimestamp) : null));
  vars['channel'] = channel?.id ? `<#${channel.id}>` : '';
  vars['channel.mention'] = vars['channel'];
  vars['channel.name'] = channel?.name ?? '';
  vars['channel.id'] = channel?.id ? String(channel.id) : '';
  vars['channel.created'] = chCreated ? fmtDate(chCreated) : '';

  // ---------- date & time (UTC) ----------
  vars['date'] = now.toISOString().slice(0, 10);
  vars['time'] = now.toISOString().slice(11, 16);
  vars['date.now'] = fmtDate(now);
  vars['date.short'] = `${pad2(now.getUTCMonth() + 1)}/${pad2(now.getUTCDate())}/${now.getUTCFullYear()}`;
  vars['date.shorter'] = `${pad2(now.getUTCMonth() + 1)}/${pad2(now.getUTCDate())}/${String(now.getUTCFullYear()).slice(2)}`;
  vars['date.proper'] = `${DAYS[now.getUTCDay()]}, ${fmtDate(now)}`;
  const h12 = now.getUTCHours() % 12 || 12;
  vars['date.time'] = `${pad2(h12)}:${pad2(now.getUTCMinutes())} ${now.getUTCHours() < 12 ? 'AM' : 'PM'}`;
  vars['date.military'] = `${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}`;
  vars['date.timestamp'] = String(Math.floor(now.getTime() / 1000));
  vars['date.utc'] = now.toUTCString();
  vars['date.day'] = pad2(now.getUTCDate());
  vars['date.month'] = MONTHS[now.getUTCMonth()];
  vars['date.year'] = String(now.getUTCFullYear());
  vars['newline'] = '\n';

  // ---------- message / args ----------
  vars['message.id'] = message?.id ? String(message.id) : '';
  vars['message.content'] = message?.content ?? '';
  vars['message.link'] = message?.url ?? '';
  vars['args'] = extra.args != null ? String(extra.args) : '';
  for (let n = 1; n <= 9; n++) {
    vars[`arg.${n}`] = words[n - 1] ?? '';
    vars[`arg.${n}+`] = words.slice(n - 1).join(' ');
  }

  // ---------- economy ----------
  if (gid && userId) {
    const a = econ.acct(gid, userId);
    vars['user.balance'] = econ.plain(gid, a.wallet);
    vars['user.bank'] = econ.plain(gid, a.bank);
    const owned = Object.entries(a.inv ?? {}).filter(([, q]) => q > 0);
    vars['user.inventory'] = owned.length
      ? owned.map(([id, q]) => `${econ.catalog(gid)[id]?.emoji ?? '🛍️'} ${econ.catalog(gid)[id]?.name ?? id} ×${q}`).join('\n')
      : 'nothing yet';
  } else {
    vars['user.balance'] = '';
    vars['user.bank'] = '';
    vars['user.inventory'] = '';
  }

  // ---------- levels ----------
  if (gid && userId) {
    const g = db.guild(gid);
    const xp = g.xp?.[userId]?.xp ?? 0;
    const { level, current, needed } = fromXp(xp);
    vars['levels.rank'] = String(level);
    vars['levels.xp'] = fmtNum(xp);
    vars['levels.next'] = String(Math.max(0, needed - current));
    const rewards = g.levelrewards ?? {};
    const nextLv = Object.keys(rewards).map(Number).filter((lv) => lv > level).sort((a, b) => a - b)[0];
    vars['levels.role'] = nextLv != null ? `<@&${rewards[nextLv]}>` : '';
    const vxp = g.vcxp?.[userId]?.xp ?? 0;
    vars['levels.voice.rank'] = String(fromXp(vxp).level);
    vars['levels.voice.xp'] = fmtNum(vxp);
  } else {
    vars['levels.rank'] = '';
    vars['levels.xp'] = '';
    vars['levels.next'] = '';
    vars['levels.role'] = '';
    vars['levels.voice.rank'] = '';
    vars['levels.voice.xp'] = '';
  }

  // ---------- ticket (only when a ticket context is passed) ----------
  const t = ticket ?? {};
  const caseFromName = (t.name ?? '').match(/ticket-(\d+)/)?.[1];
  const caseNum = t.case ?? (caseFromName ? Number(caseFromName) : null);
  vars['ticket.case'] = caseNum != null ? `#${caseNum}` : '';
  vars['ticket.id'] = t.id ?? t.channelId ?? '';
  vars['ticket.channel'] = t.channelId ? `<#${t.channelId}>` : '';
  vars['ticket.channel.mention'] = vars['ticket.channel'];
  vars['ticket.channel.id'] = t.channelId ? String(t.channelId) : '';
  vars['ticket.status'] = t.status ?? (t.closedAt ? 'closed' : ticket ? 'open' : '');
  vars['ticket.opened.at'] = t.createdAt ? fmtDate(asDate(t.createdAt)) : '';
  vars['ticket.opened.at.raw'] = t.createdAt ? String(Math.floor(new Date(t.createdAt).getTime() / 1000)) : '';
  vars['ticket.closed.at'] = t.closedAt ? fmtDate(asDate(t.closedAt)) : '';
  vars['ticket.author'] = t.ownerId ? `<@${t.ownerId}>` : '';
  vars['ticket.author.mention'] = vars['ticket.author'];
  vars['ticket.author.name'] = t.authorName ?? '';
  vars['ticket.author.id'] = t.ownerId ? String(t.ownerId) : '';
  vars['ticket.author.display'] = t.authorDisplay ?? t.authorName ?? '';
  vars['ticket.claimer'] = t.claimedBy ? `<@${t.claimedBy}>` : '';
  vars['ticket.claimer.mention'] = vars['ticket.claimer'];
  vars['ticket.claimer.name'] = t.claimerName ?? '';
  vars['ticket.claimer.id'] = t.claimedBy ? String(t.claimedBy) : '';
  vars['ticket.closedby'] = t.closedBy ? `<@${t.closedBy}>` : '';
  vars['ticket.closedby.mention'] = vars['ticket.closedby'];
  vars['ticket.closedby.name'] = t.closedByName ?? '';
  vars['ticket.closedby.id'] = t.closedBy ? String(t.closedBy) : '';
  vars['ticket.panel.name'] = t.panelName ?? '';

  // ---------- spotify (only when a now-playing context is passed) ----------
  // extra.spotify: { track, trackId, artists, artistId, album, cover, url,
  //   progressMs, durationMs, device, deviceType, isPlaying } — see lib/spotifycard.js.
  // Without it every key is '' — never a crash, never another user's data.
  // The three play counts are the exception: they are numbers, so they
  // resolve to 0 with no data yet (lib/spotify-plays.js seeds them from
  // the user's Last.fm counts when linked; Spotify's API has none).
  const sp = extra.spotify ?? null;
  const spProg = Number(sp?.progressMs ?? 0) || 0;
  const spDur = Number(sp?.durationMs ?? 0) || 0;
  vars['spotify.track'] = sp?.track ?? '';
  vars['spotify.track.url'] = sp?.url ?? '';
  vars['spotify.url'] = sp?.url ?? '';
  vars['spotify.artist'] = sp?.artists ?? '';
  vars['spotify.album'] = sp?.album ?? '';
  vars['spotify.album.cover'] = sp?.cover ?? '';
  vars['spotify.cover'] = sp?.cover ?? '';
  vars['spotify.progress'] = sp ? `${msToTime(spProg)} / ${msToTime(spDur)}` : '';
  vars['spotify.progress.ms'] = sp ? String(spProg) : '';
  vars['spotify.duration'] = sp ? msToTime(spDur) : '';
  vars['spotify.duration.ms'] = sp ? String(spDur) : '';
  vars['spotify.progressbar'] = sp ? progressBar(spProg, spDur, 12, icons.tag('remote.playhead', '●')) : '';
  vars['spotify.device'] = sp?.device ?? '';
  vars['spotify.device.type'] = sp?.deviceType ?? '';
  vars['spotify.status'] = sp ? (sp.isPlaying ? 'playing' : 'paused') : '';
  vars['spotify.playing'] = sp ? String(!!sp.isPlaying) : '';
  const spPlays = spotifyPlays.get(userId, sp?.trackId ?? '', sp?.artistId ?? '');
  vars['spotify.track.plays'] = String(spPlays.track);
  vars['spotify.artist.plays'] = String(spPlays.artist);
  vars['spotify.scrobbles'] = String(spPlays.total);

  return vars;
}

/** Replace {variables} in text. Param-style variables ({user.item:x}, {arg.1+}) run first. */
function fill(text, member, extra = {}) {
  if (text == null) return '';
  let t = String(text);
  if (!t.includes('{')) return t;
  const { gid, userId, words } = deriveCtx(member, extra);

  // {user.item:<name>} -> '2 × moon cookie' (0 × name when they own none)
  t = t.replace(/\{user\.item\.count:([^}]+)\}/g, (_, name) => {
    const found = findItem(gid, name);
    if (!found || !userId) return '0';
    const q = econ.acct(gid, userId).inv?.[found[0]] ?? 0;
    return String(q);
  });
  t = t.replace(/\{user\.item:([^}]+)\}/g, (_, name) => {
    const found = findItem(gid, name);
    if (!found) return `0 × ${String(name).trim()}`;
    if (!userId) return `0 × ${found[1].name}`;
    const q = econ.acct(gid, userId).inv?.[found[0]] ?? 0;
    return `${q} × ${found[1].name}`;
  });
  // {arg.1+} -> words from N to the end (before plain {arg.N})
  t = t.replace(/\{arg\.([1-9])\+\}/g, (_, n) => words.slice(Number(n) - 1).join(' '));

  const vars = resolveVars(member, extra);
  const keys = Object.keys(vars).sort((a, b) => b.length - a.length); // longest first: {user.mention} before {user}
  for (const k of keys) {
    const token = `{${k}}`;
    if (t.includes(token)) t = t.split(token).join(vars[k]); // split/join: values with $ stay literal
  }
  return t;
}

// ---------- the catalogue: single source of truth for `n!variables` ----------
// group: display group. desc: one plain line. sample: example of what it outputs.
// ctx: null (works everywhere) or a short note about where it works.
const VARIABLE_GROUPS = [
  { id: 'user', label: 'User', blurb: 'The person the message is about' },
  { id: 'member', label: 'Member', blurb: 'Same person, member-style names' },
  { id: 'server', label: 'Server', blurb: 'This server and its stats' },
  { id: 'bot', label: 'Bot', blurb: 'NOVI herself' },
  { id: 'channel', label: 'Channel', blurb: 'The channel the message is in' },
  { id: 'date', label: 'Date & Time', blurb: 'Right now, in a few formats' },
  { id: 'message', label: 'Message', blurb: 'The message that triggered this' },
  { id: 'economy', label: 'Economy', blurb: 'Stardust, bank and shop items' },
  { id: 'levels', label: 'Levels', blurb: 'Their text and voice levels' },
  { id: 'ticket', label: 'Ticket', blurb: 'The ticket this message belongs to' },
  { id: 'lastfm', label: 'Last.fm', blurb: 'Now playing — fm scripts only' },
  { id: 'spotify', label: 'Spotify', blurb: 'Now playing — spotify scripts only' },
  { id: 'script', label: 'Script', blurb: 'Only inside {scripts}' },
];

const VARIABLES = [
  // User
  { group: 'user', name: '{user.mention}', desc: 'Mentions the user', sample: '@kian' },
  { group: 'user', name: '{user}', desc: 'Same as {user.mention}', sample: '@kian' },
  { group: 'user', name: '{user.name}', desc: 'Their username', sample: 'kian' },
  { group: 'user', name: '{user.display}', desc: 'Display name, or nickname if set', sample: 'Kian' },
  { group: 'user', name: '{user.nick}', desc: 'Their server nickname', sample: 'Kian' },
  { group: 'user', name: '{user.id}', desc: 'Their user ID', sample: '123456789012345678' },
  { group: 'user', name: '{user.avatar}', desc: 'Link to their avatar image', sample: 'https://cdn.discordapp.com/avatars/…' },
  { group: 'user', name: '{user.joined}', desc: 'Date they joined this server', sample: 'December 01, 2026' },
  { group: 'user', name: '{user.created}', desc: 'Date their account was created', sample: 'March 14, 2021' },
  { group: 'user', name: '{user.color}', desc: 'Hex colour of their highest role', sample: '#9b7bff' },
  { group: 'user', name: '{user.top}', desc: 'Name of their highest role', sample: 'Moderator' },
  { group: 'user', name: '{user.boostsince}', desc: 'When they started boosting (or “Not a Booster”)', sample: 'November 20, 2026' },
  { group: 'user', name: '{user.bot}', desc: 'Whether the user is a bot', sample: 'false' },
  // Member
  { group: 'member', name: '{member.mention}', desc: 'Mentions the member', sample: '@kian' },
  { group: 'member', name: '{member.display}', desc: 'Display name, or nickname if set', sample: 'Kian' },
  { group: 'member', name: '{member.name}', desc: 'Their display name', sample: 'Kian' },
  { group: 'member', name: '{member.id}', desc: 'Their user ID', sample: '123456789012345678' },
  { group: 'member', name: '{member.avatar}', desc: 'Link to their avatar image', sample: 'https://cdn.discordapp.com/avatars/…' },
  { group: 'member', name: '{member.joined}', desc: 'Date they joined this server (ISO date in scripts)', sample: 'December 01, 2026' },
  { group: 'member', name: '{member.created}', desc: 'Date their account was created', sample: 'March 14, 2021' },
  { group: 'member', name: '{member.color}', desc: 'Hex colour of their highest role', sample: '#9b7bff' },
  { group: 'member', name: '{member.top}', desc: 'Name of their highest role', sample: 'Moderator' },
  // Server
  { group: 'server', name: '{server}', desc: 'This server’s name', sample: 'Cozy Corner' },
  { group: 'server', name: '{server.name}', desc: 'Same as {server}', sample: 'Cozy Corner' },
  { group: 'server', name: '{guild.name}', desc: 'Same as {server}', sample: 'Cozy Corner' },
  { group: 'server', name: '{server.id}', desc: 'This server’s ID', sample: '123456789012345678' },
  { group: 'server', name: '{guild.id}', desc: 'Same as {server.id}', sample: '123456789012345678' },
  { group: 'server', name: '{guild.owner}', desc: 'Mentions the server owner', sample: '@kian' },
  { group: 'server', name: '{guild.owner.id}', desc: 'The server owner’s user ID', sample: '123456789012345678' },
  { group: 'server', name: '{guild.count}', desc: 'Member count, with commas', sample: '1,234' },
  { group: 'server', name: '{guild.count.format}', desc: 'Same as {guild.count}', sample: '1,234' },
  { group: 'server', name: '{guild.count.ordinal}', desc: 'Member count as 1st, 2nd, 3rd…', sample: '1234th' },
  { group: 'server', name: '{count}', desc: 'Member count, plain number', sample: '1234' },
  { group: 'server', name: '{count.ordinal}', desc: 'Member count as 1st, 2nd, 3rd…', sample: '1234th' },
  { group: 'server', name: '{guild.memberCount}', desc: 'Same as {count}', sample: '1234' },
  { group: 'server', name: '{guild.created}', desc: 'When this server was created', sample: 'January 05, 2020' },
  { group: 'server', name: '{guild.boosts}', desc: 'How many boosts this server has', sample: '7' },
  { group: 'server', name: '{guild.boosts.format}', desc: 'Boosts, with commas', sample: '7' },
  { group: 'server', name: '{guild.boosts.ordinal}', desc: 'Boosts as 1st, 2nd, 3rd…', sample: '7th' },
  { group: 'server', name: '{guild.tier}', desc: 'Boost level', sample: 'Level 2' },
  { group: 'server', name: '{server.nextboostlevel}', desc: 'The next boost level', sample: 'Level 3' },
  { group: 'server', name: '{server.nextboostlevel.required}', desc: 'Total boosts the next level needs', sample: '14' },
  { group: 'server', name: '{server.nextboostlevel.until}', desc: 'Boosts still needed for the next level', sample: '7 more' },
  { group: 'server', name: '{guild.vanity}', desc: 'Vanity URL code, if the server has one', sample: 'cozy' },
  { group: 'server', name: '{guild.icon}', desc: 'Link to the server icon', sample: 'https://cdn.discordapp.com/icons/…' },
  { group: 'server', name: '{server.icon}', desc: 'Same as {guild.icon}', sample: 'https://cdn.discordapp.com/icons/…' },
  { group: 'server', name: '{guild.banner}', desc: 'Link to the server banner', sample: 'https://cdn.discordapp.com/banners/…' },
  { group: 'server', name: '{guild.splash}', desc: 'Link to the invite splash image', sample: 'https://cdn.discordapp.com/splashes/…' },
  { group: 'server', name: '{server.prefix}', desc: 'NOVI’s prefix in this server', sample: 'n!' },
  { group: 'server', name: '{server.rolecount}', desc: 'How many roles this server has', sample: '24' },
  { group: 'server', name: '{server.channelcount}', desc: 'How many channels this server has', sample: '18' },
  // Bot
  { group: 'bot', name: '{bot.name}', desc: 'NOVI’s username', sample: 'Novi' },
  { group: 'bot', name: '{bot.id}', desc: 'NOVI’s user ID', sample: '123456789012345678' },
  { group: 'bot', name: '{bot.avatar}', desc: 'Link to NOVI’s avatar image', sample: 'https://cdn.discordapp.com/avatars/…' },
  // Channel
  { group: 'channel', name: '{channel}', desc: 'Mentions the channel', sample: '#general' },
  { group: 'channel', name: '{channel.mention}', desc: 'Same as {channel}', sample: '#general' },
  { group: 'channel', name: '{channel.name}', desc: 'The channel’s name', sample: 'general' },
  { group: 'channel', name: '{channel.id}', desc: 'The channel’s ID', sample: '123456789012345678' },
  { group: 'channel', name: '{channel.created}', desc: 'When the channel was created', sample: 'February 02, 2021' },
  // Date & Time
  { group: 'date', name: '{date}', desc: 'Today’s date (year-month-day)', sample: '2026-12-05' },
  { group: 'date', name: '{time}', desc: 'Current time, 24-hour UTC', sample: '04:23' },
  { group: 'date', name: '{date.now}', desc: 'Today’s date, long form', sample: 'December 05, 2026' },
  { group: 'date', name: '{date.short}', desc: 'Today’s date, short form', sample: '12/05/2026' },
  { group: 'date', name: '{date.shorter}', desc: 'Today’s date, shortest form', sample: '12/05/26' },
  { group: 'date', name: '{date.proper}', desc: 'Today’s date with the weekday', sample: 'Saturday, December 05, 2026' },
  { group: 'date', name: '{date.time}', desc: 'Current time, 12-hour', sample: '04:23 AM' },
  { group: 'date', name: '{date.military}', desc: 'Current time, 24-hour', sample: '04:23' },
  { group: 'date', name: '{date.timestamp}', desc: 'Unix timestamp (seconds)', sample: '1796436180' },
  { group: 'date', name: '{date.utc}', desc: 'Current date and time, UTC', sample: 'Sat, 05 Dec 2026 04:23:00 GMT' },
  { group: 'date', name: '{date.day}', desc: 'Day of the month', sample: '05' },
  { group: 'date', name: '{date.month}', desc: 'Month name', sample: 'December' },
  { group: 'date', name: '{date.year}', desc: 'Year', sample: '2026' },
  { group: 'date', name: '{newline}', desc: 'A line break', sample: '(new line)' },
  // Message
  { group: 'message', name: '{message.id}', desc: 'The trigger message’s ID', sample: '123456789012345678', ctx: 'autoresponders & custom commands' },
  { group: 'message', name: '{message.content}', desc: 'The trigger message’s text', sample: 'hello there' , ctx: 'autoresponders & custom commands' },
  { group: 'message', name: '{message.link}', desc: 'Link to the trigger message', sample: 'https://discord.com/channels/…', ctx: 'autoresponders & custom commands' },
  { group: 'message', name: '{arg.1}', desc: 'First word of the message', sample: 'hello', ctx: 'autoresponders & custom commands' },
  { group: 'message', name: '{arg.2}', desc: 'Second word of the message', sample: 'world', ctx: 'autoresponders & custom commands' },
  { group: 'message', name: '{arg.1+}', desc: 'From the first word to the end', sample: 'hello world', ctx: 'autoresponders & custom commands' },
  { group: 'message', name: '{args}', desc: 'All the words after a custom command', sample: 'hello world', ctx: 'custom commands only' },
  // Economy
  { group: 'economy', name: '{user.balance}', desc: 'Stardust in their wallet', sample: '✦ 21,983' },
  { group: 'economy', name: '{user.bank}', desc: 'Stardust in their bank', sample: '✦ 5,000' },
  { group: 'economy', name: '{user.item:<name>}', desc: 'How many of a shop item they own', sample: '2 × Moon Cookie' },
  { group: 'economy', name: '{user.item.count:<name>}', desc: 'Just the number of that item owned', sample: '2' },
  { group: 'economy', name: '{user.inventory}', desc: 'Everything they own, one per line', sample: '🍪 Moon Cookie ×2' },
  { group: 'economy', name: '{server.currency}', desc: 'This server’s currency symbol', sample: '✦' },
  { group: 'economy', name: '{server.currency.name}', desc: 'This server’s currency name', sample: 'stardust' },
  // Levels
  { group: 'levels', name: '{levels.rank}', desc: 'Their text level', sample: '12' },
  { group: 'levels', name: '{levels.xp}', desc: 'Their total XP', sample: '3,420' },
  { group: 'levels', name: '{levels.next}', desc: 'XP needed for the next level', sample: '180' },
  { group: 'levels', name: '{levels.role}', desc: 'Next level-reward role, if any', sample: '@Level 15' },
  { group: 'levels', name: '{levels.voice.rank}', desc: 'Their voice level', sample: '8' },
  { group: 'levels', name: '{levels.voice.xp}', desc: 'Their total voice XP', sample: '1,150' },
  // Ticket
  { group: 'ticket', name: '{ticket.case}', desc: 'Case number of the ticket', sample: '#3', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.id}', desc: 'Ticket ID (the channel ID)', sample: '123456789012345678', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.channel}', desc: 'Mentions the ticket channel', sample: '#ticket-0003', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.channel.mention}', desc: 'Same as {ticket.channel}', sample: '#ticket-0003', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.channel.id}', desc: 'The ticket channel’s ID', sample: '123456789012345678', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.status}', desc: 'Whether the ticket is open or closed', sample: 'open', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.opened.at}', desc: 'When the ticket was opened', sample: 'December 05, 2026', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.opened.at.raw}', desc: 'When it was opened, as a unix timestamp', sample: '1796436180', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.closed.at}', desc: 'When the ticket was closed (empty while open)', sample: 'December 06, 2026', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.author}', desc: 'Mentions who opened the ticket', sample: '@kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.author.mention}', desc: 'Same as {ticket.author}', sample: '@kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.author.name}', desc: 'Username of who opened it', sample: 'kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.author.id}', desc: 'User ID of who opened it', sample: '123456789012345678', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.author.display}', desc: 'Display name of who opened it', sample: 'Kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.claimer}', desc: 'Mentions who claimed the ticket', sample: '@kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.claimer.mention}', desc: 'Same as {ticket.claimer}', sample: '@kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.claimer.name}', desc: 'Username of who claimed it', sample: 'kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.claimer.id}', desc: 'User ID of who claimed it', sample: '123456789012345678', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.closedby}', desc: 'Mentions who closed the ticket', sample: '@kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.closedby.mention}', desc: 'Same as {ticket.closedby}', sample: '@kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.closedby.name}', desc: 'Username of who closed it', sample: 'kian', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.closedby.id}', desc: 'User ID of who closed it', sample: '123456789012345678', ctx: 'ticket messages only' },
  { group: 'ticket', name: '{ticket.panel.name}', desc: 'Name of the panel the ticket came from', sample: 'support', ctx: 'ticket messages only' },
  // Last.fm — resolved by the fm script engine (lib/fmscript.js), listed here so the list is complete
  { group: 'lastfm', name: '{lastfm.track}', desc: 'Current (or last played) track', sample: 'Midnight City', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.track.url}', desc: 'Link to the track page', sample: 'https://www.last.fm/music/…', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.track.plays}', desc: 'How many times they’ve played this track', sample: '42', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.artist}', desc: 'The artist', sample: 'M83', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.artist.url}', desc: 'Link to the artist page', sample: 'https://www.last.fm/music/…', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.artist.plays}', desc: 'How many times they’ve played this artist', sample: '128', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.album}', desc: 'The album', sample: 'Hurry Up, We’re Dreaming', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.album.cover}', desc: 'Link to the album cover', sample: 'https://example.com/cover.png', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.album.plays}', desc: 'How many times they’ve played this album', sample: '88', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.cover}', desc: 'Same as {lastfm.album.cover}', sample: 'https://example.com/cover.png', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.username}', desc: 'Their Last.fm username', sample: 'kian', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.user.url}', desc: 'Link to their Last.fm profile', sample: 'https://www.last.fm/user/…', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.avatar}', desc: 'Link to their Last.fm avatar', sample: 'https://example.com/a.png', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.scrobbles}', desc: 'Their total scrobbles', sample: '12,345', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.status}', desc: '“now playing” or “last played”', sample: 'now playing', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.loved}', desc: 'Whether they loved this track', sample: '♥', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.time}', desc: 'When it was played', sample: 'now', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.previous.track}', desc: 'The track before this one', sample: 'Airbag', ctx: 'fm scripts only' },
  { group: 'lastfm', name: '{lastfm.previous.artist}', desc: 'The artist of the previous track', sample: 'Radiohead', ctx: 'fm scripts only' },
  // Spotify — resolved by the spotify card engine (lib/spotifycard.js), listed here so the list is complete
  { group: 'spotify', name: '{spotify.track}', desc: 'The track playing now', sample: 'Midnight City', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.track.url}', desc: 'Link to the track on Spotify', sample: 'https://open.spotify.com/track/…', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.url}', desc: 'Same as {spotify.track.url}', sample: 'https://open.spotify.com/track/…', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.artist}', desc: 'The artist(s)', sample: 'M83', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.album}', desc: 'The album', sample: 'Hurry Up, We’re Dreaming', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.album.cover}', desc: 'Link to the album cover', sample: 'https://example.com/cover.png', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.cover}', desc: 'Same as {spotify.album.cover}', sample: 'https://example.com/cover.png', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.progressbar}', desc: 'Progress bar with the pulsing playhead', sample: '━━━●────────', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.progress}', desc: 'Position / length as text', sample: '1:23 / 3:45', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.progress.ms}', desc: 'Position in milliseconds', sample: '83000', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.duration}', desc: 'Track length', sample: '3:45', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.duration.ms}', desc: 'Track length in milliseconds', sample: '225000', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.device}', desc: 'The device it is playing on', sample: 'My Phone', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.device.type}', desc: 'What kind of device that is', sample: 'Smartphone', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.status}', desc: '“playing” or “paused”', sample: 'playing', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.playing}', desc: 'Whether it is playing (true/false)', sample: 'true', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.track.plays}', desc: 'Your play count for this track (Last.fm when linked, else NOVI-counted)', sample: '128', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.artist.plays}', desc: 'Your play count for this artist (Last.fm when linked, else NOVI-counted)', sample: '342', ctx: 'spotify scripts only' },
  { group: 'spotify', name: '{spotify.scrobbles}', desc: 'Your total plays (Last.fm scrobbles when linked, else NOVI-counted)', sample: '48210', ctx: 'spotify scripts only' },
  // Script — only inside {scripts}
  { group: 'script', name: '{selected}', desc: 'The value just picked in a {select:}', sample: 'option one', ctx: 'scripts only' },
  { group: 'script', name: '{selected.label}', desc: 'The label just picked in a {select:}', sample: 'Option One', ctx: 'scripts only' },
];

module.exports = { fill, resolveVars, VARIABLES, VARIABLE_GROUPS };
