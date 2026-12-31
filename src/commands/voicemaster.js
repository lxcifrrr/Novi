/** temporary voice rooms: join the "create" channel, get your own room; it disappears when empty
 * Batch 2 extras: random room, join role, music mode, follow, shield,
 * name blacklist, custom interface embed + overflow / private categories.
 * All state lives lazily under db.guild(id).voice — no db.js defaults touched. */
const {
  SlashCommandBuilder, Events, ChannelType, MessageFlags, PermissionFlagsBits: P,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AuditLogEvent,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { clean } = require('../lib/text');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');

const eph = MessageFlags.Ephemeral;
const creating = new Set(); // stops one person spawning two rooms during a fast double join
const followMoving = new Set(); // follower ids mid-follow-move (never spawn them a room)
const OVERFLOW_AT = 45; // Discord caps a category at 50 channels — spill over before that
const FOLLOW_DELAY_MS = 900; // let a followed member finish landing (e.g. in their new room) first
const MAX_BLACKLIST = 50;

const roomsOf = (gid) => db.guild(gid).voice.rooms;

/** lazily backfill every Batch 2 field — old guilds only have creator/category/rooms */
function ensureVoice(v) {
  v.rooms ??= {};
  v.randomChannel ??= null; // voice channel id: join it -> moved to a random public voice channel
  v.joinRole ??= null; // role id: granted while in a VoiceMaster room, removed on leave
  v.follows ??= {}; // follower user id -> target user id
  v.shield ??= { roles: [], members: [] }; // kick/disconnect protection in VoiceMaster rooms
  v.nameBlacklist ??= []; // lowercased words blocked in VoiceMaster room names
  v.overflowCategory ??= null; // category id: new rooms spill here once the main category is nearly full
  v.privateCategory ??= null; // category id: locked rooms move here, unlocked rooms move back
  v.interface ??= { ...DEFAULT_INTERFACE, channel: null, message: null };
  return v;
}

const DEFAULT_INTERFACE = {
  title: 'VoiceMaster',
  description: 'Join the create channel to get your own room, then use the buttons below to control it.',
  color: null, // null = NOVI violet
};

const parseHex = (raw) => {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(raw ?? '').trim());
  return m ? `#${m[1].toLowerCase()}` : null;
};
const hexToInt = (hex) => (hex ? parseInt(hex.slice(1), 16) : colors.main);

// ---------- name blacklist ----------
const findBlacklisted = (name, list) => {
  const low = String(name ?? '').toLowerCase();
  return (list ?? []).find((w) => w && low.includes(String(w).toLowerCase())) ?? null;
};
const sanitizeRoomName = (name, list) => {
  let out = String(name ?? '');
  for (const w of list ?? []) {
    if (!w) continue;
    out = out.replace(new RegExp(String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
  }
  out = out.replace(/\s+/g, ' ').trim();
  return out || 'room';
};

// ---------- shield ----------
const isShielded = (guild, member, v) => {
  if (!member) return false;
  const s = v.shield ?? { roles: [], members: [] };
  if (s.members.includes(member.id)) return true;
  const roles = member.roles?.cache ? [...member.roles.cache.keys()] : (member.roles ?? []);
  return roles.some((r) => s.roles.includes(typeof r === 'string' ? r : r.id));
};
/** resolve "@Role", "@user", an id, or a role/member name typed as text */
function resolveShieldTarget(guild, raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let m = s.match(/^<@&([\w-]+)>$/);
  if (m) return { kind: 'role', id: m[1], label: guild.roles.cache.get(m[1])?.name ?? m[1] };
  m = s.match(/^<@!?([\w-]+)>$/);
  if (m) return { kind: 'member', id: m[1], label: guild.members.cache.get(m[1])?.displayName ?? m[1] };
  m = s.match(/^(\d{15,25})$/);
  if (m) {
    if (guild.roles.cache.has(m[1])) return { kind: 'role', id: m[1], label: guild.roles.cache.get(m[1]).name };
    if (guild.members.cache.has(m[1])) return { kind: 'member', id: m[1], label: guild.members.cache.get(m[1]).displayName };
    return { kind: 'member', id: m[1], label: m[1] };
  }
  const low = s.toLowerCase();
  const role = [...guild.roles.cache.values()].find((r) => r.name.toLowerCase() === low);
  if (role) return { kind: 'role', id: role.id, label: role.name };
  const mem = [...guild.members.cache.values()]
    .find((x) => (x.displayName ?? x.user?.username ?? '').toLowerCase() === low || (x.user?.username ?? '').toLowerCase() === low);
  if (mem) return { kind: 'member', id: mem.id, label: mem.displayName ?? mem.user?.username };
  return null;
}

// ---------- categories ----------
function parentFor(v, guild, locked) {
  if (locked && v.privateCategory) {
    const priv = guild.channels.cache.get(v.privateCategory);
    if (priv) return priv.id;
  }
  const main = v.category ? guild.channels.cache.get(v.category) : null;
  if (!main) return undefined;
  if (v.overflowCategory) {
    const count = [...guild.channels.cache.values()].filter((ch) => ch.parentId === main.id).length;
    if (count >= OVERFLOW_AT) {
      const over = guild.channels.cache.get(v.overflowCategory);
      if (over) return over.id;
    }
  }
  return main.id;
}

// ---------- random room ----------
function canEveryoneConnect(ch, guild) {
  try {
    const perms = ch.permissionsFor?.(guild.roles?.everyone);
    return perms ? perms.has([P.ViewChannel, P.Connect]) : true;
  } catch { return true; }
}
function publicVoiceChannels(guild, v) {
  return [...guild.channels.cache.values()].filter((ch) =>
    ch.type === ChannelType.GuildVoice
    && ch.id !== v.creator && ch.id !== v.randomChannel && !v.rooms[ch.id]
    && ch.id !== guild.afkChannelId
    && (ch.userLimit == null || ch.userLimit === 0 || (ch.members?.size ?? 0) < ch.userLimit)
    && canEveryoneConnect(ch, guild));
}

// ---------- music mode ----------
async function setMusicMode(guild, vc, room, on) {
  room.music = on;
  room.muted ??= [];
  if (on) {
    for (const m of vc.members.values()) {
      if (m.id === room.owner || m.user?.bot) continue;
      if (!m.voice?.serverMute) await m.voice.setMute(true).catch(() => {});
      if (!room.muted.includes(m.id)) room.muted.push(m.id);
    }
  } else {
    for (const id of [...room.muted]) {
      const m = vc.members.get(id) ?? await guild.members.fetch(id).catch(() => null);
      if (m?.voice?.serverMute) await m.voice.setMute(false).catch(() => {});
    }
    room.muted = [];
  }
  db.save();
}

// ---------- join role ----------
async function syncJoinRole(guild, member, inVm, v) {
  if (!v.joinRole || !member) return;
  const role = guild.roles.cache.get(v.joinRole);
  if (!role) return;
  const has = member.roles.cache?.has(v.joinRole);
  if (inVm && !has) await member.roles.add(role, 'VoiceMaster join role').catch(() => {});
  if (!inVm && has) await member.roles.remove(role, 'left VoiceMaster rooms').catch(() => {});
}

// ---------- room lock / unlock (shared by the command and the panel buttons) ----------
async function doLock(v, guild, vc, room) {
  await vc.permissionOverwrites.edit(guild.roles.everyone, { Connect: false });
  if (v.privateCategory && guild.channels.cache.get(v.privateCategory)) {
    await vc.setParent(v.privateCategory).catch(() => {});
  }
  return '🔒 your room is locked';
}
async function doUnlock(v, guild, vc, room) {
  await vc.permissionOverwrites.edit(guild.roles.everyone, { Connect: null });
  const parent = parentFor(v, guild, false);
  if (parent && vc.parentId !== parent) await vc.setParent(parent).catch(() => {});
  return '🔓 your room is open';
}

// ---------- interface embed / panel ----------
function interfaceEmbed(v, guild) {
  const it = v.interface ?? DEFAULT_INTERFACE;
  const lines = [it.description, ''];
  if (v.creator) {
    const c = guild.channels.cache.get(v.creator);
    if (c) lines.push(`**create** ・ join ${c} to get your own room`);
  }
  if (v.randomChannel) {
    const c = guild.channels.cache.get(v.randomChannel);
    if (c) lines.push(`**random** ・ join ${c} to land in a random public voice channel`);
  }
  if (v.joinRole) {
    const r = guild.roles.cache.get(v.joinRole);
    if (r) lines.push(`**in voice** ・ members in a room get ${r}`);
  }
  lines.push('', `-# control your room with the buttons below ・ \`${'n!'}voicemaster help\` for every command`);
  return new EmbedBuilder().setColor(hexToInt(it.color)).setTitle(it.title)
    .setDescription(lines.join('\n').trimEnd()).setFooter({ text: 'Novi · VoiceMaster' });
}
const interfaceRow = () => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('vm:lock').setLabel('Lock').setEmoji('🔒').setStyle(ButtonStyle.Secondary),
  new ButtonBuilder().setCustomId('vm:unlock').setLabel('Unlock').setEmoji('🔓').setStyle(ButtonStyle.Secondary),
  new ButtonBuilder().setCustomId('vm:music').setLabel('Music').setEmoji('🎵').setStyle(ButtonStyle.Secondary),
  new ButtonBuilder().setCustomId('vm:claim').setLabel('Claim').setEmoji('👑').setStyle(ButtonStyle.Secondary),
  new ButtonBuilder().setCustomId('vm:delete').setLabel('Delete').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
);

// ---------- events ----------
async function dropIfEmpty(guild, channelId) {
  const rooms = roomsOf(guild.id);
  if (!rooms[channelId]) return;
  const ch = guild.channels.cache.get(channelId);
  if (!ch) { delete rooms[channelId]; db.save(); return; }
  if (ch.members.size === 0) { await ch.delete('temporary voice room is empty').catch(() => {}); delete rooms[channelId]; db.save(); }
}

/** shield: if a protected member was disconnected from a VoiceMaster room by
 *  someone else (audit log says so, within the last 5s), put them back. */
async function maybeRestoreShielded(guild, member, oldChannelId, v) {
  if (typeof guild.fetchAuditLogs !== 'function') return;
  try {
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberDisconnect, limit: 3 });
    const entries = logs.entries?.values ? [...logs.entries.values()] : (Array.isArray(logs.entries) ? logs.entries : []);
    const hit = entries.find((e) =>
      e.target?.id === member.id && e.executor?.id && e.executor.id !== member.id
      && Date.now() - (e.createdTimestamp ?? 0) < 5000);
    if (!hit) return;
    await member.voice.setChannel(oldChannelId).catch(() => {});
  } catch { /* audit log unavailable — never yank someone back on a guess */ }
}

function scheduleFollow(guild, targetId, v) {
  const followers = Object.entries(v.follows ?? {}).filter(([, t]) => t === targetId).map(([f]) => f);
  if (!followers.length) return;
  setTimeout(async () => {
    if (!isModuleOn(guild.id, 'voicemaster')) return;
    const target = guild.members.cache.get(targetId) ?? await guild.members.fetch(targetId).catch(() => null);
    const dest = target?.voice?.channelId;
    if (!dest || dest === v.creator || dest === v.randomChannel) return; // let their own room finish spawning first
    for (const fid of followers) {
      if (fid === targetId || (v.follows ?? {})[targetId] === fid) continue; // no follow loops
      if (followMoving.has(fid)) continue;
      const follower = guild.members.cache.get(fid) ?? await guild.members.fetch(fid).catch(() => null);
      if (!follower?.voice?.channelId || follower.voice.channelId === dest) continue;
      followMoving.add(fid);
      try { await follower.voice.setChannel(dest).catch(() => {}); }
      finally { followMoving.delete(fid); }
    }
  }, FOLLOW_DELAY_MS);
}

const events = {
  [Events.VoiceStateUpdate]: async (client, oldS, newS) => {
    const guild = newS.guild;
    if (!isModuleOn(guild.id, 'voicemaster')) return; // Batch 2 module gate
    const v = ensureVoice(db.guild(guild.id).voice);
    const member = newS.member;
    const wasInVm = !!(oldS.channelId && v.rooms[oldS.channelId]);
    const isInVm = !!(newS.channelId && v.rooms[newS.channelId]);

    // shield: disconnected from a VoiceMaster room by someone else -> put them back
    if (wasInVm && !newS.channelId && member && isShielded(guild, member, v)) {
      await maybeRestoreShielded(guild, member, oldS.channelId, v);
    }
    if (oldS.channelId && oldS.channelId !== newS.channelId) await dropIfEmpty(guild, oldS.channelId);

    // join role: granted in a VoiceMaster room, removed when you leave the last one
    // (runs before the random-room early return, so leaving a room for the random room still removes it)
    if (member && !member.user?.bot && wasInVm !== isInVm) await syncJoinRole(guild, member, isInVm, v);

    // random room: join it -> land in a random public voice channel
    if (v.randomChannel && newS.channelId === v.randomChannel && member && !member.user?.bot) {
      const picks = publicVoiceChannels(guild, v);
      if (picks.length) {
        const pick = picks[Math.floor(Math.random() * picks.length)];
        await member.voice.setChannel(pick.id).catch(() => {});
      }
      return; // the move (or staying put) fires its own event
    }

    // join-to-create (unchanged behaviour, plus blacklist + category spillover)
    if (v.creator && newS.channelId === v.creator && member && !member.user?.bot && !creating.has(member.id) && !followMoving.has(member.id)) {
      creating.add(member.id);
      try {
        if (Object.values(v.rooms).some((r) => r.owner === member.id && guild.channels.cache.has(r.id))) { // already has a room -> move there
          const mine = Object.entries(v.rooms).find(([id, r]) => r.owner === member.id && guild.channels.cache.has(id));
          if (mine) return void (await member.voice.setChannel(mine[0]).catch(() => {}));
        }
        const baseName = sanitizeRoomName(clean(member.displayName, 'room').slice(0, 20), v.nameBlacklist);
        const ch = await guild.channels.create({
          name: `${baseName}'s room`, type: ChannelType.GuildVoice,
          parent: parentFor(v, guild, false), reason: 'temporary voice room',
          permissionOverwrites: [{ id: member.id, allow: [P.ViewChannel, P.Connect, P.Speak, P.MoveMembers] }],
        });
        v.rooms[ch.id] = { id: ch.id, owner: member.id, music: false, muted: [] }; db.save();
        await member.voice.setChannel(ch).catch(async () => { await ch.delete().catch(() => {}); delete v.rooms[ch.id]; db.save(); });
        await syncJoinRole(guild, member, true, v);
      } catch (e) { console.error('[voicemaster]', e.message); }
      finally { creating.delete(member.id); }
      return;
    }

    // music mode: anyone joining a music room (except the owner) gets server-muted
    if (isInVm && member && !member.user?.bot) {
      const room = v.rooms[newS.channelId];
      if (room?.music && member.id !== room.owner && !member.voice?.serverMute) {
        await member.voice.setMute(true).catch(() => {});
        room.muted ??= [];
        if (!room.muted.includes(member.id)) room.muted.push(member.id);
        db.save();
      }
    }

    // follow: the followed member switched channels -> move their followers after them
    if (newS.channelId && newS.channelId !== oldS.channelId && member && !member.user?.bot) {
      scheduleFollow(guild, member.id, v);
    }
  },
  [Events.ClientReady]: async (client) => {
    for (const guild of client.guilds.cache.values()) for (const id of Object.keys(roomsOf(guild.id))) await dropIfEmpty(guild, id);
  },
};

// ---------- commands ----------
const named = (s, name, desc) => s.setName(name).setDescription(desc);
const staffOnly = async (i, perm, label) => {
  if (!i.member.permissions.has(perm)) {
    await i.reply({ embeds: [embeds.error(`you need **${label}** for this.`)], flags: eph });
    return false;
  }
  return true;
};
const chanOpt = (o, name, desc, type) => o.setName(name).setDescription(desc).addChannelTypes(type);

const commands = [
  {
    shortcuts: { vclimit: 'limit', vclock: 'lock', vcunlock: 'unlock', vcname: 'name', vctransfer: 'transfer', vcclaim: 'claim', vcdelete: 'delete', vcmusic: 'music', vckick: 'kick' },
    slash: false,
    data: new SlashCommandBuilder().setName('voicemaster').setDescription('your temporary voice room')
      .addSubcommand((s) => named(s, 'setup', '(staff) create the "join to create" channel'))
      .addSubcommand((s) => named(s, 'limit', 'set a user limit (0 = unlimited)').addIntegerOption((o) => o.setName('users').setDescription('0-99').setMinValue(0).setMaxValue(99).setRequired(true)))
      .addSubcommand((s) => named(s, 'lock', 'stop new people joining your room'))
      .addSubcommand((s) => named(s, 'unlock', 'let people join your room again'))
      .addSubcommand((s) => named(s, 'name', 'rename your room').addStringOption((o) => o.setName('name').setDescription('the new name').setRequired(true).setMaxLength(30)))
      .addSubcommand((s) => named(s, 'transfer', 'hand your room to someone in it').addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
      .addSubcommand((s) => named(s, 'claim', 'take over a room whose owner left'))
      .addSubcommand((s) => named(s, 'delete', 'delete your room'))
      .addSubcommand((s) => named(s, 'music', 'music mode: mute everyone in your room except you').addStringOption((o) => o.setName('mode').setDescription('on or off').setRequired(true).addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' })))
      .addSubcommand((s) => named(s, 'kick', 'disconnect someone from your room').addUserOption((o) => o.setName('user').setDescription('who').setRequired(true)))
      .addSubcommand((s) => named(s, 'follow', 'follow a member into voice — move with them when they switch').addUserOption((o) => o.setName('user').setDescription('who to follow').setRequired(true)))
      .addSubcommand((s) => named(s, 'unfollow', 'stop following a member (or everyone, if no one is named)').addUserOption((o) => o.setName('user').setDescription('who to stop following')))
      .addSubcommand((s) => named(s, 'following', 'see who you follow and who follows you'))
      .addSubcommandGroup((g) => g.setName('random').setDescription('the random room: join it to land in a random public voice channel')
        .addSubcommand((s) => named(s, 'set', '(staff) set the random room channel').addChannelOption((o) => chanOpt(o, 'channel', 'voice channel to use as the random room', ChannelType.GuildVoice).setRequired(true)))
        .addSubcommand((s) => named(s, 'remove', '(staff) turn the random room off'))
        .addSubcommand((s) => named(s, 'show', 'see the random room and how many public channels it can pick from')))
      .addSubcommandGroup((g) => g.setName('joinrole').setDescription('a role granted while someone is in a VoiceMaster room')
        .addSubcommand((s) => named(s, 'set', '(staff) set the join role').addRoleOption((o) => o.setName('role').setDescription('the role to hand out').setRequired(true)))
        .addSubcommand((s) => named(s, 'remove', '(staff) turn the join role off'))
        .addSubcommand((s) => named(s, 'show', 'see the join role')))
      .addSubcommandGroup((g) => g.setName('shield').setDescription('kick/disconnect protection for a role or member in VoiceMaster rooms')
        .addSubcommand((s) => named(s, 'add', '(staff) shield a role or member').addStringOption((o) => o.setName('target').setDescription('@role, @user, id or name').setRequired(true).setMaxLength(100)))
        .addSubcommand((s) => named(s, 'remove', '(staff) unshield a role or member').addStringOption((o) => o.setName('target').setDescription('@role, @user, id or name').setRequired(true).setMaxLength(100)))
        .addSubcommand((s) => named(s, 'list', 'see everything shielded'))
        .addSubcommand((s) => named(s, 'clear', '(staff) remove all shields')))
      .addSubcommandGroup((g) => g.setName('blacklist').setDescription('words blocked in VoiceMaster room names')
        .addSubcommand((s) => named(s, 'add', '(staff) block a word in room names').addStringOption((o) => o.setName('word').setDescription('the word to block').setRequired(true).setMaxLength(30)))
        .addSubcommand((s) => named(s, 'remove', '(staff) unblock a word').addStringOption((o) => o.setName('word').setDescription('the word to unblock').setRequired(true).setMaxLength(30)))
        .addSubcommand((s) => named(s, 'list', 'see every blocked word'))
        .addSubcommand((s) => named(s, 'clear', '(staff) unblock every word')))
      .addSubcommandGroup((g) => g.setName('category').setDescription('overflow and private categories for VoiceMaster rooms')
        .addSubcommand((s) => named(s, 'overflow', '(staff) set the overflow category').addChannelOption((o) => chanOpt(o, 'category', 'category new rooms spill into when the main one is nearly full', ChannelType.GuildCategory).setRequired(true)))
        .addSubcommand((s) => named(s, 'overflowremove', '(staff) stop using an overflow category'))
        .addSubcommand((s) => named(s, 'private', '(staff) set the private category for locked rooms').addChannelOption((o) => chanOpt(o, 'category', 'category locked rooms move to', ChannelType.GuildCategory).setRequired(true)))
        .addSubcommand((s) => named(s, 'privateremove', '(staff) stop using a private category'))
        .addSubcommand((s) => named(s, 'show', 'see the main, overflow and private categories')))
      .addSubcommandGroup((g) => g.setName('interface').setDescription('the VoiceMaster panel embed')
        .addSubcommand((s) => named(s, 'set', '(staff) edit the panel embed — colour, then title in "quotes", then description')
          .addStringOption((o) => o.setName('colour').setDescription('hex colour, e.g. #9b7bff').setMaxLength(7))
          .addStringOption((o) => o.setName('title').setDescription('panel title — use "quotes" if it has spaces').setMaxLength(100))
          .addStringOption((o) => o.setName('description').setDescription('panel text').setMaxLength(500)))
        .addSubcommand((s) => named(s, 'show', 'preview the panel embed'))
        .addSubcommand((s) => named(s, 'post', '(staff) post the panel with its buttons').addChannelOption((o) => chanOpt(o, 'channel', 'where to post it (default: this channel)', ChannelType.GuildText)))
        .addSubcommand((s) => named(s, 'reset', '(staff) reset the panel embed to the default')))
      .addSubcommand((s) => s.setName('help').setDescription('show the VoiceMaster help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      const grp = i.options.getSubcommandGroup?.(false) ?? i.options.getSubcommandGroup?.() ?? null;
      const v = ensureVoice(db.guild(i.guild.id).voice);
      if (sub === 'help') return openCmdHelp(i, client, 'voicemaster');

      if (sub === 'setup') {
        if (!i.member.permissions.has(P.ManageChannels)) return i.reply({ embeds: [embeds.error('you need **Manage Channels** for this.')], flags: eph });
        await i.deferReply();
        try {
          const cat = await i.guild.channels.create({ name: 'Voice Rooms', type: ChannelType.GuildCategory });
          const make = await i.guild.channels.create({ name: '➕ create a room', type: ChannelType.GuildVoice, parent: cat.id });
          v.category = cat.id; v.creator = make.id; db.save();
          return i.editReply({ embeds: [embeds.success(`done! join ${make} to get your own room ♡\n-# i need **Manage Channels** + **Move Members** for this to work\n-# extras: \`n!voicemaster random set #channel\` · \`n!voicemaster joinrole set @role\` · \`n!voicemaster interface post\``)] });
        } catch { return i.editReply({ embeds: [embeds.error("i couldn't create the channels — check my **Manage Channels** permission.")] }); }
      }

      // ---------- staff groups ----------
      if (grp === 'random') {
        if (sub === 'show') {
          const ch = v.randomChannel ? i.guild.channels.cache.get(v.randomChannel) : null;
          const picks = v.randomChannel ? publicVoiceChannels(i.guild, v).length : 0;
          return i.reply({ embeds: [embeds.base(ch ? `**random room** ・ ${ch}\n-# ${picks} public voice channel${picks === 1 ? '' : 's'} to pick from` : 'no random room set — use `n!voicemaster random set #channel`', '🎲 Random room')], flags: eph });
        }
        if (!(await staffOnly(i, P.ManageChannels, 'Manage Channels'))) return;
        if (sub === 'set') {
          const ch = i.options.getChannel('channel', true);
          if (ch.id === v.creator) return i.reply({ embeds: [embeds.error("that channel is the 'create a room' channel — pick a different one.")], flags: eph });
          v.randomChannel = ch.id; db.save();
          return i.reply({ embeds: [embeds.success(`random room set to ${ch}\n-# anyone joining it is moved to a random public voice channel`)] });
        }
        if (sub === 'remove') {
          if (!v.randomChannel) return i.reply({ embeds: [embeds.warn('there is no random room set.')], flags: eph });
          v.randomChannel = null; db.save();
          return i.reply({ embeds: [embeds.success('random room turned off')] });
        }
      }

      if (grp === 'joinrole') {
        if (sub === 'show') {
          const role = v.joinRole ? i.guild.roles.cache.get(v.joinRole) : null;
          return i.reply({ embeds: [embeds.base(role ? `**join role** ・ ${role}\n-# granted while a member is in a VoiceMaster room, removed when they leave` : 'no join role set — use `n!voicemaster joinrole set @role`', '🎭 Join role')], flags: eph });
        }
        if (!(await staffOnly(i, P.ManageRoles, 'Manage Roles'))) return;
        if (sub === 'set') {
          const role = i.options.getRole('role', true);
          if (role.id === i.guild.id) return i.reply({ embeds: [embeds.error("i can't hand out @everyone as a join role.")], flags: eph });
          v.joinRole = role.id; db.save();
          return i.reply({ embeds: [embeds.success(`join role set to ${role}\n-# granted while a member is in a VoiceMaster room, removed when they leave`)] });
        }
        if (sub === 'remove') {
          if (!v.joinRole) return i.reply({ embeds: [embeds.warn('there is no join role set.')], flags: eph });
          v.joinRole = null; db.save();
          return i.reply({ embeds: [embeds.success('join role turned off')] });
        }
      }

      if (grp === 'shield') {
        if (sub === 'list') {
          const s = v.shield;
          const lines = [
            ...(s.roles.map((id) => `🛡️ <@&${id}>`).sort()),
            ...(s.members.map((id) => `🛡️ <@${id}>`).sort()),
          ];
          return i.reply({ embeds: [embeds.base(lines.length ? lines.join('\n') : 'nothing is shielded yet — use `n!voicemaster shield add @role` or `@user`', '🛡️ Shield')], flags: eph });
        }
        if (!(await staffOnly(i, P.ManageChannels, 'Manage Channels'))) return;
        if (sub === 'clear') {
          v.shield = { roles: [], members: [] }; db.save();
          return i.reply({ embeds: [embeds.success('all shields removed')] });
        }
        const target = resolveShieldTarget(i.guild, i.options.getString('target', true));
        if (!target) return i.reply({ embeds: [embeds.error("i couldn't find that role or member — mention them, use their id, or type their exact name.")], flags: eph });
        const list = target.kind === 'role' ? v.shield.roles : v.shield.members;
        if (sub === 'add') {
          if (list.includes(target.id)) return i.reply({ embeds: [embeds.warn(`${target.kind === 'role' ? `<@&${target.id}>` : `<@${target.id}>`} is already shielded.`)], flags: eph });
          list.push(target.id); db.save();
          return i.reply({ embeds: [embeds.success(`${target.kind === 'role' ? `<@&${target.id}>` : `<@${target.id}>`} is now shielded\n-# they can't be kicked from a VoiceMaster room, and if someone disconnects them I'll put them back`)] });
        }
        if (sub === 'remove') {
          const idx = list.indexOf(target.id);
          if (idx === -1) return i.reply({ embeds: [embeds.warn(`${target.kind === 'role' ? `<@&${target.id}>` : `<@${target.id}>`} isn't shielded.`)], flags: eph });
          list.splice(idx, 1); db.save();
          return i.reply({ embeds: [embeds.success(`${target.kind === 'role' ? `<@&${target.id}>` : `<@${target.id}>`} is no longer shielded`)] });
        }
      }

      if (grp === 'blacklist') {
        if (sub === 'list') {
          return i.reply({ embeds: [embeds.base(v.nameBlacklist.length ? v.nameBlacklist.map((w) => `🚫 \`${w}\``).join('\n') : 'no words blocked yet — use `n!voicemaster blacklist add <word>`', '🚫 Name blacklist')], flags: eph });
        }
        if (!(await staffOnly(i, P.ManageChannels, 'Manage Channels'))) return;
        if (sub === 'clear') {
          v.nameBlacklist = []; db.save();
          return i.reply({ embeds: [embeds.success('name blacklist cleared')] });
        }
        const word = i.options.getString('word', true).toLowerCase().trim();
        if (sub === 'add') {
          if (v.nameBlacklist.includes(word)) return i.reply({ embeds: [embeds.warn(`\`${word}\` is already blocked.`)], flags: eph });
          if (v.nameBlacklist.length >= MAX_BLACKLIST) return i.reply({ embeds: [embeds.error(`the blacklist is full (${MAX_BLACKLIST} words) — remove one first.`)], flags: eph });
          v.nameBlacklist.push(word); db.save();
          return i.reply({ embeds: [embeds.success(`\`${word}\` is now blocked in VoiceMaster room names`)] });
        }
        if (sub === 'remove') {
          const idx = v.nameBlacklist.indexOf(word);
          if (idx === -1) return i.reply({ embeds: [embeds.warn(`\`${word}\` isn't blocked.`)], flags: eph });
          v.nameBlacklist.splice(idx, 1); db.save();
          return i.reply({ embeds: [embeds.success(`\`${word}\` is no longer blocked`)] });
        }
      }

      if (grp === 'category') {
        if (sub === 'show') {
          const fmt = (id) => (id ? (i.guild.channels.cache.get(id)?.toString() ?? `<#${id}>`) : 'not set');
          return i.reply({ embeds: [embeds.base(`**main** ・ ${fmt(v.category)}\n**overflow** ・ ${fmt(v.overflowCategory)}\n-# new rooms spill here once the main category has ${OVERFLOW_AT} channels\n**private** ・ ${fmt(v.privateCategory)}\n-# locked rooms move here, unlocked rooms move back`, '📁 VoiceMaster categories')], flags: eph });
        }
        if (!(await staffOnly(i, P.ManageChannels, 'Manage Channels'))) return;
        if (sub === 'overflow') {
          const cat = i.options.getChannel('category', true);
          if (cat.id === v.category) return i.reply({ embeds: [embeds.error("that's already the main category — pick a different one.")], flags: eph });
          v.overflowCategory = cat.id; db.save();
          return i.reply({ embeds: [embeds.success(`overflow category set to **${cat.name}**\n-# new rooms spill here once the main category has ${OVERFLOW_AT} channels`)] });
        }
        if (sub === 'overflowremove') {
          if (!v.overflowCategory) return i.reply({ embeds: [embeds.warn('there is no overflow category set.')], flags: eph });
          v.overflowCategory = null; db.save();
          return i.reply({ embeds: [embeds.success('overflow category removed')] });
        }
        if (sub === 'private') {
          const cat = i.options.getChannel('category', true);
          if (cat.id === v.category) return i.reply({ embeds: [embeds.error("that's already the main category — pick a different one.")], flags: eph });
          v.privateCategory = cat.id; db.save();
          return i.reply({ embeds: [embeds.success(`private category set to **${cat.name}**\n-# locked rooms move here, unlocked rooms move back`)] });
        }
        if (sub === 'privateremove') {
          if (!v.privateCategory) return i.reply({ embeds: [embeds.warn('there is no private category set.')], flags: eph });
          v.privateCategory = null; db.save();
          return i.reply({ embeds: [embeds.success('private category removed')] });
        }
      }

      if (grp === 'interface') {
        if (sub === 'show') {
          return i.reply({ embeds: [interfaceEmbed(v, i.guild)], components: [interfaceRow()], flags: eph });
        }
        if (!(await staffOnly(i, P.ManageChannels, 'Manage Channels'))) return;
        if (sub === 'set') {
          const colour = i.options.getString('colour');
          const title = i.options.getString('title');
          const desc = i.options.getString('description');
          if (colour === null && title === null && desc === null) {
            return i.reply({ embeds: [embeds.warn('give me something to change — a colour, a title, or a description.'), ], flags: eph });
          }
          if (colour !== null) {
            const hex = parseHex(colour);
            if (!hex) return i.reply({ embeds: [embeds.error('that colour doesn\'t look right — use a hex colour like `#9b7bff`.')], flags: eph });
            v.interface.color = hex;
          }
          if (title !== null) v.interface.title = clean(title, 'VoiceMaster').slice(0, 100);
          if (desc !== null) v.interface.description = clean(desc, DEFAULT_INTERFACE.description).slice(0, 500);
          db.save();
          return i.reply({ embeds: [interfaceEmbed(v, i.guild)], components: [interfaceRow()] });
        }
        if (sub === 'post') {
          const channel = i.options.getChannel('channel') ?? i.channel;
          try {
            const msg = await channel.send({ embeds: [interfaceEmbed(v, i.guild)], components: [interfaceRow()] });
            v.interface.channel = channel.id; v.interface.message = msg.id; db.save();
            return i.reply({ embeds: [embeds.success(`panel posted in ${channel}`)], flags: eph });
          } catch { return i.reply({ embeds: [embeds.error("i couldn't post there — check I can see the channel and send messages in it.")], flags: eph }); }
        }
        if (sub === 'reset') {
          v.interface = { ...DEFAULT_INTERFACE, channel: null, message: null }; db.save();
          return i.reply({ embeds: [embeds.success('panel embed reset to the default')], flags: eph });
        }
      }

      // ---------- follow (anyone) ----------
      if (sub === 'follow') {
        const user = i.options.getUser('user', true);
        if (user.id === i.user.id) return i.reply({ embeds: [embeds.error("you can't follow yourself.")], flags: eph });
        if (user.bot) return i.reply({ embeds: [embeds.error("you can't follow a bot.")], flags: eph });
        v.follows[i.user.id] = user.id; db.save();
        return i.reply({ embeds: [embeds.success(`you're now following <@${user.id}>\n-# I'll move you with them when they switch voice channels (while you're in voice too)`)] });
      }
      if (sub === 'unfollow') {
        const user = i.options.getUser('user');
        if (user) {
          if (v.follows[i.user.id] !== user.id) return i.reply({ embeds: [embeds.warn(`you aren't following <@${user.id}>.`)], flags: eph });
          delete v.follows[i.user.id]; db.save();
          return i.reply({ embeds: [embeds.success(`you stopped following <@${user.id}>`)] });
        }
        if (!v.follows[i.user.id]) return i.reply({ embeds: [embeds.warn("you aren't following anyone.")], flags: eph });
        delete v.follows[i.user.id]; db.save();
        return i.reply({ embeds: [embeds.success('you stopped following')] });
      }
      if (sub === 'following') {
        const target = v.follows[i.user.id];
        const followers = Object.entries(v.follows).filter(([, t]) => t === i.user.id).map(([f]) => f);
        const lines = [
          target ? `**following** ・ <@${target}>` : 'following nobody',
          followers.length ? `**followed by** ・ ${followers.map((f) => `<@${f}>`).join(' ')}` : 'nobody follows you',
        ];
        return i.reply({ embeds: [embeds.base(lines.join('\n'), '👣 Following')], flags: eph });
      }

      // ---------- room commands (owner) ----------
      const vc = i.member.voice.channel, room = vc && v.rooms[vc.id];
      if (!room) return i.reply({ embeds: [embeds.warn("join one of your temporary voice rooms first (or use the 'create a room' channel).")], flags: eph });

      if (sub === 'claim') {
        if (vc.members.has(room.owner)) return i.reply({ embeds: [embeds.warn('the owner is still in the room.')], flags: eph });
        room.owner = i.user.id; db.save();
        return i.reply({ embeds: [embeds.success(`you're now the owner of **${vc.name}**`)] });
      }
      if (room.owner !== i.user.id) return i.reply({ embeds: [embeds.error('only the room owner can do that.')], flags: eph });

      try {
        if (sub === 'limit') { await vc.setUserLimit(i.options.getInteger('users', true)); return i.reply({ embeds: [embeds.success(`user limit set to **${i.options.getInteger('users')}**`)] }); }
        if (sub === 'lock') { return i.reply({ embeds: [embeds.success(await doLock(v, i.guild, vc, room))] }); }
        if (sub === 'unlock') { return i.reply({ embeds: [embeds.success(await doUnlock(v, i.guild, vc, room))] }); }
        if (sub === 'name') {
          const raw = i.options.getString('name', true);
          const hit = findBlacklisted(raw, v.nameBlacklist);
          if (hit) return i.reply({ embeds: [embeds.error(`you can't use **${hit}** in a room name.`)], flags: eph });
          const n = clean(raw, 'room').slice(0, 30);
          await vc.setName(n);
          return i.reply({ embeds: [embeds.success(`renamed to **${n}**`)] });
        }
        if (sub === 'transfer') {
          const to = i.options.getMember?.('user') ?? await i.guild.members.fetch(i.options.getUser('user', true).id).catch(() => null);
          if (!to || !vc.members.has(to.id) || to.user.bot) return i.reply({ embeds: [embeds.error('they need to be in your room (and not a bot).')], flags: eph });
          room.owner = to.id; db.save();
          return i.reply({ embeds: [embeds.success(`${to} is now the owner of **${vc.name}**`)] });
        }
        if (sub === 'music') {
          const on = i.options.getString('mode', true) === 'on';
          if (on === !!room.music) return i.reply({ embeds: [embeds.warn(`music mode is already ${on ? 'on' : 'off'} in this room.`)], flags: eph });
          await setMusicMode(i.guild, vc, room, on);
          return i.reply({ embeds: [embeds.success(on ? '🎵 music mode on — everyone except you is muted in this room' : '🎵 music mode off — everyone is unmuted')] });
        }
        if (sub === 'kick') {
          const target = i.options.getMember?.('user') ?? await i.guild.members.fetch(i.options.getUser('user', true).id).catch(() => null);
          if (!target || !vc.members.has(target.id)) return i.reply({ embeds: [embeds.error('they need to be in your room.')], flags: eph });
          if (target.id === i.user.id) return i.reply({ embeds: [embeds.error("you can't kick yourself — use `delete` to close the room.")], flags: eph });
          if (isShielded(i.guild, target, v)) return i.reply({ embeds: [embeds.error(`${target} is shielded — they can't be kicked from a VoiceMaster room.`)], flags: eph });
          if (target.voice.disconnect) await target.voice.disconnect().catch(() => {});
          else await target.voice.setChannel(null).catch(() => {});
          return i.reply({ embeds: [embeds.success(`${target} was disconnected from your room`)] });
        }
        if (sub === 'delete') { delete v.rooms[vc.id]; db.save(); await i.reply({ embeds: [embeds.make(colors.butter, 'deleting your room…')] }); return void (await vc.delete().catch(() => {})); }
      } catch (e) {
        return i.reply({ embeds: [embeds.error(e.status === 429 ? 'discord limits how often a channel can be changed — try again in a few minutes.' : "i couldn't change that room — check my permissions.")], flags: eph });
      }
    },
  },
];

// ---------- interface panel buttons ----------
const buttons = {
  vm: async (x, client) => {
    if (!isModuleOn(x.guildId, 'voicemaster')) {
      return x.reply({ embeds: [embeds.warn('the **VoiceMaster** module is turned off in this server — a staff member can turn it on with `n!setup`')], flags: eph });
    }
    const [, action] = String(x.customId).split(':');
    const v = ensureVoice(db.guild(x.guild.id).voice);
    const vc = x.member?.voice?.channel;
    const room = vc && v.rooms[vc.id];
    if (!room) return x.reply({ embeds: [embeds.warn("join one of your temporary voice rooms first, then use the panel buttons.")], flags: eph });
    try {
      if (action === 'claim') {
        if (vc.members.has(room.owner)) return x.reply({ embeds: [embeds.warn('the owner is still in the room.')], flags: eph });
        room.owner = x.user.id; db.save();
        return x.reply({ embeds: [embeds.success(`you're now the owner of **${vc.name}**`)], flags: eph });
      }
      if (room.owner !== x.user.id) return x.reply({ embeds: [embeds.error('only the room owner can use these buttons.')], flags: eph });
      if (action === 'lock') return x.reply({ embeds: [embeds.success(await doLock(v, x.guild, vc, room))], flags: eph });
      if (action === 'unlock') return x.reply({ embeds: [embeds.success(await doUnlock(v, x.guild, vc, room))], flags: eph });
      if (action === 'music') {
        await setMusicMode(x.guild, vc, room, !room.music);
        return x.reply({ embeds: [embeds.success(room.music ? '🎵 music mode on — everyone except you is muted in this room' : '🎵 music mode off — everyone is unmuted')], flags: eph });
      }
      if (action === 'delete') {
        delete v.rooms[vc.id]; db.save();
        await x.reply({ embeds: [embeds.make(colors.butter, 'deleting your room…')], flags: eph });
        return void (await vc.delete().catch(() => {}));
      }
      return x.reply({ embeds: [embeds.error('unknown button — try again in a bit.')], flags: eph });
    } catch {
      return x.reply({ embeds: [embeds.error("i couldn't do that — check my permissions.")], flags: eph });
    }
  },
};

module.exports = { category: 'community', commands, events, buttons };
module.exports._test = { ensureVoice, findBlacklisted, sanitizeRoomName, isShielded, resolveShieldTarget, parentFor, publicVoiceChannels, DEFAULT_INTERFACE, OVERFLOW_AT };
