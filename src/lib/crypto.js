/** Crypto prices, conversion, top coins, charts, BTC fees, wallet lookups and
 * price alerts — all on free keyless public APIs, no API key needed:
 *   CoinGecko public API  (prices, convert, top, charts)
 *   BlockCypher public API (BTC/ETH wallet balance + transactions, BTC fees)
 * CoinGecko's free tier is rate-limited, so every call is cached in memory
 * (60s for prices, 5 min for markets/charts/wallets). Alerts and 10%+ move
 * subscriptions live in db.global().crypto and are checked by a 60s ticker
 * (see register() — armed from the crypto command's ClientReady event, no
 * index.js wiring needed). Alerts DM the user once when the price crosses
 * their threshold; subscriptions DM on every 10%+ move from the last
 * notified price. Storage is lazy — nothing in db.js knows these keys.
 */
const { Events } = require('discord.js');
const db = require('./db');
const { isModuleOn } = require('./modules');
const core = require('./core');

const CG = 'https://api.coingecko.com/api/v3';
const BC = 'https://api.blockcypher.com/v1';
const UA = { 'user-agent': 'NOVI-bot', accept: 'application/json' };

// ---------------------------------------------------------------- fetch ----
const cache = new Map(); // key -> { at, data }
function cached(key, ttl) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  return null;
}
function putCache(key, data) {
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
}

/** test/reload helper: drop the whole in-memory API cache */
exports._clearCache = () => cache.clear();

class CryptoError extends Error { constructor(message) { super(message); this.name = 'CryptoError'; } }
exports.CryptoError = CryptoError;

async function getJson(url, { ttl = 0, cacheKey = url } = {}) {
  if (ttl) {
    const hit = cached(cacheKey, ttl);
    if (hit) return hit;
  }
  let res;
  try {
    res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new CryptoError(e.name === 'TimeoutError' ? 'the price service is taking too long — try again in a bit.' : "couldn't reach the price service — try again in a bit.");
  }
  if (res.status === 429) throw new CryptoError('the price service is rate-limiting us right now — try again in a minute.');
  if (!res.ok) throw new CryptoError(`the price service answered ${res.status} — try again in a bit.`);
  const data = await res.json().catch(() => null);
  if (data == null) throw new CryptoError('the price service gave a garbled answer — try again in a bit.');
  if (ttl) putCache(cacheKey, data);
  return data;
}

// ------------------------------------------------------------- coin ids ----
/** the coins people actually ask for — symbol, id or name all resolve here */
const KNOWN = {
  btc: { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  bitcoin: { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  eth: { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  ethereum: { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  sol: { id: 'solana', symbol: 'SOL', name: 'Solana' },
  solana: { id: 'solana', symbol: 'SOL', name: 'Solana' },
  usdt: { id: 'tether', symbol: 'USDT', name: 'Tether' },
  tether: { id: 'tether', symbol: 'USDT', name: 'Tether' },
  usdc: { id: 'usd-coin', symbol: 'USDC', name: 'USD Coin' },
  xrp: { id: 'ripple', symbol: 'XRP', name: 'XRP' },
  ripple: { id: 'ripple', symbol: 'XRP', name: 'XRP' },
  doge: { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  dogecoin: { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  ada: { id: 'cardano', symbol: 'ADA', name: 'Cardano' },
  cardano: { id: 'cardano', symbol: 'ADA', name: 'Cardano' },
  avax: { id: 'avalanche-2', symbol: 'AVAX', name: 'Avalanche' },
  dot: { id: 'polkadot', symbol: 'DOT', name: 'Polkadot' },
  link: { id: 'chainlink', symbol: 'LINK', name: 'Chainlink' },
  ltc: { id: 'litecoin', symbol: 'LTC', name: 'Litecoin' },
  litecoin: { id: 'litecoin', symbol: 'LTC', name: 'Litecoin' },
  bnb: { id: 'binancecoin', symbol: 'BNB', name: 'BNB' },
  trx: { id: 'tron', symbol: 'TRX', name: 'TRON' },
  ton: { id: 'the-open-network', symbol: 'TON', name: 'Toncoin' },
  sui: { id: 'sui', symbol: 'SUI', name: 'Sui' },
  pepe: { id: 'pepe', symbol: 'PEPE', name: 'Pepe' },
  shib: { id: 'shiba-inu', symbol: 'SHIB', name: 'Shiba Inu' },
  near: { id: 'near', symbol: 'NEAR', name: 'NEAR Protocol' },
  uni: { id: 'uniswap', symbol: 'UNI', name: 'Uniswap' },
  atom: { id: 'cosmos', symbol: 'ATOM', name: 'Cosmos' },
  matic: { id: 'matic-network', symbol: 'MATIC', name: 'Polygon' },
  pol: { id: 'matic-network', symbol: 'POL', name: 'Polygon' },
  arb: { id: 'arbitrum', symbol: 'ARB', name: 'Arbitrum' },
  op: { id: 'optimism', symbol: 'OP', name: 'Optimism' },
  dai: { id: 'dai', symbol: 'DAI', name: 'Dai' },
  wbtc: { id: 'wrapped-bitcoin', symbol: 'WBTC', name: 'Wrapped Bitcoin' },
  stx: { id: 'blockstack', symbol: 'STX', name: 'Stacks' },
  fil: { id: 'filecoin', symbol: 'FIL', name: 'Filecoin' },
  apt: { id: 'aptos', symbol: 'APT', name: 'Aptos' },
  rndr: { id: 'render-token', symbol: 'RENDER', name: 'Render' },
  inj: { id: 'injective-protocol', symbol: 'INJ', name: 'Injective' },
  kas: { id: 'kaspa', symbol: 'KAS', name: 'Kaspa' },
  tao: { id: 'bittensor', symbol: 'TAO', name: 'Bittensor' },
};

/** fiat codes CoinGecko prices in (vs_currencies) */
const FIAT = new Set(['usd', 'eur', 'gbp', 'jpy', 'aud', 'cad', 'chf', 'cny', 'inr', 'krw', 'brl', 'mxn', 'sgd', 'hkd', 'nzd', 'sek', 'nok', 'dkk', 'pln', 'try', 'zar', 'aed', 'thb', 'idr', 'php', 'vnd', 'czk', 'huf', 'ils', 'clp', 'cop', 'ars', 'ngn', 'kes', 'uah', 'ron', 'twd']);
exports.FIAT = FIAT;

const FIAT_SYMBOL = { usd: '$', eur: '€', gbp: '£', jpy: '¥', aud: 'A$', cad: 'C$', chf: 'CHF ', cny: '¥', inr: '₹', krw: '₩' };

/** resolve user text to a coin ({ id, symbol, name }) or null. Falls back to
 * CoinGecko's /search for anything not in the built-in map. */
async function resolveCoin(text) {
  const q = String(text ?? '').trim().toLowerCase();
  if (!q) return null;
  if (KNOWN[q]) return KNOWN[q];
  const byId = Object.values(KNOWN).find((c) => c.id === q || c.name.toLowerCase() === q);
  if (byId) return byId;
  try {
    const data = await getJson(`${CG}/search?query=${encodeURIComponent(q)}`, { ttl: 3600_000 });
    const hit = (data.coins ?? [])[0];
    if (!hit) return null;
    return { id: hit.id, symbol: (hit.symbol ?? '').toUpperCase(), name: hit.name };
  } catch { return null; }
}
exports.resolveCoin = resolveCoin;

// ------------------------------------------------------------ formatting ---
const fmtNum = (n, dp = 2) => Number(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const fmtMoney = (n, vs = 'usd') => {
  const sym = FIAT_SYMBOL[vs] ?? '';
  if (n >= 1000) return `${sym}${fmtNum(n, 2)}`;
  if (n >= 1) return `${sym}${fmtNum(n, n < 10 ? 4 : 2)}`;
  return `${sym}${Number(n).toPrecision(4)}`;
};
exports.fmtMoney = fmtMoney;
exports.fmtNum = fmtNum;
const fmtPct = (n) => `${n >= 0 ? '▲' : '▼'} ${fmtNum(Math.abs(n), 2)}%`;
exports.fmtPct = fmtPct;
const fmtCompact = (n) => {
  if (n >= 1e12) return `${fmtNum(n / 1e12, 2)}T`;
  if (n >= 1e9) return `${fmtNum(n / 1e9, 2)}B`;
  if (n >= 1e6) return `${fmtNum(n / 1e6, 2)}M`;
  if (n >= 1e3) return `${fmtNum(n / 1e3, 1)}K`;
  return fmtNum(n, 0);
};
exports.fmtCompact = fmtCompact;

// -------------------------------------------------------------- prices -----
/** { id: { price, change24h } } for one or more coins, in a fiat currency */
async function prices(ids, vs = 'usd') {
  const list = [...new Set(ids)].join(',');
  const data = await getJson(`${CG}/simple/price?ids=${encodeURIComponent(list)}&vs_currencies=${vs}&include_24hr_change=true`, { ttl: 60_000 });
  const out = {};
  for (const id of [...new Set(ids)]) {
    const row = data[id];
    if (row) out[id] = { price: row[vs], change24h: row[`${vs}_24h_change`] ?? null };
  }
  return out;
}
exports.prices = prices;

async function priceOf(coin, vs = 'usd') {
  const rows = await prices([coin.id], vs);
  const row = rows[coin.id];
  if (!row || row.price == null) throw new CryptoError(`couldn't find a price for **${coin.name}** right now.`);
  return row;
}
exports.priceOf = priceOf;

/** top coins by market cap: [{ rank, id, symbol, name, price, change24h, marketCap, image }] */
async function topCoins(n = 10, vs = 'usd') {
  const data = await getJson(`${CG}/coins/markets?vs_currency=${vs}&order=market_cap_desc&per_page=${Math.min(25, Math.max(1, n))}&page=1&price_change_percentage=24h`, { ttl: 300_000 });
  return data.map((c) => ({ rank: c.market_cap_rank, id: c.id, symbol: (c.symbol ?? '').toUpperCase(), name: c.name, price: c.current_price, change24h: c.price_change_percentage_24h, marketCap: c.market_cap, image: c.image }));
}
exports.topCoins = topCoins;

/** price history for a chart: { points: [price...], start, end, low, high, changePct } */
async function chartData(coin, days = 7, vs = 'usd') {
  const data = await getJson(`${CG}/coins/${coin.id}/market_chart?vs_currency=${vs}&days=${days}`, { ttl: 300_000 });
  const raw = (data.prices ?? []).map((p) => p[1]).filter((v) => Number.isFinite(v));
  if (raw.length < 2) throw new CryptoError(`not enough chart data for **${coin.name}** right now.`);
  const step = Math.max(1, Math.floor(raw.length / 28));
  const points = raw.filter((_, i) => i % step === 0);
  if (points[points.length - 1] !== raw[raw.length - 1]) points.push(raw[raw.length - 1]);
  const start = raw[0], end = raw[raw.length - 1];
  return { points, start, end, low: Math.min(...raw), high: Math.max(...raw), changePct: ((end - start) / start) * 100 };
}
exports.chartData = chartData;

/** sparkline text for a set of prices (core.spark, ▁▂▃▄▅▆▇█) */
exports.sparkline = (points) => core.spark(points);

/** convert an amount: from can be a coin or a fiat code, to likewise.
 * returns { amount, from, to, result, rate, viaUsd } */
async function convert(amount, fromText, toText) {
  const fromQ = String(fromText).trim().toLowerCase();
  const toQ = String(toText).trim().toLowerCase();
  const fromFiat = FIAT.has(fromQ);
  const toFiat = FIAT.has(toQ);
  if (fromFiat && toFiat) throw new CryptoError('convert between two normal currencies needs a crypto in the middle — try e.g. `n!crypto convert 100 usd btc`.');
  if (!fromFiat && !toFiat) {
    // crypto -> crypto: price both in USD and divide
    const from = await resolveCoin(fromQ);
    const to = await resolveCoin(toQ);
    if (!from) throw new CryptoError(`i don't know the coin **${fromText}**.`);
    if (!to) throw new CryptoError(`i don't know the coin **${toText}**.`);
    const rows = await prices([from.id, to.id], 'usd');
    if (!rows[from.id] || !rows[to.id]) throw new CryptoError('couldn\'t price one of those coins right now.');
    const rate = rows[from.id].price / rows[to.id].price;
    return { amount, from: from.symbol, to: to.symbol, result: amount * rate, rate, via: 'USD' };
  }
  const coinText = fromFiat ? toQ : fromQ;
  const fiat = fromFiat ? fromQ : toQ;
  const coin = await resolveCoin(coinText);
  if (!coin) throw new CryptoError(`i don't know the coin **${coinText}**.`);
  const row = await priceOf(coin, fiat);
  if (fromFiat) return { amount, from: fiat.toUpperCase(), to: coin.symbol, result: amount / row.price, rate: 1 / row.price, via: fiat.toUpperCase() };
  return { amount, from: coin.symbol, to: fiat.toUpperCase(), result: amount * row.price, rate: row.price, via: fiat.toUpperCase() };
}
exports.convert = convert;

// ------------------------------------------------------------ BTC fees -----
/** sat/vB for fast / standard / economy, plus the BTC price for USD costs */
async function btcFees() {
  const data = await getJson(`${BC}/btc/main`, { ttl: 300_000 });
  const perVb = (perKb) => Math.max(1, Math.round(perKb / 1024));
  const btc = await priceOf(KNOWN.btc, 'usd');
  return {
    fast: perVb(data.high_fee_per_kb ?? 0),
    standard: perVb(data.medium_fee_per_kb ?? 0),
    economy: perVb(data.low_fee_per_kb ?? 0),
    btcUsd: btc.price,
  };
}
exports.btcFees = btcFees;

// -------------------------------------------------------------- wallets ----
const BTC_RE = /^(bc1[a-z0-9]{25,90}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/;
const ETH_RE = /^0x[0-9a-fA-F]{40}$/;
exports.detectChain = (addr) => (ETH_RE.test(addr) ? 'eth' : BTC_RE.test(addr) ? 'btc' : null);

function walletError(e) {
  if (e instanceof CryptoError) throw e;
  throw new CryptoError("couldn't look that wallet up — the chain explorer is busy or rate-limiting us. Try again in a bit.");
}

/** balance + totals for a BTC or ETH address. amounts are in whole coins. */
async function walletBalance(address, chain) {
  const c = chain ?? exports.detectChain(address);
  if (!c) throw new CryptoError("that doesn't look like a BTC or ETH address.");
  const url = `${BC}/${c}/main/addrs/${address}/balance`;
  let data;
  try { data = await getJson(url, { ttl: 300_000 }); } catch (e) { walletError(e); }
  if (data.error) throw new CryptoError('the chain explorer refused that address — double-check it.');
  const divisor = c === 'btc' ? 1e8 : 1e18;
  const coin = c === 'btc' ? KNOWN.btc : KNOWN.eth;
  const usd = await priceOf(coin, 'usd').catch(() => ({ price: null }));
  return {
    chain: c, address,
    balance: (data.final_balance ?? 0) / divisor,
    received: (data.total_received ?? 0) / divisor,
    sent: (data.total_sent ?? 0) / divisor,
    txCount: data.final_n_tx ?? data.n_tx ?? 0,
    usdPrice: usd.price,
  };
}
exports.walletBalance = walletBalance;

/** last few transactions for an address: [{ hash, date, total, fees, net, confirmed }] */
async function walletTxs(address, chain, limit = 5) {
  const c = chain ?? exports.detectChain(address);
  if (!c) throw new CryptoError("that doesn't look like a BTC or ETH address.");
  const url = `${BC}/${c}/main/addrs/${address}/full?limit=${limit}`;
  let data;
  try { data = await getJson(url, { ttl: 300_000 }); } catch (e) { walletError(e); }
  if (data.error) throw new CryptoError('the chain explorer refused that address — double-check it.');
  const divisor = c === 'btc' ? 1e8 : 1e18;
  const lower = address.toLowerCase();
  return (data.txs ?? []).slice(0, limit).map((t) => {
    const inAddrs = (t.inputs ?? []).flatMap((i) => i.addresses ?? []);
    const outAddrs = (t.outputs ?? []).flatMap((o) => o.addresses ?? []);
    const sent = inAddrs.some((a) => a.toLowerCase() === lower);
    const received = outAddrs.some((a) => a.toLowerCase() === lower);
    const net = sent && !received ? -(t.total ?? 0) / divisor : (t.total ?? 0) / divisor;
    return {
      hash: t.hash, date: t.received ?? t.confirmed, total: (t.total ?? 0) / divisor,
      fees: (t.fees ?? 0) / divisor, net, confirmed: !!t.confirmed,
      direction: sent && !received ? 'out' : received && !sent ? 'in' : 'self',
    };
  });
}
exports.walletTxs = walletTxs;

// -------------------------------------------------- alerts & subscriptions -
/** lazy per-bot store (global, because alerts DM the user, not a server):
 *   { alerts: [{ id, userId, coin, dir, target, vs, guildId, fails }],
 *     subs:   [{ userId, coin, guildId, base, fails }],
 *     last:   { [coinId]: { price, at } } } */
function store() {
  const g = db.global();
  g.crypto ??= { alerts: [], subs: [], last: {} };
  g.crypto.alerts ??= []; g.crypto.subs ??= []; g.crypto.last ??= {};
  return g.crypto;
}
exports.store = store;

const MAX_ALERTS = 5;
const MAX_SUBS = 5;
const MOVE_PCT = 10;
exports.MAX_ALERTS = MAX_ALERTS;
exports.MAX_SUBS = MAX_SUBS;
exports.MOVE_PCT = MOVE_PCT;

const newId = () => require('crypto').randomBytes(3).toString('hex');

function addAlert(userId, guildId, coin, dir, target, vs = 'usd') {
  const s = store();
  const mine = s.alerts.filter((a) => a.userId === userId);
  if (mine.length >= MAX_ALERTS) throw new CryptoError(`you already have ${MAX_ALERTS} price alerts — remove one with \`n!crypto alert remove <id>\` first.`);
  if (mine.some((a) => a.coin === coin.id && a.dir === dir && Math.abs(a.target - target) / target < 0.001)) {
    throw new CryptoError(`you already have an alert for **${coin.name}** ${dir} ${fmtMoney(target, vs)}.`);
  }
  const alert = { id: newId(), userId, guildId, coin: coin.id, symbol: coin.symbol, name: coin.name, dir, target, vs, fails: 0, created: Date.now() };
  s.alerts.push(alert);
  db.save();
  return alert;
}
exports.addAlert = addAlert;

function removeAlert(userId, id) {
  const s = store();
  const idx = s.alerts.findIndex((a) => a.userId === userId && a.id === id.toLowerCase());
  if (idx < 0) return null;
  const [gone] = s.alerts.splice(idx, 1);
  db.save();
  return gone;
}
exports.removeAlert = removeAlert;

function listAlerts(userId) { return store().alerts.filter((a) => a.userId === userId); }
exports.listAlerts = listAlerts;

async function addSub(userId, guildId, coin) {
  const s = store();
  const mine = s.subs.filter((x) => x.userId === userId);
  if (mine.length >= MAX_SUBS) throw new CryptoError(`you're already subscribed to ${MAX_SUBS} coins — unsubscribe from one first.`);
  if (mine.some((x) => x.coin === coin.id)) throw new CryptoError(`you're already subscribed to **${coin.name}** moves.`);
  const row = await priceOf(coin, 'usd');
  const sub = { userId, guildId, coin: coin.id, symbol: coin.symbol, name: coin.name, base: row.price, fails: 0, created: Date.now() };
  s.subs.push(sub);
  db.save();
  return sub;
}
exports.addSub = addSub;

function removeSub(userId, coinId) {
  const s = store();
  const idx = s.subs.findIndex((x) => x.userId === userId && x.coin === coinId);
  if (idx < 0) return null;
  const [gone] = s.subs.splice(idx, 1);
  db.save();
  return gone;
}
exports.removeSub = removeSub;

function listSubs(userId) { return store().subs.filter((x) => x.userId === userId); }
exports.listSubs = listSubs;

/** one ticker pass: fetch each watched coin once, fire crossed alerts
 * (one-shot — deleted after a successful DM) and 10%+ move subscriptions
 * (re-armed at the new price). Skips anything whose home server has the
 * crypto module off. Returns { fired, moved } for logging. */
async function tick(client) {
  const s = store();
  if (!s.alerts.length && !s.subs.length) return { fired: 0, moved: 0 };
  const ids = [...new Set([...s.alerts, ...s.subs].map((x) => x.coin))];
  let rows;
  try { rows = await prices(ids, 'usd'); } catch (e) { console.error('[crypto] ticker price fetch failed:', e.message); return { fired: 0, moved: 0 }; }

  let fired = 0, moved = 0;
  const dm = async (userId, embed) => {
    const user = await client.users.fetch(userId).catch(() => null);
    if (!user) return false;
    try { await user.send({ embeds: [embed] }); return true; } catch { return false; }
  };
  const embeds = require('./embeds');

  for (const a of [...s.alerts]) {
    const row = rows[a.coin];
    if (!row) continue;
    if (a.guildId && !isModuleOn(a.guildId, 'crypto')) continue;
    const crossed = a.dir === 'above' ? row.price >= a.target : row.price <= a.target;
    if (!crossed) continue;
    const ok = await dm(a.userId, embeds.base(
      `**${a.name} (${a.symbol})** is now **${fmtMoney(row.price, a.vs)}** — ${a.dir} your alert of ${fmtMoney(a.target, a.vs)}\n-# alert removed ・ set a new one with \`n!crypto alert add ${a.symbol.toLowerCase()} ${a.dir} <price>\``,
      '🔔 price alert',
    ));
    if (ok) { s.alerts.splice(s.alerts.indexOf(a), 1); fired++; }
    else {
      a.fails = (a.fails ?? 0) + 1;
      if (a.fails >= 3) s.alerts.splice(s.alerts.indexOf(a), 1); // DMs closed — stop trying
    }
  }

  for (const sub of [...s.subs]) {
    const row = rows[sub.coin];
    if (!row || !sub.base) continue;
    if (sub.guildId && !isModuleOn(sub.guildId, 'crypto')) continue;
    const change = ((row.price - sub.base) / sub.base) * 100;
    if (Math.abs(change) < MOVE_PCT) continue;
    const ok = await dm(sub.userId, embeds.base(
      `**${sub.name} (${sub.symbol})** moved **${change >= 0 ? '▲' : '▼'} ${fmtNum(Math.abs(change), 1)}%** in the last while — now **${fmtMoney(row.price)}** (was ${fmtMoney(sub.base)})\n-# you're subscribed to 10%+ moves ・ \`n!crypto unsubscribe ${sub.symbol.toLowerCase()}\` to stop`,
      '📈 big move',
    ));
    if (ok) { sub.base = row.price; sub.fails = 0; moved++; }
    else {
      sub.fails = (sub.fails ?? 0) + 1;
      if (sub.fails >= 3) s.subs.splice(s.subs.indexOf(sub), 1);
    }
  }
  if (fired || moved) db.save();
  return { fired, moved };
}
exports.tick = tick;

const armed = new WeakSet(); // clients with a live ticker (idempotent re-register)
const TICK_MS = 60_000;
/** arm the 60s alert ticker. Safe to call again — only the first call arms. */
function register(client) {
  if (armed.has(client)) return false;
  armed.add(client);
  const safe = () => tick(client).catch((e) => console.error('[crypto] ticker:', e.message));
  setInterval(safe, TICK_MS);
  setTimeout(safe, 10_000); // catch up shortly after startup
  return true;
}
exports.register = register;
exports.events = { [Events.ClientReady]: (client) => register(client) };
