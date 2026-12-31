/** staff-made commands: `n!hello`, `@NOVI hello` or your own prefix. variables: {user} {user.name} {server} {count} {args} {newline} */
const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const kit = require('../lib/embedkit');
const hooks = require('../lib/hooks');
const { fill } = require('../lib/vars');
const { colors, prefix } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const MAX = 50;
const lastUse = new Map();

hooks.custom = async (client, message, word, args) => {
  const c = db.guild(message.guild.id).customcmds[word.toLowerCase()];
  if (!c) return false;
  const member = message.member;
  if (c.role && !member?.roles.cache.has(c.role) && !member?.permissions.has(P.ManageGuild)) {
    await message.reply({ embeds: [embeds.error(`you need the <@&${c.role}> role to use that.`)], failIfNotFound: false, allowedMentions: { parse: [] } }).catch(() => {});
    return true;
  }
  const key = `${message.author.id}:${word}`;
  if (Date.now() - (lastUse.get(key) ?? 0) < 4000) return true;
  lastUse.set(key, Date.now());
  const extra = { channel: message.channel, message, args: String(args ?? '').slice(0, 200) };
  const sub = (t) => fill(String(t), member, extra);
  const saved = c.embed && db.guild(message.guild.id).embeds[c.embed];
  const payload = { failIfNotFound: false, allowedMentions: { parse: [] } };
  if (c.text) payload.content = sub(c.text).slice(0, 1900);
  if (saved && !kit.isEmpty(saved)) payload.embeds = [kit.toEmbed(saved, member, extra)];
  if (!payload.content && !payload.embeds) return false;
  c.uses = (c.uses ?? 0) + 1; db.save();
  await message.reply(payload).catch(() => {});
  return true;
};

const nameOpt = (o) => o.setName('name').setDescription('command name (letters/numbers, 2-20)').setRequired(true).setMaxLength(20);
const fields = (s) => s
  .addStringOption((o) => o.setName('text').setDescription('the reply text (supports {user} {server} {args} {newline})').setMaxLength(1500))
  .addStringOption((o) => o.setName('embed').setDescription('or a saved /embed to send').setMaxLength(16))
  .addRoleOption((o) => o.setName('role').setDescription('only people with this role can use it'));

const commands = [
  {
    data: new SlashCommandBuilder().setName('customcommand').setDescription('create your own commands (use them with the prefix, e.g. n!hello)')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => fields(s.setName('create').setDescription('make a new command').addStringOption(nameOpt)))
      .addSubcommand((s) => fields(s.setName('edit').setDescription('change a command').addStringOption(nameOpt)))
      .addSubcommand((s) => s.setName('delete').setDescription('remove a command').addStringOption(nameOpt))
      .addSubcommand((s) => s.setName('list').setDescription('all custom commands'))
      .addSubcommand((s) => s.setName('help').setDescription('show the custom commands help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), g = db.guild(i.guild.id), cmds = g.customcmds;
      if (sub === 'help') return openCmdHelp(i, client, 'customcommand');
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      if (sub === 'list') {
        const names = Object.keys(cmds);
        return i.reply({ embeds: [embeds.base(names.length ? names.map((n) => `\`${n}\` ・ used ${cmds[n].uses ?? 0}×${cmds[n].role ? ` ・ <@&${cmds[n].role}>` : ''}`).join('\n') : 'none yet — create one with `/customcommand create`', `custom commands (${names.length}/${MAX})`)] });
      }
      const name = i.options.getString('name', true).toLowerCase();
      if (!/^[a-z0-9_-]{2,20}$/.test(name)) return bad('names use letters, numbers, `_` and `-` (2-20 characters).');
      if (sub === 'delete') { if (!cmds[name]) return bad("that command doesn't exist."); delete cmds[name]; db.save(); return i.reply({ embeds: [embeds.success(`deleted \`${name}\``)] }); }

      const text = i.options.getString('text'), emb = i.options.getString('embed')?.toLowerCase(), role = i.options.getRole('role');
      if (sub === 'create') {
        if (client.commands.has(name) || client.aliases.has(name) || client.shortcuts.has(name)) return bad("that name is already a built-in command.");
        if (g.spotifycards?.[name]) return bad(`\`${name}\` is already a Spotify card command — pick a different name.`);
        if (cmds[name]) return bad(`\`${name}\` exists — use \`/customcommand edit\`.`);
        if (Object.keys(cmds).length >= MAX) return bad(`a server can have up to ${MAX} custom commands.`);
        if (!text && !emb) return bad('give it some `text` or a saved `embed`.');
      } else if (!cmds[name]) return bad("that command doesn't exist.");
      if (emb && !g.embeds[emb]) return bad(`i can't find a saved embed called \`${emb}\` — see \`/embed list\`.`);
      const c = (cmds[name] ??= { uses: 0, by: i.user.id, at: Date.now() });
      if (text !== null) c.text = text; if (emb) c.embed = emb; if (role) c.role = role.id;
      db.save();
      await i.reply({ embeds: [embeds.make(colors.mint, `\`${name}\` is ready — try **${prefix}${name}** ♡\n-# works with the default prefix, @NOVI and people's own prefixes`, sub === 'create' ? '✧ command created' : '✧ command updated')] });
    },
  },
];

module.exports = { category: 'staff', commands };
