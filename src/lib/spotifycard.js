/** Spotify now-playing cards — the shared render path for `n!spotify now`,
 *  the `n!remote` panel, and custom card commands bound with
 *  `n!spotifycustom bind <name>`.
 *
 *  Each member has their own custom layout (db.global().spotifyscripts[userId],
 *  one per user, like fm's fmscripts). When they have one set, every card they
 *  see uses it; otherwise the default violet embed is used, byte-for-byte the
 *  same as before. A layout that fails to build falls back to the default.
 *
 *  Layouts render through the same vars.js resolver as everything else: the
 *  card passes the FULL resolveVars() map (user, member, server, bot, channel,
 *  date & time, economy, levels…) plus the Spotify track data, so a layout can
 *  use `{user.display}`, `{server}`, `{user.balance}` and `{spotify.track}` in
 *  the same card. Variables with no context here (e.g. {ticket.*}) resolve to
 *  '' — never a crash, never another user's data.
 *
 *  The remote panel forces embed mode (see spscript.buildEmbedOnly): a
 *  Components V2 card can't carry the panel's 5 classic buttons.
 */
const embeds = require('./embeds');
const db = require('./db');
const spotify = require('./spotify');
const icons = require('./icons');
const spscript = require('./spscript');
const { resolveVars, VARIABLES } = require('./vars');
const modules = require('./modules');
const { prefix } = require('./theme');
const { colors } = require('./theme');
const hooks = require('./hooks');

const esc = spscript.esc;
const safeUrl = spscript.safeUrl;

// ---------- track / player helpers ----------
// The lib returns Spotify Web API player/search JSON. Be liberal about shape:
// a player is { is_playing, progress_ms, item, device }, a track is
// { name, artists: [{ name }], album: { name, images }, duration_ms, ... }.
const trackOf = (player) => player?.item ?? player?.track ?? null;
const artistsOf = (t) => (t?.artists ?? []).map((a) => a?.name).filter(Boolean).join(', ') || 'unknown artist';
const coverOf = (t) => t?.album?.images?.[0]?.url ?? t?.images?.[0]?.url ?? null;
const urlOf = (t) => t?.external_urls?.spotify ?? t?.url ?? null;
const labelOf = (t) => `**${t?.name ?? 'unknown track'}** by **${artistsOf(t)}**`;
const searchItems = (res, key) => {
  const v = res?.[key];
  if (!v) return [];
  return Array.isArray(v) ? v : (v.items ?? []);
};

function openRow(t) {
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
  const url = urlOf(t);
  if (!url) return [];
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('Open in Spotify').setStyle(ButtonStyle.Link).setURL(url),
  )];
}

// ---------- the default card (unchanged from spotify.js) ----------
/** violet now-playing embed — or null when nothing is playing.
 * Clean and compact: bold artist, album and times as small `-#` context lines,
 * progress bar on its own line, no footer (no "playing on <device>" line). */
function defaultEmbed(player) {
  const t = trackOf(player);
  if (!t) return null;
  const progress = player.progress_ms ?? 0;
  const duration = t.duration_ms ?? 0;
  const lines = [`**${artistsOf(t)}**`];
  if (t.album?.name) lines.push(`-# ${t.album.name}`);
  if (duration) {
    lines.push(spotify.progressBar(progress, duration, 12, icons.tag('remote.playhead', '●')));
    lines.push(`-# ${spotify.msToTime(progress)} / ${spotify.msToTime(duration)}`);
  }
  const e = embeds.make(colors.main, lines.join('\n'), String(t.name ?? 'now playing').slice(0, 250));
  const url = urlOf(t);
  if (url) e.setURL(url);
  const cover = coverOf(t);
  if (cover) e.setThumbnail(cover);
  return e;
}

// ---------- script store (one layout per user) ----------
const scripts = () => db.global().spotifyscripts;
const getScript = (userId) => scripts()[userId] ?? null;
const setScript = (userId, script) => { scripts()[userId] = script; db.save(); };
const clearScript = (userId) => { delete scripts()[userId]; db.save(); };

// ---------- card variables ----------
/** the Spotify context object vars.js resolves {spotify.*} from */
function spData(player) {
  const t = trackOf(player);
  if (!t) return null;
  return {
    track: t.name ?? 'unknown track',
    trackId: t.id ?? '',
    artists: artistsOf(t),
    artistId: t.artists?.[0]?.id ?? t.artists?.[0]?.name ?? '',
    album: t.album?.name ?? '',
    cover: coverOf(t) ?? '',
    url: urlOf(t) ?? '',
    progressMs: player.progress_ms ?? 0,
    durationMs: t.duration_ms ?? 0,
    device: player.device?.name ?? '',
    deviceType: player.device?.type ?? '',
    isPlaying: !!player.is_playing,
  };
}

/** the full variable map for a card: every vars.js variable (user, member,
 *  server, bot, channel, date & time, economy, levels…) plus the Spotify
 *  track data. Track/artist/album names are escaped like fm does, so a
 *  track called `*star*` can't break the layout's markdown. */
function cardVars(player, member, extra = {}) {
  const vars = resolveVars(member, { ...extra, spotify: spData(player) });
  const sp = spData(player);
  if (sp) {
    vars['spotify.track'] = esc(sp.track);
    vars['spotify.artist'] = esc(sp.artists);
    vars['spotify.album'] = esc(sp.album);
    vars['spotify.track.url'] = safeUrl(sp.url);
    vars['spotify.url'] = safeUrl(sp.url);
  }
  // variables that belong to other engines (fm, {scripts}) have no meaning
  // in a Spotify card — blank them instead of leaving a literal {…} behind.
  for (const v of VARIABLES) {
    if (v.group === 'lastfm' || v.group === 'script') vars[v.name.slice(1, -1)] = '';
  }
  return vars;
}

/** render a card for a player: the user's custom layout when they have one,
 *  else the default embed (+ "Open in Spotify" row). Returns a message
 *  payload ({ embeds/components/content/flags }) or null when nothing is
 *  playing. A layout that fails to build falls back to the default. */
function renderCard(player, member, extra = {}) {
  const t = trackOf(player);
  if (!t) return null;
  const script = member?.user?.id ? getScript(member.user.id) : null;
  if (script) {
    try {
      const vars = cardVars(player, member, extra);
      return spscript.build(script, vars, member).payload;
    } catch (e) {
      console.error('[spotify custom] falling back to default:', e.message);
    }
  }
  const e = defaultEmbed(player);
  return { embeds: [e], components: openRow(t) };
}

/** the embed for the remote panel: a custom layout forced into embed mode
 *  (the panel's 5 classic buttons need a classic message), else the default.
 *  Returns null when nothing is playing. */
function renderRemoteEmbed(player, member) {
  const t = trackOf(player);
  if (!t) return null;
  const script = member?.user?.id ? getScript(member.user.id) : null;
  if (script) {
    try {
      const vars = cardVars(player, member);
      const built = spscript.buildEmbedOnly(script, vars, member);
      if (built.payload.embeds?.length) return built.payload.embeds[0];
      // a container-only layout has no embed form — fall through to default
    } catch (e) {
      console.error('[spotify custom] remote falling back to default:', e.message);
    }
  }
  return defaultEmbed(player);
}

/** fetch the user's now-playing and render their card (or null when nothing
 *  is playing). Throws SpotifyError up to the caller for friendly errors. */
async function nowPlayingCard(userId, member, channel) {
  const player = await spotify.nowPlaying(userId);
  if (!trackOf(player)) return null;
  return renderCard(player, member, { channel });
}

// ---------- custom card commands (n!spotifycustom bind <name>) ----------
const MAX_BINDS = 20;
const lastUse = new Map();

/** why a name can't be bound, or null when it's free. A bound name must never
 *  shadow — or be shadowed by — a real command, an alias, a shortcut, or an
 *  existing custom command in this server. */
function bindError(client, guild, name) {
  if (!/^[a-z0-9_-]{2,20}$/.test(name)) return 'names use letters, numbers, `_` and `-` (2-20 characters).';
  if (client.commands.has(name) || client.aliases.has(name) || client.shortcuts.has(name)) {
    return "that name is already a built-in command.";
  }
  const g = db.guild(guild.id);
  if (g.customcmds?.[name]) return `\`${name}\` is already a custom command — pick a different name.`;
  if (g.spotifycards?.[name]) return `\`${name}\` is already a Spotify card command — unbind it first with \`n!spotifycustom unbind ${name}\`.`;
  return null;
}

const FRIENDLY = {
  not_configured: "Spotify isn't set up yet — the bot owner needs to add the Spotify app credentials.",
  not_linked: 'link your Spotify first with `n!spotify link`',
  auth: 'link your Spotify first with `n!spotify link`',
  premium: 'you need Spotify Premium for that',
  no_device: 'open Spotify on one of your devices first',
  nothing_playing: 'nothing playing right now',
  api: "Spotify isn't responding right now — try again in a bit.",
};

/** the dispatch hook: a bound name shows the invoker's own card (their custom
 *  layout when they have one, else the default). Checked after real commands
 *  and shortcuts, before custom commands — so a binding can never shadow a
 *  real command. Returns true when the word was a binding (consumed). */
hooks.spotifyCard = async (client, message, word) => {
  const b = db.guild(message.guild.id).spotifycards?.[word.toLowerCase()];
  if (!b) return false;
  const gid = message.guild.id;
  if (!modules.isModuleOn(gid, modules.moduleForCommand('spotify'))) {
    const label = modules.moduleByKey('spotify')?.label ?? 'Spotify remote';
    await message.reply({
      embeds: [embeds.warn(`the **${label}** module is turned off in this server — a staff member can turn it on with \`${prefix}setup\``)],
      failIfNotFound: false,
    }).catch(() => {});
    return true;
  }
  const uid = message.author.id;
  const key = `${uid}:${word.toLowerCase()}`;
  if (Date.now() - (lastUse.get(key) ?? 0) < 4000) return true;
  lastUse.set(key, Date.now());
  try {
    if (!spotify.isLinked(uid)) {
      await message.reply({ embeds: [embeds.error(FRIENDLY.not_linked)], failIfNotFound: false }).catch(() => {});
      return true;
    }
    const player = await spotify.nowPlaying(uid);
    const payload = renderCard(player, message.member, { channel: message.channel });
    if (!payload) {
      await message.reply({ embeds: [embeds.warn('nothing playing right now')], failIfNotFound: false }).catch(() => {});
      return true;
    }
    b.uses = (b.uses ?? 0) + 1; db.save();
    await message.reply({ ...payload, failIfNotFound: false, allowedMentions: { parse: [] } }).catch(() => {});
    return true;
  } catch (e) {
    const msg = (e instanceof spotify.SpotifyError || (e && typeof e.kind === 'string' && e.kind in FRIENDLY))
      ? (FRIENDLY[e.kind] ?? FRIENDLY.api)
      : (e?.name === 'TimeoutError' ? 'Spotify is taking too long to answer — try again in a bit.' : FRIENDLY.api);
    await message.reply({ embeds: [embeds.error(msg)], failIfNotFound: false }).catch(() => {});
    return true;
  }
};

module.exports = {
  trackOf, artistsOf, coverOf, urlOf, labelOf, searchItems, openRow,
  defaultEmbed, scripts, getScript, setScript, clearScript,
  spData, cardVars, renderCard, renderRemoteEmbed, nowPlayingCard,
  bindError, MAX_BINDS,
};
