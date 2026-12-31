/** /counting — counting channel game (slash + n! prefix)
 *
 * Staff set a counting channel; members then count up 1, 2, 3, … in it.
 * A wrong number, or the same person counting twice in a row, ends the run
 * and the count resets to 0 (next number is 1 again). Simple maths works
 * too ("2+2" counts as 4). Every 100 is a milestone; staff can map a role
 * to a milestone count and the member who hits it gets the role.
 *
 * The message listener lives in the `events` export below, so the loader
 * (src/lib/loader.js) + index.js wire it up automatically — no index.js
 * edit needed. See src/lib/counting.js for the rules and storage.
 */
const { SlashCommandBuilder, ChannelType, Events, MessageFlags } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const { colors } = require('../lib/theme');
const counting = require('../lib/counting');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const chOpt = (o) => o.setName('channel').setDescription('the counting channel').addChannelTypes(...TEXT).setRequired(true);

/** staff-only subcommands are gated here (stats / leaderboard are public) */
async function needStaff(i) {
  if (access.isStaff(i.member)) return false;
  await i.reply({ embeds: [embeds.error('this is a **staff** command — you need moderation permissions to use it.')], flags: eph }).catch(() => {});
  return true;
}

const ok = (i, m) => i.reply({ embeds: [embeds.success(m)] });
const bad = (i, m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

const commands = [
  {
    aliases: ['ct', 'count'],
    shortcuts: { countlb: 'leaderboard', countstats: 'stats' },
    slash: false,
    data: new SlashCommandBuilder().setName('counting').setDescription('counting channel game — count up together, don\'t break the run')
      .addSubcommand((s) => s.setName('help').setDescription('show the counting help page'))
      .addSubcommand((s) => s.setName('setup').setDescription('set the counting channel and turn counting on').addChannelOption(chOpt))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn counting on or off'))
      .addSubcommand((s) => s.setName('stats').setDescription('current count, best run and top counter'))
      .addSubcommand((s) => s.setName('leaderboard').setDescription('who has counted the most'))
      .addSubcommand((s) => s.setName('set').setDescription('set the current count (staff)')
        .addIntegerOption((o) => o.setName('number').setDescription('the count to continue from').setMinValue(0).setMaxValue(1_000_000).setRequired(true)))
      .addSubcommand((s) => s.setName('reset').setDescription('reset the current run to 0 (keeps best + leaderboard)'))
      .addSubcommandGroup((g) => g.setName('milestone').setDescription('roles for hitting milestone counts (every 100)')
        .addSubcommand((s) => s.setName('add').setDescription('give a role when someone hits a milestone count')
          .addIntegerOption((o) => o.setName('count').setDescription('milestone count — a multiple of 100').setMinValue(100).setMaxValue(100_000).setRequired(true))
          .addRoleOption((o) => o.setName('role').setDescription('the reward role').setRequired(true)))
        .addSubcommand((s) => s.setName('remove').setDescription('remove a milestone role')
          .addIntegerOption((o) => o.setName('count').setDescription('milestone count').setMinValue(100).setMaxValue(100_000).setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('see milestone roles'))),

    async execute(i, client) {
      const group = i.options.getSubcommandGroup();
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'counting');
      const cfg = counting.getConfig(i.guild.id);

      // ---------- milestone roles (staff) ----------
      if (group === 'milestone') {
        if (await needStaff(i)) return;
        if (sub === 'list') {
          const rows = Object.entries(cfg.milestones).sort((a, b) => Number(a[0]) - Number(b[0]));
          return i.reply({ embeds: [embeds.base(rows.length ? rows.map(([n, r]) => `**${n}** → <@&${r}>`).join('\n') : 'no milestone roles yet — add one with `/counting milestone add`', '🎁 counting milestones')] });
        }
        const count = i.options.getInteger('count', true);
        if (count % counting.MILESTONE_EVERY !== 0) return bad(i, `milestone counts must be multiples of ${counting.MILESTONE_EVERY} (100, 200, 300…).`);
        if (sub === 'remove') {
          if (!cfg.milestones[count]) return bad(i, `there is no milestone role at **${count}**.`);
          delete cfg.milestones[count];
          db.save();
          return ok(i, `removed the **${count}** milestone role`);
        }
        const role = i.options.getRole('role', true);
        if (role.managed || role.id === i.guild.id || role.position >= i.guild.members.me.roles.highest.position) {
          return bad(i, "i can't hand out that role — it must be below my highest role.");
        }
        cfg.milestones[count] = role.id;
        db.save();
        return ok(i, `members who count to **${count}** will get ${role}`);
      }

      // ---------- setup / toggle / set / reset (staff) ----------
      if (sub === 'setup') {
        if (await needStaff(i)) return;
        const ch = i.options.getChannel('channel', true);
        cfg.channel = ch.id;
        cfg.enabled = true;
        cfg.count = 0;
        cfg.lastUserId = null;
        db.save();
        return ok(i, `counting is now **on** in ${ch} — start from **1**!\n-# wrong number or counting twice in a row ends the run · simple maths works too (e.g. \`2+2\`)`);
      }
      if (sub === 'toggle') {
        if (await needStaff(i)) return;
        if (!cfg.enabled && !cfg.channel) return bad(i, 'set a channel first with `/counting setup #channel`');
        cfg.enabled = !cfg.enabled;
        db.save();
        return ok(i, `counting is now **${cfg.enabled ? 'on' : 'off'}**${cfg.enabled ? ` in <#${cfg.channel}> — next number is **${cfg.count + 1}**` : ''}`);
      }
      if (sub === 'set') {
        if (await needStaff(i)) return;
        const n = i.options.getInteger('number', true);
        cfg.count = n;
        cfg.lastUserId = null;
        db.save();
        return ok(i, `count set to **${n}** — next number is **${n + 1}** (anyone can count next)`);
      }
      if (sub === 'reset') {
        if (await needStaff(i)) return;
        cfg.count = 0;
        cfg.lastUserId = null;
        db.save();
        return ok(i, `count reset to **0** — start again from **1**!\n-# best run (**${cfg.best}**) and the leaderboard were kept`);
      }

      // ---------- stats / leaderboard (everyone) ----------
      if (sub === 'leaderboard') {
        const rows = counting.leaderboard(cfg, 10);
        const medals = ['🥇', '🥈', '🥉'];
        return i.reply({
          embeds: [embeds.base(
            rows.length
              ? rows.map((r, n) => `${medals[n] ?? `**${n + 1}.**`} <@${r.userId}> — **${r.count}** count${r.count === 1 ? '' : 's'}`).join('\n')
              : 'no counts yet — be the first!',
            '🏆 counting leaderboard',
          ).setFooter({ text: `best run: ${cfg.best} ・ total counts: ${cfg.total}` })],
        });
      }

      // stats (default)
      const top = counting.leaderboard(cfg, 1)[0];
      const fail = cfg.lastFail;
      return i.reply({
        embeds: [embeds.base(
          [
            `📍 channel: ${cfg.channel ? `<#${cfg.channel}>` : '`not set`'} ・ ${cfg.enabled ? '**on**' : '**off**'}`,
            `🔢 current count: **${cfg.count}** (next: **${cfg.count + 1}**)`,
            `🏆 best run: **${cfg.best}**`,
            `✅ total counts: **${cfg.total}** ・ 💥 failed runs: **${cfg.fails}**`,
            `👑 top counter: ${top ? `<@${top.userId}> (**${top.count}**)` : '—'}`,
            fail ? `-# last fail: <@${fail.userId}> sent **${fail.got}** instead of **${fail.expected}** at **${fail.reached}**` : null,
            `-# milestones every ${counting.MILESTONE_EVERY} ・ wrong number or counting twice in a row ends the run`,
          ].filter(Boolean).join('\n'),
          '🔢 counting stats',
        )],
      });
    },
  },
];

/** wired up automatically by the loader (index.js registers module events) */
const events = {
  [Events.MessageCreate]: (client, msg) => counting.onMessage(client, msg),
};

module.exports = { category: 'entertainment', commands, events };
