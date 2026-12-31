/** saved-embed helpers: data model <-> discord embeds, variables, JSON import/export */
const { EmbedBuilder } = require('discord.js');
const { fill } = require('./vars');
const { colors } = require('./theme');

const LIMIT = 25; // saved embeds per server

const blank = () => ({
  title: null, description: null, url: null, color: null,
  author: { name: null, icon_url: null, url: null },
  footer: { text: null, icon_url: null },
  image: null, thumbnail: null, timestamp: false, fields: [],
});

const validName = (n) => /^[a-z0-9_-]{1,16}$/i.test(n ?? '');
const isUrl = (s) => /^https?:\/\/\S+\.\S+/i.test(s ?? '');

/** "#9b7bff" | "9b7bff" | "0x9b7bff" | "#fff" -> number (or null) */
function parseColor(str) {
  let t = String(str ?? '').trim().replace(/^#|^0x/i, '');
  if (/^[0-9a-f]{3}$/i.test(t)) t = [...t].map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/i.test(t) ? parseInt(t, 16) : null;
}
const hex = (n) => (n == null ? '' : '#' + n.toString(16).padStart(6, '0'));

const isEmpty = (d) =>
  !(d.title || d.description || d.author?.name || d.footer?.text || d.image || d.thumbnail || d.fields?.length);

/** saved data -> EmbedBuilder (variables like {user} {server} {newline} are filled in).
 *  extra carries context for the variables (see lib/vars.js): { channel, message, ticket, args } */
function toEmbed(d, member, extra = {}) {
  const f = (s) => {
    if (!s) return s;
    return fill(String(s).replaceAll('{newline}', '\n'), member, extra);
  };
  const e = new EmbedBuilder().setColor(d.color ?? colors.main);
  if (d.title) e.setTitle(f(d.title).slice(0, 256));
  if (d.url && d.title && isUrl(d.url)) e.setURL(d.url);
  if (d.description) e.setDescription(f(d.description).slice(0, 4096));
  if (d.author?.name) e.setAuthor({ name: f(d.author.name).slice(0, 256), iconURL: isUrl(f(d.author.icon_url)) ? f(d.author.icon_url) : undefined, url: isUrl(d.author.url) ? d.author.url : undefined });
  if (d.footer?.text) e.setFooter({ text: f(d.footer.text).slice(0, 2048), iconURL: isUrl(f(d.footer.icon_url)) ? f(d.footer.icon_url) : undefined });
  if (isUrl(f(d.image))) e.setImage(f(d.image));
  if (isUrl(f(d.thumbnail))) e.setThumbnail(f(d.thumbnail));
  for (const fl of d.fields ?? []) e.addFields({ name: f(fl.name).slice(0, 256) || '\u200b', value: f(fl.value).slice(0, 1024) || '\u200b', inline: !!fl.inline });
  if (d.timestamp) e.setTimestamp();
  return e;
}

/** discord embed JSON (any common shape) -> saved data */
function fromJSON(o = {}) {
  const d = blank();
  d.title = o.title ?? null;
  d.description = o.description ?? null;
  d.url = o.url ?? null;
  d.color = typeof o.color === 'number' ? o.color : typeof o.color === 'string' ? parseColor(o.color) : null;
  if (o.author) d.author = { name: o.author.name ?? null, icon_url: o.author.icon_url ?? o.author.iconURL ?? null, url: o.author.url ?? null };
  if (o.footer) d.footer = { text: o.footer.text ?? null, icon_url: o.footer.icon_url ?? o.footer.iconURL ?? null };
  d.image = typeof o.image === 'string' ? o.image : o.image?.url ?? null;
  d.thumbnail = typeof o.thumbnail === 'string' ? o.thumbnail : o.thumbnail?.url ?? null;
  d.timestamp = !!o.timestamp;
  d.fields = (o.fields ?? []).slice(0, 25).map((x) => ({ name: String(x.name ?? ''), value: String(x.value ?? ''), inline: !!x.inline }));
  return d;
}

/** saved data -> plain discord embed JSON (what /embed code shows) */
function toJSON(d) {
  const o = {};
  if (d.title) o.title = d.title;
  if (d.description) o.description = d.description;
  if (d.url) o.url = d.url;
  if (d.color != null) o.color = d.color;
  if (d.author?.name) o.author = { name: d.author.name, ...(d.author.icon_url && { icon_url: d.author.icon_url }), ...(d.author.url && { url: d.author.url }) };
  if (d.footer?.text) o.footer = { text: d.footer.text, ...(d.footer.icon_url && { icon_url: d.footer.icon_url }) };
  if (d.image) o.image = { url: d.image };
  if (d.thumbnail) o.thumbnail = { url: d.thumbnail };
  if (d.fields?.length) o.fields = d.fields;
  if (d.timestamp) o.timestamp = new Date().toISOString();
  return o;
}

/** pasted code / .txt contents -> { content, embeds: [data] }. throws a friendly Error. */
function parseCode(raw) {
  let t = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  let obj;
  try { obj = JSON.parse(t); }
  catch (e) { throw new Error(`that isn't valid JSON (${e.message.slice(0, 80)})`); }
  const list = Array.isArray(obj) ? obj : obj.embeds ? obj.embeds : obj.embed ? [obj.embed] : [obj];
  const embeds = list.slice(0, 10).map(fromJSON);
  if (!embeds.length || embeds.every(isEmpty)) throw new Error('i found no embed in that code.');
  return { content: typeof obj.content === 'string' ? obj.content : null, embeds };
}

module.exports = { LIMIT, blank, validName, isUrl, parseColor, hex, isEmpty, toEmbed, fromJSON, toJSON, parseCode };
