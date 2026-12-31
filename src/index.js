require('dotenv').config();
require('./proxy-ws'); // gateway WebSocket must go through the egress proxy
const { Client, GatewayIntentBits, Partials, Collection, Events, ActivityType, MessageFlags } = require('discord.js');
const { loadModules } = require('./lib/loader');
const { runCommand, handleMessage } = require('./lib/dispatch');
const embeds = require('./lib/embeds');
const errors = require('./lib/errors');
const access = require('./lib/access');
const db = require('./lib/db');
const { prefix } = require('./lib/theme');
const { announceRestart } = require('./lib/restart');
require('./lib/logbuf').install(); // keep recent console lines for /dev logs

if (!process.env.DISCORD_TOKEN) {
  console.error('✖ missing DISCORD_TOKEN — copy .env.example to .env and fill it in');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,    // privileged: "Server Members Intent"
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,  // privileged: "Message Content Intent" (needed for n!prefix + @mention commands)
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,        // temporary voice rooms
    GatewayIntentBits.GuildScheduledEvents,    // event reminders
    GatewayIntentBits.GuildModeration,         // event logging: bans/unbans
    GatewayIntentBits.GuildInvites,            // event logging: invites
    GatewayIntentBits.GuildEmojisAndStickers,  // event logging: emoji/stickers
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction],
  allowedMentions: { parse: [], repliedUser: false },
});

// NOVI intentionally registers one handler per module event (15 clientReady +
// 15 messageCreate at last count, plus the core handlers below), so Node's
// default limit of 10 warns on every startup. Raise it with headroom while
// still catching a runaway registration loop.
client.setMaxListeners(40);

// ---------- registry (reloadable with /dev reload) ----------
client.commands = new Collection();
client.aliases = new Collection();
client.shortcuts = new Map();
const buttons = new Map();

function register(loaded) {
  client.commands.clear();
  client.aliases.clear();
  client.shortcuts.clear();
  buttons.clear();
  for (const c of loaded.commands) {
    client.commands.set(c.data.name, c);
    for (const a of c.aliases) if (!client.commands.has(a)) client.aliases.set(a, c);
    for (const [word, path] of Object.entries(c.shortcuts)) client.shortcuts.set(word, { cmd: c, path });
  }
  for (const [k, h] of loaded.buttons) buttons.set(k, h);
}

const loaded = loadModules();
register(loaded);
client.reloadModules = () => { register(loadModules({ fresh: true })); return client.commands.size; };

// module events (welcome, xp, giveaway timers, starboard…)
for (const { event, handler } of loaded.events) {
  client.on(event, (...args) =>
    Promise.resolve(handler(client, ...args)).catch((e) => errors.report(client, e, { source: 'event', command: String(event) })),
  );
}

// n!prefix + @mention commands
client.on(Events.MessageCreate, (msg) =>
  handleMessage(client, msg).catch((e) => errors.report(client, e, { source: 'prefix', command: 'handleMessage', userId: msg.author?.id, guildId: msg.guildId })),
);

// slash commands + buttons
client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isChatInputCommand()) {
      const cmd = client.commands.get(i.commandName);
      if (!cmd) return;
      if (!i.inGuild()) return void i.reply({ embeds: [embeds.error('i only work inside servers~')], flags: MessageFlags.Ephemeral });
      return await runCommand(client, cmd, i, 'slash');
    }
    if (i.isButton()) {
      for (const [key, handler] of buttons) {
        if (i.customId === key || i.customId.startsWith(key + ':')) return await handler(i, client);
      }
    }
  } catch (err) {
    const rec = errors.report(client, err, { source: 'button', command: i.customId, userId: i.user?.id, guildId: i.guildId, channelId: i.channelId });
    const payload = { embeds: [errors.userEmbed(rec, access.isDev(i.user?.id))], flags: MessageFlags.Ephemeral };
    if (i.replied || i.deferred) i.followUp(payload).catch(() => {});
    else i.reply(payload).catch(() => {});
  }
});

// ---------- ready + rotating status ----------
client.once(Events.ClientReady, (c) => {
  console.log(`✦ logged in as ${c.user.tag} ・ ${c.guilds.cache.size} servers ・ ${client.commands.size} commands ・ prefix ${prefix}`);
  if (!access.devIds().length) console.warn('⚠ DEV_IDS is empty — developer commands and error alerts are disabled');
  const statuses = [
    { type: ActivityType.Watching, name: () => `over ${c.guilds.cache.size} cozy servers` },
    { type: ActivityType.Listening, name: () => 'to your commands ♡' },
    { type: ActivityType.Playing, name: () => 'with stardust ✦' },
    { type: ActivityType.Custom, name: () => `/help ・ ${prefix}help` },
  ];
  let n = 0;
  client.statusOverride = null; // set with /dev status
  const set = () => {
    if (client.statusOverride) {
      return c.user.setPresence({
        status: 'online',
        activities: [{ name: 'custom', state: client.statusOverride, type: ActivityType.Custom }],
      });
    }
    const s = statuses[n++ % statuses.length];
    const activity = s.type === ActivityType.Custom
      ? { name: 'custom', state: s.name(), type: ActivityType.Custom }
      : { name: s.name(), type: s.type };
    c.user.setPresence({ status: 'online', activities: [activity] });
  };
  client.applyStatus = set;
  set();
  setInterval(set, 30_000);
  announceRestart(client); // edits the "restarting…" message if a dev restarted me
  require('./lib/icons').loadFromApplication(client); // lucide menu icons (see /dev icons)
});

// ---------- every kind of failure ends up in the error console ----------
client.on(Events.Error, (e) => errors.report(client, e, { source: 'client' }));
client.on(Events.ShardError, (e) => errors.report(client, e, { source: 'shard' }));
process.on('unhandledRejection', (e) => errors.report(client, e, { source: 'unhandledRejection' }));
process.on('uncaughtException', (e) => errors.report(client, e, { source: 'uncaughtException' }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { db.flush(); process.exit(0); });

client.login(process.env.DISCORD_TOKEN).catch((e) => {
  errors.report(client, e, { source: 'login' });
  setTimeout(() => process.exit(1), 500);
});
