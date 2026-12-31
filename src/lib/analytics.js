/** Server analytics charts — rendered images + history backfill + live voice sessions.
 * Data lives in lib/insights.js (counts only, never message content). Charts are
 * OFF by default per guild (`insights.analytics.enabled`); `n!analytics enable`
 * turns them on and backfills recent message history so the first charts aren't empty.
 * Backfill only ever writes days that have NO stored record yet, so re-running it
 * can never duplicate a live-tracked day.
 */
const { ChannelType } = require('discord.js');
const { canvasLib, FONT } = require('./rankcard');
const { dayKey } = require('./core');
const db = require('./db');
const insights = require('./insights');
const { isModuleOn } = require('./modules');

const VIOLET = '#9b7bff', LIGHT = '#d8ccff';
const VIEW_META = {
  messages: { label: 'messages', color: '#9b7bff', light: '#c4b5fd', unit: '' },
  reactions: { label: 'reactions', color: '#f472b6', light: '#fbcfe8', unit: '' },
  voice: { label: 'voice minutes', color: '#34d399', light: '#a7f3d0', unit: ' min' },
  joins: { label: 'joins / leaves', color: '#34d399', light: '#fb7185', unit: '' },
};
exports.VIEWS = Object.keys(VIEW_META);
exports.VIEW_META = VIEW_META;

const num = (n) => Number(n).toLocaleString('en-US');
const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}k` : String(n));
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
const fit = (ctx, text, max) => {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
};

/** series for one view over range() days. userId set -> per-member chart (joins is server-only). */
exports.seriesFor = (view, days, userId) => {
  const pick = (d) => {
    if (view === 'messages') return userId ? (d.u?.[userId] ?? 0) : d.m;
    if (view === 'reactions') return userId ? (d.ru?.[userId] ?? 0) : (d.r ?? 0);
    if (view === 'voice') return userId ? (d.vm?.[userId] ?? 0) : (d.v ?? 0);
    return 0; // joins handled below
  };
  if (view === 'joins') {
    const joins = days.map((d) => d.j), leaves = days.map((d) => d.l);
    return { values: joins, values2: leaves, total: joins.reduce((a, b) => a + b, 0), total2: leaves.reduce((a, b) => a + b, 0) };
  }
  const values = days.map(pick);
  return { values, total: values.reduce((a, b) => a + b, 0) };
};

/**
 * Render a daily bar chart as PNG.
 * @param {{ title: string, subtitle: string, view: string, days: Array, userId?: string|null, note?: string }} o
 */
exports.renderAnalyticsChart = async ({ title, subtitle, view, days, userId = null, note = 'counts only, never message content' }) => {
  const { createCanvas } = canvasLib();
  const meta = VIEW_META[view] ?? VIEW_META.messages;
  // canvas fonts lack '・' (U+30FB) — it renders as tofu; use '·' (U+00B7) here
  const dot = (s) => String(s ?? '').replaceAll('・', '·');
  title = dot(title); subtitle = dot(subtitle); note = dot(note);
  const { values, values2, total, total2 } = exports.seriesFor(view, days, userId);
  const W = 1000, H = 560;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const bold = `${FONT} Bold, ${FONT} Fallback Bold, sans-serif`;
  const reg = `${FONT}, ${FONT} Fallback, sans-serif`;

  // ----- background -----
  ctx.save();
  roundRect(ctx, 0, 0, W, H, 28);
  ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#100b26'); bg.addColorStop(0.55, '#21184f'); bg.addColorStop(1, '#2a1f66');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W - 120, 20, 0, W - 120, 20, 320);
  glow.addColorStop(0, rgba(meta.color, 0.25)); glow.addColorStop(1, rgba(meta.color, 0));
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  let seed = 2166136261;
  for (const c of title) { seed ^= c.charCodeAt(0); seed = Math.imul(seed, 16777619); }
  const rnd = () => { seed += 0x6d2b79f5; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let n = 0; n < 60; n++) {
    ctx.fillStyle = `rgba(255,255,255,${0.08 + rnd() * 0.4})`;
    ctx.beginPath(); ctx.arc(rnd() * W, rnd() * H, 0.6 + rnd() * 1.4, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();

  // ----- glass panel -----
  roundRect(ctx, 22, 22, W - 44, H - 44, 22);
  ctx.fillStyle = 'rgba(8, 6, 26, 0.45)'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = rgba(VIOLET, 0.5); ctx.stroke();

  // ----- header -----
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  ctx.font = `30px ${bold}`; ctx.fillStyle = '#ffffff';
  ctx.fillText(fit(ctx, title, 640), 52, 84);
  ctx.font = `17px ${reg}`; ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.fillText(fit(ctx, subtitle, 640), 52, 112);
  ctx.font = `15px ${bold}`; ctx.textAlign = 'right'; ctx.fillStyle = rgba(LIGHT, 0.55);
  ctx.fillText('novi ♡', W - 52, 60); ctx.textAlign = 'left';
  // total pill (top right)
  const totalLabel = view === 'joins'
    ? `+${num(total)} / −${num(total2 ?? 0)}`
    : `${num(total)}${meta.unit}`;
  ctx.font = `26px ${bold}`;
  const tw = ctx.measureText(totalLabel).width;
  roundRect(ctx, W - 52 - tw - 48, 66, tw + 48, 44, 22);
  ctx.fillStyle = rgba(meta.color, 0.22); ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = rgba(meta.color, 0.6); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fillText(totalLabel, W - 52 - tw - 24, 97);

  // ----- chart area -----
  const x0 = 76, y0 = 150, pw = W - x0 - 52, ph = 300, base = y0 + ph;
  const n = days.length;
  const maxV = Math.max(1, ...values, ...(values2 ?? []));
  const niceMax = maxV <= 4 ? 4 : Math.ceil((maxV * 11) / 10); // integer math — 1.1 floats (198.000…3) up to 199
  // gridlines + y labels
  ctx.font = `14px ${reg}`;
  for (let gLine = 0; gLine <= 4; gLine++) {
    const v = (niceMax / 4) * gLine, y = base - (ph * v) / niceMax;
    ctx.strokeStyle = gLine === 0 ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + pw, y); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.textAlign = 'right';
    ctx.fillText(fmt(Math.round(v)), x0 - 12, y + 5);
    ctx.textAlign = 'left';
  }
  const allZero = values.every((v) => v === 0) && (values2 ?? []).every((v) => v === 0);
  if (allZero) {
    ctx.font = `20px ${reg}`; ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.textAlign = 'center';
    ctx.fillText('nothing here yet — check back once there is activity to count ♡', x0 + pw / 2, y0 + ph / 2);
    ctx.textAlign = 'left';
  } else {
    const slot = pw / n;
    const barW = view === 'joins' ? Math.max(4, Math.min(26, slot * 0.32)) : Math.max(6, Math.min(44, slot * 0.62));
    const showValues = n <= 14;
    const maxIdx = values.indexOf(Math.max(...values));
    days.forEach((d, k) => {
      const cx = x0 + slot * k + slot / 2;
      const drawBar = (v, color, light, off) => {
        if (!v) return;
        const h = Math.max(3, (ph * v) / niceMax);
        const g = ctx.createLinearGradient(0, base - h, 0, base);
        g.addColorStop(0, light); g.addColorStop(1, color);
        ctx.fillStyle = g;
        roundRect(ctx, cx + off - barW / 2, base - h, barW, h, Math.min(5, barW / 2));
        ctx.fill();
      };
      if (view === 'joins') {
        drawBar(values[k], '#34d399', '#a7f3d0', -barW / 2 - 2);
        drawBar(values2[k], '#fb7185', '#fda4af', barW / 2 + 2);
      } else {
        drawBar(values[k], meta.color, meta.light, 0);
      }
      if (view === 'joins') {
        // label each bar of the pair (joins left, leaves right)
        ctx.font = `12px ${bold}`; ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.textAlign = 'center';
        if (showValues && values[k] > 0) ctx.fillText(fmt(values[k]), cx - barW / 2 - 2, base - Math.max(3, (ph * values[k]) / niceMax) - 8);
        if (showValues && (values2[k] ?? 0) > 0) ctx.fillText(fmt(values2[k]), cx + barW / 2 + 2, base - Math.max(3, (ph * values2[k]) / niceMax) - 8);
        ctx.textAlign = 'left';
      } else if (showValues && values[k] > 0) {
        ctx.font = `13px ${bold}`; ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.textAlign = 'center';
        ctx.fillText(fmt(values[k]), cx, base - Math.max(3, (ph * values[k]) / niceMax) - 8);
        ctx.textAlign = 'left';
      } else if (!showValues && k === maxIdx && values[k] > 0) {
        ctx.font = `13px ${bold}`; ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.textAlign = 'center';
        ctx.fillText(fmt(values[k]), cx, base - Math.max(3, (ph * values[k]) / niceMax) - 8);
        ctx.textAlign = 'left';
      }
      // x labels (MM-DD), thinned when crowded
      const step = Math.ceil(n / 10);
      if (k % step === 0 || k === n - 1) {
        ctx.font = `13px ${reg}`; ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.textAlign = 'center';
        ctx.fillText(d.key.slice(5), cx, base + 24);
        ctx.textAlign = 'left';
      }
    });
  }
  // legend for joins — top-right of the chart area (footer sits below the bars)
  if (view === 'joins') {
    ctx.font = `14px ${reg}`;
    const items = [['#34d399', 'joins'], ['#fb7185', 'leaves']];
    const widths = items.map(([, label]) => 16 + ctx.measureText(label).width + 28);
    let lx = x0 + pw - widths.reduce((a, b) => a + b, 0);
    const ly = y0 + 18;
    for (let n = 0; n < items.length; n++) {
      const [c, label] = items[n];
      ctx.fillStyle = c; ctx.beginPath(); ctx.arc(lx + 6, ly - 4, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fillText(label, lx + 16, ly);
      lx += widths[n];
    }
  }
  // ----- footer -----
  ctx.font = `15px ${reg}`; ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.fillText(fit(ctx, `${meta.label} ・ last ${n} days ・ ${note}`, W - 104), 52, H - 48);

  return canvas.toBuffer('image/png');
};

// ---------- history backfill ----------
// Only days with NO stored record are touched, so a re-run can never duplicate
// live-tracked days. Messages created after `cutoff` (i.e. during the backfill)
// are skipped — the live tracker counts those itself.
const PER_CHANNEL = 300, TOTAL_CAP = 15000;

exports.backfillHistory = async (guild, days = 14) => {
  const ins = db.guild(guild.id).insights;
  const cutoff = Date.now();
  const startMs = cutoff - (days - 1) * 864e5;
  const startKey = dayKey(startMs);
  const missing = new Set();
  for (let k = 0; k < days; k++) {
    const key = dayKey(cutoff - k * 864e5);
    if (!ins.days[key]) missing.add(key);
  }
  const res = { daysMissing: missing.size, daysFilled: 0, messages: 0, reactions: 0, joins: 0, channels: 0 };
  if (!missing.size) return res;
  const rangeStartMs = new Date(`${startKey}T00:00:00.000Z`).getTime();

  const me = guild.members?.me;
  let total = 0;
  const channels = [...(guild.channels?.cache?.values() ?? [])].filter((c) =>
    (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement)
    && !c.isThread?.());
  for (const ch of channels) {
    if (total >= TOTAL_CAP) break;
    try {
      const perms = ch.permissionsFor?.(me);
      if (perms && !perms.has?.(['ViewChannel', 'ReadMessageHistory'])) continue;
    } catch { /* mock / odd channel — try the fetch anyway */ }
    let before = null, got = 0;
    try {
      for (;;) {
        if (got >= PER_CHANNEL || total >= TOTAL_CAP) break;
        const batch = await ch.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        if (!batch.size) break;
        let oldest = Infinity;
        for (const msg of batch.values()) {
          if (msg.createdTimestamp < oldest) oldest = msg.createdTimestamp;
          if (msg.createdTimestamp < rangeStartMs || msg.createdTimestamp >= cutoff) continue;
          if (msg.author?.bot || msg.webhookId) continue;
          const key = dayKey(msg.createdTimestamp);
          if (!missing.has(key)) continue;
          const d = (ins.days[key] ??= { m: 0, j: 0, l: 0, r: 0, v: 0, h: Array(24).fill(0), c: {}, u: {}, ru: {}, vm: {} });
          d.m++; d.h[new Date(msg.createdTimestamp).getUTCHours()]++;
          d.c[ch.id] = (d.c[ch.id] ?? 0) + 1;
          if (msg.author?.id) d.u[msg.author.id] = (d.u[msg.author.id] ?? 0) + 1;
          // reactions: counts only — who reacted isn't recoverable from history
          for (const r of msg.reactions?.cache?.values() ?? []) {
            const c = r.count ?? 0;
            if (c > 0) { d.r = (d.r ?? 0) + c; res.reactions += c; }
          }
          res.messages++; got++; total++;
        }
        before = [...batch.keys()].pop();
        if (oldest < rangeStartMs || batch.size < 100) break;
      }
    } catch { /* unreadable channel — skip it */ }
    res.channels++;
    db.save();
  }

  // joins, approximated from current members only (members who left are gone
  // from the list, so this is a lower bound — only for days with no live data).
  try {
    if (typeof guild.members?.fetch === 'function') await guild.members.fetch().catch(() => null);
    for (const m of guild.members?.cache?.values() ?? []) {
      if (m.user?.bot || !m.joinedTimestamp) continue;
      const key = dayKey(m.joinedTimestamp);
      if (!missing.has(key)) continue;
      const d = (ins.days[key] ??= { m: 0, j: 0, l: 0, r: 0, v: 0, h: Array(24).fill(0), c: {}, u: {}, ru: {}, vm: {} });
      d.j++; res.joins++;
    }
  } catch { /* member list unavailable — joins stay live-only */ }

  for (const key of missing) {
    const d = ins.days[key];
    if (d && (d.m > 0 || d.r > 0 || d.j > 0)) res.daysFilled++;
  }
  db.save();
  return res;
};

// ---------- live voice sessions ----------
// In-memory only: join time -> minutes credited on leave (whole minutes, like
// voice levels). Seeded on ready so a restart doesn't lose people already in vc.
const sessions = new Map(); // `${guildId}:${userId}` -> joinedAt ms
const MAX_SESSION_MIN = 12 * 60;

exports.voiceJoin = (gid, uid, now = Date.now()) => { sessions.set(`${gid}:${uid}`, now); };
exports.voiceLeave = (gid, uid, now = Date.now()) => {
  const key = `${gid}:${uid}`, start = sessions.get(key);
  sessions.delete(key);
  if (start == null) return 0;
  const mins = Math.min(MAX_SESSION_MIN, Math.floor((now - start) / 60000));
  return mins > 0 ? insights.voiceMinutes(gid, uid, mins) : 0;
};
exports.seedVoiceSessions = (client) => {
  const now = Date.now();
  for (const guild of client.guilds?.cache?.values() ?? []) {
    if (!isModuleOn(guild.id, 'insights') || !insights.analyticsOn(guild.id)) continue;
    for (const vs of guild.voiceStates?.cache?.values() ?? []) {
      if (vs.channelId && vs.member && !vs.member.user?.bot) sessions.set(`${guild.id}:${vs.member.id}`, now);
    }
  }
};
exports._sessions = sessions; // tests only
