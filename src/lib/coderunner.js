/** Run code in many languages — free and keyless via the public Judge0 CE
 * instance (https://ce.judge0.com). Piston's public API was tested from
 * this VM and is NOT usable: since 2026-02-15 it is whitelist-only and
 * answers 401. Judge0 CE was verified end-to-end (Python print(40+2) ->
 * stdout "42", status Accepted). Runs are sandboxed on Judge0's side, capped
 * at 5s CPU / 10s wall / 256MB, and output is truncated to 1500 chars.
 * No secrets in code: anything mentioning NOVI's own secret names is
 * rejected, and the help text says never to paste tokens or keys.
 */
const LANGS = {
  python: { id: 100, label: 'Python 3.12' },
  py: { id: 100, label: 'Python 3.12', aliasOf: 'python' },
  javascript: { id: 102, label: 'JavaScript (Node.js 22)' },
  js: { id: 102, label: 'JavaScript (Node.js 22)', aliasOf: 'javascript' },
  node: { id: 102, label: 'JavaScript (Node.js 22)', aliasOf: 'javascript' },
  typescript: { id: 101, label: 'TypeScript 5.6' },
  ts: { id: 101, label: 'TypeScript 5.6', aliasOf: 'typescript' },
  c: { id: 103, label: 'C (GCC 14)' },
  cpp: { id: 105, label: 'C++ (GCC 14)' },
  'c++': { id: 105, label: 'C++ (GCC 14)', aliasOf: 'cpp' },
  java: { id: 91, label: 'Java (JDK 17)' },
  go: { id: 107, label: 'Go 1.23' },
  golang: { id: 107, label: 'Go 1.23', aliasOf: 'go' },
  rust: { id: 108, label: 'Rust 1.85' },
  rs: { id: 108, label: 'Rust 1.85', aliasOf: 'rust' },
  ruby: { id: 72, label: 'Ruby 2.7' },
  rb: { id: 72, label: 'Ruby 2.7', aliasOf: 'ruby' },
  php: { id: 98, label: 'PHP 8.3' },
  csharp: { id: 51, label: 'C# (Mono)' },
  'c#': { id: 51, label: 'C# (Mono)', aliasOf: 'csharp' },
  cs: { id: 51, label: 'C# (Mono)', aliasOf: 'csharp' },
  kotlin: { id: 111, label: 'Kotlin 2.1' },
  kt: { id: 111, label: 'Kotlin 2.1', aliasOf: 'kotlin' },
  swift: { id: 83, label: 'Swift 5.2' },
  bash: { id: 46, label: 'Bash 5.0' },
  sh: { id: 46, label: 'Bash 5.0', aliasOf: 'bash' },
  shell: { id: 46, label: 'Bash 5.0', aliasOf: 'bash' },
  lua: { id: 64, label: 'Lua 5.3' },
  sql: { id: 82, label: 'SQL (SQLite)' },
  sqlite: { id: 82, label: 'SQL (SQLite)', aliasOf: 'sql' },
  perl: { id: 85, label: 'Perl 5.28' },
  haskell: { id: 61, label: 'Haskell (GHC 8.8)' },
  hs: { id: 61, label: 'Haskell (GHC 8.8)', aliasOf: 'haskell' },
  scala: { id: 81, label: 'Scala 2.13' },
  dart: { id: 90, label: 'Dart 2.19' },
  elixir: { id: 57, label: 'Elixir 1.9' },
  erlang: { id: 58, label: 'Erlang (OTP 22)' },
  ocaml: { id: 65, label: 'OCaml 4.09' },
  pascal: { id: 67, label: 'Pascal (FPC 3.0)' },
  fortran: { id: 59, label: 'Fortran 9.2' },
  assembly: { id: 45, label: 'Assembly (NASM)' },
  asm: { id: 45, label: 'Assembly (NASM)', aliasOf: 'assembly' },
};
exports.LANGS = LANGS;

/** canonical language key for a name/alias, or null */
function resolveLang(name) {
  const q = String(name ?? '').trim().toLowerCase();
  return LANGS[q] ? q : null;
}
exports.resolveLang = resolveLang;

/** distinct languages for the help list: [{ key, label }] */
function languageList() {
  const seen = new Map();
  for (const [key, v] of Object.entries(LANGS)) {
    if (!v.aliasOf) seen.set(v.id, { key, label: v.label });
  }
  return [...seen.values()].sort((a, b) => a.key.localeCompare(b.key));
}
exports.languageList = languageList;

const SECRET_RE = /\b(DISCORD_TOKEN|AI_API_KEY|SPOTIFY_CLIENT_SECRET|SPOTIFY_CLIENT_ID|NOVI_BRIDGE_KEY|LASTFM_API_KEY|LASTFM_API_SECRET)\b/i;
const MAX_CODE = 5000;
const MAX_OUTPUT = 1500;

class RunError extends Error { constructor(message) { super(message); this.name = 'RunError'; } }
exports.RunError = RunError;

/** strip a ```fence``` (or `inline`) wrapper; returns { code, fenceLang } */
function unfence(raw) {
  let s = String(raw ?? '').trim();
  const fenced = s.match(/^```([A-Za-z0-9_+#-]*)\s*\n?([\s\S]*?)```$/);
  if (fenced) return { code: fenced[2].trim(), fenceLang: fenced[1].toLowerCase() || null };
  const inline = s.match(/^`([^`]+)`$/);
  if (inline) return { code: inline[1], fenceLang: null };
  return { code: s, fenceLang: null };
}
exports.unfence = unfence;

/** Run code. language may be a key/alias, or null (auto-detect from the
 * fence, else Python). Returns { language, label, status, output, time, memory, truncated }. */
async function run(language, rawCode, stdin = '') {
  const { code, fenceLang } = unfence(rawCode);
  if (!code) throw new RunError('give me some code to run.');
  if (code.length > MAX_CODE) throw new RunError(`that code is too long — ${MAX_CODE.toLocaleString()} characters max.`);
  if (SECRET_RE.test(code)) throw new RunError("that code mentions a bot secret name — never paste tokens, keys or passwords into code. Remove it and try again.");
  let key = language ? resolveLang(language) : null;
  if (!key && fenceLang) key = resolveLang(fenceLang);
  if (!key && language) {
    // the "language" word was probably part of the code (e.g. `n!run print(1)`)
    const retry = unfence(`${language} ${code}`);
    return run(null, retry.code, stdin);
  }
  if (!key) key = 'python'; // no language given at all — Python is the friendliest default
  const lang = LANGS[key];

  let res;
  try {
    res = await fetch('https://ce.judge0.com/submissions?base64_encoded=false&wait=true', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'NOVI-bot' },
      body: JSON.stringify({
        language_id: lang.id, source_code: code, stdin: String(stdin ?? '').slice(0, 1000),
        cpu_time_limit: 5, wall_time_limit: 10, memory_limit: 262144,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new RunError(e.name === 'TimeoutError' ? 'the code runner is taking too long — try again in a bit.' : "couldn't reach the code runner — try again in a bit.");
  }
  if (res.status === 429) throw new RunError('the code runner is rate-limiting us right now — try again in a minute.');
  if (!res.ok) throw new RunError(`the code runner answered ${res.status} — try again in a bit.`);
  const data = await res.json().catch(() => null);
  if (!data || !data.status) throw new RunError('the code runner gave a garbled answer — try again in a bit.');

  const out = [data.stdout, data.stderr, data.compile_output].filter(Boolean).join('').trim();
  const truncated = out.length > MAX_OUTPUT;
  return {
    language: key, label: lang.label,
    status: data.status.description ?? 'done',
    statusId: data.status.id,
    output: truncated ? `${out.slice(0, MAX_OUTPUT)}\n… (output cut off at ${MAX_OUTPUT.toLocaleString()} characters)` : out,
    truncated,
    time: data.time, memory: data.memory,
  };
}
exports.run = run;
exports.MAX_CODE = MAX_CODE;
exports.MAX_OUTPUT = MAX_OUTPUT;
