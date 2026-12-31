/** Search — web search (Bing, keyless), AI answers (NOVI's existing AI path
 * when configured, Wikipedia when it isn't) and Wikipedia lookups.
 * Reverse image search is NOT here: there is no keyless reverse-image API —
 * TinEye, SauceNAO and Bing Visual Search all need a key and Google Lens
 * has no public API — so `n!search` says so honestly instead of faking it.
 * Prefix-only: NOVI is at Discord's 100 slash-command cap. */
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const search = require('../lib/websearch');
const { isModuleOn } = require('../lib/modules');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const MOD = 'search';
const off = () => embeds.warn('the **Search** module is turned off in this server — a staff member can turn it on with `n!setup`');

const commands = [
  {
    section: 'general',
    slash: false,
    cooldown: 5,
    aliases: ['web'],
    shortcuts: { google: 'web', wiki: 'wiki' },
    data: new SlashCommandBuilder().setName('search').setDescription('search the web, ask a question, or look something up')
      .addSubcommand((s) => s.setName('web').setDescription('search the web')
        .addStringOption((o) => o.setName('query').setDescription('what to search for').setRequired(true).setMaxLength(300)))
      .addSubcommand((s) => s.setName('ask').setDescription('ask a question and get an answer')
        .addStringOption((o) => o.setName('question').setDescription('your question').setRequired(true).setMaxLength(500)))
      .addSubcommand((s) => s.setName('wiki').setDescription('look a topic up on Wikipedia')
        .addStringOption((o) => o.setName('topic').setDescription('the topic').setRequired(true).setMaxLength(200)))
      .addSubcommand((s) => s.setName('help').setDescription('show the search help page')),

    async execute(i, client) {
      if (!isModuleOn(i.guildId, MOD)) return i.reply({ embeds: [off()], flags: eph });
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'search');
      const err = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

      try {
        if (sub === 'web') {
          const query = i.options.getString('query', true);
          await i.deferReply();
          const results = await search.bingSearch(query, 5);
          const lines = results.map((r, n) =>
            `${n + 1}. **[${r.title}](${r.url})**${r.snippet ? `\n-# ${r.snippet}` : ''}`);
          return i.editReply({ embeds: [embeds.make(colors.main, lines.join('\n'), `results for "${query}"`.slice(0, 250)).setFooter({ text: 'Results from Bing ・ Novi · Your All-In-One Server Companion' })] });
        }

        if (sub === 'ask') {
          const question = i.options.getString('question', true);
          await i.deferReply();
          const a = await search.answer(question, i.user.id);
          const sourceLine = a.source === 'ai'
            ? `-# answered by NOVI AI${a.left != null ? ` ・ ${a.left} ai request${a.left === 1 ? '' : 's'} left today` : ''}`
            : a.source === 'wikipedia'
              ? `-# from Wikipedia${a.url ? ` ・ [read more](${a.url})` : ''}`
              : `-# from the web${a.url ? ` ・ [source](${a.url})` : ''}`;
          return i.editReply({ embeds: [embeds.make(colors.main, `${a.text}\n${sourceLine}`, a.title ? a.title.slice(0, 250) : 'answer')] });
        }

        if (sub === 'wiki') {
          const topic = i.options.getString('topic', true);
          await i.deferReply();
          const w = await search.wikiSummary(topic);
          if (!w) return i.editReply({ embeds: [embeds.warn(`no Wikipedia page for **${topic}** — try \`n!search web ${topic}\` instead.`)] });
          const e = embeds.make(colors.main, `${w.extract.slice(0, 1900)}\n-# [read more on Wikipedia](${w.url})`, w.title.slice(0, 250));
          if (w.thumbnail) e.setThumbnail(w.thumbnail);
          return i.editReply({ embeds: [e] });
        }
      } catch (e) {
        if (e instanceof search.SearchError) {
          if (i.deferred && !i.replied) return i.editReply({ embeds: [embeds.error(e.message)] });
          return err(e.message);
        }
        if (e?.name === 'AiError') {
          if (i.deferred && !i.replied) return i.editReply({ embeds: [embeds.error(`${e.message} — try again in a moment.`)] });
          return err(`${e.message} — try again in a moment.`);
        }
        throw e;
      }
      return err('something went wrong — try again in a bit.');
    },
  },
];

module.exports = { category: 'utilities', commands };
