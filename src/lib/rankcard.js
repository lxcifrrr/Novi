/** NOVI rank card — drawn with @napi-rs/canvas (loaded lazily so the bot still runs without it) */
const path = require('path');
const { clean } = require('./text');

const W = 934, H = 282;
const FONT = 'NOVI Sans';

exports.canvasLib = () => canvasLib();
exports.FONT = FONT;
exports.ACCENTS = {
  violet: ['#9b7bff', '#d8ccff'],
  pink: ['#f472b6', '#fbcfe8'],
  cyan: ['#22d3ee', '#bff5ff'],
  mint: ['#34d399', '#c9f7e2'],
  gold: ['#fbbf24', '#fff0b3'],
};

let lib = null;
function canvasLib() {
  if (lib) return lib;
  lib = require('@napi-rs/canvas');
  const dir = path.join(__dirname, '../../assets/fonts');
  try {
    lib.GlobalFonts.registerFromPath(path.join(dir, 'Inter-Bold.otf'), `${FONT} Bold`);
    lib.GlobalFonts.registerFromPath(path.join(dir, 'Inter-Medium.otf'), FONT);
    lib.GlobalFonts.registerFromPath(path.join(dir, 'DejaVuSans.ttf'), `${FONT} Fallback`); // broader glyph coverage
    lib.GlobalFonts.registerFromPath(path.join(dir, 'DejaVuSans-Bold.ttf'), `${FONT} Fallback Bold`);
  } catch { /* falls back to system sans-serif */ }
  return lib;
}

const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function sparkle(ctx, x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y - s);
  ctx.quadraticCurveTo(x, y, x + s, y);
  ctx.quadraticCurveTo(x, y, x, y + s);
  ctx.quadraticCurveTo(x, y, x - s, y);
  ctx.quadraticCurveTo(x, y, x, y - s);
  ctx.fill();
}

// small seeded rng so every member's starfield is stable
function rng(seedStr) {
  let h = 2166136261;
  for (const c of String(seedStr)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return () => { h += 0x6d2b79f5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function fit(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
  return t + '…';
}

/**
 * @param {{ id:string, username:string, avatarURL:string, level:number, rank:number, current:number, needed:number, totalXp:number, messages:number, accent?:string }} d
 * @returns {Promise<Buffer>} png
 */
exports.renderRankCard = async (d) => {
  const { createCanvas, loadImage } = canvasLib();
  d = { ...d, username: clean(d.username, 'member') };
  const [accent, light] = exports.ACCENTS[d.accent] ?? exports.ACCENTS.violet;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const bold = `${FONT} Bold, ${FONT} Fallback Bold, sans-serif`;
  const reg = `${FONT}, ${FONT} Fallback, sans-serif`;

  // background
  ctx.save();
  roundRect(ctx, 0, 0, W, H, 30);
  ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#100b26');
  bg.addColorStop(0.55, '#21184f');
  bg.addColorStop(1, '#371c75');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  for (const [x, y, r, a] of [[W - 90, 20, 280, 0.28], [60, H + 20, 240, 0.18]]) {
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
    glow.addColorStop(0, rgba(accent, a));
    glow.addColorStop(1, rgba(accent, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
  }

  const rand = rng(d.id);
  for (let n = 0; n < 55; n++) {
    ctx.fillStyle = `rgba(255,255,255,${0.12 + rand() * 0.5})`;
    ctx.beginPath();
    ctx.arc(rand() * W, rand() * H, 0.6 + rand() * 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = rgba(light, 0.75);
  sparkle(ctx, W - 54, 52, 10);
  sparkle(ctx, 232, 40, 6);
  sparkle(ctx, W - 130, H - 48, 7);
  ctx.restore();

  // glass panel
  roundRect(ctx, 22, 22, W - 44, H - 44, 24);
  ctx.fillStyle = 'rgba(8, 6, 26, 0.55)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = rgba(accent, 0.4);
  ctx.stroke();

  // avatar
  const cx = 132, cy = 141, r = 80;
  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = 22;
  ctx.lineWidth = 6;
  ctx.strokeStyle = accent;
  ctx.beginPath();
  ctx.arc(cx, cy, r + 7, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  try {
    const res = await fetch(d.avatarURL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`avatar ${res.status}`);
    ctx.drawImage(await loadImage(Buffer.from(await res.arrayBuffer())), cx - r, cy - r, r * 2, r * 2);
  } catch {
    ctx.fillStyle = rgba(accent, 0.35); // placeholder if the avatar can't be downloaded
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
  ctx.restore();

  // stats (right aligned): LEVEL n   RANK #n
  const left = 252, right = W - 54;
  ctx.textBaseline = 'alphabetic';
  let x = right;
  for (const [label, value] of [['LEVEL', String(d.level)], ['RANK', `#${d.rank || '–'}`]]) {
    ctx.font = `46px ${bold}`;
    const vw = ctx.measureText(value).width;
    ctx.fillStyle = light;
    ctx.fillText(value, x - vw, 98);
    ctx.font = `19px ${reg}`;
    const lw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.fillText(label, x - vw - 10 - lw, 98);
    x -= vw + 10 + lw + 30;
  }

  // name + totals
  ctx.font = `40px ${bold}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(fit(ctx, d.username, Math.max(140, x + 30 - left - 28)), left, 98);
  ctx.font = `20px ${reg}`;
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.fillText(`${d.totalXp.toLocaleString('en-US')} total xp  ·  ${d.messages.toLocaleString('en-US')} ${d.statLabel ?? 'messages'}`, left, 132);

  // progress
  const pct = Math.max(0, Math.min(1, d.current / d.needed));
  ctx.font = `21px ${bold}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillText(`${d.current.toLocaleString('en-US')} / ${d.needed.toLocaleString('en-US')} XP`, right, 182);
  ctx.textAlign = 'left';

  const bx = left, by = 196, bw = right - left, bh = 30;
  roundRect(ctx, bx, by, bw, bh, bh / 2);
  ctx.fillStyle = 'rgba(255,255,255,0.1)';
  ctx.fill();
  if (pct > 0) {
    const fw = Math.max(bh, bw * pct);
    const fill = ctx.createLinearGradient(bx, 0, bx + fw, 0);
    fill.addColorStop(0, accent);
    fill.addColorStop(1, light);
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 14;
    roundRect(ctx, bx, by, fw, bh, bh / 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();
  }

  ctx.font = `18px ${reg}`;
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.fillText(`${(d.needed - d.current).toLocaleString('en-US')} xp to level ${d.level + 1}`, left, 252);
  ctx.textAlign = 'right';
  ctx.fillStyle = rgba(light, 0.55);
  ctx.fillText('novi ♡', right, 252);
  ctx.textAlign = 'left';

  return canvas.toBuffer('image/png');
};
