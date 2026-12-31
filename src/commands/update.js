/**
 * Update — what's new in NOVI.
 *
 * Prefix-only (NOVI is at Discord's slash-command cap): `n!update` shows
 * the latest changes, buttons page through older ones, `n!update 2`
 * jumps to a page. Entries live in lib/changelog.js — add new ones at
 * the top of that list whenever something ships.
 */
const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} = require('discord.js');
const embeds = require('../lib/embeds');
const changelog = require('../lib/changelog');
const { prefix } = require('../lib/theme');

const PER_PAGE = 2; // releases per page
const pages = () => Math.max(1, Math.ceil(changelog.length / PER_PAGE));
const clamp = (n) => Math.min(Math.max(1, n || 1), pages());

const TAG_ICON = { New: '✦', Improved: '✧', Fixed: '✚' };

function render(page) {
  const p = clamp(page);
  const releases = changelog.slice((p - 1) * PER_PAGE, p * PER_PAGE);
  const lines = ['Every New Command, Feature And UI Change — Newest First.', ''];
  for (const r of releases) {
    const when = new Date(`${r.date}T00:00:00Z`).toLocaleDateString('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
    });
    lines.push(`**${r.title}**`, `-# ${when}`);
    for (const item of r.items) {
      lines.push(`${TAG_ICON[item.tag] ?? '✦'} **${item.tag}** ・ ${item.text}`);
    }
    lines.push('');
  }
  lines.push(`-# Page ${p} Of ${pages()} ・ ${prefix}update <page> For Older Updates`);

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`update:page:${p - 1}`).setLabel('◀')
      .setStyle(ButtonStyle.Secondary).setDisabled(p <= 1),
    new ButtonBuilder().setCustomId('update:noop').setLabel(`${p} / ${pages()}`)
      .setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(`update:page:${p + 1}`).setLabel('▶')
      .setStyle(ButtonStyle.Secondary).setDisabled(p >= pages()),
  );
  return { embeds: [embeds.base(lines.join('\n'), 'Novi Updates')], components: [buttons] };
}

const commands = [
  {
    data: new SlashCommandBuilder().setName('update')
      .setDescription('see what is new in novi — new commands, features and ui changes')
      .addStringOption((o) => o.setName('page').setDescription('page of older updates, e.g. 2').setMaxLength(10)),
    slash: false,
    aliases: ['updates', 'changelog', 'whatsnew', 'upd'],

    async execute(i) {
      const raw = String(i.options.getString('page') ?? '').trim().toLowerCase();
      if (raw && raw !== 'latest' && !/^\d+$/.test(raw)) {
        return i.reply({
          embeds: [embeds.error(`try \`${prefix}update\` for the latest, or \`${prefix}update 2\` for older updates`)],
          flags: MessageFlags.Ephemeral,
        });
      }
      return i.reply(render(raw === 'latest' ? 1 : Number(raw) || 1));
    },
  },
];

const buttons = {
  'update:page': async (i) => {
    const page = Number(i.customId.split(':').at(-1)) || 1;
    return i.update(render(page));
  },
};

module.exports = { category: 'utilities', commands, buttons };
