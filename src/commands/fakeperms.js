/** n!fakeperms (staff) — grant NOVI command permissions to roles or members
 * WITHOUT giving them the real Discord permissions.
 *
 * Example: give the "Events" role `n!fakeperms grant @Events giveaway` and
 * its holders can run the giveaway commands even though they have no
 * Manage Guild / staff permission in Discord.
 *
 * Grants are stored per guild (db.guild(id).fakeperms.grants) and checked by
 * `hasFakePerm` in src/lib/security.js. NOTE: the dispatcher must consult
 * that helper — see the Batch 2 report for the exact 3-line hook in
 * src/lib/dispatch.js (runCommand + handleMessage). Until then, grants are
 * recorded and `n!fakeperms effective` shows them, but the real-permission
 * gate still applies. `n!fakeperms effective` is the source of truth for
 * who can actually use what, real or fake.
 */
const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits: P, EmbedBuilder } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const sec = require('../lib/security');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');
const { colors } = require('../lib/theme');

const eph = MessageFlags.Ephemeral;
const KEY = 'fakeperms';

const commands = [
  {
    section: 'automod', // sits with automod in the staff help menu
    slash: false,
    data: new SlashCommandBuilder().setName('fakeperms').setDescription('grant NOVI commands without real Discord permissions')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the fake permissions help page'))
      .addSubcommand((s) => s.setName('status').setDescription('see all fake permission grants'))
      .addSubcommand((s) => s.setName('grant').setDescription('let a user or role use a command')
        .addStringOption((o) => o.setName('command').setDescription('the NOVI command, e.g. giveaway').setRequired(true).setMaxLength(30))
        .addUserOption((o) => o.setName('user').setDescription('a member to grant it to'))
        .addRoleOption((o) => o.setName('role').setDescription('a role to grant it to')))
      .addSubcommand((s) => s.setName('revoke').setDescription('take a granted command away')
        .addStringOption((o) => o.setName('command').setDescription('the NOVI command').setRequired(true).setMaxLength(30))
        .addUserOption((o) => o.setName('user').setDescription('the member to revoke it from'))
        .addRoleOption((o) => o.setName('role').setDescription('the role to revoke it from')))
      .addSubcommand((s) => s.setName('list').setDescription('see every grant, or every grant for one command')
        .addStringOption((o) => o.setName('command').setDescription('only grants for this command').setMaxLength(30)))
      .addSubcommand((s) => s.setName('effective').setDescription('what can this member actually use? real + fake permissions')
        .addUserOption((o) => o.setName('user').setDescription('the member to check').setRequired(true))
        .addStringOption((o) => o.setName('command').setDescription('check one command, or leave empty for all granted').setMaxLength(30))),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'fakeperms');
      if (!isModuleOn(i.guild.id, KEY)) return i.reply({ embeds: [embeds.warn('the **Fake permissions** module is turned off in this server.')], flags: eph });
      const fp = sec.fakepermsSettings(i.guild.id);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const save = () => db.save();
      const findCmd = (name) => client.commands.get((name ?? '').toLowerCase().replace(/^n!/, ''));

      if (sub === 'status') {
        const total = Object.values(fp.grants).reduce((n, cmds) => n + cmds.length, 0);
        const targets = Object.keys(fp.grants).length;
        return i.reply({
          embeds: [embeds.base(
            `**${total}** grant${total === 1 ? '' : 's'} across **${targets}** role${targets === 1 ? '' : 's'} / member${targets === 1 ? '' : 's'}\n-# fake perms never touch real Discord permissions — they only unlock NOVI commands\n-# dev + core commands (help, setup, dev…) can never be granted`,
            '🎭 fake permissions',
          ).setFooter({ text: 'check who can really use what with n!fakeperms effective @user' })],
        });
      }

      if (sub === 'grant' || sub === 'revoke') {
        const name = i.options.getString('command', true).toLowerCase().replace(/^n!/, '');
        const cmd = findCmd(name);
        if (!cmd) return bad(`i don't know a command called \`${name}\`.`);
        if (sec.BLOCKED_GRANTS.has(name) || cmd.category === 'developer') {
          return bad(`\`${name}\` can never be granted — dev and core commands stay locked to real permissions.`);
        }
        const user = i.options.getUser('user'), role = i.options.getRole('role');
        if (!user && !role) return bad('pick a `user` or a `role` to grant it to.');
        const add = sub === 'grant';
        for (const target of [user, role].filter(Boolean)) {
          const list = fp.grants[target.id] ?? (fp.grants[target.id] = []);
          if (add) { if (!list.includes(name)) list.push(name); }
          else {
            const at = list.indexOf(name);
            if (at >= 0) list.splice(at, 1);
            if (!list.length) delete fp.grants[target.id];
          }
        }
        save();
        return ok(add
          ? `${[user, role].filter(Boolean).join(' ')} can now use \`${prefixCmd(name)}\` — no real Discord permission needed\n-# they still need the module for it turned on (n!setup)`
          : `${[user, role].filter(Boolean).join(' ')} can no longer use \`${prefixCmd(name)}\` via fake perms`);
      }

      if (sub === 'list') {
        const only = i.options.getString('command')?.toLowerCase().replace(/^n!/, '');
        const rows = [];
        for (const [targetId, cmds] of Object.entries(fp.grants)) {
          const shown = only ? cmds.filter((c) => c === only) : cmds;
          if (!shown.length) continue;
          const who = i.guild.members.cache.get(targetId) ? `<@${targetId}>` : `<@&${targetId}>`;
          rows.push(`${who} → ${shown.map((c) => `\`${prefixCmd(c)}\``).join(' ')}`);
        }
        return i.reply({ embeds: [embeds.base(rows.join('\n') || (only ? `no grants for \`${only}\` yet` : 'no fake permission grants yet'), '🎭 fake permission grants')], flags: eph });
      }

      // effective
      const user = i.options.getUser('user', true);
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      if (!member) return bad('that person is not in this server.');
      const only = i.options.getString('command')?.toLowerCase().replace(/^n!/, '');
      if (only) {
        const cmd = findCmd(only);
        if (!cmd) return bad(`i don't know a command called \`${only}\`.`);
        const a = sec.commandAccess(i.guild.id, member, cmd);
        const lines = [
          `**can use** ・ ${a.allowed ? '✅ yes' : '❌ no'}${a.via !== 'none' ? ` (via ${a.via === 'fake' ? 'fake permission' : a.via === 'real' ? 'real Discord permissions' : a.via})` : ''}`,
          a.moduleKey ? `**module** ・ \`${a.moduleKey}\` is ${a.moduleOn ? 'on' : '**off** — the command is blocked even with permission'}` : null,
          a.realBits.length ? `**needs (real)** ・ ${a.realBits.map((b) => `\`${b}\``).join(', ')} — ${a.bitsOk ? 'has them' : 'missing'}` : null,
          cmd.category === 'staff' ? `**staff command** ・ ${a.staffOk ? 'is staff' : 'not staff by real permissions'}` : null,
          a.fake.length ? `**fake grants** ・ ${a.fake.map((f) => (f.kind === 'role' ? `<@&${f.id}>` : `<@${f.id}>`)).join(' ')}` : null,
        ].filter(Boolean);
        return i.reply({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`🎭 effective permissions ・ ${prefixCmd(only)}`).setDescription(`${member}\n${lines.join('\n')}`)], flags: eph });
      }
      // no single command: every command this member can use via fake perms, plus real staff status
      const rows = [];
      for (const [targetId, cmds] of Object.entries(fp.grants)) {
        if (targetId !== member.id && !member.roles.cache.has(targetId)) continue;
        for (const c of cmds) rows.push(`\`${prefixCmd(c)}\`${targetId === member.id ? '' : ` (via <@&${targetId}>)`}`);
      }
      const uniq = [...new Set(rows)];
      return i.reply({
        embeds: [new EmbedBuilder().setColor(colors.main).setTitle(`🎭 effective permissions ・ ${member.user.username}`)
          .setDescription(
            `${member}\n**real staff?** ・ ${access.isStaff(member) ? 'yes' : 'no'}\n` +
            (uniq.length ? `**via fake perms**\n${uniq.join('\n')}` : 'no fake permission grants — only what their real Discord permissions allow'),
          )],
        flags: eph,
      });
    },
  },
];

const prefixCmd = (name) => `n!${name}`;

module.exports = { category: 'staff', commands };
