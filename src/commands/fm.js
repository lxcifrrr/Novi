/** last.fm commands — inspired by .fmbot: fm, recent, plays, profile, tops, chart, whoknows, leaderboard */
const {
  SlashCommandBuilder, AttachmentBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const lfm = require('../lib/lastfm');
const { renderChart } = require('../lib/chart');
const fmscript = require('../lib/fmscript');
const core = require('../lib/core');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const { num, PERIODS } = lfm;
const eph = MessageFlags.Ephemeral;

// last.fm is off until Kian gets a working API key — from 1 Dec 2026 the
// key owner needs a Pro subscription for read methods (error 33 otherwise).
// Flip to false to re-enable the fm commands. `lastfm` (profile link) and
// `fmremove` (unlink) don't call the API, so they stay on.
const FM_DISABLED = false;
const links = () => db.global().lastfm;
const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
const aname = (a) => a?.name ?? a?.['#text'] ?? 'unknown';
const medals = ['👑', '🥈', '🥉'];

const userOpt = (o) => o.setName('user').setDescription('someone else: mention, id or lfm:username (last.fm)');
const periodOpt = (o) => o.setName('period').setDescription('time period (default: all time)')
  .addChoices(...Object.keys(PERIODS).map((k) => ({ name: k, value: k })));

// ---------- shared plumbing ----------
async function target(i) {
  const opt = i.options.getUser('user');
  if (opt?.lfm) return { name: opt.lfm, user: null };
  const user = opt ?? i.user;
  const name = links()[user.id];
  if (!name) {
    await i.reply({
      embeds: [embeds.error(user.id === i.user.id ? "you haven't linked last.fm yet — use `/login <username>`" : `**${user.username}** hasn't linked a last.fm account.`)],
      flags: eph,
    });
    return null;
  }
  return { name, user };
}

const friendly = (e, t) => ({
  6: `i can't find a last.fm user called **${t.name}**.`,
  17: `**${t.name}**'s listening data is private on last.fm.`,
  29: 'last.fm is rate limiting me — try again in a moment.',
  26: 'my last.fm API key was rejected — the bot owner should check `LASTFM_API_KEY`.',
  33: 'last.fm needs a Pro subscription on the API key owner\'s account to read data.',
}[e.code] ?? "last.fm isn't responding right now — try again in a bit.");

/** wraps a command: api-key check -> resolve target -> defer -> run -> friendly last.fm errors */
const withFm = (fn, { needsTarget = true } = {}) => async (i, client) => {
  if (FM_DISABLED) {
    return i.reply({ embeds: [embeds.error("last.fm is disabled for now — it'll be back once there's a working API key.")] , flags: eph });
  }
  if (!process.env.LASTFM_API_KEY) {
    return i.reply({ embeds: [embeds.error("last.fm isn't set up yet — the bot owner needs to add `LASTFM_API_KEY`.")], flags: eph });
  }
  const t = needsTarget ? await target(i) : { name: null, user: null };
  if (!t) return;
  await i.deferReply();
  try { await fn(i, t, client); }
  catch (e) {
    if (e instanceof lfm.LastfmError) return i.editReply({ embeds: [embeds.error(friendly(e, t))] });
    if (e?.name === 'TimeoutError') return i.editReply({ embeds: [embeds.error("last.fm is taking too long to answer — try again in a bit.")] });
    throw e;
  }
};

const shown = (t, i) => t.user?.displayName ?? t.user?.username ?? t.name;


const scripts = () => db.global().fmscripts;

/** fetch everything a /fm look might need (extra api calls only when a script uses them) */
async function gather(t, script, mode = 'embed') {
  const [recent, info] = await Promise.all([
    lfm.call('user.getRecentTracks', { user: t.name, limit: '2', extended: '1' }),
    lfm.call('user.getInfo', { user: t.name }),
  ]);
  const tracks = arr(recent.recenttracks?.track);
  if (!tracks.length) return null;

  const cur = tracks[0], prev = tracks[1];
  const playing = cur['@attr']?.nowplaying === 'true';
  const artist = aname(cur.artist), album = cur.album?.['#text'] || '', name = cur.name;
  const uses = (n) => script.includes(`{lastfm.${n}`);

  const [ti, ai, bi] = await Promise.all([
    lfm.call('track.getInfo', { artist, track: name, username: t.name, autocorrect: '1' }).catch(() => null),
    uses('artist.plays') ? lfm.call('artist.getInfo', { artist, username: t.name, autocorrect: '1' }).catch(() => null) : null,
    uses('album.plays') && album ? lfm.call('album.getInfo', { artist, album, username: t.name, autocorrect: '1' }).catch(() => null) : null,
  ]);
  const plays = ti?.track?.userplaycount;
  const loved = ti?.track?.userloved === '1';
  const needsCover = mode === 'custom' ? uses('album.cover') || uses('cover') : mode !== 'text';
  const art = needsCover ? (lfm.image(cur.image) ?? (album ? await lfm.cover(artist, album) : null)) : null;

  const E = fmscript.esc, U = fmscript.safeUrl;
  const vars = {
    'lastfm.track': E(name), 'lastfm.track.url': U(cur.url), 'lastfm.artist': E(artist), 'lastfm.artist.url': U(cur.artist?.url),
    'lastfm.album': E(album), 'lastfm.album.cover': art ?? '', 'lastfm.cover': art ?? '',
    'lastfm.track.plays': num(plays ?? 0), 'lastfm.artist.plays': num(ai?.artist?.stats?.userplaycount ?? 0), 'lastfm.album.plays': num(bi?.album?.userplaycount ?? 0),
    'lastfm.scrobbles': num(info.user.playcount), 'lastfm.username': E(t.name), 'lastfm.user.url': U(info.user.url), 'lastfm.avatar': lfm.image(info.user.image) ?? '',
    'lastfm.status': playing ? 'now playing' : 'last played', 'lastfm.loved': loved ? '♥' : '',
    'lastfm.time': playing ? 'now' : cur.date?.uts ? `<t:${cur.date.uts}:R>` : '',
    'lastfm.previous.track': E(prev?.name ?? ''), 'lastfm.previous.artist': E(prev ? aname(prev.artist) : ''),
  };
  return { vars, cur, prev, playing, artist, album, name, plays, loved, art, info };
}

// ---------- /fmcustom panel ----------
const fmBtn = (id, label, emoji, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`fmc:${id}`).setLabel(label).setEmoji(emoji).setStyle(style);

async function openFmPanel(i) {
  const render = () => {
    const mine = scripts()[i.user.id];
    return {
      embeds: [embeds.base(null, 'customize your fm')
        .setDescription(`${mine ? `✧ your **custom script** is active (${mine.length} characters)` : 'you\'re using the **default look**'}\n\npick a **preset**, or write your own script with the buttons below.`)
        .addFields({ name: 'blocks', value: fmscript.SYNTAX }, { name: 'tip', value: 'variables like `{lastfm.track}` go inside a block, e.g. `{text: now playing {lastfm.track}}`. tap **variables** to see them all.' })],
      components: [
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId('fmc:preset').setPlaceholder('choose a preset')
            .addOptions(Object.entries(fmscript.PRESETS).map(([value, [label, description]]) => ({ value, label, description }))),
        ),
        new ActionRowBuilder().addComponents(
          fmBtn('edit', 'write script', '✏️', ButtonStyle.Primary), fmBtn('preview', 'preview', '👁️'),
          fmBtn('vars', 'variables', '📚'), fmBtn('reset', 'reset', '♻️', ButtonStyle.Danger),
        ),
      ],
    };
  };

  await i.reply(render());
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 15 * 60_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) return x.reply({ embeds: [embeds.warn('open your own with `/fmcustom`~')], flags: eph });
    const act = x.customId.slice(4);

    if (act === 'preset') { scripts()[i.user.id] = fmscript.PRESETS[x.values[0]][2]; db.save(); return x.update(render()); }
    if (act === 'reset') { delete scripts()[i.user.id]; db.save(); return x.update(render()); }
    if (act === 'vars') return x.reply({ embeds: [embeds.base(fmscript.VARIABLES, 'variables')], flags: eph });

    if (act === 'edit') {
      const cur = scripts()[i.user.id] ?? fmscript.PRESETS.card[2];
      await x.showModal(new ModalBuilder().setCustomId(`fmc:m:${x.id}`).setTitle('your fm script').addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('script').setLabel('script').setStyle(TextInputStyle.Paragraph)
            .setRequired(true).setMaxLength(fmscript.MAX_SCRIPT).setValue(cur.slice(0, fmscript.MAX_SCRIPT)),
        ),
      ));
      const sub = await x.awaitModalSubmit({ time: 10 * 60_000, filter: (m) => m.customId === `fmc:m:${x.id}` && m.user.id === x.user.id }).catch(() => null);
      if (!sub) return;
      const text = sub.fields.getTextInputValue('script').trim();
      try { fmscript.validate(text, i.member); }
      catch (e) { return sub.reply({ embeds: [embeds.error(e.message)], flags: eph }); }
      scripts()[i.user.id] = text;
      db.save();
      return sub.update(render());
    }

    if (act === 'preview') {
      const script = scripts()[i.user.id];
      if (!process.env.LASTFM_API_KEY) return x.reply({ embeds: [embeds.error("last.fm isn't set up yet — the bot owner needs `LASTFM_API_KEY`.")], flags: eph });
      const name = links()[i.user.id];
      if (!name) return x.reply({ embeds: [embeds.error("link your account first with `/login <username>`")], flags: eph });
      if (!script) return x.reply({ embeds: [embeds.warn('you have no custom script yet — pick a preset first!')], flags: eph });
      await x.deferReply({ flags: eph });
      try {
        const d = await gather({ name, user: i.user }, script, 'custom');
        if (!d) return x.editReply({ embeds: [embeds.warn('you have no scrobbles to preview yet.')] });
        return x.editReply(fmscript.build(script, d.vars, i.member).payload);
      } catch (e) {
        const msg = e instanceof lfm.LastfmError ? friendly(e, { name }) : e?.name === 'TimeoutError' ? 'last.fm is taking too long to answer — try again in a bit.' : `couldn't build that: ${e.message.slice(0, 150)}`;
        return x.editReply({ embeds: [embeds.error(msg)] });
      }
    }
  });
  collector.on('end', () => i.editReply({ components: [] }).catch(() => {}));
}

// ---------- commands ----------
const commands = [
  {
    data: new SlashCommandBuilder().setName('login').setDescription('connect your last.fm account')
      .addStringOption((o) => o.setName('username').setDescription('your last.fm username').setRequired(true).setMinLength(2).setMaxLength(15)),
    execute: withFm(async (i) => {
      const r = await lfm.call('user.getInfo', { user: i.options.getString('username', true).trim() });
      links()[i.user.id] = r.user.name;
      db.save();
      await i.editReply({
        embeds: [embeds.make(colors.mint, `connected to **[${r.user.name}](${r.user.url})** ♡\n${num(r.user.playcount)} scrobbles · try \`/fm\`\n-# people in shared servers can see your last.fm username`, 'last.fm linked')
          .setThumbnail(lfm.image(r.user.image))],
      });
    }, { needsTarget: false }),
  },

  {
    data: new SlashCommandBuilder().setName('fmremove').setDescription('disconnect your last.fm account'),
    async execute(i) {
      const had = links()[i.user.id];
      delete links()[i.user.id];
      db.save();
      await i.reply({ embeds: [had ? embeds.success('your last.fm account was disconnected') : embeds.warn("you didn't have a last.fm account linked")] });
    },
  },

  {
    data: new SlashCommandBuilder().setName('fm').setDescription('what you are listening to right now')
      .addUserOption(userOpt)
      .addStringOption((o) => o.setName('mode').setDescription('override your look: embed, mini or text').addChoices(
        { name: 'embed', value: 'embed' }, { name: 'mini', value: 'mini' }, { name: 'text', value: 'text' })),
    execute: withFm(async (i, t) => {
      const script = scripts()[i.user.id]; // the person running the command picks the look
      const mode = i.options.getString('mode') ?? (script ? 'custom' : 'embed');
      const d = await gather(t, mode === 'custom' ? script : '', mode);
      if (!d) return i.editReply({ embeds: [embeds.warn(`**${t.name}** has no scrobbles yet.`)] });

      if (mode === 'custom') {
        try { return await i.editReply(fmscript.build(script, d.vars, i.member).payload); }
        catch (e) { console.error('[fm custom] falling back to default:', e.message); /* fall through to the default look */ }
      }
      const who = shown(t, i);
      if (mode === 'text') {
        return i.editReply({ content: `**${who}** ${d.playing ? 'is listening to' : 'last played'} **${d.name}** by **${d.artist}**${d.plays ? ` · ${num(d.plays)} plays` : ''}`, embeds: [] });
      }
      const e = embeds.make(colors.main, mode === 'mini' ? `**[${d.name}](${fmscript.safeUrl(d.cur.url)})**\nby ${d.artist}` : `**${d.artist}**${d.album ? `\n${d.album}` : ''}`)
        .setAuthor({ name: `${d.playing ? 'now playing' : 'last played'} ・ ${who}`, iconURL: t.user?.displayAvatarURL(), url: `https://www.last.fm/user/${encodeURIComponent(t.name)}` });
      if (mode === 'embed') e.setTitle(d.name.slice(0, 250)).setURL(d.cur.url);
      if (d.art) e.setThumbnail(d.art);
      if (mode === 'embed' && d.prev) e.addFields({ name: 'previous', value: `${d.prev.name} — ${aname(d.prev.artist)}`.slice(0, 200) });
      e.setFooter({ text: `${d.plays ? `${num(d.plays)} plays of this track ・ ` : ''}${num(d.info.user.playcount)} scrobbles${d.loved ? ' ・ ♥ loved' : ''}` });
      await i.editReply({ embeds: [e] });
    }),
  },

  // ---- customise your fm with a script (stain-style blocks) ----
  {
    data: new SlashCommandBuilder().setName('fmcustom').setDescription('design your own /fm look with a script')
      .addStringOption((o) => o.setName('script').setDescription('paste a script to save it right away (or leave empty for the panel)').setMaxLength(fmscript.MAX_SCRIPT)),
    async execute(i) {
      if (FM_DISABLED) {
        return i.reply({ embeds: [embeds.error("last.fm is disabled for now — it'll be back once there's a working API key.")] , flags: eph });
      }
      const pasted = i.options.getString('script');
      if (pasted) {
        try { fmscript.validate(pasted, i.member); }
        catch (e) { return i.reply({ embeds: [embeds.error(e.message)], flags: eph }); }
        scripts()[i.user.id] = pasted.trim();
        db.save();
        return i.reply({ embeds: [embeds.success('saved! try `/fm` ♡ (`/fmcustom` opens the panel to preview or reset)')] });
      }
      await openFmPanel(i);
    },
  },

  {
    data: new SlashCommandBuilder().setName('recent').setDescription('your latest scrobbles')
      .addUserOption(userOpt)
      .addStringOption((o) => o.setName('artist').setDescription('only show this artist').setMaxLength(60)),
    execute: withFm(async (i, t) => {
      const filter = i.options.getString('artist')?.toLowerCase();
      const r = await lfm.call('user.getRecentTracks', { user: t.name, limit: filter ? '100' : '10' });
      let list = arr(r.recenttracks?.track);
      if (filter) list = list.filter((x) => aname(x.artist).toLowerCase().includes(filter)).slice(0, 10);
      if (!list.length) return i.editReply({ embeds: [embeds.warn('nothing found.')] });
      const body = list.map((x) => `${x['@attr']?.nowplaying === 'true' ? '🎧' : '•'} **${x.name}** ・ ${aname(x.artist)}\n-# ${x['@attr']?.nowplaying === 'true' ? 'listening now' : `<t:${x.date?.uts}:R>`}`).join('\n');
      await i.editReply({ embeds: [embeds.make(colors.main, body, `recent tracks ・ ${shown(t, i)}`).setFooter({ text: `${num(r.recenttracks?.['@attr']?.total)} scrobbles` })] });
    }),
  },

  {
    data: new SlashCommandBuilder().setName('plays').setDescription('your scrobble count for a time period')
      .addStringOption(periodOpt).addUserOption(userOpt),
    execute: withFm(async (i, t) => {
      const key = i.options.getString('period') ?? 'alltime';
      const p = PERIODS[key];
      let total;
      if (!p.days) total = (await lfm.call('user.getInfo', { user: t.name })).user.playcount;
      else {
        const from = Math.floor(Date.now() / 1000) - p.days * 86400;
        total = (await lfm.call('user.getRecentTracks', { user: t.name, from: String(from), limit: '1' })).recenttracks?.['@attr']?.total;
      }
      await i.editReply({ embeds: [embeds.make(colors.main, `**${shown(t, i)}** has **${num(total)}** scrobbles ${p.days ? `in the ${p.label}` : 'all time'}`)] });
    }),
  },

  {
    data: new SlashCommandBuilder().setName('fmprofile').setDescription('your last.fm profile and stats')
      .addUserOption(userOpt),
    execute: withFm(async (i, t) => {
      const [info, top, recent] = await Promise.all([
        lfm.call('user.getInfo', { user: t.name }),
        lfm.call('user.getTopArtists', { user: t.name, period: 'overall', limit: '3' }).catch(() => null),
        lfm.call('user.getRecentTracks', { user: t.name, limit: '1' }).catch(() => null),
      ]);
      const u = info.user;
      const np = arr(recent?.recenttracks?.track)[0];
      const e = embeds.make(colors.main, `**${num(u.playcount)}** scrobbles · since <t:${u.registered?.unixtime ?? u.registered?.['#text']}:D>`, u.realname ? `${u.realname} (${u.name})` : u.name)
        .setURL(u.url).setThumbnail(lfm.image(u.image))
        .addFields(
          ...(u.artist_count ? [{ name: 'artists', value: num(u.artist_count), inline: true }] : []),
          ...(u.album_count ? [{ name: 'albums', value: num(u.album_count), inline: true }] : []),
          ...(u.track_count ? [{ name: 'tracks', value: num(u.track_count), inline: true }] : []),
          ...(u.country && u.country !== 'None' ? [{ name: 'country', value: u.country, inline: true }] : []),
        );
      const ta = arr(top?.topartists?.artist);
      if (ta.length) e.addFields({ name: 'top artists', value: ta.map((a) => `${a.name} (${num(a.playcount)})`).join(' ・ ') });
      if (np) e.addFields({ name: np['@attr']?.nowplaying === 'true' ? 'listening now' : 'last played', value: `${np.name} — ${aname(np.artist)}` });
      await i.editReply({ embeds: [e] });
    }),
  },

  {
    data: new SlashCommandBuilder().setName('lastfm').setDescription('link to your last.fm profile')
      .addUserOption(userOpt),
    async execute(i) {
      const t = await target(i);
      if (!t) return;
      await i.reply({ embeds: [embeds.make(colors.main, `[open ${t.name} on last.fm](https://www.last.fm/user/${encodeURIComponent(t.name)})`, `last.fm ・ ${shown(t, i)}`)] });
    },
  },

  ...[['artists', 'ta'], ['tracks', 'tt'], ['albums', 'tab']].map(([kind]) => ({
    data: new SlashCommandBuilder().setName(`top${kind}`).setDescription(`your top ${kind}`)
      .addStringOption(periodOpt).addUserOption(userOpt),
    execute: withFm(async (i, t) => {
      const key = i.options.getString('period') ?? 'alltime';
      const r = await lfm.call(`user.getTop${kind[0].toUpperCase()}${kind.slice(1)}`, { user: t.name, period: PERIODS[key].api, limit: '10' });
      const list = arr(r[`top${kind}`]?.[kind.slice(0, -1)]);
      if (!list.length) return i.editReply({ embeds: [embeds.warn('no listening data for that period.')] });
      const body = list.map((x, n) => {
        const extra = kind === 'artists' ? '' : ` ・ ${aname(x.artist)}`;
        return `**${n + 1}.** ${x.name}${extra}\n-# ${num(x.playcount)} plays`;
      }).join('\n');
      await i.editReply({ embeds: [embeds.make(colors.main, body, `top ${kind} ・ ${shown(t, i)}`).setFooter({ text: PERIODS[key].label })] });
    }),
  })),

  {
    data: new SlashCommandBuilder().setName('chart').setDescription('an album cover chart of your top albums')
      .addStringOption((o) => o.setName('size').setDescription('grid size (default 3x3)')
        .addChoices(...['2x2', '3x3', '4x4', '5x5'].map((s) => ({ name: s, value: s }))))
      .addStringOption(periodOpt).addUserOption(userOpt),
    execute: withFm(async (i, t) => {
      const size = Number((i.options.getString('size') ?? '3x3')[0]);
      const key = i.options.getString('period') ?? 'monthly';
      const r = await lfm.call('user.getTopAlbums', { user: t.name, period: PERIODS[key].api, limit: String(size * size) });
      const albums = arr(r.topalbums?.album).map((a) => ({ name: a.name, artist: aname(a.artist), plays: num(a.playcount), image: lfm.image(a.image) }));
      if (!albums.length) return i.editReply({ embeds: [embeds.warn('no albums found for that period.')] });
      const png = await renderChart(albums, size);
      await i.editReply({ content: `**${shown(t, i)}**'s ${size}x${size} album chart ・ ${PERIODS[key].label}`, files: [new AttachmentBuilder(png, { name: 'novi-chart.png' })] });
    }),
  },

  // ---- who knows (server leaderboards for an artist / album / track) ----
  ...[['artist', 'whoknows', 'wk'], ['album', 'whoknowsalbum', 'wka'], ['track', 'whoknowstrack', 'wkt']].map(([kind, name]) => ({
    data: new SlashCommandBuilder().setName(name).setDescription(`who in this server listens to a ${kind}`)
      .addStringOption((o) => o.setName('query').setDescription(kind === 'artist' ? 'artist (default: what you\'re playing)' : `artist | ${kind} (default: what you're playing)`).setMaxLength(120)),
    execute: withFm(async (i, t) => {
      let artist, item;
      const q = i.options.getString('query');
      if (q) {
        if (kind === 'artist') artist = q.trim();
        else {
          const [a, n] = q.split('|').map((s) => s.trim());
          if (!a || !n) return i.editReply({ embeds: [embeds.error(`use the format \`artist | ${kind}\``)] });
          [artist, item] = [a, n];
        }
      } else {
        const cur = arr((await lfm.call('user.getRecentTracks', { user: t.name, limit: '1' })).recenttracks?.track)[0];
        if (!cur) return i.editReply({ embeds: [embeds.warn("you haven't scrobbled anything yet.")] });
        artist = aname(cur.artist);
        item = kind === 'album' ? cur.album?.['#text'] : cur.name;
        if (kind === 'album' && !item) return i.editReply({ embeds: [embeds.warn("the song you're playing has no album info.")] });
      }

      const lookup = async (username, a, it) => {
        if (kind === 'artist') { const r = (await lfm.call('artist.getInfo', { artist: a, username, autocorrect: '1' })).artist; return { name: r.name, plays: Number(r.stats?.userplaycount ?? 0) }; }
        if (kind === 'album') { const r = (await lfm.call('album.getInfo', { artist: a, album: it, username, autocorrect: '1' })).album; return { name: r.name, artist: r.artist, plays: Number(r.userplaycount ?? 0) }; }
        const r = (await lfm.call('track.getInfo', { artist: a, track: it, username, autocorrect: '1' })).track; return { name: r.name, artist: aname(r.artist), plays: Number(r.userplaycount ?? 0) };
      };

      const self = await lookup(t.name, artist, item);
      const ids = Object.keys(links()).slice(0, 100);
      const members = await i.guild.members.fetch({ user: ids }).catch(() => null);
      const found = [...(members?.values() ?? [])].filter((m) => core.user(m.id).prefs.privacy.whoknows !== false);
      const results = await lfm.pool(found, 5, async (m) => ({ m, plays: (await lookup(links()[m.id], self.artist ?? self.name, kind === 'artist' ? null : self.name)).plays }));
      const rows = results.filter((r) => r && r.plays > 0).sort((a, b) => b.plays - a.plays);
      const title = `who knows ${self.name}${self.artist ? ` — ${self.artist}` : ''}`;
      if (!rows.length) return i.editReply({ embeds: [embeds.warn(`nobody here has scrobbled **${self.name}** yet.`)] });

      const body = rows.slice(0, 10).map((r, n) => `${medals[n] ?? `**${n + 1}.**`} ${r.m.id === i.user.id ? `**${r.m.displayName}**` : r.m.displayName} ・ ${num(r.plays)} plays`).join('\n');
      const e = embeds.make(colors.main, body, title.slice(0, 250))
        .setFooter({ text: `${rows.length} listener${rows.length === 1 ? '' : 's'} ・ ${num(rows.reduce((a, r) => a + r.plays, 0))} total plays` });
      if (kind !== 'artist') { const art = await lfm.cover(self.artist, kind === 'album' ? self.name : self.artist); if (art) e.setThumbnail(art); }
      await i.editReply({ embeds: [e] });
    }),
  })),


  // ---- /fmstats: artist / track / album info, taste comparison, weekly & monthly reports ----
  {
    shortcuts: { artist: 'artist', track: 'track', album: 'album', taste: 'taste', weeklyreport: 'weekly', monthlyreport: 'monthly' },
    data: new SlashCommandBuilder().setName('fmstats').setDescription('last.fm: artist, track & album info, taste and reports')
      .addSubcommand((s) => s.setName('artist').setDescription('info about an artist (default: what you are playing)')
        .addStringOption((o) => o.setName('name').setDescription('artist name').setMaxLength(80)))
      .addSubcommand((s) => s.setName('track').setDescription('info about a track — "artist | track"')
        .addStringOption((o) => o.setName('name').setDescription('artist | track').setMaxLength(160)))
      .addSubcommand((s) => s.setName('album').setDescription('info about an album — "artist | album"')
        .addStringOption((o) => o.setName('name').setDescription('artist | album').setMaxLength(160)))
      .addSubcommand((s) => s.setName('taste').setDescription('how similar your music taste is to someone else')
        .addUserOption((o) => o.setName('user').setDescription('who? (mention, id or lfm:username — last.fm)').setRequired(true)))
      .addSubcommand((s) => s.setName('weekly').setDescription('your listening report for the last 7 days').addUserOption(userOpt))
      .addSubcommand((s) => s.setName('monthly').setDescription('your listening report for the last 30 days').addUserOption(userOpt))
      .addSubcommand((s) => s.setName('help').setDescription('show the Last.fm stats help page')),
    execute: async (i, client) => {
      if (i.options.getSubcommand() === 'help') return openCmdHelp(i, client, 'fmstats');
      return withFm(async (i, t) => {
      const sub = i.options.getSubcommand();
      const strip = (html) => String(html ?? '').replace(/<a [^>]*>.*?<\/a>/gi, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      const nowPlaying = async () => arr((await lfm.call('user.getRecentTracks', { user: t.name, limit: '1' })).recenttracks?.track)[0];

      if (sub === 'artist') {
        let name = i.options.getString('name')?.trim();
        if (!name) { const cur = await nowPlaying(); if (!cur) return i.editReply({ embeds: [embeds.warn('nothing is playing — give me an artist name.')] }); name = aname(cur.artist); }
        const a = (await lfm.call('artist.getInfo', { artist: name, username: t.name, autocorrect: '1' })).artist;
        const bio = strip(a.bio?.summary).slice(0, 380);
        return i.editReply({ embeds: [embeds.make(colors.main, bio || 'no bio available.', a.name).setURL(a.url).addFields(
          { name: 'your plays', value: num(a.stats?.userplaycount ?? 0), inline: true }, { name: 'listeners', value: num(a.stats?.listeners), inline: true }, { name: 'total plays', value: num(a.stats?.playcount), inline: true },
          ...(arr(a.tags?.tag).length ? [{ name: 'tags', value: arr(a.tags.tag).slice(0, 5).map((x) => x.name).join(' ・ ') }] : []),
        ).setFooter({ text: 'via last.fm' })] });
      }

      if (sub === 'track' || sub === 'album') {
        let artist, item; const q = i.options.getString('name');
        if (q) { [artist, item] = q.split('|').map((s) => s.trim()); if (!artist || !item) return i.editReply({ embeds: [embeds.error(`use the format \`artist | ${sub}\``)] }); }
        else { const cur = await nowPlaying(); if (!cur) return i.editReply({ embeds: [embeds.warn('nothing is playing — give me "artist | name".')] }); artist = aname(cur.artist); item = sub === 'track' ? cur.name : cur.album?.['#text']; if (!item) return i.editReply({ embeds: [embeds.warn('that song has no album info.')] }); }
        if (sub === 'track') {
          const r = (await lfm.call('track.getInfo', { artist, track: item, username: t.name, autocorrect: '1' })).track;
          const art = r.album ? lfm.image(r.album.image) ?? await lfm.cover(aname(r.artist), r.album.title) : null;
          const e = embeds.make(colors.main, `**${aname(r.artist)}**${r.album ? `\n${r.album.title}` : ''}`, r.name).setURL(r.url).addFields(
            { name: 'your plays', value: num(r.userplaycount ?? 0), inline: true }, { name: 'listeners', value: num(r.listeners), inline: true }, { name: 'total plays', value: num(r.playcount), inline: true }).setFooter({ text: 'via last.fm' });
          if (art) e.setThumbnail(art);
          return i.editReply({ embeds: [e] });
        }
        const r = (await lfm.call('album.getInfo', { artist, album: item, username: t.name, autocorrect: '1' })).album;
        const tracks = arr(r.tracks?.track), art = lfm.image(r.image) ?? await lfm.cover(r.artist, r.name);
        const e = embeds.make(colors.main, `**${r.artist}**\n${tracks.slice(0, 8).map((x, n) => `${n + 1}. ${x.name}`).join('\n')}${tracks.length > 8 ? `\n…and ${tracks.length - 8} more` : ''}`, r.name).setURL(r.url).addFields(
          { name: 'your plays', value: num(r.userplaycount ?? 0), inline: true }, { name: 'listeners', value: num(r.listeners), inline: true }, { name: 'tracks', value: `${tracks.length}`, inline: true }).setFooter({ text: 'via last.fm' });
        if (art) e.setThumbnail(art);
        return i.editReply({ embeds: [e] });
      }

      if (sub === 'taste') {
        const other = i.options.getUser('user', true), oname = other.lfm ?? links()[other.id];
        if (!oname) return i.editReply({ embeds: [embeds.error(`**${other.username ?? other.lfm}** hasn't linked last.fm.`)] });
        const [A, B] = await Promise.all([lfm.call('user.getTopArtists', { user: t.name, period: 'overall', limit: '100' }), lfm.call('user.getTopArtists', { user: oname, period: 'overall', limit: '100' })]);
        const ma = new Map(arr(A.topartists?.artist).map((a) => [a.name.toLowerCase(), { n: a.name, p: Number(a.playcount) }]));
        const mb = new Map(arr(B.topartists?.artist).map((a) => [a.name.toLowerCase(), { n: a.name, p: Number(a.playcount) }]));
        const shared = [...ma.keys()].filter((k) => mb.has(k));
        let dot = 0, na = 0, nb = 0;
        for (const [k, v] of ma) { na += v.p ** 2; if (mb.has(k)) dot += v.p * mb.get(k).p; }
        for (const v of mb.values()) nb += v.p ** 2;
        const score = na && nb ? Math.round((dot / Math.sqrt(na * nb)) * 100) : 0;
        const top = shared.map((k) => ({ n: ma.get(k).n, w: Math.min(ma.get(k).p, mb.get(k).p) })).sort((x, y) => y.w - x.w).slice(0, 6);
        return i.editReply({ embeds: [embeds.make(colors.peach, `**${score}%** match ${core.bar(score / 100, 12)}\n${shared.length} shared artists among your top 100\n\n${top.length ? `**you both love**\n${top.map((x) => `• ${x.n}`).join('\n')}` : 'no overlap yet — time to swap recommendations ♡'}`, `🎵 ${shown(t, i)} × ${other.username ?? oname}`)] });
      }

      // weekly / monthly report
      const p = sub === 'weekly' ? PERIODS.weekly : PERIODS.monthly;
      const [ar, tr, al, total] = await Promise.all([
        lfm.call('user.getTopArtists', { user: t.name, period: p.api, limit: '5' }), lfm.call('user.getTopTracks', { user: t.name, period: p.api, limit: '5' }),
        lfm.call('user.getTopAlbums', { user: t.name, period: p.api, limit: '3' }),
        lfm.call('user.getRecentTracks', { user: t.name, from: String(Math.floor(Date.now() / 1000) - p.days * 86400), limit: '1' }),
      ]);
      const list = (rows, f) => arr(rows).map((x, n) => `${n + 1}. ${f(x)} ・ ${num(x.playcount)}`).join('\n') || '—';
      return i.editReply({ embeds: [embeds.make(colors.main, `**${num(total.recenttracks?.['@attr']?.total)}** scrobbles in the ${p.label}`, `📅 ${sub} report ・ ${shown(t, i)}`).addFields(
        { name: 'top artists', value: list(ar.topartists?.artist, (x) => x.name) },
        { name: 'top tracks', value: list(tr.toptracks?.track, (x) => `${x.name} — ${aname(x.artist)}`).slice(0, 1000) },
        { name: 'top albums', value: list(al.topalbums?.album, (x) => `${x.name} — ${aname(x.artist)}`).slice(0, 1000) },
      )] });
    })(i, client);
    },
  },
  {
    data: new SlashCommandBuilder().setName('scrobbleleaderboard').setDescription('who has the most scrobbles in this server'),
    execute: withFm(async (i) => {
      const ids = Object.keys(links()).slice(0, 100);
      const members = await i.guild.members.fetch({ user: ids }).catch(() => null);
      const found = [...(members?.values() ?? [])].filter((m) => core.user(m.id).prefs.privacy.whoknows !== false);
      if (!found.length) return i.editReply({ embeds: [embeds.warn('nobody here has linked last.fm yet — use `/login`!')] });
      const res = await lfm.pool(found, 5, async (m) => ({ m, plays: Number((await lfm.call('user.getInfo', { user: links()[m.id] })).user.playcount) }));
      const rows = res.filter(Boolean).sort((a, b) => b.plays - a.plays).slice(0, 10);
      await i.editReply({ embeds: [embeds.make(colors.main, rows.map((r, n) => `${medals[n] ?? `**${n + 1}.**`} ${r.m.displayName} ・ ${num(r.plays)} scrobbles`).join('\n'), `scrobble leaderboard ・ ${i.guild.name}`)] });
    }, { needsTarget: false }),
  },
];

module.exports = { category: 'music', commands };
