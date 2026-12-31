/**
 * Highlight — personal keyword alerts (`n!highlight …`, also `n!hl …`).
 * Any member can watch their own keywords: when someone else says one
 * anywhere in this server, the watcher gets a DM about it.
 *
 *   n!highlight add zpv          — watch a keyword (whole-word match only)
 *   n!highlight remove zpv       — stop watching it
 *   n!highlight list             — your keywords + ignore lists
 *   n!highlight reset confirm    — delete all your keywords and ignores
 *   n!highlight ignore add       — ignore a member, channel or role as a source
 *   n!highlight ignore remove    — stop ignoring one
 *   n!highlight ignore list      — see what you ignore
 *
 * Keywords and ignore lists are personal (per member, per server), not
 * server-wide. The listener itself lives in lib/highlight.js and is wired
 * through the `events` export below (picked up by lib/loader.js — no
 * shared-file edits). Module gate: the `highlight` module (Community).
 */
const { SlashCommandBuilder, MessageFlags, Events, ChannelType } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const highlight = require('../lib/highlight');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread];

const fmtList = (items, empty) => (items?.length ? items.map((x) => `\`${x}\``).join(' ') : empty);

function listEmbed(ent) {
  const ignores = [
    ...(ent.ignoreUsers ?? []).map((id) => `<@${id}>`),
    ...(ent.ignoreChannels ?? []).map((id) => `<#${id}>`),
    ...(ent.ignoreRoles ?? []).map((id) => `<@&${id}>`),
  ];
  return embeds.base(
    [
      `**keywords (${(ent.keywords ?? []).length}/${highlight.MAX_KEYWORDS})**`,
      fmtList(ent.keywords, 'none yet — add one with `n!highlight add <word>`'),
      '',
      `**ignored (${ignores.length})**`,
      ignores.length ? ignores.join(' ') : 'nobody and nothing — `n!highlight ignore add` to skip a member, channel or role',
      '',
      '-# you get one DM per message, only for keywords said by someone else',
    ].join('\n'),
    '✦ your highlights',
  );
}

const commands = [
  {
    slash: false,
    data: new SlashCommandBuilder().setName('highlight').setDescription('get a DM when someone says one of your keywords')
      .addSubcommand((s) => s.setName('help').setDescription('show the highlight help page'))
      .addSubcommand((s) => s.setName('add').setDescription('watch a keyword — you get a DM when someone says it')
        .addStringOption((o) => o.setName('keyword').setDescription('word or phrase to watch for (2-50 characters)').setRequired(true).setMaxLength(50)))
      .addSubcommand((s) => s.setName('remove').setDescription('stop watching a keyword')
        .addStringOption((o) => o.setName('keyword').setDescription('keyword to remove').setRequired(true).setMaxLength(50)))
      .addSubcommand((s) => s.setName('list').setDescription('see your keywords and ignore lists'))
      .addSubcommand((s) => s.setName('reset').setDescription('delete all your keywords and ignore lists in this server')
        .addStringOption((o) => o.setName('confirm').setDescription('type confirm to go ahead')))
      .addSubcommandGroup((g) => g.setName('ignore').setDescription('ignore a member, channel or role as a highlight source')
        .addSubcommand((s) => s.setName('add').setDescription('ignore a member, channel or role')
          .addUserOption((o) => o.setName('user').setDescription('member to ignore'))
          .addChannelOption((o) => o.setName('channel').setDescription('channel to ignore').addChannelTypes(...TEXT))
          .addRoleOption((o) => o.setName('role').setDescription('role to ignore')))
        .addSubcommand((s) => s.setName('remove').setDescription('stop ignoring a member, channel or role')
          .addUserOption((o) => o.setName('user').setDescription('member to stop ignoring'))
          .addChannelOption((o) => o.setName('channel').setDescription('channel to stop ignoring').addChannelTypes(...TEXT))
          .addRoleOption((o) => o.setName('role').setDescription('role to stop ignoring')))
        .addSubcommand((s) => s.setName('list').setDescription('see what you ignore'))),
    aliases: ['hl'],

    async execute(i, client) {
      const group = i.options.getSubcommandGroup(false);
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'highlight');
      const ent = highlight.entry(i.guild.id, i.user.id);
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

      if (sub === 'list' && !group) return i.reply({ embeds: [listEmbed(ent)] });

      if (group === 'ignore') {
        if (sub === 'list') {
          const rows = [
            ...(ent.ignoreUsers ?? []).map((id) => `• member <@${id}>`),
            ...(ent.ignoreChannels ?? []).map((id) => `• channel <#${id}>`),
            ...(ent.ignoreRoles ?? []).map((id) => `• role <@&${id}>`),
          ];
          return i.reply({ embeds: [embeds.base(rows.length ? rows.join('\n') : 'nothing ignored yet — `n!highlight ignore add` to skip a member, channel or role', '🙈 ignored')] });
        }
        // add / remove — one or more of user / channel / role in a single call
        const targets = [
          ['user', i.options.getUser('user'), 'ignoreUsers', (id) => `<@${id}>`, 'member'],
          ['channel', i.options.getChannel('channel'), 'ignoreChannels', (id) => `<#${id}>`, 'channel'],
          ['role', i.options.getRole('role'), 'ignoreRoles', (id) => `<@&${id}>`, 'role'],
        ].filter(([, v]) => v);
        if (!targets.length) return bad('pick a `user`, `channel` or `role` to ignore.');
        const done = [], skipped = [];
        for (const [, v, key, fmt, label] of targets) {
          const list = (ent[key] ??= []);
          if (sub === 'add') {
            if (list.includes(v.id)) { skipped.push(`${fmt(v.id)} is already ignored`); continue; }
            if (list.length >= highlight.MAX_IGNORE) { skipped.push(`you can ignore up to ${highlight.MAX_IGNORE} ${label}s`); continue; }
            list.push(v.id);
            done.push(`ignoring ${label} ${fmt(v.id)}`);
          } else {
            const next = list.filter((id) => id !== v.id);
            if (next.length === list.length) { skipped.push(`${fmt(v.id)} wasn't ignored`); continue; }
            ent[key] = next;
            done.push(`no longer ignoring ${label} ${fmt(v.id)}`);
          }
        }
        db.save();
        const bits = [...done, ...skipped.map((s) => `⚠ ${s}`)];
        if (!done.length) return i.reply({ embeds: [embeds.error(bits.join('\n') || 'nothing changed.')], flags: eph });
        return i.reply({ embeds: [embeds.success(bits.join('\n'))] });
      }

      if (sub === 'reset') {
        const n = (ent.keywords?.length ?? 0)
          + (ent.ignoreUsers?.length ?? 0) + (ent.ignoreChannels?.length ?? 0) + (ent.ignoreRoles?.length ?? 0);
        if (!n) return i.reply({ embeds: [embeds.base('nothing to reset — you have no keywords or ignores in this server.', '✦ highlights')] });
        if (i.options.getString('confirm') !== 'confirm') {
          return i.reply({ embeds: [embeds.warn(`this deletes all **${ent.keywords.length}** keyword${ent.keywords.length === 1 ? '' : 's'} and your ignore lists in this server.\nrun \`n!highlight reset confirm\` to go ahead.`)] });
        }
        ent.keywords = []; ent.ignoreUsers = []; ent.ignoreChannels = []; ent.ignoreRoles = [];
        db.save();
        return i.reply({ embeds: [embeds.success('all your highlights in this server are gone.')] });
      }

      const keyword = highlight.normalizeKeyword(i.options.getString('keyword', true));
      if (sub === 'add') {
        if (!highlight.validKeyword(keyword)) return bad('keywords are 2-50 characters, letters, numbers, spaces, hyphens and apostrophes, and can’t start with the bot prefix.');
        if (ent.keywords.includes(keyword)) return bad(`you're already watching \`${keyword}\`.`);
        if (ent.keywords.length >= highlight.MAX_KEYWORDS) return bad(`you can watch up to ${highlight.MAX_KEYWORDS} keywords per server.`);
        ent.keywords.push(keyword);
        db.save();
        return i.reply({ embeds: [embeds.success(`watching \`${keyword}\` ♡\n-# i'll DM you when someone else says it — whole word only, so \`zpv\` won't fire on \`zpvfakes\``)] });
      }

      // remove
      const next = ent.keywords.filter((k) => k !== keyword);
      if (next.length === ent.keywords.length) return bad(`you're not watching \`${keyword}\`.`);
      ent.keywords = next;
      db.save();
      return i.reply({ embeds: [embeds.success(`stopped watching \`${keyword}\``)] });
    },
  },
];

module.exports = {
  category: 'community',
  commands,
  events: {
    [Events.MessageCreate]: (client, message) => highlight.handleMessage(client, message),
  },
};
