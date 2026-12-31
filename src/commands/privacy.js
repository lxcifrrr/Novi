/** n!privacy — Ofrenda-style privacy / data controls (prefix-only).
 *
 * Personal commands: anyone can run them, but only ever on their OWN
 * data — there is no user option anywhere in this command, every
 * lookup and delete is keyed to i.user.id.
 *
 *   n!privacy view              what NOVI stores about you, across servers
 *   n!privacy optout on | off   stop / resume passive tracking for you
 *   n!privacy delete here       erase your records in THIS server
 *   n!privacy delete global     erase your records everywhere + globally
 *
 * Deletion is two-step: run it once to see exactly what will go, run
 * it again with `confirm` on the end to actually delete it. Nothing is
 * deleted on the first run. Warnings / case log entries are staff
 * moderation records and are never deleted by this command.
 */
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const privacy = require('../lib/privacy');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');

const eph = MessageFlags.Ephemeral;

const OPT_OUT_COVERS = [
  'text xp + level-ups (chatting stops earning xp)',
  'voice xp (time in vc stops earning xp)',
  'message counters, chat streaks + per-user insights counts',
  'name history (username / nickname changes stop being recorded)',
].join('\n-# ・ ');
const OPT_OUT_NOT_COVERED = 'economy, ai chats, reminders, birthdays and anything else you start yourself still save when you use them — they only ever create data because you ran them. warnings and the case log are staff records and are never touched. use `n!privacy delete` to erase what is already stored.';

function guildName(client, gid) {
  return client.guilds?.cache.get(gid)?.name ?? 'a server';
}

function viewEmbed(i, client) {
  const uid = i.user.id;
  const s = privacy.summarize(uid);
  const lines = [
    `🔒 **tracking** ・ ${s.optedOut ? 'opted out — passive tracking is off for you' : 'on — NOVI tracks your xp, counters and name history as normal'}`,
    '',
  ];
  if (!s.guilds.length && !s.global.length) {
    lines.push('nothing stored about you yet ♡\n-# chat a little, use a command, or set a birthday — then it will show up here.');
  }
  for (const g of s.guilds.slice(0, 8)) {
    lines.push(`**${guildName(client, g.gid)}**`);
    for (const l of g.lines) lines.push(`-# ・ ${l}`);
  }
  if (s.guilds.length > 8) lines.push(`-# ・ …and ${s.guilds.length - 8} more server${s.guilds.length - 8 === 1 ? '' : 's'} with stored data`);
  if (s.global.length) {
    lines.push('', '**everywhere (your global profile)**');
    for (const l of s.global) lines.push(`-# ・ ${l}`);
  }
  lines.push('', '-# see what each thing is or erase it: `n!privacy optout` · `n!privacy delete`');
  return embeds.base(lines.join('\n'), `🔒 your data ・ ${i.user.username}`).setThumbnail(i.user.displayAvatarURL({ size: 128 }));
}

const commands = [
  {
    aliases: ['prv', 'mydata'],
    defaultSub: 'view',
    slash: false,
    data: new SlashCommandBuilder().setName('privacy').setDescription('see, pause or delete what novi stores about you')
      .addSubcommand((s) => s.setName('view').setDescription('see everything novi stores about you, across servers'))
      .addSubcommand((s) => s.setName('optout').setDescription('stop or resume passive tracking (xp, counters, name history)')
        .addStringOption((o) => o.setName('mode').setDescription('on = stop tracking me, off = track me again').setRequired(true)
          .addChoices({ name: 'on — stop tracking me', value: 'on' }, { name: 'off — track me again', value: 'off' })))
      .addSubcommand((s) => s.setName('delete').setDescription('erase your data — this server, or everywhere')
        .addStringOption((o) => o.setName('scope').setDescription('where to erase').setRequired(true)
          .addChoices({ name: 'here — just this server', value: 'here' }, { name: 'global — every server + your profile', value: 'global' }))
        .addStringOption((o) => o.setName('confirm').setDescription('type confirm to actually delete — nothing is deleted without it').setMaxLength(10)))
      .addSubcommand((s) => s.setName('help').setDescription('show the privacy help page')),

    async execute(i, client) {
      if (i.guildId && !isModuleOn(i.guildId, 'privacy')) {
        return i.reply({ embeds: [embeds.warn('the **Privacy** module is turned off in this server — a staff member can turn it on with `n!setup`')], flags: eph });
      }
      const sub = i.options.getSubcommand(), uid = i.user.id;

      if (sub === 'help') return openCmdHelp(i, client, 'privacy');

      if (sub === 'view') {
        return i.reply({ embeds: [viewEmbed(i, client)], flags: eph });
      }

      if (sub === 'optout') {
        const mode = i.options.getString('mode', true);
        if (mode !== 'on' && mode !== 'off') return i.reply({ embeds: [embeds.error('pick `on` or `off` — e.g. `n!privacy optout on`')], flags: eph });
        privacy.setOptedOut(uid, mode === 'on');
        if (mode === 'on') {
          return i.reply({ embeds: [embeds.success(`tracking is off for you from now on — this stops:\n-# ・ ${OPT_OUT_COVERS}\n\n-# ${OPT_OUT_NOT_COVERED}`)], flags: eph });
        }
        return i.reply({ embeds: [embeds.success('tracking is back on for you — xp, counters and name history will be recorded again ♡')], flags: eph });
      }

      // delete — two-step: first run previews, second run (with `confirm`) deletes
      const scope = i.options.getString('scope', true);
      if (scope !== 'here' && scope !== 'global') return i.reply({ embeds: [embeds.error('pick `here` or `global` — e.g. `n!privacy delete here`')], flags: eph });
      const gid = i.guildId;
      if (scope === 'here' && !gid) return i.reply({ embeds: [embeds.error('`delete here` needs a server — run it in the server you mean, or use `delete global`.')], flags: eph });

      const hereLabels = scope === 'here' ? privacy.describeGuildDeletion(gid, uid) : null;
      const globalLabels = scope === 'global' ? privacy.describeGlobalDeletion(uid) : null;
      const allGuildLabels = scope === 'global'
        ? Object.keys(db.all()).map((g) => ({ gid: g, removed: privacy.describeGuildDeletion(g, uid) })).filter((x) => x.removed.length)
        : [];
      const nothing = scope === 'here' ? !hereLabels.length : (!globalLabels.length && !allGuildLabels.length);
      if (nothing) {
        return i.reply({ embeds: [embeds.info(scope === 'here' ? 'nothing stored about you in this server — nothing to delete ♡' : 'nothing stored about you anywhere — nothing to delete ♡')], flags: eph });
      }

      if (i.options.getString('confirm') !== 'confirm') {
        const lines = scope === 'here'
          ? [`this will erase, in **${guildName(client, gid)}**:`, ...hereLabels.map((l) => `-# ・ ${l}`)]
          : ['this will erase, **everywhere**:',
            ...allGuildLabels.flatMap((x) => [`**${guildName(client, x.gid)}**`, ...x.removed.map((l) => `-# ・ ${l}`)]),
            ...(globalLabels.length ? ['', '**your global profile**:', ...globalLabels.map((l) => `-# ・ ${l}`)] : [])];
        lines.push('', '⚠️ **this can\'t be undone** — your xp, money, streaks and achievements in the deleted places go with it.');
        lines.push('warnings and the case log stay — they are staff moderation records.');
        lines.push(`-# to go ahead, run it again with \`confirm\` on the end: \`n!privacy delete ${scope} confirm\``);
        return i.reply({ embeds: [embeds.warn(lines.join('\n'))], flags: eph });
      }

      if (scope === 'here') {
        const removed = privacy.deleteGuildData(gid, uid);
        return i.reply({ embeds: [embeds.success(`deleted in **${guildName(client, gid)}**:\n-# ・ ${removed.join('\n-# ・ ')}\n\n-# your data in other servers and your global profile are untouched.`)], flags: eph });
      }
      const res = privacy.deleteAllData(uid);
      const lines = ['deleted **everywhere**:'];
      for (const g of res.guilds) lines.push(`**${guildName(client, g.gid)}**`, ...g.removed.map((l) => `-# ・ ${l}`));
      if (res.global.length) lines.push('', '**your global profile**:', ...res.global.map((l) => `-# ・ ${l}`));
      lines.push('', '-# warnings and the case log stay — they are staff moderation records.');
      return i.reply({ embeds: [embeds.success(lines.join('\n'))], flags: eph });
    },
  },
];

module.exports = { category: 'community', commands };
