/** tiny Last.fm client (+ iTunes lookup for album covers, since Last.fm art is often missing) */
const BASE = 'https://ws.audioscrobbler.com/2.0/';
const PLACEHOLDER = '2a96cbd8b46e442fc41c2b86b821562f';

class LastfmError extends Error {
  constructor(message, code) { super(message); this.name = 'LastfmError'; this.code = code; }
}

const cache = new Map(); // short-lived GET cache keeps us friendly to the API
const TTL = 45_000;

async function call(method, params = {}) {
  const key = process.env.LASTFM_API_KEY;
  if (!key) throw new LastfmError('LASTFM_API_KEY is not set', 'nokey');
  const url = new URL(BASE);
  url.search = new URLSearchParams({ method, api_key: key, format: 'json', ...params }).toString();
  const k = url.toString();
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < TTL) return hit.data;

  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const data = await res.json().catch(() => ({}));
  if (data.error) throw new LastfmError(data.message ?? 'last.fm error', data.error);
  if (!res.ok) throw new LastfmError(`last.fm returned ${res.status}`, res.status);
  cache.set(k, { at: Date.now(), data });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return data;
}

/** pick the biggest real image from a last.fm image array */
const image = (arr = []) => {
  const url = [...arr].reverse().map((x) => x['#text']).find((u) => u && !u.includes(PLACEHOLDER));
  return url ?? null;
};

const itunes = new Map();
/** album art via iTunes search (no key needed). returns a url or null */
async function cover(artist, album) {
  const k = `${artist}|${album}`.toLowerCase();
  if (itunes.has(k)) return itunes.get(k);
  let url = null;
  try {
    const q = new URLSearchParams({ term: `${artist} ${album}`, entity: 'album', limit: '1' });
    const res = await fetch(`https://itunes.apple.com/search?${q}`, { signal: AbortSignal.timeout(5000) });
    const art = (await res.json()).results?.[0]?.artworkUrl100;
    if (art) url = art.replace('100x100', '600x600');
  } catch { /* no cover, that's fine */ }
  itunes.set(k, url);
  if (itunes.size > 800) itunes.delete(itunes.keys().next().value);
  return url;
}

/** run async tasks with a small concurrency limit */
async function pool(items, size, fn) {
  const out = new Array(items.length);
  let n = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (n < items.length) { const at = n++; out[at] = await fn(items[at], at).catch(() => null); }
  }));
  return out;
}

const PERIODS = {
  weekly: { api: '7day', label: 'last 7 days', days: 7 },
  monthly: { api: '1month', label: 'last 30 days', days: 30 },
  quarterly: { api: '3month', label: 'last 90 days', days: 90 },
  half: { api: '6month', label: 'last 6 months', days: 180 },
  yearly: { api: '12month', label: 'last year', days: 365 },
  alltime: { api: 'overall', label: 'all time', days: null },
};

const num = (n) => Number(n ?? 0).toLocaleString('en-US');

module.exports = { call, image, cover, pool, PERIODS, num, LastfmError, PLACEHOLDER };
