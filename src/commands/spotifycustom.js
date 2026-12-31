/** Spotify custom cards — the fmcustom model, for Spotify.
 *  `n!spotifycustom` lets each member design their own now-playing card with
 *  the same block script language fm uses, and `n!spotifycustom bind <name>`
 *  gives that card its own command name (e.g. `n!mynowplaying`).
 *  One layout per user (db.global().spotifyscripts), bindings per server
 *  (db.guild().spotifycards). Prefix-only: NOVI is at Discord's 100
 *  slash-command cap. */
const {
  SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder,
} = require('discord.js');
const embeds = require('../lib/embeds');
const db = require('../lib/db');
const spotify = require('../lib/spotify');
const spscript = require('../lib/spscript');
const card = require('../lib/spotifycard');
const access = require('../lib/access');
const { colors, prefix } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const NOT_SETUP = "Spotify isn't set up yet — the bot owner needs to add the Spotify app credentials.";

const FRIENDLY = {
  not_configured: NOT_SETUP,
  not_linked: 'link your Spotify first with `n!spotify link`',
  auth: 'link your Spotify first with `n!spotify link`',
  premium: 'you need Spotify Premium for that',
  no_device: 'open Spotify on one of your devices first',
  nothing_playing: 'nothing playing right now',
  api: "Spotify isn't responding right now — try again in a bit.",
};
const friendly = (e) => FRIENDLY[e?.kind] ?? FRIENDLY.api;
const isSpotifyError = (e) =>
  e instanceof spotify.SpotifyError || (e && typeof e.kind === 'string' && e.kind in FRIENDLY);

// ---------- the customisation panel (mirrors fm's openFmPanel) ----------
// Prefix has no modals, so "write script" collects the script as the user's
// next message instead of opening a modal.
const spBtn = (id, label, emoji, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`spc:${id}`).setLabel(label).setEmoji(emoji).setStyle(style);

async function openSpPanel(i) {
  const render = () => {
    const mine = card.getScript(i.user.id);
    return {
      embeds: [embeds.base(null, 'customize your spotify')
        .setDescription(`${mine ? `✧ your **custom script** is active (${mine.length} characters)` : 'you\'re using the **default look**'}\n\npick a **preset**, or write your own script with the buttons below.`)
        .addFields(
          { name: 'blocks', value: spscript.SYNTAX },
          { name: 'tip', value: 'variables like `{spotify.track}` go inside a block, e.g. `{text: now playing {spotify.track}}`. tap **variables** to see them all — or `n!variables spotify` for the full list.' },
          { name: 'your own command', value: `want a command that shows just your card? \`n!spotifycustom bind <name>\` — e.g. \`n!spotifycustom bind mynowplaying\`, then anyone can run \`n!mynowplaying\` to see their own card.` },
        )],
      components: [
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId('spc:preset').setPlaceholder('choose a preset')
            .addOptions(Object.entries(spscript.PRESETS).map(([value, [label, description]]) => ({ value, label, description }))),
        ),
        new ActionRowBuilder().addComponents(
          spBtn('edit', 'write script', '✏️', ButtonStyle.Primary), spBtn('preview', 'preview', '👁️'),
          spBtn('vars', 'variables', '📚'), spBtn('reset', 'reset', '♻️', ButtonStyle.Danger),
        ),
      ],
    };
  };

  await i.reply(render());
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 15 * 60_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) return x.reply({ embeds: [embeds.warn('open your own with `n!spotifycustom`~')], flags: eph });
    const act = x.customId.slice(4);

    if (act === 'preset') { card.setScript(i.user.id, spscript.PRESETS[x.values[0]][2]); return x.update(render()); }
    if (act === 'reset') { card.clearScript(i.user.id); return x.update(render()); }
    if (act === 'vars') return x.reply({ embeds: [embeds.base(spscript.VARIABLES, 'variables')], flags: eph });

    if (act === 'edit') {
      await x.reply({
        embeds: [embeds.base('send your script as your next message in this channel — you have 60 seconds.\n-# paste it in one message, with blocks like `{text: …}`. it disappears from the channel once it\'s saved.', 'write your spotify script')],
        flags: eph,
      });
      const mc = i.channel.createMessageCollector({ filter: (m) => m.author.id === i.user.id, time: 60_000, max: 1 });
      mc.on('collect', async (m) => {
        const text = (m.content ?? '').trim();
        try { spscript.validate(text, i.member); }
        catch (e) { return x.followUp({ embeds: [embeds.error(e.message)], flags: eph }); }
        card.setScript(i.user.id, text);
        await m.delete().catch(() => {});
        await x.followUp({ embeds: [embeds.success('saved! try `n!spotify now` ♡')], flags: eph }).catch(() => {});
        await i.editReply(render()).catch(() => {});
      });
      mc.on('end', (collected) => {
        if (!collected.size) x.followUp({ embeds: [embeds.warn("time's up — tap **write script** again when you're ready.")], flags: eph }).catch(() => {});
      });
      return;
    }

    if (act === 'preview') {
      if (!spotify.configured()) return x.reply({ embeds: [embeds.error(NOT_SETUP)], flags: eph });
      if (!spotify.isLinked(i.user.id)) return x.reply({ embeds: [embeds.error('link your Spotify first with `n!spotify link`')], flags: eph });
      await x.deferReply({ flags: eph });
      try {
        const payload = await card.nowPlayingCard(i.user.id, i.member, i.channel);
        if (!payload) return x.editReply({ embeds: [embeds.warn('nothing playing right now')] });
        return x.editReply(payload);
      } catch (e) {
        const msg = isSpotifyError(e) ? friendly(e) : e?.name === 'TimeoutError' ? 'Spotify is taking too long to answer — try again in a bit.' : `couldn't build that: ${e.message.slice(0, 150)}`;
        return x.editReply({ embeds: [embeds.error(msg)] });
      }
    }
  });
  collector.on('end', () => i.editReply({ components: [] }).catch(() => {}));
}

// ---------- commands ----------
const commands = [
  {
    section: 'music',
    slash: false,
    defaultSub: 'panel',
    data: new SlashCommandBuilder().setName('spotifycustom').setDescription('design your own Spotify now-playing card')
      .addSubcommand((s) => s.setName('panel').setDescription('open the customisation panel'))
      .addSubcommand((s) => s.setName('set').setDescription('paste a script to save it right away')
        .addStringOption((o) => o.setName('script').setDescription('your layout script').setRequired(true).setMaxLength(spscript.MAX_SCRIPT)))
      .addSubcommand((s) => s.setName('preset').setDescription('apply a preset layout')
        .addStringOption((o) => o.setName('name').setDescription('which preset').setRequired(true)
          .addChoices(...Object.entries(spscript.PRESETS).map(([value, [label]]) => ({ name: label, value })))))
      .addSubcommand((s) => s.setName('preview').setDescription('see your card against what is playing now'))
      .addSubcommand((s) => s.setName('reset').setDescription('go back to the default card'))
      .addSubcommand((s) => s.setName('vars').setDescription('all the variables you can use in a layout'))
      .addSubcommand((s) => s.setName('bind').setDescription('give your card its own command name')
        .addStringOption((o) => o.setName('name').setDescription('the command name, e.g. mynowplaying').setRequired(true).setMaxLength(20)))
      .addSubcommand((s) => s.setName('unbind').setDescription('remove a card command name')
        .addStringOption((o) => o.setName('name').setDescription('the command name to remove').setRequired(true).setMaxLength(20)))
      .addSubcommand((s) => s.setName('binds').setDescription("list this server's card command names"))
      .addSubcommand((s) => s.setName('help').setDescription('show the spotifycustom help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'spotifycustom');
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });

      // Bare `n!spotifycustom` opens the panel (fmcustom-style). `defaultSub:
      // 'panel'` makes a bare call parse as `panel`, so catch it here: only
      // when nothing was typed after the command. A pasted script (starts
      // with a block) saves straight away; anything else gets the usage error.
      if (sub === 'panel') {
        const input = String(i.input ?? '').trim();
        if (!input) return openSpPanel(i);
        if (input.startsWith('{')) {
          try { spscript.validate(input, i.member); }
          catch (e) { return bad(e.message); }
          card.setScript(i.user.id, input);
          return ok('saved! try `n!spotify now` ♡ (`n!spotifycustom` opens the panel to preview or reset)');
        }
        return bad(`i don't know \`${input.split(/\s+/)[0]}\` — try \`n!spotifycustom help\``);
      }

      if (sub === 'set') {
        const pasted = i.options.getString('script', true).trim();
        try { spscript.validate(pasted, i.member); }
        catch (e) { return bad(e.message); }
        card.setScript(i.user.id, pasted);
        return ok('saved! try `n!spotify now` ♡ (`n!spotifycustom` opens the panel to preview or reset)');
      }

      if (sub === 'preset') {
        const name = i.options.getString('name', true);
        card.setScript(i.user.id, spscript.PRESETS[name][2]);
        return ok(`the **${spscript.PRESETS[name][0]}** preset is on — try \`n!spotify now\` ♡`);
      }

      if (sub === 'preview') {
        if (!spotify.configured()) return bad(NOT_SETUP);
        if (!spotify.isLinked(i.user.id)) return bad('link your Spotify first with `n!spotify link`');
        try {
          const payload = await card.nowPlayingCard(i.user.id, i.member, i.channel);
          if (!payload) return i.reply({ embeds: [embeds.warn('nothing playing right now')] });
          return i.reply(payload);
        } catch (e) {
          if (isSpotifyError(e)) return bad(friendly(e));
          if (e?.name === 'TimeoutError') return bad('Spotify is taking too long to answer — try again in a bit.');
          throw e;
        }
      }

      if (sub === 'reset') {
        card.clearScript(i.user.id);
        return ok("back to the default card ♡");
      }

      if (sub === 'vars') {
        return i.reply({ embeds: [embeds.base(`${spscript.VARIABLES}\n\n-# full list: \`n!variables spotify\``, 'variables')] });
      }

      if (sub === 'binds') {
        const g = db.guild(i.guild.id);
        const names = Object.keys(g.spotifycards ?? {});
        return i.reply({
          embeds: [embeds.base(
            names.length
              ? names.map((n) => `\`${prefix}${n}\` ・ used ${g.spotifycards[n].uses ?? 0}×${g.spotifycards[n].by ? ` ・ <@${g.spotifycards[n].by}>` : ''}`).join('\n')
              : 'none yet — bind one with `n!spotifycustom bind <name>`',
            `spotify card commands (${names.length}/${card.MAX_BINDS})`,
          )],
        });
      }

      // bind / unbind are staff-only (like creating a custom command) — the
      // bound name itself is open to everyone, and shows the invoker's card.
      if (!access.isStaff(i.member)) return bad('only staff can do that.');
      const name = i.options.getString('name', true).toLowerCase();
      const g = db.guild(i.guild.id);
      if (sub === 'bind') {
        const why = card.bindError(client, i.guild, name);
        if (why) return bad(why);
        if (Object.keys(g.spotifycards ?? {}).length >= card.MAX_BINDS) return bad(`a server can have up to ${card.MAX_BINDS} Spotify card commands.`);
        (g.spotifycards ??= {})[name] = { uses: 0, by: i.user.id, at: Date.now() };
        db.save();
        return i.reply({ embeds: [embeds.make(colors.mint, `\`${prefix}${name}\` is ready — try **${prefix}${name}** ♡\n-# it shows whoever runs it their own card (their custom layout when they have one, else the default)`, '✧ card command bound')] });
      }
      if (sub === 'unbind') {
        if (!g.spotifycards?.[name]) return bad(`\`${name}\` isn't a Spotify card command.`);
        delete g.spotifycards[name];
        db.save();
        return ok(`unbound \`${prefix}${name}\``);
      }
      return bad('something went wrong — try again in a bit.');
    },
  },
];

module.exports = { category: 'music', commands };
