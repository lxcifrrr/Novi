/** fetch user-supplied image links without letting them poke at our own network (SSRF-safe) */
const dns = require('dns').promises;
const net = require('net');

const PRIVATE_V4 = [/^10\./, /^127\./, /^0\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^(22[4-9]|2[3-5]\d)\./];

function isPrivate(ip) {
  if (net.isIPv4(ip)) return PRIVATE_V4.some((r) => r.test(ip));
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    return l === '::1' || l === '::' || /^f[cd]/.test(l) || l.startsWith('fe80') || l.startsWith('::ffff:');
  }
  return true;
}

async function assertPublic(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch { throw new Error("that isn't a valid link."); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('the link must start with http:// or https://');
  if (u.port && !['80', '443'].includes(u.port)) throw new Error('that link uses an unusual port.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) { if (isPrivate(host)) throw new Error("that link isn't allowed."); return; }
  if (/^localhost$|\.local$|\.internal$/i.test(host)) throw new Error("that link isn't allowed.");
  const addrs = await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error("i can't reach that link.");
  if (addrs.some((a) => isPrivate(a.address))) throw new Error("that link isn't allowed.");
}

const cache = new Map(); // url -> { at, buf }
const TTL = 10 * 60_000;

exports.fetchImageBuffer = async (url, { maxBytes = 6_000_000, timeout = 7000 } = {}) => {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL) return hit.buf;

  let current = url;
  for (let hop = 0; hop < 3; hop++) {
    await assertPublic(current);
    const res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(timeout), headers: { 'user-agent': 'NOVI-bot' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { current = new URL(res.headers.get('location'), current).toString(); continue; }
    if (!res.ok) throw new Error(`the link returned an error (${res.status}).`);
    if (!/^image\/(png|jpe?g|webp|gif)/i.test(res.headers.get('content-type') ?? '')) throw new Error("that link isn't a direct png / jpg / webp image.");
    if (Number(res.headers.get('content-length')) > maxBytes) throw new Error('that image is too big (6 MB max).');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('that image is too big (6 MB max).');
    cache.set(url, { at: Date.now(), buf });
    if (cache.size > 20) cache.delete(cache.keys().next().value);
    return buf;
  }
  throw new Error('that link redirects too many times.');
};

/**
 * download a video / image file (SSRF-safe, size-capped). throws Error with .code = 'toobig' when over the limit.
 * returns { buffer, type }
 */
exports.fetchMediaBuffer = async (url, { maxBytes = 10_000_000, timeout = 30_000 } = {}) => {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(current);
    const res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(timeout), headers: { 'user-agent': 'Mozilla/5.0 (compatible; NOVI-bot)' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { current = new URL(res.headers.get('location'), current).toString(); continue; }
    if (!res.ok) throw new Error(`the media link returned ${res.status}`);
    const type = (res.headers.get('content-type') ?? '').split(';')[0].toLowerCase();
    if (!/^(video|image)\//.test(type) && type !== 'application/octet-stream') throw new Error('that link did not return a video or image');
    const big = () => Object.assign(new Error('the file is bigger than this server can upload'), { code: 'toobig' });
    if (Number(res.headers.get('content-length')) > maxBytes) throw big();
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes) throw big();
    return { buffer, type };
  }
  throw new Error('too many redirects');
};
