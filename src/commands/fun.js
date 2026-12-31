const { SlashCommandBuilder } = require('discord.js');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const { bar } = require('../lib/ui');

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const ANSWERS = [
  'it is certain ♡', 'without a doubt', 'yes, definitely', 'you may rely on it', 'most likely',
  'signs point to yes', 'ask again later~', 'hmm, hard to say', 'better not tell you now',
  "don't count on it", 'my sources say no', 'very doubtful',
];


const HUGS = ['wraps {b} in a big warm hug', 'gives {b} a cozy cosmic hug', 'hugs {b} tightly'];
const PATS = ['gently pats {b} on the head', 'gives {b} some soft headpats', 'pats {b} — so fluffy!'];
const social = (name, verb, lines, emoji) => ({
  data: new SlashCommandBuilder().setName(name).setDescription(`${verb} someone`)
    .addUserOption((o) => o.setName('user').setDescription('who?').setRequired(true)),
  async execute(i) {
    const t = i.options.getUser('user', true);
    if (t.id === i.user.id) return i.reply({ embeds: [embeds.make(colors.peach, `${emoji} novi gives ${i.user} one — you deserve it ♡`)] });
    await i.reply({ embeds: [embeds.make(colors.peach, `${emoji} ${i.user} ${pick(lines).replace('{b}', t.toString())}`)] });
  },
});

const RPS = ['rock', 'paper', 'scissors'];
const RPS_EMOJI = { rock: '🪨', paper: '📄', scissors: '✂️' };
const BEATS = { rock: 'scissors', paper: 'rock', scissors: 'paper' };

const commands = [
  {
    data: new SlashCommandBuilder().setName('8ball').setDescription('ask the magic 8ball')
      .addStringOption((o) => o.setName('question').setDescription('what do you want to know?').setRequired(true).setMaxLength(200)),
    async execute(i) {
      await i.reply({
        embeds: [embeds.make(colors.lilac, `**${i.options.getString('question')}**\n\n🎱 ${pick(ANSWERS)}`)],
      });
    },
  },
  {
    data: new SlashCommandBuilder().setName('coinflip').setDescription('flip a coin'),
    async execute(i) {
      await i.reply({ embeds: [embeds.make(colors.butter, `🪙 it landed on **${pick(['heads', 'tails'])}**!`)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('roll').setDescription('roll some dice')
      .addIntegerOption((o) => o.setName('sides').setDescription('sides per die (default 6)').setMinValue(2).setMaxValue(1000))
      .addIntegerOption((o) => o.setName('dice').setDescription('how many dice (default 1)').setMinValue(1).setMaxValue(10)),
    async execute(i) {
      const sides = i.options.getInteger('sides') ?? 6;
      const n = i.options.getInteger('dice') ?? 1;
      const rolls = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * sides));
      const total = rolls.reduce((a, b) => a + b, 0);
      await i.reply({
        embeds: [embeds.make(colors.peach, `🎲 **${total}**${n > 1 ? `\n-# ${rolls.join(' + ')}` : ''}`, `${n}d${sides}`)],
      });
    },
  },
  {
    data: new SlashCommandBuilder().setName('choose').setDescription("can't decide? let me pick")
      .addStringOption((o) => o.setName('options').setDescription('separate with commas: pizza, sushi, tacos').setRequired(true)),
    async execute(i) {
      const opts = i.options.getString('options', true).split(/[,|]/).map((s) => s.trim()).filter(Boolean);
      if (opts.length < 2) return i.reply({ embeds: [embeds.error('give me at least two options, separated by commas~')], flags: 64 });
      await i.reply({ embeds: [embeds.make(colors.mint, `✧ i choose… **${pick(opts)}**!`)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('ship').setDescription('check the compatibility of two people')
      .addUserOption((o) => o.setName('first').setDescription('first person').setRequired(true))
      .addUserOption((o) => o.setName('second').setDescription('second person (defaults to you)')),
    async execute(i) {
      const a = i.options.getUser('first', true);
      const b = i.options.getUser('second') ?? i.user;
      const key = [a.id, b.id].sort().join('');
      let h = 7;
      for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) % 1009;
      const pct = h % 101;
      const note = pct > 85 ? 'soulmates 💞' : pct > 60 ? 'so cute together ♡' : pct > 35 ? 'could work with some effort~' : pct > 15 ? 'just friends, maybe?' : 'oof… 🥀';
      await i.reply({
        embeds: [embeds.make(colors.main, `${a} 💗 ${b}\n\n**${pct}%** ${bar(pct / 100, 12)}\n-# ${note}`, '💞 compatibility')],
      });
    },
  },
  social('hug', 'hug', HUGS, '🤗'),
  social('pat', 'pat', PATS, '🫶'),
  {
    data: new SlashCommandBuilder().setName('rps').setDescription('rock paper scissors against me')
      .addStringOption((o) => o.setName('choice').setDescription('your move').setRequired(true)
        .addChoices(...RPS.map((r) => ({ name: r, value: r })))),
    async execute(i) {
      const you = i.options.getString('choice', true);
      const me = pick(RPS);
      const [text, color] = you === me ? ["it's a tie~", colors.butter] : BEATS[you] === me ? ['you win! ✧', colors.mint] : ['i win! ♡', colors.peach];
      await i.reply({ embeds: [embeds.make(color, `${RPS_EMOJI[you]} **you** vs **me** ${RPS_EMOJI[me]}\n\n${text}`)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('rate').setDescription('let me rate anything')
      .addStringOption((o) => o.setName('thing').setDescription('what should i rate?').setRequired(true).setMaxLength(100)),
    async execute(i) {
      const thing = i.options.getString('thing', true);
      const score = Math.floor(Math.random() * 11);
      await i.reply({ embeds: [embeds.make(colors.lilac, `i rate **${thing}** a **${score}/10** ${score >= 8 ? '✦' : score >= 5 ? '♡' : '…'}`)] });
    },
  },
];

module.exports = { category: 'entertainment', commands };
