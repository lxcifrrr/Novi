/** achievements, badges, quests, claim, streaks, milestones — all rewards are claimable exactly once */
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const E = require('../lib/econ');
const core = require('../lib/core');
const { fromXp } = require('../lib/levels');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;

const ACH = [
  { id: 'first_words', name: 'First Words', emoji: '💬', desc: 'send your first message', goal: 1, reward: 50, prog: (c) => c.s.messages },
  { id: 'chatterbox', name: 'Chatterbox', emoji: '🗨️', desc: 'send 100 messages', goal: 100, reward: 200, prog: (c) => c.s.messages },
  { id: 'server_voice', name: 'Server Voice', emoji: '📣', desc: 'send 1,000 messages', goal: 1000, reward: 1000, prog: (c) => c.s.messages },
  { id: 'level_5', name: 'Rising Star', emoji: '⭐', desc: 'reach level 5', goal: 5, reward: 300, prog: (c) => c.level },
  { id: 'level_10', name: 'Shining Bright', emoji: '🌟', desc: 'reach level 10', goal: 10, reward: 800, prog: (c) => c.level },
  { id: 'level_25', name: 'Supernova', emoji: '💫', desc: 'reach level 25', goal: 25, reward: 2500, prog: (c) => c.level },
  { id: 'daily_7', name: 'Weekly Ritual', emoji: '🔥', desc: 'a 7-day /daily streak', goal: 7, reward: 500, prog: (c) => c.eco.streak },
  { id: 'daily_30', name: 'Monthly Devotion', emoji: '🌙', desc: 'a 30-day /daily streak', goal: 30, reward: 3000, prog: (c) => c.eco.streak },
  { id: 'saver_1k', name: 'Piggy Bank', emoji: '🐷', desc: 'reach 1,000 net worth', goal: 1000, reward: 100, prog: (c) => c.eco.wallet + c.eco.bank },
  { id: 'saver_10k', name: 'Comet Collector', emoji: '☄️', desc: 'reach 10,000 net worth', goal: 10000, reward: 500, prog: (c) => c.eco.wallet + c.eco.bank },
  { id: 'winner', name: 'Lucky Streak', emoji: '🍀', desc: 'win 10 games', goal: 10, reward: 300, prog: (c) => c.s.gamesWon },
  { id: 'champion', name: 'Champion', emoji: '🏆', desc: 'win 50 games', goal: 50, reward: 1000, prog: (c) => c.s.gamesWon },
  { id: 'loved', name: 'Well Liked', emoji: '💖', desc: 'receive 5 reputation', goal: 5, reward: 500, prog: (c) => c.u.rep.count },
  { id: 'friendly', name: 'Social Butterfly', emoji: '🦋', desc: 'have 3 friends', goal: 3, reward: 300, prog: (c) => c.u.friends.length },
  { id: 'melomaniac', name: 'Melomaniac', emoji: '🎧', desc: 'link your last.fm', goal: 1, reward: 200, prog: (c) => (db.global().lastfm[c.uid] ? 1 : 0) },
  { id: 'collector', name: 'Collector', emoji: '🎒', desc: 'own 3 different shop items', goal: 3, reward: 400, prog: (c) => Object.values(c.eco.inv).filter((q) => q > 0).length },
  { id: 'explorer', name: 'Explorer', emoji: '🧭', desc: 'use 12 different commands', goal: 12, reward: 250, prog: (c) => Object.keys(c.s.cmds).length },
  { id: 'devoted', name: 'Devoted', emoji: '📆', desc: 'chat 7 days in a row', goal: 7, reward: 600, prog: (c) => c.s.streak.best },
];

const QUESTS = {
  daily: [
    { id: 'd_msgs', name: 'Chat away', desc: 'send 25 messages', goal: 25, reward: 100, prog: (s) => s.qd.m },
    { id: 'd_daily', name: 'Daily habit', desc: 'claim /daily', goal: 1, reward: 50, prog: (s) => s.qd.d },
    { id: 'd_game', name: 'Playtime', desc: 'win 2 games', goal: 2, reward: 100, prog: (s) => s.qd.g },
    { id: 'd_work', name: 'Hard worker', desc: 'do a /work shift', goal: 1, reward: 50, prog: (s) => s.qd.w },
  ],
  weekly: [
    { id: 'w_msgs', name: 'Weekly chatter', desc: 'send 150 messages', goal: 150, reward: 400, prog: (s) => s.qw.m },
    { id: 'w_games', name: 'Game night', desc: 'win 8 games', goal: 8, reward: 400, prog: (s) => s.qw.g },
    { id: 'w_dailies', name: 'Consistent', desc: 'claim /daily 5 times', goal: 5, reward: 300, prog: (s) => s.qw.d },
  ],
};

const period = (kind) => (kind === 'daily' ? core.dayKey() : core.weekKey());
const claimKey = (q, kind) => `${q.id}:${period(kind)}`;

function context(gid, uid) {
  const g = db.guild(gid);
  return { gid, uid, s: core.stat(gid, uid), u: core.user(uid), eco: E.acct(gid, uid), level: fromXp(g.xp[uid]?.xp ?? 0).level };
}
const progress = (a, c) => Math.min(a.goal, Math.floor(a.prog(c) ?? 0));
const earned = (c) => ACH.filter((a) => progress(a, c) >= a.goal);

/** claim everything that is ready — each reward is flagged BEFORE it is paid, so it can never be claimed twice */
function claimAll(gid, uid) {
  const c = context(gid, uid), got = [];
  for (const a of ACH) {
    if (progress(a, c) < a.goal || c.s.ach[a.id]?.claimed) continue;
    c.s.ach[a.id] = { claimed: Date.now() };
    E.credit(gid, uid, a.reward, `achievement: ${a.name}`);
    got.push([`${a.emoji} ${a.name}`, a.reward]);
  }
  for (const kind of ['daily', 'weekly']) {
    for (const q of QUESTS[kind]) {
      const k = claimKey(q, kind);
      if (Math.min(q.goal, q.prog(c.s)) < q.goal || c.s.quests[k]) continue;
      c.s.quests[k] = Date.now();
      E.credit(gid, uid, q.reward, `quest: ${q.name}`);
      got.push([`📜 ${q.name} (${kind})`, q.reward]);
    }
  }
  const keep = Object.keys(c.s.quests).slice(-60); // keep the claim log small
  if (Object.keys(c.s.quests).length > 80) c.s.quests = Object.fromEntries(keep.map((k) => [k, c.s.quests[k]]));
  db.save();
  return got;
}

const NEXT = (v, steps) => steps.find((n) => n > v) ?? null;

const commands = [
  {
    defaultSub: 'list',
    shortcuts: { badges: 'badges', quests: 'quests', claim: 'claim', streak: 'streak', milestones: 'milestones', 'achievement-leaderboard': 'leaderboard', achievements: 'list' },
    data: new SlashCommandBuilder().setName('achievements').setDescription('achievements, quests, streaks and rewards')
      .addSubcommand((s) => s.setName('list').setDescription('your achievements and progress').addUserOption((o) => o.setName('user').setDescription('whose? (defaults to you)')))
      .addSubcommand((s) => s.setName('badges').setDescription('the badges you have earned').addUserOption((o) => o.setName('user').setDescription('whose? (defaults to you)')))
      .addSubcommand((s) => s.setName('quests').setDescription('daily and weekly quests'))
      .addSubcommand((s) => s.setName('claim').setDescription('claim every reward that is ready'))
      .addSubcommand((s) => s.setName('streak').setDescription('your activity streaks'))
      .addSubcommand((s) => s.setName('milestones').setDescription('your milestones and what is next'))
      .addSubcommand((s) => s.setName('leaderboard').setDescription('who has earned the most achievements'))
      .addSubcommand((s) => s.setName('help').setDescription('show the achievements help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), gid = i.guild.id;
      if (sub === 'help') return openCmdHelp(i, client, 'achievements');
      const target = i.options.getUser?.('user') ?? null;
      const user = target ?? i.user;

      if (sub === 'claim') {
        const got = claimAll(gid, i.user.id);
        if (!got.length) return i.reply({ embeds: [embeds.info('nothing to claim right now — check `/achievements quests` for what to do next ♡')], flags: eph });
        const total = got.reduce((a, [, r]) => a + r, 0);
        return i.reply({ embeds: [embeds.make(colors.mint, `${got.map(([n, r]) => `${n} ・ +${r.toLocaleString('en-US')}`).join('\n')}\n\n**total** ・ ${E.fmt(gid, total)}`, '🎁 rewards claimed')] });
      }

      if (sub === 'quests') {
        const s = core.stat(gid, i.user.id);
        const lines = (kind) => QUESTS[kind].map((q) => {
          const p = Math.min(q.goal, q.prog(s)), done = p >= q.goal, claimed = !!s.quests[claimKey(q, kind)];
          return `${claimed ? '✅' : done ? '🎁' : '▫️'} **${q.name}** ・ ${q.desc}\n-# ${core.bar(p / q.goal, 8)} ${p}/${q.goal} ・ +${q.reward}${claimed ? ' ・ claimed' : done ? ' ・ ready!' : ''}`;
        }).join('\n');
        return i.reply({ embeds: [embeds.base(`**daily** (resets every day)\n${lines('daily')}\n\n**weekly** (resets monday)\n${lines('weekly')}`, '📜 quests').setFooter({ text: 'collect with /achievements claim' })] });
      }

      if (sub === 'streak') {
        const s = core.stat(gid, i.user.id), eco = E.acct(gid, i.user.id);
        return i.reply({ embeds: [embeds.base(`🔥 **chat streak** ・ ${s.streak.count} day${s.streak.count === 1 ? '' : 's'} (best ${s.streak.best})\n-# talk in the server every day to keep it alive\n\n🎁 **daily reward streak** ・ ${eco.streak} day${eco.streak === 1 ? '' : 's'}\n-# claim /daily every day (miss more than a day and it resets)`, '🔥 streaks')] });
      }

      if (sub === 'milestones') {
        const c = context(gid, i.user.id), net = c.eco.wallet + c.eco.bank;
        const row = (label, v, steps) => { const n = NEXT(v, steps); return `**${label}** ・ ${v.toLocaleString('en-US')}${n ? `\n-# next: ${n.toLocaleString('en-US')} ${core.bar(v / n, 8)}` : '\n-# every milestone reached ✧'}`; };
        return i.reply({ embeds: [embeds.base([
          row('messages', c.s.messages, [1, 100, 500, 1000, 5000, 10000]), row('level', c.level, [5, 10, 25, 50, 100]),
          row('net worth', net, [1000, 10000, 50000, 250000]), row('games won', c.s.gamesWon, [10, 50, 100, 500]), row('best chat streak', c.s.streak.best, [7, 30, 100]),
        ].join('\n\n'), '🏁 milestones')] });
      }

      if (sub === 'leaderboard') {
        const rows = Object.keys(db.guild(gid).stats).map((uid) => [uid, earned(context(gid, uid)).length]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 10);
        if (!rows.length) return i.reply({ embeds: [embeds.info('nobody has earned an achievement yet — be the first!')] });
        const medals = ['🥇', '🥈', '🥉'];
        return i.reply({ embeds: [embeds.base(rows.map(([uid, n], k) => `${medals[k] ?? `**${k + 1}.**`} <@${uid}> ・ ${n}/${ACH.length}`).join('\n'), '🏆 achievement leaderboard')] });
      }

      const c = context(gid, user.id);
      if (sub === 'badges') {
        const got = earned(c);
        return i.reply({ embeds: [embeds.base(got.length ? got.map((a) => `${a.emoji} **${a.name}**\n-# ${a.desc}`).join('\n') : 'no badges yet — see `/achievements` for what to aim for ♡', `🏅 ${user.username}'s badges (${got.length}/${ACH.length})`)] });
      }
      // list
      const lines = ACH.map((a) => {
        const p = progress(a, c), done = p >= a.goal, claimed = c.s.ach[a.id]?.claimed;
        return `${a.emoji} **${a.name}** ${done ? (claimed ? '✅' : '🎁') : ''}\n-# ${a.desc} ・ ${core.bar(p / a.goal, 8)} ${p.toLocaleString('en-US')}/${a.goal.toLocaleString('en-US')} ・ +${a.reward}`;
      }).join('\n');
      await i.reply({ embeds: [embeds.base(lines, `🏆 ${user.username}'s achievements (${earned(c).length}/${ACH.length})`).setFooter({ text: '🎁 = ready to claim · /achievements claim' })] });
    },
  },
];

module.exports = { category: 'achievements', commands, ACH, claimAll, context, earned };
