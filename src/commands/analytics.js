/** Server analytics — rendered daily charts (messages / reactions / voice / joins),
 * server-wide or per member, with buttons to flip between views.
 * Prefix-only: NOVI is at Discord's 100 slash-command cap.
 * Staff-only (the charts name individual members); the Insights module must be on.
 * Off by default per guild — `n!analytics enable` turns it on and backfills the
 * last 14 days of message history so the first charts aren't empty. Backfill is
 * re-runnable and only ever fills days with no stored data (never duplicates
 * live-tracked days). Voice has no history to backfill, so that chart fills live. */
const {
  SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  AttachmentBuilder, Events,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const insights = require('../lib/insights');
const analytics = require('../lib/analytics');
const { isModuleOn } = require('../lib/modules');
const { openCmdHelp } = require('../lib/menu');
const { prefix } = require('../lib/theme');

const eph = MessageFlags.Ephemeral;
const num = (n) => Number(n).toLocaleString('en-US');
const VIEWS = analytics.VIEWS;
const DAY_CHOICES = [7, 14, 30];

const moduleOff = () => embeds.warn(`the **Insights** module is turned off in this server — a staff member can turn it on with \`${prefix}setup\``);
const staffOnly = () => embeds.error('this is a **staff** command — you need moderation permissions to use it.');
const notEnabled = () => embeds.warn(`server analytics are off — turn them on with \`${prefix}analytics enable\` (it backfills the last 14 days, so the first charts aren't empty).`);

function viewRow(view, days, userId) {
  const row = new ActionRowBuilder();
  const views = userId ? VIEWS.filter((v) => v !== 'joins') : VIEWS; // joins is server-wide
  for (const v of views) {
    const meta = analytics.VIEW_META[v];
    row.addComponents(new ButtonBuilder()
      .setCustomId(`analytics:${v}:${days}:${userId ? `u${userId}` : 's'}`)
      .setLabel(meta.label)
      .setStyle(v === view ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(v === view));
  }
  return row;
}

/** shared by the chart subcommand and the view-flip buttons */
async function chartPayload(guild, { view, days, userId = null, user = null }) {
  const range = insights.range(guild.id, days);
  const s = analytics.seriesFor(view, range, userId);
  const avg = (s.total / days).toFixed(1);
  const first = Object.keys(db.guild(guild.id).insights.days).sort()[0];
  const title = userId ? (user ? `@${user.username}` : 'a member') : guild.name;
  const subtitle = view === 'joins'
    ? `${days} days ・ avg +${avg} joins / day`
    : view === 'voice'
      ? `${days} days ・ avg ${avg} min / day${s.total >= 60 ? ` ・ ≈${(s.total / 60).toFixed(1)}h total` : ''}`
      : `${days} days ・ avg ${avg} / day`;
  const png = await analytics.renderAnalyticsChart({ title, subtitle, view, days: range, userId });
  const lines = view === 'joins'
    ? [
      `**+${num(s.total)}** joined ・ **−${num(s.total2 ?? 0)}** left ・ net **${s.total - (s.total2 ?? 0) >= 0 ? '+' : ''}${num(s.total - (s.total2 ?? 0))}**`,
      `-# last ${days} days${first ? ` ・ tracking since ${first}` : ''} ・ counts only, never message content`,
    ]
    : [
      `**${num(s.total)}** ${analytics.VIEW_META[view].label} in the last ${days} days`,
      `-# avg ${avg} / day${first ? ` ・ tracking since ${first}` : ''} ・ counts only, never message content`,
    ];
  return {
    embeds: [embeds.base(lines.join('\n'), `📊 ${title} ・ analytics`)],
    files: [new AttachmentBuilder(png, { name: 'novi-analytics.png' })],
    components: [viewRow(view, days, userId)],
  };
}

const backfillSummary = (res, days) => {
  if (!res.daysMissing) return `nothing new to fill — every day in the last ${days} already has data ♡`;
  return `filled **${res.daysFilled}** of ${res.daysMissing} missing day${res.daysMissing === 1 ? '' : 's'} from the last ${days} — **${num(res.messages)}** messages, **${num(res.reactions)}** reactions, **~${num(res.joins)}** joins (current members only)\n-# voice has no history to backfill, so that chart fills up live`;
};

const commands = [
  {
    slash: false,
    defaultSub: 'chart',
    aliases: ['ana', 'stats'],
    data: new SlashCommandBuilder().setName('analytics').setDescription('rendered server analytics charts')
      .addSubcommand((s) => s.setName('chart').setDescription('a chart of server activity (staff)')
        .addStringOption((o) => o.setName('view').setDescription('what to chart')
          .addChoices(...VIEWS.map((v) => ({ name: analytics.VIEW_META[v].label, value: v }))))
        .addIntegerOption((o) => o.setName('days').setDescription('how many days (default 14)')
          .addChoices(...DAY_CHOICES.map((d) => ({ name: `${d} days`, value: d }))))
        .addUserOption((o) => o.setName('user').setDescription('chart one member instead of the whole server')))
      .addSubcommand((s) => s.setName('enable').setDescription('turn analytics on and backfill the last 14 days (staff)'))
      .addSubcommand((s) => s.setName('disable').setDescription('turn analytics off — saved data stays (staff)'))
      .addSubcommand((s) => s.setName('backfill').setDescription('fill any days with no data from message history (staff)')
        .addIntegerOption((o) => o.setName('days').setDescription('how far back (7-30, default 14)').setMinValue(7).setMaxValue(30)))
      .addSubcommand((s) => s.setName('help').setDescription('show the analytics help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), guild = i.guild;
      if (sub === 'help') return openCmdHelp(i, client, 'analytics');
      if (!isModuleOn(guild.id, 'insights')) return i.reply({ embeds: [moduleOff()], flags: eph });
      if (!access.isStaff(i.member)) return i.reply({ embeds: [staffOnly()], flags: eph });

      if (sub === 'enable') {
        const cfg = insights.analyticsCfg(guild.id);
        if (cfg.enabled) return i.reply({ embeds: [embeds.info(`analytics are already on — run \`${prefix}analytics backfill\` to fill any gaps. `)] });
        cfg.enabled = true; db.save();
        await i.deferReply();
        const res = await analytics.backfillHistory(guild, 14);
        db.save();
        return i.editReply({ embeds: [embeds.success(`analytics are on ♡\n${backfillSummary(res, 14)}`)] });
      }

      if (sub === 'disable') {
        insights.analyticsCfg(guild.id).enabled = false; db.save();
        return i.reply({ embeds: [embeds.success('analytics are off — your saved data stays, and reaction + voice tracking stops until you turn it back on.')] });
      }

      if (sub === 'backfill') {
        if (!insights.analyticsOn(guild.id)) return i.reply({ embeds: [notEnabled()] });
        const days = Math.max(7, Math.min(30, i.options.getInteger('days') ?? 14));
        await i.deferReply();
        const res = await analytics.backfillHistory(guild, days);
        db.save();
        return i.editReply({ embeds: [embeds.success(backfillSummary(res, days))] });
      }

      // chart
      const view = i.options.getString('view') ?? 'messages';
      const days = DAY_CHOICES.includes(i.options.getInteger('days')) ? i.options.getInteger('days') : 14;
      const user = i.options.getUser('user') ?? null;
      if (user?.bot) return i.reply({ embeds: [embeds.warn("bots don't have activity to chart~")], flags: eph });
      if (user && view === 'joins') return i.reply({ embeds: [embeds.warn('joins is server-wide — pick messages, reactions or voice for one member.')], flags: eph });
      if (!insights.analyticsOn(guild.id)) return i.reply({ embeds: [notEnabled()] });
      await i.deferReply();
      return i.editReply(await chartPayload(guild, { view, days, userId: user?.id ?? null, user }));
    },
  },
];

// ---------- view-flip buttons: analytics:<view>:<days>:<scope> (scope s | u<userId>) ----------
const buttons = {
  analytics: async (interaction, client) => {
    const [, view, daysRaw, scope] = String(interaction.customId).split(':');
    if (!VIEWS.includes(view)) return;
    const days = DAY_CHOICES.includes(Number(daysRaw)) ? Number(daysRaw) : 14;
    const guild = interaction.guild;
    if (!guild) return;
    if (!isModuleOn(guild.id, 'insights')) {
      return interaction.reply({ embeds: [moduleOff()], flags: eph });
    }
    if (!access.isStaff(interaction.member)) {
      return interaction.reply({ embeds: [staffOnly()], flags: eph });
    }
    if (!insights.analyticsOn(guild.id)) {
      return interaction.reply({ embeds: [notEnabled()], flags: eph });
    }
    const userId = scope?.startsWith('u') ? scope.slice(1) : null;
    if (view === 'joins' && userId) {
      return interaction.reply({ embeds: [embeds.warn('joins is server-wide — pick messages, reactions or voice for one member.')], flags: eph });
    }
    const user = userId ? await client.users.fetch(userId).catch(() => null) : null;
    return interaction.update(await chartPayload(guild, { view, days, userId, user }));
  },
};

// ---------- live tracking: reactions + voice (messages / joins / leaves already tracked by tracker.js) ----------
const events = {
  [Events.MessageReactionAdd]: async (client, reaction, user) => {
    try {
      if (user?.bot) return;
      if (reaction.partial) await reaction.fetch().catch(() => null);
      const guild = reaction.message?.guild;
      if (!guild) return;
      if (!isModuleOn(guild.id, 'insights') || !insights.analyticsOn(guild.id)) return;
      insights.react(guild.id, user.id);
      db.save();
    } catch { /* never break reactions */ }
  },
  [Events.VoiceStateUpdate]: async (client, oldS, newS) => {
    const member = newS.member ?? oldS.member;
    if (!member || member.user?.bot) return;
    const gid = member.guild.id;
    if (!isModuleOn(gid, 'insights') || !insights.analyticsOn(gid)) return;
    if (!oldS.channelId && newS.channelId) analytics.voiceJoin(gid, member.id);
    else if (oldS.channelId && !newS.channelId && analytics.voiceLeave(gid, member.id) > 0) db.save();
    // moving between channels keeps the session running
  },
  [Events.ClientReady]: (client) => { analytics.seedVoiceSessions(client); },
};

module.exports = { category: 'insights', commands, buttons, events };
