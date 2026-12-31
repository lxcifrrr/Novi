/** NOVI Creator Studio — captions, bios, usernames, quotes, aesthetics, prompts, names, writing help, ideas.
 *  uses AI when it is set up; otherwise falls back to built-in generators (all original). */
const { SlashCommandBuilder } = require('discord.js');
const embeds = require('../lib/embeds');
const ai = require('../lib/ai');
const db = require('../lib/db');
const { colors } = require('../lib/theme');
const { respond } = require('./novi-ai');
const { openCmdHelp } = require('../lib/menu');

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const many = (n, fn) => { const out = new Set(); let guard = 0; while (out.size < n && guard++ < n * 20) out.add(fn()); return [...out]; };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const num = (a = 1, b = 99) => a + Math.floor(Math.random() * (b - a + 1));
const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12);

const W = {
  cute: { adj: ['soft', 'tiny', 'fluffy', 'sweet', 'cozy', 'peachy', 'dreamy', 'bubbly', 'sunny', 'sleepy'], noun: ['mochi', 'pixel', 'kitten', 'cloud', 'petal', 'bunny', 'comet', 'sprinkle', 'pebble', 'lantern'] },
  aesthetic: { adj: ['velvet', 'amber', 'neon', 'lunar', 'ivory', 'cobalt', 'sable', 'opal', 'faded', 'golden'], noun: ['echo', 'bloom', 'static', 'haze', 'orbit', 'muse', 'tide', 'ember', 'prism', 'dusk'] },
  funny: { adj: ['sleepy', 'chaotic', 'suspicious', 'dramatic', 'unbothered', 'caffeinated', 'confused', 'feral'], noun: ['potato', 'goblin', 'noodle', 'toaster', 'raccoon', 'pickle', 'waffle', 'sock'] },
  chill: { adj: ['quiet', 'mellow', 'steady', 'easy', 'calm', 'slow', 'drifting', 'lowkey'], noun: ['river', 'breeze', 'harbor', 'meadow', 'pine', 'sunday', 'lagoon', 'moss'] },
  bold: { adj: ['brave', 'iron', 'wild', 'swift', 'fierce', 'bright', 'storm', 'rogue'], noun: ['falcon', 'blaze', 'titan', 'comet', 'wolf', 'forge', 'vector', 'rift'] },
};
const words = (style) => W[style] ?? W.cute;

const QUOTES = [
  'small steps still move you forward.', 'be gentle with the version of you that is still learning.', 'the quiet days build the loud wins.',
  'you are allowed to take up space.', 'make something today that your future self will thank you for.', 'rest is part of the work.',
  'curiosity is a kind of courage.', 'not every season is for blooming — some are for roots.', 'start messy. polish later.',
  'the best view comes after the hardest climb, but the climb is also the story.', 'you do not have to be loud to be heard.',
  'good things take time, and so do you.', 'your pace is still a pace.', 'write the first line badly. then write the second.',
  'what you water, grows.', 'even the moon changes shape and stays whole.',
];
const PALETTES = [
  ['velvet dusk', ['#2b1b3d', '#5b3a82', '#9b7bff', '#d8ccff', '#f5e9ff'], 'twilight, calm, slightly dramatic'],
  ['peach soda', ['#ffb5a7', '#fcd5ce', '#f8edeb', '#f9dcc4', '#fec89a'], 'warm, soft, summery'],
  ['sea glass', ['#264653', '#2a9d8f', '#8ecae6', '#cdeac0', '#f1faee'], 'fresh, coastal, clear'],
  ['midnight diner', ['#0b132b', '#1c2541', '#3a506b', '#5bc0be', '#fefae0'], 'neon-lit, nostalgic, late-night'],
  ['cherry static', ['#3d0c11', '#a4161a', '#e5383b', '#f4a6a6', '#fff0f0'], 'bold, romantic, a little rebellious'],
  ['matcha morning', ['#344e41', '#588157', '#a3b18a', '#dad7cd', '#fefae0'], 'earthy, slow, grounded'],
  ['bubblegum arcade', ['#ff70a6', '#ff9770', '#ffd670', '#e9ff70', '#70d6ff'], 'playful, loud, joyful'],
];
const MOODS = ['cozy', 'dreamy', 'nostalgic', 'electric', 'soft-focus', 'golden-hour', 'rainy-window', 'main-character'];
const EMOJI = ['✨', '🌙', '🍓', '🫧', '🌷', '🎧', '☁️', '🕯️', '🪩', '🌿', '🍵', '💫'];
const PROMPT_BITS = {
  who: ['a lighthouse keeper', 'a retired space pirate', 'a baker with a secret', 'two rival gardeners', 'a robot learning to paint', 'a village that never sleeps', 'the last librarian'],
  goal: ['must deliver one impossible letter', 'finds a map drawn on their own hand', 'has to win back a stolen season', 'discovers a door that was not there yesterday', 'agrees to one last job', 'wakes up with a new talent every morning'],
  twist: ['but the weather keeps changing the rules', 'while everyone else forgets it ever happened', 'and every answer opens two new questions', 'with a stranger who knows their name', 'before the lanterns go out'],
};
const IDEAS = {
  content: ['a "day in my life" but everything is in 30-second chapters', 'a weekly series ranking tiny everyday joys', 'a before/after of a space you made cozy', 'a "things nobody tells you about…" list from your hobby', 'a 5-photo story told only with one colour', 'a community challenge with a simple hashtag'],
  project: ['a pocket zine of your favourite recipes', 'a playlist that tells a story in 10 tracks', 'a tiny game with only one mechanic', 'a hand-drawn map of your favourite places', 'a monthly sketchbook with one rule', 'a mini website that is just one good idea'],
  event: ['a cozy movie night with theme snacks', 'a "show your setup" tour', 'a collaborative story, one line per person', 'a themed color-day with matching outfits', 'a skill-swap where everyone teaches 5 minutes', 'a photo scavenger hunt with silly prompts'],
};
const SYL = { fantasy: ['ae', 'lor', 'ith', 'vel', 'sa', 'ra', 'mor', 'el', 'dra', 'kai', 'nu', 'shi', 'ta', 'ven', 'lyn', 'ori'], scifi: ['zy', 'tra', 'xo', 'nex', 'vor', 'qua', 'ion', 'kel', 'zar', 'ty', 'rix', 'ora', 'dek', 'syn'] };
const PET = { a: ['biscuit', 'mochi', 'pepper', 'nugget', 'waffles', 'clover', 'peanut', 'sprout', 'maple', 'olive', 'poppy', 'ziggy'] };
const PLACE = { a: ['silver', 'mist', 'amber', 'raven', 'ember', 'willow', 'frost', 'golden', 'hollow', 'starlit'], b: ['haven', 'wood', 'vale', 'harbor', 'reach', 'hollow', 'glen', 'spire', 'cross', 'fall'] };

// ---------- offline generators ----------
const offline = {
  username: (topic, style) => many(8, () => {
    const w = words(style), t = slug(topic);
    return pick([() => `${pick(w.adj)}${pick(w.noun)}`, () => `${pick(w.adj)}.${pick(w.noun)}`, () => `${pick(w.noun)}_${num(1, 99)}`, () => `${t || pick(w.noun)}${pick(w.noun)}`, () => `${pick(w.adj)}${t || pick(w.noun)}`, () => `${pick(w.noun)}${pick(w.adj)}${num(1, 9)}`])();
  }).map((n, k) => `${k + 1}. \`${n}\``).join('\n'),
  quote: () => many(3, () => pick(QUOTES)).map((q) => `> ${q}`).join('\n\n'),
  aesthetic: (topic) => {
    const [name, cols, vibe] = pick(PALETTES);
    return `**${name}** ・ ${vibe}\n${cols.map((c) => `\`${c}\``).join(' ')}\n\n**mood** ・ ${many(3, () => pick(MOODS)).join(' · ')}\n**emojis** ・ ${many(5, () => pick(EMOJI)).join(' ')}${topic ? `\n**built around** ・ ${topic}` : ''}`;
  },
  prompt: (topic) => many(3, () => `${cap(pick(PROMPT_BITS.who))} ${pick(PROMPT_BITS.goal)} ${pick(PROMPT_BITS.twist)}.${topic ? ` (theme: ${topic})` : ''}`).map((p, k) => `${k + 1}. ${p}`).join('\n'),
  idea: (topic) => many(5, () => pick(pick(Object.values(IDEAS)))).map((p, k) => `${k + 1}. ${p}${topic ? ` — with a **${topic}** twist` : ''}`).join('\n'),
  namegen: (topic, style, kind) => many(8, () => {
    if (kind === 'pet') return cap(pick(PET.a));
    if (kind === 'place') return `${cap(pick(PLACE.a))}${pick(PLACE.b)}`;
    const syl = SYL[kind === 'scifi' ? 'scifi' : 'fantasy'];
    return cap(many(num(2, 3), () => pick(syl)).join(''));
  }).map((n, k) => `${k + 1}. **${n}**`).join('\n'),
  caption: (topic, style) => {
    const t = topic || 'today';
    const by = {
      cute: [`${t} mood, softly ♡`, `tiny ${t} moments are the best ones ✨`, `collecting little ${t} memories`, `${t}, but make it cozy 🫧`],
      aesthetic: [`${t} in golden light`, `quiet frames of ${t}`, `${t} · a soft-focus kind of day`, `somewhere between ${t} and daydream`],
      funny: [`me: i'm fine. also me: ${t}`, `${t} is my personality now`, `not me spiralling about ${t} again`, `${t} (no notes)`],
      chill: [`${t}, no rush`, `slow days and ${t}`, `just ${t}. just now.`, `easy ${t} kind of day`],
      bold: [`${t} — own it.`, `built for ${t}`, `${t}: all in`, `chasing ${t} on purpose`],
    };
    return many(5, () => pick(by[style] ?? by.cute)).map((c, k) => `${k + 1}. ${c}`).join('\n');
  },
  bio: (topic, style) => {
    const t = topic || 'daydreamer';
    const sep = { cute: ' ・ ', aesthetic: ' · ', funny: ' | ', chill: ' ~ ', bold: ' // ' }[style] ?? ' ・ ';
    return many(5, () => [t, pick(MOODS), pick(['coffee first', 'tea enthusiast', 'playlist curator', 'night owl', 'plant parent', 'snack connoisseur']), pick(EMOJI)].join(sep)).map((b, k) => `${k + 1}. ${b}`).join('\n');
  },
  writing: () => '**three quick tips while ai is offline**\n1. write the worst possible first draft — you can fix a page but not a blank one\n2. read it out loud; you will hear what to cut\n3. change one thing at a time: first structure, then sentences, then words',
};

// ---------- AI prompts ----------
const SPEC = {
  caption: { title: '📸 captions', ai: (t, s) => `Write 6 short social-media captions about "${t || 'my day'}" in a ${s} tone. Numbered list, no hashtags unless asked.` },
  bio: { title: '🪪 bio ideas', ai: (t, s) => `Write 5 short profile bios (under 150 characters each) for someone into "${t || 'life'}", in a ${s} tone. Numbered list.` },
  username: { title: '🏷️ username ideas', ai: (t, s) => `Suggest 8 original, short, easy-to-type usernames${t ? ` inspired by "${t}"` : ''} with a ${s} vibe. Numbered list, usernames in backticks, no real people or brands.` },
  quote: { title: '💬 quotes', ai: (t, s) => `Write 3 original short quotes${t ? ` about "${t}"` : ''} in a ${s} tone. Do not quote real authors or existing works.` },
  aesthetic: { title: '🎨 aesthetic', ai: (t, s) => `Create an aesthetic moodboard description${t ? ` for "${t}"` : ''} in a ${s} style: a name, 5 hex colors, 3 mood words, 5 emoji, and a one-line playlist vibe.` },
  prompt: { title: '📖 writing prompts', ai: (t, s) => `Write 3 original creative writing prompts${t ? ` themed around "${t}"` : ''} in a ${s} tone. Each 1-2 sentences.` },
  namegen: { title: '🪄 names', ai: (t, s, k) => `Generate 8 original ${k} names${t ? ` inspired by "${t}"` : ''} in a ${s} style. Numbered list, name in bold with a 3-word description.` },
  writing: { title: '✍️ writing help', ai: (t) => `Help with this writing request, giving concise, practical feedback or a short draft: ${t}` },
  idea: { title: '💡 ideas', ai: (t, s) => `Give 6 creative ideas${t ? ` about "${t}"` : ' for a community or creative project'} in a ${s} tone. Short numbered list.` },
};

const styleOpt = (o) => o.setName('style').setDescription('the vibe').addChoices(...['cute', 'aesthetic', 'funny', 'chill', 'bold'].map((x) => ({ name: x, value: x })));
const topicOpt = (o, required = false, d = 'what is it about?') => o.setName('topic').setDescription(d).setRequired(required).setMaxLength(200);
const sub = (name, desc, extra = (s) => s) => (s) => extra(s.setName(name).setDescription(desc).addStringOption((o) => topicOpt(o, name === 'writing', name === 'writing' ? 'what do you need help with?' : 'what is it about? (optional)')).addStringOption(styleOpt));

const builder = new SlashCommandBuilder().setName('creator').setDescription('creator studio: captions, bios, names, ideas and more');
for (const [name, desc] of [
  ['caption', 'captions for a post'], ['bio', 'profile bio ideas'], ['username', 'username ideas'], ['quote', 'original short quotes'],
  ['aesthetic', 'a colour & mood board'], ['prompt', 'creative writing prompts'], ['writing', 'help with your writing'], ['idea', 'creative ideas'],
]) builder.addSubcommand(sub(name, desc));
builder.addSubcommand((s) => s.setName('namegen').setDescription('names for characters, pets and places')
  .addStringOption((o) => topicOpt(o, false, 'inspired by… (optional)'))
  .addStringOption(styleOpt)
  .addStringOption((o) => o.setName('kind').setDescription('what kind of name?').addChoices(...['fantasy', 'scifi', 'pet', 'place'].map((x) => ({ name: x, value: x })))));
builder.addSubcommand((s) => s.setName('help').setDescription('show the creator tools help page'));

const commands = [
  {
    shortcuts: Object.fromEntries(['caption', 'bio', 'username', 'quote', 'aesthetic', 'prompt', 'namegen', 'writing', 'idea'].map((n) => [n, n])),
    data: builder,
    async execute(i, client) {
      const name = i.options.getSubcommand(), topic = i.options.getString('topic') ?? '', style = i.options.getString('style') ?? 'cute', kind = i.options.getString('kind') ?? 'fantasy';
      if (name === 'help') return openCmdHelp(i, client, 'creator');
      const spec = SPEC[name];
      if (ai.configured() && db.guild(i.guild.id).ai.enabled) {
        return respond(i, { prompt: spec.ai(topic, style, kind), title: spec.title, tokens: 600, extra: 'You are helping with creative content. Keep it original, positive and safe.' });
      }
      if (name === 'writing' && !topic) return i.reply({ embeds: [embeds.error('tell me what you need help with in `topic`.')], flags: 64 });
      await i.reply({ embeds: [embeds.base(offline[name](topic, style, kind), spec.title).setFooter({ text: 'made with novi\'s built-in generator ・ re-run for more' })] });
    },
  },
];

module.exports = { category: 'creator', commands };
