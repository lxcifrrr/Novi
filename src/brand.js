// one-time: sets the bot's avatar to the NOVI mascot  ->  npm run brand
require('dotenv').config();
const { Client, GatewayIntentBits } = require('discord.js');
const path = require('path');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once('ready', async () => {
  try {
    await client.user.setAvatar(path.join(__dirname, '../assets/avatar.png'));
    console.log('✦ avatar updated!');
  } catch (e) {
    console.error('✖ could not set avatar (discord limits this to a couple of changes per hour):', e.message);
  }
  client.destroy();
});
client.login(process.env.DISCORD_TOKEN);
