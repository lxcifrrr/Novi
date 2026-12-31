const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const E = require('../lib/econ');
const core = require('../lib/core');
const { openCmdHelp } = require('../lib/menu');
const { colors } = require('../lib/theme');
const { rel } = require('../lib/ui');
const icons = require('../lib/icons');

const eph = MessageFlags.Ephemeral;
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const medals = ['🥇', '🥈', '🥉'];
const fmt = (i, n) => E.fmt(i.guild.id, n);

/** "all" | "1,000" | "500" -> integer (or null) */
function parseAmount(str, max) {
  const t = String(str).trim().toLowerCase().replaceAll(',', '');
  if (t === 'all' || t === 'max') return max;
  const n = Number(t);
  return Number.isInteger(n) && n > 0 ? n : null;
}
const amountOpt = (o, desc = 'an amount, or "all"') => o.setName('amount').setDescription(desc).setRequired(true);
const tooPoor = (i, have) => i.reply({ embeds: [embeds.error(`you only have ${fmt(i, have)} in your wallet.`)], flags: eph });
const badAmount = (i) => i.reply({ embeds: [embeds.error('enter a whole number like `250` — or `all`.')], flags: eph });
const cooling = (i, until) => i.reply({ embeds: [embeds.warn(`not yet! try again ${rel(until)}`)], flags: eph });
const econOff = (i) => i.reply({ embeds: [embeds.warn('the economy is turned off in this server — staff can turn it back on with `n!econadmin toggle on`.')], flags: eph });

const JOBS = [
  'polished crystals in the star mines', 'debugged a sleepy space robot', 'streamed a late-night lo-fi set',
  'delivered moon-cakes across the galaxy', 'moderated a very chaotic chat', 'drew constellations for tourists',
  'repaired a cat-eared satellite', 'mixed beats for the neon market',
];
const BEG_OK = ['a kind stranger tossed you some change', 'someone dropped a few coins near you', 'a passing comet left a little stardust', 'you found something shiny under the couch'];
const BEG_NO = ['nobody was feeling generous today…', 'a pigeon stole your cup. rude.', 'everyone walked right past you.'];
const REELS = ['🍒', '🍋', '🔮', '⭐', '💎', '👑'];

/** find a shop item by id or name */
function findItem(gid, query) {
  const q = String(query).trim().toLowerCase();
  const cat = E.catalog(gid);
  if (cat[q]) return [q, cat[q]];
  return Object.entries(cat).find(([, it]) => it.name.toLowerCase() === q) ?? null;
}

const commands = [
  {
    data: new SlashCommandBuilder().setName('balance').setDescription('check your wallet and bank')
      .addUserOption((o) => o.setName('user').setDescription('whose balance? (defaults to you)')),
    async execute(i) {
      const user = i.options.getUser('user') ?? i.user;
      if (user.bot) return i.reply({ embeds: [embeds.warn("bots don't have wallets~")], flags: eph });
      const a = E.acct(i.guild.id, user.id);
      const cap = E.bankCap(i.guild.id, user.id);
      const lines = [
        `wallet — ${fmt(i, a.wallet)}`,
        `bank — ${fmt(i, a.bank)}`,
        `-# net worth ${E.plain(i.guild.id, a.wallet + a.bank)} ♡ ・ bank cap ${E.plain(i.guild.id, cap)}${E.hasPadlock(i.guild.id, user.id) ? ` ・ 🔒 padlocked ${rel(a.padlockUntil)}` : ''}`,
      ];
      await i.reply({
        embeds: [embeds.base(lines.join('\n'), `${icons.tag('public.economy', '💎')} ${user.username}'s balance`).setThumbnail(user.displayAvatarURL({ size: 256 }))],
      });
    },
  },
  {
    data: new SlashCommandBuilder().setName('daily').setDescription('claim your daily reward'),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const a = E.acct(i.guild.id, i.user.id), now = Date.now(), next = a.dailyAt + 86_400_000;
      if (now < next) return cooling(i, next);
      a.streak = now - a.dailyAt <= 172_800_000 ? a.streak + 1 : 1;
      a.dailyAt = now; // mark first: a double tap can never pay twice
      const reward = 200 + Math.min(a.streak - 1, 10) * 50;
      E.credit(i.guild.id, i.user.id, reward, 'daily');
      core.bump(i.guild.id, i.user.id, 'dailies');
      await i.reply({ embeds: [embeds.make(colors.mint, `${fmt(i, reward)} added to your wallet ♡\n-# 🔥 ${a.streak}-day streak ・ bonus caps at 10 days`, '🎁 daily reward')] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('weekly').setDescription('claim your weekly reward'),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const a = E.acct(i.guild.id, i.user.id), now = Date.now(), next = a.weeklyAt + 7 * 86_400_000;
      if (now < next) return cooling(i, next);
      a.weeklyAt = now;
      const reward = 1200 + rand(0, 300);
      E.credit(i.guild.id, i.user.id, reward, 'weekly');
      await i.reply({ embeds: [embeds.make(colors.mint, `${fmt(i, reward)} added to your wallet ♡\n-# see you next week ♡`, '🎁 weekly reward')] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('work').setDescription('work a shift (1h cooldown)'),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const a = E.acct(i.guild.id, i.user.id), next = a.workAt + 3_600_000;
      if (Date.now() < next) return cooling(i, next);
      const lim = E.earnLimit(i.guild.id, i.user.id, rand(60, 180) * ((a.inv['lucky-charm'] ?? 0) > 0 ? 1.1 : 1));
      if (lim.allowed < 1) return i.reply({ embeds: [embeds.warn("you've hit today's earning limit from work & begging — come back tomorrow ♡")], flags: eph });
      const pay = Math.floor(lim.allowed);
      a.workAt = Date.now();
      lim.note(pay);
      E.credit(i.guild.id, i.user.id, pay, 'work');
      core.bump(i.guild.id, i.user.id, 'works');
      await i.reply({ embeds: [embeds.make(colors.peach, `you ${pick(JOBS)} and earned ${fmt(i, pay)} ♡${(a.inv['lucky-charm'] ?? 0) > 0 ? '\n-# 🍀 lucky charm bonus applied' : ''}`, '💼 shift complete')] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('beg').setDescription('ask for a little change (10 min cooldown)'),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const a = E.acct(i.guild.id, i.user.id), next = a.begAt + 600_000;
      if (Date.now() < next) return cooling(i, next);
      a.begAt = Date.now();
      if (Math.random() < 0.3) return i.reply({ embeds: [embeds.make(colors.butter, pick(BEG_NO), '🥺 begging')] });
      const lim = E.earnLimit(i.guild.id, i.user.id, rand(5, 40));
      if (lim.allowed < 1) return i.reply({ embeds: [embeds.warn("you've hit today's earning limit — come back tomorrow ♡")], flags: eph });
      lim.note(lim.allowed);
      E.credit(i.guild.id, i.user.id, lim.allowed, 'beg');
      await i.reply({ embeds: [embeds.make(colors.peach, `${pick(BEG_OK)} — you got ${fmt(i, lim.allowed)} ♡`, '🥺 begging')] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('deposit').setDescription('move money into your bank').addStringOption((o) => amountOpt(o)),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const a = E.acct(i.guild.id, i.user.id);
      const n = parseAmount(i.options.getString('amount', true), a.wallet);
      if (!n) return badAmount(i);
      if (n > a.wallet) return tooPoor(i, a.wallet);
      const cap = E.bankCap(i.guild.id, i.user.id);
      if (a.bank + n > cap) return i.reply({ embeds: [embeds.error(`your bank only holds ${fmt(i, cap)} — you can deposit ${fmt(i, Math.max(0, cap - a.bank))} more. upgrade it with \`n!bank upgrade\`.`)], flags: eph });
      a.wallet -= n; a.bank += n; db.save();
      await i.reply({ embeds: [embeds.success(`deposited ${fmt(i, n)} into your bank ♡\n-# bank: ${fmt(i, a.bank)}`)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('withdraw').setDescription('take money out of your bank').addStringOption((o) => amountOpt(o)),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const a = E.acct(i.guild.id, i.user.id);
      const n = parseAmount(i.options.getString('amount', true), a.bank);
      if (!n) return badAmount(i);
      if (n > a.bank) return i.reply({ embeds: [embeds.error(`you only have ${fmt(i, a.bank)} in the bank.`)], flags: eph });
      a.bank -= n; a.wallet += n; db.save();
      await i.reply({ embeds: [embeds.success(`withdrew ${fmt(i, n)} from your bank ♡\n-# wallet: ${fmt(i, a.wallet)}`)] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('pay').setDescription('send money to someone')
      .addUserOption((o) => o.setName('user').setDescription('who to pay').setRequired(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('how much').setMinValue(1).setRequired(true)),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const to = i.options.getUser('user', true), n = i.options.getInteger('amount', true);
      if (to.bot || to.id === i.user.id) return i.reply({ embeds: [embeds.error("you can't pay yourself or a bot~")], flags: eph });
      if (!E.transfer(i.guild.id, i.user.id, to.id, n)) return tooPoor(i, E.acct(i.guild.id, i.user.id).wallet);
      await i.reply({ embeds: [embeds.make(colors.mint, `${i.user} sent ${fmt(i, n)} to ${to} ♡\n-# wallet: ${fmt(i, E.acct(i.guild.id, i.user.id).wallet)}`, '💸 payment sent')] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('bet').setDescription('flip a coin for double or nothing')
      .addStringOption((o) => amountOpt(o, 'how much to bet, or "all"'))
      .addStringOption((o) => o.setName('side').setDescription('your call').setRequired(true).addChoices({ name: 'heads', value: 'heads' }, { name: 'tails', value: 'tails' })),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const a = E.acct(i.guild.id, i.user.id);
      const n = parseAmount(i.options.getString('amount', true), a.wallet);
      if (!n) return badAmount(i);
      if (n > a.wallet) return tooPoor(i, a.wallet);
      const result = pick(['heads', 'tails']), won = i.options.getString('side', true) === result;
      if (won) { E.credit(i.guild.id, i.user.id, n, 'bet won'); core.bump(i.guild.id, i.user.id, 'gamesWon'); }
      else E.debit(i.guild.id, i.user.id, n, 'bet lost');
      await i.reply({ embeds: [embeds.make(won ? colors.mint : colors.red, `**you ${won ? 'won' : 'lost'} ${E.plain(i.guild.id, n)}**${won ? ' ♡' : ''}\n-# 🪙 it landed on **${result}** ・ wallet: ${fmt(i, a.wallet)}`, won ? '✧ lucky!' : 'oh no…')] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('slots').setDescription('spin the cosmic slot machine').addStringOption((o) => amountOpt(o, 'how much to bet, or "all"')),
    async execute(i) {
      if (!E.econOn(i.guild.id)) return econOff(i);
      const a = E.acct(i.guild.id, i.user.id);
      const n = parseAmount(i.options.getString('amount', true), a.wallet);
      if (!n) return badAmount(i);
      if (n > a.wallet) return tooPoor(i, a.wallet);
      const r = [pick(REELS), pick(REELS), pick(REELS)], uniq = new Set(r).size;
      let profit, label, color;
      if (uniq === 1) { profit = n * (r[0] === '💎' ? 10 : 5); label = r[0] === '💎' ? '💎 JACKPOT!' : '✧ triple match!'; color = colors.mint; }
      else if (uniq === 2) { profit = Math.max(1, Math.floor(n * 0.5)); label = 'two of a kind'; color = colors.peach; }
      else { profit = -n; label = 'no match'; color = colors.red; }
      if (profit > 0) { E.credit(i.guild.id, i.user.id, profit, 'slots won'); core.bump(i.guild.id, i.user.id, 'gamesWon'); }
      else E.debit(i.guild.id, i.user.id, n, 'slots lost');
      await i.reply({ embeds: [embeds.make(color, `「 ${r.join(' ┃ ')} 」\n\n**${label}** — you ${profit >= 0 ? 'won' : 'lost'} ${fmt(i, profit >= 0 ? profit : -profit)}${profit > 0 ? ' ♡' : ''}\n-# wallet: ${fmt(i, a.wallet)}`, '🎰 slots')] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('richest').setDescription('the wealthiest members'),
    async execute(i) {
      const top = Object.entries(db.guild(i.guild.id).economy).map(([id, a]) => [id, a.wallet + a.bank]).sort((x, y) => y[1] - x[1]).slice(0, 10);
      if (!top.length) return i.reply({ embeds: [embeds.info('nobody has any money yet — try `/daily`!')] });
      await i.reply({ embeds: [embeds.base(top.map(([id, w], n) => `${medals[n] ?? `**${n + 1}.**`} <@${id}> ・ ${fmt(i, w)}`).join('\n'), `${icons.tag('public.economy', '💎')} ${i.guild.name} rich list`).setThumbnail(i.guild.iconURL({ size: 256 }))] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('transactions').setDescription('your recent transaction history'),
    async execute(i) {
      const list = E.history(i.guild.id, i.user.id, 12);
      const body = list.length
        ? list.map((t) => `${t.d >= 0 ? '🟢' : '🔴'} ✦ **${t.d >= 0 ? '+' : ''}${t.d.toLocaleString('en-US')}** ・ ${t.r}\n-# ${rel(t.at)} ・ wallet ✦ ${t.b.toLocaleString('en-US')} ・ \`${t.id}\``).join('\n')
        : 'nothing yet — try `/daily` ♡';
      await i.reply({ embeds: [embeds.base(body, '🧾 transactions')], flags: eph, private: true });
    },
  },

  // ---------------- shop ----------------
  {
    shortcuts: { buy: 'buy', sell: 'sell', inventory: 'inventory', inv: 'inventory' },
    defaultSub: 'browse',
    data: new SlashCommandBuilder().setName('shop').setDescription('browse, buy and sell items')
      .addSubcommand((s) => s.setName('browse').setDescription('see what is for sale'))
      .addSubcommand((s) => s.setName('buy').setDescription('buy an item')
        .addStringOption((o) => o.setName('item').setDescription('item name or id').setRequired(true).setMaxLength(40))
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (default 1)').setMinValue(1).setMaxValue(20)))
      .addSubcommand((s) => s.setName('sell').setDescription('sell an item for half its price')
        .addStringOption((o) => o.setName('item').setDescription('item name or id').setRequired(true).setMaxLength(40))
        .addIntegerOption((o) => o.setName('amount').setDescription('how many (default 1)').setMinValue(1).setMaxValue(20)))
      .addSubcommand((s) => s.setName('inventory').setDescription('see what you own')
        .addUserOption((o) => o.setName('user').setDescription('whose inventory? (defaults to you)')))
      .addSubcommand((s) => s.setName('add').setDescription('(staff) add or update a shop item')
        .addStringOption((o) => o.setName('id').setDescription('short id, e.g. vip-pass').setRequired(true).setMaxLength(20))
        .addIntegerOption((o) => o.setName('price').setDescription('price').setMinValue(1).setMaxValue(10_000_000).setRequired(true))
        .addStringOption((o) => o.setName('name').setDescription('display name').setRequired(true).setMaxLength(40))
        .addStringOption((o) => o.setName('emoji').setDescription('an emoji').setMaxLength(8))
        .addRoleOption((o) => o.setName('role').setDescription('role given when bought'))
        .addStringOption((o) => o.setName('description').setDescription('what it is').setMaxLength(100)))
      .addSubcommand((s) => s.setName('remove').setDescription('(staff) remove a custom shop item')
        .addStringOption((o) => o.setName('id').setDescription('the item id').setRequired(true).setMaxLength(20)))
      .addSubcommand((s) => s.setName('help').setDescription('show the shop help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), gid = i.guild.id, g = db.guild(gid);
      if (sub === 'help') return openCmdHelp(i, client, 'shop');

      if (sub === 'browse') {
        const lines = Object.entries(E.catalog(gid)).map(([id, it]) => `${it.emoji ?? '🛍️'} **${it.name}** ・ ${fmt(i, it.price)}${it.role ? ` ・ <@&${it.role}>` : ''}\n-# \`${id}\` ・ ${it.desc ?? 'collectible'}`);
        return i.reply({ embeds: [embeds.base(lines.join('\n'), '🛍️ shop').setFooter({ text: 'buy with /shop buy <item> · sell for half price' })] });
      }

      if (sub === 'inventory') {
        const user = i.options.getUser('user') ?? i.user;
        const a = E.acct(gid, user.id), cat = E.catalog(gid);
        const rows = Object.entries(a.inv).filter(([, q]) => q > 0).map(([id, q]) => `${cat[id]?.emoji ?? '🛍️'} **${cat[id]?.name ?? id}** ×${q}`);
        const total = Object.values(a.inv).reduce((s, q) => s + q, 0);
        return i.reply({ embeds: [embeds.base(rows.length ? `${rows.join('\n')}\n-# ${total} item${total === 1 ? '' : 's'} in your bag ♡` : 'nothing yet — visit `/shop browse` ♡', `🎒 ${user.username}'s inventory`)] });
      }

      if (sub === 'buy' || sub === 'sell') {
        if (!E.econOn(i.guild.id)) return econOff(i);
        const found = findItem(gid, i.options.getString('item', true));
        if (!found) return i.reply({ embeds: [embeds.error("i can't find that item — see `/shop browse`.")], flags: eph });
        const [id, it] = found, qty = i.options.getInteger('amount') ?? 1, a = E.acct(gid, i.user.id);
        // everything from here to the ledger write is synchronous => no double-spend is possible
        if (sub === 'buy') {
          if (it.role && (a.inv[id] ?? 0) + qty > 1) return i.reply({ embeds: [embeds.warn('you can only own one of that item.')], flags: eph });
          if ((a.inv[id] ?? 0) + qty > 99) return i.reply({ embeds: [embeds.warn("that's too many of one item (99 max).")], flags: eph });
          if (!E.debit(gid, i.user.id, it.price * qty, `bought ${it.name} ×${qty}`)) return tooPoor(i, a.wallet);
          a.inv[id] = (a.inv[id] ?? 0) + qty;
          db.save();
          if (it.role) {
            const ok = await i.member.roles.add(it.role, 'shop purchase').then(() => true).catch(() => false);
            if (!ok) { a.inv[id] -= qty; E.credit(gid, i.user.id, it.price * qty, `refund ${it.name}`); return i.reply({ embeds: [embeds.error("i couldn't give you that role (check my role position) — you were refunded.")], flags: eph }); }
          }
          return i.reply({ embeds: [embeds.success(`bought **${qty}× ${it.name}** ${it.emoji ?? '🛍️'} for ${fmt(i, it.price * qty)}\n-# wallet: ${fmt(i, a.wallet)}`)] });
        }
        if (it.role) return i.reply({ embeds: [embeds.warn("role items can't be sold.")], flags: eph });
        if ((a.inv[id] ?? 0) < qty) return i.reply({ embeds: [embeds.error(`you only have ${a.inv[id] ?? 0} of those.`)], flags: eph });
        a.inv[id] -= qty;
        const back = Math.floor(it.price * E.SELL_RATE) * qty;
        E.credit(gid, i.user.id, back, `sold ${it.name} ×${qty}`);
        return i.reply({ embeds: [embeds.success(`sold **${qty}× ${it.name}** for ${fmt(i, back)} ♡\n-# wallet: ${fmt(i, a.wallet)}`)] });
      }

      // staff-only item management (checked here because /shop itself is public)
      if (!i.member.permissions.has(P.ManageGuild)) return i.reply({ embeds: [embeds.error('only staff with **Manage Server** can change the shop.')], flags: eph });
      if (sub === 'remove') {
        const id = i.options.getString('id', true).toLowerCase();
        if (!g.shop.items[id]) return i.reply({ embeds: [embeds.error("that isn't a custom item (the built-in items can't be removed).")], flags: eph });
        delete g.shop.items[id]; db.save();
        return i.reply({ embeds: [embeds.success(`removed \`${id}\` from the shop ♡`)] });
      }
      const id = i.options.getString('id', true).toLowerCase();
      if (!/^[a-z0-9-]{2,20}$/.test(id)) return i.reply({ embeds: [embeds.error('ids use letters, numbers and `-` only (2-20 characters).')], flags: eph });
      if (E.catalog(gid)[id] && !g.shop.items[id]) return i.reply({ embeds: [embeds.error('that id belongs to a built-in item.')], flags: eph });
      if (Object.keys(g.shop.items).length >= 25 && !g.shop.items[id]) return i.reply({ embeds: [embeds.error('a server can have up to 25 custom items.')], flags: eph });
      const role = i.options.getRole('role');
      if (role && (role.managed || role.id === gid || role.position >= i.guild.members.me.roles.highest.position)) return i.reply({ embeds: [embeds.error("i can't hand out that role — it must be below mine.")], flags: eph });
      g.shop.items[id] = { name: i.options.getString('name', true), price: i.options.getInteger('price', true), emoji: i.options.getString('emoji') ?? '🛍️', desc: i.options.getString('description') ?? 'a custom item', ...(role ? { role: role.id } : {}) };
      db.save();
      await i.reply({ embeds: [embeds.success(`**${g.shop.items[id].name}** is in the shop now ♡\n-# ${fmt(i, g.shop.items[id].price)} ・ \`${id}\``)] });
    },
  },
];

module.exports = { category: 'economy', commands };
