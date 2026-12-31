/**
 * Custom fm scripts — a tiny block language (same idea as stain's embed scripts):
 *
 *   {container}{color: none}{image: url}{section: text && thumbnail: url}{text: words}{separator}
 *   {button: label && url: link}
 *
 * - with {container}  -> a Components V2 card (sections, images, separators, buttons)
 * - without           -> a classic embed: {title}{description}{url}{color}{thumbnail}{image}{footer}{author}{field}{timestamp}{content}
 * Variables like {lastfm.track} are filled in per block, so track names can never break the syntax.
 */
const {
  ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder, MediaGalleryBuilder,
  MediaGalleryItemBuilder, SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, EmbedBuilder, MessageFlags,
} = require('discord.js');
const { fill } = require('./vars');
const { parseColor } = require('./embedkit');

const MAX_SCRIPT = 4000;
const TEXT_BUDGET = 3800; // discord caps the total text in one components-v2 message at 4000

const KNOWN = new Set([
  'container', 'color', 'image', 'section', 'text', 'separator', 'divider', 'button',
  'title', 'description', 'url', 'thumbnail', 'footer', 'author', 'field', 'timestamp', 'content',
]);

// ---------- parsing ----------
function parseBlocks(raw) {
  const blocks = [];
  let i = 0;
  while (i < raw.length) {
    if (raw[i] !== '{') { i++; continue; }
    let depth = 0, j = i;
    for (; j < raw.length; j++) {
      if (raw[j] === '{') depth++;
      else if (raw[j] === '}' && --depth === 0) break;
    }
    if (depth !== 0) throw new Error('a block is missing its closing `}`.');
    const inner = raw.slice(i + 1, j);
    const m = inner.match(/^\s*([a-z][a-z_-]*)\s*(?::([\s\S]*))?$/i);
    if (!m || !KNOWN.has(m[1].toLowerCase())) {
      throw new Error(`i don't know the block \`{${inner.trim().slice(0, 30)}}\`. variables like \`{lastfm.track}\` go *inside* a block, e.g. \`{text: {lastfm.track}}\`.`);
    }
    blocks.push({ key: m[1].toLowerCase(), value: (m[2] ?? '').trim() });
    i = j + 1;
  }
  return blocks;
}

/** split "a && thumbnail: b" on top-level && -> ['a', 'thumbnail: b'] */
function parts(value) {
  const out = []; let depth = 0, cur = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '{') depth++; else if (c === '}') depth--;
    if (depth === 0 && c === '&' && value[i + 1] === '&') { out.push(cur.trim()); cur = ''; i++; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}
const kv = (p) => { const m = p.match(/^([a-z_-]+)\s*:\s*([\s\S]*)$/i); return m ? [m[1].toLowerCase(), m[2].trim()] : [null, p]; };
const named = (ps) => Object.fromEntries(ps.slice(1).map(kv).filter(([k]) => k));

const isHttp = (s) => /^https?:\/\/[^\s]+\.[^\s]+$/i.test(s ?? '');

// ---------- building ----------
function makeFormatter(vars, member) {
  return (s) => {
    let t = String(s ?? '');
    for (const [k, v] of Object.entries(vars)) t = t.replaceAll(`{${k}}`, v ?? '');
    t = t.replaceAll('{newline}', '\n');
    return (member ? fill(t, member) : t).trim();
  };
}

function build(raw, vars, member) {
  const blocks = parseBlocks(raw);
  if (!blocks.length) throw new Error('your script has no blocks. start with something like `{container}{text: hello}`.');
  const f = makeFormatter(vars, member);
  return blocks.some((b) => b.key === 'container') ? buildV2(blocks, f) : buildEmbed(blocks, f);
}

function buildV2(blocks, f) {
  const top = [];
  let container = null, pendingAccent = null, budget = TEXT_BUDGET, buttons = [], visible = 0;

  const add = (kind, comp) => {
    visible++;
    if (!container) return top.push(comp);
    ({ text: () => container.addTextDisplayComponents(comp), section: () => container.addSectionComponents(comp), gallery: () => container.addMediaGalleryComponents(comp), sep: () => container.addSeparatorComponents(comp), row: () => container.addActionRowComponents(comp) })[kind]();
  };
  const text = (s) => { const t = s.slice(0, Math.max(0, budget)); budget -= t.length; return t ? new TextDisplayBuilder().setContent(t) : null; };
  const flush = () => {
    if (!buttons.length) return;
    add('row', new ActionRowBuilder().addComponents(...buttons.slice(0, 5)));
    buttons = [];
  };

  for (const b of blocks) {
    if (b.key !== 'button') flush();
    switch (b.key) {
      case 'container':
        container = new ContainerBuilder();
        if (pendingAccent != null) container.setAccentColor(pendingAccent);
        top.push(container);
        break;
      case 'color': {
        const v = f(b.value).toLowerCase();
        const c = v === 'none' || !v ? null : parseColor(v);
        if (container) { if (c != null) container.setAccentColor(c); } else pendingAccent = c;
        break;
      }
      case 'image': {
        const u = f(b.value);
        if (isHttp(u)) add('gallery', new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(u)));
        break;
      }
      case 'text': { const t = text(f(b.value)); if (t) add('text', t); break; }
      case 'section': {
        const ps = parts(b.value);
        const t = text(f(ps[0]));
        if (!t) break;
        const thumb = f(named(ps).thumbnail ?? '');
        if (isHttp(thumb)) add('section', new SectionBuilder().addTextDisplayComponents(t).setThumbnailAccessory(new ThumbnailBuilder().setURL(thumb)));
        else add('text', t); // no cover available -> plain text
        break;
      }
      case 'separator': case 'divider': {
        const v = f(b.value).toLowerCase();
        add('sep', new SeparatorBuilder().setDivider(v !== 'none').setSpacing(v === 'large' ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small));
        break;
      }
      case 'button': {
        const ps = parts(b.value);
        const label = f(ps[0]).slice(0, 80);
        const url = f(named(ps).url ?? '');
        if (label && isHttp(url)) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url));
        break;
      }
      default: break; // embed-only blocks are ignored inside a container
    }
  }
  flush();
  if (!visible) throw new Error('your card is empty — add a `{text: …}` or `{section: …}` block.');
  return { v2: true, payload: { components: top, flags: MessageFlags.IsComponentsV2 } };
}

function buildEmbed(blocks, f) {
  const e = new EmbedBuilder();
  const desc = [];
  let content = null, set = false;
  const buttons = [];

  for (const b of blocks) {
    const v = b.value;
    switch (b.key) {
      case 'title': { const t = f(v).slice(0, 256); if (t) { e.setTitle(t); set = true; } break; }
      case 'url': { const u = f(v); if (isHttp(u)) e.setURL(u); break; }
      case 'description': case 'text': { const t = f(v); if (t) { desc.push(t); set = true; } break; }
      case 'section': { const ps = parts(v); const t = f(ps[0]); if (t) { desc.push(t); set = true; } const th = f(named(ps).thumbnail ?? ''); if (isHttp(th)) e.setThumbnail(th); break; }
      case 'color': { const c = parseColor(f(v)); if (c != null) e.setColor(c); break; }
      case 'thumbnail': { const u = f(v); if (isHttp(u)) e.setThumbnail(u); break; }
      case 'image': { const u = f(v); if (isHttp(u)) e.setImage(u); break; }
      case 'footer': { const ps = parts(v); const t = f(ps[0]).slice(0, 2048); const i = f(named(ps).icon ?? ''); if (t) { e.setFooter({ text: t, iconURL: isHttp(i) ? i : undefined }); set = true; } break; }
      case 'author': { const ps = parts(v); const n = f(ps[0]).slice(0, 256); const o = named(ps); const i = f(o.icon ?? ''); const u = f(o.url ?? ''); if (n) { e.setAuthor({ name: n, iconURL: isHttp(i) ? i : undefined, url: isHttp(u) ? u : undefined }); set = true; } break; }
      case 'field': { const ps = parts(v); const o = named(ps); const n = f(ps[0]).slice(0, 256); const val = f(o.value ?? '').slice(0, 1024); if (n && val) { e.addFields({ name: n, value: val, inline: /^(true|yes|1)$/i.test(o.inline ?? '') }); set = true; } break; }
      case 'timestamp': e.setTimestamp(); break;
      case 'content': content = f(v).slice(0, 1900) || null; break;
      case 'button': { const ps = parts(v); const label = f(ps[0]).slice(0, 80); const url = f(named(ps).url ?? ''); if (label && isHttp(url) && buttons.length < 5) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url)); break; }
      default: break;
    }
  }
  if (desc.length) e.setDescription(desc.join('\n').slice(0, 4096));
  if (!set && !content) throw new Error('your embed is empty — add a `{title: …}` or `{description: …}` block.');
  const payload = {};
  if (set) payload.embeds = [e];
  if (content) payload.content = content;
  if (buttons.length) payload.components = [new ActionRowBuilder().addComponents(...buttons)];
  return { v2: false, payload };
}

/** throws a friendly Error if the script can't be used */
function validate(raw, member) {
  if (!raw || !raw.trim()) throw new Error('the script is empty.');
  if (raw.length > MAX_SCRIPT) throw new Error(`the script is too long (${raw.length}/${MAX_SCRIPT} characters).`);
  try { build(raw, SAMPLE, member); }
  catch (e) { throw new Error(e.message.includes('block') || e.message.includes('empty') ? e.message : `discord would reject that: ${e.message.slice(0, 120)}`); }
}

// ---------- variables ----------
const esc = (s) => String(s ?? '').replace(/([\\*_~`|[\]])/g, '\\$1');
const safeUrl = (u) => String(u ?? '').replaceAll('(', '%28').replaceAll(')', '%29').replaceAll(' ', '%20');

const SAMPLE = {
  'lastfm.track': 'Everything In Its Right Place', 'lastfm.track.url': 'https://www.last.fm/music/Radiohead/_/Everything+In+Its+Right+Place',
  'lastfm.artist': 'Radiohead', 'lastfm.artist.url': 'https://www.last.fm/music/Radiohead',
  'lastfm.album': 'Kid A', 'lastfm.album.cover': 'https://example.com/cover.png', 'lastfm.cover': 'https://example.com/cover.png',
  'lastfm.track.plays': '42', 'lastfm.artist.plays': '1,337', 'lastfm.album.plays': '88', 'lastfm.scrobbles': '12,345',
  'lastfm.username': 'novi', 'lastfm.user.url': 'https://www.last.fm/user/novi', 'lastfm.avatar': 'https://example.com/a.png',
  'lastfm.status': 'now playing', 'lastfm.loved': '♥', 'lastfm.time': 'now',
  'lastfm.previous.track': 'Airbag', 'lastfm.previous.artist': 'Radiohead',
};

const VARIABLES = [
  '**track & artist** ・ `{lastfm.track}` `{lastfm.track.url}` `{lastfm.artist}` `{lastfm.artist.url}`',
  '**album** ・ `{lastfm.album}` `{lastfm.album.cover}` (also `{lastfm.cover}`)',
  '**plays** ・ `{lastfm.track.plays}` `{lastfm.artist.plays}` `{lastfm.album.plays}` `{lastfm.scrobbles}`',
  '**status** ・ `{lastfm.status}` (now playing / last played) `{lastfm.loved}` `{lastfm.time}`',
  '**user** ・ `{lastfm.username}` `{lastfm.user.url}` `{lastfm.avatar}`',
  '**previous song** ・ `{lastfm.previous.track}` `{lastfm.previous.artist}`',
  '**discord** ・ `{user}` `{user.name}` `{user.avatar}` `{server}` `{newline}`',
].join('\n');

const SYNTAX = [
  '`{container}` card mode (put it first) ・ `{color: #hex}` or `none`',
  '`{section: text && thumbnail: url}` ・ `{text: words}` ・ `{image: url}`',
  '`{separator}` ・ `{button: label && url: link}`',
  'no `{container}`? embed mode: `{title: }` `{description: }` `{thumbnail: }` `{footer: }` `{field: name && value: text}`',
].join('\n');

const PRESETS = {
  minimal: ['minimal', 'simple embed', '{title: {lastfm.track}}{url: {lastfm.track.url}}{description: **{lastfm.artist}**{newline}{lastfm.album}}{thumbnail: {lastfm.album.cover}}{footer: {lastfm.scrobbles} scrobbles}'],
  card: ['card', 'card with cover', '{container}{color: #9b7bff}{section: ### {lastfm.track}{newline}by **{lastfm.artist}**{newline}-# {lastfm.album} && thumbnail: {lastfm.album.cover}}{separator}{text: -# {lastfm.status} · {lastfm.scrobbles} scrobbles · {lastfm.track.plays} plays of this track}'],
  stats: ['stats', 'artist & track plays', '{container}{color: none}{section: **now playing**{newline}[{lastfm.track}]({lastfm.track.url}){newline}**artist**{newline}{lastfm.artist}{newline}**plays**{newline}{lastfm.artist.plays} & {lastfm.track.plays} && thumbnail: {lastfm.album.cover}}{text: -# artist plays & track plays}{separator}{text: scrobbles: {lastfm.scrobbles}}'],
  buttons: ['buttons', 'card + last.fm button', '{container}{color: #c4b5fd}{section: **{lastfm.track}**{newline}{lastfm.artist} · {lastfm.album} && thumbnail: {lastfm.album.cover}}{button: open profile && url: {lastfm.user.url}}{button: track page && url: {lastfm.track.url}}'],
};

module.exports = { build, validate, parseBlocks, SAMPLE, VARIABLES, SYNTAX, PRESETS, MAX_SCRIPT, esc, safeUrl, isHttp };
