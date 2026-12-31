/**
 * repost: turn a TikTok / X / Instagram / Reddit / YouTube-Shorts… link into a downloadable post.
 *   tiktok  -> tikwm public API
 *   twitter -> api.fxtwitter.com (free)
 *   others  -> a cobalt API you provide:  COBALT_API_URL (+ COBALT_API_KEY)
 * if nothing can fetch it, callers fall back to a Discord-friendly "fixer" link.
 */
const { fetchMediaBuffer } = require('./safefetch');

class RepostError extends Error { constructor(message, code = 'failed') { super(message); this.name = 'RepostError'; this.code = code; } }
exports.RepostError = RepostError;

const PLATFORMS = [
  { id: 'tiktok', name: 'TikTok', color: 0xfe2c55, emoji: '🎵', re: /^https?:\/\/(?:www\.|m\.|vm\.|vt\.)?tiktok\.com\//i, fixer: (u) => u.replace(/^https?:\/\/(?:www\.|m\.)?tiktok\.com/i, 'https://vxtiktok.com') },
  { id: 'instagram', name: 'Instagram', color: 0xe1306c, emoji: '📸', re: /^https?:\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:reels?|p|tv)\//i, fixer: (u) => u.replace(/^https?:\/\/(?:www\.)?instagram\.com/i, 'https://ddinstagram.com') },
  { id: 'twitter', name: 'X', color: 0x1d9bf0, emoji: '🐦', re: /^https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/[^/\s]+\/status\/\d+/i, fixer: (u) => u.replace(/^https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com/i, 'https://fxtwitter.com') },
  { id: 'reddit', name: 'Reddit', color: 0xff4500, emoji: '👽', re: /^https?:\/\/(?:www\.|old\.)?reddit\.com\/r\/[^/\s]+\/(?:comments|s)\/|^https?:\/\/redd\.it\//i, fixer: (u) => u.replace(/^https?:\/\/(?:www\.|old\.)?reddit\.com/i, 'https://rxddit.com') },
  { id: 'youtube', name: 'YouTube', color: 0xff0000, emoji: '▶️', re: /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:shorts\/|watch\?)|^https?:\/\/youtu\.be\//i, fixer: null },
  { id: 'facebook', name: 'Facebook', color: 0x1877f2, emoji: '👥', re: /^https?:\/\/(?:www\.|m\.)?facebook\.com\/(?:reel|watch|share\/[rv])|^https?:\/\/fb\.watch\//i, fixer: null },
  { id: 'threads', name: 'Threads', color: 0x999999, emoji: '🧵', re: /^https?:\/\/(?:www\.)?threads\.(?:net|com)\/@[^/\s]+\/post\//i, fixer: null },
  { id: 'pinterest', name: 'Pinterest', color: 0xe60023, emoji: '📌', re: /^https?:\/\/(?:[a-z]+\.)?pinterest\.[a-z.]+\/pin\/|^https?:\/\/pin\.it\//i, fixer: null },
];
exports.PLATFORMS = PLATFORMS;

/** find the first supported link in some text */
exports.detect = (text) => {
  const m = String(text ?? '').match(/https?:\/\/[^\s<>]+/g) ?? [];
  for (const raw of m) {
    const url = raw.replace(/[)>.,!?]+$/, '');
    const platform = PLATFORMS.find((p) => p.re.test(url));
    if (platform) return { url, platform };
  }
  return null;
};

const cache = new Map(); // url -> { at, post }
const TTL = 10 * 60_000;

async function getJson(url, init = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; NOVI-bot)', accept: 'application/json', ...(init.headers ?? {}) }, ...init }).catch(() => { throw new RepostError('could not reach the lookup service', 'network'); });
  const data = await res.json().catch(() => null);
  if (!data) throw new RepostError(`the lookup service returned an unreadable answer (${res.status})`, 'failed');
  return data;
}

// ---------- providers ----------
async function tiktok(url) {
  const r = await getJson(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`);
  if (r.code !== 0 || !r.data) throw new RepostError(r.msg || "couldn't read that TikTok", 'failed');
  const d = r.data, abs = (u) => (!u ? null : /^https?:/.test(u) ? u : `https://www.tikwm.com${u}`);
  const images = Array.isArray(d.images) ? d.images.slice(0, 4).map(abs).filter(Boolean) : [];
  return {
    title: d.title ?? '',
    author: { name: d.author?.nickname ?? d.author?.unique_id ?? 'unknown', handle: d.author?.unique_id ?? null, avatar: abs(d.author?.avatar), url: d.author?.unique_id ? `https://www.tiktok.com/@${d.author.unique_id}` : null },
    stats: { views: d.play_count, likes: d.digg_count, comments: d.comment_count, shares: d.share_count },
    video: images.length ? null : { url: abs(d.play), hd: abs(d.hdplay) },
    images, duration: d.duration, thumb: abs(d.cover),
  };
}

async function twitter(url) {
  const m = url.match(/(?:twitter|x)\.com\/([^/\s]+)\/status\/(\d+)/i);
  const r = await getJson(`https://api.fxtwitter.com/${m[1]}/status/${m[2]}`);
  const t = r.tweet;
  if (!t) throw new RepostError(r.message || "couldn't read that post", 'failed');
  const v = t.media?.videos?.[0], photos = (t.media?.photos ?? []).slice(0, 4).map((p) => p.url);
  if (!v && !photos.length) throw new RepostError('that post has no video or photo to repost', 'nomedia');
  return {
    title: t.text ?? '',
    author: { name: t.author?.name ?? t.author?.screen_name, handle: t.author?.screen_name, avatar: t.author?.avatar_url, url: t.author?.screen_name ? `https://x.com/${t.author.screen_name}` : null },
    stats: { views: t.views, likes: t.likes, comments: t.replies, shares: t.retweets },
    video: v ? { url: v.url } : null, images: v ? [] : photos, duration: v?.duration, thumb: v?.thumbnail_url,
  };
}

async function cobalt(url) {
  const base = process.env.COBALT_API_URL;
  if (!base) throw new RepostError('this platform needs a downloader — the bot owner has to set COBALT_API_URL', 'needs-provider');
  const headers = { 'content-type': 'application/json' };
  if (process.env.COBALT_API_KEY) headers.authorization = `Api-Key ${process.env.COBALT_API_KEY}`;
  const r = await getJson(base.replace(/\/$/, '') + '/', { method: 'POST', headers, body: JSON.stringify({ url, videoQuality: '720', filenameStyle: 'basic' }) });
  if (r.status === 'error') throw new RepostError(`the downloader said: ${r.error?.code ?? 'error'}`, 'failed');
  const isVideo = (name = '') => /\.(mp4|webm|mov|mkv)$/i.test(name);
  if (r.status === 'picker') {
    const items = (r.picker ?? []).slice(0, 4);
    const vid = items.find((x) => x.type === 'video');
    return { title: '', author: null, stats: {}, video: vid ? { url: vid.url } : null, images: vid ? [] : items.filter((x) => x.type === 'photo').map((x) => x.url), thumb: items[0]?.thumb };
  }
  if (!r.url) throw new RepostError('the downloader returned nothing usable', 'failed');
  return { title: '', author: null, stats: {}, video: isVideo(r.filename) || !/\.(jpe?g|png|webp|gif)$/i.test(r.filename ?? '') ? { url: r.url } : null, images: /\.(jpe?g|png|webp|gif)$/i.test(r.filename ?? '') ? [r.url] : [] };
}

/** link -> normalized post */
exports.resolve = async (detected) => {
  const { url, platform } = detected;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL) return hit.post;
  const base = platform.id === 'tiktok' ? await tiktok(url) : platform.id === 'twitter' ? await twitter(url) : await cobalt(url);
  const post = { platform, sourceUrl: url, ...base };
  cache.set(url, { at: Date.now(), post });
  if (cache.size > 100) cache.delete(cache.keys().next().value);
  return post;
};

/** download the media within the upload limit. returns [{ name, buffer }] */
exports.prepare = async (post, maxBytes) => {
  const files = [];
  if (post.video?.url || post.video?.hd) {
    const tries = [...new Set([post.video.hd, post.video.url].filter(Boolean))];
    let lastErr;
    for (const u of tries) { // best quality that still fits
      try { const { buffer, type } = await fetchMediaBuffer(u, { maxBytes }); files.push({ name: `novi-repost.${type.includes('webm') ? 'webm' : 'mp4'}`, buffer }); break; }
      catch (e) { lastErr = e; if (e.code !== 'toobig') break; }
    }
    if (!files.length) throw lastErr?.code === 'toobig' ? new RepostError('that video is too big to upload here', 'toobig') : new RepostError(lastErr?.message ?? "couldn't download the video", 'failed');
    return files;
  }
  let budget = maxBytes;
  for (const [n, u] of post.images.entries()) {
    try { const { buffer, type } = await fetchMediaBuffer(u, { maxBytes: Math.min(budget, 8_000_000) }); budget -= buffer.length; files.push({ name: `novi-repost-${n + 1}.${type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg'}`, buffer }); }
    catch { /* skip images that fail */ }
  }
  if (!files.length) throw new RepostError("couldn't download the media", 'failed');
  return files;
};

exports.fixerLink = (detected) => detected.platform.fixer?.(detected.url) ?? null;
exports.num = (n) => (n == null || Number.isNaN(Number(n)) ? null : Number(n).toLocaleString('en-US'));
