/**
 * Lucide icons for NOVI's menus.
 * Discord dropdowns can't show images from a website — only emojis — so each icon is drawn to a PNG and uploaded as an
 * *application emoji* (owned by the bot, usable in every server). `/dev icons sync` does it; ids are remembered in data/icons.json.
 * icons come from the official `lucide-static` npm package (ISC license, https://lucide.dev).
 * One style, one colour: every icon is drawn in NOVI's violet theme colour (theme.colors.main, #9b7bff) so the
 * menus match the bot's avatar and embeds, whichever menu they are in.
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../../data/icons.json');
let SVG_DIR = path.join(__dirname, '../../node_modules/lucide-static/icons');
exports.setDir = (d) => { SVG_DIR = d; };

// every icon is drawn in the one theme violet — no per-menu / per-category colours
const THEME_VIOLET = '#9b7bff';
const COLORS = { public: THEME_VIOLET, staff: THEME_VIOLET, dev: THEME_VIOLET, hop: THEME_VIOLET };

// "<menu>.<section>" -> Lucide icon names to try in order (names get renamed between releases, so there are fallbacks)
const ICONS = {
  'public.economy': ['gem', 'coins'],
  'public.entertainment': ['gamepad-2', 'gamepad'],
  'public.music': ['headphones', 'music'],
  'public.community': ['users', 'users-round'],
  'public.utilities': ['wrench', 'settings-2'],
  'public.ai': ['bot', 'sparkles'],
  'public.schedule': ['calendar-clock', 'alarm-clock', 'clock'],
  'public.social': ['heart', 'heart-handshake'],
  'public.creator': ['palette', 'brush'],
  'public.achievements': ['trophy', 'medal'],
  'public.insights': ['chart-column', 'bar-chart-3', 'chart-no-axes-column', 'chart-bar'],
  'public.customization': ['settings', 'sliders-horizontal'],
  'staff.mod': ['shield', 'gavel'],
  'staff.setup': ['settings', 'cog'],
  'staff.automod': ['shield-alert', 'bot'],
  'staff.embeds': ['layout-template', 'panels-top-left'],
  'staff.tickets': ['ticket', 'ticket-check'],
  'staff.giveaways': ['gift', 'party-popper'],
  'staff.suggestions': ['lightbulb', 'message-square-plus'],
  'staff.customcmds': ['terminal', 'square-terminal'],
  'staff.console': ['layout-dashboard', 'gauge'],
  'dev.tools': ['wrench', 'settings-2'],
  'dev.errors': ['triangle-alert', 'alert-triangle', 'siren'],
  'hop.public': ['sparkles'],
  'hop.staff': ['shield-check', 'shield'],
  'hop.dev': ['flask-conical', 'flask-round', 'terminal'],
  // userinfo card customisation (/uicustom) — themes, rings, accents, actions
  'ui.theme.cosmic': ['sparkles', 'moon-star'],
  'ui.theme.sakura': ['flower-2', 'flower'],
  'ui.theme.midnight': ['waves', 'moon'],
  'ui.theme.aurora': ['leaf', 'wind'],
  'ui.theme.sunset': ['sunset', 'sun'],
  'ui.theme.mono': ['circle', 'contrast'],
  'ui.theme.rose': ['rose', 'flower'],
  'ui.theme.lavender': ['flower', 'flower-2'],
  'ui.theme.forest': ['trees', 'tree-pine'],
  'ui.theme.candy': ['candy', 'lollipop'],
  'ui.theme.ember': ['flame', 'flame-kindling'],
  'ui.theme.frost': ['snowflake'],
  'ui.ring.dots': ['sparkles'],
  'ui.ring.glow': ['sun', 'zap'],
  'ui.ring.none': ['circle'],
  'ui.ring.double': ['copy', 'layers'],
  'ui.ring.dashed': ['circle-dashed', 'loader'],
  'ui.ring.orbit': ['orbit'],
  'ui.ring.sparkle': ['sparkle', 'sparkles'],
  'ui.accent.theme': ['palette', 'paintbrush'],
  'ui.accent.violet': ['gem', 'droplet'],
  'ui.accent.pink': ['heart', 'flower'],
  'ui.accent.sky': ['cloud', 'droplet'],
  'ui.accent.mint': ['leaf', 'sprout'],
  'ui.accent.gold': ['crown', 'star'],
  'ui.accent.red': ['flame', 'heart'],
  'ui.accent.white': ['moon', 'circle'],
  'ui.action.bg': ['image', 'image-plus'],
  'ui.action.nobg': ['eraser', 'image-off'],
  'ui.action.accent': ['pipette', 'paintbrush'],
  'ui.action.reset': ['rotate-ccw', 'refresh-ccw'],
  // spotify remote panel buttons (-remote)
  'remote.prev': ['skip-back'],
  'remote.play': ['play'],
  'remote.pause': ['pause'],
  'remote.next': ['skip-forward'],
  'remote.like': ['heart'],
  'remote.refresh': ['refresh-cw', 'rotate-cw'],
};
exports.ICONS = ICONS;

// file-based icons (not Lucide): animated or bespoke images uploaded as-is,
// e.g. the pulsing playhead dot for the Spotify progress bar
const FILE_ICONS = { 'remote.playhead': 'assets/playhead.gif' };
exports.FILE_ICONS = FILE_ICONS;
exports.emojiName = (key) => `nv_${key.replace(/[^a-z0-9]+/gi, '_')}`.slice(0, 32);

// ---------- remembered ids ----------
let map = null;
function load() {
  if (map) return map;
  try { map = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { map = {}; }
  return map;
}
function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(map ?? {}));
}

/** select-menu emoji for a key, or the unicode fallback until icons are synced */
exports.emoji = (key, fallback) => {
  const e = load()[key];
  return e?.id ? { id: e.id, name: e.name } : fallback;
};
/** inline text form of the icon (`<:nv_public_economy:123…>`, `<a:…>` when animated) for use in embed/menu text,
 *  or the unicode fallback until icons are synced — so titles use the same Lucide icon as the dropdown */
exports.tag = (key, fallback) => {
  const e = load()[key];
  if (!e?.id) return fallback;
  return e.animated ? `<a:${e.name}:${e.id}>` : `<:${e.name}:${e.id}>`;
};
exports.count = () => Object.keys(load()).length;
exports.keys = () => Object.keys(load());

/** best-effort: learn ids of already-uploaded nv_* application emojis (so a lost data file doesn't matter) */
exports.loadFromApplication = async (client) => {
  try {
    const all = await client.application.emojis.fetch();
    const byName = new Map([...all.values()].map((e) => [e.name, e]));
    load();
    for (const key of [...Object.keys(ICONS), ...Object.keys(FILE_ICONS)]) {
      const e = byName.get(exports.emojiName(key));
      if (e) map[key] = { id: e.id, name: e.name, ...(e.animated ? { animated: true } : {}) };
    }
    save();
  } catch { /* old discord.js or no access: unicode fallbacks stay */ }
};

// ---------- svg -> png (draws Lucide's shapes with Path2D, no svg loader needed) ----------
const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));
const nums = (s) => String(s ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number);

exports.shapes = (svg) => {
  const root = attrs((svg.match(/<svg\b([^>]*)>/) ?? [, ''])[1]);
  const out = [];
  for (const m of svg.matchAll(/<(path|circle|ellipse|rect|line|polyline|polygon)\b([^>]*?)\/?>/g)) out.push({ tag: m[1], a: attrs(m[2]) });
  return { strokeWidth: Number(root['stroke-width'] ?? 2), shapes: out };
};

function toPath(Path2D, { tag, a }) {
  const n = (k, d = 0) => Number(a[k] ?? d);
  if (tag === 'path') return new Path2D(a.d);
  const p = new Path2D();
  if (tag === 'circle') p.arc(n('cx'), n('cy'), n('r'), 0, Math.PI * 2);
  else if (tag === 'ellipse') p.ellipse(n('cx'), n('cy'), n('rx'), n('ry'), 0, 0, Math.PI * 2);
  else if (tag === 'line') { p.moveTo(n('x1'), n('y1')); p.lineTo(n('x2'), n('y2')); }
  else if (tag === 'polyline' || tag === 'polygon') {
    const v = nums(a.points);
    for (let i = 0; i + 1 < v.length; i += 2) (i === 0 ? p.moveTo(v[i], v[i + 1]) : p.lineTo(v[i], v[i + 1]));
    if (tag === 'polygon') p.closePath();
  } else if (tag === 'rect') {
    const x = n('x'), y = n('y'), w = n('width'), h = n('height'), r = Math.min(n('rx', n('ry')), w / 2, h / 2);
    if (!r) p.rect(x, y, w, h);
    else { p.moveTo(x + r, y); p.arcTo(x + w, y, x + w, y + h, r); p.arcTo(x + w, y + h, x, y + h, r); p.arcTo(x, y + h, x, y, r); p.arcTo(x, y, x + w, y, r); p.closePath(); }
  }
  return p;
}

/** @param lib { createCanvas, Path2D } from @napi-rs/canvas (injectable for tests) */
exports.render = (svg, color, lib = require('@napi-rs/canvas'), size = 128) => {
  const { strokeWidth, shapes } = exports.shapes(svg);
  if (!shapes.length) throw new Error('that svg has no shapes i can draw');
  const canvas = lib.createCanvas(size, size), ctx = canvas.getContext('2d');
  const pad = size * 0.09, scale = (size - pad * 2) / 24;
  ctx.translate(pad, pad); ctx.scale(scale, scale);
  ctx.lineWidth = strokeWidth; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = color; ctx.fillStyle = color;
  for (const s of shapes) {
    const p = toPath(lib.Path2D, s);
    if (s.a.fill && s.a.fill !== 'none') ctx.fill(p);
    if (s.a.stroke !== 'none') ctx.stroke(p);
  }
  return canvas.toBuffer('image/png');
};

/** find the first candidate name that exists in lucide-static */
exports.findSvg = (candidates) => {
  for (const name of candidates) {
    const file = path.join(SVG_DIR, `${name}.svg`);
    if (fs.existsSync(file)) return { name, svg: fs.readFileSync(file, 'utf8') };
  }
  return null;
};

/** draw every icon and upload it as an application emoji. returns { done, missing, failed } */
exports.sync = async (client, { lib } = {}) => {
  if (!fs.existsSync(SVG_DIR)) throw new Error('the lucide icons are not installed — run `npm install` (package: lucide-static)');
  const existing = await client.application.emojis.fetch();
  load();
  const res = { done: [], missing: [], failed: [] };
  for (const [key, candidates] of Object.entries(ICONS)) {
    const found = exports.findSvg(candidates);
    if (!found) { res.missing.push(`${key} (${candidates[0]})`); continue; }
    try {
      const png = exports.render(found.svg, COLORS[key.split('.')[0]] ?? COLORS.hop, lib);
      const name = exports.emojiName(key);
      const old = [...existing.values()].find((e) => e.name === name);
      if (old) await client.application.emojis.delete(old).catch(() => {});
      const made = await client.application.emojis.create({ attachment: png, name });
      map[key] = { id: made.id, name: made.name };
      res.done.push(`${key} → ${found.name}`);
      await new Promise((r) => setTimeout(r, 350)); // be gentle with discord's emoji rate limit
    } catch (e) { res.failed.push(`${key}: ${String(e.message).slice(0, 60)}`); }
  }
  for (const [key, rel] of Object.entries(FILE_ICONS)) {
    const file = path.join(__dirname, '../../', rel);
    if (!fs.existsSync(file)) { res.missing.push(`${key} (${rel})`); continue; }
    try {
      const buf = fs.readFileSync(file);
      const name = exports.emojiName(key);
      const old = [...existing.values()].find((e) => e.name === name);
      if (old) await client.application.emojis.delete(old).catch(() => {});
      const made = await client.application.emojis.create({ attachment: buf, name });
      map[key] = { id: made.id, name: made.name, ...(made.animated ? { animated: true } : {}) };
      res.done.push(`${key} → file`);
      await new Promise((r) => setTimeout(r, 350));
    } catch (e) { res.failed.push(`${key}: ${String(e.message).slice(0, 60)}`); }
  }
  save();
  return res;
};

/** remove every nv_* application emoji and forget them */
exports.clear = async (client) => {
  const existing = await client.application.emojis.fetch();
  let n = 0;
  for (const e of existing.values()) if (e.name.startsWith('nv_')) { await client.application.emojis.delete(e).then(() => n++).catch(() => {}); }
  map = {}; save();
  return n;
};
