/** background counters: messages, streaks, member joins/leaves (no commands here) */
const { Events } = require('discord.js');
const core = require('../lib/core');
const insights = require('../lib/insights');
const db = require('../lib/db');
const privacy = require('../lib/privacy');

module.exports = {
  category: 'utilities',
  commands: [],
  events: {
    [Events.MessageCreate]: async (client, msg) => {
      if (!msg.guild || msg.author.bot || msg.webhookId) return;
      if (privacy.isOptedOut(msg.author.id)) return; // user opted out of tracking (n!privacy optout on)
      core.bump(msg.guild.id, msg.author.id, 'messages');
      core.touchStreak(msg.guild.id, msg.author.id);
      insights.message(msg.guild.id, msg.channelId, msg.author.id); // counts only
    },
    [Events.GuildMemberAdd]: async (client, member) => { if (!member.user.bot) { insights.join(member.guild.id); db.save(); } },
    [Events.GuildMemberRemove]: async (client, member) => { insights.leave(member.guild.id); db.save(); },
    [Events.ClientReady]: (client) => {
      insights.pruneAll();
      setInterval(() => insights.pruneAll(), 6 * 3600_000);
    },
  },
};
