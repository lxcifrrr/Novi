/** n!honeypot (staff) — a trap channel that catches raid bots and selfbots.
 *
 * Set a channel nobody should ever post in (e.g. a hidden-looking channel
 * raid bots auto-post in). The first person to post in it gets punished
 * automatically — configurable: ban, kick, strip roles, timeout (1 hour),
 * or warn (log only). Their message is deleted and the hit is logged to
 * the mod log + case log. Staff, bots and exempt roles/users are never
 * punished. The channel itself should look ordinary — never announce that
 * it is a trap.
 */
const { SlashCommandBuilder, Events, MessageFlags, ChannelType, PermissionFlagsBits: P, EmbedBuilder } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const sec = require('../lib/security');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');
const { colors } = require('../lib/theme');
const { rel } = require('../lib/ui');

const eph = MessageFlags.Ephemeral;
const KEY = 'honeypot';
const onoff = (b) => (b ? '`on`' : '`off`');
const choice = (o, name, desc, list) => o.setName(name).setDescription(desc).addChoices(...list.map((x) => ({ name: x, value: x })));

/** shared trap logic, exported for tests: returns the action taken, or null when ignored */
async function checkMessage(client, msg) {
  if (!msg.guild || msg.author.bot || msg.webhookId) return null;
  if (!isModuleOn(msg.guild.id, KEY)) return null;
  const h = sec.honeypotSettings(msg.guild.id);
  if (!h.enabled || !h.channel || msg.channel.id !== h.channel) return null;
  if (access.isStaff(msg.member)) return null;
  if (h.exemptUsers.includes(msg.author.id)) return null;
  if (msg.member?.roles.cache.some((r) => h.exemptRoles.includes(r.id))) return null;

  await msg.delete().catch(() => {});
  const reason = `honeypot: posted in the trap channel <#${h.channel}>`;
  const detail = await sec.punishMember(msg.guild, msg.member, h.punish, reason);
  h.hits.push({ user: msg.author.id, at: Date.now(), action: detail });
  if (h.hits.length > 50) h.hits.shift();
  const caseId = sec.addCase(client, msg.guild, 'honeypot', msg.author.id, reason);
  db.save();
  await sec.modlog(
    msg.guild,
    new EmbedBuilder().setColor(colors.red).setTitle('🍯 honeypot trip')
      .setDescription(`**${msg.author}** posted in the trap channel ${msg.channel} and was caught.\n**action** ・ ${detail}\n-# case #${caseId} ・ punish is \`${h.punish}\``)
      .addFields({ name: 'member', value: `${msg.author} (\`${msg.author.id}\`)`, inline: true })
      .setTimestamp(),
  );
  return detail;
}

const events = {
  [Events.MessageCreate]: (client, msg) => checkMessage(client, msg),
};

const commands = [
  {
    section: 'automod', // sits with automod in the staff help menu
    slash: false,
    data: new SlashCommandBuilder().setName('honeypot').setDescription('trap channel — the first poster gets punished automatically')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the honeypot help page'))
      .addSubcommand((s) => s.setName('status').setDescription('see honeypot settings and recent hits'))
      .addSubcommand((s) => s.setName('setup').setDescription('set the trap channel (pick one nobody should post in)')
        .addChannelOption((o) => o.setName('channel').setDescription('the trap channel').addChannelTypes(ChannelType.GuildText).setRequired(true)))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn the honeypot on or off')
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('punish').setDescription('what happens to someone caught in the trap')
        .addStringOption((o) => choice(o, 'action', 'ban, kick, strip roles, timeout (1 hour), or just log it', sec.PUNISHES).setRequired(true)))
      .addSubcommand((s) => s.setName('exempt').setDescription('never punish this user or role, even in the trap channel')
        .addStringOption((o) => choice(o, 'action', 'add or remove', ['add', 'remove']).setRequired(true))
        .addUserOption((o) => o.setName('user').setDescription('a user to exempt'))
        .addRoleOption((o) => o.setName('role').setDescription('a role to exempt')))
      .addSubcommand((s) => s.setName('hits').setDescription('see who has been caught recently'))
      .addSubcommand((s) => s.setName('clear').setDescription('clear the list of recent hits')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'honeypot');
      if (!isModuleOn(i.guild.id, KEY)) return i.reply({ embeds: [embeds.warn('the **Honeypot** module is turned off in this server.')], flags: eph });
      const h = sec.honeypotSettings(i.guild.id);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const save = () => db.save();

      if (sub === 'status') {
        return i.reply({
          embeds: [embeds.base(null, '🍯 honeypot').addFields(
            { name: 'trap', value: onoff(h.enabled), inline: true },
            { name: 'channel', value: h.channel ? `<#${h.channel}>` : '`not set`', inline: true },
            { name: 'punish', value: `\`${h.punish}\``, inline: true },
            { name: 'exempt', value: [...h.exemptUsers.map((u) => `<@${u}>`), ...h.exemptRoles.map((r) => `<@&${r}>`)].join(' ') || 'staff only (always exempt)' },
            { name: 'recent hits', value: h.hits.slice(-5).reverse().map((x) => `<@${x.user}> ・ ${x.action} ・ ${rel(x.at)}`).join('\n') || 'nobody caught yet ♡' },
          ).setFooter({ text: 'the trap channel should look ordinary — never announce that it is a trap' })],
        });
      }
      if (sub === 'setup') {
        h.channel = i.options.getChannel('channel', true).id; save();
        return ok(`trap channel is now <#${h.channel}>${h.enabled ? '' : ' — turn it on with `n!honeypot toggle on`'}\n-# don't tell anyone it's a trap, and don't post in it yourself`);
      }
      if (sub === 'toggle') {
        const s = i.options.getBoolean('state', true);
        if (s && !h.channel) return bad('set a trap channel first with `n!honeypot setup #channel`.');
        h.enabled = s; save();
        return ok(s ? `honeypot is now **on** — the first poster in <#${h.channel}> gets \`${h.punish}\`` : 'honeypot is now **off**');
      }
      if (sub === 'punish') {
        h.punish = i.options.getString('action', true); save();
        return ok(`honeypot punish is now \`${h.punish}\`${h.punish === 'warn' ? ' (log only — nobody is punished)' : ''}`);
      }
      if (sub === 'exempt') {
        const add = i.options.getString('action', true) === 'add';
        const user = i.options.getUser('user'), role = i.options.getRole('role');
        if (!user && !role) return bad('pick a `user` or a `role`.');
        const apply = (list, id) => (add ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id));
        if (user) h.exemptUsers = apply(h.exemptUsers, user.id);
        if (role) h.exemptRoles = apply(h.exemptRoles, role.id);
        save();
        return ok(`${add ? 'exempted' : 'no longer exempting'} ${[user, role].filter(Boolean).join(' ')}`);
      }
      if (sub === 'hits') {
        const rows = h.hits.slice(-10).reverse().map((x) => `<@${x.user}> ・ ${x.action} ・ ${rel(x.at)}`);
        return i.reply({ embeds: [embeds.base(rows.join('\n') || 'nobody caught yet ♡', '🍯 honeypot hits')], flags: eph });
      }
      // clear
      h.hits = []; save();
      return ok('cleared the honeypot hit list');
    },
  },
];

module.exports = { category: 'staff', commands, events, checkMessage };
