/** /embed builder (buttons + forms, auto-saved) · /createembed (from code) */
const {
  SlashCommandBuilder, PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder, MessageFlags, ChannelType,
} = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const kit = require('../lib/embedkit');
const script = require('../lib/noviscript');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');

const eph = MessageFlags.Ephemeral;
const VARS = [
  '`{user}` mention · `{user.name}` · `{user.avatar}` (for image links)',
  '`{server}` · `{server.icon}` · `{count}` · `{count.ordinal}`',
  '`{newline}` new line',
  'scripts add more: `{container}` `{text:}` `{gallery:}` `{select:}` `{if:}` … — see `n!script syntax`',
].join('\n');

// ---------- forms (each button opens one) ----------
const input = (id, label, { style = TextInputStyle.Short, value, max, placeholder, required = false } = {}) => {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required);
  if (max) t.setMaxLength(max);
  if (placeholder) t.setPlaceholder(placeholder);
  if (value) t.setValue(String(value).slice(0, max ?? 4000));
  return new ActionRowBuilder().addComponents(t);
};
const txt = (f, id) => f.getTextInputValue(id).trim();
const urlOrNull = (v, label) => {
  if (!v) return [null, null];
  return kit.isUrl(v) || v.includes('{') ? [v, null] : [null, `${label} must be a link starting with http(s)://`];
};

const FORMS = {
  basic: {
    title: 'title & description',
    build: (d) => [
      input('title', 'title', { value: d.title, max: 256 }),
      input('description', 'description', { style: TextInputStyle.Paragraph, value: d.description, max: 4000, placeholder: 'use {newline} or just press enter' }),
      input('url', 'title link (optional)', { value: d.url, max: 300, placeholder: 'https://…' }),
    ],
    apply(d, f) {
      const [url, err] = urlOrNull(txt(f, 'url'), 'title link');
      if (err) return err;
      d.title = txt(f, 'title') || null; d.description = txt(f, 'description') || null; d.url = url;
    },
  },
  author: {
    title: 'author',
    build: (d) => [
      input('name', 'author name', { value: d.author?.name, max: 256 }),
      input('icon', 'author icon (link)', { value: d.author?.icon_url, max: 300, placeholder: 'https://… or {user.avatar}' }),
      input('url', 'author link (optional)', { value: d.author?.url, max: 300 }),
    ],
    apply(d, f) {
      const [icon, e1] = urlOrNull(txt(f, 'icon'), 'icon'); const [url, e2] = urlOrNull(txt(f, 'url'), 'author link');
      if (e1 || e2) return e1 ?? e2;
      d.author = { name: txt(f, 'name') || null, icon_url: icon, url };
    },
  },
  footer: {
    title: 'footer',
    build: (d) => [
      input('text', 'footer text', { value: d.footer?.text, max: 2048 }),
      input('icon', 'footer icon (link)', { value: d.footer?.icon_url, max: 300, placeholder: 'https://… or {server.icon}' }),
    ],
    apply(d, f) {
      const [icon, err] = urlOrNull(txt(f, 'icon'), 'icon');
      if (err) return err;
      d.footer = { text: txt(f, 'text') || null, icon_url: icon };
    },
  },
  images: {
    title: 'images',
    build: (d) => [
      input('image', 'big image (link)', { value: d.image, max: 400, placeholder: 'https://…' }),
      input('thumb', 'small thumbnail (link)', { value: d.thumbnail, max: 400, placeholder: 'https://… or {user.avatar}' }),
    ],
    apply(d, f) {
      const [img, e1] = urlOrNull(txt(f, 'image'), 'image'); const [th, e2] = urlOrNull(txt(f, 'thumb'), 'thumbnail');
      if (e1 || e2) return e1 ?? e2;
      d.image = img; d.thumbnail = th;
    },
  },
  color: {
    title: 'color',
    build: (d) => [input('hex', 'hex color (empty = default)', { value: kit.hex(d.color), max: 9, placeholder: '#9b7bff' })],
    apply(d, f) {
      const v = txt(f, 'hex');
      if (!v) { d.color = null; return; }
      const c = kit.parseColor(v);
      if (c == null) return 'that isn\'t a hex color — try something like `#9b7bff`.';
      d.color = c;
    },
  },
  addfield: {
    title: 'add a field',
    build: () => [
      input('name', 'field title', { max: 256, required: true }),
      input('value', 'field text', { style: TextInputStyle.Paragraph, max: 1024, required: true }),
      input('inline', 'side by side? (yes / no)', { max: 3, placeholder: 'no' }),
    ],
    apply(d, f) {
      if (d.fields.length >= 25) return 'an embed can have at most 25 fields.';
      d.fields.push({ name: txt(f, 'name'), value: txt(f, 'value'), inline: /^(y|yes|true|1)$/i.test(txt(f, 'inline')) });
    },
  },
  rmfield: {
    title: 'remove a field',
    build: (d) => [input('n', `field number (1-${d.fields.length})`, { max: 2, required: true })],
    apply(d, f) {
      const n = Number(txt(f, 'n'));
      if (!Number.isInteger(n) || n < 1 || n > d.fields.length) return `pick a number between 1 and ${d.fields.length}.`;
      d.fields.splice(n - 1, 1);
    },
  },
};

const btn = (id, label, emoji, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(`eb:${id}`).setLabel(label).setEmoji(emoji).setStyle(style).setDisabled(disabled);
const row = (...c) => new ActionRowBuilder().addComponents(...c);

function preview(d, member, channel = null) {
  if (d.script) {
    // a script drives the look — show its first embed, or a note for cards
    try {
      const out = script.render(d.script, member, {}, { channel, guild: member?.guild ?? null });
      if (out.payload.embeds?.length) return out.payload.embeds[0];
      return kit.toEmbed({ ...kit.blank(), description: 'this embed runs a script card — send it to see it ♡' }, member, channel ? { channel } : {});
    } catch { return kit.toEmbed({ ...kit.blank(), description: 'this embed has a script i can\'t preview — check it with `/embed script`.' }, member, channel ? { channel } : {}); }
  }
  if (kit.isEmpty(d)) {
    return kit.toEmbed({ ...kit.blank(), description: 'your embed is empty ♡\ntap **title & text** below to begin.' }, member, channel ? { channel } : {});
  }
  return kit.toEmbed(d, member, channel ? { channel } : {});
}

/** a saved embed's send payload — a script, when attached, drives it instead of the built embed */
function sendPayload(d, member, channel) {
  if (!d.script) return { embeds: [kit.toEmbed(d, member, channel ? { channel } : {})] };
  return script.render(d.script, member, {}, { channel, guild: member?.guild ?? null }).payload;
}

function rows(d, disabled = false) {
  return [
    row(btn('basic', 'title & text', '✏️', ButtonStyle.Primary, disabled), btn('author', 'author', '👤', ButtonStyle.Secondary, disabled), btn('footer', 'footer', '📝', ButtonStyle.Secondary, disabled), btn('images', 'images', '🖼️', ButtonStyle.Secondary, disabled)),
    row(btn('color', 'color', '🎨', ButtonStyle.Secondary, disabled), btn('addfield', 'add field', '➕', ButtonStyle.Secondary, disabled), btn('rmfield', 'remove field', '➖', ButtonStyle.Secondary, disabled || !d.fields.length), btn('time', d.timestamp ? 'timestamp on' : 'timestamp off', '🕒', d.timestamp ? ButtonStyle.Success : ButtonStyle.Secondary, disabled)),
    row(btn('send', 'send here', '📤', ButtonStyle.Success, disabled), btn('code', 'code', '📋', ButtonStyle.Secondary, disabled), btn('vars', 'variables', '❔', ButtonStyle.Secondary, disabled), btn('delete', 'delete', '🗑️', ButtonStyle.Danger, disabled)),
  ];
}

const codeReply = (name, d) => {
  const json = JSON.stringify(kit.toJSON(d), null, 2);
  const scriptPart = d.script ? `\n\n**script**\n\`\`\`\n${d.script}\n\`\`\`` : '';
  const text = '```json\n' + json + '\n```' + scriptPart;
  return text.length < 1800
    ? { content: text, flags: eph }
    : { content: 'your embed code is long, so here it is as a file ♡', files: [new AttachmentBuilder(Buffer.from(json + (d.script ? `\n\n// script\n${d.script}` : '')), { name: `${name}.json` })], flags: eph };
};

// ---------- the builder ----------
async function openBuilder(i, name) {
  const store = db.guild(i.guild.id).embeds;
  const render = () => ({
    content: `**embed builder** ・ \`${name}\` ・ saves automatically ♡`,
    embeds: [preview(store[name], i.member, i.channel)],
    components: rows(store[name]),
  });

  await i.reply(render());
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 15 * 60_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) return x.reply({ embeds: [embeds.warn('this builder belongs to someone else — open your own with `/embed edit`~')], flags: eph });
    const d = store[name];
    if (!d) return x.update({ content: 'this embed was deleted.', embeds: [], components: [] });
    const act = x.customId.slice(3);

    if (FORMS[act]) {
      const form = FORMS[act];
      await x.showModal(new ModalBuilder().setCustomId(`eb:m:${x.id}`).setTitle(form.title).addComponents(...form.build(d)));
      const sub = await x.awaitModalSubmit({ time: 5 * 60_000, filter: (m) => m.customId === `eb:m:${x.id}` && m.user.id === x.user.id }).catch(() => null);
      if (!sub) return;
      const err = form.apply(d, sub.fields);
      if (err) return sub.reply({ embeds: [embeds.error(err)], flags: eph });
      db.save();
      return sub.update(render());
    }

    switch (act) {
      case 'time': d.timestamp = !d.timestamp; db.save(); return x.update(render());
      case 'vars': return x.reply({ embeds: [embeds.base(VARS, 'variables')], flags: eph });
      case 'code': return x.reply(codeReply(name, d));
      case 'send': {
        if (kit.isEmpty(d) && !d.script) return x.reply({ embeds: [embeds.error('your embed is empty — add something first.')], flags: eph });
        try { await x.channel.send(sendPayload(d, i.member, x.channel)); }
        catch { return x.reply({ embeds: [embeds.error("i can't send embeds in this channel — check my permissions.")], flags: eph }); }
        return x.reply({ embeds: [embeds.success('sent!')], flags: eph });
      }
      case 'delete':
        delete store[name]; db.save(); collector.stop('deleted');
        return x.update({ content: `\`${name}\` was deleted.`, embeds: [], components: [] });
      default: return undefined;
    }
  });

  collector.on('end', (_, reason) => {
    if (reason !== 'deleted') i.editReply({ components: rows(store[name] ?? kit.blank(), true) }).catch(() => {});
  });
}

// ---------- helpers ----------
const nameOpt = (o) => o.setName('name').setDescription('embed name (letters/numbers, up to 16, no spaces)').setMaxLength(16).setRequired(true);
const LINK = /discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)/;

async function fetchLinked(i, link) {
  const m = String(link ?? '').match(LINK);
  if (!m || m[1] !== i.guild.id) return null;
  const ch = await i.guild.channels.fetch(m[2]).catch(() => null);
  return ch?.messages ? ch.messages.fetch(m[3]).catch(() => null) : null;
}
const getSaved = (i, name) => db.guild(i.guild.id).embeds[name.toLowerCase()];

const commands = [
  {
    data: new SlashCommandBuilder().setName('embed').setDescription('build and manage custom embeds')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addSubcommand((s) => s.setName('create').setDescription('make a new embed with the button builder').addStringOption(nameOpt))
      .addSubcommand((s) => s.setName('edit').setDescription('reopen the builder for a saved embed').addStringOption(nameOpt))
      .addSubcommand((s) => s.setName('send').setDescription('send a saved embed')
        .addStringOption(nameOpt)
        .addChannelOption((o) => o.setName('channel').setDescription('where (default: here)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
      .addSubcommand((s) => s.setName('update').setDescription('replace an embed novi already sent with a saved one')
        .addStringOption(nameOpt)
        .addStringOption((o) => o.setName('link').setDescription('link to the message novi sent').setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('your saved embeds'))
      .addSubcommand((s) => s.setName('delete').setDescription('delete a saved embed').addStringOption(nameOpt))
      .addSubcommand((s) => s.setName('copy').setDescription('save the embed from a message (link, or reply with n!embed copy)')
        .addStringOption(nameOpt)
        .addStringOption((o) => o.setName('link').setDescription('message link')))
      .addSubcommand((s) => s.setName('script').setDescription('attach a novi script to this embed (drives how it sends; `-` clears it)')
        .addStringOption(nameOpt)
        .addStringOption((o) => o.setName('script').setDescription('the script — {container} {text: …} {if: …} … (empty = show the current one)').setMaxLength(4000)))
      .addSubcommand((s) => s.setName('code').setDescription('get the JSON code of a saved embed').addStringOption(nameOpt))
      .addSubcommand((s) => s.setName('help').setDescription('show the embed builder help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'embed');
      const store = db.guild(i.guild.id).embeds;
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });

      if (sub === 'list') {
        const names = Object.keys(store);
        return i.reply({
          embeds: [embeds.base(names.length ? names.map((n) => `• \`${n}\`${store[n].title ? ` ・ ${store[n].title.slice(0, 40)}` : ''}`).join('\n') : 'nothing saved yet — try `/embed create`', `🖼️ saved embeds (${names.length}/${kit.LIMIT})`)],
        });
      }

      const name = i.options.getString('name', true).toLowerCase();
      if (!kit.validName(name)) return bad('embed names can only use letters, numbers, `_` and `-` (up to 16, no spaces).');

      if (sub === 'create') {
        if (store[name]) return bad(`\`${name}\` already exists — use \`/embed edit ${name}\`.`);
        if (Object.keys(store).length >= kit.LIMIT) return bad(`you've reached the limit of ${kit.LIMIT} saved embeds. delete one first.`);
        store[name] = kit.blank();
        db.save();
        return openBuilder(i, name);
      }
      if (!store[name]) return bad(`i can't find an embed called \`${name}\` — see \`/embed list\`.`);

      if (sub === 'edit') return openBuilder(i, name);
      if (sub === 'code') return i.reply(codeReply(name, store[name]));

      if (sub === 'script') {
        const raw = i.options.getString('script');
        const d = store[name];
        if (raw === null || raw === '') {
          if (!d.script) return i.reply({ embeds: [embeds.base('no script attached — add one with `/embed script ' + name + ' {container}{text: hi {user}!}`', `script for \`${name}\``)] });
          return i.reply(codeReply(name, d));
        }
        if (raw.trim() === '-') {
          delete d.script;
          db.save();
          return i.reply({ embeds: [embeds.success(`script cleared from \`${name}\` — it sends as a plain embed again`)] });
        }
        try { script.validate(raw, i.member); }
        catch (e) { return bad(e.message); }
        d.script = raw;
        db.save();
        return i.reply({ embeds: [embeds.success(`script attached to \`${name}\` — it now sends as the script instead of the built embed`)] });
      }

      if (sub === 'delete') {
        delete store[name]; db.save();
        return i.reply({ embeds: [embeds.success(`deleted \`${name}\``)] });
      }

      if (sub === 'send') {
        if (kit.isEmpty(store[name]) && !store[name].script) return bad('that embed is empty — open it with `/embed edit` first.');
        const ch = i.options.getChannel('channel') ?? i.channel;
        try { await ch.send(sendPayload(store[name], i.member, ch)); }
        catch { return bad("i can't send messages in that channel."); }
        return i.reply({ embeds: [embeds.success(`sent \`${name}\` to ${ch}`)], flags: eph });
      }

      if (sub === 'update') {
        const msg = await fetchLinked(i, i.options.getString('link', true));
        if (!msg) return bad("i couldn't find that message — copy its link from this server.");
        if (msg.author.id !== i.client.user.id) return bad('i can only edit messages that i sent.');
        await msg.edit(sendPayload(store[name], i.member, msg.channel)).catch(() => null);
        return i.reply({ embeds: [embeds.success(`updated that message with \`${name}\``)], flags: eph });
      }

      if (sub === 'copy') {
        let msg = await fetchLinked(i, i.options.getString('link'));
        if (!msg && i.message?.reference?.messageId) msg = await i.channel.messages.fetch(i.message.reference.messageId).catch(() => null);
        if (!msg) return bad('give me a message link, or reply to the embed with `n!embed copy <name>`.');
        const src = msg.embeds[0];
        if (!src) return bad("that message doesn't have an embed.");
        if (store[name]) return bad(`\`${name}\` already exists — pick a new name or delete it first.`);
        if (Object.keys(store).length >= kit.LIMIT) return bad(`you've reached the limit of ${kit.LIMIT} saved embeds.`);
        store[name] = kit.fromJSON(src.toJSON());
        db.save();
        return i.reply({ embeds: [embeds.success(`copied it as \`${name}\` — tweak it with \`/embed edit ${name}\``)] });
      }
    },
  },

  {
    data: new SlashCommandBuilder().setName('createembed').setDescription('send an embed from JSON code or a .txt file')
      .setDefaultMemberPermissions(P.ManageMessages)
      .addStringOption((o) => o.setName('code').setDescription('embed JSON (or attach a .txt / .json file)').setMaxLength(4000))
      .addAttachmentOption((o) => o.setName('file').setDescription('a .txt or .json file with the code'))
      .addChannelOption((o) => o.setName('channel').setDescription('where to send it (default: here)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
    async execute(i) {
      await i.deferReply({ flags: eph });
      const fail = (m) => i.editReply({ embeds: [embeds.error(m)] });
      let raw = i.options.getString('code');
      const file = i.options.getAttachment('file');
      if (file) {
        if (file.size > 100_000) return fail('that file is too big (100 KB max).');
        try { raw = await (await fetch(file.url, { signal: AbortSignal.timeout(8000) })).text(); }
        catch { return fail("i couldn't read that file."); }
      }
      if (!raw) return fail('give me the embed code, or attach a `.txt` / `.json` file. build one with `/embed create` and copy its code!');

      let parsed;
      try { parsed = kit.parseCode(raw); } catch (e) { return fail(e.message); }
      const ch = i.options.getChannel('channel') ?? i.channel;
      try {
        await ch.send({ content: parsed.content ?? undefined, embeds: parsed.embeds.map((d) => kit.toEmbed(d, i.member, { channel: ch })) });
      } catch (e) {
        return fail(e.code === 50035 ? 'discord rejected that embed — check lengths and image links.' : "i can't send messages in that channel.");
      }
      await i.editReply({ embeds: [embeds.success(`sent to ${ch}`)] });
    },
  },
];

module.exports = { category: 'staff', commands };
