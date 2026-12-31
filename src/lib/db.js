// tiny JSON database — zero native dependencies, crash-safe atomic writes.
//
// Every save goes: write + fsync a temp file in the SAME directory,
// rotate the previous good file into data/db.json.bak, then rename the
// temp file over data/db.json (a rename on the same filesystem is atomic),
// then fsync the directory so the rename itself survives a power loss.
// A crash at ANY point therefore leaves either the old good db.json or
// the new good one — never a half-written file. On load, a corrupt
// db.json falls back to db.json.bak (one save behind) instead of wiping
// everything and starting fresh.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../../data/db.json');
const TMP = path.join(path.dirname(FILE), '.db.json.tmp'); // hidden temp, same dir = same filesystem
const BAK = FILE + '.bak'; // previous good save, one save behind
const BAKTMP = path.join(path.dirname(FILE), '.db.json.bak.tmp'); // temp for the backup rotation
let data = { guilds: {} };

function loadFile(p) {
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

// Clean up temp files left behind by a previous crashed run.
for (const stale of [TMP, BAKTMP, FILE + '.tmp']) {
  try { fs.unlinkSync(stale); } catch {}
}

/** Write `json` to disk atomically. Throws on failure — callers log it. */
function writeAtomic(json) {
  // 1. write the new content to the temp file and fsync it to disk.
  const fd = fs.openSync(TMP, 'w');
  try {
    fs.writeFileSync(fd, json);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  // 2. rotate the previous good file into the backup slot — but only if
  //    it still parses, so a corrupt live file never clobbers the backup.
  //    The rotation itself is temp + rename, so a crash mid-copy can never
  //    leave a half-written .bak behind either.
  try {
    if (fs.existsSync(FILE)) {
      JSON.parse(fs.readFileSync(FILE, 'utf8'));
      fs.copyFileSync(FILE, BAKTMP);
      const bfd = fs.openSync(BAKTMP, 'r');
      try { fs.fsyncSync(bfd); } finally { fs.closeSync(bfd); }
      fs.renameSync(BAKTMP, BAK);
    }
  } catch (err) {
    console.error('[db] backup rotate failed:', err.message);
  }
  // 3. atomic rename over the live file, then fsync the directory so the
  //    rename itself is durable.
  fs.renameSync(TMP, FILE);
  try {
    const dfd = fs.openSync(path.dirname(FILE), 'r');
    try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
  } catch {}
}

try {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  data = loadFile(FILE);
  if (!data) {
    const bak = loadFile(BAK);
    if (bak) {
      console.error('[db] db.json unreadable — restored from db.json.bak');
      data = bak;
      // Repair the live file from the backup right away.
      try { writeAtomic(JSON.stringify(data)); }
      catch (err) { console.error('[db] failed to repair db.json:', err.message); }
    } else {
      data = { guilds: {} };
      if (fs.existsSync(FILE)) console.error('[db] failed to load db.json and no usable backup — starting fresh');
    }
  }
  if (!data.guilds || typeof data.guilds !== 'object') data.guilds = {};
} catch (err) {
  console.error('[db] failed to load, starting fresh:', err.message);
}

const defaults = () => ({
  welcome: { enabled: false, channel: null, message: "hi {user}, welcome to **{server}**! ♡\nyou're our **{count.ordinal}** member~" },
  goodbye: { enabled: false, channel: null, message: "**{user.name}** has left the server… we'll miss you ♡" },
  autoroles: [],
  logChannel: null,
  levels: { enabled: true, channel: null },
  starboard: { channel: null, threshold: 3, posted: {} },
  tickets: { count: 0, supportRole: null, category: null, logChannel: null },
  giveaways: [],
  warns: {},
  xp: {},
  economy: {},
  caselog: [],
  embeds: {},
  stats: {},                                   // per-member counters (messages, games, quests…)
  insights: { days: {}, retention: 90 },       // daily server analytics (counts only — never message content)
  currency: { name: 'stardust', symbol: '✦', cap: 5000 },
  ledger: [],                                  // economy transaction history
  shop: { items: {} },                         // staff-added shop items
  levelrewards: {},                            // level -> role id
  trusted: null,                               // trusted role id
  ai: { enabled: true },
  automod: {
    enabled: false, log: null, exemptRoles: [], exemptChannels: [],
    spam: { on: true, count: 6, secs: 8 }, links: { on: false, allow: [] },
    words: { on: false, list: [] }, raid: { on: false, joins: 8, secs: 8, action: 'alert' }, strikes: {},
  },
  suggestions: { channel: null, items: {}, next: 1, dm: true },
  polls: {}, pollcfg: { creator: 'everyone' },
  voice: { creator: null, category: null, rooms: {} },
  customcmds: {},
  spotifycards: {}, // per-server Spotify card commands: name -> { by, at, uses } (src/lib/spotifycard.js)
  repost: { enabled: true },
  birthday: { channel: null },
  confess: { channel: null, log: null, next: 1, items: {}, banned: [] },
  cases: 0,
  modules: {},                              // per-server module on/off flags (src/lib/modules.js) — backfilled true on first access
});

function guild(id) {
  const g = (data.guilds[id] ??= defaults());
  for (const [k, v] of Object.entries(defaults())) if (g[k] === undefined) g[k] = v;
  return g;
}

let timer = null;
function save() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    try { writeAtomic(JSON.stringify(data)); }
    catch (err) { console.error('[db] save failed:', err.message); }
  }, 1000);
}

function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  try { writeAtomic(JSON.stringify(data)); }
  catch (err) { console.error('[db] save failed:', err.message); }
}

/** bot-wide data (disabled commands, error log) */
function global() {
  const g = (data.global ??= {});
  g.disabled ??= [];
  g.errors ??= [];
  g.blacklist ??= [];
  g.lastfm ??= {}; // discord user id -> last.fm username (global, like .fmbot)
  g.fmscripts ??= {}; // discord user id -> custom fm script
  g.spotifyscripts ??= {}; // discord user id -> custom Spotify card script
  g.spotifyPlays ??= {}; // discord user id -> Spotify play counts (src/lib/spotify-plays.js)
  g.selfprefixes ??= {}; // discord user id -> personal prefix
  g.users ??= {}; // global per-user profile: prefs, social, ai, timezone, birthday…
  g.reminders ??= [];
  g.evsent ??= {};
  g.uicards ??= {}; // discord user id -> profile card style
  g.namehistory ??= {}; // discord user id -> username / nickname changes
  g.lastnames ??= {}; // discord user id -> [username, globalName] last seen
  return g;
}

const size = () => { try { return fs.statSync(FILE).size; } catch { return 0; } };

module.exports = { guild, global, save, flush, size, file: FILE, all: () => data.guilds };
