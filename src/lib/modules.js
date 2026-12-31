/**
 * NOVI per-server module system (Batch 2 foundation).
 *
 * Every command belongs to exactly one module; every module belongs to
 * exactly one setup group. Turning a module off in a server blocks its
 * commands (see dispatch.js runCommand) and silences its event handlers
 * (each handler checks isModuleOn at the top of its path).
 *
 * Contract for feature agents:
 *  - Add new commands to an existing module's `commands` list, or add a
 *    new module object below (key, label, group, desc, commands) and list
 *    it in the setup panel automatically — no other file needs the key.
 *  - `isModuleOn(guildId, key)` is the ONLY check to use. Unknown keys
 *    and unmapped commands default to ON — never accidentally disable
 *    something. The `core` module is always on and is never listed in
 *    n!setup (help / setup / staff menus / dev commands live there).
 *  - Storage: `db.guild(id).modules` — a map key -> boolean, every key
 *    defaulting to true. Backfilled lazily by ensureModules() so existing
 *    guilds get the map on first access; nothing in db.js knows the keys.
 *  - A module being off does NOT override a feature's own enabled flag:
 *    e.g. antinuke stays off until its own toggle is flipped, even with
 *    the antinuke module on. Module off = hard block on top of that.
 */
const db = require('./db');

const GROUPS = [
  'Safety',
  'Tickets & Appeals',
  'Voice, Music & Social',
  'Levels & Fun',
  'Community',
  'Roles & Automation',
];

const MODULES = [
  // ---- Safety ----
  { key: 'moderation', label: 'Moderation', group: 'Safety', desc: 'Ban, kick, timeout, warn, purge, lock and the case log.',
    commands: ['ban', 'unban', 'kick', 'timeout', 'untimeout', 'warn', 'warnings', 'clearwarns', 'purge', 'role', 'lock', 'unlock', 'slowmode', 'modlogs', 'roleaudit', 'jail', 'hardban', 'tempban', 'softban', 'multiban', 'multikick', 'warntiers', 'immune', 'case', 'modhistory', 'modstats', 'imagemute', 'reactionmute', 'streammute', 'forcenick', 'voiceguard', 'autonuke', 'voteban', 'votekick'] },
  { key: 'automod', label: 'Automod', group: 'Safety', desc: 'Spam, links, word filter and raid protection.',
    commands: ['automod'] },
  { key: 'antinuke', label: 'Antinuke', group: 'Safety', desc: 'Guards against mass bans, kicks, deletes and bot adds.',
    commands: ['antinuke'] },
  { key: 'logging', label: 'Event logging', group: 'Safety', desc: 'Logs edits, deletes, joins, roles, channels and more.',
    commands: ['logs'] },
  { key: 'server-setup', label: 'Server setup', group: 'Safety', desc: 'Welcome, goodbye, autoroles, mod logs, levels and starboard settings.',
    commands: ['config'] },
  { key: 'channelcontrol', label: 'Channel control', group: 'Safety', desc: 'Nuke channels, and image-only / slash-only channel rules.',
    commands: ['nuke', 'channelcontrol'] },
  { key: 'fakeperms', label: 'Fake permissions', group: 'Safety', desc: 'Grant NOVI commands to roles or members without real Discord permissions.',
    commands: ['fakeperms'] },
  { key: 'honeypot', label: 'Honeypot', group: 'Safety', desc: 'Trap channel — the first poster gets punished automatically.',
    commands: ['honeypot'] },
  { key: 'joingate', label: 'Join gate', group: 'Safety', desc: 'Verification queue for new members — staff accept or deny applicants.',
    commands: ['joingate'] },
  { key: 'roleguard', label: 'Role guard', group: 'Safety', desc: 'Only authorised members may hand out sensitive roles, plus per-role member caps.',
    commands: ['roleguard'] },
  // ---- Tickets & Appeals ----
  { key: 'tickets', label: 'Tickets', group: 'Tickets & Appeals', desc: 'Support ticket panels, forms and auto-close timers.',
    commands: ['ticket'] },
  { key: 'suggestions', label: 'Suggestions', group: 'Tickets & Appeals', desc: 'Suggest ideas, vote on them, staff review queue.',
    commands: ['suggest', 'suggestion'] },
  { key: 'giveaways', label: 'Giveaways', group: 'Tickets & Appeals', desc: 'Host giveaways, end them and reroll winners.',
    commands: ['giveaway'] },
  { key: 'applications', label: 'Applications', group: 'Tickets & Appeals', desc: 'Application forms, panels and staff review.',
    commands: ['application'] },
  { key: 'appeals', label: 'Appeals', group: 'Tickets & Appeals', desc: 'Punishment appeals — members appeal bans, timeouts and warnings, staff review and approve or deny.',
    commands: ['appeal', 'appeals'] },
  // ---- Voice, Music & Social ----
  { key: 'lastfm', label: 'Last.fm', group: 'Voice, Music & Social', desc: 'Now playing, charts, whoknows and scrobble stats.',
    commands: ['login', 'fmremove', 'fm', 'fmcustom', 'recent', 'plays', 'fmprofile', 'lastfm', 'topartists', 'toptracks', 'topalbums', 'chart', 'whoknows', 'whoknowsalbum', 'whoknowstrack', 'fmstats', 'scrobbleleaderboard'] },
  { key: 'spotify', label: 'Spotify remote', group: 'Voice, Music & Social', desc: 'Control your own Spotify from Discord.',
    commands: ['spotify', 'spotifycustom'] },
  { key: 'voicemaster', label: 'VoiceMaster', group: 'Voice, Music & Social', desc: 'Temporary voice channels members control.',
    commands: ['voicemaster'] },
  { key: 'voice-levels', label: 'Voice levels', group: 'Voice, Music & Social', desc: 'XP earned for time spent in voice channels.',
    commands: ['vcrank', 'vcleaderboard', 'vclevels'] },
  { key: 'socials', label: 'Socials', group: 'Voice, Music & Social', desc: 'Profiles, reputation, marriage and confessions.',
    commands: ['profile', 'rep', 'marry', 'confess'] },
  { key: 'creator', label: 'Creator tools', group: 'Voice, Music & Social', desc: 'Captions, bios, usernames, quotes and ideas.',
    commands: ['creator'] },
  { key: 'ai', label: 'NOVI AI', group: 'Voice, Music & Social', desc: 'Chat, ask, summarise, translate and brainstorm.',
    commands: ['chat', 'ask', 'ai'] },
  { key: 'feeds', label: 'Creator feeds', group: 'Voice, Music & Social', desc: 'YouTube, Kick, TikTok, subreddit, SoundCloud and Pinterest creator notifications.',
    commands: ['feeds'] },
  { key: 'reposter', label: 'Link reposter', group: 'Voice, Music & Social', desc: 'Auto-repost TikTok, X, Instagram and YouTube links as video cards.',
    commands: ['reposter'] },
  // ---- Levels & Fun ----
  { key: 'levels', label: 'Levels', group: 'Levels & Fun', desc: 'Text XP, rank cards and the leaderboard.',
    commands: ['rank', 'rankcard', 'leaderboard'] },
  { key: 'achievements', label: 'Achievements', group: 'Levels & Fun', desc: 'Badges, quests, streaks and milestone rewards.',
    commands: ['achievements'] },
  { key: 'economy', label: 'Economy', group: 'Levels & Fun', desc: 'Stardust wallet, daily, work, games of chance and the shop.',
    commands: ['balance', 'daily', 'weekly', 'work', 'beg', 'deposit', 'withdraw', 'pay', 'bet', 'slots', 'richest', 'transactions', 'shop', 'rob', 'bank', 'econadmin'] },
  { key: 'fun', label: 'Fun', group: 'Levels & Fun', desc: '8ball, coinflip, ship, hugs, trivia, memes and mini-games.',
    commands: ['8ball', 'coinflip', 'roll', 'choose', 'ship', 'hug', 'pat', 'rps', 'rate', 'trivia', 'fact', 'meme', 'game'] },
  { key: 'counting', label: 'Counting', group: 'Levels & Fun', desc: 'The counting channel game with milestones.',
    commands: ['counting'] },
  { key: 'coderunner', label: 'Code runner', group: 'Levels & Fun', desc: 'Run code in many languages, right from Discord.',
    commands: ['coderunner'] },
  // ---- Community ----
  { key: 'insights', label: 'Insights', group: 'Community', desc: 'Server statistics, activity and growth.',
    commands: ['insights', 'analytics'] },
  { key: 'schedule', label: 'Schedule', group: 'Community', desc: 'Reminders, birthdays, countdowns and timezones.',
    commands: ['remind', 'birthday', 'countdown', 'timezone'] },
  { key: 'polls', label: 'Polls', group: 'Community', desc: 'Start a poll and see what the server thinks.',
    commands: ['poll'] },
  { key: 'utilities', label: 'Utilities', group: 'Community', desc: 'Userinfo, avatars, server info, repost and your own prefix.',
    commands: ['userinfo', 'uicustom', 'repost', 'selfprefix', 'ping', 'avatar', 'banner', 'roleinfo', 'serverinfo', 'about'] },
  { key: 'settings', label: 'Personal settings', group: 'Community', desc: 'Your own NOVI theme, language and dashboard.',
    commands: ['settings', 'dashboard'] },
  { key: 'starboard', label: 'Starboard', group: 'Community', desc: 'Starred messages featured in the starboard channel.',
    commands: [] },
  { key: 'highlight', label: 'Highlight', group: 'Community', desc: 'Personal keyword alerts — get a DM when someone says one of your words.',
    commands: ['highlight'] },
  { key: 'privacy', label: 'Privacy', group: 'Community', desc: 'See, pause or delete what NOVI stores about you — your data, your call.',
    commands: ['privacy'] },
  { key: 'streaks', label: 'Streaks', group: 'Community', desc: 'Daily chat streaks, milestone roles, sticky leaderboard and restore tokens.',
    commands: ['streak'] },
  { key: 'swearjar', label: 'Swear Jar', group: 'Community', desc: 'Track swearing with server and global leaderboards, profiles and alerts.',
    commands: ['swearjar'] },
  { key: 'partner', label: 'Partner', group: 'Community', desc: 'Partnership tracking — partner servers and manager XP/levels.',
    commands: ['partner'] },
  { key: 'autopfp', label: 'AutoPFP', group: 'Community', desc: 'Auto-post pictures from Pinterest profiles and boards on a timer.',
    commands: ['autopfp'] },
  { key: 'autothread', label: 'Autothread', group: 'Community', desc: 'Auto-create a discussion thread on new messages in a channel.',
    commands: ['autothread'] },
  { key: 'autopurge', label: 'Autopurge', group: 'Community', desc: 'Recurring scheduled batch-delete for a channel.',
    commands: ['autopurge'] },
  { key: 'crypto', label: 'Crypto', group: 'Community', desc: 'Crypto prices, charts, wallets, fees and price alerts.',
    commands: ['crypto'] },
  { key: 'search', label: 'Search', group: 'Community', desc: 'Web search, AI answers and Wikipedia lookups.',
    commands: ['search'] },
  // ---- Roles & Automation ----
  { key: 'roles', label: 'Role menus', group: 'Roles & Automation', desc: 'Self-assign roles via reactions, buttons or a dropdown.',
    commands: ['roles'] },
  { key: 'autoresponders', label: 'Auto responders', group: 'Roles & Automation', desc: 'Automatic replies when someone says a trigger word.',
    commands: ['autoresponder'] },
  { key: 'customcommands', label: 'Custom commands', group: 'Roles & Automation', desc: 'Make your own commands that reply with whatever you want.',
    commands: ['customcommand'] },
  { key: 'embeds', label: 'Embed builder', group: 'Roles & Automation', desc: 'Build, send and edit custom embeds.',
    commands: ['embed', 'createembed', 'script'] },
  { key: 'sticky', label: 'Sticky messages', group: 'Roles & Automation', desc: 'Keep a message pinned to the bottom of a channel.',
    commands: ['sticky'] },
  { key: 'timers', label: 'Timers', group: 'Roles & Automation', desc: 'Repeat a message in a channel on an interval.',
    commands: ['timer'] },
  { key: 'counters', label: 'Live counters', group: 'Roles & Automation', desc: 'Live member / boost / channel counts in channel names.',
    commands: ['counter'] },
  { key: 'bump', label: 'Bump reminders', group: 'Roles & Automation', desc: 'Reminds the server when it is time to bump again (DISBOARD).',
    commands: ['bumpreminder'] },
  // ---- always on, never listed in n!setup ----
  { key: 'core', label: 'Core', group: 'Community', desc: 'Help, setup, staff menus and dev commands — always on.',
    alwaysOn: true, commands: ['help', 'setup', 'staff-menu', 'staff-console', 'dev', 'restart', 'reload', 'dev-menu', 'error-console', 'fix'] },
];

const BY_KEY = new Map(MODULES.map((m) => [m.key, m]));
const CMD_TO_MODULE = new Map();
for (const m of MODULES) for (const c of m.commands) CMD_TO_MODULE.set(c, m.key);

/** the module a command belongs to, or null when unmapped (defaults to ON) */
function moduleForCommand(cmdName) {
  return CMD_TO_MODULE.get(cmdName) ?? null;
}

/** the module definition for a key, or null */
function moduleByKey(key) {
  return BY_KEY.get(key) ?? null;
}

/** modules in one setup group (core excluded — it is never listed) */
function modulesForGroup(group) {
  return MODULES.filter((m) => m.group === group && !m.alwaysOn);
}

/** fill in any missing module flags for a guild (all default true) and return the map */
function ensureModules(guildId) {
  const g = db.guild(guildId);
  g.modules ??= {};
  for (const m of MODULES) if (g.modules[m.key] === undefined) g.modules[m.key] = true;
  return g.modules;
}

/** is this module on in this guild? Unknown keys and unmapped commands are ON. */
function isModuleOn(guildId, key) {
  if (!guildId) return true;
  const m = BY_KEY.get(key);
  if (!m) return true;
  if (m.alwaysOn) return true;
  return ensureModules(guildId)[key] !== false;
}

/** flip a module on/off for a guild (no-op for unknown / always-on keys). Returns the new state, or null. */
function setModule(guildId, key, on) {
  const m = BY_KEY.get(key);
  if (!m || m.alwaysOn) return null;
  const map = ensureModules(guildId);
  map[key] = !!on;
  db.save();
  return map[key];
}

/** how many of a group's modules are on in this guild: { on, total } */
function groupCounts(guildId, group) {
  const list = modulesForGroup(group);
  return { on: list.filter((m) => isModuleOn(guildId, m.key)).length, total: list.length };
}

module.exports = { GROUPS, MODULES, moduleForCommand, moduleByKey, modulesForGroup, ensureModules, isModuleOn, setModule, groupCounts };
