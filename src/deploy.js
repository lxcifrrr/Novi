require('dotenv').config();
const { REST, Routes } = require('discord.js');
const { loadModules } = require('./lib/loader');

const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID, DEV_GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error('✖ set DISCORD_TOKEN and CLIENT_ID in .env first');
  process.exit(1);
}

const all = loadModules().commands;
// Discord caps global slash commands at 100: staff/setup commands marked
// `slash: false` stay prefix-only (n!…) and are not registered as slash.
const toBody = (list) => list.filter((c) => c.slash !== false).map((c) => ({ ...c.data.toJSON(), contexts: [0] })); // guild-only
const publicCmds = all.filter((c) => c.category !== 'developer');
const devCmds = all.filter((c) => c.category === 'developer');
const rest = new REST().setToken(DISCORD_TOKEN);

(async () => {
  // public commands: one test guild (instant) or global
  const devHere = DEV_GUILD_ID && DEV_GUILD_ID === GUILD_ID;
  const body = toBody(devHere ? all : publicCmds);
  if (GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body });
    console.log(`✦ registered ${body.length} commands to guild ${GUILD_ID}`);
  } else {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body });
    console.log(`✦ registered ${body.length} commands globally (can take a bit to appear)`);
  }

  // developer commands: only ever visible in the dev server
  if (DEV_GUILD_ID && !devHere) {
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, DEV_GUILD_ID), { body: toBody(devCmds) });
    console.log(`✦ registered ${devCmds.length} developer commands to dev guild ${DEV_GUILD_ID}`);
  } else if (!DEV_GUILD_ID) {
    console.log('ℹ no DEV_GUILD_ID set — developer commands work via prefix only (e.g. n!dev stats)');
  }
})().catch((e) => { console.error(e); process.exit(1); });
