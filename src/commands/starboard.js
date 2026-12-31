const { Events, EmbedBuilder } = require('discord.js');
const db = require('../lib/db');
const { colors } = require('../lib/theme');
const { isModuleOn } = require('../lib/modules');

async function update(client, reaction) {
  if (reaction.partial) reaction = await reaction.fetch().catch(() => null);
  if (!reaction || reaction.emoji.name !== '⭐') return;
  const msg = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
  if (!msg?.guild) return;
  if (!isModuleOn(msg.guild.id, 'starboard')) return; // Batch 2 module gate

  const sb = db.guild(msg.guild.id).starboard;
  if (!sb.channel || msg.channelId === sb.channel) return;
  const board = msg.guild.channels.cache.get(sb.channel);
  if (!board) return;

  const stars = reaction.count;
  const header = `⭐ **${stars}** ・ <#${msg.channelId}>`;
  const posted = sb.posted[msg.id];

  if (posted) {
    const pm = await board.messages.fetch(posted).catch(() => null);
    if (pm) await pm.edit({ content: header }).catch(() => {});
    return;
  }
  if (stars < sb.threshold) return;

  const e = new EmbedBuilder()
    .setColor(colors.butter)
    .setAuthor({ name: msg.author.username, iconURL: msg.author.displayAvatarURL() })
    .setDescription(`${msg.content || '\u200b'}\n\n[jump to message ↗](${msg.url})`)
    .setTimestamp(msg.createdAt);
  const img = msg.attachments.find((a) => a.contentType?.startsWith('image/'));
  if (img) e.setImage(img.url);

  const sent = await board.send({ content: header, embeds: [e] }).catch(() => null);
  if (sent) { sb.posted[msg.id] = sent.id; db.save(); }
}

module.exports = {
  events: {
    [Events.MessageReactionAdd]: update,
    [Events.MessageReactionRemove]: update,
  },
};
