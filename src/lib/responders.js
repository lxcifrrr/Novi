/**
 * Auto responders — trigger-based automatic replies (no prefix needed).
 *
 * A responder fires when a message matches its trigger:
 *   match 'strict'   — the whole message (trimmed, case-insensitive) equals the trigger
 *   match 'contains' — the trigger appears anywhere in the message
 *
 * Storage: lazily created under the guild's config as `responders`:
 *   { [trigger]: { trigger, match: 'strict'|'contains', reply?, embed?,
 *                  deleteTrigger, selfDestruct, mention?, addRole?, removeRole?,
 *                  channel?, uses, by, at } }
 * (db.js defaults can't be edited, so the key is created on first use.)
 *
 * Wiring: src/commands/responders.js exports an `events` map that
 * lib/loader.js picks up automatically — no shared-file edits needed.
 * `register(client)` below is the manual equivalent; it is idempotent, and
 * handleMessage() itself guards with a WeakSet so a message is never
 * answered twice even if both paths end up attached.
 *
 * Respects NOVI's existing patterns:
 *   - never fires on bot / webhook messages, or in DMs (guild messages only)
 *   - never fires on messages that look like a command (prefix / @mention)
 *   - honours automod's exempt channels and exempt roles
 *   - replies reuse the {user} {server} … variables from lib/vars.js and
 *     saved /embed builds, exactly like custom commands
 */
const { Events, PermissionFlagsBits: P } = require('discord.js');
const db = require('./db');
const { fill } = require('./vars');
const kit = require('./embedkit');
const script = require('./noviscript');
const { prefix } = require('./theme');
const { isModuleOn } = require('./modules');

const MAX = 30; // responders per guild
const COOLDOWN_MS = 5000; // per person, per trigger
const lastUse = new Map(); // `${guildId}:${userId}:${trigger}` -> ms
const seen = new WeakSet(); // messages already answered (double-registration guard)

/** lazy per-guild store — created on first use, saved with the rest of the guild config */
function store(guildId) {
  const g = db.guild(guildId);
  return (g.responders ??= {});
}

/** trigger text is stored lowercase; 2-100 chars, one line, must not look like a command */
function validTrigger(t) {
  if (typeof t !== 'string') return false;
  const s = t.trim().toLowerCase();
  return s.length >= 2 && s.length <= 100 && !s.includes('\n') && !s.startsWith(prefix.toLowerCase());
}

/** first strict match wins, then first contains match (insertion order within each pass).
 *  Responders scoped to a channel only match in that channel. */
function find(all, content, channelId) {
  const text = content.toLowerCase();
  const trimmed = text.trim();
  const inScope = (r) => !r.channel || r.channel === channelId;
  for (const r of Object.values(all)) if (inScope(r) && r.match === 'strict' && trimmed === r.trigger) return r;
  for (const r of Object.values(all)) if (inScope(r) && r.match !== 'strict' && text.includes(r.trigger)) return r;
  return null;
}

/** is this message a bot command invocation? responders must not fire on those */
function looksLikeCommand(message, client) {
  const content = message.content ?? '';
  const lower = content.toLowerCase();
  if (lower.startsWith(prefix.toLowerCase())) return true;
  const mine = db.global().selfprefixes?.[message.author.id];
  if (mine && lower.startsWith(mine.toLowerCase())) return true;
  if (client?.user?.id && new RegExp(`^<@!?${client.user.id}>`).test(content)) return true;
  return false;
}

/** can the bot actually grant/remove this role? returns an error string or null */
function roleUsable(guild, roleId) {
  const me = guild.members.me;
  if (!me?.permissions.has(P.ManageRoles)) return 'i need the **Manage Roles** permission to grant or remove roles.';
  const role = guild.roles.cache.get(roleId);
  if (!role) return 'that role no longer exists.';
  if (role.managed) return `i can't assign <@&${roleId}> — it's managed by an integration.`;
  if (role.position >= me.roles.highest.position) return `i can't manage <@&${roleId}> — it sits above my highest role.`;
  return null;
}

/** one-line summary for /responder list and confirmations */
function summarize(r) {
  const bits = [];
  if (r.reply) bits.push(`“${r.reply.replace(/\s+/g, ' ').slice(0, 60)}${r.reply.length > 60 ? '…' : ''}”`);
  if (r.embed) bits.push(`embed \`${r.embed}\``);
  if (r.deleteTrigger) bits.push('deletes trigger');
  if (r.selfDestruct) bits.push(`self-destruct ${r.selfDestruct}s`);
  if (r.mention) bits.push('pings user');
  if (r.addRole) bits.push(`+<@&${r.addRole}>`);
  if (r.removeRole) bits.push(`−<@&${r.removeRole}>`);
  if (r.channel) bits.push(`<#${r.channel}>`);
  return bits.join(' ・ ') || 'no reply set';
}

/** build the reply payload (text and/or saved embed), like custom commands do.
 *  `message` is the trigger message — it supplies {channel.*} {message.*} {arg.*}. */
function buildReply(r, member, guild, message = null) {
  const payload = { failIfNotFound: false, allowedMentions: r.mention ? { parse: ['users'] } : { parse: [] } };
  const extra = message ? { channel: message.channel, message } : {};
  // Batch 2 scripting: a reply written as a {script} renders as one
  // (plain text is untouched — isScript() is false for {user} variables).
  // A broken script falls back to the plain fill() below; a saved embed
  // on the responder still wins over the script.
  if (r.reply && !r.embed && script.isScript(r.reply)) {
    try {
      const out = script.render(r.reply, member, {}, { guild, channel: message?.channel ?? null });
      return { failIfNotFound: false, ...out.payload, allowedMentions: out.payload.allowedMentions ?? payload.allowedMentions };
    } catch { /* fall through to plain text */ }
  }
  if (r.reply) payload.content = fill(r.reply, member, extra).slice(0, 1900);
  if (r.embed) {
    const saved = db.guild(guild.id).embeds?.[r.embed];
    if (saved && !kit.isEmpty(saved)) payload.embeds = [kit.toEmbed(saved, member, extra)];
  }
  return payload;
}

/** the message listener — returns true when a responder fired */
async function handleMessage(client, message) {
  try {
    if (!message.guild || message.author?.bot || message.webhookId) return false;
    if (!isModuleOn(message.guild.id, 'autoresponders')) return false; // Batch 2 module gate
    if (seen.has(message)) return false;
    const content = message.content ?? '';
    if (!content.trim()) return false;
    if (looksLikeCommand(message, client)) return false;

    const g = db.guild(message.guild.id);
    // respect automod's existing exemptions
    const am = g.automod ?? {};
    if (am.exemptChannels?.includes(message.channelId)) return false;
    if (am.exemptRoles?.length && message.member?.roles.cache.some((r) => am.exemptRoles.includes(r.id))) return false;

    const r = find(g.responders ?? {}, content, message.channelId);
    if (!r) return false;
    const key = `${message.guild.id}:${message.author.id}:${r.trigger}`;
    if (Date.now() - (lastUse.get(key) ?? 0) < COOLDOWN_MS) return false;
    lastUse.set(key, Date.now());
    seen.add(message);

    // role grant / remove (best effort — a missing permission never blocks the reply)
    let member = message.member;
    if ((r.addRole || r.removeRole) && !member) {
      member = await message.guild.members.fetch(message.author.id).catch(() => null);
    }
    if (member) {
      if (r.addRole) await member.roles.add(r.addRole).catch(() => {});
      if (r.removeRole) await member.roles.remove(r.removeRole).catch(() => {});
    }

    const who = member ?? { user: message.author, guild: message.guild };
    const payload = buildReply(r, who, message.guild, message);
    if (!payload.content && !payload.embeds) return false;
    // when the trigger message is deleted, send as a plain message instead
    // of a reply — otherwise the reply dangles as a quote of a deleted message
    const sent = r.deleteTrigger
      ? await message.channel.send(payload).catch(() => null)
      : await message.reply(payload).catch(() => null);
    if (!sent) return false;

    if (r.deleteTrigger) await message.delete().catch(() => {});
    if (r.selfDestruct > 0) setTimeout(() => sent.delete().catch(() => {}), r.selfDestruct * 1000);

    r.uses = (r.uses ?? 0) + 1;
    db.save();
    return true;
  } catch {
    return false;
  }
}

/**
 * Manual wiring (the loader's `events` export is the path actually used).
 * Idempotent — calling it twice, or using it alongside the events export,
 * will not attach a second listener.
 */
function register(client) {
  if (!client || client._noviResponders) return false;
  client._noviResponders = true;
  client.on(Events.MessageCreate, (message) => { handleMessage(client, message); });
  return true;
}

module.exports = { MAX, COOLDOWN_MS, store, validTrigger, find, buildReply, summarize, roleUsable, handleMessage, register };
