/** /poll — button polls with timers, multiple choice, optional anonymity */
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const core = require('../lib/core');
const { parseDuration } = require('../lib/time');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const LETTERS = ['🇦', '🇧', '🇨', '🇩', '🇪'];
const MAX_ACTIVE = 10;

function counts(p) {
  const c = p.options.map(() => 0);
  for (const picks of Object.values(p.votes)) for (const k of picks) c[k]++;
  return c;
}
function view(p) {
  const c = counts(p), voters = Object.keys(p.votes).length, total = Math.max(1, c.reduce((a, b) => a + b, 0)), top = Math.max(...c);
  const lines = p.options.map((o, k) => {
    const names = !p.anonymous && p.votes && c[k] ? Object.entries(p.votes).filter(([, v]) => v.includes(k)).map(([u]) => `<@${u}>`) : [];
    return `${LETTERS[k]} **${o}**${p.ended && c[k] === top && top > 0 ? ' 🏆' : ''}\n${core.bar(c[k] / total, 12)} ${c[k]} (${Math.round((c[k] / total) * 100)}%)${names.length ? `\n-# ${names.slice(0, 5).join(' ')}${names.length > 5 ? ` +${names.length - 5}` : ''}` : ''}`;
  });
  return embeds.make(p.ended ? colors.butter : colors.sky, `**${p.question}**\n\n${lines.join('\n\n')}\n\n-# ${voters} voter${voters === 1 ? '' : 's'} ・ ${p.multiple ? 'pick any' : 'one vote each'} ・ ${p.anonymous ? 'anonymous' : 'public votes'} ・ ${p.ended ? 'ended' : `ends <t:${Math.floor(p.endsAt / 1000)}:R>`}`, '📊 poll')
    .setFooter({ text: `poll id ${p.id}` });
}
const buttons = (p) => new ActionRowBuilder().addComponents(...p.options.map((o, k) =>
  new ButtonBuilder().setCustomId(`poll:vote:${p.id}:${k}`).setLabel(o.slice(0, 40)).setEmoji(LETTERS[k]).setStyle(ButtonStyle.Primary).setDisabled(p.ended)));

async function finish(client, guildId, p) {
  if (p.ended) return;
  p.ended = true; db.save();
  const ch = await client.channels.fetch(p.cid).catch(() => null), msg = ch ? await ch.messages.fetch(p.id).catch(() => null) : null;
  await msg?.edit({ embeds: [view(p)], components: [buttons(p)] }).catch(() => {});
  const c = counts(p), top = Math.max(...c);
  await ch?.send({ embeds: [embeds.make(colors.butter, top > 0 ? `**${p.question}**\nwinner: ${p.options.filter((_, k) => c[k] === top).map((o) => `**${o}**`).join(' & ')} with ${top} vote${top === 1 ? '' : 's'}` : `**${p.question}**\nnobody voted 🥲`, '📊 poll ended')], reply: { messageReference: p.id, failIfNotFound: false } }).catch(() => {});
}

const events = {
  [Events.ClientReady]: (client) => setInterval(() => {
    for (const [gid, g] of Object.entries(db.all())) for (const p of Object.values(g.polls ?? {})) if (!p.ended && p.endsAt <= Date.now()) finish(client, gid, p).catch(() => {});
  }, 15_000),
};

const commands = [
  {
    data: new SlashCommandBuilder().setName('poll').setDescription('create and manage polls')
      .addSubcommand((s) => s.setName('create').setDescription('start a poll')
        .addStringOption((o) => o.setName('question').setDescription('what are you asking?').setRequired(true).setMaxLength(200))
        .addStringOption((o) => o.setName('options').setDescription('2-5 options separated by |   e.g. pizza | sushi | tacos').setRequired(true).setMaxLength(300))
        .addStringOption((o) => o.setName('duration').setDescription('how long? e.g. 30m, 2h, 1d (default 1h)').setMaxLength(12))
        .addBooleanOption((o) => o.setName('multiple').setDescription('allow picking more than one'))
        .addBooleanOption((o) => o.setName('anonymous').setDescription('hide who voted for what')))
      .addSubcommand((s) => s.setName('end').setDescription('end a poll now').addStringOption((o) => o.setName('id').setDescription('poll id (default: the latest one here)').setMaxLength(25)))
      .addSubcommand((s) => s.setName('results').setDescription('see current results').addStringOption((o) => o.setName('id').setDescription('poll id (default: the latest one here)').setMaxLength(25)))
      .addSubcommand((s) => s.setName('config').setDescription('(staff) who can create polls')
        .addStringOption((o) => o.setName('creator').setDescription('who may create polls').setRequired(true).addChoices({ name: 'everyone', value: 'everyone' }, { name: 'trusted members & staff', value: 'trusted' }, { name: 'staff only', value: 'staff' })))
      .addSubcommand((s) => s.setName('help').setDescription('show the polls help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), g = db.guild(i.guild.id), polls = g.polls;
      if (sub === 'help') return openCmdHelp(i, client, 'poll');
      const find = () => { const id = i.options.getString('id'); return id ? polls[id] : Object.values(polls).filter((p) => p.cid === i.channelId).sort((a, b) => b.at - a.at)[0]; };

      if (sub === 'config') {
        if (!i.member.permissions.has(P.ManageGuild)) return i.reply({ embeds: [embeds.error('only staff with **Manage Server** can change this.')], flags: eph });
        g.pollcfg.creator = i.options.getString('creator', true); db.save();
        return i.reply({ embeds: [embeds.success(`poll creation: **${g.pollcfg.creator}**`)] });
      }
      if (sub === 'results' || sub === 'end') {
        const p = find();
        if (!p) return i.reply({ embeds: [embeds.error("i can't find that poll.")], flags: eph });
        if (sub === 'results') return i.reply({ embeds: [view(p)] });
        if (p.creator !== i.user.id && !access.isStaff(i.member)) return i.reply({ embeds: [embeds.error('only the creator or staff can end this poll.')], flags: eph });
        if (p.ended) return i.reply({ embeds: [embeds.info('that poll already ended.')], flags: eph });
        await finish(i.client, i.guild.id, p);
        return i.reply({ embeds: [embeds.success('poll ended')], flags: eph });
      }

      const who = g.pollcfg.creator;
      if ((who === 'staff' && !access.isStaff(i.member)) || (who === 'trusted' && !access.isStaff(i.member) && !access.isTrusted(i.member))) {
        return i.reply({ embeds: [embeds.error(`polls are limited to ${who === 'staff' ? 'staff' : 'trusted members and staff'} here.`)], flags: eph });
      }
      const options = i.options.getString('options', true).split('|').map((s) => s.trim()).filter(Boolean);
      if (options.length < 2 || options.length > 5) return i.reply({ embeds: [embeds.error('give me **2 to 5** options separated by `|`.')], flags: eph });
      if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return i.reply({ embeds: [embeds.error('each option must be different.')], flags: eph });
      const ms = i.options.getString('duration') ? parseDuration(i.options.getString('duration')) : 3600_000;
      if (!ms || ms < 60_000 || ms > 14 * 864e5) return i.reply({ embeds: [embeds.error('duration must be between 1 minute and 14 days (e.g. `30m`, `2h`, `1d`).')], flags: eph });
      if (Object.values(polls).filter((p) => !p.ended).length >= MAX_ACTIVE) return i.reply({ embeds: [embeds.error(`this server already has ${MAX_ACTIVE} active polls.`)], flags: eph });

      const p = { id: null, question: i.options.getString('question', true), options: options.map((o) => o.slice(0, 80)), votes: {}, multiple: !!i.options.getBoolean('multiple'), anonymous: !!i.options.getBoolean('anonymous'), endsAt: Date.now() + ms, creator: i.user.id, cid: i.channelId, ended: false, at: Date.now() };
      await i.reply({ embeds: [view({ ...p, id: '…' })], components: [] });
      const msg = await i.fetchReply();
      p.id = msg.id; polls[p.id] = p; db.save();
      await i.editReply({ embeds: [view(p)], components: [buttons(p)] });
    },
  },
];

const vote = async (i) => {
  const [, , id, k] = i.customId.split(':'), p = db.guild(i.guild.id).polls[id], idx = Number(k);
  if (!p || p.ended) return i.reply({ embeds: [embeds.info('this poll has ended.')], flags: eph });
  const mine = p.votes[i.user.id] ?? [];
  let next;
  if (p.multiple) next = mine.includes(idx) ? mine.filter((x) => x !== idx) : [...mine, idx];
  else next = mine.includes(idx) ? [] : [idx];
  if (next.length) p.votes[i.user.id] = next; else delete p.votes[i.user.id];
  db.save();
  await i.update({ embeds: [view(p)], components: [buttons(p)] });
};

module.exports = { category: 'community', commands, events, buttons: { 'poll:vote': vote } };
