/** /antinuke (staff) — guard against mass bans/kicks, role/channel/emoji deletes,
 * webhook abuse, bot adds and vanity URL changes. Rolling-window rate limits per
 * module, a user/role whitelist, and a configurable punish. Logs to the existing
 * mod-log channel (set with /config or wherever logChannel comes from) and the case log.
 * No snapshot/restore — that is out of scope for this module.
 * Also watches dangerous permissions being granted/removed (permwatch):
 * warn-by-default (DM to the owner + mod-log entry), punishments opt-in per
 * permission. The watch has its own on/off, independent of the master switch.
 * Events are wired automatically by the loader; no index.js change needed. */
const { SlashCommandBuilder, Events, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const anti = require('../lib/antinuke');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const onoff = (b) => (b ? '`on`' : '`off`');
const choice = (o, name, desc, list) => o.setName(name).setDescription(desc).addChoices(...list.map((x) => ({ name: x, value: x })));

const moduleChoices = Object.entries(anti.MODULES).map(([k, m]) => ({ name: `${m.label} (${k})`, value: k }));

// ---------- events (auto-wired by src/lib/loader.js) ----------
const events = {
  [Events.GuildBanAdd]: (client, ban) =>
    anti.check(client, ban.guild, 'ban', { targetId: ban.user.id }),
  [Events.GuildMemberRemove]: (client, member) =>
    anti.check(client, member.guild, 'kick', { targetId: member.id }),
  [Events.GuildRoleDelete]: (client, role) =>
    anti.check(client, role.guild, 'roledelete', { targetId: role.id }),
  [Events.ChannelDelete]: (client, channel) =>
    anti.check(client, channel.guild, 'channeldelete', { targetId: channel.id }),
  [Events.GuildEmojiDelete]: (client, emoji) =>
    anti.check(client, emoji.guild, 'emojidelete', { targetId: emoji.id }),
  [Events.WebhooksUpdate]: (client, channel) =>
    anti.check(client, channel.guild, 'webhook'),
  [Events.GuildMemberAdd]: (client, member) =>
    member.user.bot ? anti.check(client, member.guild, 'botadd', { targetId: member.id }) : null,
  [Events.GuildUpdate]: (client, oldGuild, newGuild) =>
    oldGuild.vanityURLCode === newGuild.vanityURLCode
      ? null
      : anti.check(client, newGuild, 'vanity', {
          extraCheck: (entry) => entry.changes?.some((c) => c.key === 'vanity_url_code'),
        }),
  // dangerous-permission watch: role perms changed, or a member's effective perms changed
  [Events.GuildRoleUpdate]: (client, oldRole, newRole) =>
    anti.permWatchRole(client, newRole.guild, oldRole, newRole),
  [Events.GuildMemberUpdate]: (client, oldMember, newMember) =>
    anti.permWatchMember(client, newMember.guild, oldMember, newMember),
};

// ---------- commands ----------
const commands = [
  {
    section: 'automod', // sits with automod in the staff help menu
    shortcuts: { 'antinuke-status': 'status' },
    slash: false,
    data: new SlashCommandBuilder().setName('antinuke').setDescription('guard the server against nukes')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the antinuke help page'))
      .addSubcommand((s) => s.setName('status').setDescription('see antinuke settings'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn antinuke on or off')
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('punish').setDescription('what happens to someone who trips antinuke')
        .addStringOption((o) => choice(o, 'action', 'ban, kick, strip roles, or timeout (1 hour)', anti.PUNISHES).setRequired(true)))
      .addSubcommand((s) => s.setName('module').setDescription('enable/disable a module or change its limit')
        .addStringOption((o) => o.setName('name').setDescription('which protection').addChoices(...moduleChoices).setRequired(true))
        .addBooleanOption((o) => o.setName('state').setDescription('on or off'))
        .addIntegerOption((o) => o.setName('threshold').setDescription('actions that trip it (1-20)').setMinValue(1).setMaxValue(20))
        .addIntegerOption((o) => o.setName('window').setDescription('within how many seconds (10-600)').setMinValue(10).setMaxValue(600)))
      .addSubcommand((s) => s.setName('whitelist').setDescription('exempt a user or role from antinuke')
        .addStringOption((o) => choice(o, 'action', 'what to do', ['add', 'remove', 'list']).setRequired(true))
        .addUserOption((o) => o.setName('user').setDescription('a user to exempt'))
        .addRoleOption((o) => o.setName('role').setDescription('a role to exempt')))
      .addSubcommandGroup((g) => g.setName('permwatch').setDescription('watch dangerous permissions being granted')
        .addSubcommand((s) => s.setName('status').setDescription('see the permission watch settings'))
        .addSubcommand((s) => s.setName('toggle').setDescription('turn the permission watch on or off')
          .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
        .addSubcommand((s) => s.setName('set').setDescription('what happens when a dangerous permission is granted')
          .addStringOption((o) => o.setName('permission').setDescription('which permission').addChoices(...anti.PERM_WATCH.map((p) => ({ name: p.label, value: p.key }))).setRequired(true))
          .addStringOption((o) => choice(o, 'mode', 'warn (DM owner + mod log), punish, or ignore', anti.PERM_WATCH_MODES).setRequired(true)))),

    async execute(i, client) {
      const group = i.options.getSubcommandGroup?.() ?? null;
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'antinuke');
      const g = db.guild(i.guild.id), a = anti.settings(i.guild.id);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const save = () => db.save();

      // ---------- permission watch (own on/off — independent of the antinuke master switch) ----------
      if (group === 'permwatch') {
        const pw = anti.permwatchSettings(i.guild.id);
        if (sub === 'status') {
          const rows = anti.PERM_WATCH.map((p) => `**${p.label}** ・ \`${pw.modes[p.key]}\``);
          return i.reply({
            embeds: [embeds.base(rows.join('\n'), '🛡️ permission watch').addFields(
              { name: 'watch', value: onoff(pw.enabled), inline: true },
              { name: 'warn means', value: 'DM to the server owner + a mod-log entry', inline: true },
            ).setFooter({ text: 'removals are only ever logged — never punished · the owner and NOVI are never punished' })],
          });
        }
        if (sub === 'toggle') {
          pw.enabled = i.options.getBoolean('state', true); save();
          return ok(pw.enabled ? 'permission watch is now **on** — dangerous grants warn the owner by default' : 'permission watch is now **off**');
        }
        // set
        const perm = i.options.getString('permission', true), mode = i.options.getString('mode', true);
        pw.modes[perm] = mode; save();
        const label = anti.PERM_WATCH.find((p) => p.key === perm).label;
        return ok(`**${label}** grants are now \`${mode}\`${mode === 'warn' ? ' (DM to the owner + mod log)' : mode === 'off' ? ' (ignored)' : ` (the person who grants it gets ${mode === 'strip' ? 'their roles stripped' : mode === 'timeout' ? 'timed out for 1 hour' : `${mode}ned`})`}`);
      }

      if (sub === 'status') {
        const me = i.guild.members.me.permissions;
        const missing = ['ViewAuditLog', 'BanMembers', 'KickMembers', 'ManageRoles', 'ModerateMembers']
          .filter((p) => !me.has(p));
        const rows = Object.entries(anti.MODULES).map(([k, m]) => {
          const c = a.modules[k];
          return `**${m.label}** ・ ${onoff(c.on)} ・ ${c.threshold} in ${c.window}s`;
        });
        const pw = anti.permwatchSettings(i.guild.id);
        const punishCount = Object.values(pw.modes).filter((m) => m !== 'warn' && m !== 'off').length;
        rows.push(`**permission watch** ・ ${onoff(pw.enabled)} ・ ${punishCount} permission${punishCount === 1 ? '' : 's'} set to punish, the rest warn`);
        return i.reply({
          embeds: [embeds.base(null, '🛡️ antinuke').addFields(
            { name: 'master switch', value: onoff(a.enabled), inline: true },
            { name: 'punish', value: `\`${a.punish}\``, inline: true },
            { name: 'mod log', value: g.logChannel ? `<#${g.logChannel}>` : '`not set`', inline: true },
            { name: 'my permissions', value: missing.length ? `⚠ missing ${missing.join(', ')} — antinuke can't punish without these` : '✧ ok', inline: false },
            { name: 'modules', value: rows.join('\n'), inline: false },
            {
              name: 'whitelist',
              value: [
                ...a.whitelist.users.map((u) => `<@${u}>`),
                ...a.whitelist.roles.map((r) => `<@&${r}>`),
              ].join(' ') || 'nobody — the server owner is always exempt',
            },
          ).setFooter({ text: 'no snapshots — antinuke punishes the actor, it does not restore what was deleted' })],
        });
      }

      if (sub === 'toggle') {
        const s = i.options.getBoolean('state', true);
        a.enabled = s; save();
        return ok(s
          ? `antinuke is now **on** — punish is \`${a.punish}\`, whitelist with \`/antinuke whitelist\``
          : 'antinuke is now **off**');
      }

      if (sub === 'punish') {
        a.punish = i.options.getString('action', true); save();
        return ok(`antinuke punish is now \`${a.punish}\`${a.punish === 'strip' ? ' (removes all roles — reversible)' : a.punish === 'timeout' ? ` (${anti.TIMEOUT_MS / 60_000} minutes)` : ''}`);
      }

      if (sub === 'module') {
        const name = i.options.getString('name', true), m = a.modules[name];
        const state = i.options.getBoolean('state'), th = i.options.getInteger('threshold'), win = i.options.getInteger('window');
        if (state !== null && state !== undefined) m.on = state;
        if (th) m.threshold = th;
        if (win) m.window = win;
        save();
        return ok(`**${anti.MODULES[name].label}** ・ ${onoff(m.on)} ・ ${m.threshold} in ${m.window}s`);
      }

      // whitelist
      const action = i.options.getString('action', true);
      if (action === 'list') {
        const lines = [
          ...a.whitelist.users.map((u) => `• <@${u}>`),
          ...a.whitelist.roles.map((r) => `• <@&${r}>`),
        ];
        return i.reply({ embeds: [embeds.base(lines.join('\n') || 'nobody whitelisted yet\n-# the server owner is always exempt', '🛡️ antinuke whitelist')], flags: eph });
      }
      const user = i.options.getUser('user'), role = i.options.getRole('role');
      if (!user && !role) return bad('pick a `user` or a `role`.');
      const add = action === 'add';
      const apply = (list, id) => (add ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id));
      if (user) a.whitelist.users = apply(a.whitelist.users, user.id);
      if (role) a.whitelist.roles = apply(a.whitelist.roles, role.id);
      save();
      return ok(`${add ? 'whitelisted' : 'removed from the whitelist'} ${[user, role].filter(Boolean).join(' ')}`);
    },
  },
];

module.exports = { category: 'staff', commands, events };
