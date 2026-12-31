/** /userinfo as an image card · /uicustom (themes, background, ring) · name history for the History button */
const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder, MessageFlags, Events, PermissionFlagsBits: P,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const { THEMES, RINGS, ACCENTS, renderUserCard, checkBackground } = require('../lib/uicard');
const icons = require('../lib/icons');
const { parseColor, hex } = require('../lib/embedkit');
const { colors, footer } = require('../lib/theme');
const { rel, date } = require('../lib/ui');
const privacy = require('../lib/privacy');

const eph = MessageFlags.Ephemeral;
const cards = () => db.global().uicards;
const history = () => db.global().namehistory;

// ---------- data for the card ----------
function accessLabel(member, guild) {
  if (!member) return '—';
  if (member.id === guild.ownerId) return 'Server owner';
  const p = member.permissions;
  if (p.has(P.Administrator)) return 'Administrator';
  if (p.has(P.ManageGuild) || p.has(P.ManageChannels) || p.has(P.ManageRoles)) return 'Manager';
  if (p.has(P.KickMembers) || p.has(P.BanMembers) || p.has(P.ModerateMembers) || p.has(P.ManageMessages)) return 'Moderator';
  return member.user.bot ? 'Bot' : 'Member';
}

async function joinPosition(guild, member) {
  if (!member?.joinedTimestamp || guild.memberCount > 5000) return null;
  let all = guild.members.cache;
  if (all.size < guild.memberCount) all = await guild.members.fetch().catch(() => guild.members.cache);
  let pos = 1;
  for (const m of all.values()) if (m.joinedTimestamp && m.joinedTimestamp < member.joinedTimestamp) pos++;
  return pos;
}

async function cardData(guild, user, member, style = {}) {
  const top = member?.roles.highest;
  const hasTop = top && top.id !== guild.id;
  return {
    id: user.id, username: user.username, displayName: member?.displayName ?? user.displayName ?? user.username,
    avatarURL: (member ?? user).displayAvatarURL({ extension: 'png', size: 256, forceStatic: true }),
    created: user.createdAt, joined: member?.joinedAt ?? null, position: await joinPosition(guild, member),
    access: accessLabel(member, guild), nickname: member?.nickname ?? null,
    topRole: hasTop ? top.name : null, topRoleColor: hasTop && top.color ? hex(top.color) : null, isBot: user.bot,
    theme: style.theme, accent: style.accent, ring: style.ring, bgURL: style.bg, dim: style.dim,
  };
}

const fallbackEmbed = (guild, user, member) => {
  const e = new EmbedBuilder().setColor(colors.main).setAuthor({ name: user.username, iconURL: user.displayAvatarURL() })
    .setThumbnail(user.displayAvatarURL({ size: 256 })).setDescription(`${user} ・ \`${user.id}\``)
    .addFields({ name: 'created', value: `${date(user.createdAt)}\n${rel(user.createdAt)}`, inline: true }).setFooter({ text: footer });
  if (member) {
    const roles = member.roles.cache.filter((r) => r.id !== guild.id).sort((a, b) => b.position - a.position);
    e.addFields({ name: 'joined', value: `${date(member.joinedAt)}\n${rel(member.joinedAt)}`, inline: true },
      { name: `roles (${roles.size})`, value: roles.size ? roles.first(8).join(' ') : 'none' });
  }
  return e;
};

// ---------- name history ----------
function pushHistory(id, entry) {
  if (privacy.isOptedOut(id)) return; // user opted out of tracking (n!privacy optout on)
  const list = (history()[id] ??= []);
  list.unshift({ ...entry, at: Date.now() });
  if (list.length > 25) list.length = 25;
  db.save();
}
/** remember the last name we saw; record a change when it differs */
function seeName(user) {
  if (privacy.isOptedOut(user.id)) return; // user opted out of tracking (n!privacy optout on)
  const last = db.global().lastnames;
  const now = [user.username, user.globalName ?? null];
  const was = last[user.id];
  last[user.id] = now;
  if (!was) return;
  if (was[0] !== now[0]) pushHistory(user.id, { t: 'username', from: was[0], to: now[0] });
  if (was[1] !== now[1]) pushHistory(user.id, { t: 'display name', from: was[1], to: now[1] });
}

function historyEmbed(guild, user) {
  const list = (history()[user.id] ?? []).filter((h) => h.t !== 'nickname' || h.g === guild.id).slice(0, 12);
  const body = list.length
    ? list.map((h) => `**${h.t}** ・ \`${h.from ?? 'none'}\` → \`${h.to ?? 'removed'}\`\n-# ${rel(h.at)}`).join('\n')
    : 'no changes recorded yet ♡\n-# i start tracking when i first see someone';
  return embeds.base(body, `📜 name history ・ ${user.username}`).setThumbnail(user.displayAvatarURL({ size: 128 }));
}

const events = {
  [Events.MessageCreate]: async (client, msg) => { if (msg.guild && !msg.author.bot) seeName(msg.author); },
  [Events.GuildMemberUpdate]: async (client, oldM, newM) => {
    seeName(newM.user);
    if (!oldM.partial && oldM.nickname !== newM.nickname) pushHistory(newM.id, { t: 'nickname', g: newM.guild.id, from: oldM.nickname, to: newM.nickname });
  },
  [Events.UserUpdate]: async (client, oldU, newU) => { seeName(newU); },
};

// ---------- /uicustom panel ----------
const field = (id, label, o = {}) => new ActionRowBuilder().addComponents(
  new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(!!o.required)
    .setMaxLength(o.max ?? 300).setPlaceholder(o.placeholder ?? ''),
);

function summary(st) {
  const bits = [`🎨 theme **${st.theme ?? 'cosmic'}**`, `ring **${RINGS[st.ring ?? 'dots'][1]}**`, `background **${st.bg ? 'custom' : 'none'}**`];
  if (st.accent) bits.push(`accent **${st.accent}**`);
  return bits.join(' ・ ');
}

async function openPanel(i) {
  const uid = i.user.id;
  const current = () => cards()[uid] ?? {};
  const set = (patch) => {
    const next = { ...current(), ...patch };
    for (const k of Object.keys(next)) if (next[k] == null) delete next[k];
    if (Object.keys(next).length) cards()[uid] = next; else delete cards()[uid];
    db.save();
  };

  const build = async (fresh = false) => {
    const st = current();
    const png = await renderUserCard(await cardData(i.guild, i.user, i.member, st));
    return {
      content: summary(st),
      files: [new AttachmentBuilder(png, { name: 'novi-profile.png' })],
      ...(fresh ? {} : { attachments: [] }), // swap the old preview out
      components: [
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId('ui:theme').setPlaceholder('choose a theme')
            .addOptions(Object.entries(THEMES).map(([value, t]) => ({ value, label: t.label, emoji: icons.emoji(`ui.theme.${value}`, t.emoji), description: t.blurb, default: (st.theme ?? 'cosmic') === value }))),
        ),
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId('ui:ring').setPlaceholder('choose a ring style')
            .addOptions(Object.entries(RINGS).map(([value, [emoji, label, description]]) => ({ value, label, emoji: icons.emoji(`ui.ring.${value}`, emoji), description, default: (st.ring ?? 'dots') === value }))),
        ),
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId('ui:accentpick').setPlaceholder('choose an accent colour')
            .addOptions(Object.entries(ACCENTS).map(([value, [emoji, label, hexv]]) => ({
              value, label, emoji: icons.emoji(`ui.accent.${value}`, emoji), description: hexv ?? 'use the theme colour',
              default: (st.accent
                ? (Object.entries(ACCENTS).find(([, [, , h]]) => h && h.toLowerCase() === st.accent.toLowerCase())?.[0] ?? null)
                : 'theme') === value,
            }))),
        ),
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder().setCustomId('ui:more').setPlaceholder('more options')
            .addOptions([
              { value: 'bg', label: 'custom background', description: 'use your own image as the card background', emoji: icons.emoji('ui.action.bg', '🖼️') },
              { value: 'nobg', label: 'remove background', description: 'go back to the theme background', emoji: icons.emoji('ui.action.nobg', '🧹') },
              { value: 'accent', label: 'custom accent colour', description: 'pick any hex colour', emoji: icons.emoji('ui.action.accent', '🎨') },
              { value: 'reset', label: 'reset card', description: 'back to the default cosmic look', emoji: icons.emoji('ui.action.reset', '♻️') },
            ]),
        ),
      ],
    };
  };

  await i.deferReply();
  try { await i.editReply(await build(true)); }
  catch (err) { await i.editReply({ embeds: [embeds.error("i couldn't draw your card right now — try again in a moment.")] }); throw err; }
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 10 * 60_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== uid) return x.reply({ embeds: [embeds.warn('open your own with `/uicustom`~')], flags: eph });
    let act = x.customId.slice(3);
    if (act === 'more') act = x.values[0]; // the "more options" menu routes to the old button actions
    const redraw = async (source, patch) => {
      if (patch) set(patch);
      try { await source.editReply(await build()); }
      catch (e) { console.error('[uicustom]', e.message); source.followUp({ embeds: [embeds.error("i couldn't redraw your card — try again.")], flags: eph }).catch(() => {}); }
    };

    if (act === 'theme') { await x.deferUpdate(); return redraw(x, { theme: x.values[0] }); }
    if (act === 'ring') { await x.deferUpdate(); return redraw(x, { ring: x.values[0] }); }
    if (act === 'accentpick') { await x.deferUpdate(); return redraw(x, { accent: x.values[0] === 'theme' ? null : ACCENTS[x.values[0]][2] }); }
    if (act === 'nobg') { await x.deferUpdate(); return redraw(x, { bg: null, dim: null }); }
    if (act === 'reset') { await x.deferUpdate(); delete cards()[uid]; db.save(); return redraw(x); }

    if (act === 'bg' || act === 'accent') {
      const isBg = act === 'bg';
      await x.showModal(new ModalBuilder().setCustomId(`ui:m:${x.id}`).setTitle(isBg ? 'custom background' : 'accent color').addComponents(
        ...(isBg
          ? [field('url', 'direct image link (png / jpg / webp)', { required: true, max: 400, placeholder: 'https://…/image.png' }), field('dim', 'darkness 0-90 (default 55)', { max: 2, placeholder: '55' })]
          : [field('hex', 'hex color (empty = use the theme color)', { max: 9, placeholder: '#f472b6' })]),
      ));
      const sub = await x.awaitModalSubmit({ time: 5 * 60_000, filter: (m) => m.customId === `ui:m:${x.id}` && m.user.id === uid }).catch(() => null);
      if (!sub) return;
      await sub.deferUpdate();
      const bad = (m) => sub.followUp({ embeds: [embeds.error(m)], flags: eph });

      if (isBg) {
        const url = sub.fields.getTextInputValue('url').trim();
        const dimRaw = sub.fields.getTextInputValue('dim').trim();
        const dim = dimRaw ? Number(dimRaw) : 55;
        if (!Number.isFinite(dim) || dim < 0 || dim > 90) return bad('darkness must be a number from 0 to 90.');
        try { await checkBackground(url); } catch (e) { return bad(e.message); }
        return redraw(sub, { bg: url, dim: dim / 100 });
      }
      const v = sub.fields.getTextInputValue('hex').trim();
      if (!v) return redraw(sub, { accent: null });
      const c = parseColor(v);
      if (c == null) return bad('that isn\'t a hex color — try something like `#f472b6`.');
      return redraw(sub, { accent: hex(c) });
    }
  });
  collector.on('end', () => i.editReply({ components: [] }).catch(() => {}));
}

// ---------- commands ----------
const commands = [
  {
    data: new SlashCommandBuilder().setName('userinfo').setDescription('see a member\'s profile card')
      .addUserOption((o) => o.setName('user').setDescription('who? (defaults to you)')),
    async execute(i) {
      await i.deferReply();
      const user = i.options.getUser('user') ?? i.user;
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      let png;
      try { png = await renderUserCard(await cardData(i.guild, user, member, cards()[user.id] ?? {})); }
      catch (err) {
        console.error('[userinfo card] using the plain embed:', err.message);
        return i.editReply({ embeds: [fallbackEmbed(i.guild, user, member)] });
      }
      await i.editReply({
        files: [new AttachmentBuilder(png, { name: 'novi-profile.png' })],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('ui:history').setLabel('History').setEmoji('📜').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('ui:roles').setLabel('Roles').setEmoji('🏷️').setStyle(ButtonStyle.Secondary),
        )],
      });

      const msg = await i.fetchReply();
      const collector = msg.createMessageComponentCollector({ time: 5 * 60_000 });
      collector.on('collect', async (x) => {
        if (x.customId === 'ui:history') return x.reply({ embeds: [historyEmbed(i.guild, user)], flags: eph });
        if (x.customId === 'ui:roles') {
          const roles = member?.roles.cache.filter((r) => r.id !== i.guild.id).sort((a, b) => b.position - a.position);
          return x.reply({
            embeds: [embeds.base(roles?.size ? roles.first(30).join(' ') + (roles.size > 30 ? ` +${roles.size - 30}` : '') : 'no roles', `🏷️ roles (${roles?.size ?? 0}) ・ ${user.username}`)],
            flags: eph,
          });
        }
      });
      collector.on('end', () => i.editReply({ components: [] }).catch(() => {}));
    },
  },
  {
    data: new SlashCommandBuilder().setName('uicustom').setDescription('customize your profile card: theme, background, ring'),
    async execute(i) { return openPanel(i); },
  },
];

module.exports = { category: 'utilities', commands, events };
