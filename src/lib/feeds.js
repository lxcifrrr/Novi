/**
 * Creator feeds + link reposter — shared logic (Batch 2).
 *
 * Feeds: staff track creators on YouTube, Twitch, Kick, TikTok, Instagram,
 * X, Subreddit, SoundCloud and Pinterest. A sweep runs every 10 minutes
 * (see register) and posts new items to the channel each feed was added to.
 * Only keyless / free public endpoints are used — no API keys, no logins:
 *
 *   youtube    RSS  https://www.youtube.com/feeds/videos.xml?channel_id=UC…
 *              (@handles are resolved to a channel id from the public
 *              channel page first; if that page won't give it up, add by UC id)
 *   kick       GET https://kick.com/api/v2/channels/<slug> (public, no auth;
 *              Cloudflare sometimes 403s plain fetch — fails are counted and
 *              the feed auto-pauses after 5 straight failures)
 *   tiktok     GET https://www.tikwm.com/api/user/posts?unique_id=<name>&count=5
 *              (same free tikwm service /repost already uses — no key)
 *   subreddit  RSS  https://www.reddit.com/r/<sub>/new/.rss
 *   soundcloud RSS  https://feeds.soundcloud.com/users/soundcloud:users:<id>/sounds.rss
 *              (needs the numeric user id, or a feed URL pasted directly;
 *              a profile URL is resolved best-effort from the public page,
 *              usernames can't be resolved without a SoundCloud client id)
 *   pinterest  RSS  https://www.pinterest.com/<user>/feed.rss
 *              (or one board: https://www.pinterest.com/<user>/<board>.rss)
 *   twitch     SKIPPED — Twitch Helix needs an OAuth client id + secret;
 *              there is no keyless feed or public timeline. Nothing is faked.
 *   instagram  SKIPPED — no public RSS and no keyless API; login required.
 *   x          SKIPPED — no keyless user timeline (no RSS; fxtwitter only
 *              reads single tweets, which is why the reposter below can
 *              still repost individual X links, but can't watch a timeline).
 *
 * Reposter: when someone posts a TikTok / X / Instagram / YouTube link and
 * the auto-reposter is on, NOVI reposts it as a card with the video, caption
 * and a watch link (same resolvers as /repost). Settings per guild:
 * delete the original after reposting, suppress Discord's own preview on the
 * original, embed off (= video alone, no caption card). Instagram and
 * YouTube videos need a cobalt downloader (COBALT_API_URL) which isn't set
 * up here, so those two fall back to a fixer link (Instagram) or are left
 * alone (YouTube, whose own Discord preview already works) — never faked.
 *
 * Storage (lazy, under the guild's config — no db.js changes needed):
 *   guild.feeds    = { feeds: [ { id, platform, creator, label, channelId,
 *                     roleId, message, lastId, lastAt, fails, paused,
 *                     createdBy, createdAt } ] }
 *   guild.reposter = { enabled, deleteOriginal, suppressEmbed, embedOff }
 *
 * Wiring: none needed in index.js — the loader auto-registers this module's
 * events (see src/commands/feeds.js). register(client) arms the sweep; it is
 * idempotent, so calling it again (e.g. after a reload) is safe.
 */
const crypto = require('crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags } = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const { colors } = require('./theme');
const { isModuleOn } = require('./modules');
const { clean } = require('./text');
const repostkit = require('./repostkit');

const SWEEP_MS = 10 * 60_000; // feed sweep interval
const MAX_FEEDS = 20;         // feeds per server
const MAX_FAILS = 5;          // consecutive failed checks before a feed auto-pauses
const FETCH_TIMEOUT_MS = 12_000;
const UA = 'Mozilla/5.0 (compatible; NOVI-bot; +https://discord.com)';

// ------------------------------------------------------------------ platforms
const PLATFORMS = [
  { id: 'youtube', name: 'YouTube', emoji: '▶️', color: 0xff0000, kind: 'rss' },
  { id: 'twitch', name: 'Twitch', emoji: '💜', color: 0x9146ff, kind: 'none', supported: false,
    reason: 'Twitch needs an OAuth client id + secret — there is no keyless feed, so Twitch feeds are skipped.' },
  { id: 'kick', name: 'Kick', emoji: '🟢', color: 0x53fc18, kind: 'kick' },
  { id: 'tiktok', name: 'TikTok', emoji: '🎵', color: 0xfe2c55, kind: 'tiktok' },
  { id: 'instagram', name: 'Instagram', emoji: '📸', color: 0xe1306c, kind: 'none', supported: false,
    reason: 'Instagram has no public RSS and no keyless API — login required, so Instagram feeds are skipped.' },
  { id: 'x', name: 'X', emoji: '🐦', color: 0x1d9bf0, kind: 'none', supported: false,
    reason: 'X has no keyless user timeline (no RSS; fxtwitter only reads single tweets), so X feeds are skipped.' },
  { id: 'subreddit', name: 'Subreddit', emoji: '👽', color: 0xff4500, kind: 'rss' },
  { id: 'soundcloud', name: 'SoundCloud', emoji: '🎧', color: 0xff5500, kind: 'rss', partial: true,
    note: 'needs the numeric user id or a feed URL — a username alone can\'t be resolved without a SoundCloud client id.' },
  { id: 'pinterest', name: 'Pinterest', emoji: '📌', color: 0xe60023, kind: 'rss' },
];
const PLATFORM = new Map(PLATFORMS.map((p) => [p.id, p]));
const platformChoices = PLATFORMS.map((p) => ({ name: p.supported === false ? `${p.name} (not available)` : p.name, value: p.id }));

// --------------------------------------------------------------------- config
function feedsCfg(guildId) {
  const g = db.guild(guildId);
  g.feeds ??= { feeds: [] };
  g.feeds.feeds ??= [];
  return g.feeds;
}

function reposterCfg(guildId) {
  const g = db.guild(guildId);
  g.reposter ??= { enabled: false, deleteOriginal: false, suppressEmbed: true, embedOff: false };
  return g.reposter;
}

// --------------------------------------------------------------- http helpers
async function fetchText(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'user-agent': UA, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
  }).catch(() => { throw new Error('could not reach the feed'); });
  if (!res.ok) throw new Error(`the feed answered ${res.status}`);
  const text = await res.text().catch(() => { throw new Error('could not read the feed'); });
  if (text.length > 2_000_000) throw new Error('the feed is too big to read');
  return text;
}

async function fetchJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'user-agent': UA, accept: 'application/json' },
  }).catch(() => { throw new Error('could not reach the feed'); });
  if (!res.ok) throw new Error(`the feed answered ${res.status}`);
  return res.json().catch(() => { throw new Error('the feed answered with unreadable JSON'); });
}

// ------------------------------------------------------------------ rss parse
const decodeEntities = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));

function tagText(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decodeEntities(m[1]).trim() : null;
}
function attrUrl(block, tag, attr = 'url') {
  const m = block.match(new RegExp(`<${tag}[^>]*\\s${attr}="([^"]+)"`, 'i'));
  return m ? decodeEntities(m[1]) : null;
}

/** tiny RSS 2.0 / Atom parser — no dependencies. Returns newest-first items. */
function parseFeed(xml) {
  const blocks = [...String(xml).matchAll(/<(?:item|entry)>([\s\S]*?)<\/(?:item|entry)>/gi)].map((m) => m[1]);
  const items = blocks.map((b) => {
    const linkHref = (b.match(/<link[^>]*\shref="([^"]+)"/i) ?? [])[1];
    const desc = tagText(b, 'description') ?? tagText(b, 'summary') ?? '';
    const imgInDesc = (desc.match(/<img[^>]*\ssrc="([^"]+)"/i) ?? [])[1];
    const pub = tagText(b, 'pubDate') ?? tagText(b, 'published') ?? tagText(b, 'updated') ?? tagText(b, 'dc:date');
    const when = pub ? Date.parse(pub) : NaN;
    return {
      id: tagText(b, 'guid') ?? tagText(b, 'yt:videoId') ?? tagText(b, 'id') ?? tagText(b, 'link') ?? linkHref ?? null,
      title: (tagText(b, 'title') ?? '').replace(/<[^>]+>/g, '').trim() || 'new post',
      url: linkHref ?? tagText(b, 'link') ?? null,
      publishedAt: Number.isFinite(when) ? when : 0,
      thumb: attrUrl(b, 'media:thumbnail') ?? attrUrl(b, 'media:content') ?? attrUrl(b, 'enclosure') ?? imgInDesc ?? null,
    };
  }).filter((x) => x.id && x.url);
  items.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
  return items;
}

// ------------------------------------------------------- creator resolution
/** pure normalisation for lookups (no network): platform + creator -> dedupe key */
function normalizeKey(platformId, raw) {
  const s = String(raw ?? '').trim();
  if (platformId === 'youtube') {
    const uc = s.match(/(UC[0-9A-Za-z_-]{22})/)?.[1];
    if (uc) return uc;
    return s.replace(/^https?:\/\/(?:www\.)?youtube\.com\/@?/i, '').replace(/^@/, '').split(/[/?#]/)[0].toLowerCase();
  }
  if (platformId === 'kick') return s.replace(/^https?:\/\/(?:www\.)?kick\.com\//i, '').split(/[/?#]/)[0].toLowerCase();
  if (platformId === 'tiktok') return s.replace(/^https?:\/\/(?:www\.|m\.)?tiktok\.com\/@/i, '').replace(/^@/, '').split(/[/?#]/)[0].toLowerCase();
  if (platformId === 'subreddit') return s.replace(/^https?:\/\/(?:www\.|old\.)?reddit\.com\/r\//i, '').replace(/^r\//i, '').split(/[/?#]/)[0].toLowerCase();
  if (platformId === 'soundcloud') {
    if (/^\d+$/.test(s)) return s;
    const feedId = s.match(/soundcloud:users:(\d+)/)?.[1];
    if (feedId) return feedId;
    return s.replace(/^https?:\/\/(?:www\.)?soundcloud\.com\//i, '').split(/[/?#]/)[0].toLowerCase();
  }
  if (platformId === 'pinterest') {
    return s.replace(/^https?:\/\/(?:www\.|[a-z]+\.)?pinterest\.[a-z.]+\//i, '').replace(/\.rss$/i, '').replace(/\/feed$/i, '').replace(/\/$/, '').toLowerCase();
  }
  return s.toLowerCase();
}

function feedUrlFor(platformId, creator) {
  switch (platformId) {
    case 'youtube': return `https://www.youtube.com/feeds/videos.xml?channel_id=${creator}`;
    case 'subreddit': return `https://www.reddit.com/r/${creator}/new/.rss`;
    case 'soundcloud': return /^\d+$/.test(creator)
      ? `https://feeds.soundcloud.com/users/soundcloud:users:${creator}/sounds.rss`
      : `https://feeds.soundcloud.com/users/soundcloud:users:${creator}/sounds.rss`;
    case 'pinterest': return creator.includes('/')
      ? `https://www.pinterest.com/${creator}.rss`
      : `https://www.pinterest.com/${creator}/feed.rss`;
    default: return null;
  }
}

/**
 * Turn what staff typed into a stored creator identity.
 * May fetch a public page to resolve a YouTube @handle or a SoundCloud
 * profile URL. Throws a staff-readable Error when it can't be resolved.
 * Returns { creator, label, feedUrl } (feedUrl null for API platforms).
 */
async function resolveCreator(platformId, raw) {
  const p = PLATFORM.get(platformId);
  if (!p) throw new Error(`i don't know the platform \`${platformId}\` — pick one of: ${PLATFORMS.map((x) => x.id).join(', ')}`);
  if (p.supported === false) throw new Error(p.reason);
  const s = String(raw ?? '').trim();
  if (!s) throw new Error('give me a creator — a handle, a channel link, or an id.');

  if (platformId === 'youtube') {
    const uc = s.match(/(UC[0-9A-Za-z_-]{22})/)?.[1];
    if (uc) return { creator: uc, label: uc, feedUrl: feedUrlFor('youtube', uc) };
    const handle = s.replace(/^https?:\/\/(?:www\.)?youtube\.com\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
    if (!/^[\w.-]{2,}$/.test(handle)) throw new Error('that doesn\'t look like a YouTube channel — use the channel ID (starts with UC) or a link like youtube.com/@name');
    // best-effort @handle -> channel id from the public channel page
    try {
      const html = await fetchText(`https://www.youtube.com/@${handle}`);
      const id = html.match(/"channelId":"(UC[0-9A-Za-z_-]{22})"/)?.[1]
        ?? html.match(/\/channel\/(UC[0-9A-Za-z_-]{22})/)?.[1]
        ?? html.match(/"externalId":"(UC[0-9A-Za-z_-]{22})"/)?.[1];
      if (id) return { creator: id, label: `@${handle}`, feedUrl: feedUrlFor('youtube', id) };
    } catch { /* fall through to the helpful error below */ }
    throw new Error(`i couldn't resolve @${handle} to a channel — YouTube wouldn't give me its id. Add it by channel ID instead (open the channel, copy the UC… id from its link).`);
  }

  if (platformId === 'soundcloud') {
    if (/^\d+$/.test(s)) return { creator: s, label: s, feedUrl: feedUrlFor('soundcloud', s) };
    const feedMatch = s.match(/feeds\.soundcloud\.com\/users\/soundcloud:users:(\d+)/i);
    if (feedMatch) return { creator: feedMatch[1], label: feedMatch[1], feedUrl: feedUrlFor('soundcloud', feedMatch[1]) };
    const user = s.replace(/^https?:\/\/(?:www\.)?soundcloud\.com\//i, '').split(/[/?#]/)[0];
    // best-effort: the public profile page embeds its numeric user id
    try {
      const html = await fetchText(`https://soundcloud.com/${user}`);
      const id = html.match(/soundcloud:users:(\d+)/)?.[1] ?? html.match(/"id":(\d{5,}),"kind":"user"/)?.[1];
      if (id) return { creator: id, label: user, feedUrl: feedUrlFor('soundcloud', id) };
    } catch { /* fall through */ }
    throw new Error('i couldn\'t turn that SoundCloud profile into a feed — give me the numeric user id, or paste the feed URL from Settings → Content (it starts with feeds.soundcloud.com).');
  }

  if (platformId === 'pinterest') {
    const creator = normalizeKey('pinterest', s);
    if (!/^[\w.-]+(\/[\w.-]+)?$/.test(creator)) throw new Error('give me a Pinterest username, or username/board for one board.');
    return { creator, label: creator, feedUrl: feedUrlFor('pinterest', creator) };
  }

  const creator = normalizeKey(platformId, s);
  if (!creator || !/^[\w.-]+$/.test(creator)) throw new Error(`that doesn't look like a ${p.name} name — use the plain handle/username.`);
  return { creator, label: creator, feedUrl: feedUrlFor(platformId, creator) };
}

// ------------------------------------------------------------------ checking
/** fetch the newest items for one feed. Returns { items, live } (live only for Kick). */
async function checkFeed(feed) {
  const p = PLATFORM.get(feed.platform);
  if (!p || p.supported === false) throw new Error(p?.reason ?? 'unknown platform');

  if (p.kind === 'rss') {
    const xml = await fetchText(feed.feedUrl ?? feedUrlFor(feed.platform, feed.creator));
    return { items: parseFeed(xml).slice(0, 5), live: false };
  }

  if (p.kind === 'tiktok') {
    const r = await fetchJson(`https://www.tikwm.com/api/user/posts?unique_id=${encodeURIComponent(feed.creator)}&count=5`);
    if (r.code !== 0 || !r.data) throw new Error(r.msg || 'TikTok did not answer');
    const videos = Array.isArray(r.data.videos) ? r.data.videos : Array.isArray(r.data) ? r.data : [];
    return {
      items: videos.map((v) => ({
        id: String(v.video_id ?? v.id ?? ''),
        title: (v.title ?? v.desc ?? '').trim() || 'new TikTok',
        url: `https://www.tiktok.com/@${feed.creator}/video/${v.video_id ?? v.id}`,
        publishedAt: (v.create_time ?? 0) * 1000,
        thumb: v.cover ?? v.origin_cover ?? null,
      })).filter((x) => x.id),
      live: false,
    };
  }

  if (p.kind === 'kick') {
    const r = await fetchJson(`https://kick.com/api/v2/channels/${encodeURIComponent(feed.creator)}`);
    const data = r.data ?? r;
    const live = data.livestream ?? null;
    if (!live) return { items: [], live: false };
    return {
      items: [{
        id: `live-${live.id ?? live.slug ?? live.created_at}`,
        title: live.session_title ?? `${feed.label} is live`,
        url: `https://kick.com/${feed.creator}`,
        publishedAt: live.created_at ? Date.parse(live.created_at) : Date.now(),
        thumb: live.thumbnail?.url ?? live.thumbnail ?? null,
        viewers: live.viewer_count ?? live.viewers,
        category: live.categories?.[0]?.name ?? live.category?.name ?? null,
      }],
      live: true,
    };
  }

  throw new Error(`no keyless check for ${p.name}`);
}

// ------------------------------------------------------------------- posting
const DEFAULT_MESSAGES = {
  youtube: '✦ {creator} just uploaded a new video!',
  kick: '✦ {creator} is live on Kick!',
  tiktok: '✦ {creator} just posted on TikTok!',
  subreddit: '✦ new post in r/{creator}!',
  soundcloud: '✦ {creator} just dropped a new track!',
  pinterest: '✦ {creator} just pinned something new!',
};

function renderMessage(feed, item) {
  const template = feed.message ?? DEFAULT_MESSAGES[feed.platform] ?? '✦ {creator} just posted something new!';
  return template
    .replaceAll('{creator}', feed.label)
    .replaceAll('{title}', item.title)
    .replaceAll('{link}', item.url)
    .replaceAll('{role}', feed.roleId ? `<@&${feed.roleId}>` : '')
    .trim();
}

async function postFeedItem(client, guild, feed, item) {
  const p = PLATFORM.get(feed.platform);
  const ch = guild.channels.cache.get(feed.channelId)
    ?? await client.channels.fetch(feed.channelId).catch(() => null);
  if (!ch?.send) return false;
  const perms = ch.permissionsFor?.(guild.members.me);
  if (perms && !perms.has('SendMessages')) return false;

  const rendered = renderMessage(feed, item);
  // the role ping has to actually appear in the message text (allowedMentions
  // alone doesn't ping) — prepend it unless the custom message already
  // includes {role} somewhere
  const content = feed.roleId && !rendered.includes(`<@&${feed.roleId}>`)
    ? `<@&${feed.roleId}> ${rendered}`.trim()
    : rendered;
  const extra = [
    item.live ? (item.viewers != null ? `👀 ${Number(item.viewers).toLocaleString('en-US')} watching` : null) : null,
    item.category ? `🎮 ${item.category}` : null,
    `-# ${p.emoji} ${p.name} ・ ${feed.label}`,
  ].filter(Boolean).join('\n');
  const embed = embeds.make(p.color, extra || null, clean(item.title, 'new post').slice(0, 256));
  embed.setURL(item.url);
  if (item.thumb) embed.setImage(item.thumb);
  embed.setFooter({ text: 'Novi · Your All-In-One Server Companion' });

  await ch.send({
    content: content || undefined,
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link)
        .setLabel(item.live ? 'Watch live' : `Open on ${p.name}`).setURL(item.url),
    )],
    allowedMentions: { parse: [], roles: feed.roleId ? [feed.roleId] : [] },
  }).catch(() => false);
  return true;
}

/** check every feed in one guild. Returns { checked, posted, failed, paused }. */
async function sweepGuild(client, guildId) {
  const stats = { checked: 0, posted: 0, failed: 0, paused: 0 };
  if (!isModuleOn(guildId, 'feeds')) return stats;
  const cfg = feedsCfg(guildId);
  if (!cfg.feeds.length) return stats;
  const guild = client.guilds.cache.get(guildId) ?? await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return stats;

  for (const feed of cfg.feeds) {
    if (feed.paused) continue;
    stats.checked++;
    try {
      const { items } = await checkFeed(feed);
      feed.fails = 0;
      const newest = items[0];
      if (!newest) continue;
      if (!feed.lastId) { feed.lastId = newest.id; feed.lastAt = Date.now(); continue; } // primed, nothing to post yet
      if (newest.id === feed.lastId) continue;
      // post every unseen item, oldest first (cap 3 per sweep so a long
      // downtime doesn't flood the channel)
      const unseen = items.filter((x) => x.id !== feed.lastId).slice(0, 3).reverse();
      // stop at the last seen id if the feed lists older items too
      const idx = items.findIndex((x) => x.id === feed.lastId);
      const fresh = (idx >= 0 ? items.slice(0, idx) : unseen).slice(0, 3).reverse();
      for (const item of fresh.length ? fresh : unseen) {
        if (await postFeedItem(client, guild, feed, item)) stats.posted++;
      }
      feed.lastId = newest.id;
      feed.lastAt = Date.now();
    } catch (err) {
      feed.fails = (feed.fails ?? 0) + 1;
      stats.failed++;
      if (feed.fails >= MAX_FAILS) { feed.paused = true; stats.paused++; }
      console.error(`[feeds] ${feed.platform}/${feed.creator}: ${err.message}`);
    }
  }
  db.save();
  return stats;
}

/** check every guild's feeds (the 10-minute sweep). */
async function sweepAll(client) {
  const total = { checked: 0, posted: 0, failed: 0, paused: 0 };
  for (const gid of Object.keys(db.all())) {
    const s = await sweepGuild(client, gid).catch(() => null);
    if (!s) continue;
    total.checked += s.checked; total.posted += s.posted; total.failed += s.failed; total.paused += s.paused;
  }
  return total;
}

/** start the 10-minute sweep. Safe to call twice (e.g. after a reload). */
function register(client) {
  if (client._noviFeedsArmed) return false;
  client._noviFeedsArmed = true;
  const safe = (fn) => () => fn(client).catch((e) => console.error('[feeds]', e.message));
  setInterval(safe(sweepAll), SWEEP_MS);
  setTimeout(safe(sweepAll), 60_000); // first sweep a minute after startup
  return true;
}

// ------------------------------------------------------------------ reposter
const REPOST_PLATFORMS = new Set(['tiktok', 'twitter', 'instagram', 'youtube']);

function repostCard(post, user) {
  const stats = [['👀', post.stats?.views], ['❤️', post.stats?.likes], ['💬', post.stats?.comments], ['🔁', post.stats?.shares]]
    .map(([emoji, n]) => [emoji, repostkit.num(n)]).filter(([, n]) => n).map(([emoji, n]) => `${emoji} ${n}`).join('  ·  ');
  const caption = clean(post.title ?? '', '').slice(0, 300);
  const e = embeds.make(post.platform.color, [caption, stats].filter(Boolean).join('\n\n') || null);
  if (post.author?.name) e.setAuthor({ name: clean(post.author.handle ?? post.author.name, post.author.name).slice(0, 60), iconURL: post.author.avatar ?? undefined, url: post.author.url ?? undefined });
  return e.setFooter({ text: `${post.platform.emoji} ${post.platform.name} ・ reposted by ${clean(user.displayName ?? user.username, user.username)}` });
}

/**
 * MessageCreate handler — auto-repost a TikTok / X / Instagram / YouTube
 * link as a card. Fails soft: if the video can't be fetched, the original
 * message is left exactly as it was (never deleted, never suppressed).
 */
async function handleRepostMessage(client, message) {
  try {
    if (!message.guild || message.author?.bot || message.webhookId) return;
    if (!isModuleOn(message.guild.id, 'reposter')) return;
    const cfg = reposterCfg(message.guild.id);
    if (!cfg.enabled) return;
    if (!db.guild(message.guild.id).repost.enabled) return; // /repost turned off here — auto-repost stays off too
    const content = message.content ?? '';
    if (!content || /^(n!|!|\/)/.test(content.trim()) || content.trim().startsWith(`<@${client.user?.id}>`)) return; // a command, not a link drop
    const found = repostkit.detect(content);
    if (!found || !REPOST_PLATFORMS.has(found.platform.id)) return;

    const limit = Math.max(1_000_000, (message.guild.maximumUploadLimit ?? 10 * 1024 * 1024) - 300_000);
    const fixer = repostkit.fixerLink(found);
    let sent = false;
    try {
      const post = await repostkit.resolve(found);
      const files = await repostkit.prepare(post, limit);
      const attachments = files.map((f) => ({ attachment: f.buffer, name: f.name }));
      const watchRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(`Watch on ${post.platform.name}`).setURL(found.url),
      );
      if (cfg.embedOff) {
        // video alone — no caption card, just the file + a watch link
        await message.channel.send({ files: attachments, components: [watchRow] });
      } else {
        await message.channel.send({
          embeds: [repostCard(post, message.member ?? message.author)],
          files: attachments,
          components: [watchRow],
        });
      }
      sent = true;
    } catch (err) {
      // video can't be fetched keylessly (Instagram / YouTube need cobalt,
      // which isn't set up) — fall back to a fixer link when one exists,
      // otherwise leave the original alone (its own Discord preview works).
      if (fixer && !(err instanceof repostkit.RepostError && err.code === 'toobig')) {
        await message.channel.send({
          content: `${fixer}\n-# i couldn't fetch that video directly — here's a discord-friendly link instead`,
        }).catch(() => {});
        sent = true;
      } else if (fixer && err.code === 'toobig') {
        await message.channel.send({
          content: `${fixer}\n-# that video is bigger than this server's upload limit — here's a discord-friendly link instead`,
        }).catch(() => {});
        sent = true;
      }
    }
    if (!sent) return;
    if (cfg.suppressEmbed) await message.suppressEmbeds(true).catch(() => {});
    if (cfg.deleteOriginal) await message.delete().catch(() => {});
  } catch (err) {
    console.error('[reposter]', err.message);
  }
}

// --------------------------------------------------------------------- wiring
const events = {
  [Events.ClientReady]: (client) => register(client),
  [Events.MessageCreate]: (client, message) => handleRepostMessage(client, message),
};

module.exports = {
  PLATFORMS, PLATFORM, platformChoices, SWEEP_MS, MAX_FEEDS, MAX_FAILS,
  feedsCfg, reposterCfg, parseFeed, normalizeKey, feedUrlFor, resolveCreator,
  checkFeed, renderMessage, postFeedItem, sweepGuild, sweepAll, register,
  repostCard, handleRepostMessage, events,
};
