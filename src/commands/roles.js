/**
 * /roles — self-assign role menus.
 *   /roles reaction create|add|remove   — react to get a role, un-react to lose it
 *   /roles button   create|add|remove   — click a button to toggle a role
 *   /roles dropdown create|add|remove   — pick roles from a select menu
 *   /roles list | /roles delete         — every menu in this server
 * Staff only (Manage Roles). Works with /slash, n!prefix and @NOVI.
 * Menus are stored under db.guild(id).roles.menus — see src/lib/roles.js.
 */
const { SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, MessageFlags, Events } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const roles = require('../lib/roles');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;

// ---------- option builders ----------
// Order matters for prefix use (src/lib/ctx.js parses positionally) AND for
// Discord, which requires required options before optional ones: the role
// comes first, then the channel, and title is last so it can swallow the
// rest of the line — `n!roles button create @Red #chan`,
// `n!roles reaction create @Red 🌸 #chan My title here`.
const channelOpt = (o) => o.setName('channel').setDescription('where to post the menu (default: this channel)')
  .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
const titleOpt = (o) => o.setName('title').setDescription('heading shown on the menu').setMaxLength(100);
const roleOpt = (o) => o.setName('role').setDescription('the role to hand out').setRequired(true);
const emojiOpt = (o, req = false) => o.setName('emoji').setDescription('emoji for this role — a unicode emoji or a custom emoji from this server')
  .setRequired(req).setMaxLength(64);
const labelOpt = (o) => o.setName('label').setDescription('button / menu text (default: the role name)').setMaxLength(80);
const messageOpt = (o) => o.setName('message').setDescription('the menu message id, or a link to the menu message').setRequired(true).setMaxLength(200);
const exclusiveOpt = (o) => o.setName('exclusive').setDescription('members can only hold one role from this menu');

const createOpts = (kind) => (s) => {
  s.setName('create').setDescription(`post a new ${kind} role menu`);
  s.addRoleOption(roleOpt);
  if (kind === 'reaction') {
    s.addStringOption((o) => emojiOpt(o, true));
  } else {
    s.addStringOption(emojiOpt);
    s.addStringOption(labelOpt);
  }
  s.addChannelOption(channelOpt);
  if (kind !== 'reaction') {
    s.addBooleanOption(exclusiveOpt);
    if (kind === 'dropdown') {
      s.addIntegerOption((o) => o.setName('min').setDescription('fewest roles someone must pick (default 0)').setMinValue(0).setMaxValue(25));
      s.addIntegerOption((o) => o.setName('max').setDescription('most roles someone can pick (default: all of them)').setMinValue(1).setMaxValue(25));
    }
  }
  s.addStringOption(titleOpt);
  return s;
};

const addOpts = (kind) => (s) => {
  s.setName('add').setDescription(`add a role to an existing ${kind} menu`);
  s.addStringOption(messageOpt);
  s.addRoleOption(roleOpt);
  if (kind === 'reaction') s.addStringOption((o) => emojiOpt(o, true));
  else { s.addStringOption(emojiOpt); s.addStringOption(labelOpt); }
  return s;
};

const removeOpts = (kind) => (s) => {
  s.setName('remove').setDescription(`take a role off an existing ${kind} menu`);
  s.addStringOption(messageOpt);
  s.addRoleOption(roleOpt);
  return s;
};

const group = (kind, desc) => (g) => g.setName(kind).setDescription(desc)
  .addSubcommand(createOpts(kind))
  .addSubcommand(addOpts(kind))
  .addSubcommand(removeOpts(kind));

const commands = [
  {
    slash: false,
    data: new SlashCommandBuilder().setName('roles').setDescription('self-assign role menus — reactions, buttons or a dropdown')
      .setDefaultMemberPermissions(P.ManageRoles)
      .addSubcommandGroup(group('reaction', 'roles via reactions — react to get one, un-react to lose it'))
      .addSubcommandGroup(group('button', 'roles via buttons — click to add or remove a role'))
      .addSubcommandGroup(group('dropdown', 'roles via a select menu — pick up to 25'))
      .addSubcommand((s) => s.setName('help').setDescription('show the role menus help page'))
      .addSubcommand((s) => s.setName('list').setDescription('see every role menu in this server'))
      .addSubcommand((s) => s.setName('delete').setDescription('remove a role menu (deletes its message too)').addStringOption(messageOpt)),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'roles');
      const grp = i.options.getSubcommandGroup(false);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)], flags: eph });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

      if (sub === 'list') return listMenus(i);
      if (sub === 'delete') return deleteMenu(i, bad, ok);
      if (sub === 'create') return createMenu(i, grp, bad, ok);
      if (sub === 'add') return addToMenu(i, grp, bad, ok);
      if (sub === 'remove') return removeFromMenu(i, grp, bad, ok);
    },
  },
];

// ---------- helpers ----------
function findMenu(i, bad) {
  const id = roles.parseMessageRef(i.options.getString('message', true));
  const menu = id ? roles.getMenu(i.guild.id, id) : null;
  if (!menu) { bad('i can\'t find a role menu with that message id — copy it from `/roles list`.'); return null; }
  return menu;
}

async function checkEmoji(i, kind, emoji, bad) {
  if (kind === 'reaction' && !emoji) { await bad('reaction menus need an emoji for each role.'); return false; }
  if (emoji) {
    const err = roles.validateEmoji(i.guild, emoji);
    if (err) { await bad(err); return false; }
  }
  return true;
}

// ---------- create ----------
async function createMenu(i, kind, bad, ok) {
  const channel = i.options.getChannel('channel') ?? i.channel;
  const role = i.options.getRole('role', true);
  const emoji = i.options.getString('emoji') ?? null;
  const label = i.options.getString('label') ?? null;
  const title = i.options.getString('title') ?? null;
  const exclusive = i.options.getBoolean('exclusive') ?? false;
  const min = i.options.getInteger('min') ?? 0;
  const max = i.options.getInteger('max') ?? null;

  const menus = roles.cfg(i.guild.id).menus;
  if (Object.keys(menus).length >= roles.MAX_MENUS) return bad(`this server already has ${roles.MAX_MENUS} role menus — delete one with \`/roles delete\` first.`);

  const me = await roles.botMember(i.guild);
  const perms = channel.permissionsFor?.(me);
  if (!perms?.has([P.ViewChannel, P.SendMessages])) return bad(`i can't send messages in ${channel}.`);
  if (kind === 'reaction' && !perms.has(P.AddReactions)) return bad(`i need the **add reactions** permission in ${channel} for reaction menus.`);

  const problem = await roles.validateRole(i.guild, role);
  if (problem) return bad(problem);
  if (!await checkEmoji(i, kind, emoji, bad)) return;
  if (max != null && min > max) return bad("min can't be bigger than max.");

  const menu = {
    id: null, guildId: i.guild.id, channelId: channel.id, kind,
    title, exclusive, min, max, createdBy: i.user.id,
    roles: [{ roleId: role.id, emoji, label }],
  };

  let sent;
  try {
    sent = await channel.send({ embeds: [roles.menuEmbed(menu, i.guild)] });
  } catch {
    return bad(`i couldn't post in ${channel} — check I can see it and send messages there.`);
  }
  menu.id = sent.id;
  menus[sent.id] = menu;
  db.save();

  try {
    await sent.edit(roles.renderMenu(menu, i.guild));
    if (kind === 'reaction') await sent.react(emoji);
  } catch {
    delete menus[sent.id];
    db.save();
    await sent.delete().catch(() => {});
    return bad(kind === 'reaction'
      ? `i couldn't add the ${emoji} reaction — is it a real emoji I can use?`
      : "i couldn't set up that menu — check the emoji is a real one I can use, then try again.");
  }

  return ok(`**${kind}** role menu posted in ${channel} — ${role} is on it.\n-# add more with \`/roles ${kind} add\` ・ see them all with \`/roles list\``);
}

// ---------- add ----------
async function addToMenu(i, kind, bad, ok) {
  const menu = findMenu(i, bad);
  if (!menu) return;
  if (menu.kind !== kind) return bad(`that menu is a **${menu.kind}** menu — use \`/roles ${menu.kind} add\` instead.`);
  const role = i.options.getRole('role', true);
  const emoji = i.options.getString('emoji') ?? null;
  const label = i.options.getString('label') ?? null;
  if (menu.roles.some((e) => e.roleId === role.id)) return bad(`${role} is already on that menu.`);
  if (menu.roles.length >= roles.LIMITS[kind]) return bad(`that menu is full (max ${roles.LIMITS[kind]} roles for ${kind} menus).`);
  const problem = await roles.validateRole(i.guild, role);
  if (problem) return bad(problem);
  if (!await checkEmoji(i, kind, emoji, bad)) return;

  menu.roles.push({ roleId: role.id, emoji, label });
  db.save();
  const msg = await roles.refreshMenu(i.client, menu);
  if (!msg) {
    if (!roles.getMenu(i.guild.id, menu.id)) return bad('that menu message is gone — it was deleted, so I removed the menu.');
    menu.roles.pop();
    db.save();
    return bad("i couldn't update that menu message right now — check the emoji is a real one I can use, then try again.");
  }
  if (kind === 'reaction') {
    try {
      await msg.react(emoji);
    } catch {
      menu.roles.pop();
      db.save();
      await roles.refreshMenu(i.client, menu);
      return bad(`i couldn't add the ${emoji} reaction — is it a real emoji I can use?`);
    }
  }
  return ok(`${role} added to the [${menu.kind} menu](${msg.url})`);
}

// ---------- remove ----------
async function removeFromMenu(i, kind, bad, ok) {
  const menu = findMenu(i, bad);
  if (!menu) return;
  if (menu.kind !== kind) return bad(`that menu is a **${menu.kind}** menu — use \`/roles ${menu.kind} remove\` instead.`);
  const role = i.options.getRole('role', true);
  const idx = menu.roles.findIndex((e) => e.roleId === role.id);
  if (idx === -1) return bad(`${role} isn't on that menu.`);
  const [entry] = menu.roles.splice(idx, 1);
  db.save();

  const msg = await roles.refreshMenu(i.client, menu);
  if (msg && kind === 'reaction' && entry.emoji) {
    const reaction = msg.reactions.cache.find((r) => roles.emojiMatches(r.emoji, entry.emoji));
    await reaction?.users.remove(i.client.user.id).catch(() => {});
  }
  return ok(`${role} removed from the ${menu.kind} menu.`);
}

// ---------- list / delete ----------
async function listMenus(i) {
  const menus = Object.values(roles.cfg(i.guild.id).menus);
  if (!menus.length) {
    return i.reply({
      embeds: [embeds.base('no role menus yet — make one with `/roles reaction create`, `/roles button create` or `/roles dropdown create`', '✦ role menus')],
    });
  }
  const fields = menus.map((m) => ({
    name: `${m.kind} ・ ${m.title?.trim() || 'pick your roles'}${m.exclusive ? ' ・ exclusive' : ''}`,
    value: `<#${m.channelId}> ・ [jump to message](https://discord.com/channels/${i.guild.id}/${m.channelId}/${m.id})\n${m.roles.map((e) => `<@&${e.roleId}>`).join(' ') || '`no roles`'}\n-# id \`${m.id}\``,
  }));
  return i.reply({ embeds: [embeds.base(null, `✦ role menus (${menus.length})`).addFields(fields.slice(0, 25))] });
}

async function deleteMenu(i, bad, ok) {
  const menu = findMenu(i, bad);
  if (!menu) return;
  const ch = await i.guild.channels.fetch(menu.channelId).catch(() => null);
  const msg = await ch?.messages.fetch(menu.id).catch(() => null);
  await msg?.delete().catch(() => {});
  delete roles.cfg(i.guild.id).menus[menu.id];
  db.save();
  return ok(`the **${menu.kind}** role menu is gone.`);
}

// ---------- interaction wiring (no shared-file edits needed) ----------
// buttons: index.js routes customIds by prefix, so `roles:btn:…` lands here.
// reactions + select menus: index.js has no select-menu router, so they are
// handled through the `events` export, which loader.js + index.js register
// automatically (same pattern as starboard's reaction events).
const buttons = {
  'roles:btn': (i) => roles.handleButton(i),
};

const events = {
  [Events.MessageReactionAdd]: (client, reaction, user) => roles.onReactionAdd(client, reaction, user),
  [Events.MessageReactionRemove]: (client, reaction, user) => roles.onReactionRemove(client, reaction, user),
  [Events.InteractionCreate]: (client, i) => roles.onInteractionCreate(client, i),
};

module.exports = { category: 'staff', commands, buttons, events };
