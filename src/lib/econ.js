/** economy service: atomic wallet changes + a transaction ledger (single process => check-then-change is race-free) */
const crypto = require('crypto');
const db = require('./db');

const LEDGER_MAX = 400;
const cur = (gid) => db.guild(gid).currency;

exports.cur = cur;
exports.fmt = (gid, n) => `${cur(gid).symbol} **${Math.floor(n).toLocaleString('en-US')}**`;
exports.plain = (gid, n) => `${cur(gid).symbol} ${Math.floor(n).toLocaleString('en-US')}`;

exports.acct = (gid, uid) => {
  const a = (db.guild(gid).economy[uid] ??= { wallet: 100, bank: 0, dailyAt: 0, streak: 0, workAt: 0 });
  a.weeklyAt ??= 0; a.begAt ??= 0; a.inv ??= {}; a.earned ??= { day: '', n: 0 };
  a.bankLevel ??= 0; a.padlockUntil ??= 0; a.robAt ??= 0;
  return a;
};

function log(gid, uid, delta, reason, balance) {
  const g = db.guild(gid);
  g.ledger.push({ id: crypto.randomUUID().slice(0, 8), u: uid, d: delta, r: reason, at: Date.now(), b: balance });
  if (g.ledger.length > LEDGER_MAX) g.ledger.splice(0, g.ledger.length - LEDGER_MAX);
}

/** add money. returns the new wallet. opts.mint === false skips the minted counter (transfers move money, they don't create it). */
exports.credit = (gid, uid, n, reason, opts = {}) => {
  n = Math.floor(n);
  if (!(n > 0)) throw new Error('credit needs a positive amount');
  const a = exports.acct(gid, uid);
  a.wallet += n;
  if (opts.mint !== false) exports.econStats(gid).minted += n;
  log(gid, uid, n, reason, a.wallet);
  db.save();
  return a.wallet;
};

/** take money. returns false (and changes nothing) if the wallet can't cover it. opts.destroy === false skips the destroyed counter (transfers). */
exports.debit = (gid, uid, n, reason, opts = {}) => {
  n = Math.floor(n);
  const a = exports.acct(gid, uid);
  if (!(n > 0) || a.wallet < n) return false;
  a.wallet -= n;
  if (opts.destroy !== false) exports.econStats(gid).destroyed += n;
  log(gid, uid, -n, reason, a.wallet);
  db.save();
  return true;
};

exports.transfer = (gid, from, to, n) => {
  if (from === to) return false;
  if (!exports.debit(gid, from, n, `sent to ${to}`, { destroy: false })) return false;
  exports.credit(gid, to, n, `received from ${from}`, { mint: false });
  return true;
};

/** earning limit for repeatable work (work + beg) */
exports.earnLimit = (gid, uid, want) => {
  const a = exports.acct(gid, uid), today = new Date().toISOString().slice(0, 10), cap = cur(gid).cap ?? 5000;
  if (a.earned.day !== today) a.earned = { day: today, n: 0 };
  const room = Math.max(0, cap - a.earned.n);
  return { room, allowed: Math.min(want, room), note: (n) => { a.earned.n += n; } };
};

exports.history = (gid, uid, limit = 10) => db.guild(gid).ledger.filter((t) => t.u === uid).slice(-limit).reverse();

// ---- shop ----
const DEFAULT_ITEMS = {
  'lucky-charm': { name: 'Lucky Charm', emoji: '🍀', price: 500, desc: '+10% on everything you earn from /work', perk: 'work' },
  'cat-plush': { name: 'Cat Plush', emoji: '🧸', price: 250, desc: 'a soft collectible' },
  'comet-lamp': { name: 'Comet Lamp', emoji: '🪔', price: 800, desc: 'a glowing collectible' },
  'cosmic-badge': { name: 'Cosmic Badge', emoji: '🌌', price: 1500, desc: 'a shiny collectible' },
  'golden-ticket': { name: 'Golden Ticket', emoji: '🎫', price: 2500, desc: 'a rare collectible' },
  'moon-cookie': { name: 'Moon Cookie', emoji: '🍪', price: 150, desc: 'a sweet little moon cookie' },
  'starlight-candle': { name: 'Starlight Candle', emoji: '🕯️', price: 350, desc: 'smells like vanilla and stardust' },
  'moon-bunny': { name: 'Moon Bunny', emoji: '🐰', price: 400, desc: 'a soft little moon bunny' },
  'aurora-ribbon': { name: 'Aurora Ribbon', emoji: '🎀', price: 600, desc: 'woven from aurora light' },
  'crystal-rose': { name: 'Crystal Rose', emoji: '🌹', price: 1200, desc: 'a rose that never wilts' },
  'nova-ring': { name: 'Nova Ring', emoji: '💍', price: 3000, desc: 'a ring with a tiny star inside' },
  'star-crown': { name: 'Star Crown', emoji: '👑', price: 5000, desc: 'a tiny crown made of starlight' },
};
exports.catalog = (gid) => ({ ...DEFAULT_ITEMS, ...db.guild(gid).shop.items });
exports.SELL_RATE = 0.5;

// ---- bank upgrades + padlock + economy stats (Batch 2) ----
const BASE_BANK_CAP = 20_000;        // every bank holds this much before any upgrade
const BANK_CAP_PER_LEVEL = 20_000;   // each upgrade adds this much room
const BANK_MAX_LEVEL = 10;           // max bank cap: 220,000
const PADLOCK_COST = 1500;           // protects the wallet from robbery for 24h
const PADLOCK_MS = 24 * 3_600_000;

exports.BANK = { BASE_BANK_CAP, BANK_CAP_PER_LEVEL, BANK_MAX_LEVEL, PADLOCK_COST, PADLOCK_MS };

exports.bankLevel = (gid, uid) => exports.acct(gid, uid).bankLevel;
exports.bankCap = (gid, uid) => BASE_BANK_CAP + exports.bankLevel(gid, uid) * BANK_CAP_PER_LEVEL;
/** cost of the NEXT upgrade: 5,000 x the level you're buying (5k, 10k, 15k … 50k). */
exports.upgradeCost = (gid, uid) => 5000 * (exports.bankLevel(gid, uid) + 1);
exports.padlockUntil = (gid, uid) => exports.acct(gid, uid).padlockUntil;
exports.hasPadlock = (gid, uid) => exports.padlockUntil(gid, uid) > Date.now();

/** per-guild economy on/off switch (lazy key — defaults to on). */
exports.econSettings = (gid) => (db.guild(gid).econSettings ??= { enabled: true });
exports.econOn = (gid) => exports.econSettings(gid).enabled !== false;
exports.setEconOn = (gid, on) => {
  exports.econSettings(gid).enabled = !!on;
  db.save();
  return !!on;
};

/** lifetime minted / destroyed counters (counted from this update onwards). */
exports.econStats = (gid) => (db.guild(gid).econStats ??= { minted: 0, destroyed: 0 });

/** money in circulation right now: wallet + bank totals across every account. */
exports.circulation = (gid) => {
  let wallet = 0, bank = 0, accounts = 0;
  for (const a of Object.values(db.guild(gid).economy)) {
    wallet += a.wallet ?? 0; bank += a.bank ?? 0; accounts++;
  }
  return { wallet, bank, total: wallet + bank, accounts };
};
