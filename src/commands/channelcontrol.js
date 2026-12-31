/** Channel control (staff, prefix-only) — Spite style.
 *
 *  n!nuke [reason] — delete this channel and recreate it fresh in place
 *    (same name, topic, permissions, parent and position). DESTRUCTIVE:
 *    messages, pins, threads and webhooks are NOT copied. Requires
 *    ManageGuild, asks for a button confirmation first, and logs the nuke
 *    to the mod log + case log. Only text / announcement channels.
 *  n!channelcontrol — image-only and slash-only channel rules:
 *    n!channelcontrol imageonly add|remove|list #channel
 *    n!channelcontrol slashonly add|remove|list #channel
 *    n!channelcontrol status
 *  Rules are enforced by the MessageCreate listener in the `events`
 *  export below (loader wires it automatically — no index.js edit).
 *  Both commands are gated on the `channelcontrol` module (Safety).
 */
const {
  SlashCommandBuilder, ChannelType, Events, MessageFlags,
  PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors } = require('../lib/theme');
const { isModuleOn } = require('../lib/modules');
const cc = require('../lib/channelcontrol');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const chOpt = (o) => o.setName('channel').setDescription('the channel').addChannelTypes(...TEXT).setRequired(true);
const row = (...c) => new ActionRowBuilder().addComponents(...c);

const ok = (i, m) => i.reply({ embeds: [embeds.success(m)] });
const bad = (i, m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
const moduleOff = (i) => i.reply({ embeds: [embeds.warn('the **Channel control** module is turned off in this server — a staff member can turn it on with `n!setup`')], flags: eph });

/** can NOVI enforce rules (delete messages) in this channel? */
function canEnforce(i, channel) {
  const perms = channel.permissionsFor?.(i.guild.members.me);
  return !perms || perms.has('ManageMessages');
}

const listRows = (cfg, kind) =>
  Object.entries(cfg[kind])
    .sort((a, b) => a[1].created - b[1].created)
    .map(([id, s]) => `<#${id}> ・ set by <@${s.by}> <t:${Math.floor(s.created / 1000)}:R>`);

// ---------- nuke ----------

async function nukeExec(i) {
  if (!isModuleOn(i.guild.id, cc.MODULE_KEY)) return moduleOff(i);
  const channel = i.channel;
  if (!channel || !cc.NUKEABLE.includes(channel.type)) {
    return bad(i, 'i can only nuke a text channel — run this inside the channel you want to nuke.');
  }
  const me = i.guild.members.me;
  if (me && !me.permissions.has('ManageChannels')) {
    return bad(i, 'i need the **Manage Channels** permission to nuke a channel.');
  }
  const reason = i.options.getString('reason') ?? 'no reason given';
  const g = db.guild(i.guild.id);
  const isLogChannel = g.logChannel === channel.id;

  const warn = embeds.make(colors.red,
    [
      `you're about to nuke ${channel} — delete it and recreate it fresh in the same spot.`,
      '',
      '**kept** ・ name, topic, permissions, category and position',
      '**lost forever** ・ every message, pin, thread and webhook in this channel',
      isLogChannel ? '⚠ this is the **mod-log channel** — the nuke itself won\'t be logged anywhere' : null,
      '',
      `**reason** ・ ${reason}`,
      '-# this cannot be undone — hit **Nuke it** only if you\'re sure.',
    ].filter(Boolean).join('\n'),
    '💥 nuke this channel?')
    .setFooter({ text: 'only you can confirm this ・ expires in 60 seconds' });

  await i.reply({
    embeds: [warn],
    components: [row(
      new ButtonBuilder().setCustomId('nuke:confirm').setLabel('Nuke it').setStyle(ButtonStyle.Danger).setEmoji('💥'),
      new ButtonBuilder().setCustomId('nuke:cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    )],
  });
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 60_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) {
      return x.reply({ embeds: [embeds.warn('only the person who ran `n!nuke` can confirm it~')], flags: eph });
    }
    if (x.customId === 'nuke:cancel') {
      collector.stop('cancelled');
      await x.update({
        embeds: [embeds.base('nuke cancelled — nothing was deleted.', '💥 nuke cancelled')],
        components: [],
      }).catch(() => {});
      return;
    }
    if (x.customId !== 'nuke:confirm') return;
    collector.stop('confirmed');
    await x.deferUpdate().catch(() => {});
    let clone;
    try {
      clone = await cc.nukeChannel(i.guild, channel, { by: i.user, reason });
    } catch (err) {
      // the old channel still exists here, so the invoker can see this
      await i.editReply({
        embeds: [embeds.error(`nuke failed — ${err.message}`)],
        components: [],
      }).catch(() => {});
      return;
    }
    // the confirmation message died with the old channel — announce in the new one
    await clone.send({
      embeds: [embeds.base(`💥 this channel was nuked by ${i.user}\n-# reason: ${reason}`, 'channel nuked')],
    }).catch(() => {});
  });

  collector.on('end', (_collected, endReason) => {
    if (endReason === 'time') {
      i.editReply({
        embeds: [embeds.base('nuke timed out — nothing was deleted.', '💥 nuke cancelled')],
        components: [],
      }).catch(() => {});
    }
  });
}

// ---------- channelcontrol ----------

async function channelcontrolExec(i, client) {
  if (!isModuleOn(i.guild.id, cc.MODULE_KEY)) return moduleOff(i);
  const sub = i.options.getSubcommand();
  if (sub === 'help') return openCmdHelp(i, client, 'channelcontrol');
  const group = i.options.getSubcommandGroup(); // 'imageonly' | 'slashonly' | null
  const cfg = cc.getConfig(i.guild.id);

  if (sub === 'status') {
    await cc.prune(i.guild, cfg);
    const img = listRows(cfg, 'imageOnly');
    const slash = listRows(cfg, 'slashOnly');
    return i.reply({
      embeds: [embeds.base([
        `🖼️ **image-only** (${img.length}/${cc.MAX_PER_KIND})`,
        img.length ? img.join('\n') : '-# none yet — add one with `n!channelcontrol imageonly add #channel`',
        '',
        `⌨️ **slash-only** (${slash.length}/${cc.MAX_PER_KIND})`,
        slash.length ? slash.join('\n') : '-# none yet — add one with `n!channelcontrol slashonly add #channel`',
        '',
        `🗑️ deleted by these rules: **${cfg.stats.imageOnly}** non-image messages ・ **${cfg.stats.slashOnly}** prefix commands`,
        '-# rules apply to everyone except bots ・ threads follow their parent channel ・ a channel can be both at once',
      ].join('\n'), '💥 channel control')],
    });
  }

  // imageonly / slashonly add | remove | list
  const kind = group === 'imageonly' ? 'imageOnly' : 'slashOnly';
  const label = group === 'imageonly' ? 'image-only' : 'slash-only';

  if (sub === 'list') {
    await cc.prune(i.guild, cfg);
    const rows = listRows(cfg, kind);
    return i.reply({
      embeds: [embeds.base(
        rows.length ? rows.join('\n') : `no ${label} channels yet — add one with \`n!channelcontrol ${group} add #channel\``,
        `${group === 'imageonly' ? '🖼️' : '⌨️'} ${label} channels (${rows.length}/${cc.MAX_PER_KIND})`,
      )],
    });
  }

  const channel = i.options.getChannel('channel', true);
  if (!cc.ENFORCEABLE.includes(channel.type)) {
    return bad(i, 'that has to be a text channel.');
  }
  if (sub === 'add') {
    if (!canEnforce(i, channel)) {
      return bad(i, `i need **Manage Messages** in ${channel} to enforce the rule there.`);
    }
    const err = cc.addChannel(cfg, kind, channel.id, i.user.id);
    if (err) return bad(i, err);
    db.save();
    return ok(i, `${channel} is now **${label}**${kind === 'imageOnly' ? ' — messages without an image will be deleted' : ' — prefix commands (`n!…`) will be deleted, use `/` commands instead'}`);
  }

  // remove
  if (!cc.removeChannel(cfg, kind, channel.id)) {
    return bad(i, `${channel} isn't ${label}.`);
  }
  db.save();
  return ok(i, `${channel} is no longer **${label}**`);
}

const commands = [
  {
    section: 'mod',
    slash: false,
    data: new SlashCommandBuilder().setName('nuke').setDescription('delete this channel and recreate it fresh — destructive, asks first')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addStringOption((o) => o.setName('reason').setDescription('why is this channel being nuked?').setMaxLength(300)),
    execute: nukeExec,
  },
  {
    section: 'mod',
    aliases: ['cc', 'chancontrol'],
    slash: false,
    data: new SlashCommandBuilder().setName('channelcontrol').setDescription('image-only and slash-only channel rules')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('help').setDescription('show the channel control help page'))
      .addSubcommand((s) => s.setName('status').setDescription("see this server's image-only and slash-only channels"))
      .addSubcommandGroup((g) => g.setName('imageonly').setDescription('channels where only images are allowed')
        .addSubcommand((s) => s.setName('add').setDescription('make a channel image-only')
          .addChannelOption(chOpt))
        .addSubcommand((s) => s.setName('remove').setDescription('stop enforcing image-only in a channel')
          .addChannelOption(chOpt))
        .addSubcommand((s) => s.setName('list').setDescription('see the image-only channels')))
      .addSubcommandGroup((g) => g.setName('slashonly').setDescription('channels where prefix commands are deleted')
        .addSubcommand((s) => s.setName('add').setDescription('make a channel slash-only')
          .addChannelOption(chOpt))
        .addSubcommand((s) => s.setName('remove').setDescription('stop enforcing slash-only in a channel')
          .addChannelOption(chOpt))
        .addSubcommand((s) => s.setName('list').setDescription('see the slash-only channels'))),
    execute: channelcontrolExec,
  },
];

const events = {
  [Events.MessageCreate]: (client, msg) => cc.onMessage(client, msg).catch((e) => console.error('[channelcontrol]', e.message)),
};

module.exports = { category: 'staff', commands, events };
