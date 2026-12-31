/** /repost <link> — repost a TikTok / X / Instagram / Reddit / YouTube-Shorts video with a credit card */
const { SlashCommandBuilder, AttachmentBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const repost = require('../lib/repostkit');
const { clean } = require('../lib/text');

const eph = MessageFlags.Ephemeral;
const DEFAULT_LIMIT = 10 * 1024 * 1024; // discord's upload limit when a server isn't boosted
const SUPPORTED = repost.PLATFORMS.map((p) => p.name).join(', ');

function card(post, user) {
  const stats = [['👀', post.stats?.views], ['❤️', post.stats?.likes], ['💬', post.stats?.comments], ['🔁', post.stats?.shares]]
    .map(([emoji, n]) => [emoji, repost.num(n)]).filter(([, n]) => n).map(([emoji, n]) => `${emoji} ${n}`).join('  ·  ');
  const caption = clean(post.title ?? '', '').slice(0, 300);
  const e = embeds.make(post.platform.color, [caption, stats].filter(Boolean).join('\n\n') || null);
  if (post.author?.name) e.setAuthor({ name: clean(post.author.handle ?? post.author.name, post.author.name).slice(0, 60), iconURL: post.author.avatar ?? undefined, url: post.author.url ?? undefined });
  return e.setFooter({ text: `${post.platform.emoji} ${post.platform.name} ・ reposted by ${clean(user.displayName ?? user.username, user.username)}` });
}

const commands = [
  {
    data: new SlashCommandBuilder().setName('repost').setDescription('repost a TikTok, X, Instagram… video in this channel')
      .addStringOption((o) => o.setName('url').setDescription('the link (or reply to a message that has one)').setMaxLength(500)),
    async execute(i) {
      if (!db.guild(i.guild.id).repost.enabled) return i.reply({ embeds: [embeds.warn('reposting is turned off in this server.')], flags: eph });

      let text = i.options.getString('url');
      if (!text && i.message?.reference?.messageId) { // `n!repost` as a reply to a message with a link
        const replied = await i.channel.messages.fetch(i.message.reference.messageId).catch(() => null);
        text = [replied?.content, ...(replied?.embeds ?? []).map((e) => e.url)].filter(Boolean).join(' ');
      }
      const found = repost.detect(text);
      if (!found) return i.reply({ embeds: [embeds.error(`give me a link from ${SUPPORTED}.`)], flags: eph });

      await i.deferReply();
      const limit = Math.max(1_000_000, (i.guild.maximumUploadLimit ?? DEFAULT_LIMIT) - 300_000);
      const fixer = repost.fixerLink(found);
      try {
        const post = await repost.resolve(found);
        const files = await repost.prepare(post, limit);
        await i.editReply({
          embeds: [card(post, i.member ?? i.user)],
          files: files.map((f) => new AttachmentBuilder(f.buffer, { name: f.name })),
          components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(`open on ${post.platform.name}`).setURL(found.url))],
        });
      } catch (err) {
        if (!(err instanceof repost.RepostError) && !/media|redirect|link/i.test(err.message ?? '')) throw err; // real bugs go to the error console
        const why = {
          'needs-provider': `${found.platform.name} needs a downloader that isn't set up here yet.`,
          toobig: `that video is bigger than this server's ${Math.round(limit / 1048576)} MB upload limit.`,
          nomedia: err.message,
        }[err.code] ?? `i couldn't fetch that (${String(err.message).slice(0, 100)}).`;
        if (fixer && err.code !== 'nomedia') {
          return i.editReply({ content: `${fixer}\n-# ${why} here's a discord-friendly link instead — it may not always play`, embeds: [], files: [], components: [] });
        }
        await i.editReply({ embeds: [embeds.error(why)], files: [], components: [] });
      }
    },
  },
];

module.exports = { category: 'utilities', commands };
