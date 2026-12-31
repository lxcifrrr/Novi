/** Spotify remote — control your own Spotify from Discord (like .fmbot's remote).
 * This is a REMOTE, not a music bot: it drives the member's own Spotify device,
 * never joins voice or plays audio. Playback control needs Spotify Premium
 * (Spotify's rule); search and now-playing work on free accounts too.
 * Prefix-only: NOVI is at Discord's 100 slash-command cap. */
const {
  SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const embeds = require('../lib/embeds');
const spotify = require('../lib/spotify');
const icons = require('../lib/icons');
const card = require('../lib/spotifycard');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');
// Track/player helpers and the default card live in lib/spotifycard.js now
// (shared with `n!spotify now`, the remote panel and bound card commands).
const { trackOf, artistsOf, urlOf, labelOf, searchItems } = card;

const eph = MessageFlags.Ephemeral;
const NOT_SETUP = "Spotify isn't set up yet — the bot owner needs to add the Spotify app credentials.";

// ---------- friendly errors ----------
const FRIENDLY = {
  not_configured: NOT_SETUP,
  not_linked: 'link your Spotify first with `n!spotify link`',
  auth: 'link your Spotify first with `n!spotify link`',
  premium: 'you need Spotify Premium for that',
  no_device: 'open Spotify on one of your devices first',
  nothing_playing: 'nothing playing right now',
  api: "Spotify isn't responding right now — try again in a bit.",
};
const friendly = (e) => FRIENDLY[e?.kind] ?? FRIENDLY.api;
const isSpotifyError = (e) =>
  e instanceof spotify.SpotifyError || (e && typeof e.kind === 'string' && e.kind in FRIENDLY);

/** the remote panel payload: now-playing embed (or a nothing-playing line) + the 5 buttons */
function remotePanel(userId, player, member) {
  const t = trackOf(player);
  const embed = card.renderRemoteEmbed(player, member)
    ?? embeds.make(colors.main, 'nothing playing right now\n-# start something on Spotify, then tap 🔄 to refresh', 'spotify remote');
  return { embeds: [embed], components: [remoteRow(userId, !!player?.is_playing && !!t)] };
}

function linkRow(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('Connect Spotify').setStyle(ButtonStyle.Link).setURL(spotify.authorizeUrl(userId)),
  );
}

function linkEmbed() {
  if (spotify.bridgeConfigured()) {
    return embeds.make(
      colors.main,
      '1. tap **Connect Spotify** below to authorize on Spotify\n'
        + '2. run `n!spotify link` again to collect it\n'
        + '-# each person links their own account — playback control needs Spotify Premium',
      'link your spotify',
    );
  }
  return embeds.make(
    colors.main,
    '1. tap **Connect Spotify** below to authorize on Spotify\n'
      + '2. paste the code it shows you with `n!spotify link <code>`\n'
      + '-# each person links their own account — playback control needs Spotify Premium',
    'link your spotify',
  );
}

function remoteRow(userId, isPlaying) {
  // One accent button (play/pause, Primary violet) + four quiet Secondary
  // ones; the icons are NOVI's own Lucide application emojis (icons.emoji
  // falls back to the unicode emoji until they are synced).
  const btn = (action, emoji, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`spotify:${action}:${userId}`).setEmoji(emoji).setStyle(style);
  return new ActionRowBuilder().addComponents(
    btn('prev', icons.emoji('remote.prev', '⏮️')),
    btn('toggle', isPlaying ? icons.emoji('remote.pause', '⏸️') : icons.emoji('remote.play', '▶️'), ButtonStyle.Primary),
    btn('next', icons.emoji('remote.next', '⏭️')),
    btn('like', icons.emoji('remote.like', '💜')),
    btn('refresh', icons.emoji('remote.refresh', '🔄')),
  );
}

/** find a Spotify link in free text (bare URL, spotify: URI, or one embedded in a sentence) */
function findLink(text) {
  if (!text) return null;
  const direct = spotify.parseSpotifyLink(text);
  if (direct) return direct;
  const m = String(text).match(/https?:\/\/open\.spotify\.com\/\S+|spotify:(?:track|album|artist|playlist|episode):[A-Za-z0-9]+/);
  return m ? spotify.parseSpotifyLink(m[0]) : null;
}

/** a Spotify link in the message the user replied to, if any */
async function linkFromReply(i) {
  const ref = i.message?.reference;
  if (!ref?.messageId || typeof i.channel?.messages?.fetch !== 'function') return null;
  try {
    const msg = await i.channel.messages.fetch(ref.messageId);
    return findLink(msg?.content ?? '');
  } catch { return null; }
}

async function topTrack(query) {
  const res = await spotify.search(query, { types: ['track'], limit: 5 });
  return searchItems(res, 'tracks')[0] ?? null;
}

// ---------- commands ----------
const commands = [
  {
    section: 'music',
    slash: false,
    defaultSub: 'now',
    shortcuts: {
      play: 'play', queue: 'queue', rq: 'queue', q: 'queue',
      pause: 'pause', skip: 'skip', previous: 'previous', prev: 'previous',
      remote: 'remote', rc: 'remote', rclike: 'like', spotifylike: 'like',
    },
    data: new SlashCommandBuilder().setName('spotify').setDescription('control your own Spotify from Discord')
      .addSubcommand((s) => s.setName('now').setDescription('what you are playing now, or search Spotify')
        .addStringOption((o) => o.setName('query').setDescription('search Spotify for a track, album or artist')))
      .addSubcommand((s) => s.setName('play').setDescription('play a track, album or playlist, or resume')
        .addStringOption((o) => o.setName('query').setDescription('a Spotify link, or something to search for')))
      .addSubcommand((s) => s.setName('queue').setDescription('queue a track, or the one playing now')
        .addStringOption((o) => o.setName('query').setDescription('a Spotify track link, or something to search for')))
      .addSubcommand((s) => s.setName('pause').setDescription('pause your Spotify playback'))
      .addSubcommand((s) => s.setName('skip').setDescription('skip to the next track'))
      .addSubcommand((s) => s.setName('previous').setDescription('go back to the previous track'))
      .addSubcommand((s) => s.setName('like').setDescription('like the track playing now'))
      .addSubcommand((s) => s.setName('link').setDescription('link your Spotify account to NOVI')
        .addStringOption((o) => o.setName('code').setDescription('the code Spotify showed you after authorizing')))
      .addSubcommand((s) => s.setName('disconnect').setDescription('unlink your Spotify account'))
      .addSubcommand((s) => s.setName('devices').setDescription('list your Spotify devices, or switch to one')
        .addStringOption((o) => o.setName('device').setDescription('a device number or part of its name')))
      .addSubcommand((s) => s.setName('remote').setDescription('open your Spotify remote control panel')
        .addStringOption((o) => o.setName('action').setDescription('what to do').addChoices({ name: 'disconnect', value: 'disconnect' })))
      .addSubcommand((s) => s.setName('help').setDescription('show the Spotify help page')),

    async execute(i, client) {
      if (!spotify.configured()) {
        return i.reply({ embeds: [embeds.error(NOT_SETUP)], flags: eph });
      }
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'spotify');
      // Bare `n!spotify` shows the subcommands (paged help), not now-playing.
      // `defaultSub: 'now'` makes a bare call parse as `now`, so catch it here:
      // only when nothing was typed after the command. `n!spotify now` (input
      // 'now') still shows now-playing, and `n!spotify <query>` still searches.
      if (sub === 'now' && i.isPrefix && !String(i.input ?? '').trim() && !i.options.getString('query')) {
        return openCmdHelp(i, client, 'spotify');
      }
      const uid = i.user.id;
      const err = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });

      try {
        if (sub === 'now') {
          const query = i.options.getString('query');
          if (query) {
            const res = await spotify.search(query, { types: ['track', 'album', 'artist'], limit: 3 });
            const track = searchItems(res, 'tracks')[0];
            const album = searchItems(res, 'albums')[0];
            const artist = searchItems(res, 'artists')[0];
            const lines = [];
            if (track) lines.push(`🎵 **[${track.name}](${urlOf(track) ?? `https://open.spotify.com/track/${track.id}`})** — ${artistsOf(track)}`);
            if (album) lines.push(`💿 **[${album.name}](${urlOf(album) ?? `https://open.spotify.com/album/${album.id}`})** — ${artistsOf(album)}`);
            if (artist) lines.push(`👤 **[${artist.name}](${urlOf(artist) ?? `https://open.spotify.com/artist/${artist.id}`})**`);
            if (!lines.length) return i.reply({ embeds: [embeds.warn(`couldn't find anything for **${query}**`)] });
            return i.reply({ embeds: [embeds.make(colors.main, lines.join('\n'), `results for "${query}"`.slice(0, 250))] });
          }
          const payload = await card.nowPlayingCard(uid, i.member, i.channel);
          if (!payload) return i.reply({ embeds: [embeds.warn('nothing playing right now')] });
          return i.reply(payload);
        }

        if (sub === 'play') {
          const query = i.options.getString('query');
          if (!query) {
            await spotify.play(uid, {});
            const player = await spotify.nowPlaying(uid).catch(() => null);
            const t = trackOf(player);
            return ok(t ? `now playing ${labelOf(t)}` : 'resumed ♡');
          }
          const link = findLink(query) ?? await linkFromReply(i);
          if (link) {
            if (link.kind === 'track' || link.kind === 'episode') await spotify.play(uid, { uris: [link.uri] });
            else await spotify.play(uid, { contextUri: link.uri });
            const player = await spotify.nowPlaying(uid).catch(() => null);
            const t = trackOf(player);
            return ok(t ? `now playing ${labelOf(t)}` : 'now playing ♡');
          }
          const track = await topTrack(query);
          if (!track) return i.reply({ embeds: [embeds.warn(`couldn't find anything for **${query}**`)] });
          await spotify.play(uid, { uris: [track.uri] });
          return ok(`now playing ${labelOf(track)}`);
        }

        if (sub === 'queue') {
          const query = i.options.getString('query');
          if (!query) {
            const player = await spotify.nowPlaying(uid);
            const t = trackOf(player);
            if (!t) return err('nothing playing right now');
            await spotify.queueTrack(uid, t.uri);
            return ok(`queued ${labelOf(t)} ♡`);
          }
          const link = findLink(query) ?? await linkFromReply(i);
          if (link) {
            if (link.kind !== 'track' && link.kind !== 'episode') {
              return err('queue needs a track — albums, artists and playlists can\'t be queued, use `n!play` for those.');
            }
            await spotify.queueTrack(uid, link.uri);
            const player = await spotify.nowPlaying(uid).catch(() => null);
            const t = trackOf(player);
            return ok(t ? `queued ${labelOf(t)} ♡` : 'queued ♡');
          }
          const track = await topTrack(query);
          if (!track) return i.reply({ embeds: [embeds.warn(`couldn't find anything for **${query}**`)] });
          await spotify.queueTrack(uid, track.uri);
          return ok(`queued ${labelOf(track)} ♡`);
        }

        if (sub === 'pause') { await spotify.pause(uid); return ok('paused ♡'); }
        if (sub === 'skip') { await spotify.next(uid); return ok('skipped ♡'); }
        if (sub === 'previous') { await spotify.previous(uid); return ok('back to the previous track ♡'); }

        if (sub === 'like') {
          const player = await spotify.nowPlaying(uid);
          const t = trackOf(player);
          if (!t) return err('nothing playing right now');
          const id = t.id ?? String(t.uri ?? '').split(':').pop();
          await spotify.likeTrack(uid, id);
          return ok(`liked ${labelOf(t)} ♡`);
        }

        if (sub === 'link') {
          const code = i.options.getString('code');
          if (spotify.bridgeConfigured()) {
            if (code) {
              return err('no code needed any more — tap **Connect Spotify** to authorize, then run `n!spotify link` again to collect it');
            }
            try {
              await spotify.collectBridgeTokens(uid);
            } catch (e) {
              if (e?.kind === 'not_linked') {
                return i.reply({ embeds: [linkEmbed()], components: [linkRow(uid)] });
              }
              throw e;
            }
            return ok('your Spotify is linked ♡');
          }
          if (!code) {
            return i.reply({ embeds: [linkEmbed()], components: [linkRow(uid)] });
          }
          await spotify.linkUser(uid, code.trim());
          if (i.message?.delete) await i.message.delete().catch(() => {});
          return ok('your Spotify is linked ♡ — you can delete your message with the code');
        }

        if (sub === 'disconnect') {
          await spotify.unlinkUser(uid);
          return ok('your Spotify is unlinked');
        }

        if (sub === 'devices') {
          const list = await spotify.devices(uid);
          if (!list.length) return i.reply({ embeds: [embeds.warn('no Spotify devices found — open Spotify on one of your devices first')] });
          const arg = i.options.getString('device');
          const lines = list.map((d, n) => `${n + 1}. **${d.name}** ・ ${d.type}${d.is_active ? ' ・ active' : ''}`);
          if (!arg) {
            return i.reply({ embeds: [embeds.make(colors.main, lines.join('\n'), 'your Spotify devices').setFooter({ text: 'switch with n!spotify devices <number or name>' })] });
          }
          const num = Number(arg);
          let dev = Number.isInteger(num) && num >= 1 && num <= list.length ? list[num - 1] : null;
          if (!dev) {
            const needle = arg.toLowerCase();
            dev = list.find((d) => String(d.name ?? '').toLowerCase().includes(needle)) ?? null;
          }
          if (!dev) {
            return i.reply({ embeds: [embeds.make(colors.main, lines.join('\n'), 'your Spotify devices').setFooter({ text: 'switch with n!spotify devices <number or name>' }), embeds.error(`couldn't find a device called **${arg}**`)] });
          }
          await spotify.transfer(uid, dev.id);
          return ok(`moved playback to **${dev.name}** ♡`);
        }

        if (sub === 'remote') {
          if (i.options.getString('action') === 'disconnect') {
            await spotify.unlinkUser(uid);
            return ok('your Spotify is unlinked');
          }
          if (!spotify.isLinked(uid)) {
            return i.reply({ embeds: [linkEmbed()], components: [linkRow(uid)] });
          }
          const player = await spotify.nowPlaying(uid);
          return i.reply(remotePanel(uid, player, i.member));
        }
      } catch (e) {
        if (isSpotifyError(e)) return err(friendly(e));
        if (e?.name === 'TimeoutError') return err('Spotify is taking too long to answer — try again in a bit.');
        throw e;
      }
      return err('something went wrong — try again in a bit.');
    },
  },
];

// ---------- remote panel buttons ----------
const buttons = {
  spotify: async (interaction, client) => {
    const [, action, owner] = String(interaction.customId).split(':');
    if (!spotify.configured()) {
      return interaction.reply({ embeds: [embeds.error(NOT_SETUP)], flags: eph });
    }
    if (interaction.user.id !== owner) {
      return interaction.reply({ embeds: [embeds.warn('open your own with `n!remote`~')], flags: eph });
    }
    const uid = interaction.user.id;
    const showError = async (msg) => {
      let playing = false;
      try { playing = !!(await spotify.nowPlaying(uid))?.is_playing; } catch { /* keep the buttons anyway */ }
      return interaction.update({ embeds: [embeds.error(msg)], components: [remoteRow(uid, playing)] });
    };
    try {
      if (!spotify.isLinked(uid)) {
        return interaction.update({ embeds: [linkEmbed()], components: [linkRow(uid)] });
      }
      if (action === 'prev') await spotify.previous(uid);
      else if (action === 'next') await spotify.next(uid);
      else if (action === 'toggle') {
        const cur = await spotify.nowPlaying(uid);
        if (cur?.is_playing) await spotify.pause(uid);
        else await spotify.play(uid, {});
      } else if (action === 'like') {
        const cur = await spotify.nowPlaying(uid);
        const t = trackOf(cur);
        if (!t) return showError('nothing playing right now');
        await spotify.likeTrack(uid, t.id ?? String(t.uri ?? '').split(':').pop());
      } else if (action !== 'refresh') {
        return showError('something went wrong — try again in a bit.');
      }
      const player = await spotify.nowPlaying(uid);
      return interaction.update(remotePanel(uid, player, interaction.member));
    } catch (e) {
      if (isSpotifyError(e)) return showError(friendly(e));
      if (e?.name === 'TimeoutError') return showError('Spotify is taking too long to answer — try again in a bit.');
      throw e;
    }
  },
};

module.exports = { category: 'music', commands, buttons, remotePanel };
