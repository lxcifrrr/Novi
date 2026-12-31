/**
 * Custom Spotify scripts — the same block language as fm (lib/fmscript.js),
 * with Spotify variables instead of Last.fm ones:
 *
 *   {container}{color: none}{section: text && thumbnail: url}{text: words}{button: label && url: link}
 *
 * - with {container}  -> a Components V2 card (sections, images, separators, buttons)
 * - without           -> a classic embed: {title}{description}{url}{color}{thumbnail}{image}{footer}{author}{field}{timestamp}{content}
 * Variables like {spotify.track} are filled in per block, so track names can never break the syntax.
 * The full {user} {server} {channel} … set from lib/vars.js works too — the card
 * render (lib/spotifycard.js) passes the whole resolveVars() map, so a layout
 * can say `{user.display} is listening to {spotify.track}` and both resolve.
 * Variables with no context here (e.g. {ticket.*}) resolve to '' — never a crash.
 */
const fmscript = require('./fmscript');

const { MAX_SCRIPT } = fmscript;
const esc = fmscript.esc;
const safeUrl = fmscript.safeUrl;
const isHttp = fmscript.isHttp;
const build = fmscript.build;
const parseBlocks = fmscript.parseBlocks;

/** build a layout, forcing classic-embed mode: a {container} card can't live
 *  in the remote panel (the panel's 5 classic buttons need a classic message),
 *  so container blocks are dropped and the rest renders as an embed. */
function buildEmbedOnly(raw, vars, member) {
  const blocks = parseBlocks(raw);
  const kept = blocks.filter((b) => b.key !== 'container');
  const serialised = kept.map((b) => `{${b.key}${b.value ? `: ${b.value}` : ''}}`).join('');
  return build(serialised, vars, member);
}

/** throws a friendly Error if the script can't be used */
function validate(raw, member) {
  if (!raw || !raw.trim()) throw new Error('the script is empty.');
  if (raw.length > MAX_SCRIPT) throw new Error(`the script is too long (${raw.length}/${MAX_SCRIPT} characters).`);
  try { build(raw, SAMPLE, member); }
  catch (e) { throw new Error(e.message.includes('block') || e.message.includes('empty') ? e.message : `discord would reject that: ${e.message.slice(0, 120)}`); }
}

// ---------- variables ----------
const SAMPLE = {
  'spotify.track': 'Midnight City', 'spotify.track.url': 'https://open.spotify.com/track/4v8H6KZQ6C9Y7X2Z1A3B4C5',
  'spotify.url': 'https://open.spotify.com/track/4v8H6KZQ6C9Y7X2Z1A3B4C5',
  'spotify.artist': 'M83', 'spotify.album': 'Hurry Up, We’re Dreaming',
  'spotify.album.cover': 'https://i.scdn.co/image/example', 'spotify.cover': 'https://i.scdn.co/image/example',
  'spotify.progressbar': '━━━━●───────', 'spotify.progress': '1:23 / 3:45',
  'spotify.progress.ms': '83000', 'spotify.duration': '3:45', 'spotify.duration.ms': '225000',
  'spotify.device': 'My Phone', 'spotify.device.type': 'Smartphone',
  'spotify.status': 'playing', 'spotify.playing': 'true',
  'spotify.track.plays': '3', 'spotify.artist.plays': '12', 'spotify.scrobbles': '47',
};

const VARIABLES = [
  '**track & artist** ・ `{spotify.track}` `{spotify.track.url}` `{spotify.artist}` `{spotify.album}`',
  '**cover** ・ `{spotify.album.cover}` (also `{spotify.cover}`)',
  '**progress** ・ `{spotify.progressbar}` `{spotify.progress}` `{spotify.duration}`',
  '**plays** ・ `{spotify.track.plays}` `{spotify.artist.plays}` `{spotify.scrobbles}` (counted by NOVI from the first play it sees)',
  '**device & status** ・ `{spotify.device}` `{spotify.device.type}` `{spotify.status}`',
  '**discord** ・ `{user}` `{user.name}` `{user.display}` `{user.avatar}` `{server}` `{newline}`',
  'everything in `n!variables` works too — user, server, channel, date, economy, levels…',
].join('\n');

const SYNTAX = fmscript.SYNTAX;

const PRESETS = {
  minimal: ['minimal', 'simple embed', '{title: {spotify.track}}{url: {spotify.url}}{description: **{spotify.artist}**{newline}{spotify.album}}{thumbnail: {spotify.cover}}{footer: {spotify.status} · {spotify.progress}}'],
  card: ['card', 'card with cover', '{container}{color: #9b7bff}{section: ### {spotify.track}{newline}by **{spotify.artist}**{newline}-# {spotify.album} && thumbnail: {spotify.cover}}{separator}{text: {spotify.progressbar}{newline}-# {spotify.progress} · {spotify.device}}'],
  stats: ['stats', 'track & device', '{container}{color: none}{section: **now playing**{newline}[{spotify.track}]({spotify.url}){newline}**artist**{newline}{spotify.artist}{newline}**on**{newline}{spotify.device} ({spotify.device.type}) && thumbnail: {spotify.cover}}{text: -# {spotify.progress} · {spotify.status}}'],
  buttons: ['buttons', 'card + open in spotify', '{container}{color: #c4b5fd}{section: **{spotify.track}**{newline}{spotify.artist} · {spotify.album} && thumbnail: {spotify.cover}}{button: open in spotify && url: {spotify.url}}'],
};

module.exports = { build, buildEmbedOnly, validate, parseBlocks, SAMPLE, VARIABLES, SYNTAX, PRESETS, MAX_SCRIPT, esc, safeUrl, isHttp };
