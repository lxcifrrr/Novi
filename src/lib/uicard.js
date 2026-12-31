/** NOVI profile card (the "image ui") — themes, custom background, ring styles */
const { canvasLib, FONT } = require('./rankcard');
const { fetchImageBuffer } = require('./safefetch');
const { clean } = require('./text');

const W = 900, H = 400;

exports.THEMES = {
  cosmic: { emoji: '🌌', label: 'cosmic', blurb: 'the classic NOVI violet', bg: ['#100b26', '#21184f', '#371c75'], accent: '#9b7bff', light: '#d8ccff', ring: ['#9b7bff', '#d8ccff', '#f0abfc'] },
  sakura: { emoji: '🌸', label: 'sakura', blurb: 'soft pink night', bg: ['#25101f', '#481a3b', '#6b2552'], accent: '#f472b6', light: '#fbcfe8', ring: ['#f472b6', '#fbcfe8', '#fde68a'] },
  midnight: { emoji: '🌊', label: 'midnight', blurb: 'deep ocean blue', bg: ['#070d1f', '#10204a', '#17356b'], accent: '#38bdf8', light: '#bae6fd', ring: ['#38bdf8', '#bae6fd', '#a78bfa'] },
  aurora: { emoji: '🍃', label: 'aurora', blurb: 'northern-lights green', bg: ['#07161a', '#0d3a3a', '#145a4f'], accent: '#34d399', light: '#c9f7e2', ring: ['#34d399', '#c9f7e2', '#67e8f9'] },
  sunset: { emoji: '🌅', label: 'sunset', blurb: 'warm gold & ember', bg: ['#1c0c0e', '#4a1515', '#6e2417'], accent: '#fbbf24', light: '#fde68a', ring: ['#fbbf24', '#f97316', '#ef4444', '#f0abfc'] },
  mono: { emoji: '🖤', label: 'mono', blurb: 'clean black & white', bg: ['#0b0b0e', '#17171c', '#24242c'], accent: '#e5e7eb', light: '#ffffff', ring: ['#e5e7eb', '#9ca3af'] },
  rose: { emoji: '🌹', label: 'rose', blurb: 'velvet rose', bg: ['#1f0a12', '#45101f', '#641c2d'], accent: '#fb7185', light: '#fecdd3', ring: ['#fb7185', '#fecdd3', '#fda4af'] },
  lavender: { emoji: '💜', label: 'lavender', blurb: 'soft lavender', bg: ['#130e24', '#2b2152', '#443474'], accent: '#c4b5fd', light: '#ede9fe', ring: ['#c4b5fd', '#ede9fe', '#ddd6fe'] },
  forest: { emoji: '🌲', label: 'forest', blurb: 'deep forest', bg: ['#08130c', '#12291b', '#1d4030'], accent: '#4ade80', light: '#bbf7d0', ring: ['#4ade80', '#bbf7d0', '#86efac'] },
  candy: { emoji: '🍬', label: 'candy', blurb: 'bubblegum pop', bg: ['#240a1c', '#4d123d', '#701d55'], accent: '#ff6eb4', light: '#ffc9e6', ring: ['#ff6eb4', '#ffc9e6', '#fde68a'] },
  ember: { emoji: '🔥', label: 'ember', blurb: 'ember glow', bg: ['#1a0a08', '#43130d', '#6b1f10'], accent: '#fb923c', light: '#fed7aa', ring: ['#fb923c', '#f97316', '#ef4444', '#fde68a'] },
  frost: { emoji: '❄️', label: 'frost', blurb: 'frosty ice', bg: ['#0a141e', '#14324a', '#1f4d6b'], accent: '#7dd3fc', light: '#e0f2fe', ring: ['#7dd3fc', '#e0f2fe', '#bae6fd'] },
};
exports.RINGS = {
  dots: ['✨', 'dots', 'a ring of tiny dots'], glow: ['💫', 'glow', 'a soft glowing ring'], none: ['⚪', 'plain', 'just the avatar'],
  double: ['👥', 'double', 'two thin rings'], dashed: ['➰', 'dashed', 'a dashed ring'],
  orbit: ['🪐', 'orbit', 'a ring with an orbiting dot'], sparkle: ['💠', 'sparkle', 'a ring of tiny sparkles'],
};
/** one-tap accent colours — 'theme' clears any custom accent and uses the theme colour */
exports.ACCENTS = {
  theme: ['🎨', 'theme color', null],
  violet: ['💜', 'violet', '#9b7bff'], pink: ['🌸', 'pink', '#f472b6'], sky: ['💙', 'sky', '#38bdf8'],
  mint: ['💚', 'mint', '#34d399'], gold: ['💛', 'gold', '#fbbf24'], red: ['❤️', 'red', '#ef4444'], white: ['🤍', 'white', '#e5e7eb'],
};

// ---------- small helpers ----------
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`; };
const mix = (hex, other, t) => {
  const a = parseInt(hex.slice(1), 16), b = parseInt(other.slice(1), 16);
  const ch = (s) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return '#' + [16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('');
};
const asHex = (v, fallback) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : typeof v === 'number' ? '#' + v.toString(16).padStart(6, '0') : fallback);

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
function diamond(ctx, x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y);
  ctx.closePath();
  ctx.fill();
}
function rng(seedStr) {
  let h = 2166136261;
  for (const c of String(seedStr)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return () => { h += 0x6d2b79f5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const fit = (ctx, text, max) => {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
};

exports.fmtDate = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
exports.ago = (d) => {
  const ms = Date.now() - new Date(d).getTime();
  const days = Math.floor(ms / 864e5);
  if (days < 1) { const h = Math.floor(ms / 36e5); return h < 1 ? `${Math.max(1, Math.floor(ms / 6e4))}m ago` : `${h}h ago`; }
  if (days < 31) return `${days}d ago`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `${months}mo ago`;
  const y = Math.floor(months / 12), m = months % 12;
  return m ? `${y}y ${m}mo ago` : `${y}y ago`;
};

/**
 * @param {{ id, username, displayName, avatarURL, created, joined, position, access, nickname, topRole, topRoleColor, isBot,
 *           theme?, accent?, ring?, bgURL?, dim? }} d
 */
exports.renderUserCard = async (d) => {
  const { createCanvas, loadImage } = canvasLib();
  const th = exports.THEMES[d.theme] ?? exports.THEMES.cosmic;
  const accent = d.accent ? asHex(d.accent, th.accent) : th.accent;
  const light = d.accent ? mix(accent, '#ffffff', 0.55) : th.light;
  const ringColors = d.accent ? [accent, light] : th.ring;
  const hasBg = !!d.bgURL;

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const bold = `${FONT} Bold, ${FONT} Fallback Bold, sans-serif`;
  const reg = `${FONT}, ${FONT} Fallback, sans-serif`;
  ctx.textBaseline = 'alphabetic';

  // ----- background -----
  ctx.save();
  roundRect(ctx, 0, 0, W, H, 36);
  ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, W, H);
  th.bg.forEach((c, n) => bg.addColorStop(n / (th.bg.length - 1), c));
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  let drewImage = false;
  if (hasBg) {
    try {
      const img = await loadImage(await fetchImageBuffer(d.bgURL));
      const s = Math.max(W / img.width, H / img.height); // "cover" fit
      ctx.drawImage(img, (W - img.width * s) / 2, (H - img.height * s) / 2, img.width * s, img.height * s);
      ctx.fillStyle = `rgba(8, 6, 24, ${Math.min(0.9, Math.max(0.15, d.dim ?? 0.55))})`;
      ctx.fillRect(0, 0, W, H);
      const tint = ctx.createLinearGradient(0, 0, W, H);
      tint.addColorStop(0, rgba(th.bg[1], 0.45)); tint.addColorStop(1, rgba(accent, 0.18));
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, W, H);
      drewImage = true;
    } catch { /* image unavailable -> theme background */ }
  }
  if (!drewImage) {
    for (const [x, y, r, a] of [[W - 120, 30, 300, 0.26], [40, H + 30, 280, 0.18]]) {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
      glow.addColorStop(0, rgba(accent, a)); glow.addColorStop(1, rgba(accent, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
    }
    const rand = rng(d.id);
    for (let n = 0; n < 70; n++) {
      ctx.fillStyle = `rgba(255,255,255,${0.1 + rand() * 0.5})`;
      ctx.beginPath(); ctx.arc(rand() * W, rand() * H, 0.6 + rand() * 1.5, 0, Math.PI * 2); ctx.fill();
    }
  }
  const bar = ctx.createLinearGradient(0, 0, W, 0); // top glow line
  bar.addColorStop(0, rgba(accent, 0)); bar.addColorStop(0.5, rgba(light, 0.9)); bar.addColorStop(1, rgba(accent, 0));
  ctx.fillStyle = bar;
  ctx.fillRect(0, 0, W, 4);
  ctx.fillStyle = rgba(light, 0.8);
  sparkle(ctx, 44, 50, 7);
  sparkle(ctx, 266, 346, 8);
  ctx.restore();

  // ----- glass panel + double border -----
  roundRect(ctx, 20, 20, W - 40, H - 40, 26);
  ctx.fillStyle = hasBg ? 'rgba(8, 6, 26, 0.5)' : 'rgba(8, 6, 26, 0.45)';
  ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = rgba(accent, 0.55); ctx.stroke();
  roundRect(ctx, 28, 28, W - 56, H - 56, 19);
  ctx.lineWidth = 1; ctx.strokeStyle = rgba(light, 0.16); ctx.stroke();

  // ----- avatar + ring -----
  const cx = 152, cy = 200, r = 90;
  ctx.save();
  ctx.shadowColor = accent; ctx.shadowBlur = d.ring === 'none' ? 0 : 24;
  ctx.lineWidth = d.ring === 'none' ? 3 : 6; ctx.strokeStyle = accent;
  ctx.beginPath(); ctx.arc(cx, cy, r + 6, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  if ((d.ring ?? 'dots') === 'dots') {
    const N = 36, R = r + 26;
    for (let n = 0; n < N; n++) {
      const a = (n / N) * Math.PI * 2;
      ctx.fillStyle = ringColors[n % ringColors.length];
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * R, cy + Math.sin(a) * R, n % 2 ? 3.4 : 4.6, 0, Math.PI * 2); ctx.fill();
    }
  } else if (d.ring === 'glow') {
    ctx.save();
    ctx.shadowColor = light; ctx.shadowBlur = 30; ctx.lineWidth = 2; ctx.strokeStyle = rgba(light, 0.6);
    ctx.beginPath(); ctx.arc(cx, cy, r + 20, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  } else if (d.ring === 'double') {
    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgba(light, 0.75);
    ctx.beginPath(); ctx.arc(cx, cy, r + 14, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = rgba(accent, 0.75);
    ctx.beginPath(); ctx.arc(cx, cy, r + 24, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  } else if (d.ring === 'dashed') {
    ctx.save();
    ctx.setLineDash([10, 8]); ctx.lineWidth = 3; ctx.strokeStyle = light;
    ctx.beginPath(); ctx.arc(cx, cy, r + 18, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  } else if (d.ring === 'orbit') {
    ctx.save();
    ctx.lineWidth = 2; ctx.strokeStyle = rgba(light, 0.7);
    ctx.beginPath(); ctx.arc(cx, cy, r + 20, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    const oa = -Math.PI / 4; // satellite dot, upper right
    ctx.fillStyle = light;
    ctx.beginPath(); ctx.arc(cx + Math.cos(oa) * (r + 20), cy + Math.sin(oa) * (r + 20), 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = accent;
    sparkle(ctx, cx + Math.cos(oa + Math.PI) * (r + 20), cy + Math.sin(oa + Math.PI) * (r + 20), 6);
  } else if (d.ring === 'sparkle') {
    const N = 24, R = r + 22;
    for (let n = 0; n < N; n++) {
      const a = (n / N) * Math.PI * 2;
      ctx.fillStyle = ringColors[n % ringColors.length];
      sparkle(ctx, cx + Math.cos(a) * R, cy + Math.sin(a) * R, n % 2 ? 4 : 5.5);
    }
  }
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  try {
    const res = await fetch(d.avatarURL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`avatar ${res.status}`);
    ctx.drawImage(await loadImage(Buffer.from(await res.arrayBuffer())), cx - r, cy - r, r * 2, r * 2);
  } catch {
    ctx.fillStyle = rgba(accent, 0.35); ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
  ctx.restore();

  // ----- header -----
  const left = 292, right = W - 56;
  const name = clean(d.displayName, clean(d.username, 'member'));
  ctx.font = `40px ${bold}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(fit(ctx, name, right - left - 70), left, 106);
  ctx.font = `17px ${reg}`;
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.fillText(fit(ctx, `@${clean(d.username, 'member')}   ·   ${d.id}${d.isBot ? '   ·   BOT' : ''}`, right - left), left, 136);

  ctx.font = `15px ${bold}`; // watermark
  ctx.textAlign = 'right'; ctx.fillStyle = rgba(light, 0.45);
  ctx.fillText('novi ♡', right, 58);
  ctx.textAlign = 'left';

  // divider with diamonds
  ctx.strokeStyle = rgba(accent, 0.6); ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(left, 162); ctx.lineTo(right, 162); ctx.stroke();
  ctx.fillStyle = accent;
  for (const x of [left, (left + right) / 2, right]) diamond(ctx, x, 162, 5);

  // ----- fields -----
  const col2 = left + 290;
  const fields = [
    ['CREATED', d.created ? `${exports.fmtDate(d.created)} · ${exports.ago(d.created)}` : '—'],
    ['JOINED', d.joined ? `${exports.fmtDate(d.joined)} · ${exports.ago(d.joined)}` : '—'],
    ['JOIN POSITION', d.position ? `#${d.position}` : '—'],
    ['ACCESS', clean(d.access, '—')],
    ['NICKNAME', clean(d.nickname, '—')],
    ['TOP ROLE', clean(d.topRole, '—')],
  ];
  fields.forEach(([label, value], n) => {
    const x = n % 2 ? col2 : left;
    const y = 200 + Math.floor(n / 2) * 68;
    ctx.font = `13px ${bold}`;
    ctx.letterSpacing = '2px';
    ctx.fillStyle = accent;
    ctx.fillText(label, x, y);
    ctx.letterSpacing = '0px';
    ctx.font = `20px ${reg}`;
    ctx.fillStyle = '#ffffff';
    let vx = x;
    if (label === 'TOP ROLE' && d.topRoleColor && value !== '—') {
      ctx.fillStyle = asHex(d.topRoleColor, light);
      ctx.beginPath(); ctx.arc(x + 7, y + 17, 6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffffff'; vx = x + 20;
    }
    ctx.fillText(fit(ctx, value, (n % 2 ? right - col2 : col2 - left - 20) - (vx - x)), vx, y + 26);
  });

  return canvas.toBuffer('image/png');
};

/** try loading a background link now so we can tell the user what's wrong */
exports.checkBackground = async (url) => {
  const { loadImage } = canvasLib();
  const img = await loadImage(await fetchImageBuffer(url));
  if (!img.width || !img.height) throw new Error("i couldn't read that image.");
};

/** word-wrap helper for the social card's "about me" */
function wrap(ctx, text, max, lines) {
  const out = []; let line = '';
  for (const word of String(text).split(/\s+/)) {
    const t = line ? `${line} ${word}` : word;
    if (ctx.measureText(t).width <= max) { line = t; continue; }
    if (line) out.push(line);
    line = word;
    if (out.length === lines) break;
  }
  if (line && out.length < lines) out.push(line);
  if (out.length === lines && ctx.measureText(out[lines - 1]).width > max) out[lines - 1] = fit(ctx, out[lines - 1], max);
  return out.slice(0, lines);
}

/**
 * social profile card
 * @param {{ id, username, displayName, avatarURL, about, level, rep, balance, friends, partner, badges, private?, theme?, accent?, ring?, bgURL?, dim? }} d
 */
exports.renderSocialCard = async (d) => {
  const { createCanvas, loadImage } = canvasLib();
  const th = exports.THEMES[d.theme] ?? exports.THEMES.cosmic;
  const accent = d.accent ? asHex(d.accent, th.accent) : th.accent;
  const light = d.accent ? mix(accent, '#ffffff', 0.55) : th.light;
  const ringColors = d.accent ? [accent, light] : th.ring;
  const SH = 360;
  const canvas = createCanvas(W, SH);
  const ctx = canvas.getContext('2d');
  const bold = `${FONT} Bold, ${FONT} Fallback Bold, sans-serif`, reg = `${FONT}, ${FONT} Fallback, sans-serif`;

  ctx.save();
  roundRect(ctx, 0, 0, W, SH, 36); ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, W, SH);
  th.bg.forEach((c, n) => bg.addColorStop(n / (th.bg.length - 1), c));
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, SH);
  let drew = false;
  if (d.bgURL) {
    try {
      const img = await loadImage(await fetchImageBuffer(d.bgURL));
      const s = Math.max(W / img.width, SH / img.height);
      ctx.drawImage(img, (W - img.width * s) / 2, (SH - img.height * s) / 2, img.width * s, img.height * s);
      ctx.fillStyle = `rgba(8, 6, 24, ${Math.min(0.9, Math.max(0.15, d.dim ?? 0.55))})`; ctx.fillRect(0, 0, W, SH);
      drew = true;
    } catch { /* theme background */ }
  }
  if (!drew) {
    const glow = ctx.createRadialGradient(W - 120, 30, 0, W - 120, 30, 300);
    glow.addColorStop(0, rgba(accent, 0.26)); glow.addColorStop(1, rgba(accent, 0));
    ctx.fillStyle = glow; ctx.fillRect(0, 0, W, SH);
    const rand = rng(d.id);
    for (let n = 0; n < 60; n++) { ctx.fillStyle = `rgba(255,255,255,${0.1 + rand() * 0.5})`; ctx.beginPath(); ctx.arc(rand() * W, rand() * SH, 0.6 + rand() * 1.5, 0, Math.PI * 2); ctx.fill(); }
  }
  const bar = ctx.createLinearGradient(0, 0, W, 0);
  bar.addColorStop(0, rgba(accent, 0)); bar.addColorStop(0.5, rgba(light, 0.9)); bar.addColorStop(1, rgba(accent, 0));
  ctx.fillStyle = bar; ctx.fillRect(0, 0, W, 4);
  ctx.restore();

  roundRect(ctx, 20, 20, W - 40, SH - 40, 26);
  ctx.fillStyle = 'rgba(8, 6, 26, 0.5)'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = rgba(accent, 0.55); ctx.stroke();
  roundRect(ctx, 28, 28, W - 56, SH - 56, 19);
  ctx.lineWidth = 1; ctx.strokeStyle = rgba(light, 0.16); ctx.stroke();

  const cx = 152, cy = 180, r = 84;
  ctx.save(); ctx.shadowColor = accent; ctx.shadowBlur = 22; ctx.lineWidth = 6; ctx.strokeStyle = accent;
  ctx.beginPath(); ctx.arc(cx, cy, r + 6, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  if ((d.ring ?? 'dots') === 'dots') {
    for (let n = 0; n < 34; n++) { const a = (n / 34) * Math.PI * 2; ctx.fillStyle = ringColors[n % ringColors.length]; ctx.beginPath(); ctx.arc(cx + Math.cos(a) * (r + 24), cy + Math.sin(a) * (r + 24), n % 2 ? 3.2 : 4.4, 0, Math.PI * 2); ctx.fill(); }
  }
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  try {
    const res = await fetch(d.avatarURL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error('avatar');
    ctx.drawImage(await loadImage(Buffer.from(await res.arrayBuffer())), cx - r, cy - r, r * 2, r * 2);
  } catch { ctx.fillStyle = rgba(accent, 0.35); ctx.fillRect(cx - r, cy - r, r * 2, r * 2); }
  ctx.restore();

  const left = 292, right = W - 56;
  ctx.textBaseline = 'alphabetic';
  ctx.font = `36px ${bold}`; ctx.fillStyle = '#fff';
  ctx.fillText(fit(ctx, clean(d.displayName, clean(d.username, 'member')), right - left - 60), left, 92);
  ctx.font = `17px ${reg}`; ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.fillText(`@${clean(d.username, 'member')}`, left, 120);
  ctx.font = `15px ${bold}`; ctx.textAlign = 'right'; ctx.fillStyle = rgba(light, 0.45); ctx.fillText('novi ♡', right, 56); ctx.textAlign = 'left';
  ctx.strokeStyle = rgba(accent, 0.6); ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(left, 140); ctx.lineTo(right, 140); ctx.stroke();
  ctx.fillStyle = accent; for (const x of [left, (left + right) / 2, right]) diamond(ctx, x, 140, 5);

  // about me
  ctx.font = `19px ${reg}`;
  const about = d.private ? 'this member keeps their profile private ♡' : clean(d.about, '');
  ctx.fillStyle = about ? '#ffffff' : 'rgba(255,255,255,0.45)';
  const lines = wrap(ctx, about || 'no about me yet — set one with /profile aboutme', right - left, 3);
  lines.forEach((l, n) => ctx.fillText(l, left, 172 + n * 26));

  // stat chips
  if (!d.private) {
    const stats = [['LEVEL', String(d.level ?? 0)], ['REP', String(d.rep ?? 0)], ['BALANCE', d.balance == null ? '—' : Number(d.balance).toLocaleString('en-US')], ['FRIENDS', String(d.friends ?? 0)]];
    const bw = 128, gap = 12;
    stats.forEach(([label, value], n) => {
      const x = left + n * (bw + gap), y = 258;
      roundRect(ctx, x, y, bw, 62, 14);
      ctx.fillStyle = 'rgba(255,255,255,0.07)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = rgba(accent, 0.35); ctx.stroke();
      ctx.font = `12px ${bold}`; ctx.letterSpacing = '2px'; ctx.fillStyle = accent; ctx.fillText(label, x + 12, y + 22); ctx.letterSpacing = '0px';
      ctx.font = `22px ${bold}`; ctx.fillStyle = '#fff'; ctx.fillText(fit(ctx, value, bw - 22), x + 12, y + 49);
    });
    ctx.font = `15px ${reg}`; ctx.fillStyle = 'rgba(255,255,255,0.62)';
    ctx.fillText(`${d.partner ? `together with ${clean(d.partner, 'someone')}   ·   ` : ''}${d.badges ?? 0} badge${d.badges === 1 ? '' : 's'}`, left, 342);
  }
  return canvas.toBuffer('image/png');
};

/** welcome / goodbye image */
exports.renderWelcomeCard = async (d) => {
  const { createCanvas, loadImage } = canvasLib();
  const th = exports.THEMES[d.theme] ?? exports.THEMES.cosmic;
  const SW = 900, SH = 300;
  const canvas = createCanvas(SW, SH);
  const ctx = canvas.getContext('2d');
  const bold = `${FONT} Bold, ${FONT} Fallback Bold, sans-serif`, reg = `${FONT}, ${FONT} Fallback, sans-serif`;
  ctx.save(); roundRect(ctx, 0, 0, SW, SH, 32); ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, SW, SH);
  th.bg.forEach((c, n) => bg.addColorStop(n / (th.bg.length - 1), c));
  ctx.fillStyle = bg; ctx.fillRect(0, 0, SW, SH);
  const glow = ctx.createRadialGradient(SW - 100, 20, 0, SW - 100, 20, 280);
  glow.addColorStop(0, rgba(th.accent, 0.28)); glow.addColorStop(1, rgba(th.accent, 0));
  ctx.fillStyle = glow; ctx.fillRect(0, 0, SW, SH);
  const rand = rng(d.id);
  for (let n = 0; n < 55; n++) { ctx.fillStyle = `rgba(255,255,255,${0.1 + rand() * 0.5})`; ctx.beginPath(); ctx.arc(rand() * SW, rand() * SH, 0.6 + rand() * 1.4, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = rgba(th.light, 0.8); sparkle(ctx, SW - 70, 60, 9); sparkle(ctx, 300, 250, 6);
  ctx.restore();
  roundRect(ctx, 18, 18, SW - 36, SH - 36, 24);
  ctx.fillStyle = 'rgba(8,6,26,0.45)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = rgba(th.accent, 0.55); ctx.stroke();

  const cx = 150, cy = 150, r = 86;
  ctx.save(); ctx.shadowColor = th.accent; ctx.shadowBlur = 22; ctx.lineWidth = 6; ctx.strokeStyle = th.accent;
  ctx.beginPath(); ctx.arc(cx, cy, r + 6, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  for (let n = 0; n < 34; n++) { const a = (n / 34) * Math.PI * 2; ctx.fillStyle = th.ring[n % th.ring.length]; ctx.beginPath(); ctx.arc(cx + Math.cos(a) * (r + 24), cy + Math.sin(a) * (r + 24), n % 2 ? 3.2 : 4.4, 0, Math.PI * 2); ctx.fill(); }
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  try {
    const res = await fetch(d.avatarURL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error('avatar');
    ctx.drawImage(await loadImage(Buffer.from(await res.arrayBuffer())), cx - r, cy - r, r * 2, r * 2);
  } catch { ctx.fillStyle = rgba(th.accent, 0.35); ctx.fillRect(cx - r, cy - r, r * 2, r * 2); }
  ctx.restore();

  const left = 290;
  ctx.font = `15px ${bold}`; ctx.letterSpacing = '4px'; ctx.fillStyle = th.accent;
  ctx.fillText(d.title ?? 'WELCOME', left, 106); ctx.letterSpacing = '0px';
  ctx.font = `44px ${bold}`; ctx.fillStyle = '#fff';
  ctx.fillText(fit(ctx, clean(d.displayName, clean(d.username, 'friend')), SW - left - 50), left, 160);
  ctx.font = `20px ${reg}`; ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.fillText(fit(ctx, clean(d.sub, ''), SW - left - 50), left, 198);
  ctx.strokeStyle = rgba(th.accent, 0.6); ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(left, 218); ctx.lineTo(SW - 50, 218); ctx.stroke();
  ctx.fillStyle = th.accent; for (const x of [left, (left + SW - 50) / 2, SW - 50]) diamond(ctx, x, 218, 5);
  ctx.font = `15px ${bold}`; ctx.textAlign = 'right'; ctx.fillStyle = rgba(th.light, 0.5); ctx.fillText('novi ♡', SW - 50, 56); ctx.textAlign = 'left';
  return canvas.toBuffer('image/png');
};
