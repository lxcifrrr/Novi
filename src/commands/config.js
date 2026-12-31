const { SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, EmbedBuilder, Events } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { colors, footer } = require('../lib/theme');
const { fill } = require('../lib/vars');
const kit = require('../lib/embedkit');
const { AttachmentBuilder } = require('discord.js');
const { THEMES, renderWelcomeCard } = require('../lib/uicard');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');

const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const chOpt = (o, desc = 'text channel') => o.setName('channel').setDescription(desc).addChannelTypes(...TEXT).setRequired(true);

const msgGroup = (name) => (g) =>
  g.setName(name).setDescription(`${name} messages`)
    .addSubcommand((s) => s.setName('channel').setDescription(`where to send ${name} messages`).addChannelOption((o) => chOpt(o)))
    .addSubcommand((s) => s.setName('message').setDescription(`set the ${name} text — {user} {user.name} {server} {count}`)
      .addStringOption((o) => o.setName('text').setDescription('your message').setMaxLength(1000).setRequired(true)))
    .addSubcommand((s) => s.setName('embed').setDescription(`use a saved /embed as the ${name} message (empty = default look)`)
      .addStringOption((o) => o.setName('name').setDescription('saved embed name').setMaxLength(16)))
    .addSubcommand((s) => s.setName('card').setDescription(`add a ${name} image card (themes from /uicustom)`)
      .addBooleanOption((o) => o.setName('enabled').setDescription('on or off').setRequired(true))
      .addStringOption((o) => o.setName('theme').setDescription('card theme').addChoices(...Object.keys(THEMES).map((k) => ({ name: k, value: k })))))
    .addSubcommand((s) => s.setName('toggle').setDescription(`turn ${name} messages on or off`))
    .addSubcommand((s) => s.setName('test').setDescription(`preview the ${name} message`));

function render(kind, member, channel = null) {
  const cfg = db.guild(member.guild.id)[kind];
  const saved = cfg.embed && db.guild(member.guild.id).embeds[cfg.embed];
  const extra = channel ? { channel } : {};
  if (saved && !kit.isEmpty(saved)) return kit.toEmbed(saved, member, extra); // custom embed from /embed
  const welcome = kind === 'welcome';
  return new EmbedBuilder()
    .setColor(welcome ? colors.main : colors.sky)
    .setTitle(welcome ? '˚₊‧ welcome ‧₊˚' : '˚₊‧ goodbye ‧₊˚')
    .setDescription(fill(cfg.message, member, extra))
    .setThumbnail(member.displayAvatarURL({ size: 256 }))
    .setFooter({ text: `${member.guild.memberCount} members` });
}

/** embed + optional image card */
async function withCard(kind, member, channel = null) {
  const cfg = db.guild(member.guild.id)[kind], embed = render(kind, member, channel);
  if (!cfg.card?.on) return { embeds: [embed] };
  try {
    const png = await renderWelcomeCard({
      id: member.id, username: (member.user ?? member).username, displayName: member.displayName ?? (member.user ?? member).username,
      avatarURL: member.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }), theme: cfg.card.theme,
      title: kind === 'welcome' ? 'WELCOME' : 'GOODBYE',
      sub: kind === 'welcome' ? `you're member #${member.guild.memberCount} of ${member.guild.name}` : `we'll miss you in ${member.guild.name}`,
    });
    embed.setImage('attachment://novi-welcome.png');
    return { embeds: [embed], files: [new AttachmentBuilder(png, { name: 'novi-welcome.png' })] };
  } catch (e) { console.error('[welcome card]', e.message); return { embeds: [embed] }; }
}

const on = (b) => (b ? '`on`' : '`off`');
const mention = (id) => (id ? `<#${id}>` : '`not set`');

const commands = [
  {
    data: new SlashCommandBuilder().setName('config').setDescription('configure novi for this server')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addSubcommand((s) => s.setName('view').setDescription('see all current settings'))
      .addSubcommandGroup(msgGroup('welcome'))
      .addSubcommandGroup(msgGroup('goodbye'))
      .addSubcommandGroup((g) => g.setName('autorole').setDescription('roles given to new members')
        .addSubcommand((s) => s.setName('add').setDescription('add an autorole').addRoleOption((o) => o.setName('role').setDescription('role').setRequired(true)))
        .addSubcommand((s) => s.setName('remove').setDescription('remove an autorole').addRoleOption((o) => o.setName('role').setDescription('role').setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('list autoroles')))
      .addSubcommandGroup((g) => g.setName('logs').setDescription('moderation logs')
        .addSubcommand((s) => s.setName('channel').setDescription('set the mod-log channel').addChannelOption((o) => chOpt(o))))
      .addSubcommandGroup((g) => g.setName('levels').setDescription('xp & levels')
        .addSubcommand((s) => s.setName('toggle').setDescription('turn leveling on or off'))
        .addSubcommand((s) => s.setName('channel').setDescription('where level-up messages go (default: same channel)').addChannelOption((o) => chOpt(o)))
        .addSubcommand((s) => s.setName('reward-add').setDescription('give a role when members reach a level')
          .addIntegerOption((o) => o.setName('level').setDescription('level 1-200').setMinValue(1).setMaxValue(200).setRequired(true))
          .addRoleOption((o) => o.setName('role').setDescription('the reward role').setRequired(true)))
        .addSubcommand((s) => s.setName('reward-remove').setDescription('remove a level reward').addIntegerOption((o) => o.setName('level').setDescription('level').setMinValue(1).setMaxValue(200).setRequired(true)))
        .addSubcommand((s) => s.setName('reward-list').setDescription('see level rewards')))
      .addSubcommandGroup((g) => g.setName('repost').setDescription('the /repost command')
        .addSubcommand((s) => s.setName('toggle').setDescription('allow or block /repost in this server').addBooleanOption((o) => o.setName('enabled').setDescription('on or off').setRequired(true))))
      .addSubcommandGroup((g) => g.setName('trusted').setDescription('the trusted member role')
        .addSubcommand((s) => s.setName('role').setDescription('set the trusted role (empty = none)').addRoleOption((o) => o.setName('role').setDescription('the role'))))
      .addSubcommandGroup((g) => g.setName('currency').setDescription('economy currency')
        .addSubcommand((s) => s.setName('set').setDescription('rename your currency & set the daily earning cap')
          .addStringOption((o) => o.setName('name').setDescription('e.g. stardust').setMaxLength(20))
          .addStringOption((o) => o.setName('symbol').setDescription('an emoji or symbol').setMaxLength(8))
          .addIntegerOption((o) => o.setName('cap').setDescription('max earnable per day from /work + /beg').setMinValue(100).setMaxValue(1_000_000))))
      .addSubcommandGroup((g) => g.setName('starboard').setDescription('highlight great messages')
        .addSubcommand((s) => s.setName('channel').setDescription('set the starboard channel').addChannelOption((o) => chOpt(o)))
        .addSubcommand((s) => s.setName('threshold').setDescription('⭐ needed to be featured')
          .addIntegerOption((o) => o.setName('amount').setDescription('2-25').setMinValue(2).setMaxValue(25).setRequired(true))))
      .addSubcommand((s) => s.setName('help').setDescription('show the server setup help page')),

    async execute(i, client) {
      const group = i.options.getSubcommandGroup(false);
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'config');
      const g = db.guild(i.guild.id);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: 64 });

      if (!group) {
        return i.reply({
          embeds: [
            embeds.base(null, `⚙️ ${i.guild.name} settings`).setThumbnail(i.guild.iconURL({ size: 256 })).addFields(
              { name: 'welcome', value: `${on(g.welcome.enabled)} ・ ${mention(g.welcome.channel)}`, inline: true },
              { name: 'goodbye', value: `${on(g.goodbye.enabled)} ・ ${mention(g.goodbye.channel)}`, inline: true },
              { name: 'autoroles', value: g.autoroles.length ? g.autoroles.map((r) => `<@&${r}>`).join(' ') : '`none`' },
              { name: 'mod logs', value: mention(g.logChannel), inline: true },
              { name: 'levels', value: `${on(g.levels.enabled)} ・ ${g.levels.channel ? mention(g.levels.channel) : 'same channel'}`, inline: true },
              { name: 'starboard', value: `${mention(g.starboard.channel)} ・ ⭐ ${g.starboard.threshold}`, inline: true },
            ),
          ],
        });
      }

      if (group === 'welcome' || group === 'goodbye') {
        const cfg = g[group];
        if (sub === 'channel') {
          cfg.channel = i.options.getChannel('channel', true).id;
          cfg.enabled = true;
          db.save();
          return ok(`${group} messages will be sent to <#${cfg.channel}> and are now **on**`);
        }
        if (sub === 'message') {
          cfg.message = i.options.getString('text', true);
          db.save();
          return ok(`${group} message updated! use \`/config ${group} test\` to preview`);
        }
        if (sub === 'embed') {
          const name = i.options.getString('name')?.toLowerCase();
          if (!name) { cfg.embed = null; db.save(); return ok(`${group} messages use the default look again`); }
          if (!g.embeds[name]) return bad(`i can't find an embed called \`${name}\` — build one with \`/embed create\`.`);
          cfg.embed = name;
          db.save();
          return ok(`${group} messages will now use the \`${name}\` embed — preview it with \`/config ${group} test\``);
        }
        if (sub === 'toggle') {
          if (!cfg.enabled && !cfg.channel) return bad(`set a channel first with \`/config ${group} channel\``);
          cfg.enabled = !cfg.enabled;
          db.save();
          return ok(`${group} messages are now **${cfg.enabled ? 'on' : 'off'}**`);
        }
        if (sub === 'card') {
          cfg.card = { on: i.options.getBoolean('enabled', true), theme: i.options.getString('theme') ?? cfg.card?.theme ?? 'cosmic' };
          db.save();
          return ok(`${group} card is now **${cfg.card.on ? 'on' : 'off'}** (${cfg.card.theme}) — preview it with \`/config ${group} test\``);
        }
        if (sub === 'test') { await i.deferReply(); const p = await withCard(group, i.member, i.channel); return i.editReply({ content: group === 'welcome' ? `${i.user}` : undefined, ...p }); }
      }

      if (group === 'autorole') {
        if (sub === 'list') {
          return i.reply({ embeds: [embeds.base(g.autoroles.length ? g.autoroles.map((r) => `• <@&${r}>`).join('\n') : 'no autoroles yet — add one with `/config autorole add`', '🌸 autoroles')] });
        }
        const role = i.options.getRole('role', true);
        if (sub === 'add') {
          if (role.id === i.guild.id || role.managed) return bad("that role can't be assigned automatically.");
          if (role.position >= i.guild.members.me.roles.highest.position) return bad("that role is above mine — move my role higher first.");
          if (g.autoroles.includes(role.id)) return bad('that role is already an autorole.');
          if (g.autoroles.length >= 5) return bad('you can have up to 5 autoroles.');
          g.autoroles.push(role.id);
          db.save();
          return ok(`new members will now get ${role}`);
        }
        if (!g.autoroles.includes(role.id)) return bad("that role isn't an autorole.");
        g.autoroles = g.autoroles.filter((r) => r !== role.id);
        db.save();
        return ok(`${role} removed from autoroles`);
      }

      if (group === 'logs') {
        g.logChannel = i.options.getChannel('channel', true).id;
        db.save();
        return ok(`moderation logs will go to <#${g.logChannel}>`);
      }

      if (group === 'repost') { g.repost.enabled = i.options.getBoolean('enabled', true); db.save(); return ok(`/repost is now **${g.repost.enabled ? 'on' : 'off'}** in this server`); }
      if (group === 'trusted') {
        const role = i.options.getRole('role'); g.trusted = role?.id ?? null; db.save();
        return ok(role ? `${role} is now the **trusted** role` : 'trusted role cleared');
      }
      if (group === 'currency') {
        const cur = g.currency, n = i.options.getString('name'), sy = i.options.getString('symbol'), cap = i.options.getInteger('cap');
        if (n) cur.name = n; if (sy) cur.symbol = sy; if (cap) cur.cap = cap; db.save();
        return ok(`currency: **${cur.symbol} ${cur.name}** ・ daily earning cap **${cur.cap}**`);
      }
      if (group === 'levels' && sub.startsWith('reward')) {
        if (sub === 'reward-list') { const rows = Object.entries(g.levelrewards).sort((a, b) => a[0] - b[0]); return i.reply({ embeds: [embeds.base(rows.length ? rows.map(([l, r]) => `level **${l}** → <@&${r}>`).join('\n') : 'no level rewards yet', '🎁 level rewards')] }); }
        const level = i.options.getInteger('level', true);
        if (sub === 'reward-remove') { if (!g.levelrewards[level]) return bad('there is no reward at that level.'); delete g.levelrewards[level]; db.save(); return ok(`removed the level ${level} reward`); }
        const role = i.options.getRole('role', true);
        if (role.managed || role.id === i.guild.id || role.position >= i.guild.members.me.roles.highest.position) return bad("i can't hand out that role — it must be below my highest role.");
        g.levelrewards[level] = role.id; db.save();
        return ok(`members reaching level **${level}** will get ${role}`);
      }
      if (group === 'levels') {
        if (sub === 'toggle') {
          g.levels.enabled = !g.levels.enabled;
          db.save();
          return ok(`leveling is now **${g.levels.enabled ? 'on' : 'off'}**`);
        }
        g.levels.channel = i.options.getChannel('channel', true).id;
        db.save();
        return ok(`level-up messages will go to <#${g.levels.channel}>`);
      }

      if (group === 'starboard') {
        if (sub === 'channel') {
          g.starboard.channel = i.options.getChannel('channel', true).id;
          db.save();
          return ok(`starred messages will be featured in <#${g.starboard.channel}>`);
        }
        g.starboard.threshold = i.options.getInteger('amount', true);
        db.save();
        return ok(`messages need **${g.starboard.threshold}** ⭐ to be featured`);
      }
    },
  },
];

const events = {
  [Events.GuildMemberAdd]: async (client, member) => {
    if (!isModuleOn(member.guild.id, 'server-setup')) return; // Batch 2 module gate
    const g = db.guild(member.guild.id);

    if (g.autoroles.length) {
      const roles = g.autoroles.filter((id) => member.guild.roles.cache.has(id));
      if (roles.length) await member.roles.add(roles, 'novi autorole').catch(() => {});
    }
    if (g.welcome.enabled && g.welcome.channel) {
      const ch = member.guild.channels.cache.get(g.welcome.channel);
      ch?.send({ content: `${member}`, ...(await withCard('welcome', member, ch)), allowedMentions: { users: [member.id] } }).catch(() => {});
    }
  },
  [Events.GuildMemberRemove]: async (client, member) => {
    if (!isModuleOn(member.guild.id, 'server-setup')) return; // Batch 2 module gate
    const g = db.guild(member.guild.id);
    if (!g.goodbye.enabled || !g.goodbye.channel) return;
    const ch = member.guild.channels.cache.get(g.goodbye.channel);
    ch?.send(await withCard('goodbye', member, ch)).catch(() => {});
  },
};

module.exports = { category: 'staff', commands, events };
