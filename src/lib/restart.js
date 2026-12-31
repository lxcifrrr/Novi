/**
 * Restart / reload announcements.
 * Before shutting down, the restart command saves the message it posted to data/restart.json.
 * When the bot comes back online, announceRestart() edits that SAME message to say it's back.
 */
const fs = require('fs');
const path = require('path');
const embeds = require('./embeds');
const { colors } = require('./theme');
const { formatDuration } = require('./time');

const FILE = path.join(__dirname, '../../data/restart.json');

exports.save = (info) => {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(info));
};

exports.take = () => {
  try {
    const info = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    fs.unlinkSync(FILE);
    return info;
  } catch { return null; }
};

const resultEmbed = (client, info) => {
  const took = Date.now() - info.at;
  return embeds.make(colors.mint, [
    '✅ **online!**',
    `-# restarted by <@${info.userId}> ・ back after ${took < 1000 ? '<1s' : formatDuration(took)}`,
  ].join('\n'), 'restart complete').addFields(
    { name: 'ping', value: `${Math.max(0, Math.round(client.ws.ping))}ms`, inline: true },
    { name: 'servers', value: `${client.guilds.cache.size}`, inline: true },
    { name: 'commands', value: `${client.commands?.size ?? '—'}`, inline: true },
  ).setTimestamp();
};

/** call once when the bot is ready */
exports.announceRestart = async (client) => {
  const info = exports.take();
  if (!info) return;
  try {
    const ch = await client.channels.fetch(info.channelId);
    const msg = await ch.messages.fetch(info.messageId);
    await msg.edit({ embeds: [resultEmbed(client, info)], components: [], content: null });
    console.log(`✧ restart announced (edited message ${info.messageId})`);
  } catch (e) {
    console.error('[restart] could not edit the restart message:', e.message);
  }
};
