/** Economy extras (Batch 2, Spite-style): rob, bank upgrades + padlock, economy admin.
 * Prefix-only: NOVI is at Discord's 100 slash-command cap. Module key: `economy`.
 * Rob only ever touches the wallet — never the bank — and needs the target to
 * hold at least 100 coins in their wallet. */
const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const E = require('../lib/econ');
const { openCmdHelp } = require('../lib/menu');
const { colors } = require('../lib/theme');
const { rel } = require('../lib/ui');
const { isModuleOn } = require('../lib/modules');

const eph = MessageFlags.Ephemeral;
const fmt = (i, n) => E.fmt(i.guild.id, n);

const ROB_MIN_TARGET = 100;      // target needs at least this much in their wallet
const ROB_COOLDOWN_MS = 3_600_000; // 1 hour between robs
const ROB_SUCCESS = 0.45;        // 45% chance to get away with it
const ROB_MAX_STEAL = 1000;      // never steal more than this in one rob
const ROB_FAIL_FINE = 50;        // caught? pay this fine (destroyed)

/** module-off / economy-off replies (dispatch gates these too once the
 * integration agent adds the commands to the economy module list). */
const moduleOff = (i) => i.reply({ embeds: [embeds.warn('the **Economy** module is turned off in this server — a staff member can turn it on with `n!setup`')], flags: eph });
const econOff = (i) => i.reply({ embeds: [embeds.warn('the economy is turned off in this server — staff can turn it back on with `n!econadmin toggle on`.')], flags: eph });
const tooPoor = (i, have) => i.reply({ embeds: [embeds.error(`you only have ${fmt(i, have)} in your wallet.`)], flags: eph });

/** pending two-step confirms for `n!econadmin reset` — key `guild:staff:target` -> timestamp (60s). */
const pendingReset = new Map();

const commands = [
  {
    aliases: ['steal'],
    slash: false,
    data: new SlashCommandBuilder().setName('rob').setDescription("try to steal coins from someone's wallet (1h cooldown)")
      .addUserOption((o) => o.setName('user').setDescription('who to rob').setRequired(true)),
    async execute(i) {
      if (!isModuleOn(i.guild.id, 'economy')) return moduleOff(i);
      if (!E.econOn(i.guild.id)) return econOff(i);
      const target = i.options.getUser('user', true);
      if (target.bot || target.id === i.user.id) return i.reply({ embeds: [embeds.error("you can't rob yourself or a bot~")], flags: eph });
      const me = E.acct(i.guild.id, i.user.id), now = Date.now();
      const next = me.robAt + ROB_COOLDOWN_MS;
      if (now < next) return i.reply({ embeds: [embeds.warn(`not yet! try again ${rel(next)}`)], flags: eph });
      const victim = E.acct(i.guild.id, target.id);
      if (victim.wallet < ROB_MIN_TARGET) return i.reply({ embeds: [embeds.error(`${target.username} has less than ${fmt(i, ROB_MIN_TARGET)} in their wallet — not worth it.`)], flags: eph });
      if (E.hasPadlock(i.guild.id, target.id)) return i.reply({ embeds: [embeds.error(`${target.username}'s wallet is padlocked 🔒 — try again later.`)], flags: eph });
      me.robAt = now; // mark first: a double tap can never rob twice
      db.save();
      if (Math.random() < ROB_SUCCESS) {
        // steal 10–20% of the victim's wallet (min 10, max 1,000) — wallet only, never the bank
        const steal = Math.min(ROB_MAX_STEAL, Math.max(10, Math.floor(victim.wallet * (0.10 + Math.random() * 0.10))));
        E.transfer(i.guild.id, target.id, i.user.id, steal);
        return i.reply({ embeds: [embeds.make(colors.main, `you slipped away with ${fmt(i, steal)} from ${target} ♡\n-# wallet: ${fmt(i, E.acct(i.guild.id, i.user.id).wallet)}`, '🥷 successful rob')] });
      }
      const fine = Math.min(ROB_FAIL_FINE, me.wallet);
      if (fine > 0) E.debit(i.guild.id, i.user.id, fine, 'caught robbing');
      return i.reply({ embeds: [embeds.make(colors.red, `you got caught trying to rob ${target}…${fine > 0 ? `\n-# you paid a ${fmt(i, fine)} fine` : '\n-# lucky — your wallet was empty, so there was nothing to fine'}`, '🚨 caught!')] });
    },
  },

  // ---------------- bank ----------------
  {
    shortcuts: { vault: 'info' },
    defaultSub: 'info',
    slash: false,
    data: new SlashCommandBuilder().setName('bank').setDescription('your bank — capacity upgrades and a robbery-proof padlock')
      .addSubcommand((s) => s.setName('info').setDescription('see your bank cap, level and padlock'))
      .addSubcommand((s) => s.setName('upgrade').setDescription('raise your bank capacity'))
      .addSubcommand((s) => s.setName('padlock').setDescription('protect your wallet from robbery for 24h'))
      .addSubcommand((s) => s.setName('help').setDescription('show the bank help page')),
    async execute(i, client) {
      if (!isModuleOn(i.guild.id, 'economy')) return moduleOff(i);
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'bank');
      const gid = i.guild.id, a = E.acct(gid, i.user.id);
      const cap = E.bankCap(gid, i.user.id), level = E.bankLevel(gid, i.user.id);

      if (sub === 'info') {
        const room = Math.max(0, cap - a.bank);
        const lines = [
          `bank — ${fmt(i, a.bank)} / ${fmt(i, cap)}`,
          `-# level ${level}${level >= E.BANK.BANK_MAX_LEVEL ? ' (max)' : ` ・ next upgrade ${fmt(i, E.upgradeCost(gid, i.user.id))} for +${E.plain(gid, E.BANK.BANK_CAP_PER_LEVEL)} room`} ・ ${fmt(i, room)} of room left`,
        ];
        if (E.hasPadlock(gid, i.user.id)) lines.push(`-# 🔒 padlock active ${rel(a.padlockUntil)} — your wallet can't be robbed`);
        else lines.push(`-# 🔓 no padlock — buy one for ${fmt(i, E.BANK.PADLOCK_COST)} to protect your wallet for 24h`);
        return i.reply({ embeds: [embeds.base(lines.join('\n'), '🏦 your bank')] });
      }

      if (!E.econOn(gid)) return econOff(i);
      if (sub === 'upgrade') {
        if (level >= E.BANK.BANK_MAX_LEVEL) return i.reply({ embeds: [embeds.warn(`your bank is already maxed out at ${fmt(i, cap)} ♡`)], flags: eph });
        const cost = E.upgradeCost(gid, i.user.id);
        if (a.wallet < cost) return tooPoor(i, a.wallet);
        E.debit(gid, i.user.id, cost, 'bank upgrade');
        a.bankLevel = level + 1;
        db.save();
        const newCap = E.bankCap(gid, i.user.id);
        return i.reply({ embeds: [embeds.success(`bank upgraded to level ${a.bankLevel} ♡\n-# your bank now holds ${fmt(i, newCap)} ・ wallet: ${fmt(i, a.wallet)}`)] });
      }

      // padlock
      if (E.hasPadlock(gid, i.user.id)) return i.reply({ embeds: [embeds.warn(`your wallet is already padlocked ${rel(a.padlockUntil)} 🔒`)], flags: eph });
      if (a.wallet < E.BANK.PADLOCK_COST) return tooPoor(i, a.wallet);
      E.debit(gid, i.user.id, E.BANK.PADLOCK_COST, 'bank padlock');
      a.padlockUntil = Date.now() + E.BANK.PADLOCK_MS;
      db.save();
      return i.reply({ embeds: [embeds.success(`your wallet is padlocked for 24h 🔒\n-# nobody can rob you ${rel(a.padlockUntil)}`)] });
    },
  },

  // ---------------- economy admin ----------------
  {
    section: 'setup',
    slash: false,
    data: new SlashCommandBuilder().setName('econadmin').setDescription('(staff) economy stats, on/off switch, reset a member')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('stats').setDescription('money in circulation, minted/destroyed, daily cap'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn the economy on or off for this server')
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('reset').setDescription("wipe one member's wallet, bank and streak (two-step confirm)")
        .addUserOption((o) => o.setName('user').setDescription('whose economy to reset').setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the economy admin help page')),
    async execute(i, client) {
      if (!isModuleOn(i.guild.id, 'economy')) return moduleOff(i);
      const sub = i.options.getSubcommand(), gid = i.guild.id;
      if (sub === 'help') return openCmdHelp(i, client, 'econadmin');

      if (sub === 'stats') {
        const circ = E.circulation(gid), st = E.econStats(gid), cap = E.cur(gid).cap ?? 5000;
        const lines = [
          `money in circulation — ${fmt(i, circ.total)}`,
          `-# wallet ${E.plain(gid, circ.wallet)} ・ bank ${E.plain(gid, circ.bank)} ・ ${circ.accounts} account${circ.accounts === 1 ? '' : 's'}`,
          `total minted — ${fmt(i, st.minted)}`,
          `total destroyed — ${fmt(i, st.destroyed)}`,
          `-# minted / destroyed are counted from this update onwards`,
          `daily earnings cap — ${fmt(i, cap)}`,
          `-# work & beg earnings per member, per day`,
          `economy — **${E.econOn(gid) ? 'on' : 'off'}**`,
        ];
        return i.reply({ embeds: [embeds.base(lines.join('\n'), '📊 economy stats')] });
      }

      if (sub === 'toggle') {
        const on = i.options.getBoolean('state', true);
        E.setEconOn(gid, on);
        return i.reply({ embeds: [embeds.success(on ? 'the economy is back on ♡' : 'the economy is off — members can still check balances, but nothing can be earned, spent or moved.')] });
      }

      // reset (two-step confirm, 60s)
      const target = i.options.getUser('user', true);
      if (target.bot) return i.reply({ embeds: [embeds.warn("bots don't have wallets~")], flags: eph });
      const key = `${gid}:${i.user.id}:${target.id}`;
      const g = db.guild(gid), old = g.economy[target.id];
      if (!old) return i.reply({ embeds: [embeds.warn(`${target.username} has no economy account to reset.`)], flags: eph });
      const seen = pendingReset.get(key);
      if (!seen || Date.now() - seen > 60_000) {
        pendingReset.set(key, Date.now());
        const invCount = Object.values(old.inv ?? {}).reduce((s, q) => s + q, 0);
        return i.reply({ embeds: [embeds.warn(`this wipes ${target.username}'s economy — ${fmt(i, old.wallet ?? 0)} wallet, ${fmt(i, old.bank ?? 0)} bank, ${old.streak ?? 0}-day streak, ${invCount} item${invCount === 1 ? '' : 's'}.\n-# run \`n!econadmin reset ${target}\` again within 60 seconds to confirm.`)] });
      }
      pendingReset.delete(key);
      const wiped = `${fmt(i, (old.wallet ?? 0) + (old.bank ?? 0))} total`;
      delete g.economy[target.id];
      db.save();
      return i.reply({ embeds: [embeds.success(`${target.username}'s economy was reset — ${wiped} wiped, fresh account next time they use it.`) ] });
    },
  },
];

module.exports = { category: 'economy', commands };
