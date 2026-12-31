/** Web search + AI answers — free and keyless only.
 *
 *   web search: Bing's HTML results page (scraped, no key). DuckDuckGo was
 *   tested from this VM and is NOT usable here: html/lite answer 202 with a
 *   bot-check page and no parseable results, and the instant-answer API
 *   returns empty abstracts. Bing answers 200 with real `b_algo` results.
 *   Results are cached 10 minutes.
 *   AI answers: NOVI's existing AI path (src/lib/ai.js) when AI_API_KEY is
 *   configured — same quota, same provider. When it isn't configured, the
 *   answer falls back to Wikipedia's keyless REST summary, then to the top
 *   Bing result's snippet.
 *   Reverse image search: BLOCKED — there is no keyless reverse-image API.
 *   TinEye, SauceNAO and Bing Visual Search all need an API key, and Google
 *   Lens has no public API. Not faked; the command says so honestly.
 */
const ai = require('./ai');
const core = require('./core');

const BING = 'https://www.bing.com/search';
const WIKI = 'https://en.wikipedia.org/api/rest_v1/page/summary';
const UA = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', accept: 'text/html,application/json' };

class SearchError extends Error { constructor(message) { super(message); this.name = 'SearchError'; } }
exports.SearchError = SearchError;

const cache = new Map();
function cached(key, ttl) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  return null;
}
function putCache(key, data) {
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 100) cache.delete(cache.keys().next().value);
}

const decodeEntities = (s) => String(s ?? '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));
const stripTags = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

/** Bing web search: [{ title, url, snippet }] (up to n). Throws SearchError. */
async function bingSearch(query, n = 5) {
  const q = String(query ?? '').trim();
  if (!q) throw new SearchError('give me something to search for.');
  const key = `bing:${q.toLowerCase()}`;
  const hit = cached(key, 10 * 60_000);
  if (hit) return hit.slice(0, n);
  let html;
  try {
    const res = await fetch(`${BING}?q=${encodeURIComponent(q)}&count=10`, { headers: UA, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new SearchError(`Bing answered ${res.status} — try again in a bit.`);
    html = await res.text();
  } catch (e) {
    if (e instanceof SearchError) throw e;
    throw new SearchError(e.name === 'TimeoutError' ? 'the search took too long — try again in a bit.' : "couldn't reach the search — try again in a bit.");
  }
  const out = [];
  for (const block of html.matchAll(/<li class="b_algo"[^>]*>([\s\S]*?)<\/li>/g)) {
    const body = block[1];
    const link = body.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    const url = decodeEntities(link[1]);
    if (!/^https?:\/\//.test(url)) continue;
    const title = stripTags(link[2]);
    const snippet = stripTags((body.match(/<p[^>]*>([\s\S]*?)<\/p>/) ?? [])[1] ?? '');
    if (title && url) out.push({ title: title.slice(0, 200), url, snippet: snippet.slice(0, 300) });
    if (out.length >= 10) break;
  }
  if (!out.length) throw new SearchError(`no results for **${q}** — or Bing showed me a bot check. Try again in a bit.`);
  putCache(key, out);
  return out.slice(0, n);
}
exports.bingSearch = bingSearch;

/** Wikipedia summary: { title, extract, url, thumbnail } or null when no page. */
async function wikiSummary(topic) {
  const t = String(topic ?? '').trim();
  if (!t) return null;
  const key = `wiki:${t.toLowerCase()}`;
  const hit = cached(key, 60 * 60_000);
  if (hit !== null && hit !== undefined) return hit;
  let res;
  try {
    res = await fetch(`${WIKI}/${encodeURIComponent(t)}`, { headers: UA, signal: AbortSignal.timeout(10_000) });
  } catch { return null; }
  if (res.status === 404) { putCache(key, null); return null; }
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data || data.type === 'disambiguation' || !data.extract) { putCache(key, null); return null; }
  const out = {
    title: data.title, extract: data.extract,
    url: data.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(t)}`,
    thumbnail: data.thumbnail?.source ?? null,
  };
  putCache(key, out);
  return out;
}
exports.wikiSummary = wikiSummary;

/** Answer a question. Prefers NOVI AI (existing path + daily quota) when it
 * is configured; otherwise Wikipedia, then the top Bing snippet.
 * Returns { text, source: 'ai' | 'wikipedia' | 'web', title?, url?, left? } */
async function answer(question, userId) {
  const q = String(question ?? '').trim();
  if (!q) throw new SearchError('ask me something first.');
  if (ai.configured()) {
    const quota = ai.useQuota(userId);
    if (quota < 0) throw new SearchError(`you've used all ${ai.dailyLimit()} ai requests for today — they reset tomorrow ♡`);
    const user = core.user(userId);
    const text = await ai.complete({
      system: `${ai.systemPrompt(user, 'Answer the question directly and concisely, in under 1200 characters. If you do not know, say so rather than guessing.')} Today's date is ${new Date().toISOString().slice(0, 10)}.`,
      messages: [{ role: 'user', content: q }],
      maxTokens: 500,
    });
    if (!text) throw new SearchError('the ai came back empty — try again in a moment.');
    return { text: text.slice(0, 1900), source: 'ai', left: quota };
  }
  const wiki = await wikiSummary(q).catch(() => null);
  if (wiki) return { text: wiki.extract.slice(0, 1900), source: 'wikipedia', title: wiki.title, url: wiki.url };
  const results = await bingSearch(q, 1).catch(() => []);
  if (results.length && results[0].snippet) {
    return { text: results[0].snippet, source: 'web', title: results[0].title, url: results[0].url };
  }
  throw new SearchError("i couldn't find an answer for that — try rephrasing it.");
}
exports.answer = answer;
