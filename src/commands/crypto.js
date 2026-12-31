/** Crypto — prices, conversion, top coins, charts, BTC fees, wallet lookups,
 * price alerts (DM when a coin crosses your price) and 10%+ move
 * subscriptions. Free keyless APIs only: CoinGecko + BlockCypher.
 * Prefix-only: NOVI is at Discord's 100 slash-command cap. */
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const crypto = require('../lib/crypto');
const { isModuleOn } = require('../lib/modules');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const MOD = 'crypto';
const off = () => embeds.warn('the **Crypto** module is turned off in this server — a staff member can turn it on with `n!setup`');

const vsChoices = ['usd', 'eur', 'gbp', 'jpy', 'aud', 'cad'];
const vsOpt = (o, name = 'currency', desc = 'currency to price in') =>
  o.setName(name).setDescription(desc).addChoices(...vsChoices.map((c) => ({ name: c.toUpperCase(), value: c })));

async function withCoin(i, text) {
  const coin = await crypto.resolveCoin(text);
  if (!coin) { await i.reply({ embeds: [embeds.error(`i don't know the coin **${text}** — try a symbol like \`btc\` or a name like \`bitcoin\`.`)] , flags: eph }); return null; }
  return coin;
}

const priceLine = (coin, row, vs) =>
  `**${coin.name} (${coin.symbol})** ・ **${crypto.fmtMoney(row.price, vs)}**${row.change24h != null ? ` ・ ${crypto.fmtPct(row.change24h)} (24h)` : ''}`;

const commands = [
  {
    section: 'general',
    slash: false,
    cooldown: 5,
    aliases: ['coin'],
    data: new SlashCommandBuilder().setName('crypto').setDescription('crypto prices, charts, wallets and price alerts')
      .addSubcommand((s) => s.setName('price').setDescription('the price of a coin')
        .addStringOption((o) => o.setName('coin').setDescription('symbol or name, e.g. btc').setRequired(true))
        .addStringOption((o) => vsOpt(o)))
      .addSubcommand((s) => s.setName('convert').setDescription('convert between a coin and a currency, or two coins')
        .addNumberOption((o) => o.setName('amount').setDescription('how much').setRequired(true))
        .addStringOption((o) => o.setName('from').setDescription('e.g. btc, eth, usd').setRequired(true))
        .addStringOption((o) => o.setName('to').setDescription('e.g. usd, eur, eth').setRequired(true)))
      .addSubcommand((s) => s.setName('top').setDescription('the biggest coins by market cap')
        .addIntegerOption((o) => o.setName('count').setDescription('how many (1-25, default 10)').setMinValue(1).setMaxValue(25))
        .addStringOption((o) => vsOpt(o)))
      .addSubcommand((s) => s.setName('chart').setDescription('a price chart for a coin')
        .addStringOption((o) => o.setName('coin').setDescription('symbol or name, e.g. btc').setRequired(true))
        .addIntegerOption((o) => o.setName('days').setDescription('how many days back (1-90, default 7)').setMinValue(1).setMaxValue(90))
        .addStringOption((o) => vsOpt(o)))
      .addSubcommand((s) => s.setName('fees').setDescription('current Bitcoin network fees'))
      .addSubcommand((s) => s.setName('wallet').setDescription('the balance of a BTC or ETH wallet address')
        .addStringOption((o) => o.setName('address').setDescription('the wallet address').setRequired(true).setMaxLength(100))
        .addStringOption((o) => o.setName('chain').setDescription('btc or eth (auto-detected if left out)').addChoices({ name: 'Bitcoin', value: 'btc' }, { name: 'Ethereum', value: 'eth' })))
      .addSubcommand((s) => s.setName('txs').setDescription('the latest transactions of a BTC or ETH wallet')
        .addStringOption((o) => o.setName('address').setDescription('the wallet address').setRequired(true).setMaxLength(100))
        .addStringOption((o) => o.setName('chain').setDescription('btc or eth (auto-detected if left out)').addChoices({ name: 'Bitcoin', value: 'btc' }, { name: 'Ethereum', value: 'eth' })))
      .addSubcommandGroup((g) => g.setName('alert').setDescription('price alerts — NOVI DMs you when a coin crosses your price')
        .addSubcommand((s) => s.setName('add').setDescription('add a price alert')
          .addStringOption((o) => o.setName('coin').setDescription('symbol or name, e.g. btc').setRequired(true))
          .addStringOption((o) => o.setName('direction').setDescription('alert when the price goes…').setRequired(true).addChoices({ name: 'above', value: 'above' }, { name: 'below', value: 'below' }))
          .addNumberOption((o) => o.setName('price').setDescription('the price to watch for').setRequired(true).setMinValue(0))
          .addStringOption((o) => vsOpt(o)))
        .addSubcommand((s) => s.setName('list').setDescription('see your price alerts'))
        .addSubcommand((s) => s.setName('remove').setDescription('remove a price alert')
          .addStringOption((o) => o.setName('id').setDescription('the alert id from n!crypto alert list').setRequired(true))))
      .addSubcommand((s) => s.setName('subscribe').setDescription('get a DM whenever a coin moves 10% or more')
        .addStringOption((o) => o.setName('coin').setDescription('symbol or name, e.g. btc').setRequired(true)))
      .addSubcommand((s) => s.setName('unsubscribe').setDescription('stop getting big-move DMs for a coin')
        .addStringOption((o) => o.setName('coin').setDescription('symbol or name, e.g. btc').setRequired(true)))
      .addSubcommand((s) => s.setName('subscriptions').setDescription('see the coins you get big-move DMs for'))
      .addSubcommand((s) => s.setName('help').setDescription('show the crypto help page')),

    async execute(i, client) {
      if (!isModuleOn(i.guildId, MOD)) return i.reply({ embeds: [off()], flags: eph });
      const sub = i.options.getSubcommand();
      const group = i.options.getSubcommandGroup?.() ?? null;
      if (sub === 'help') return openCmdHelp(i, client, 'crypto');
      const err = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const vs = i.options.getString('currency') ?? 'usd';

      try {
        if (sub === 'price') {
          const coin = await withCoin(i, i.options.getString('coin', true));
          if (!coin) return;
          const row = await crypto.priceOf(coin, vs);
          return i.reply({ embeds: [embeds.make(colors.main, `${priceLine(coin, row, vs)}\n-# prices from CoinGecko ・ refreshes every minute`, `${coin.name} price`)] });
        }

        if (sub === 'convert') {
          const amount = i.options.getNumber('amount', true);
          if (!(amount > 0)) return err('the amount has to be more than 0.');
          const r = await crypto.convert(amount, i.options.getString('from', true), i.options.getString('to', true));
          const fmtAmt = (n, sym) => (crypto.FIAT.has(sym.toLowerCase()) ? crypto.fmtMoney(n, sym.toLowerCase()) : `${crypto.fmtNum(n, n < 1 ? 6 : 2)} ${sym}`);
          return i.reply({ embeds: [embeds.make(colors.main, `**${fmtAmt(amount, r.from)}** = **${fmtAmt(r.result, r.to)}**\n-# rate ・ 1 ${r.from} = ${fmtAmt(r.rate, r.to)}`, 'convert')] });
        }

        if (sub === 'top') {
          const n = i.options.getInteger('count') ?? 10;
          const list = await crypto.topCoins(n, vs);
          const lines = list.map((c) =>
            `**${c.rank}. ${c.name} (${c.symbol})** ・ **${crypto.fmtMoney(c.price, vs)}** ${c.change24h != null ? crypto.fmtPct(c.change24h) : ''}\n-# market cap ${crypto.fmtCompact(c.marketCap ?? 0)} ${vs.toUpperCase()}`);
          const e = embeds.make(colors.main, lines.join('\n'), `top ${list.length} coins`);
          if (list[0]?.image) e.setThumbnail(list[0].image);
          return i.reply({ embeds: [e] });
        }

        if (sub === 'chart') {
          const coin = await withCoin(i, i.options.getString('coin', true));
          if (!coin) return;
          const days = i.options.getInteger('days') ?? 7;
          const d = await crypto.chartData(coin, days, vs);
          const lines = [
            `**${crypto.fmtMoney(d.end, vs)}** ${crypto.fmtPct(d.changePct)} over ${days} day${days === 1 ? '' : 's'}`,
            `\`${crypto.sparkline(d.points)}\``,
            `-# low ${crypto.fmtMoney(d.low, vs)} ・ high ${crypto.fmtMoney(d.high, vs)} ・ started ${crypto.fmtMoney(d.start, vs)}`,
          ];
          return i.reply({ embeds: [embeds.make(colors.main, lines.join('\n'), `${coin.name} (${coin.symbol}) chart`)] });
        }

        if (sub === 'fees') {
          const f = await crypto.btcFees();
          const vbytes = 140; // a typical simple transaction
          const cost = (satVb) => crypto.fmtMoney((satVb * vbytes) / 1e8 * f.btcUsd, 'usd');
          return i.reply({ embeds: [embeds.make(colors.main,
            `**fast** ・ ${f.fast} sat/vB (~${cost(f.fast)})\n**standard** ・ ${f.standard} sat/vB (~${cost(f.standard)})\n**economy** ・ ${f.economy} sat/vB (~${cost(f.economy)})\n-# costs are for a typical ${vbytes} vB transaction ・ BTC ${crypto.fmtMoney(f.btcUsd)}`,
            'bitcoin network fees')] });
        }

        if (sub === 'wallet') {
          const address = i.options.getString('address', true).trim();
          const chain = i.options.getString('chain') ?? crypto.detectChain(address);
          if (!chain) return err("that doesn't look like a BTC or ETH address.");
          const w = await crypto.walletBalance(address, chain);
          const sym = chain === 'btc' ? 'BTC' : 'ETH';
          const lines = [
            `**balance** ・ ${crypto.fmtNum(w.balance, 6)} ${sym}${w.usdPrice ? ` (**${crypto.fmtMoney(w.balance * w.usdPrice)}**)` : ''}`,
            `**received** ・ ${crypto.fmtNum(w.received, 4)} ${sym} ・ **sent** ・ ${crypto.fmtNum(w.sent, 4)} ${sym}`,
            `-# ${w.txCount.toLocaleString('en-US')} transactions ・ \`${address.slice(0, 12)}…${address.slice(-6)}\``,
          ];
          return i.reply({ embeds: [embeds.make(colors.main, lines.join('\n'), `${chain === 'btc' ? 'bitcoin' : 'ethereum'} wallet`)] });
        }

        if (sub === 'txs') {
          const address = i.options.getString('address', true).trim();
          const chain = i.options.getString('chain') ?? crypto.detectChain(address);
          if (!chain) return err("that doesn't look like a BTC or ETH address.");
          const txs = await crypto.walletTxs(address, chain, 5);
          if (!txs.length) return i.reply({ embeds: [embeds.info('no transactions found for that wallet.')] });
          const sym = chain === 'btc' ? 'BTC' : 'ETH';
          const explorer = chain === 'btc' ? 'https://mempool.space/tx/' : 'https://etherscan.io/tx/';
          const lines = txs.map((t) => {
            const arrow = t.direction === 'in' ? '↓ in' : t.direction === 'out' ? '↑ out' : '↔ self';
            const when = t.date ? new Date(t.date).toISOString().slice(0, 10) : 'unknown date';
            return `[${t.hash.slice(0, 10)}…](${explorer}${t.hash}) ${arrow} **${crypto.fmtNum(Math.abs(t.net), 6)} ${sym}**${t.confirmed ? '' : ' ・ unconfirmed'}\n-# ${when} ・ fee ${crypto.fmtNum(t.fees, 8)} ${sym}`;
          });
          return i.reply({ embeds: [embeds.make(colors.main, lines.join('\n'), `latest ${chain === 'btc' ? 'bitcoin' : 'ethereum'} transactions`)] });
        }

        if (group === 'alert') {
          if (sub === 'add') {
            const coin = await withCoin(i, i.options.getString('coin', true));
            if (!coin) return;
            const dir = i.options.getString('direction', true);
            const target = i.options.getNumber('price', true);
            const a = crypto.addAlert(i.user.id, i.guildId, coin, dir, target, vs);
            return i.reply({ embeds: [embeds.success(`i'll DM you when **${coin.name}** goes **${dir} ${crypto.fmtMoney(target, vs)}** (alert \`${a.id}\`)\n-# make sure your DMs are open — alerts are one-shot and delete after they fire`)] });
          }
          if (sub === 'list') {
            const mine = crypto.listAlerts(i.user.id);
            if (!mine.length) return i.reply({ embeds: [embeds.info('you have no price alerts — add one with `n!crypto alert add btc above 60000`.')] });
            const lines = mine.map((a) => `\`${a.id}\` **${a.name}** ${a.dir} **${crypto.fmtMoney(a.target, a.vs)}**`);
            return i.reply({ embeds: [embeds.make(colors.main, `${lines.join('\n')}\n-# remove one with \`n!crypto alert remove <id>\``, 'your price alerts')] });
          }
          if (sub === 'remove') {
            const gone = crypto.removeAlert(i.user.id, i.options.getString('id', true));
            if (!gone) return err(`no alert with that id — check \`n!crypto alert list\`.`);
            return i.reply({ embeds: [embeds.success(`removed your **${gone.name}** ${gone.dir} ${crypto.fmtMoney(gone.target, gone.vs)} alert`)] });
          }
        }

        if (sub === 'subscribe') {
          const coin = await withCoin(i, i.options.getString('coin', true));
          if (!coin) return;
          const s = await crypto.addSub(i.user.id, i.guildId, coin);
          return i.reply({ embeds: [embeds.success(`you're subscribed — i'll DM you whenever **${coin.name}** moves **10% or more** (from ${crypto.fmtMoney(s.base)})\n-# make sure your DMs are open`)] });
        }
        if (sub === 'unsubscribe') {
          const coin = await withCoin(i, i.options.getString('coin', true));
          if (!coin) return;
          const gone = crypto.removeSub(i.user.id, coin.id);
          if (!gone) return err(`you weren't subscribed to **${coin.name}** moves.`);
          return i.reply({ embeds: [embeds.success(`unsubscribed from **${coin.name}** big moves`)] });
        }
        if (sub === 'subscriptions') {
          const mine = crypto.listSubs(i.user.id);
          if (!mine.length) return i.reply({ embeds: [embeds.info('you have no move subscriptions — try `n!crypto subscribe btc`.')] });
          const lines = mine.map((s) => `**${s.name} (${s.symbol})** ・ watching from ${crypto.fmtMoney(s.base)}`);
          return i.reply({ embeds: [embeds.make(colors.main, `${lines.join('\n')}\n-# DM on every 10%+ move ・ stop with \`n!crypto unsubscribe <coin>\``, 'your move subscriptions')] });
        }
      } catch (e) {
        if (e instanceof crypto.CryptoError) return err(e.message);
        throw e;
      }
      return err('something went wrong — try again in a bit.');
    },
  },
];

module.exports = { category: 'utilities', commands, events: crypto.events, register: crypto.register };
