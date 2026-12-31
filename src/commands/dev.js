const os = require('os');
const {
  SlashCommandBuilder, PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, MessageFlags, AttachmentBuilder, ChannelType, version,
} = require('discord.js');
const db = require('../lib/db');
const access = require('../lib/access');
const { openMenu, openDevHelp } = require('../lib/menu');
const restartKit = require('../lib/restart');
const execLib = require('../lib/exec');
const logbuf = require('../lib/logbuf');
const { REST, Routes } = require('discord.js');
const embeds = require('../lib/embeds');
const errors = require('../lib/errors');
const fixRequests = require('../lib/fix-requests');
const { colors } = require('../lib/theme');
const { formatDuration } = require('../lib/time');
const { rel } = require('../lib/ui');

const eph = MessageFlags.Ephemeral;
const PROTECTED = new Set(['dev', 'dev-menu', 'error-console', 'help', 'restart', 'reload']);

// ---- restart & reload: ONE embed that updates itself ----
async function doReload(i, client) {
  const t0 = Date.now();
  await i.reply({ embeds: [embeds.make(colors.butter, `🔄 **reloading commands…**\n-# started by ${i.user}`, 'reload')] });
  let n;
  try { n = client.reloadModules(); }
  catch (err) {
    await i.editReply({ embeds: [embeds.make(colors.red, `✖ **reload failed** — nothing was changed\n\`${String(err.message).slice(0, 200)}\`\n-# see /error-console`, 'reload')] });
    throw err;
  }
  await i.editReply({
    embeds: [embeds.make(colors.mint, `✅ **reloaded ${n} commands** in ${Date.now() - t0}ms\n-# by ${i.user} ・ events (welcome, xp, timers) need a restart ・ new slash options need \`npm run deploy\``, 'reload complete')],
  });
}

async function doRestart(i) {
  await i.reply({ embeds: [embeds.make(colors.butter, `🔄 **restarting…**\n-# started by ${i.user} ・ i'll edit this message as soon as i'm back online`, 'restart')] });
  const msg = await i.fetchReply();
  restartKit.save({ channelId: msg.channelId, messageId: msg.id, userId: i.user.id, at: Date.now() });
  db.flush();
  // exit code 1 so hosts / pm2 / docker restart us even if "restart on clean exit" is off
  setTimeout(() => process.exit(1), 800);
}
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

const commands = [
  {
    // n!exec @user <cmd>  ·  n!exec! <cmd>   (and n!dev exec / n!dev exec!)
    shortcuts: { exec: 'exec', 'exec!': 'exec-owner' },
    rewriteInput: (input) => input.replace(/^exec!(?=\s|$)/i, 'exec-owner'),
    data: new SlashCommandBuilder().setName('dev').setDescription('developer tools')
      .setDefaultMemberPermissions(P.Administrator)
      .addSubcommand((s) => s.setName('help').setDescription('show the developer help page'))
      .addSubcommand((s) => s.setName('stats').setDescription('bot health & resource usage'))
      .addSubcommand((s) => s.setName('guilds').setDescription('biggest servers NOVI is in'))
      .addSubcommand((s) => s.setName('reload').setDescription('hot-reload command files (events need a restart)'))
      .addSubcommand((s) => s.setName('toggle').setDescription('disable / enable a command everywhere')
        .addStringOption((o) => o.setName('command').setDescription('command name').setRequired(true).setMaxLength(40)))
      .addSubcommand((s) => s.setName('give').setDescription('add or remove stardust (this server)')
        .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('negative removes').setMinValue(-1_000_000_000).setMaxValue(1_000_000_000).setRequired(true)))
      .addSubcommand((s) => s.setName('leave').setDescription('make NOVI leave a server')
        .addStringOption((o) => o.setName('guild_id').setDescription('server id').setRequired(true)))
      .addSubcommand((s) => s.setName('guild').setDescription('details about one server')
        .addStringOption((o) => o.setName('guild_id').setDescription('server id').setRequired(true)))
      .addSubcommand((s) => s.setName('blacklist').setDescription('block / unblock someone from using novi (no user = list)')
        .addUserOption((o) => o.setName('user').setDescription('who')))
      .addSubcommand((s) => s.setName('reset').setDescription("wipe a member's data in this server")
        .addUserOption((o) => o.setName('user').setDescription('who').setRequired(true))
        .addStringOption((o) => o.setName('what').setDescription('what to reset').setRequired(true)
          .addChoices({ name: 'economy', value: 'economy' }, { name: 'xp & level', value: 'xp' }, { name: 'warnings', value: 'warns' }, { name: 'profile card', value: 'card' }, { name: 'everything', value: 'all' })))
      .addSubcommand((s) => s.setName('say').setDescription('send a message as novi')
        .addChannelOption((o) => o.setName('channel').setDescription('where').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true))
        .addStringOption((o) => o.setName('text').setDescription('what to say').setMaxLength(1800).setRequired(true)))
      .addSubcommand((s) => s.setName('status').setDescription("set novi's custom status (leave empty to go back to rotating)")
        .addStringOption((o) => o.setName('text').setDescription('status text').setMaxLength(100)))
      .addSubcommand((s) => s.setName('db-export').setDescription('DM yourself a copy of the database file'))
      .addSubcommand((s) => s.setName('restart').setDescription('stop the bot (your host restarts it if auto-restart is on)'))
      .addSubcommand((s) => s.setName('health').setDescription('check that everything is working'))
      .addSubcommand((s) => s.setName('cache').setDescription('cache sizes (optionally clear message caches)')
        .addBooleanOption((o) => o.setName('clear').setDescription('clear cached messages')))
      .addSubcommand((s) => s.setName('sync').setDescription('(owner) re-register slash commands with discord'))
      .addSubcommand((s) => s.setName('logs').setDescription('(owner) the last console lines, secrets hidden')
        .addIntegerOption((o) => o.setName('lines').setDescription('how many (5-40)').setMinValue(5).setMaxValue(40)))
      .addSubcommand((s) => s.setName('debug').setDescription('configuration flags (never shows secret values)'))
      .addSubcommand((s) => s.setName('exec').setDescription('run a command AS another member (their permissions, their identity)')
        .addUserOption((o) => o.setName('user').setDescription('who to run it as').setRequired(true))
        .addStringOption((o) => o.setName('command').setDescription('the command, e.g. daily  or  balance @someone').setRequired(true).setMaxLength(300)))
      .addSubcommand((s) => s.setName('exec-owner').setDescription('run a command AS the server owner (prefix: n!dev exec! <command>)')
        .addStringOption((o) => o.setName('command').setDescription('the command, e.g. ban @user spam').setRequired(true).setMaxLength(300)))
      .addSubcommand((s) => s.setName('icons').setDescription('(owner) lucide icons for the menus: sync, status or clear')
        .addStringOption((o) => o.setName('action').setDescription('what to do (default: status)').addChoices({ name: 'sync (upload icons)', value: 'sync' }, { name: 'status', value: 'status' }, { name: 'clear (remove icons)', value: 'clear' })))
      .addSubcommand((s) => s.setName('test-error').setDescription('throw a test error to try the error console')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();

      if (sub === 'help') {
        // clean grouped help page, paginated (dev-only: the command itself is gated to DEV_IDS)
        return openDevHelp(i, client);
      }

      if (sub === 'stats') {
        const mem = process.memoryUsage();
        const open = errors.all().filter((e) => !e.resolved).length;
        return i.reply({
          embeds: [embeds.base(null, '🧪 dev stats').addFields(
            { name: 'uptime', value: formatDuration(client.uptime), inline: true },
            { name: 'ws ping', value: `${Math.round(client.ws.ping)}ms`, inline: true },
            { name: 'servers', value: `${client.guilds.cache.size}`, inline: true },
            { name: 'users cached', value: `${client.users.cache.size}`, inline: true },
            { name: 'commands', value: `${client.commands.size} ・ ${client.aliases.size} aliases`, inline: true },
            { name: 'open errors', value: open ? `🔴 ${open}` : '✧ 0', inline: true },
            { name: 'blacklisted', value: `${db.global().blacklist.length}`, inline: true },
            { name: 'memory', value: `${mb(mem.rss)} rss ・ ${mb(mem.heapUsed)} heap`, inline: true },
            { name: 'load', value: `${os.loadavg()[0].toFixed(2)} (1m) ・ ${os.cpus().length} cpu`, inline: true },
            { name: 'database', value: mb(db.size()), inline: true },
            { name: 'runtime', value: `node ${process.version} ・ discord.js v${version}` },
          )],
        });
      }

      if (sub === 'guilds') {
        const top = [...client.guilds.cache.values()].sort((a, b) => b.memberCount - a.memberCount).slice(0, 15);
        return i.reply({
          embeds: [embeds.base(top.map((g, n) => `**${n + 1}.** ${g.name} ・ ${g.memberCount} members\n-# \`${g.id}\``).join('\n'), `🧪 servers (${client.guilds.cache.size})`)],
        });
      }

      if (sub === 'reload') return doReload(i, client);

      if (sub === 'toggle') {
        const name = i.options.getString('command', true).toLowerCase();
        const cmd = client.commands.get(name) ?? client.aliases.get(name);
        if (!cmd) return i.reply({ embeds: [embeds.error(`no command called \`${name}\``)], flags: eph });
        if (PROTECTED.has(cmd.data.name)) return i.reply({ embeds: [embeds.error(`\`${cmd.data.name}\` can't be disabled.`)], flags: eph });
        const list = db.global().disabled;
        const at = list.indexOf(cmd.data.name);
        if (at === -1) list.push(cmd.data.name); else list.splice(at, 1);
        db.save();
        return i.reply({ embeds: [embeds.success(`\`${cmd.data.name}\` is now **${at === -1 ? 'disabled' : 'enabled'}**`)] });
      }

      if (sub === 'give') {
        const user = i.options.getUser('user', true);
        const n = i.options.getInteger('amount', true);
        const g = db.guild(i.guild.id);
        const a = (g.economy[user.id] ??= { wallet: 100, bank: 0, dailyAt: 0, streak: 0, workAt: 0 });
        a.wallet = Math.max(0, a.wallet + n);
        db.save();
        return i.reply({ embeds: [embeds.success(`${n >= 0 ? 'gave' : 'took'} ✦ **${Math.abs(n).toLocaleString('en-US')}** ${n >= 0 ? 'to' : 'from'} ${user} ・ wallet: ✦ **${a.wallet.toLocaleString('en-US')}**`)] });
      }

      if (sub === 'leave') {
        const guild = client.guilds.cache.get(i.options.getString('guild_id', true).trim());
        if (!guild) return i.reply({ embeds: [embeds.error("i'm not in a server with that id.")], flags: eph });
        const name = guild.name;
        await guild.leave();
        return i.reply({ embeds: [embeds.success(`left **${name}**`)] });
      }

      if (sub === 'guild') {
        const g = client.guilds.cache.get(i.options.getString('guild_id', true).trim());
        if (!g) return i.reply({ embeds: [embeds.error("i'm not in a server with that id.")], flags: eph });
        const owner = await g.fetchOwner().catch(() => null);
        const perms = g.members.me.permissions;
        return i.reply({
          embeds: [embeds.base(null, `🧪 ${g.name}`).setThumbnail(g.iconURL({ size: 256 })).addFields(
            { name: 'id', value: `\`${g.id}\``, inline: true },
            { name: 'owner', value: owner ? `${owner.user.username} (\`${owner.id}\`)` : `\`${g.ownerId}\``, inline: true },
            { name: 'members', value: `${g.memberCount}`, inline: true },
            { name: 'created', value: rel(g.createdAt), inline: true },
            { name: 'i joined', value: rel(g.members.me.joinedAt), inline: true },
            { name: 'my access', value: perms.has(P.Administrator) ? 'administrator' : `${perms.toArray().length} permissions`, inline: true },
          )],
        });
      }

      if (sub === 'blacklist') {
        const user = i.options.getUser('user');
        const list = db.global().blacklist;
        if (!user) {
          return i.reply({ embeds: [embeds.base(list.length ? list.map((id) => `• <@${id}> \`${id}\``).join('\n') : 'nobody is blacklisted ✧', `🧪 blacklist (${list.length})`)] });
        }
        if (access.isDev(user.id) || user.id === client.user.id) return i.reply({ embeds: [embeds.error("you can't blacklist a developer or me~")], flags: eph });
        const at = list.indexOf(user.id);
        if (at === -1) list.push(user.id); else list.splice(at, 1);
        db.save();
        return i.reply({ embeds: [embeds.success(`${user} is now **${at === -1 ? 'blocked from' : 'allowed to use'}** novi`)] });
      }

      if (sub === 'reset') {
        const user = i.options.getUser('user', true);
        const what = i.options.getString('what', true);
        const g = db.guild(i.guild.id);
        const done = [];
        if (what === 'economy' || what === 'all') { delete g.economy[user.id]; done.push('economy'); }
        if (what === 'xp' || what === 'all') { delete g.xp[user.id]; done.push('xp & level'); }
        if (what === 'warns' || what === 'all') { delete g.warns[user.id]; done.push('warnings'); }
        if (what === 'card' || what === 'all') { delete db.global().uicards[user.id]; done.push('profile card'); }
        db.save();
        return i.reply({ embeds: [embeds.success(`reset **${done.join(', ')}** for ${user}`)] });
      }

      if (sub === 'say') {
        const ch = i.options.getChannel('channel', true);
        try { await ch.send({ content: i.options.getString('text', true), allowedMentions: { parse: [] } }); }
        catch { return i.reply({ embeds: [embeds.error("i can't send messages in that channel.")], flags: eph }); }
        return i.reply({ embeds: [embeds.success(`sent in ${ch}`)], flags: eph });
      }

      if (sub === 'status') {
        const t = i.options.getString('text');
        client.statusOverride = t || null;
        client.applyStatus?.();
        return i.reply({ embeds: [embeds.success(t ? `status set to **${t}**` : 'status is rotating again')] });
      }

      if (sub === 'db-export') {
        db.flush();
        try {
          await i.user.send({ content: `database export ・ ${new Date().toISOString()}`, files: [new AttachmentBuilder(db.file, { name: 'novi-db.json' })] });
        } catch { return i.reply({ embeds: [embeds.error("i couldn't DM you — open your DMs from server members and try again.")], flags: eph }); }
        return i.reply({ embeds: [embeds.success('sent to your DMs ♡ (it has private server data — keep it safe)')], flags: eph });
      }

      if (sub === 'restart') return doRestart(i);

      // ---- owner-only controls stay separate from everyday developer tools ----
      if (['leave', 'db-export', 'sync', 'logs', 'icons'].includes(sub) && !access.isOwner(i.user.id)) {
        return i.reply({ embeds: [embeds.error('that one is **owner-only** (set `OWNER_ID`, or it is the first id in `DEV_IDS`).')], flags: eph });
      }

      if (sub === 'health') {
        const t0 = Date.now(); db.flush(); const dbMs = Date.now() - t0;
        const open = errors.all().filter((e) => !e.resolved).length, ping = Math.round(client.ws.ping);
        const g0 = client.guilds.cache.first();
        const rows = [
          [client.isReady(), 'discord connection', `ws ping ${ping}ms`],
          [dbMs < 500, 'database write', `${dbMs}ms ・ ${mb(db.size())}`],
          [!g0 || g0.members.cache.size > 0, 'members intent', g0 ? `${g0.members.cache.size} cached in ${g0.name}` : 'no servers'],
          [!!process.env.LASTFM_API_KEY, 'last.fm', process.env.LASTFM_API_KEY ? 'key set' : 'LASTFM_API_KEY missing'],
          [!!process.env.AI_API_KEY, 'ai', process.env.AI_API_KEY ? `${process.env.AI_PROVIDER || 'openai'} ・ ${process.env.AI_MODEL || 'default model'}` : 'AI_API_KEY missing'],
          [open === 0, 'error console', open ? `${open} open error${open === 1 ? '' : 's'}` : 'clean'],
          [process.memoryUsage().rss < 900 * 1024 * 1024, 'memory', mb(process.memoryUsage().rss)],
        ];
        return i.reply({ embeds: [embeds.make(rows.every((r) => r[0]) ? colors.mint : colors.butter, rows.map(([ok, name, note]) => `${ok ? '✅' : '⚠️'} **${name}** ・ ${note}`).join('\n'), '🩺 health check')], flags: eph, private: true });
      }

      if (sub === 'cache') {
        if (i.options.getBoolean('clear')) client.channels.cache.forEach((c) => c.messages?.cache.clear());
        const members = client.guilds.cache.reduce((a, g) => a + g.members.cache.size, 0);
        const msgs = client.channels.cache.reduce((a, c) => a + (c.messages?.cache.size ?? 0), 0);
        return i.reply({ embeds: [embeds.base(`servers ${client.guilds.cache.size}\nchannels ${client.channels.cache.size}\nusers ${client.users.cache.size}\nmembers ${members}\ncached messages ${msgs}${i.options.getBoolean('clear') ? '\n-# message caches cleared' : ''}`, '🧰 cache')], flags: eph });
      }

      if (sub === 'sync') {
        const { CLIENT_ID, GUILD_ID, DEV_GUILD_ID, DISCORD_TOKEN } = process.env;
        if (!CLIENT_ID) return i.reply({ embeds: [embeds.error('`CLIENT_ID` is missing from .env.')], flags: eph });
        await i.deferReply({ flags: eph });
        const all = [...client.commands.values()], body = (list) => list.map((c) => ({ ...c.data.toJSON(), contexts: [0] }));
        const pub = all.filter((c) => c.category !== 'developer'), dev = all.filter((c) => c.category === 'developer');
        const rest = new REST().setToken(DISCORD_TOKEN), devHere = DEV_GUILD_ID && DEV_GUILD_ID === GUILD_ID;
        await rest.put(GUILD_ID ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID) : Routes.applicationCommands(CLIENT_ID), { body: body(devHere ? all : pub) });
        if (DEV_GUILD_ID && !devHere) await rest.put(Routes.applicationGuildCommands(CLIENT_ID, DEV_GUILD_ID), { body: body(dev) });
        return i.editReply({ embeds: [embeds.success(`synced **${pub.length}** commands${GUILD_ID ? ` to the test server` : ' globally (can take a while to appear)'}${DEV_GUILD_ID ? ` + ${dev.length} developer commands` : ''}`)] });
      }

      if (sub === 'logs') {
        const n = i.options.getInteger('lines') ?? 20, text = logbuf.tail(n).join('\n').slice(-1800) || '(nothing logged yet)';
        return i.reply({ content: '```\n' + text.replaceAll('```', "'''") + '\n```', flags: eph });
      }

      if (sub === 'debug') {
        const has = (k) => (process.env[k] ? '✅' : '❌');
        const cats = {}; for (const c of client.commands.values()) cats[c.category] = (cats[c.category] ?? 0) + 1;
        return i.reply({ embeds: [embeds.base([
          `${has('DISCORD_TOKEN')} DISCORD_TOKEN ・ ${has('CLIENT_ID')} CLIENT_ID ・ ${has('GUILD_ID')} GUILD_ID ・ ${has('DEV_GUILD_ID')} DEV_GUILD_ID`,
          `${has('DEV_IDS')} DEV_IDS (${access.devIds().length}) ・ ${has('OWNER_ID')} OWNER_ID ・ ${has('ERROR_LOG_CHANNEL_ID')} ERROR_LOG_CHANNEL_ID`,
          `${has('LASTFM_API_KEY')} LASTFM_API_KEY ・ ${has('AI_API_KEY')} AI_API_KEY ・ provider \`${process.env.AI_PROVIDER || 'openai'}\``,
          `**commands** ・ ${Object.entries(cats).map(([k, v]) => `${k} ${v}`).join(' · ')}`,
          `**node** ${process.version} ・ **servers** ${client.guilds.cache.size} ・ **db guilds** ${Object.keys(db.all()).length}`,
        ].join('\n'), '🧪 debug')], flags: eph, private: true });
      }

      if (sub === 'exec' || sub === 'exec-owner') {
        if (process.env.EXEC_OWNER_ONLY === 'true' && !access.isOwner(i.user.id)) return i.reply({ embeds: [embeds.error('exec is **owner-only** here (`EXEC_OWNER_ONLY=true`).')], flags: eph });
        let target;
        if (sub === 'exec') {
          const user = i.options.getUser('user', true);
          target = await i.guild.members.fetch(user.id).catch(() => null);
          if (!target) return i.reply({ embeds: [embeds.error("that person isn't in this server.")], flags: eph });
        } else {
          target = await i.guild.fetchOwner().catch(() => null);
          if (!target) return i.reply({ embeds: [embeds.error("i couldn't find this server's owner.")], flags: eph });
        }
        try {
          await execLib.execAs({
            client, base: execLib.baseFor(i), executor: i.user, target, text: i.options.getString('command', true),
            announce: (name) => i.channel.send({ content: `🎭 ${i.user} ran **${name}** as ${target}${sub === 'exec-owner' ? ' *(server owner)*' : ''}`, allowedMentions: { parse: [] } }).catch(() => {}),
          });
        } catch (e) {
          if (!(e instanceof execLib.ExecError)) throw e;
          return i.reply({ embeds: [embeds.error(e.message)], flags: eph });
        }
        if (!i.isPrefix) await i.reply({ embeds: [embeds.success(`ran that as **${target.displayName}**`)], flags: eph }).catch(() => {});
        return;
      }

      if (sub === 'icons') {
        const icons = require('../lib/icons'), act = i.options.getString('action') ?? 'status';
        const total = Object.keys(icons.ICONS).length;
        if (act === 'status') {
          const have = icons.keys(), missing = Object.keys(icons.ICONS).filter((k) => !have.includes(k));
          return i.reply({ embeds: [embeds.base(`**${have.length}/${total}** menu icons are synced${missing.length ? `\n-# still using normal emojis: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? '…' : ''}` : ' ✧'}\n\nrun \`/dev icons sync\` to (re)upload them from the lucide library.`, '🎨 menu icons')], flags: eph });
        }
        await i.deferReply({ flags: eph });
        try {
          if (act === 'clear') return i.editReply({ embeds: [embeds.success(`removed **${await icons.clear(client)}** icons — menus use normal emojis again`)] });
          const r = await icons.sync(client);
          return i.editReply({ embeds: [embeds.make(r.failed.length || r.missing.length ? colors.butter : colors.mint, [
            `✅ uploaded **${r.done.length}/${total}** icons — open \`/help\` to see them`,
            r.missing.length ? `\n⚠️ not found in the lucide package (kept the normal emoji):\n${r.missing.slice(0, 10).map((m) => `• ${m}`).join('\n')}` : '',
            r.failed.length ? `\n❌ failed:\n${r.failed.slice(0, 6).map((m) => `• ${m}`).join('\n')}` : '',
          ].join(''), '🎨 menu icons')] });
        } catch (e) {
          return i.editReply({ embeds: [embeds.error(`couldn't sync the icons: ${String(e.message).slice(0, 200)}`)] });
        }
      }

      if (sub === 'test-error') {
        const broken = {}; // deliberately wrong — look it up in /error-console
        return i.reply({ content: String(broken.account.wallet) });
      }
    },
  },

  {
    data: new SlashCommandBuilder().setName('restart').setDescription('restart the bot — this message updates when it\'s back online')
      .setDefaultMemberPermissions(P.Administrator),
    async execute(i) { return doRestart(i); },
  },
  {
    data: new SlashCommandBuilder().setName('reload').setDescription('reload command files without restarting')
      .setDefaultMemberPermissions(P.Administrator),
    async execute(i, client) { return doReload(i, client); },
  },
  {
    data: new SlashCommandBuilder().setName('dev-menu').setDescription('every developer command, organised')
      .setDefaultMemberPermissions(P.Administrator),
    async execute(i, client) { return openMenu(i, client, 'dev'); },
  },

  // ---------------------------------------------------------------- error console
  {
    data: new SlashCommandBuilder().setName('error-console').setDescription('what broke, where to look, how to fix it')
      .setDefaultMemberPermissions(P.Administrator),
    async execute(i) {
      let view = 'list', selected = null, showResolved = false;

      const render = () => {
        const all = errors.all();
        const shown = all.filter((e) => showResolved || !e.resolved);
        const rec = view === 'detail' ? errors.get(selected) : null;
        if (view === 'detail' && !rec) view = 'list';

        const select = shown.length
          ? new ActionRowBuilder().addComponents(
              new StringSelectMenuBuilder().setCustomId('ec:select').setPlaceholder('open an error report')
                .addOptions(shown.slice(0, 25).map((e) => ({
                  label: `${e.id} ・ ${e.title}`.slice(0, 100),
                  value: e.id,
                  description: `${e.count}× ・ ${e.last?.command ? `${e.last.source ?? ''} ${e.last.command}` : e.last?.source ?? 'unknown'}`.slice(0, 100),
                  emoji: e.resolved ? '✅' : (errors.sevIcon[e.severity] ?? '🟡'),
                  default: view === 'detail' && e.id === selected,
                }))),
            )
          : null;

        if (view === 'detail') {
          return {
            embeds: [errors.detailEmbed(rec)],
            components: [
              ...(select ? [select] : []),
              new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('ec:back').setLabel('back').setEmoji('◀️').setStyle(ButtonStyle.Secondary),
                new ButtonBuilder().setCustomId('ec:resolve').setLabel(rec.resolved ? 'reopen' : 'mark resolved').setEmoji(rec.resolved ? '↩️' : '✅').setStyle(rec.resolved ? ButtonStyle.Secondary : ButtonStyle.Success),
                new ButtonBuilder().setCustomId('ec:fix').setLabel(rec.fixRequestedAt ? 'fix requested' : 'fix it').setEmoji('🛠️').setStyle(ButtonStyle.Primary).setDisabled(!!rec.fixRequestedAt),
                new ButtonBuilder().setCustomId('ec:delete').setLabel('delete').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
              ),
            ],
          };
        }

        const open = all.filter((e) => !e.resolved).length;
        const body = shown.length
          ? shown.slice(0, 10).map((e) => `${e.resolved ? '✅' : (errors.sevIcon[e.severity] ?? '🟡')} **${e.id}** ・ ${e.title}\n-# ${e.count}× ・ ${e.last?.command ? `${e.last.source ?? ''} ${e.last.command} ・ ` : ''}last ${rel(e.lastAt)}`).join('\n\n')
          : 'no errors recorded ✧ everything is running smoothly!';
        return {
          embeds: [embeds.make(open ? colors.butter : colors.mint, `${body}\n\n-# pick a report from the menu for **what happened · where to look · how to fix**`, `🚨 error console ・ ${open} open`)],
          components: [
            ...(select ? [select] : []),
            new ActionRowBuilder().addComponents(
              new ButtonBuilder().setCustomId('ec:refresh').setLabel('refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
              new ButtonBuilder().setCustomId('ec:toggle').setLabel(showResolved ? 'hide resolved' : 'show resolved').setStyle(ButtonStyle.Secondary),
              new ButtonBuilder().setCustomId('ec:clear').setLabel('clear resolved').setEmoji('🧹').setStyle(ButtonStyle.Secondary),
            ),
          ],
        };
      };

      await i.reply(render());
      const msg = await i.fetchReply();
      const collector = msg.createMessageComponentCollector({ time: 10 * 60_000 });

      collector.on('collect', async (x) => {
        if (x.user.id !== i.user.id) return x.reply({ embeds: [embeds.warn('open your own with `/error-console`~')], flags: eph });
        const list = db.global().errors;
        let fixMsg = null;
        switch (x.customId) {
          case 'ec:select': selected = x.values[0]; view = 'detail'; break;
          case 'ec:back': view = 'list'; break;
          case 'ec:toggle': showResolved = !showResolved; break;
          case 'ec:resolve': { const r = errors.get(selected); if (r) { r.resolved = !r.resolved; db.save(); } break; }
          case 'ec:fix': {
            // The bot can't rewrite its own code, so this queues the error for
            // Muse (who has the code) instead of pretending to fix it here.
            if (!access.isDev(x.user.id)) { fixMsg = 'that button is for the bot developers only.'; break; }
            const r = errors.get(selected);
            if (!r) { fixMsg = 'that error is gone from the console now.'; break; }
            const res = fixRequests.queue(r, { requestedBy: x.user.id, requestedByTag: x.user.tag });
            if (res.already) { fixMsg = `already sent to Muse — a fix for \`${r.id}\` is still pending.`; break; }
            r.fixRequestedAt = Date.now();
            r.fixRequestedBy = x.user.id;
            db.save();
            fixMsg = `sent to Muse 🛠️ — I'll look at \`${r.id}\` and fix it, and let you know in chat.`;
            break;
          }
          case 'ec:delete': { const at = list.findIndex((r) => r.id === selected); if (at >= 0) list.splice(at, 1); db.save(); view = 'list'; break; }
          case 'ec:clear': db.global().errors = list.filter((r) => !r.resolved); db.save(); break;
          default: break; // refresh
        }
        await x.update(render());
        if (fixMsg) await x.followUp({ embeds: [embeds.make(colors.butter, fixMsg, 'fix requested')], flags: eph }).catch(() => {});
      });
      collector.on('end', () => i.editReply({ components: [] }).catch(() => {}));
    },
  },

  // ---------------------------------------------------------------- fix it (fallback for the error-console button)
  {
    data: new SlashCommandBuilder().setName('fix').setDescription('ask Muse to fix an error from the error console')
      .setDefaultMemberPermissions(P.Administrator)
      .addStringOption((o) => o.setName('error').setDescription('error id from the error console, e.g. E-AF7CE1').setRequired(true).setMaxLength(20))
      .addStringOption((o) => o.setName('note').setDescription('short note for Muse about the error').setRequired(false).setMaxLength(200)),
    async execute(i) {
      const id = i.options.getString('error', true).trim().toUpperCase();
      const note = i.options.getString('note') ?? null;
      const rec = errors.get(id);
      if (!rec) return i.reply({ embeds: [embeds.error(`can't find an error with id \`${id}\` in the console — open \`/error-console\` and copy the id from there.`)], flags: eph });
      const res = fixRequests.queue(rec, { requestedBy: i.user.id, requestedByTag: i.user.tag, note });
      if (res.already) return i.reply({ embeds: [embeds.make(colors.butter, `already sent to Muse — a fix for \`${id}\` is still pending.`, 'fix requested')], flags: eph });
      rec.fixRequestedAt = Date.now();
      rec.fixRequestedBy = i.user.id;
      db.save();
      return i.reply({ embeds: [embeds.make(colors.mint, `sent to Muse 🛠️ — I'll look at \`${id}\` and fix it, and let you know in chat.`, 'fix requested')], flags: eph });
    },
  },
];

module.exports = { category: 'developer', commands };
