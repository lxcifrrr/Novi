/** Code runner — run code in many languages, right from Discord.
 * Free and keyless via the public Judge0 CE instance (Piston's public API
 * is whitelist-only since 2026-02-15 and answers 401 from this VM).
 * Runs are sandboxed, capped at 5s CPU / 10s wall / 256MB, output is cut
 * off at 1500 characters, and code mentioning NOVI's secret names is
 * rejected — never paste tokens or keys into code.
 * Prefix-only: NOVI is at Discord's 100 slash-command cap. */
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const runner = require('../lib/coderunner');
const { isModuleOn } = require('../lib/modules');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const MOD = 'coderunner';
const off = () => embeds.warn('the **Code runner** module is turned off in this server — a staff member can turn it on with `n!setup`');

const commands = [
  {
    section: 'fun',
    slash: false,
    cooldown: 8,
    aliases: ['run'],
    data: new SlashCommandBuilder().setName('coderunner').setDescription('run code in many languages')
      .addSubcommand((s) => s.setName('run').setDescription('run some code')
        .addStringOption((o) => o.setName('language').setDescription('e.g. python, javascript, rust — leave out for python, or use a ```lang fence').setMaxLength(30))
        .addStringOption((o) => o.setName('code').setDescription('the code to run (a ``` code block works best) — leave the language out and just paste code').setMaxLength(5000)))
      .addSubcommand((s) => s.setName('languages').setDescription('see every language you can run'))
      .addSubcommand((s) => s.setName('help').setDescription('show the code runner help page')),

    async execute(i, client) {
      if (!isModuleOn(i.guildId, MOD)) return i.reply({ embeds: [off()], flags: eph });
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'coderunner');
      const err = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

      if (sub === 'languages') {
        const list = runner.languageList();
        const lines = list.map((l) => `\`${l.key}\` ・ ${l.label}`);
        return i.reply({ embeds: [embeds.make(colors.main, `${lines.join('\n')}\n-# run with \`n!run <language> \`\`\`code\`\`\`\` — no language means python`, 'languages you can run')] });
      }

      if (sub === 'run') {
        // Prefix parsing splits the first word into `language` and the rest
        // into `code` — so `n!run print(1)` lands as language='print(1)'
        // with no code, and a bare fence lands as language='```python'.
        // Sort that out here; the lib also re-interprets an unknown
        // language word as code, as a second line of defence.
        let language = i.options.getString('language');
        let code = i.options.getString('code');
        if (!code && language) {
          if (runner.resolveLang(language)) return err('give me some code to run — e.g. `n!run python print("hi")`.');
          code = language; language = null;
        }
        if (!code) return err('give me some code to run — e.g. `n!run python print("hi")`.');
        await i.deferReply();
        try {
          const r = await runner.run(language, code);
          const statusIcon = r.statusId === 3 ? '✅' : r.statusId === 5 || r.statusId === 6 ? '⚠️' : '❌';
          const out = r.output ? `\`\`\`\n${r.output.replace(/```/g, "'''")}\n\`\`\`` : '-# (no output)';
          const meta = [`${statusIcon} ${r.status}`, r.label, r.time != null ? `${r.time}s` : null, r.memory != null ? `${Math.round(r.memory / 1024)} MB` : null].filter(Boolean).join(' ・ ');
          return i.editReply({ embeds: [embeds.make(colors.main, `${out}\n-# ${meta}`, 'ran your code')] });
        } catch (e) {
          if (e instanceof runner.RunError) return i.editReply({ embeds: [embeds.error(e.message)] });
          throw e;
        }
      }
      return err('something went wrong — try again in a bit.');
    },
  },
];

module.exports = { category: 'entertainment', commands };
