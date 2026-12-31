/** trivia · fact · meme · /game (would-you-rather, hangman, number guess) */
const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, ComponentType, MessageFlags,
} = require('discord.js');
const embeds = require('../lib/embeds');
const E = require('../lib/econ');
const core = require('../lib/core');
const { TRIVIA, FACTS, WYR, WORDS } = require('../lib/banks');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const btn = (id, label, style = ButtonStyle.Secondary, o = {}) => { const b = new ButtonBuilder().setCustomId(id).setStyle(style).setDisabled(!!o.disabled); if (label) b.setLabel(label); if (o.emoji) b.setEmoji(o.emoji); return b; };
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const fmt = (i, n) => E.fmt(i.guild.id, n);

const guessModal = (id, title, label, max = 20) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(
  row(new TextInputBuilder().setCustomId('g').setLabel(label).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(max)),
);

// ---------- hangman ----------
const hearts = (n, max = 6) => '❤️'.repeat(n) + '🖤'.repeat(max - n);
function hangmanView(st, over = false) {
  const shown = [...st.word].map((c) => (st.guessed.has(c) || over ? c : '＿')).join(' ');
  const wrong = [...st.guessed].filter((c) => !st.word.includes(c));
  return embeds.make(over ? (st.lives > 0 ? colors.mint : colors.red) : colors.lilac,
    `# ${shown}\n${hearts(st.lives)}\n-# wrong: ${wrong.length ? wrong.join(' ') : '—'}`, '🔤 hangman');
}

// ---------- number guess ----------
const commands = [
  {
    data: new SlashCommandBuilder().setName('trivia').setDescription('answer a trivia question and earn a little reward')
      .addStringOption((o) => o.setName('category').setDescription('pick a topic').addChoices(
        ...['general', 'science', 'geography', 'animals'].map((c) => ({ name: c, value: c })))),
    async execute(i) {
      const cat = i.options.getString('category');
      const [category, q, opts] = pick(TRIVIA.filter((t) => !cat || t[0] === cat));
      const order = shuffle(opts), correct = opts[0];
      const letters = ['A', 'B', 'C', 'D'];
      const buttons = (disabled = false, chosen = null) => row(...order.map((o, n) => btn(`tv:${n}`, `${letters[n]}  ${o}`.slice(0, 80),
        disabled ? (o === correct ? ButtonStyle.Success : o === chosen ? ButtonStyle.Danger : ButtonStyle.Secondary) : ButtonStyle.Primary, { disabled })));
      await i.reply({ embeds: [embeds.make(colors.lilac, `**${q}**\n-# ${category} ・ first correct answer wins ・ 20 seconds`, '🧠 trivia')], components: [buttons()] });
      const msg = await i.fetchReply();
      const wrong = new Set();
      const collector = msg.createMessageComponentCollector({ componentType: ComponentType.Button, time: 20_000 });
      collector.on('collect', async (x) => {
        if (wrong.has(x.user.id)) return x.reply({ embeds: [embeds.warn("you already guessed — let someone else try!")], flags: eph });
        const pickIdx = Number(x.customId.slice(3));
        if (order[pickIdx] !== correct) { wrong.add(x.user.id); return x.reply({ embeds: [embeds.error('not quite!')], flags: eph }); }
        const reward = 25;
        E.credit(x.guild.id, x.user.id, reward, 'trivia');
        core.bump(x.guild.id, x.user.id, 'gamesWon');
        collector.stop('won');
        await x.update({ embeds: [embeds.make(colors.mint, `**${q}**\n✅ **${correct}**\n${x.user} got it and earned ${E.fmt(x.guild.id, reward)} ♡`, '🧠 trivia')], components: [buttons(true, correct)] });
      });
      collector.on('end', (_, reason) => {
        if (reason !== 'won') i.editReply({ embeds: [embeds.make(colors.butter, `**${q}**\nnobody got it — the answer was **${correct}**`, '🧠 trivia')], components: [buttons(true)] }).catch(() => {});
      });
    },
  },

  {
    data: new SlashCommandBuilder().setName('fact').setDescription('a random fun fact'),
    async execute(i) { await i.reply({ embeds: [embeds.make(colors.sky, `💡 ${pick(FACTS)}`)] }); },
  },

  {
    data: new SlashCommandBuilder().setName('meme').setDescription('a random meme'),
    async execute(i) {
      await i.deferReply();
      try {
        const res = await fetch('https://meme-api.com/gimme', { signal: AbortSignal.timeout(6000) });
        const m = await res.json();
        if (!m?.url || m.nsfw || !/^https:\/\/(i\.redd\.it|preview\.redd\.it|i\.imgur\.com)\//.test(m.url)) throw new Error('no usable meme');
        await i.editReply({ embeds: [embeds.make(colors.main, null, String(m.title ?? 'meme').slice(0, 250)).setImage(m.url).setFooter({ text: `r/${m.subreddit ?? 'memes'}` })] });
      } catch { await i.editReply({ embeds: [embeds.warn("couldn't fetch a meme right now — try again in a bit.")] }); }
    },
  },

  {
    shortcuts: { wouldyourather: 'wyr', wyr: 'wyr', hangman: 'hangman', numberguess: 'numberguess', guess: 'numberguess' },
    data: new SlashCommandBuilder().setName('game').setDescription('would you rather, hangman and number guess')
      .addSubcommand((s) => s.setName('wyr').setDescription('would you rather… vote with the buttons'))
      .addSubcommand((s) => s.setName('hangman').setDescription('guess the word before you run out of hearts'))
      .addSubcommand((s) => s.setName('numberguess').setDescription('guess my hidden number')
        .addIntegerOption((o) => o.setName('max').setDescription('highest number (default 100)').setMinValue(10).setMaxValue(1000)))
      .addSubcommand((s) => s.setName('help').setDescription('show the games help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'game');

      // ---------- would you rather ----------
      if (sub === 'wyr') {
        const [a, b] = pick(WYR), votes = new Map();
        const tally = () => { const A = [...votes.values()].filter((v) => v === 0).length, B = votes.size - A, t = Math.max(1, votes.size); return [A, B, t]; };
        const view = (done = false) => {
          const [A, B, t] = tally();
          return embeds.make(colors.peach, `🅰️ **${a}**\n${core.bar(A / t)} ${A} (${Math.round((A / t) * 100)}%)\n\n🅱️ **${b}**\n${core.bar(B / t)} ${B} (${Math.round((B / t) * 100)}%)\n-# ${done ? 'voting closed' : 'you can change your vote · closes in 60s'}`, '🤔 would you rather…');
        };
        const buttons = (d = false) => row(btn('wy:0', 'A', ButtonStyle.Primary, { disabled: d, emoji: '🅰️' }), btn('wy:1', 'B', ButtonStyle.Danger, { disabled: d, emoji: '🅱️' }));
        await i.reply({ embeds: [view()], components: [buttons()] });
        const collector = (await i.fetchReply()).createMessageComponentCollector({ componentType: ComponentType.Button, time: 60_000 });
        collector.on('collect', async (x) => { votes.set(x.user.id, Number(x.customId.slice(3))); await x.update({ embeds: [view()] }); });
        collector.on('end', () => i.editReply({ embeds: [view(true)], components: [buttons(true)] }).catch(() => {}));
        return;
      }

      // ---------- hangman ----------
      if (sub === 'hangman') {
        const st = { word: pick(WORDS), guessed: new Set(), lives: 6 };
        const controls = (d = false) => row(btn('hm:guess', 'guess', ButtonStyle.Primary, { disabled: d, emoji: '🔤' }), btn('hm:quit', 'give up', ButtonStyle.Secondary, { disabled: d }));
        await i.reply({ embeds: [hangmanView(st)], components: [controls()] });
        const collector = (await i.fetchReply()).createMessageComponentCollector({ componentType: ComponentType.Button, time: 5 * 60_000 });
        const finish = async (won, source) => {
          collector.stop('done');
          let extra = '';
          if (won) { const r = 30 + st.lives * 5; E.credit(i.guild.id, i.user.id, r, 'hangman'); core.bump(i.guild.id, i.user.id, 'gamesWon'); extra = `\nyou earned ${fmt(i, r)} ♡`; }
          const e = hangmanView(st, true).setDescription(`# ${[...st.word].join(' ')}\n${hearts(st.lives)}\n${won ? '🎉 you got it!' : `the word was **${st.word}**`}${extra}`);
          await (source ?? i).editReply({ embeds: [e], components: [controls(true)] }).catch(() => {});
        };
        collector.on('collect', async (x) => {
          if (x.user.id !== i.user.id) return x.reply({ embeds: [embeds.warn('start your own with `/game hangman`~')], flags: eph });
          if (x.customId === 'hm:quit') { st.lives = 0; await x.deferUpdate(); return finish(false, x); }
          await x.showModal(guessModal(`hm:m:${x.id}`, 'hangman', 'a letter, or the whole word'));
          const sub2 = await x.awaitModalSubmit({ time: 60_000, filter: (m) => m.customId === `hm:m:${x.id}` && m.user.id === x.user.id }).catch(() => null);
          if (!sub2) return;
          const g = sub2.fields.getTextInputValue('g').trim().toLowerCase();
          if (!/^[a-z]+$/.test(g)) return sub2.reply({ embeds: [embeds.warn('letters only please~')], flags: eph });
          if (g.length === 1) {
            if (st.guessed.has(g)) return sub2.reply({ embeds: [embeds.warn(`you already tried **${g}**`)], flags: eph });
            st.guessed.add(g);
            if (!st.word.includes(g)) st.lives--;
          } else if (g === st.word) [...st.word].forEach((c) => st.guessed.add(c));
          else st.lives--;
          const won = [...st.word].every((c) => st.guessed.has(c));
          await sub2.deferUpdate();
          if (won || st.lives <= 0) return finish(won, sub2);
          await sub2.editReply({ embeds: [hangmanView(st)], components: [controls()] });
        });
        collector.on('end', (_, r) => { if (r !== 'done') i.editReply({ embeds: [hangmanView(st, true)], components: [controls(true)] }).catch(() => {}); });
        return;
      }

      // ---------- number guess ----------
      const max = i.options.getInteger('max') ?? 100, secret = 1 + Math.floor(Math.random() * max);
      const st = { tries: 7, hist: [] };
      const view = (note = '', done = false) => embeds.make(done ? colors.mint : colors.lilac, `i'm thinking of a number from **1** to **${max}**\n${note}\n-# tries left: ${st.tries} ・ ${st.hist.length ? st.hist.join(' · ') : 'no guesses yet'}`, '🔢 number guess');
      const controls = (d = false) => row(btn('ng:guess', 'guess', ButtonStyle.Primary, { disabled: d, emoji: '🔢' }));
      await i.reply({ embeds: [view()], components: [controls()] });
      const collector = (await i.fetchReply()).createMessageComponentCollector({ componentType: ComponentType.Button, time: 5 * 60_000 });
      collector.on('collect', async (x) => {
        if (x.user.id !== i.user.id) return x.reply({ embeds: [embeds.warn('start your own with `/game numberguess`~')], flags: eph });
        await x.showModal(guessModal(`ng:m:${x.id}`, 'number guess', `your guess (1-${max})`, 5));
        const sub2 = await x.awaitModalSubmit({ time: 60_000, filter: (m) => m.customId === `ng:m:${x.id}` && m.user.id === x.user.id }).catch(() => null);
        if (!sub2) return;
        const n = Number(sub2.fields.getTextInputValue('g'));
        if (!Number.isInteger(n) || n < 1 || n > max) return sub2.reply({ embeds: [embeds.warn(`pick a whole number from 1 to ${max}.`)], flags: eph });
        st.tries--; st.hist.push(n);
        await sub2.deferUpdate();
        if (n === secret) {
          const r = 20 + st.tries * 15; E.credit(i.guild.id, i.user.id, r, 'number guess'); core.bump(i.guild.id, i.user.id, 'gamesWon');
          collector.stop('done');
          return sub2.editReply({ embeds: [view(`🎉 it was **${secret}**! you earned ${fmt(i, r)} ♡`, true)], components: [controls(true)] });
        }
        if (st.tries <= 0) { collector.stop('done'); return sub2.editReply({ embeds: [view(`out of tries — it was **${secret}**`, true).setColor(colors.red)], components: [controls(true)] }); }
        await sub2.editReply({ embeds: [view(n < secret ? '📈 higher!' : '📉 lower!')] });
      });
      collector.on('end', (_, r) => { if (r !== 'done') i.editReply({ embeds: [view(`time's up — it was **${secret}**`, true).setColor(colors.butter)], components: [controls(true)] }).catch(() => {}); });
    },
  },
];

module.exports = { category: 'entertainment', commands };
