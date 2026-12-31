/**
 * NOVI script — a tiny block language for embeds & Components V2 cards.
 *
 * A script is plain text made of `{blocks}`. It powers saved embeds /
 * components, welcome & goodbye messages, auto responders and panel
 * editors — anything that renders a message can take a script instead of
 * plain text, via `render(raw, member, extra, opts)` / `isScript(raw)`.
 *
 *   {container}                     card mode (put it first) — Components V2
 *   {content: words}  {text: words} plain text (content = outside the embed)
 *   {separator}  {separator: none|large}
 *   {image: url}                    one image (a 1-item gallery in card mode)
 *   {gallery: url && url && …}      up to 10 images (card mode; embed mode
 *                                   uses the first as the embed image)
 *   {thumbnail: url}                small image — card mode attaches it to
 *                                   the next {text:}/{section:} as a section
 *                                   thumbnail; embed mode sets the thumbnail
 *   {section: text && thumbnail: url}
 *   {select: placeholder && id: name} + {option: label && value: x
 *     && description: … && emoji: …}   (up to 25 options; picking one
 *     re-renders the saved script with {selected} set to the value)
 *   {spoiler: text}                 ||hidden until tapped||
 *   {pingable: @role / <@&id> / <@id>}  a mention that is allowed to ping
 *                                   (@everyone / @here are never allowed)
 *   {file: url && name: file.png}   attach a file from a link
 *   {button: label && url: link}    link button (no custom-id buttons in v1)
 *
 * Embed mode (no {container}) — the classic embed blocks, same as the
 * fm-script language this generalises:
 *   {title: } {description: } {url: } {color: #hex} {footer: text && icon: url}
 *   {author: name && icon: url && url: link} {field: name && value: text
 *   && inline: yes} {timestamp}
 *
 * Variables — filled in everywhere, including inside conditions.
 * The full list lives in lib/vars.js (see `n!variables`): {user} {user.mention}
 * {user.name} {user.id} {user.avatar} {user.bot} {user.display} {user.joined}
 * {server} {server.name} {server.icon} {guild.name} {guild.id} {guild.memberCount}
 * {count} {count.ordinal} {channel} {channel.name} {channel.mention} {channel.id}
 * {date} {time} {date.now} {date.proper} {member.name} {member.joined} (ISO here)
 * {user.balance} {levels.rank} {newline} …plus anything the caller passes in
 * `extra` (e.g. {lastfm.track}, {selected} after a select pick).
 *
 * Conditionals — block level, nestable:
 *   {if: user.bot == "false"} … {elseif: count > 100} … {else} … {/if}
 *   atoms: `var`, `!var`, `var == "x"`, `var != "x"`, `var > 5`, `var < 5`,
 *   `var >= 5`, `var <= 5`, `var contains "x"`, `var starts "x"`,
 *   `var ends "x"` — joined with `&&` / `||`.
 *
 * Plain text outside blocks is kept as text, so a welcome message like
 * `hi {user}, welcome to {server}!` is already a valid script.
 * A `{word}` that isn't a known block and has no `:` is treated as a
 * variable in the text, not an error — only `{unknown: …}` errors.
 */
const {
  ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder, MediaGalleryBuilder,
  MediaGalleryItemBuilder, SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, EmbedBuilder, MessageFlags,
  AttachmentBuilder,
} = require('discord.js');
const { fill } = require('./vars');
const { parseColor, isUrl: isHttp } = require('./embedkit');
const { ordinal } = require('./time');

const MAX_SCRIPT = 4000;
const TEXT_BUDGET = 3800; // discord caps the total text in one components-v2 message at 4000
const MAX_GALLERY = 10;
const MAX_OPTIONS = 25;
const MAX_BUTTONS = 5;

const KNOWN = new Set([
  'container', 'color', 'content', 'text', 'separator', 'divider', 'image', 'gallery',
  'thumbnail', 'section', 'select', 'option', 'spoiler', 'pingable', 'file', 'button',
  'title', 'description', 'url', 'footer', 'author', 'field', 'timestamp',
  'if', 'elseif', 'else', '/if',
]);
const EMBED_ONLY = new Set(['title', 'description', 'url', 'footer', 'author', 'field', 'timestamp']);

// ---------- tokenising ----------
function tokenize(raw) {
  const tokens = [];
  let i = 0, text = '';
  const flushText = () => { if (text.trim()) tokens.push({ type: 'text', value: text }); text = ''; };
  while (i < raw.length) {
    if (raw[i] !== '{') { text += raw[i]; i++; continue; }
    let depth = 0, j = i;
    for (; j < raw.length; j++) {
      if (raw[j] === '{') depth++;
      else if (raw[j] === '}' && --depth === 0) break;
    }
    if (depth !== 0) throw new Error('a block is missing its closing `}`.');
    const inner = raw.slice(i + 1, j);
    const m = inner.match(/^\s*(\/?[a-z][a-z0-9_-]*)\s*(?::([\s\S]*))?\s*$/i);
    const key = m ? m[1].toLowerCase() : null;
    if (key && KNOWN.has(key)) {
      flushText();
      tokens.push({ type: 'block', key, value: (m[2] ?? '').trim() });
    } else if (m && m[2] === undefined) {
      // bare {word} — a variable sitting in the text, not a block
      text += raw.slice(i, j + 1);
    } else if (!m && !/^\s*[a-z][a-z0-9_-]*\s*:/i.test(inner)) {
      // not shaped like a block at all (e.g. {user.name}, {count.ordinal}) — literal text
      text += raw.slice(i, j + 1);
    } else {
      throw new Error(`i don't know the block \`{${inner.trim().slice(0, 40)}}\` — see \`n!script syntax\`.`);
    }
    i = j + 1;
  }
  flushText();
  return tokens;
}

/** split "a && thumbnail: b" on top-level && -> ['a', 'thumbnail: b'] */
function parts(value) {
  const out = []; let depth = 0, cur = '', quote = null;
  for (let k = 0; k < value.length; k++) {
    const c = value[k];
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '{') depth++; else if (c === '}') depth--;
    if (depth === 0 && c === '&' && value[k + 1] === '&') { out.push(cur.trim()); cur = ''; k++; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out.filter((p) => p !== '');
}
const kv = (p) => { const m = p.match(/^([a-z_-]+)\s*:\s*([\s\S]*)$/i); return m ? [m[1].toLowerCase(), m[2].trim()] : [null, p]; };
const named = (ps) => Object.fromEntries(ps.slice(1).map(kv).filter(([k]) => k));

// ---------- conditionals: tokens -> tree -> flat block list ----------
function parseTree(tokens) {
  let pos = 0;
  const parseSeq = (stopAt) => {
    const nodes = [];
    while (pos < tokens.length) {
      const t = tokens[pos];
      if (t.type === 'block' && ['elseif', 'else', '/if'].includes(t.key)) {
        if (stopAt.has(t.key)) return { nodes, end: t };
        throw new Error(`a \`{${t.key}}\` block is outside any \`{if: …}\`.`);
      }
      if (t.type === 'block' && t.key === 'if') {
        pos++;
        const first = parseSeq(new Set(['elseif', 'else', '/if']));
        const branches = [{ cond: t.value, nodes: first.nodes }];
        let end = first.end;
        while (end && end.key === 'elseif') {
          pos++;
          const b = parseSeq(new Set(['elseif', 'else', '/if']));
          branches.push({ cond: end.value, nodes: b.nodes });
          end = b.end;
        }
        if (end && end.key === 'else') {
          pos++;
          const b = parseSeq(new Set(['/if']));
          branches.push({ cond: null, nodes: b.nodes });
          end = b.end;
        }
        if (!end || end.key !== '/if') throw new Error('an `{if: …}` block is missing its `{/if}`.');
        pos++; // consume {/if}
        nodes.push({ type: 'if', branches });
        continue;
      }
      nodes.push(t);
      pos++;
    }
    return { nodes, end: null };
  };
  const top = parseSeq(new Set());
  if (top.end) throw new Error('a conditional block ended up outside any `{if: …}`.');
  return top.nodes;
}

// ---------- variables ----------
// Base variables come from the shared resolver (lib/vars.js) so scripts,
// embeds, autoresponders and welcome messages all agree. Script-only
// formats are then re-applied on top, so existing scripts are unchanged:
// {member.joined} stays ISO here (fill() renders it long-form elsewhere),
// and anything the caller passes in `extra` wins, as before.
const { resolveVars } = require('./vars');
function buildVars(member, extra = {}, channel = null) {
  const vars = resolveVars(member, { ...extra, channel: channel ?? extra.channel ?? null });
  if (member?.joinedTimestamp) vars['member.joined'] = new Date(member.joinedTimestamp).toISOString().slice(0, 10);
  for (const [k, v] of Object.entries(extra)) vars[k] = v == null ? '' : String(v);
  return vars;
}

const SAMPLE = {
  'user': '<@123>', 'user.mention': '<@123>', 'user.name': 'novi', 'user.id': '123',
  'user.avatar': 'https://example.com/a.png', 'user.bot': 'false',
  'server': 'novi server', 'server.name': 'novi server', 'server.icon': 'https://example.com/i.png',
  'guild.name': 'novi server', 'guild.id': '456', 'guild.icon': 'https://example.com/i.png',
  'guild.memberCount': '42', 'count': '42', 'count.ordinal': '42nd',
  'channel': '<#789>', 'channel.name': 'general', 'channel.mention': '<#789>', 'channel.id': '789',
  'date': '2026-12-04', 'time': '03:00', 'member.name': 'novi',
  'selected': '', 'selected.label': '',
};

function makeFormatter(vars, member) {
  const keys = Object.keys(vars).sort((a, b) => b.length - a.length);
  return (s) => {
    let t = String(s ?? '');
    for (const k of keys) t = t.split(`{${k}}`).join(vars[k] ?? '');
    t = t.replaceAll('{newline}', '\n');
    if (member) {
      try { t = fill(t, member); } catch { /* mock members may lack guild helpers */ }
    }
    return t.trim();
  };
}

// ---------- condition evaluation ----------
function splitTop(str, op) {
  const out = []; let depth = 0, quote = null, cur = '';
  for (let k = 0; k < str.length; k++) {
    const c = str[k];
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (depth === 0 && str.startsWith(op, k)) { out.push(cur); cur = ''; k += op.length - 1; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}
const unquote = (s) => {
  const t = String(s ?? '').trim();
  const q = t.match(/^(['"])([\s\S]*)\1$/);
  return q ? q[2] : t;
};
function operand(tok, vars) {
  let t = String(tok ?? '').trim();
  const braced = t.match(/^\{([\s\S]*)\}$/);
  if (braced) t = braced[1].trim();
  if (/^(['"]).*\1$/.test(t)) return unquote(t);
  if (Object.prototype.hasOwnProperty.call(vars, t)) return vars[t];
  return t;
}
const truthy = (v) => {
  if (v === true) return true;
  const s = String(v ?? '').trim().toLowerCase();
  return s !== '' && s !== 'false' && s !== '0' && s !== 'no' && s !== 'off' && s !== 'null' && s !== 'undefined';
};
function evalAtom(atom, vars) {
  let a = String(atom ?? '').trim();
  if (!a) return false;
  if (a.startsWith('(') && a.endsWith(')')) return evalCond(a.slice(1, -1), vars);
  let neg = false;
  if (a.startsWith('!')) { neg = true; a = a.slice(1).trim(); }
  const m = a.match(/^(.+?)\s*(==|!=|>=|<=|>|<|contains|starts|ends)\s*(.+)$/);
  let res;
  if (!m) {
    res = truthy(operand(a, vars));
  } else {
    const left = operand(m[1], vars);
    const right = operand(m[3], vars);
    const ln = Number(left), rn = Number(right);
    const numeric = left !== '' && right !== '' && Number.isFinite(ln) && Number.isFinite(rn);
    switch (m[2]) {
      case '==': res = numeric ? ln === rn : String(left) === String(right); break;
      case '!=': res = numeric ? ln !== rn : String(left) !== String(right); break;
      case '>': res = numeric ? ln > rn : String(left) > String(right); break;
      case '<': res = numeric ? ln < rn : String(left) < String(right); break;
      case '>=': res = numeric ? ln >= rn : String(left) >= String(right); break;
      case '<=': res = numeric ? ln <= rn : String(left) <= String(right); break;
      case 'contains': res = String(left).toLowerCase().includes(String(right).toLowerCase()); break;
      case 'starts': res = String(left).toLowerCase().startsWith(String(right).toLowerCase()); break;
      case 'ends': res = String(left).toLowerCase().endsWith(String(right).toLowerCase()); break;
      default: res = false;
    }
  }
  return neg ? !res : res;
}
function evalCond(expr, vars) {
  const e = String(expr ?? '').trim();
  if (!e) return false;
  return splitTop(e, '||').some((or) => splitTop(or, '&&').every((atom) => evalAtom(atom, vars)));
}

function flatten(nodes, vars) {
  const out = [];
  for (const n of nodes) {
    if (n.type === 'if') {
      const branch = n.branches.find((b) => b.cond === null || evalCond(b.cond, vars));
      if (branch) out.push(...flatten(branch.nodes, vars));
    } else if (n.type === 'text') {
      out.push({ key: 'text', value: n.value });
    } else {
      out.push(n);
    }
  }
  return out;
}

// ---------- shared block helpers ----------
const hash = (s) => {
  let h = 5381;
  for (let k = 0; k < s.length; k++) h = ((h << 5) + h + s.charCodeAt(k)) >>> 0;
  return h.toString(36);
};

function parseMention(value, guild) {
  const t = String(value ?? '').trim();
  if (/^@?everyone$/i.test(t) || /^@?here$/i.test(t)) throw new Error("scripts can't ping @everyone or @here.");
  const roleId = (t.match(/^<@&(\d{15,25})>$/) ?? t.match(/^(\d{15,25})$/))?.[1];
  if (roleId) return `<@&${roleId}>`;
  const userId = t.match(/^<@!?(\d{15,25})>$/)?.[1];
  if (userId) return `<@${userId}>`;
  const name = t.replace(/^@/, '');
  const cache = guild?.roles?.cache;
  const roles = cache ? [...cache.values()] : [];
  const role = roles.find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (role) return `<@&${role.id}>`;
  throw new Error(`i can't find a role or user called \`${t.slice(0, 40)}\` to ping.`);
}

function parseFile(value) {
  const ps = parts(value);
  const url = ps[0] ?? '';
  const o = named(ps);
  if (!isHttp(url)) throw new Error('a {file:} needs a link starting with http(s)://');
  return { url, name: (o.name ?? url.split('/').pop() ?? 'file').slice(0, 80) || 'file' };
}

// ---------- building ----------
function build(raw, vars, member, opts = {}) {
  const f = makeFormatter(vars, member);
  const blocks = flatten(parseTree(tokenize(raw)), vars);
  if (!blocks.length) throw new Error('your script has no blocks. start with something like `{container}{text: hello}`.');
  return blocks.some((b) => b.key === 'container') ? buildV2(blocks, f, opts) : buildEmbed(blocks, f, opts);
}

function buildV2(blocks, f, opts) {
  const top = [];
  let container = null, pendingAccent = null, budget = TEXT_BUDGET, buttons = [], visible = 0;
  let pendingThumb = null, select = null;
  const files = [];
  let pinged = false;

  const add = (kind, comp) => {
    visible++;
    if (!container) return top.push(comp);
    ({ text: () => container.addTextDisplayComponents(comp), section: () => container.addSectionComponents(comp), gallery: () => container.addMediaGalleryComponents(comp), sep: () => container.addSeparatorComponents(comp), row: () => container.addActionRowComponents(comp) })[kind]();
  };
  const text = (s) => {
    const t = String(s ?? '').slice(0, Math.max(0, budget));
    budget -= t.length;
    return t ? new TextDisplayBuilder().setContent(t) : null;
  };
  const flushButtons = () => {
    if (!buttons.length) return;
    add('row', new ActionRowBuilder().addComponents(...buttons.slice(0, MAX_BUTTONS)));
    buttons = [];
  };
  const flushSelect = () => {
    if (!select) return;
    if (!select.options.length) throw new Error('a {select:} needs at least one {option:} after it.');
    const menu = new StringSelectMenuBuilder()
      .setCustomId(select.id)
      .setPlaceholder(select.placeholder.slice(0, 150))
      .addOptions(...select.options.slice(0, MAX_OPTIONS));
    if (select.min) menu.setMinValues(select.min);
    if (select.max) menu.setMaxValues(select.max);
    add('row', new ActionRowBuilder().addComponents(menu));
    select = null;
  };

  for (const b of blocks) {
    if (b.key !== 'button' && b.key !== 'option') { flushButtons(); flushSelect(); }
    switch (b.key) {
      case 'container':
        container = new ContainerBuilder();
        if (pendingAccent != null) container.setAccentColor(pendingAccent);
        top.push(container);
        break;
      case 'color': {
        const v = f(b.value).toLowerCase();
        const c = v === 'none' || !v ? null : parseColor(v);
        if (c === null && v && v !== 'none') throw new Error(`\`${f(b.value).slice(0, 30)}\` isn't a hex color — try something like \`#9b7bff\`.`);
        if (container) { if (c != null) container.setAccentColor(c); } else pendingAccent = c;
        break;
      }
      case 'image': {
        const u = f(b.value);
        if (isHttp(u)) add('gallery', new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(u)));
        break;
      }
      case 'gallery': {
        const urls = parts(b.value).map((p) => f(p)).filter(isHttp);
        if (urls.length > MAX_GALLERY) throw new Error(`a {gallery:} can hold up to ${MAX_GALLERY} images.`);
        if (urls.length) add('gallery', new MediaGalleryBuilder().addItems(...urls.map((u) => new MediaGalleryItemBuilder().setURL(u))));
        break;
      }
      case 'thumbnail': {
        const u = f(b.value);
        if (isHttp(u)) pendingThumb = u;
        break;
      }
      case 'text': case 'content': {
        const t = text(f(b.value));
        if (!t) break;
        if (pendingThumb) {
          add('section', new SectionBuilder().addTextDisplayComponents(t).setThumbnailAccessory(new ThumbnailBuilder().setURL(pendingThumb)));
          pendingThumb = null;
        } else add('text', t);
        break;
      }
      case 'section': {
        const ps = parts(b.value);
        const t = text(f(ps[0]));
        if (!t) break;
        const thumb = f(named(ps).thumbnail ?? '') || pendingThumb;
        if (isHttp(thumb)) {
          add('section', new SectionBuilder().addTextDisplayComponents(t).setThumbnailAccessory(new ThumbnailBuilder().setURL(thumb)));
          pendingThumb = null;
        } else add('text', t);
        break;
      }
      case 'separator': case 'divider': {
        const v = f(b.value).toLowerCase();
        add('sep', new SeparatorBuilder().setDivider(v !== 'none').setSpacing(v === 'large' ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small));
        break;
      }
      case 'spoiler': {
        const t = text(`||${f(b.value)}||`);
        if (t) add('text', t);
        break;
      }
      case 'pingable': {
        const mention = parseMention(f(b.value), opts.guild);
        pinged = true;
        const t = text(mention);
        if (t) add('text', t);
        break;
      }
      case 'file': {
        const file = parseFile(f(b.value));
        files.push(new AttachmentBuilder(file.url, { name: file.name }));
        break;
      }
      case 'button': {
        const ps = parts(b.value);
        const label = f(ps[0]).slice(0, 80);
        const url = f(named(ps).url ?? '');
        if (label && isHttp(url) && buttons.length < MAX_BUTTONS) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url));
        break;
      }
      case 'select': {
        const ps = parts(b.value);
        const o = named(ps);
        // customId always carries the saved script name first, so the
        // select handler can find the script; the author's id: is a suffix
        const selId = o.id ?? 'main';
        const id = opts.scriptName
          ? `novi:script-select:${opts.guildId ?? 'preview'}:${opts.scriptName}:${selId}`
          : `novi:script-select:preview:${hash(opts.raw ?? '')}:${selId}`;
        select = {
          id,
          placeholder: f(ps[0]) || 'choose one…',
          min: Math.max(1, Math.min(25, Number(o.min_values ?? o.min ?? 1) || 1)),
          max: Math.max(1, Math.min(25, Number(o.max_values ?? o.max ?? 1) || 1)),
          options: [],
        };
        if (select.max < select.min) select.max = select.min;
        break;
      }
      case 'option': {
        if (!select) throw new Error('an {option:} needs a {select:} right before it.');
        if (select.options.length >= MAX_OPTIONS) throw new Error(`a {select:} can hold up to ${MAX_OPTIONS} options.`);
        const ps = parts(b.value);
        const o = named(ps);
        const label = f(ps[0]).slice(0, 100);
        const value = f(o.value ?? ps[0]).slice(0, 100);
        if (!label || !value) break;
        const opt = new StringSelectMenuOptionBuilder().setLabel(label).setValue(value);
        const desc = f(o.description ?? '').slice(0, 100);
        if (desc) opt.setDescription(desc);
        const emoji = f(o.emoji ?? '');
        if (emoji) { try { opt.setEmoji(emoji); } catch { /* bad emoji — label still works */ } }
        select.options.push(opt);
        break;
      }
      default: break; // embed-only blocks are ignored inside a container
    }
  }
  flushButtons();
  flushSelect();
  if (!visible && !files.length) throw new Error('your card is empty — add a `{text: …}` or `{section: …}` block.');
  if (!visible) throw new Error('your card is empty — add a `{text: …}` or `{section: …}` block.');
  const payload = { components: top, flags: MessageFlags.IsComponentsV2 };
  if (files.length) payload.files = files;
  if (pinged) payload.allowedMentions = { parse: ['users', 'roles'] };
  return { v2: true, payload };
}

function buildEmbed(blocks, f, opts) {
  const e = new EmbedBuilder();
  const desc = [];
  let content = null, set = false;
  const buttons = [];
  const files = [];
  let pinged = false, selectRow = null, select = null;

  const flushSelect = () => {
    if (!select) return;
    if (!select.options.length) throw new Error('a {select:} needs at least one {option:} after it.');
    const menu = new StringSelectMenuBuilder()
      .setCustomId(select.id)
      .setPlaceholder(select.placeholder.slice(0, 150))
      .addOptions(...select.options.slice(0, MAX_OPTIONS));
    if (select.min) menu.setMinValues(select.min);
    if (select.max) menu.setMaxValues(select.max);
    selectRow = new ActionRowBuilder().addComponents(menu);
    select = null;
  };

  for (const b of blocks) {
    if (b.key !== 'button' && b.key !== 'option') flushSelect();
    const v = b.value;
    switch (b.key) {
      case 'title': { const t = f(v).slice(0, 256); if (t) { e.setTitle(t); set = true; } break; }
      case 'url': { const u = f(v); if (isHttp(u)) e.setURL(u); break; }
      case 'description': case 'text': case 'section': {
        const ps = b.key === 'section' ? parts(v) : [v];
        const t = f(ps[0]);
        if (t) { desc.push(t); set = true; }
        if (b.key === 'section') {
          const th = f(named(ps).thumbnail ?? '');
          if (isHttp(th)) e.setThumbnail(th);
        }
        break;
      }
      case 'color': { const c = parseColor(f(v)); if (c != null) e.setColor(c); break; }
      case 'thumbnail': { const u = f(v); if (isHttp(u)) e.setThumbnail(u); break; }
      case 'image': { const u = f(v); if (isHttp(u)) e.setImage(u); break; }
      case 'gallery': {
        const urls = parts(v).map((p) => f(p)).filter(isHttp);
        if (urls.length > MAX_GALLERY) throw new Error(`a {gallery:} can hold up to ${MAX_GALLERY} images.`);
        if (urls.length && !e.data.image) e.setImage(urls[0]);
        break;
      }
      case 'footer': { const ps = parts(v); const t = f(ps[0]).slice(0, 2048); const i2 = f(named(ps).icon ?? ''); if (t) { e.setFooter({ text: t, iconURL: isHttp(i2) ? i2 : undefined }); set = true; } break; }
      case 'author': { const ps = parts(v); const n = f(ps[0]).slice(0, 256); const o = named(ps); const i2 = f(o.icon ?? ''); const u = f(o.url ?? ''); if (n) { e.setAuthor({ name: n, iconURL: isHttp(i2) ? i2 : undefined, url: isHttp(u) ? u : undefined }); set = true; } break; }
      case 'field': { const ps = parts(v); const o = named(ps); const n = f(ps[0]).slice(0, 256); const val = f(o.value ?? '').slice(0, 1024); if (n && val) { e.addFields({ name: n, value: val, inline: /^(true|yes|1)$/i.test(o.inline ?? '') }); set = true; } break; }
      case 'timestamp': e.setTimestamp(); set = true; break;
      case 'content': content = f(v).slice(0, 1900) || null; break;
      case 'spoiler': { const t = f(v); if (t) { desc.push(`||${t}||`); set = true; } break; }
      case 'pingable': {
        const mention = parseMention(f(v), opts.guild);
        pinged = true;
        content = (content ? `${content} ` : '') + mention;
        break;
      }
      case 'file': {
        const file = parseFile(f(v));
        files.push(new AttachmentBuilder(file.url, { name: file.name }));
        break;
      }
      case 'button': { const ps = parts(v); const label = f(ps[0]).slice(0, 80); const url = f(named(ps).url ?? ''); if (label && isHttp(url) && buttons.length < MAX_BUTTONS) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url)); break; }
      case 'select': {
        const ps = parts(v);
        const o = named(ps);
        // customId always carries the saved script name first, so the
        // select handler can find the script; the author's id: is a suffix
        const selId = o.id ?? 'main';
        const id = opts.scriptName
          ? `novi:script-select:${opts.guildId ?? 'preview'}:${opts.scriptName}:${selId}`
          : `novi:script-select:preview:${hash(opts.raw ?? '')}:${selId}`;
        select = {
          id,
          placeholder: f(ps[0]) || 'choose one…',
          min: Math.max(1, Math.min(25, Number(o.min_values ?? o.min ?? 1) || 1)),
          max: Math.max(1, Math.min(25, Number(o.max_values ?? o.max ?? 1) || 1)),
          options: [],
        };
        if (select.max < select.min) select.max = select.min;
        break;
      }
      case 'option': {
        if (!select) throw new Error('an {option:} needs a {select:} right before it.');
        if (select.options.length >= MAX_OPTIONS) throw new Error(`a {select:} can hold up to ${MAX_OPTIONS} options.`);
        const ps = parts(v);
        const o = named(ps);
        const label = f(ps[0]).slice(0, 100);
        const value = f(o.value ?? ps[0]).slice(0, 100);
        if (!label || !value) break;
        const opt = new StringSelectMenuOptionBuilder().setLabel(label).setValue(value);
        const d2 = f(o.description ?? '').slice(0, 100);
        if (d2) opt.setDescription(d2);
        const emoji = f(o.emoji ?? '');
        if (emoji) { try { opt.setEmoji(emoji); } catch { /* bad emoji — label still works */ } }
        select.options.push(opt);
        break;
      }
      default: break;
    }
  }
  flushSelect();
  if (desc.length) e.setDescription(desc.join('\n').slice(0, 4096));
  if (!set && !content && !files.length) throw new Error('your embed is empty — add a `{title: …}` or `{description: …}` block.');
  const payload = {};
  if (set) payload.embeds = [e];
  if (content) payload.content = content;
  const rows = [];
  if (buttons.length) rows.push(new ActionRowBuilder().addComponents(...buttons));
  if (selectRow) rows.push(selectRow);
  if (rows.length) payload.components = rows;
  if (files.length) payload.files = files;
  if (pinged) payload.allowedMentions = { parse: ['users', 'roles'] };
  return { v2: false, payload };
}

// ---------- public API ----------
function render(raw, member, extra = {}, opts = {}) {
  if (!raw || !String(raw).trim()) throw new Error('the script is empty.');
  if (String(raw).length > MAX_SCRIPT) throw new Error(`the script is too long (${String(raw).length}/${MAX_SCRIPT} characters).`);
  const vars = buildVars(member, extra, opts.channel ?? null);
  return build(String(raw), vars, member, { ...opts, guild: member?.guild ?? opts.guild ?? null, raw: String(raw) });
}

/** render with sample variables — throws a friendly Error if the script can't be used */
function validate(raw, member) {
  if (!raw || !raw.trim()) throw new Error('the script is empty.');
  if (raw.length > MAX_SCRIPT) throw new Error(`the script is too long (${raw.length}/${MAX_SCRIPT} characters).`);
  try {
    const vars = { ...SAMPLE, ...buildVars(member, {}, null) };
    // sample values win for previewing; real member values fill the rest
    for (const [k, v] of Object.entries(SAMPLE)) vars[k] = v;
    build(raw, vars, member, { raw });
  } catch (e) {
    throw new Error(e.message.includes('block') || e.message.includes('empty') || e.message.includes('script') || e.message.includes('select') || e.message.includes('option') || e.message.includes('gallery') || e.message.includes('ping') || e.message.includes('file') || e.message.includes('color') || e.message.includes('{if')
      ? e.message
      : `discord would reject that: ${e.message.slice(0, 120)}`);
  }
}

/** does this text use script blocks? (welcome / responder / sticky wiring) */
function isScript(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    return tokenize(raw).some((t) => t.type === 'block');
  } catch {
    return false;
  }
}

const VARIABLES = [
  '**you** ・ `{user}` `{user.mention}` `{user.name}` `{user.id}` `{user.avatar}` `{user.bot}`',
  '**server** ・ `{server}` `{server.name}` `{server.icon}` `{guild.name}` `{guild.id}` `{guild.memberCount}`',
  '**members** ・ `{count}` `{count.ordinal}` `{member.name}` `{member.joined}`',
  '**channel** ・ `{channel}` `{channel.name}` `{channel.mention}` `{channel.id}`',
  '**time** ・ `{date}` `{time}` (UTC) `{newline}` new line',
  '**selects** ・ `{selected}` `{selected.label}` (what was just picked)',
].join('\n');

const SYNTAX = [
  '`{container}` card mode (put it first) ・ `{color: #hex}` or `none`',
  '`{content: }` `{text: }` ・ `{section: text && thumbnail: url}` ・ `{thumbnail: url}`',
  '`{image: url}` ・ `{gallery: url && url}` (up to 10) ・ `{separator}` / `{separator: large|none}`',
  '`{select: placeholder && id: name}` then `{option: label && value: x && description: … && emoji: …}`',
  '`{spoiler: text}` ・ `{pingable: @role}` (never @everyone/@here) ・ `{file: url && name: x}`',
  '`{button: label && url: link}` ・ embed mode: `{title: }` `{description: }` `{url: }` `{footer: }` `{author: }` `{field: name && value: text}` `{timestamp}`',
  '`{if: user.bot == "false"}` … `{elseif: count > 100}` … `{else}` … `{/if}` — also `!=` `>` `<` `>=` `<=` `contains` `starts` `ends`, `&&` `||` `!`',
].join('\n');

const PRESETS = {
  welcome: ['welcome', 'welcome card', '{container}{color: #9b7bff}{section: ### welcome, {user.name}!{newline}you\'re member #{count} of **{server}** && thumbnail: {user.avatar}}{separator}{text: -# say hi in {channel} ♡}'],
  announce: ['announce', 'announcement + gallery', '{container}{color: #9b7bff}{text: ## big news!{newline}something cute is coming soon ♡}{gallery: https://example.com/one.png && https://example.com/two.png}{separator}{text: -# {date} · {server}}{button: read more && url: https://example.com}'],
  conditional: ['conditional', 'different text for bots', '{container}{color: #9b7bff}{if: user.bot == "true"}{text: beep boop — hello, fellow bot!}{else}{text: hey {user.name}, welcome to **{server}**!}{/if}'],
};

module.exports = {
  build, render, validate, isScript, tokenize, parseTree, evalCond, buildVars,
  parseMention, parseFile, SAMPLE, VARIABLES, SYNTAX, PRESETS,
  MAX_SCRIPT, MAX_GALLERY, MAX_OPTIONS,
};
