/** Spotify Web API client + per-user OAuth token store (NOVI Spotify remote)
 * Tokens live in db.global().spotify[userId] as { access_token, refresh_token, expires_at (epoch ms), scope }.
 * Never log tokens. The Spotify app credentials may not exist yet — everything degrades
 * gracefully via SpotifyError kind 'not_configured' until SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET are set. */
const db = require('./db');
const plays = require('./spotify-plays');

const ACCOUNTS_BASE = 'https://accounts.spotify.com';
const API_BASE = 'https://api.spotify.com/v1';

// REPLACE THIS with the exact published URL of the NOVI Spotify redirect page once
// that page is published. It is a public URL (not a secret), but it must match the
// redirect URI registered in the Spotify app settings exactly, or Spotify will
// reject the OAuth exchange.
const REDIRECT_URI = 'https://muse.ai/s/novi-spotify-link-xcu6xxxtmxe0xuxuw/Y8s2L4t699DiTJuZMhiQZphbULevu9RHeizo2rUnmAc';

const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-library-modify',
];

const KINDS = new Set(['not_configured', 'not_linked', 'auth', 'premium', 'no_device', 'nothing_playing', 'api']);

class SpotifyError extends Error {
  // new SpotifyError(kind) | new SpotifyError(kind, message) | new SpotifyError(message, kind)
  constructor(a, b) {
    let kind = 'api';
    let message = 'Spotify error';
    if (KINDS.has(a)) { kind = a; message = b ?? a; }
    else if (typeof a === 'string') { message = a; if (b && KINDS.has(b)) kind = b; }
    super(message);
    this.name = 'SpotifyError';
    this.kind = kind;
  }
}

/** true only if both Spotify app credentials are set */
function configured() {
  return Boolean(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);
}

function requireConfigured() {
  if (!configured()) throw new SpotifyError('not_configured', 'Spotify is not configured yet (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET missing)');
}

function basicAuth() {
  return 'Basic ' + Buffer.from(`${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`).toString('base64');
}

// ---- WispByte bridge ----
// When SPOTIFY_BRIDGE_URL is set, token exchange / refresh / app-token go through
// the bridge (a small service on Kian's WispByte host) instead of accounts.spotify.com,
// which this VM's egress proxy refuses. With no bridge configured, every branch
// below is inert and the direct Spotify paths run exactly as before.
function bridgeConfigured() {
  return Boolean(process.env.SPOTIFY_BRIDGE_URL?.trim());
}

function bridgeKey() {
  return process.env.NOVI_BRIDGE_KEY ?? '';
}

function bridgeUrl(path) {
  return `${process.env.SPOTIFY_BRIDGE_URL.replace(/\/+$/, '')}${path}`;
}

/** redirect URI for the authorize flow: overridable for the bridge, else the published page */
function redirectUri() {
  return process.env.SPOTIFY_REDIRECT_URI?.trim() || REDIRECT_URI;
}

/** pick up tokens the bridge stored after the user authorized on Spotify. returns { linked: true } */
async function collectBridgeTokens(userId) {
  const url = new URL(bridgeUrl('/spotify/tokens'));
  url.search = new URLSearchParams({ user: userId, key: bridgeKey() }).toString();
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 404) {
    throw new SpotifyError('not_linked', 'nothing waiting — authorize on Spotify first, then run `n!spotify link` again');
  }
  if (!res.ok) {
    const msg = res.status === 403 ? 'bridge key rejected' : `bridge token pickup failed (${res.status})`;
    throw new SpotifyError('api', msg);
  }
  store()[userId] = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + data.expires_in * 1000,
    scope: data.scope ?? SCOPES.join(' '),
  };
  db.save();
  return { linked: true };
}

/** per-user token store, lazily ensured */
function store() {
  return (db.global().spotify ??= {});
}

/** OAuth authorize URL the user visits to link their Spotify account.
 * The `state` carries the Discord user id so the bridge knows whose
 * tokens the code belongs to (it has no other way to tell). */
function authorizeUrl(userId) {
  requireConfigured();
  const url = new URL(`${ACCOUNTS_BASE}/authorize`);
  url.search = new URLSearchParams({
    client_id: process.env.SPOTIFY_CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri(),
    scope: SCOPES.join(' '),
    ...(userId ? { state: String(userId) } : {}),
  }).toString();
  return url.toString();
}

function isLinked(userId) {
  return Boolean(store()[userId]?.refresh_token);
}

function clearTokens(userId) {
  delete store()[userId];
  db.save();
}

/** exchange an authorization code for tokens and store them. returns { linked: true } */
async function linkUser(userId, code) {
  requireConfigured();
  const res = await fetch(`${ACCOUNTS_BASE}/api/token`, {
    method: 'POST',
    headers: { Authorization: basicAuth(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const kind = data.error === 'invalid_grant' ? 'auth' : 'api';
    throw new SpotifyError(kind, data.error_description ?? data.error ?? `Spotify token exchange failed (${res.status})`);
  }
  store()[userId] = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + data.expires_in * 1000,
    scope: data.scope ?? SCOPES.join(' '),
  };
  db.save();
  return { linked: true };
}

function unlinkUser(userId) {
  clearTokens(userId);
}

/** refresh one user's tokens via their refresh token; throws 'auth' (and clears tokens) on failure */
async function refreshUserToken(userId) {
  const rec = store()[userId];
  if (!rec?.refresh_token) throw new SpotifyError('not_linked', 'Spotify account is not linked');
  if (bridgeConfigured()) {
    const res = await fetch(bridgeUrl('/spotify/refresh'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: rec.refresh_token, key: bridgeKey() }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      clearTokens(userId);
      throw new SpotifyError('auth', data.error_description ?? data.error ?? `Spotify token refresh failed (${res.status})`);
    }
    rec.access_token = data.access_token;
    if (data.refresh_token) rec.refresh_token = data.refresh_token;
    rec.expires_at = Date.now() + data.expires_in * 1000;
    if (data.scope) rec.scope = data.scope;
    db.save();
    return rec.access_token;
  }
  const res = await fetch(`${ACCOUNTS_BASE}/api/token`, {
    method: 'POST',
    headers: { Authorization: basicAuth(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rec.refresh_token }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    clearTokens(userId);
    throw new SpotifyError('auth', data.error_description ?? data.error ?? `Spotify token refresh failed (${res.status})`);
  }
  rec.access_token = data.access_token;
  if (data.refresh_token) rec.refresh_token = data.refresh_token;
  rec.expires_at = Date.now() + data.expires_in * 1000;
  if (data.scope) rec.scope = data.scope;
  db.save();
  return rec.access_token;
}

/** return a valid access token for the user, refreshing first if it expires within 60s */
async function getUserToken(userId, forceRefresh = false) {
  const rec = store()[userId];
  if (!rec?.access_token) throw new SpotifyError('not_linked', 'Spotify account is not linked');
  if (forceRefresh || !rec.expires_at || rec.expires_at - Date.now() <= 60_000) {
    return refreshUserToken(userId);
  }
  return rec.access_token;
}

// ---- app (Client Credentials) token, cached in memory until it expires (60s leeway) ----
let appToken = null; // { token, expires_at }
async function getAppToken() {
  requireConfigured();
  if (appToken && appToken.expires_at - Date.now() > 60_000) return appToken.token;
  if (bridgeConfigured()) {
    const res = await fetch(bridgeUrl('/spotify/app-token'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: bridgeKey() }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new SpotifyError('api', data.error_description ?? data.error ?? `Spotify app token failed (${res.status})`);
    appToken = { token: data.access_token, expires_at: Date.now() + data.expires_in * 1000 };
    return appToken.token;
  }
  const res = await fetch(`${ACCOUNTS_BASE}/api/token`, {
    method: 'POST',
    headers: { Authorization: basicAuth(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials' }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new SpotifyError('api', data.error_description ?? data.error ?? `Spotify app token failed (${res.status})`);
  appToken = { token: data.access_token, expires_at: Date.now() + data.expires_in * 1000 };
  return appToken.token;
}

function buildUrl(base, path, query) {
  const url = new URL(base + path);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
  }
  return url;
}

function errorKindFromBody(res, data) {
  const reason = data?.error?.reason;
  if (res.status === 403 && reason === 'PREMIUM_REQUIRED') return 'premium';
  if (res.status === 404 && reason === 'NO_ACTIVE_DEVICE') return 'no_device';
  return 'api';
}

async function doFetch(url, { method = 'GET', token, body } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(8000) });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const kind = errorKindFromBody(res, data);
    throw new SpotifyError(kind, data.error?.message ?? `Spotify returned ${res.status}`);
  }
  return data;
}

/** call the Spotify Web API with a user's token. On 401, refreshes once and retries; a second 401 clears tokens and throws 'auth'. */
async function userApi(userId, path, { method = 'GET', body, query } = {}) {
  const url = buildUrl(API_BASE, path, query);
  const attempt = async (token) => {
    const headers = { Authorization: `Bearer ${token}` };
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(8000) });
    return res;
  };
  const parse = async (res) => {
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const kind = errorKindFromBody(res, data);
      throw new SpotifyError(kind, data.error?.message ?? `Spotify returned ${res.status}`);
    }
    return data;
  };

  let token = await getUserToken(userId);
  let res = await attempt(token);
  if (res.status === 401) {
    token = await getUserToken(userId, true); // force refresh; throws 'auth' (and clears tokens) if refresh fails
    res = await attempt(token);
    if (res.status === 401) {
      clearTokens(userId);
      throw new SpotifyError('auth', 'Spotify session expired — please link your account again');
    }
  }
  return parse(res);
}

/** GET the Spotify Web API with the app (Client Credentials) token — used for search. */
async function appApi(path, { query } = {}) {
  const token = await getAppToken();
  const url = buildUrl(API_BASE, path, query);
  return doFetch(url, { method: 'GET', token });
}

/** currently playing track (or null when nothing is playing).
 *  Also records the play for NOVI's local play counts (lib/spotify-plays.js)
 *  — every render that asks what's playing counts it; recording is
 *  fail-soft and never breaks this fetch. */
async function nowPlaying(userId) {
  const data = await userApi(userId, '/me/player');
  plays.record(userId, data);
  return data;
}

/** search tracks/albums/artists (app token, no user login needed) */
async function search(query, { types = 'track,album,artist', limit = 5 } = {}) {
  return appApi('/search', { query: { q: query, type: types, limit } });
}

/** start/resume playback. pass uris or contextUri (+ offset); empty body resumes. */
async function play(userId, { uris, contextUri, deviceId, offset } = {}) {
  const body = {};
  if (uris) body.uris = uris;
  if (contextUri) body.context_uri = contextUri;
  if (offset !== undefined) body.offset = offset;
  const hasBody = Object.keys(body).length > 0;
  return userApi(userId, '/me/player/play', {
    method: 'PUT',
    query: deviceId ? { device_id: deviceId } : undefined,
    body: hasBody ? body : undefined,
  });
}

async function pause(userId) {
  return userApi(userId, '/me/player/pause', { method: 'PUT' });
}

async function next(userId) {
  return userApi(userId, '/me/player/next', { method: 'POST' });
}

async function previous(userId) {
  return userApi(userId, '/me/player/previous', { method: 'POST' });
}

async function queueTrack(userId, uri, deviceId) {
  return userApi(userId, '/me/player/queue', {
    method: 'POST',
    query: { uri, ...(deviceId ? { device_id: deviceId } : {}) },
  });
}

async function likeTrack(userId, trackId) {
  return userApi(userId, '/me/tracks', { method: 'PUT', query: { ids: trackId } });
}

/** list the user's available playback devices */
async function devices(userId) {
  const data = await userApi(userId, '/me/player/devices');
  return data?.devices ?? [];
}

async function transfer(userId, deviceId) {
  return userApi(userId, '/me/player', {
    method: 'PUT',
    body: { device_ids: [deviceId], play: false },
  });
}

// ---- pure helpers ----

const LINK_RE = /(?:open\.spotify\.com\/(track|album|artist|playlist)\/([A-Za-z0-9]+)|spotify:(track|album|artist|playlist):([A-Za-z0-9]+))/;

/** parse a Spotify URL or URI out of text, or null if there is none */
function parseSpotifyLink(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(LINK_RE);
  if (!m) return null;
  const kind = m[1] ?? m[3];
  const id = m[2] ?? m[4];
  return { kind, id, uri: `spotify:${kind}:${id}` };
}

/** text progress bar, e.g. progressBar(60000, 180000) -> '━━━●────────'.
 *  `head` is the playhead glyph — pass an animated emoji tag to make it pulse. */
function progressBar(progressMs, durationMs, width = 12, head = '●') {
  if (!durationMs || durationMs <= 0 || width <= 0) return head + '─'.repeat(Math.max(width - 1, 0));
  const ratio = Math.min(Math.max(progressMs / durationMs, 0), 1);
  const pos = Math.min(Math.round(ratio * (width - 1)), width - 1);
  return '━'.repeat(pos) + head + '─'.repeat(width - pos - 1);
}

/** ms -> '3:24' style */
function msToTime(ms) {
  const total = Math.max(Math.floor((ms ?? 0) / 1000), 0);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

module.exports = {
  REDIRECT_URI,
  SCOPES,
  SpotifyError,
  configured,
  bridgeConfigured,
  redirectUri,
  authorizeUrl,
  isLinked,
  linkUser,
  collectBridgeTokens,
  unlinkUser,
  getUserToken,
  getAppToken,
  userApi: userApi,
  appApi,
  nowPlaying,
  search,
  play,
  pause,
  next,
  previous,
  queueTrack,
  likeTrack,
  devices,
  transfer,
  parseSpotifyLink,
  progressBar,
  msToTime,
};
