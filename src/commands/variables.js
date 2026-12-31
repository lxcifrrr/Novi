/**
 * Variables — the full list of {variables} you can use in embeds, scripts,
 * autoresponders, welcome messages and custom commands.
 *
 * Prefix-only (NOVI is at Discord's slash-command cap): `n!variables`,
 * `n!variables user` for one group, `n!variables help` for how to use it.
 * The paged list itself lives in lib/menu.js (renderVariables/openVariables)
 * and the catalogue in lib/vars.js (VARIABLES).
 */
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const embeds = require('../lib/embeds');
const { openVariables } = require('../lib/menu');
const { VARIABLES, VARIABLE_GROUPS } = require('../lib/vars');
const { prefix } = require('../lib/theme');

const eph = MessageFlags.Ephemeral;

/** 'user' / 'Date & Time' / 'dat' -> group id, or undefined when nothing fits */
function resolveGroup(raw) {
  const q = String(raw ?? '').toLowerCase().trim().replace(/^\{|\}$/g, '');
  if (!q) return null;
  const exact = VARIABLE_GROUPS.find((g) => g.id === q || g.label.toLowerCase() === q);
  if (exact) return exact.id;
  const hits = VARIABLE_GROUPS.filter((g) => g.id.startsWith(q) || g.label.toLowerCase().startsWith(q));
  return hits.length === 1 ? hits[0].id : undefined;
}

const commands = [
  {
    data: new SlashCommandBuilder().setName('variables').setDescription('see every {variable} you can use in embeds and scripts')
      .addStringOption((o) => o.setName('group').setDescription('only show one group, e.g. user, server, ticket').setMaxLength(20)),
    slash: false,

    async execute(i, client) {
      const raw = (i.options.getString('group') ?? '').toLowerCase().trim();

      if (raw === 'help') {
        const lines = [
          'Every `{variable}` you can use in embeds, scripts, autoresponders, welcome messages and custom commands.',
          '',
          `**${prefix}variables** ・ the full list, grouped`,
          `**${prefix}variables <group>** ・ just one group, e.g. \`${prefix}variables user\``,
          `**${prefix}variables <variable>** ・ jump to one, e.g. \`${prefix}variables user.mention\``,
          '',
          '**Groups**',
          ...VARIABLE_GROUPS.map((g) => `\`${g.id}\` ・ ${g.blurb}`),
        ];
        return i.reply({ embeds: [embeds.base(lines.join('\n'), 'variables')] });
      }

      // a variable name jumps straight to its page (e.g. `n!variables user.mention`)
      const bare = raw.replace(/^\{|\}$/g, '');
      const hit = raw && VARIABLES.find((v) => v.name.replace(/^\{|\}$/g, '').toLowerCase() === bare);
      if (hit) return openVariables(i, client, hit.group, Math.floor(VARIABLES.indexOf(hit) / 6));

      const filter = resolveGroup(raw);
      if (filter === undefined) {
        return i.reply({ embeds: [embeds.error(`i don't have a group called \`${raw.slice(0, 20)}\` — try: ${VARIABLE_GROUPS.map((g) => g.id).join(', ')}`)], flags: eph });
      }
      return openVariables(i, client, filter);
    },
  },
];

module.exports = { category: 'utilities', commands };
