/** personal prefix: type `.help` instead of `n!help` (works in every server novi is in) */
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { prefix } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const mine = () => db.global().selfprefixes;

function problem(p) {
  if (!p) return 'give me a prefix, like `.` or `!`.';
  if (p.length > 5) return 'keep it to 5 characters or less.';
  if (/\s/.test(p)) return "a prefix can't contain spaces.";
  if (p.startsWith('/')) return "a prefix can't start with `/` — that's for slash commands.";
  if (/^<[@#:&a]/.test(p) || p.toLowerCase() === prefix.toLowerCase()) return p.toLowerCase() === prefix.toLowerCase() ? `\`${prefix}\` is already my default prefix.` : "a prefix can't look like a mention.";
  if (/[`*_~|\\]/.test(p)) return 'pick something simpler — no markdown characters like `*` `_` `~` `|` or backticks.';
  return null;
}

const commands = [
  {
    data: new SlashCommandBuilder().setName('selfprefix').setDescription('set your own personal prefix')
      .addSubcommand((s) => s.setName('set').setDescription('choose your prefix (e.g. . or ! or ,)')
        .addStringOption((o) => o.setName('prefix').setDescription('1-5 characters, no spaces').setRequired(true).setMaxLength(5)))
      .addSubcommand((s) => s.setName('remove').setDescription('go back to only using the default prefix'))
      .addSubcommand((s) => s.setName('view').setDescription('see your current prefix'))
      .addSubcommand((s) => s.setName('help').setDescription('show the prefix help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'selfprefix');

      if (sub === 'set') {
        const p = i.options.getString('prefix', true).trim();
        const err = problem(p);
        if (err) return i.reply({ embeds: [embeds.error(err)], flags: eph });
        mine()[i.user.id] = p;
        db.save();
        return i.reply({ embeds: [embeds.success(`your prefix is now \`${p}\` — try \`${p}help\` ♡\n-# \`${prefix}\` and @NOVI still work too, and this follows you into every server`)] });
      }

      if (sub === 'remove') {
        const had = mine()[i.user.id];
        delete mine()[i.user.id];
        db.save();
        return i.reply({ embeds: [had ? embeds.success(`removed \`${had}\` — use \`${prefix}\` or /slash commands`) : embeds.warn("you didn't have a personal prefix set.")] });
      }

      const p = mine()[i.user.id];
      await i.reply({
        embeds: [embeds.base(p ? `your personal prefix is \`${p}\`\n-# e.g. \`${p}help\` ・ \`${p}fm\` ・ \`${p}bal\`` : `you don't have one yet — set it with \`/selfprefix set\` or \`${prefix}selfprefix set .\``, 'self prefix')],
      });
    },
  },
];

module.exports = { category: 'utilities', commands };
