/**
 * Highlight — personal keyword alerts, Spite style.
 *
 * Any member can watch their own keywords in a server. When someone else
 * says one of them (whole word only — `zpv` must NOT fire on `zpvfakes`),
 * the watcher gets a DM with who said it, where, and a jump link.
 *
 * Storage: lazily created under the guild's config as `highlight`:
 *   { [userId]: { keywords: [lowercase], ignoreUsers: [id],
 *                 ignoreChannels: [id], ignoreRoles: [id] } }
 * Personal per-user, per-server — never server-wide. (db.js defaults
 * can't be edited, so the key is created on first use.)
 *
 * Wiring: src/commands/highlight.js exports an `events` map that
 * lib/loader.js picks up automatically — no shared-file edits needed.
 *
 * Rules:
 *   - never fires on bot / webhook messages, DMs, or the watcher's own
 *     messages; never fires on messages that look like a command
 *   - a watcher only gets DMs for channels they can actually see
 *   - ignore lists: ignore a member, a channel, or a role as a source
 *   - one DM per message per watcher (all matched keywords in one DM),
 *     with a short per-keyword cooldown so a busy channel can't spam DMs
 */
const { Events, PermissionFlagsBits: P } = require('discord.js');
const db = require('./db');
const embeds = require('./embeds');
const { colors, prefix } = require('./theme');
const { isModuleOn } = require('./modules');

const MAX_KEYWORDS = 20; // keywords per member, per server
const MAX_IGNORE = 20; // entries per ignore list, per member
const COOLDOWN_MS = 60_000; // per watcher, per keyword
const lastSent = new Map(); // `${guildId}:${watcherId}:${keyword}` -> ms

/** lazy per-guild store — created on first use, saved with the guild config */
function store(guildId) {
  const g = db.guild(guildId);
  return (g.highlight ??= {});
}

/** lazy per-user entry — created on first use */
function entry(guildId, userId) {
  const s = store(guildId);
  return (s[userId] ??= { keywords: [], ignoreUsers: [], ignoreChannels: [], ignoreRoles: [] });
}

/** normalise a keyword for storage: lowercase, single spaces, trimmed */
function normalizeKeyword(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * A keyword is 2-50 chars, one line, letters/numbers/spaces/hyphens/
 * underscores/apostrophes, starting and ending with a letter or number.
 * It must not look like a bot command.
 */
function validKeyword(raw) {
  if (typeof raw !== 'string') return false;
  if (raw.includes('\n') || raw.includes('\r')) return false;
  const s = normalizeKeyword(raw);
  if (s.length < 2 || s.length > 50) return false;
  if (s.startsWith(prefix.toLowerCase())) return false;
  return /^[\p{L}\p{N}](?:[\p{L}\p{N} _\-']*[\p{L}\p{N}])?$/u.test(s);
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whole-word matching only: the keyword must not be glued to another
 * letter, number or underscore on either side, so `zpv` fires on
 * "hey zpv!" but NOT on "zpvfakes" or "myzpv". Case-insensitive.
 */
function matchesKeyword(content, keyword) {
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(keyword)}(?![\\p{L}\\p{N}_])`, 'iu');
  return re.test(content);
}

/** every stored keyword that appears (whole-word) in this message */
function findMatches(content, keywords) {
  if (!content || !keywords?.length) return [];
  return keywords.filter((k) => matchesKeyword(content, k));
}

/** is this message from a source this watcher ignores? (member / channel / role) */
function isIgnored(ent, message, authorRoleIds = []) {
  if (!ent) return false;
  if (ent.ignoreUsers?.includes(message.author?.id)) return true;
  const channelIds = [message.channelId, message.channel?.parentId].filter(Boolean);
  if (ent.ignoreChannels?.some((id) => channelIds.includes(id))) return true;
  if (ent.ignoreRoles?.length && authorRoleIds.some((id) => ent.ignoreRoles.includes(id))) return true;
  return false;
}

/** is this message a bot command invocation? highlights must not fire on those */
function looksLikeCommand(message, client) {
  const content = message.content ?? '';
  const lower = content.toLowerCase();
  if (lower.startsWith(prefix.toLowerCase())) return true;
  const mine = db.global().selfprefixes?.[message.author.id];
  if (mine && lower.startsWith(mine.toLowerCase())) return true;
  if (client?.user?.id && new RegExp(`^<@!?${client.user.id}>`).test(content)) return true;
  return false;
}

function dmEmbed(message, matched) {
  const snippet = (message.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
  const url = `https://discord.com/channels/${message.guild.id}/${message.channelId}/${message.id}`;
  const words = matched.map((k) => `**\`${k}\`**`).join(', ');
  return embeds.make(
    colors.main,
    `${words} ${matched.length === 1 ? 'was' : 'were'} mentioned by <@${message.author.id}> in <#${message.channelId}> — **${message.guild.name}**\n`
      + (snippet ? `> ${snippet}\n` : '')
      + `-# [jump to message](${url})`,
    '✦ keyword mentioned',
  );
}

/** the message listener — returns how many watchers were DM'd */
async function handleMessage(client, message) {
  try {
    if (!message.guild || message.author?.bot || message.webhookId) return 0;
    if (!isModuleOn(message.guild.id, 'highlight')) return 0; // Batch 2 module gate
    const content = message.content ?? '';
    if (!content.trim()) return 0;
    if (looksLikeCommand(message, client)) return 0;

    const watchers = store(message.guild.id);
    const watcherIds = Object.keys(watchers).filter((id) => id !== message.author.id);
    if (!watcherIds.length) return 0;

    const authorRoleIds = [...(message.member?.roles.cache.keys() ?? [])];
    let sent = 0;
    for (const watcherId of watcherIds) {
      const ent = watchers[watcherId];
      if (!ent?.keywords?.length) continue;
      if (isIgnored(ent, message, authorRoleIds)) continue;

      const now = Date.now();
      const fresh = findMatches(content, ent.keywords).filter((k) => {
        const key = `${message.guild.id}:${watcherId}:${k}`;
        return now - (lastSent.get(key) ?? 0) >= COOLDOWN_MS;
      });
      if (!fresh.length) continue;

      const member = await message.guild.members.fetch(watcherId).catch(() => null);
      if (!member) continue;
      // only DM about channels the watcher can actually see
      try {
        const perms = message.channel?.permissionsFor?.(member);
        if (perms && !perms.has(P.ViewChannel)) continue;
      } catch { /* channel without permissionsFor (e.g. partial) — allow */ }

      const ok = await member.send({ embeds: [dmEmbed(message, fresh)] }).catch(() => null);
      if (!ok) continue;
      for (const k of fresh) lastSent.set(`${message.guild.id}:${watcherId}:${k}`, now);
      sent++;
    }
    return sent;
  } catch {
    return 0;
  }
}

/**
 * Manual wiring (the loader's `events` export is the path actually used).
 * Idempotent — calling it twice, or using it alongside the events export,
 * will not attach a second listener.
 */
function register(client) {
  if (!client || client._noviHighlight) return false;
  client._noviHighlight = true;
  client.on(Events.MessageCreate, (message) => { handleMessage(client, message); });
  return true;
}

module.exports = {
  MAX_KEYWORDS, MAX_IGNORE, COOLDOWN_MS,
  store, entry, normalizeKeyword, validKeyword, matchesKeyword, findMatches,
  isIgnored, looksLikeCommand, dmEmbed, handleMessage, register,
  _lastSent: lastSent, // exposed for offline tests
};
