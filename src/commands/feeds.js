/** creator feeds + link reposter (staff, prefix-only)
 *
 *  /feeds add|remove|list|message|role|check|status — track creators on
 *  YouTube, Kick, TikTok, Subreddit, SoundCloud and Pinterest. A sweep
 *  every 10 minutes posts new uploads / posts / pins (and Kick going live)
 *  to the channel each feed was added to. Twitch, Instagram and X have no
 *  keyless feed, so they can't be added — see /feeds status.
 *  /reposter toggle|delete|suppress|embed|status — when someone drops a
 *  TikTok / X / Instagram / YouTube link, repost it as a card with the
 *  video, caption and a watch link. Off by default; turn it on per server.
 *
 *  no index.js wiring needed: the loader auto-registers this file's events —
 *  ClientReady arms the feed sweep, MessageCreate does the auto-reposting
 *  (lib/feeds.js). Module keys are `feeds` and `reposter` (proposed in the
 *  Batch 2 report — the integration agent adds them to modules.js; until
 *  then isModuleOn() defaults them on, so the explicit gates below are
 *  no-ops rather than blockers).
 */
const { SlashCommandBuilder, ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { isModuleOn } = require('../lib/modules');
const { openCmdHelp, CMD_HELP } = require('../lib/menu');
const feedsLib = require('../lib/feeds');

const eph = MessageFlags.Ephemeral;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const platformOpt = (o, desc) => o.setName('platform').setDescription(desc)
  .addChoices(...feedsLib.platformChoices).setRequired(true);
const creatorOpt = (o, desc) => o.setName('creator').setDescription(desc).setMaxLength(200).setRequired(true);
const on = (b) => (b ? '`on`' : '`off`');

const ok = (i, m) => i.reply({ embeds: [embeds.success(m)] });
const bad = (i, m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

/** paged help once the integration agent wires CMD_HELP in; a plain embed until then */
async function showHelp(i, client, key, title, lines) {
  if (CMD_HELP[key]) return openCmdHelp(i, client, key);
  return i.reply({ embeds: [embeds.base(lines.join('\n'), title)] });
}

const moduleOff = (i, key) => i.reply({
  embeds: [embeds.warn(`the **${key === 'feeds' ? 'Creator feeds' : 'Link reposter'}** module is turned off in this server — a staff member can turn it on with \`n!setup\``)],
  flags: eph,
});

const feedLine = (f) => {
  const p = feedsLib.PLATFORM.get(f.platform);
  const role = f.roleId ? ` ・ <@&${f.roleId}>` : '';
  const state = f.paused ? ' ・ ⏸ paused (kept failing — remove and re-add it)' : (f.fails ? ` ・ ⚠ ${f.fails} failed check${f.fails === 1 ? '' : 's'}` : '');
  const last = f.lastAt ? ` ・ last post <t:${Math.floor(f.lastAt / 1000)}:R>` : ' ・ primed — nothing new yet';
  const msg = f.message ? `\n-# message: “${f.message.slice(0, 80)}${f.message.length > 80 ? '…' : ''}”` : '';
  return `${p?.emoji ?? '✦'} **${p?.name ?? f.platform}** ・ ${f.label}${role}\n-# <#${f.channelId}>${last}${state}${msg}`;
};

const commands = [
  {
    aliases: ['feed'],
    shortcuts: { 'feed-list': 'list' },
    defaultSub: 'list',
    slash: false,
    data: new SlashCommandBuilder().setName('feeds').setDescription('track creators — get pinged when they post')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the creator feeds help page'))
      .addSubcommand((s) => s.setName('add').setDescription('track a creator in a channel')
        .addStringOption((o) => platformOpt(o, 'where they post'))
        .addStringOption((o) => creatorOpt(o, 'handle, channel link, channel id (UC…), or r/subreddit name'))
        .addChannelOption((o) => o.setName('channel').setDescription('channel for the notifications').addChannelTypes(...TEXT).setRequired(true)))
      .addSubcommand((s) => s.setName('remove').setDescription('stop tracking a creator')
        .addStringOption((o) => platformOpt(o, 'where they post'))
        .addStringOption((o) => creatorOpt(o, 'the creator you added')))
      .addSubcommand((s) => s.setName('list').setDescription('see every creator feed in this server'))
      .addSubcommand((s) => s.setName('message').setDescription('custom ping message for a feed ({creator} {title} {link} work)')
        .addStringOption((o) => platformOpt(o, 'where they post'))
        .addStringOption((o) => creatorOpt(o, 'the creator'))
        .addStringOption((o) => o.setName('message').setDescription('the message — or "clear" for the default').setMaxLength(300).setRequired(true)))
      .addSubcommand((s) => s.setName('role').setDescription('role to ping when a feed posts (leave it out to clear it)')
        .addStringOption((o) => platformOpt(o, 'where they post'))
        .addStringOption((o) => creatorOpt(o, 'the creator'))
        .addRoleOption((o) => o.setName('role').setDescription('role to ping')))
      .addSubcommand((s) => s.setName('check').setDescription('check all feeds right now and post anything new'))
      .addSubcommand((s) => s.setName('status').setDescription('feed counts, sweep timing, and which platforms work')),

    async execute(i, client) {
      if (!isModuleOn(i.guild.id, 'feeds')) return moduleOff(i, 'feeds');
      const sub = i.options.getSubcommand();
      if (sub === 'help') {
        return showHelp(i, client, 'feeds', '✦ creator feeds', [
          'Track creators and get pinged when they post — YouTube uploads, TikTok videos, Kick going live, new subreddit posts, SoundCloud tracks and Pinterest pins.',
          '',
          '`n!feeds add youtube @name #videos`',
          '-# add a feed — YouTube takes a channel link, @handle, or channel ID (UC…)',
          '`n!feeds add subreddit cats #videos`',
          '-# just the subreddit name, no r/',
          '`n!feeds list`',
          '-# every feed in this server',
          '`n!feeds message youtube @name {creator} just uploaded! {link}`',
          '-# custom ping message — {creator} {title} {link} work, or `clear` for the default',
          '`n!feeds role youtube @name @fans`',
          '-# ping a role when they post (leave the role out to clear it)',
          '`n!feeds remove youtube @name` ・ `n!feeds check` ・ `n!feeds status`',
          '-# stop a feed ・ check everything now ・ counts and which platforms work',
          '',
          '-# feeds are checked every 10 minutes — new posts only, nothing old gets reposted',
          '-# Twitch, Instagram and X have no keyless feed, so they can\'t be added',
        ]);
      }

      const cfg = feedsLib.feedsCfg(i.guild.id);

      if (sub === 'list') {
        if (!cfg.feeds.length) {
          return i.reply({ embeds: [embeds.base('no creator feeds yet — add one with `n!feeds add`\n-# e.g. `n!feeds add youtube @name #videos`', `✦ creator feeds (0/${feedsLib.MAX_FEEDS})`)] });
        }
        return i.reply({ embeds: [embeds.base(`${cfg.feeds.map(feedLine).join('\n')}\n-# checked every 10 minutes ・ new posts only`, `✦ creator feeds (${cfg.feeds.length}/${feedsLib.MAX_FEEDS})`)] });
      }

      if (sub === 'status') {
        const live = feedsLib.PLATFORMS.filter((p) => p.supported !== false);
        const skipped = feedsLib.PLATFORMS.filter((p) => p.supported === false);
        const paused = cfg.feeds.filter((f) => f.paused).length;
        return i.reply({
          embeds: [embeds.base(
            [
              `feeds ・ **${cfg.feeds.length}**/${feedsLib.MAX_FEEDS}${paused ? ` ・ ${paused} paused` : ''}`,
              `sweep ・ every 10 minutes`,
              '',
              `**works** ・ ${live.map((p) => `${p.emoji} ${p.name}`).join(', ')}`,
              ...live.filter((p) => p.note).map((p) => `-# ${p.name}: ${p.note}`),
              '',
              `**can't be added** ・ ${skipped.map((p) => p.name).join(', ')}`,
              ...skipped.map((p) => `-# ${p.name} — ${p.reason}`),
            ].join('\n'),
            '✦ creator feeds',
          )],
        });
      }

      if (sub === 'check') {
        await i.deferReply();
        const stats = await feedsLib.sweepGuild(client, i.guild.id);
        return i.editReply({
          embeds: [embeds.success(
            stats.checked
              ? `checked **${stats.checked}** feed${stats.checked === 1 ? '' : 's'} — posted **${stats.posted}** new item${stats.posted === 1 ? '' : 's'}${stats.failed ? `, ${stats.failed} failed to load` : ''}${stats.paused ? `, ${stats.paused} auto-paused after too many failures` : ''}`
              : 'no feeds to check yet — add one with `n!feeds add`',
          )],
        });
      }

      // add / remove / message / role all need a platform + creator
      const platform = i.options.getString('platform', true);
      const creatorRaw = i.options.getString('creator', true);
      const p = feedsLib.PLATFORM.get(platform);
      if (p?.supported === false) return bad(i, p.reason);

      if (sub === 'add') {
        if (cfg.feeds.length >= feedsLib.MAX_FEEDS) return bad(i, `you can have up to ${feedsLib.MAX_FEEDS} feeds per server.`);
        const channel = i.options.getChannel('channel', true);
        const perms = channel.permissionsFor?.(i.guild.members.me);
        if (perms && !perms.has('SendMessages')) return bad(i, `i can't send messages in <#${channel.id}> — give me permission there first.`);
        await i.deferReply();
        let resolved;
        try {
          resolved = await feedsLib.resolveCreator(platform, creatorRaw);
        } catch (err) {
          return i.editReply({ embeds: [embeds.error(err.message)] });
        }
        const key = feedsLib.normalizeKey(platform, resolved.creator);
        if (cfg.feeds.some((f) => f.platform === platform && feedsLib.normalizeKey(platform, f.creator) === key)) {
          return i.editReply({ embeds: [embeds.error(`**${resolved.label}** is already tracked on ${p.name} — see it with \`n!feeds list\``)] });
        }
        const feed = {
          id: `${platform}:${key}`, platform, creator: resolved.creator, label: resolved.label,
          feedUrl: resolved.feedUrl ?? undefined, channelId: channel.id, roleId: null, message: null,
          lastId: null, lastAt: 0, fails: 0, paused: false, createdBy: i.user.id, createdAt: Date.now(),
        };
        // prime: read the feed once so only *new* posts get announced — and
        // prove the feed actually loads before we store it
        try {
          const { items } = await feedsLib.checkFeed(feed);
          if (items.length) { feed.lastId = items[0].id; feed.lastAt = Date.now(); }
        } catch (err) {
          return i.editReply({ embeds: [embeds.error(`i couldn't read that ${p.name} feed (${err.message}) — check the name and try again`)] });
        }
        cfg.feeds.push(feed);
        db.save();
        return i.editReply({
          embeds: [embeds.success(`now tracking **${resolved.label}** on ${p.emoji} ${p.name} — new posts go to <#${channel.id}>\n-# checked every 10 minutes ・ set a ping role with \`n!feeds role ${platform} ${resolved.label} @role\``)],
        });
      }

      const key = feedsLib.normalizeKey(platform, creatorRaw);
      const feed = cfg.feeds.find((f) => f.platform === platform && feedsLib.normalizeKey(platform, f.creator) === key);
      if (!feed) return bad(i, `i'm not tracking **${creatorRaw}** on ${p.name} — check the name with \`n!feeds list\``);

      if (sub === 'remove') {
        cfg.feeds.splice(cfg.feeds.indexOf(feed), 1);
        db.save();
        return ok(i, `stopped tracking **${feed.label}** on ${p.name}`);
      }

      if (sub === 'message') {
        const text = i.options.getString('message', true);
        feed.message = text.toLowerCase() === 'clear' ? null : text;
        db.save();
        return ok(i, feed.message
          ? `**${feed.label}** on ${p.name} will now ping with:\n“${feed.message}”\n-# {creator} {title} {link} get filled in when it posts`
          : `**${feed.label}** on ${p.name} is back to the default message`);
      }

      if (sub === 'role') {
        const role = i.options.getRole('role');
        feed.roleId = role?.id ?? null;
        db.save();
        return ok(i, role
          ? `i'll ping <@&${role.id}> when **${feed.label}** posts on ${p.name}`
          : `no more role ping for **${feed.label}** on ${p.name}`);
      }
      return null;
    },
  },

  {
    aliases: ['rpo', 'autorepost'],
    defaultSub: 'status',
    slash: false,
    data: new SlashCommandBuilder().setName('reposter').setDescription('auto-repost TikTok / X / Instagram / YouTube links as cards')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the link reposter help page'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn the auto-reposter on or off')
        .addBooleanOption((o) => o.setName('on').setDescription('on or off (leave out to flip it)')))
      .addSubcommand((s) => s.setName('delete').setDescription('delete the original message after reposting')
        .addBooleanOption((o) => o.setName('on').setDescription('on or off (leave out to flip it)')))
      .addSubcommand((s) => s.setName('suppress').setDescription('hide Discord\'s own preview on the original message')
        .addBooleanOption((o) => o.setName('on').setDescription('on or off (leave out to flip it)')))
      .addSubcommand((s) => s.setName('embed').setDescription('show the caption card (off = video alone, just the file + watch link)')
        .addBooleanOption((o) => o.setName('on').setDescription('on or off (leave out to flip it)')))
      .addSubcommand((s) => s.setName('status').setDescription('see the auto-reposter settings')),

    async execute(i, client) {
      if (!isModuleOn(i.guild.id, 'reposter')) return moduleOff(i, 'reposter');
      const sub = i.options.getSubcommand();
      const cfg = feedsLib.reposterCfg(i.guild.id);

      if (sub === 'help') {
        return showHelp(i, client, 'reposter', '✦ link reposter', [
          'When someone drops a TikTok, X, Instagram or YouTube link, I repost it as a card with the video, caption and a watch link.',
          '',
          '`n!reposter toggle on`',
          '-# turn the auto-reposter on (it starts off)',
          '`n!reposter delete on`',
          '-# delete the original message after reposting',
          '`n!reposter suppress on`',
          '-# hide Discord\'s own preview on the original message',
          '`n!reposter embed off`',
          '-# video alone — no caption card, just the file + watch link',
          '`n!reposter status`',
          '-# see the current settings',
          '',
          '-# TikTok and X repost fully. Instagram and YouTube videos need a downloader that isn\'t set up here — Instagram falls back to a discord-friendly link, YouTube is left alone (its own preview already works)',
          '-# if a video can\'t be fetched, the original message is never deleted or hidden',
        ]);
      }

      if (sub === 'status') {
        return i.reply({
          embeds: [embeds.base(
            [
              `auto-reposter ・ ${on(cfg.enabled)}`,
              `delete original ・ ${on(cfg.deleteOriginal)}`,
              `suppress preview ・ ${on(cfg.suppressEmbed)}`,
              `caption card ・ ${on(!cfg.embedOff)}${cfg.embedOff ? ' (video alone)' : ''}`,
              '',
              '-# reposts TikTok, X, Instagram and YouTube links as a card with the video, caption and a watch link',
              '-# TikTok + X work fully; Instagram falls back to a friendly link, YouTube is left alone — neither is faked',
              `-# the manual command is still there too: \`n!repost <link>\`${db.guild(i.guild.id).repost.enabled ? '' : ' (currently turned off in this server)'}`,
            ].join('\n'),
            '✦ link reposter',
          )],
        });
      }

      // toggle / delete / suppress / embed — boolean flips when omitted
      const want = i.options.getBoolean('on');
      if (sub === 'toggle') {
        cfg.enabled = want ?? !cfg.enabled;
        db.save();
        return ok(i, cfg.enabled
          ? 'auto-reposter is now **on** — TikTok, X, Instagram and YouTube links get reposted as cards'
          : 'auto-reposter is now **off**');
      }
      if (sub === 'delete') {
        cfg.deleteOriginal = want ?? !cfg.deleteOriginal;
        db.save();
        return ok(i, cfg.deleteOriginal
          ? 'i\'ll **delete** the original message after reposting it'
          : 'i\'ll **keep** the original message after reposting it');
      }
      if (sub === 'suppress') {
        cfg.suppressEmbed = want ?? !cfg.suppressEmbed;
        db.save();
        return ok(i, cfg.suppressEmbed
          ? 'i\'ll **hide** Discord\'s own preview on the original message'
          : 'i\'ll **leave** Discord\'s own preview on the original message');
      }
      // embed
      cfg.embedOff = !(want ?? !cfg.embedOff);
      db.save();
      return ok(i, cfg.embedOff
        ? 'caption card is **off** — reposts will be the video alone, with a watch link'
        : 'caption card is **on** — reposts will show the video, caption and stats');
    },
  },
];

module.exports = { category: 'staff', commands, events: feedsLib.events, register: feedsLib.register };
