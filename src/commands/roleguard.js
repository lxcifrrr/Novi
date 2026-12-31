/** n!roleguard (staff) — only authorised members may hand out sensitive roles,
 * plus per-role member caps.
 *
 * Sensitive roles: pick the roles that matter (e.g. Moderator, Admin). When
 * someone NOT on the authorised list hands one out, NOVI removes the role
 * from the target, punishes the assigner (strip / kick / ban / timeout,
 * default strip) and logs it. Blacklisted members can never receive a
 * sensitive role at all, whoever hands it out. Role caps: set a max number
 * of holders for a role — past the limit the role is taken back and the
 * assigner is punished the same way.
 *
 * Attribution comes from the audit log (Member Role Update entries). When
 * NOVI can't see who did it (no View Audit Log), the role is still removed
 * and logged, but nobody is punished.
 */
const { SlashCommandBuilder, Events, MessageFlags, AuditLogEvent, PermissionFlagsBits: P, EmbedBuilder } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const sec = require('../lib/security');
const anti = require('../lib/antinuke');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');
const { colors } = require('../lib/theme');

const eph = MessageFlags.Ephemeral;
const KEY = 'roleguard';
const onoff = (b) => (b ? '`on`' : '`off`');
const choice = (o, name, desc, list) => o.setName(name).setDescription(desc).addChoices(...list.map((x) => ({ name: x, value: x })));

const isAuthorised = (cfg, member) =>
  !!member && (cfg.authorisedUsers.includes(member.id) || member.roles.cache.some((r) => cfg.authorisedRoles.includes(r.id)));

/** shared guard logic, exported for tests: returns what happened, or null when nothing to do */
async function checkMemberUpdate(client, guild, member, addedRoleIds) {
  if (!isModuleOn(guild.id, KEY)) return null;
  const cfg = sec.roleguardSettings(guild.id);
  if (!cfg.enabled || !addedRoleIds.length) return null;
  const outcomes = [];

  // who handed these roles out? (audit log; null when NOVI can't see it)
  const found = await anti.auditExecutor(guild, [AuditLogEvent.MemberRoleUpdate], member.id);
  const actorId = found?.executor?.id ?? null;
  const actor = actorId ? await guild.members.fetch(actorId).catch(() => null) : null;
  // unknown actor is NOT exempt: the role still comes off, just nobody is punished
  const actorKnown = !!actorId;
  const actorExempt = actorKnown && (actorId === guild.ownerId || actorId === client.user.id || isAuthorised(cfg, actor));

  for (const roleId of addedRoleIds) {
    const role = guild.roles.cache.get(roleId);
    if (!role) continue;
    const isSensitive = cfg.sensitiveRoles.includes(roleId);
    const cap = cfg.caps[roleId];
    const blacklisted = cfg.blacklist.includes(member.id);

    let breach = null; // why the role is being taken back
    if (isSensitive && blacklisted) breach = 'blacklisted member';
    else if (isSensitive && !actorExempt) breach = actorKnown ? 'unauthorised assigner' : 'unattributed role add';
    else if (cap != null) {
      // count holders (fresh fetch — the cache can be stale right after an add)
      const count = await guild.members.fetch()
        .then((all) => [...all.values()].filter((m) => m.roles.cache.has(roleId)).length)
        .catch(() => role.members.size);
      if (count > cap) breach = `role cap (${count}/${cap})`;
    }
    if (!breach) continue;

    const reason = `roleguard: ${role.name} removed — ${breach}`;
    await member.roles.remove(role, reason).catch(() => {});
    let detail = 'role removed, nobody punished';
    if (actorKnown && !actorExempt && actor) {
      detail = await sec.punishMember(guild, actor, cfg.punish, `roleguard: handed out ${role.name} (${breach})`);
    }
    const caseId = sec.addCase(client, guild, 'roleguard', actorId ?? member.id, reason);
    db.save();
    await sec.modlog(
      guild,
      new EmbedBuilder().setColor(colors.red).setTitle('🛡️ role guard')
        .setDescription(`${role} was taken back from ${member} — **${breach}**.\n**assigner** ・ ${actor ? `${actor}` : '`unknown (no audit log entry)`'}\n**action** ・ ${detail}\n-# case #${caseId} ・ punish is \`${cfg.punish}\``)
        .setTimestamp(),
    );
    outcomes.push({ roleId, breach, detail });
  }
  return outcomes.length ? outcomes : null;
}

const events = {
  [Events.GuildMemberUpdate]: async (client, oldMember, newMember) => {
    const added = [...newMember.roles.cache.keys()].filter((id) => !oldMember.roles.cache.has(id));
    if (added.length) await checkMemberUpdate(client, newMember.guild, newMember, added);
  },
};

const commands = [
  {
    section: 'automod', // sits with automod in the staff help menu
    slash: false,
    data: new SlashCommandBuilder().setName('roleguard').setDescription('only authorised members may hand out sensitive roles — plus role caps')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the role guard help page'))
      .addSubcommand((s) => s.setName('status').setDescription('see role guard settings, caps and blacklist'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn role guard on or off')
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('punish').setDescription('what happens to someone who hands out a guarded role')
        .addStringOption((o) => choice(o, 'action', 'strip roles, kick, ban, or timeout (1 hour)', ['strip', 'kick', 'ban', 'timeout']).setRequired(true)))
      .addSubcommand((s) => s.setName('sensitive').setDescription('which roles are guarded')
        .addStringOption((o) => choice(o, 'action', 'add, remove, or list guarded roles', ['add', 'remove', 'list']).setRequired(true))
        .addRoleOption((o) => o.setName('role').setDescription('the role to guard')))
      .addSubcommand((s) => s.setName('authorize').setDescription('who is allowed to hand out guarded roles')
        .addStringOption((o) => choice(o, 'action', 'add, remove, or list authorised members/roles', ['add', 'remove', 'list']).setRequired(true))
        .addUserOption((o) => o.setName('user').setDescription('a member allowed to hand out guarded roles'))
        .addRoleOption((o) => o.setName('role').setDescription('a role whose holders may hand out guarded roles')))
      .addSubcommand((s) => s.setName('blacklist').setDescription('members who can never receive a guarded role')
        .addStringOption((o) => choice(o, 'action', 'add, remove, or list blacklisted members', ['add', 'remove', 'list']).setRequired(true))
        .addUserOption((o) => o.setName('user').setDescription('the member to blacklist')))
      .addSubcommandGroup((g) => g.setName('cap').setDescription('cap how many members can hold a role')
        .addSubcommand((s) => s.setName('set').setDescription('cap a role at a number of holders')
          .addRoleOption((o) => o.setName('role').setDescription('the role to cap').setRequired(true))
          .addIntegerOption((o) => o.setName('max').setDescription('max members who can hold it (1-500)').setMinValue(1).setMaxValue(500).setRequired(true)))
        .addSubcommand((s) => s.setName('remove').setDescription('remove the cap from a role')
          .addRoleOption((o) => o.setName('role').setDescription('the role to uncap').setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('see every role cap'))),

    async execute(i, client) {
      const group = i.options.getSubcommandGroup();
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'roleguard');
      if (!isModuleOn(i.guild.id, KEY)) return i.reply({ embeds: [embeds.warn('the **Role guard** module is turned off in this server.')], flags: eph });
      const cfg = sec.roleguardSettings(i.guild.id);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const save = () => db.save();
      const apply = (list, id, add) => (add ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id));

      if (sub === 'status') {
        const caps = Object.entries(cfg.caps);
        return i.reply({
          embeds: [embeds.base(null, '🛡️ role guard').addFields(
            { name: 'guard', value: onoff(cfg.enabled), inline: true },
            { name: 'punish', value: `\`${cfg.punish}\``, inline: true },
            { name: 'mod log', value: db.guild(i.guild.id).logChannel ? `<#${db.guild(i.guild.id).logChannel}>` : '`not set`', inline: true },
            { name: 'guarded roles', value: cfg.sensitiveRoles.map((r) => `<@&${r}>`).join(' ') || 'none yet — add one with `n!roleguard sensitive add`' },
            { name: 'authorised', value: [...cfg.authorisedUsers.map((u) => `<@${u}>`), ...cfg.authorisedRoles.map((r) => `<@&${r}>`)].join(' ') || 'nobody — only the server owner can hand out guarded roles' },
            { name: 'blacklist', value: cfg.blacklist.map((u) => `<@${u}>`).join(' ') || 'nobody' },
            { name: 'role caps', value: caps.length ? caps.map(([r, max]) => `<@&${r}> ・ max **${max}**`).join('\n') : 'none set' },
          ).setFooter({ text: 'needs View Audit Log so NOVI can see who handed a role out' })],
        });
      }
      if (sub === 'toggle') {
        cfg.enabled = i.options.getBoolean('state', true); save();
        return ok(cfg.enabled ? 'role guard is now **on**' : 'role guard is now **off**');
      }
      if (sub === 'punish') {
        cfg.punish = i.options.getString('action', true); save();
        return ok(`role guard punish is now \`${cfg.punish}\``);
      }
      if (group === 'cap') {
        if (sub === 'list') {
          const rows = Object.entries(cfg.caps).map(([r, max]) => `<@&${r}> ・ max **${max}**`);
          return i.reply({ embeds: [embeds.base(rows.join('\n') || 'no role caps set yet', '🛡️ role caps')], flags: eph });
        }
        const role = i.options.getRole('role', true);
        if (sub === 'remove') {
          if (cfg.caps[role.id] == null) return bad(`${role} has no cap.`);
          delete cfg.caps[role.id]; save();
          return ok(`removed the cap from ${role}`);
        }
        const max = i.options.getInteger('max', true);
        cfg.caps[role.id] = max; save();
        return ok(`${role} is now capped at **${max}** member${max === 1 ? '' : 's'} — past that, the role is taken back and the assigner gets \`${cfg.punish}\``);
      }
      if (sub === 'sensitive' || sub === 'authorize' || sub === 'blacklist') {
        const action = i.options.getString('action', true);
        const listName = sub === 'sensitive' ? 'guarded roles' : sub === 'authorize' ? 'authorised members/roles' : 'blacklisted members';
        if (action === 'list') {
          const rows = sub === 'sensitive'
            ? cfg.sensitiveRoles.map((r) => `• <@&${r}>`)
            : sub === 'authorize'
              ? [...cfg.authorisedUsers.map((u) => `• <@${u}>`), ...cfg.authorisedRoles.map((r) => `• <@&${r}>`)]
              : cfg.blacklist.map((u) => `• <@${u}>`);
          return i.reply({ embeds: [embeds.base(rows.join('\n') || `no ${listName} yet`, `🛡️ ${listName}`)], flags: eph });
        }
        const add = action === 'add';
        const user = i.options.getUser('user'), role = i.options.getRole('role');
        if (sub === 'blacklist') {
          if (!user) return bad('pick a `user` to blacklist.');
          cfg.blacklist = apply(cfg.blacklist, user.id, add); save();
          return ok(`${add ? 'blacklisted' : 'removed from the blacklist'} ${user} — they ${add ? 'can no longer' : 'can'} receive guarded roles`);
        }
        if (sub === 'sensitive') {
          if (!role) return bad('pick a `role` to guard.');
          if (role.managed || role.id === i.guild.id) return bad("i can't guard that role.");
          cfg.sensitiveRoles = apply(cfg.sensitiveRoles, role.id, add); save();
          return ok(`${add ? 'now guarding' : 'no longer guarding'} ${role}`);
        }
        // authorize
        if (!user && !role) return bad('pick a `user` or a `role` to authorise.');
        if (user) cfg.authorisedUsers = apply(cfg.authorisedUsers, user.id, add);
        if (role) cfg.authorisedRoles = apply(cfg.authorisedRoles, role.id, add);
        save();
        return ok(`${add ? 'authorised' : 'removed authorisation for'} ${[user, role].filter(Boolean).join(' ')}`);
      }
      return bad('unknown subcommand — try `n!roleguard help`.');
    },
  },
];

module.exports = { category: 'staff', commands, events, checkMemberUpdate, isAuthorised };
