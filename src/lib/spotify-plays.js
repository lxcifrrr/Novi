/**
 * Spotify play tracking — real lifetime play counts for NOVI.
 *
 * Spotify's API exposes no lifetime play counts, so NOVI keeps its own
 * per-user counts in db.global().spotifyPlays[userId]:
 *   { total, totalSeeded, lastTrackId,
 *     tracks: { [trackId]: { n, name, seeded } },
 *     artists: { [artistIdOrName]: { n, name, seeded } } }
 *
 * Counting: every time the bot fetches a user's now-playing
 * (lib/spotify.js `nowPlaying`) and the track id differs from the last
 * track recorded for that user, that counts as one play of the track, one
 * play of its primary artist, and one play towards the user's total.
 * Repeated fetches of the same still-playing track never count twice;
 * playing A, then B, then A again counts the second A.
 *
 * Last.fm seeding: when a user has a linked Last.fm username
 * (db.global().lastfm[userId]), the first time NOVI sees a track or
 * artist it fetches the real lifetime playcount from Last.fm
 * (track.getinfo / artist.getinfo userplaycount) and uses it as that
 * entry's starting n; the user's total likewise starts from their
 * Last.fm scrobble count (user.getinfo playcount). NOVI-counted plays
 * then add on top. Seeding is fire-and-forget — it never blocks a
 * now-playing render — and fails soft: if Last.fm is unreachable or has
 * no count, NOVI's own counting stands and the seed retries on a later
 * play (throttled). Users without a Last.fm link simply count from the
 * first play NOVI sees.
 *
 * Recording never throws: a tracking failure must never break now-playing,
 * so record() swallows everything and get() always returns numbers.
 * Per user, never shared, never another user's data.
 */
const db = require('./db');
const lfm = require('./lastfm');

const store = () => (db.global().spotifyPlays ??= {});

const trackOf = (player) => player?.item ?? player?.track ?? null;

/** the user's linked Last.fm username, or null */
function lfmUsername(userId) {
  try {
    const name = db.global().lastfm?.[userId];
    return typeof name === 'string' && name ? name : null;
  } catch { return null; }
}

/* Failed seed attempts are throttled per entry so a Last.fm outage
 * doesn't turn every play into an API call. */
const seedAttempts = new Map(); // `${userId}:${kind}:${key}` -> last attempt ms
const SEED_RETRY_MS = 5 * 60_000;
const seedDue = (key) => {
  const at = seedAttempts.get(key);
  return !at || Date.now() - at > SEED_RETRY_MS;
};

/** real Last.fm playcount for a total/track/artist; number or null. Never throws. */
async function fetchCount(kind, username, artistName, trackName) {
  try {
    if (kind === 'total') {
      const d = await lfm.call('user.getinfo', { user: username });
      const n = Number(d?.user?.playcount);
      return Number.isFinite(n) ? n : null;
    }
    if (kind === 'track') {
      const d = await lfm.call('track.getinfo', { artist: artistName, track: trackName, username, autocorrect: 1 });
      const n = Number(d?.track?.userplaycount);
      return Number.isFinite(n) ? n : null;
    }
    const d = await lfm.call('artist.getinfo', { artist: artistName, username, autocorrect: 1 });
    const n = Number(d?.artist?.stats?.userplaycount);
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

/** seed one track/artist entry from Last.fm (fire-and-forget, fail-soft) */
function seedEntry(userId, kind, key, entry, artistName, trackName) {
  const username = lfmUsername(userId);
  if (!username || !entry || entry.seeded) return;
  if (!artistName || (kind === 'track' && !trackName)) return;
  const attemptKey = `${userId}:${kind}:${key}`;
  if (!seedDue(attemptKey)) return;
  seedAttempts.set(attemptKey, Date.now());
  fetchCount(kind, username, artistName, trackName).then((n) => {
    if (n === null) return; // Last.fm unreachable — retry on a later play
    try {
      const rec = store()[userId];
      const e = kind === 'track' ? rec?.tracks?.[key] : rec?.artists?.[key];
      if (!e || e.seeded) return;
      // the first observed play is covered by the Last.fm count; plays
      // NOVI counted after it ride on top
      if (n > 0) e.n = n + Math.max(0, (e.n ?? 1) - 1);
      e.seeded = true;
      db.save();
    } catch { /* tracking must never break now-playing */ }
  }).catch(() => {});
}

/** seed the user's total from their Last.fm scrobble count (fire-and-forget) */
function seedTotal(userId) {
  const username = lfmUsername(userId);
  const rec = store()[userId];
  if (!username || !rec || rec.totalSeeded) return;
  const attemptKey = `${userId}:total`;
  if (!seedDue(attemptKey)) return;
  seedAttempts.set(attemptKey, Date.now());
  fetchCount('total', username).then((n) => {
    if (n === null) return;
    try {
      const r = store()[userId];
      if (!r || r.totalSeeded) return;
      if (n > 0) r.total = n + Math.max(0, (r.total ?? 1) - 1);
      r.totalSeeded = true;
      db.save();
    } catch { /* tracking must never break now-playing */ }
  }).catch(() => {});
}

/** record one play for a user from a raw /me/player response.
 *  Returns true when a play was counted, false otherwise. Never throws. */
function record(userId, player) {
  try {
    if (!userId) return false;
    const t = trackOf(player);
    const trackId = t?.id;
    if (!trackId) return false; // local files / ads have no id — nothing to count
    const rec = (store()[userId] ??= { total: 0, lastTrackId: null, tracks: {}, artists: {} });
    if (rec.lastTrackId === trackId) return false; // same track still playing
    rec.lastTrackId = trackId;
    const tr = (rec.tracks[trackId] ??= { n: 0, name: '' });
    tr.n += 1;
    if (t.name) tr.name = t.name;
    const artist = t.artists?.[0];
    const artistKey = artist?.id ?? artist?.name ?? null;
    let ar = null;
    if (artistKey) {
      ar = (rec.artists[artistKey] ??= { n: 0, name: '' });
      ar.n += 1;
      if (artist.name) ar.name = artist.name;
    }
    rec.total = (rec.total ?? 0) + 1;
    db.save();
    // real lifetime counts from Last.fm when the user has linked it
    seedEntry(userId, 'track', trackId, tr, artist?.name ?? '', t.name ?? tr.name ?? '');
    if (ar) seedEntry(userId, 'artist', artistKey, ar, artist?.name ?? ar.name ?? '');
    seedTotal(userId);
    return true;
  } catch { return false; }
}

/** { track, artist, total } play counts for a user. Never throws, never
 *  another user's data. Missing data is 0, never blank. */
function get(userId, trackId, artistId) {
  try {
    const rec = userId ? store()[userId] : null;
    if (!rec) return { track: 0, artist: 0, total: 0 };
    return {
      track: trackId ? (rec.tracks?.[trackId]?.n ?? 0) : 0,
      artist: artistId ? (rec.artists?.[artistId]?.n ?? 0) : 0,
      total: rec.total ?? 0,
    };
  } catch { return { track: 0, artist: 0, total: 0 }; }
}

module.exports = { record, get, trackOf };
