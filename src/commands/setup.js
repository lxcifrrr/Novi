/**
 * n!setup — per-server module setup panel (Batch 2).
 * Prefix-only (NOVI is at Discord's 100 slash-command cap — no new slash
 * commands). Staff only (ManageGuild, enforced by the builder + the
 * staff category gate). Do NOT confuse with /settings — that is personal
 * user settings (src/commands/customize.js).
 *
 *   n!setup                 open the panel (defaultSub: 'panel')
 *   n!setup safety [#channel]   one-command safety setup: log channel,
 *                               event logs, spam automod and analytics;
 *                               antinuke stays behind a confirm button
 *   n!setup toggle <module> on|off   flip one module without the panel
 *   n!setup help             paginated help page (menu.js CMD_HELP.setup)
 *
 * The panel is a home embed (one line per setup group with its on/off
 * count) + a "Browse a category…" select menu + Refresh / Close buttons,
 * and per-group pages listing that group's modules with a module select
 * + one Toggle button. Toggles flip db.guild(id).modules immediately —
 * dispatch gating and event handlers respect them with no restart.
 * Collector: 180s, owner-only. Select values are unique per option
 * (group / module encoded in the value — see the E-AF7CE1 lesson).
 */
const { SlashCommandBuilder, PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags, ChannelType } = require('discord.js');
const embeds = require('../lib/embeds');
const { prefix } = require('../lib/theme');
const modules = require('../lib/modules');
const db = require('../lib/db');
const logging = require('../lib/logging');
const insights = require('../lib/insights');
const analytics = require('../lib/analytics');
const anti = require('../lib/antinuke');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const groupBySlug = (s) => modules.GROUPS.find((g) => slug(g) === s) ?? null;
const onOff = (b) => (b ? '`on`' : '`off`');

/**
 * A module being "on" only means its commands are allowed — several
 * features have their own master switch or need a channel before they
 * actually do anything (see modules.js: module off is a hard block on
 * top of the feature's own flag). Without this, the panel showed
 * antinuke/automod/logging as "on" while none of them were protecting
 * or logging anything. setupNote returns the one command that finishes
 * setup, or null when the feature is genuinely active. Only shown
 * while the module itself is on.
 */
function setupNote(guildId, key) {
  if (!modules.isModuleOn(guildId, key)) return null;
  const g = db.guild(guildId);
  switch (key) {
    case 'antinuke':
      return g.antinuke?.enabled ? null : `not protecting yet — whitelist trusted admins, then \`${prefix}antinuke toggle on\``;
    case 'automod':
      return g.automod?.enabled ? null : `not filtering yet — \`${prefix}automod toggle spam on\``;
    case 'logging':
      return g.eventlogs?.channel ? null : `no log channel yet — \`${prefix}logs setup #logs\``;
    case 'moderation':
      return g.logChannel ? null : 'no mod-log channel yet — `/config logs channel`';
    case 'insights':
      return g.insights?.analytics?.enabled ? null : `charts off — \`${prefix}analytics enable\` (voice minutes only record live)`;
    case 'levels':
      return g.levels?.enabled ? null : 'text XP is off — `/config levels toggle`';
    case 'honeypot':
      return g.honeypot?.enabled && g.honeypot?.channel ? null : `optional — \`${prefix}honeypot setup #channel\` if you want it`;
    case 'joingate':
      return g.joingate?.enabled ? null : `optional — \`${prefix}joingate channel #staff\`, then \`${prefix}joingate toggle on\``;
    case 'roleguard':
      return g.roleguard?.enabled ? null : `optional — \`${prefix}roleguard sensitive add @role\`, then \`${prefix}roleguard toggle on\``;
    case 'tickets':
      return g.tickets?.panels?.length ? null : `optional — \`${prefix}ticket panel create\` if you want tickets`;
    case 'counting':
      return g.counting?.enabled && g.counting?.channel ? null : `optional — \`${prefix}counting setup #channel\` if you want it`;
    case 'starboard':
      return g.starboard?.channel ? null : 'optional — `/config starboard channel` if you want it';
    case 'suggestions':
      return g.suggestions?.channel ? null : `optional — \`${prefix}suggestion config #channel\` if you want it`;
    default:
      return null;
  }
}

/**
 * Core setup gaps: features that look on but silently do nothing
 * (protection, logging, XP, analytics). Opt-in extras (honeypot,
 * tickets, counting…) still get a note on their group page, but they
 * don't count here — not wanting them isn't a setup problem.
 */
const CORE_SETUP = new Set(['moderation', 'automod', 'antinuke', 'logging', 'insights', 'levels']);

/** modules in a group with a core setup gap (see CORE_SETUP) */
function needsSetup(guildId, group) {
  return modules.modulesForGroup(group).filter((m) => CORE_SETUP.has(m.key) && setupNote(guildId, m.key));
}

// ---------- n!setup safety: the core gaps, fixed in one command ----------
// The audit behind this found every core switch off in all 4 servers while
// the panel showed the modules on. Fixing that by hand is five commands per
// server; this does the safe parts in one go (log channel + event logs +
// spam automod + analytics) and leaves antinuke — the one switch that can
// punish a trusted admin who was never whitelisted — behind an explicit
// confirm button, after a bot-permissions check.

const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const LOG_CHANNEL_NAMES = ['mod-logs', 'modlogs', 'mod-log', 'logs', 'staff-logs', 'audit-log', 'audit-logs'];
const ANTINUKE_PERMS = [
  [P.ViewAuditLog, 'View Audit Log'],
  [P.BanMembers, 'Ban Members'],
  [P.KickMembers, 'Kick Members'],
  [P.ManageRoles, 'Manage Roles'],
  [P.ModerateMembers, 'Timeout Members'],
];

function botCanPost(guild, channel) {
  const me = guild.members?.me;
  if (!me || !channel?.permissionsFor) return false;
  return channel.permissionsFor(me)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks]) ?? false;
}

/** pick the log channel: the one given, the current mod-log, an existing
 *  logs-looking channel NOVI can post in, or a fresh private #mod-logs */
async function resolveLogChannel(guild, chosen) {
  if (chosen) {
    if (!TEXT_TYPES.includes(chosen.type)) return { error: 'pick a text channel for the logs, like `#mod-logs`.' };
    if (!botCanPost(guild, chosen)) return { error: `i can't post in ${chosen} — check i can see it and send messages there, then run \`${prefix}setup safety ${chosen}\` again.` };
    return { channel: chosen, created: false };
  }
  const current = db.guild(guild.id).logChannel;
  if (current) {
    const ch = await guild.channels.fetch(current).catch(() => null);
    if (ch && botCanPost(guild, ch)) return { channel: ch, created: false };
  }
  const existing = guild.channels.cache.find(
    (c) => TEXT_TYPES.includes(c.type) && LOG_CHANNEL_NAMES.includes(c.name?.toLowerCase()) && botCanPost(guild, c),
  );
  if (existing) return { channel: existing, created: false };

  const me = guild.members?.me;
  if (!me?.permissions?.has(P.ManageChannels)) {
    return { error: `no log channel yet and i don't have **Manage Channels** to make one — create a private \`#mod-logs\` yourself, then run \`${prefix}setup safety #mod-logs\`.` };
  }
  const staffRoles = guild.roles.cache.filter(
    (r) => r.id !== guild.id && !r.managed && r.permissions.any([P.ManageGuild, P.ModerateMembers, P.BanMembers], false),
  );
  const channel = await guild.channels.create({
    name: 'mod-logs',
    type: ChannelType.GuildText,
    topic: 'NOVI mod logs + event logs — staff only',
    permissionOverwrites: [
      { id: guild.id, deny: [P.ViewChannel] },
      { id: me.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory] },
      ...staffRoles.map((r) => ({ id: r.id, allow: [P.ViewChannel, P.ReadMessageHistory] })),
    ],
    reason: 'NOVI safety setup: private log channel',
  }).catch(() => null);
  if (!channel) return { error: `i couldn't create \`#mod-logs\` — make a private one yourself, then run \`${prefix}setup safety #mod-logs\`.` };
  return { channel, created: true };
}

/** the settings half of safety setup (no Discord calls — backfill and the
 *  test log happen in runSafety). Antinuke's master switch is NOT touched
 *  here; see the confirm button in runSafety. */
function applySafety(guildId, channelId) {
  const g = db.guild(guildId);
  for (const key of ['moderation', 'automod', 'antinuke', 'logging', 'insights']) modules.setModule(guildId, key, true);
  g.logChannel = channelId;
  const el = logging.cfg(guildId);
  el.channel = channelId;
  el.webhook = null;
  g.automod ??= { enabled: false, log: null, exemptRoles: [], exemptChannels: [], spam: { on: true, count: 6, secs: 8 }, links: { on: false, allow: [] }, words: { on: false, list: [] }, raid: { on: false, joins: 8, secs: 8, action: 'alert' }, strikes: {} };
  g.automod.spam ??= { on: true, count: 6, secs: 8 };
  g.automod.log = channelId;
  g.automod.spam.on = true;
  g.automod.enabled = true;
  const analyticsWasOn = insights.analyticsOn(guildId);
  insights.analyticsCfg(guildId).enabled = true;
  return { analyticsWasOn, antinukeOn: !!anti.settings(guildId).enabled };
}

function antinukeReadiness(guild) {
  const me = guild.members?.me;
  const missing = ANTINUKE_PERMS.filter(([bit]) => !me?.permissions?.has(bit)).map(([, label]) => label);
  const a = anti.settings(guild.id);
  return {
    missing,
    punish: a.punish,
    whitelistUsers: a.whitelist.users.length,
    whitelistRoles: a.whitelist.roles.length,
  };
}

function safetyEmbed(guild, s) {
  const g = db.guild(guild.id);
  const lines = [
    `✅ **Log channel** — <#${s.channelId}>${s.created ? ' (just made it, staff-only)' : ''}; mod cases and antinuke reports land here`,
    `✅ **Event logs** — on, posting to <#${s.channelId}>${s.testOk ? ' (test log sent ✓)' : ' — the test log did not go through, check i can post there'}`,
    `✅ **Automod** — spam filter on (${g.automod.spam.count} msgs / ${g.automod.spam.secs}s, delete + warn, timeout after 3 strikes); links/words/raid untouched`,
    `✅ **Analytics** — on${s.backfillNote ? `; ${s.backfillNote}` : ''}; voice minutes record live from now`,
  ];
  if (s.antinukeOn) {
    lines.push(`✅ **Antinuke** — on (punish: \`${s.readiness.punish}\`); whitelist more admins any time with \`${prefix}antinuke whitelist add @user\``);
  } else if (s.readiness.missing.length) {
    lines.push(`⚠️ **Antinuke** — still off: i'm missing ${s.readiness.missing.join(', ')}. Give NOVI those permissions, then \`${prefix}antinuke toggle on\``);
  } else {
    lines.push(
      `🛡️ **Antinuke** — ready but still off. Punish is \`${s.readiness.punish}\` at 3 destructive actions in 60s; the server owner is always exempt, and ${s.readiness.whitelistUsers} user(s) / ${s.readiness.whitelistRoles} role(s) are whitelisted so far.`,
      `-# Whitelist trusted admins first (\`${prefix}antinuke whitelist add @user\`), then tap the button below — or leave it off.`,
    );
  }
  if (!g.levels?.enabled) lines.push(`-# Optional: text XP is off in this server — \`/config levels toggle\` turns levels back on.`);
  lines.push('', `-# Run this once per server ・ check any time with \`${prefix}setup\``);
  return embeds.base(lines.join('\n'), '🛡️ Safety setup');
}

async function runSafety(i) {
  const guild = i.guild;
  await i.deferReply();
  const { channel, created, error } = await resolveLogChannel(guild, i.options.getChannel('channel'));
  if (error) return i.editReply({ embeds: [embeds.error(error)] });

  const applied = applySafety(guild.id, channel.id);
  // save the switches before the backfill: the host reboots roughly every
  // 2 hours, and a blip mid-backfill must not lose the setup itself
  // (re-running is idempotent — it finds the same log channel again)
  db.save();
  let backfillNote = '';
  if (!applied.analyticsWasOn) {
    try {
      const res = await analytics.backfillHistory(guild, 14);
      backfillNote = res.daysMissing ? `backfilled ${res.daysFilled} of ${res.daysMissing} missing days` : 'history already complete';
    } catch { backfillNote = 'backfill hit a hiccup — run `n!analytics backfill` later'; }
  }
  db.save();
  const testOk = await logging.send(guild, embeds.base('event logs are on — server events will land here. safety setup ran just now ♡', '📋 event logs are on')).catch(() => false);

  const state = {
    channelId: channel.id, created, testOk, backfillNote,
    antinukeOn: applied.antinukeOn, readiness: antinukeReadiness(guild),
  };
  const payload = () => ({
    embeds: [safetyEmbed(guild, state)],
    components: state.antinukeOn ? [] : [row(
      new ButtonBuilder().setCustomId('setup:safety-antinuke-on').setLabel('Turn antinuke on').setEmoji('🛡️').setStyle(ButtonStyle.Primary).setDisabled(state.readiness.missing.length > 0),
      new ButtonBuilder().setCustomId('setup:safety-antinuke-off').setLabel('Keep antinuke off').setStyle(ButtonStyle.Secondary),
    )],
  });
  const msg = await i.editReply(payload());
  if (state.antinukeOn || !msg?.createMessageComponentCollector) return;

  const collector = msg.createMessageComponentCollector({ time: 180_000 });
  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) return x.reply({ embeds: [embeds.warn(`run your own with \`${prefix}setup safety\`~`)], flags: eph });
    if (x.customId === 'setup:safety-antinuke-on') {
      state.readiness = antinukeReadiness(guild);
      if (state.readiness.missing.length) {
        return x.reply({ embeds: [embeds.warn(`i'm still missing ${state.readiness.missing.join(', ')} — add those to NOVI's role, then \`${prefix}antinuke toggle on\``)], flags: eph });
      }
      anti.settings(guild.id).enabled = true;
      db.save();
      state.antinukeOn = true;
      state.readiness = antinukeReadiness(guild);
    }
    collector.stop();
    await x.update(payload()).catch(() => {});
  });
  collector.on('end', () => {
    if (!state.antinukeOn) msg.edit({ embeds: [safetyEmbed(guild, state)], components: [] }).catch(() => {});
  });
}

function homeEmbed(guild) {
  const lines = ['Turn NOVI\'s modules on or off for this server — changes apply instantly.', ''];
  for (const g of modules.GROUPS) {
    const { on, total } = modules.groupCounts(guild.id, g);
    const pending = needsSetup(guild.id, g);
    lines.push(`**${g}** — ${on}/${total} on${pending.length ? ` ・ ⚠️ ${pending.length} need${pending.length === 1 ? 's' : ''} setup` : ''}`);
  }
  const safety = needsSetup(guild.id, 'Safety');
  if (safety.length) {
    lines.push('', `⚠️ **Safety needs setup:** ${safety.map((m) => m.label).join(', ')} show as on but aren't active yet — run \`${prefix}setup safety\` to fix the core ones in one go, or open **Safety** below for the exact commands.`);
  }
  lines.push('', `-# Use the menu below to browse a category ・ \`${prefix}setup toggle <module> on|off\` works too`);
  return embeds.base(lines.join('\n'), '⚙️ Server Setup').setThumbnail(guild.iconURL({ size: 256 }));
}

function groupEmbed(guild, group) {
  const list = modules.modulesForGroup(group);
  const lines = [`**${group}** — ${list.filter((m) => modules.isModuleOn(guild.id, m.key)).length}/${list.length} on`, ''];
  for (const m of list) {
    const note = setupNote(guild.id, m.key);
    const core = note && CORE_SETUP.has(m.key);
    lines.push(`**${m.label}** — ${onOff(modules.isModuleOn(guild.id, m.key))}${core ? ' ⚠️' : ''}\n-# ${m.desc}${note ? `\n-# ${core ? '⚠️ Needs setup' : 'Setup'}: ${note}` : ''}`);
  }
  lines.push('', `-# Pick a module below, then hit Toggle ・ \`${prefix}setup toggle ${list[0]?.key ?? ''} off\``);
  return embeds.base(lines.join('\n'), `⚙️ ${group}`);
}

/** full render for the current view — counts are computed live here */
function render(guild, view) {
  if (!view.group) {
    const options = modules.GROUPS.map((g) => {
      const { on, total } = modules.groupCounts(guild.id, g);
      const pending = needsSetup(guild.id, g).length;
      return { label: g, value: `setup:group:${slug(g)}`, description: `${on} of ${total} modules on${pending ? ` ・ ⚠️ ${pending} need${pending === 1 ? 's' : ''} setup` : ''}`.slice(0, 100) };
    });
    return {
      embeds: [homeEmbed(guild)],
      components: [
        row(new StringSelectMenuBuilder().setCustomId('setup:select').setPlaceholder('Browse a category…').addOptions(options)),
        row(
          new ButtonBuilder().setCustomId('setup:refresh').setLabel('Refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('setup:close').setLabel('Close').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
        ),
      ],
    };
  }
  const list = modules.modulesForGroup(view.group);
  if (!list.some((m) => m.key === view.selected)) view.selected = list[0]?.key ?? null;
  const selected = modules.moduleByKey(view.selected);
  const selectedOn = selected ? modules.isModuleOn(guild.id, selected.key) : false;
  return {
    embeds: [groupEmbed(guild, view.group)],
    components: [
      row(new StringSelectMenuBuilder().setCustomId('setup:modselect').setPlaceholder('Pick a module…')
        .addOptions(list.map((m) => ({
          label: m.label, value: `setup:mod:${m.key}`,
          description: `${modules.isModuleOn(guild.id, m.key) ? 'on' : 'off'}${CORE_SETUP.has(m.key) && setupNote(guild.id, m.key) ? ' ⚠️ needs setup' : ''} — ${m.desc}`.slice(0, 100),
          default: m.key === view.selected,
        })))),
      row(
        new ButtonBuilder().setCustomId('setup:toggle').setLabel(selected ? `Turn ${selectedOn ? 'off' : 'on'}: ${selected.label}` : 'Toggle').setStyle(ButtonStyle.Primary).setDisabled(!selected),
        new ButtonBuilder().setCustomId('setup:back').setLabel('Back').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('setup:refresh').setLabel('Refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('setup:close').setLabel('Close').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
      ),
    ],
  };
}

async function openPanel(i, client) {
  const guild = i.guild;
  const view = { group: null, selected: null };
  await i.reply(render(guild, view));
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 180_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) {
      return x.reply({ embeds: [embeds.warn('open your own with `n!setup`~')], flags: eph });
    }
    const id = x.customId;
    if (id === 'setup:select') {
      const g = groupBySlug(String(x.values[0]).replace(/^setup:group:/, ''));
      if (!g) return;
      view.group = g; view.selected = null;
    } else if (id === 'setup:modselect') {
      view.selected = String(x.values[0]).replace(/^setup:mod:/, '');
    } else if (id === 'setup:toggle') {
      if (!view.selected) return;
      modules.setModule(guild.id, view.selected, !modules.isModuleOn(guild.id, view.selected));
    } else if (id === 'setup:back') {
      view.group = null; view.selected = null;
    } else if (id === 'setup:refresh') {
      /* re-render the current view */
    } else if (id === 'setup:close') {
      collector.stop();
      await x.deferUpdate().catch(() => {});
      await x.message.delete().catch(() => {});
      return;
    } else return;
    await x.update(render(guild, view));
  });

  collector.on('end', () => {
    const done = render(guild, view);
    for (const r of done.components) for (const c of r.components) c.setDisabled(true);
    i.editReply({ embeds: done.embeds, components: done.components }).catch(() => {});
  });
}

const commands = [
  {
    slash: false,
    aliases: ['configure', 'cfg'],
    defaultSub: 'panel',
    data: new SlashCommandBuilder().setName('setup').setDescription('turn novi modules on or off for this server')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('panel').setDescription('open the setup panel'))
      .addSubcommand((s) => s.setName('safety').setDescription('one-command safety setup: logs, spam automod, analytics (antinuke behind a confirm button)')
        .addChannelOption((o) => o.setName('channel').setDescription('log channel to use (default: find or make #mod-logs)').addChannelTypes(...TEXT_TYPES)))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn one module on or off')
        .addStringOption((o) => o.setName('module').setDescription('module key, e.g. counting, tickets, economy').setRequired(true).setMaxLength(32))
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the setup help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'setup');
      if (sub === 'safety') return runSafety(i);
      if (sub === 'toggle') {
        const key = (i.options.getString('module', true) ?? '').toLowerCase().trim();
        const state = i.options.getBoolean('state', true);
        const mod = modules.moduleByKey(key);
        if (!mod) {
          return i.reply({ embeds: [embeds.error(`i don't know a module called \`${key}\` — try \`${prefix}setup\` to browse them.`)] , flags: eph });
        }
        if (mod.alwaysOn) {
          return i.reply({ embeds: [embeds.error(`**${mod.label}** is always on and can't be turned off.`)] , flags: eph });
        }
        modules.setModule(i.guild.id, key, state);
        return i.reply({ embeds: [embeds.success(`**${mod.label}** is now **${state ? 'on' : 'off'}** in this server`)] });
      }
      return openPanel(i, client);
    },
  },
];

module.exports = { category: 'staff', commands, render, openPanel, setupNote, needsSetup, applySafety, antinukeReadiness, safetyEmbed };
