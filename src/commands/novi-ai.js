/** NOVI AI — /chat, /ask and the /ai toolbox. needs AI_API_KEY (see README). */
const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const ai = require('../lib/ai');
const core = require('../lib/core');
const hooks = require('../lib/hooks');
const cooldowns = require('../lib/cooldowns');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const LANGS = ['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'ko', 'zh'];

/** run a prompt and show the answer. returns after replying. */
async function respond(i, { prompt, extra = '', memory = false, tokens = 700, title = null }) {
  if (!ai.configured()) return i.reply({ embeds: [embeds.error("ai isn't set up yet — the bot owner needs to add `AI_API_KEY`.")], flags: eph });
  if (!db.guild(i.guild.id).ai.enabled) return i.reply({ embeds: [embeds.warn('ai is turned off in this server.')], flags: eph });
  const quota = ai.useQuota(i.user.id);
  if (quota < 0) return i.reply({ embeds: [embeds.warn(`you've used all ${ai.dailyLimit()} ai requests for today — they reset tomorrow ♡`)], flags: eph });

  await i.deferReply();
  const user = core.user(i.user.id);
  try {
    const history = memory && user.ai.memory ? ai.history(i.user.id).map(({ role, content }) => ({ role, content })) : [];
    const text = await ai.complete({ system: ai.systemPrompt(user, extra), messages: [...history, { role: 'user', content: prompt }], maxTokens: tokens });
    if (!text) throw new ai.AiError('empty answer', 'empty');
    if (memory) ai.remember(i.user.id, prompt, text);
    const e = embeds.base(text.slice(0, 4000), title).setFooter({ text: `${quota} ai request${quota === 1 ? '' : 's'} left today ・ ai can make mistakes` });
    await i.editReply({ embeds: [e] });
  } catch (err) {
    if (!(err instanceof ai.AiError)) throw err;
    await i.editReply({ embeds: [embeds.error(err.code === 'auth' ? 'the ai key was rejected — the bot owner should check `AI_API_KEY`.' : `${err.message} — try again in a moment.`)] });
  }
}

const textOpt = (o, name = 'text', desc = 'your text', max = 1500) => o.setName(name).setDescription(desc).setRequired(true).setMaxLength(max);

const commands = [
  {
    data: new SlashCommandBuilder().setName('chat').setDescription('chat with novi (it remembers the conversation)')
      .addStringOption((o) => textOpt(o, 'message', 'what do you want to say?')),
    execute: (i) => respond(i, { prompt: i.options.getString('message', true), memory: true }),
  },
  {
    data: new SlashCommandBuilder().setName('ask').setDescription('ask novi a one-off question')
      .addStringOption((o) => textOpt(o, 'question', 'what do you want to know?')),
    execute: (i) => respond(i, { prompt: i.options.getString('question', true) }),
  },
  {
    shortcuts: {
      summarise: 'summarise', summarize: 'summarise', translate: 'translate', explain: 'explain', rewrite: 'rewrite',
      brainstorm: 'brainstorm', personality: 'personality', 'clear-chat': 'clear', 'ai-settings': 'settings',
    },
    data: new SlashCommandBuilder().setName('ai').setDescription('novi ai tools')
      .addSubcommand((s) => s.setName('summarise').setDescription('summarise some text, or the last messages in this channel')
        .addStringOption((o) => o.setName('text').setDescription('text to summarise').setMaxLength(3000))
        .addIntegerOption((o) => o.setName('messages').setDescription('or: summarise the last N messages here (2-40)').setMinValue(2).setMaxValue(40)))
      .addSubcommand((s) => s.setName('translate').setDescription('translate text')
        .addStringOption((o) => o.setName('language').setDescription('to which language? e.g. spanish').setRequired(true).setMaxLength(30))
        .addStringOption((o) => textOpt(o, 'text', 'the text to translate', 1500)))
      .addSubcommand((s) => s.setName('explain').setDescription('explain something simply')
        .addStringOption((o) => textOpt(o, 'topic', 'what should i explain?', 500)))
      .addSubcommand((s) => s.setName('rewrite').setDescription('rewrite text in a style')
        .addStringOption((o) => o.setName('style').setDescription('e.g. friendlier, shorter, formal').setRequired(true).setMaxLength(40))
        .addStringOption((o) => textOpt(o, 'text', 'the text to rewrite', 1500)))
      .addSubcommand((s) => s.setName('brainstorm').setDescription('get ideas on a topic')
        .addStringOption((o) => textOpt(o, 'topic', 'what are you brainstorming?', 300)))
      .addSubcommand((s) => s.setName('personality').setDescription("change novi's tone for you")
        .addStringOption((o) => o.setName('style').setDescription('how should novi sound?').setRequired(true)
          .addChoices(...Object.keys(ai.PERSONALITIES).map((k) => ({ name: k, value: k })))))
      .addSubcommand((s) => s.setName('clear').setDescription('forget our conversation'))
      .addSubcommand((s) => s.setName('settings').setDescription('your ai settings, privacy and stored data')
        .addBooleanOption((o) => o.setName('memory').setDescription('let novi remember our chat (default on)'))
        .addIntegerOption((o) => o.setName('retention').setDescription('forget chats after N hours (1-168)').setMinValue(1).setMaxValue(168))
        .addStringOption((o) => o.setName('language').setDescription('reply language code').addChoices(...LANGS.map((l) => ({ name: l, value: l })))))
      .addSubcommand((s) => s.setName('server').setDescription('(staff) turn ai on or off in this server')
        .addBooleanOption((o) => o.setName('enabled').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the NOVI AI help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), u = core.user(i.user.id);
      if (sub === 'help') return openCmdHelp(i, client, 'ai');

      if (sub === 'summarise') {
        const n = i.options.getInteger('messages'), text = i.options.getString('text');
        if (!n && !text) return i.reply({ embeds: [embeds.error('give me some `text`, or a number of `messages` to summarise.')], flags: eph });
        let body = text;
        if (n) { // explicit, one-time read of recent messages in this channel — only because you asked
          const msgs = await i.channel.messages.fetch({ limit: n + 1 }).catch(() => null);
          if (!msgs) return i.reply({ embeds: [embeds.error("i can't read the messages here — i need **Read Message History**.")], flags: eph });
          body = [...msgs.values()].reverse().filter((m) => !m.author.bot && m.content && m.id !== i.message?.id).map((m) => `${m.member?.displayName ?? m.author.username}: ${m.content.slice(0, 300)}`).join('\n').slice(0, 6000);
          if (!body) return i.reply({ embeds: [embeds.info('there was nothing to summarise.')], flags: eph });
        }
        return respond(i, { prompt: `Summarise the following clearly in a few bullet points:\n\n${body}`, title: '📝 summary', tokens: 500 });
      }
      if (sub === 'translate') return respond(i, { prompt: `Translate this text to ${i.options.getString('language', true)}. Reply with only the translation.\n\n${i.options.getString('text', true)}`, title: '🌍 translation', tokens: 600 });
      if (sub === 'explain') return respond(i, { prompt: `Explain this in simple, friendly terms with a small example if it helps: ${i.options.getString('topic', true)}`, title: '💡 explained' });
      if (sub === 'rewrite') return respond(i, { prompt: `Rewrite the text below to sound ${i.options.getString('style', true)}. Reply with only the rewritten text.\n\n${i.options.getString('text', true)}`, title: '✍️ rewrite', tokens: 600 });
      if (sub === 'brainstorm') return respond(i, { prompt: `Give me 8 creative, distinct ideas about: ${i.options.getString('topic', true)}. Use a short numbered list.`, title: '🧠 ideas', tokens: 600 });

      if (sub === 'personality') { u.ai.personality = i.options.getString('style', true); db.save(); return i.reply({ embeds: [embeds.success(`novi will sound **${u.ai.personality}** with you from now on`)], flags: eph }); }
      if (sub === 'clear') { u.ai.history = []; db.save(); return i.reply({ embeds: [embeds.success("i've forgotten our conversation ♡")], flags: eph }); }

      if (sub === 'server') {
        if (!i.member.permissions.has(P.ManageGuild)) return i.reply({ embeds: [embeds.error('only staff with **Manage Server** can change this.')], flags: eph });
        db.guild(i.guild.id).ai.enabled = i.options.getBoolean('enabled', true); db.save();
        return i.reply({ embeds: [embeds.success(`ai is now **${db.guild(i.guild.id).ai.enabled ? 'on' : 'off'}** in this server`)] });
      }

      // settings
      const mem = i.options.getBoolean('memory'), ret = i.options.getInteger('retention'), lang = i.options.getString('language');
      if (mem !== null) u.ai.memory = mem;
      if (ret) u.ai.retention = ret;
      if (lang) u.prefs.lang = lang;
      if (mem === false) u.ai.history = [];
      db.save();
      await i.reply({
        embeds: [embeds.base([
          `**personality** ・ ${u.ai.personality}`, `**memory** ・ ${u.ai.memory ? 'on' : 'off'} (forgets after ${u.ai.retention}h)`, `**language** ・ ${u.prefs.lang}`,
          `**stored right now** ・ ${ai.history(i.user.id).length} message${ai.history(i.user.id).length === 1 ? '' : 's'}`,
          `**today's usage** ・ ${u.ai.usage.day === core.dayKey() ? u.ai.usage.n : 0}/${ai.dailyLimit()}`,
          '\n-# i only keep what you say to /chat (never other chats), and `/ai clear` deletes it any time.',
        ].join('\n'), '🤖 ai settings')],
        flags: eph, private: true,
      });
    },
  },
];

// "@NOVI how's it going?" -> a natural chat reply (only when ai is set up and no command matched)
hooks.mention = async (client, message, text) => {
  if (!ai.configured() || !db.guild(message.guild.id).ai.enabled || !text.trim()) return false;
  if (cooldowns.check('chat', message.author.id)) return true; // swallow quietly while cooling down
  const quota = ai.useQuota(message.author.id);
  if (quota < 0) { message.reply({ embeds: [embeds.warn("you've used today's ai requests — back tomorrow ♡")], failIfNotFound: false }).catch(() => {}); return true; }
  message.channel.sendTyping?.().catch(() => {});
  const user = core.user(message.author.id);
  try {
    const history = user.ai.memory ? ai.history(message.author.id).map(({ role, content }) => ({ role, content })) : [];
    const reply = await ai.complete({ system: ai.systemPrompt(user), messages: [...history, { role: 'user', content: text.slice(0, 1500) }] });
    if (!reply) return true;
    ai.remember(message.author.id, text, reply);
    await message.reply({ content: reply.slice(0, 1900), failIfNotFound: false, allowedMentions: { parse: [], repliedUser: false } });
  } catch { message.reply({ content: 'my thoughts got tangled for a second — try again? ♡', failIfNotFound: false }).catch(() => {}); }
  return true;
};

module.exports = { category: 'ai', commands, respond };
