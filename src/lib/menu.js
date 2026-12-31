/**
 * NOVI help menus (classic embeds + action rows): one design, three menus —
 *   public (/help) · staff (/staff-menu) · dev (/dev-menu)
 *
 * Classic Ofrenda-style layout: a plain embed ONLY (title, description,
 * stats line — nothing else inside it), then the controls BELOW it as
 * separate action rows:
 *   row 1: category select menu ("Click this to open a category")
 *   row 2: paging (◀ ▶ + page counter) + Home + Search   [category pages]
 *          Home + Search                                   [home]
 *   row 3: Refresh + Delete (Delete red)                   [category pages]
 *          (on Home, Refresh/Delete share row 2 with Home/Search)
 * No Docs/Website buttons — NOVI doesn't have those.
 *
 * Clean, minimal style: a SHORT Home overview (title, one-line intro,
 * one stats line, "Browse by category" + "Use n!help <command>" — NO
 * category list in the embed; categories live ONLY in the select menu),
 * and compact category pages: command on its own line, description in
 * small `-# ` subtext directly underneath.
 * One accent colour (theme.colors.main) and one footer everywhere.
 * Only categories / menus the viewer can actually use are shown.
 */
const {
  EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const embeds = require('./embeds');
const access = require('./access');
const { usageLines } = require('./ctx');
const { menus, colors, prefix, footer, publicCategoryMap } = require('./theme');
const db = require('./db');
const icons = require('./icons');
const modules = require('./modules');
const { VARIABLES, VARIABLE_GROUPS } = require('./vars');

// Batch 2: new public help sections reuse EXISTING synced Lucide icon
// keys — no new emoji sync needed. (icons.tag falls back to the unicode
// emoji in theme.js when a key has no synced emoji yet.)
const SECTION_ICON_KEY = {
  'public.general': 'public.utilities',
  'public.community': 'public.community',
  'public.economy': 'public.economy',
  'public.fun': 'public.entertainment',
  'public.music': 'public.music',
  'public.socials': 'public.social',
  'public.settings': 'public.customization',
};
const sectionIcon = (scope, id, fallback) => icons.tag(SECTION_ICON_KEY[`${scope}.${id}`] ?? `${scope}.${id}`, fallback);

const EPH = MessageFlags.Ephemeral;
const PER_PAGE = 6;

// ---------- tiny builders ----------
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// Capitalise a description for display only — the slash definitions stay
// lowercase in Discord, so this is presentation-only (no redeploy needed).
// Uppercases the first letter, leaving command/subcommand names untouched.
const cap = (s) => {
  const str = String(s ?? '');
  const i = [...str].findIndex((ch) => /[a-zA-Z]/.test(ch));
  return i < 0 ? str : str.slice(0, i) + str[i].toUpperCase() + str.slice(i + 1);
};
const btn = (id, label, emoji, { style = ButtonStyle.Secondary, disabled = false } = {}) => {
  const b = new ButtonBuilder().setCustomId(id).setStyle(style).setDisabled(disabled);
  if (label) b.setLabel(label);
  if (emoji) b.setEmoji(emoji);
  return b;
};

// ---------- data ----------
const meta = (id) => {
  for (const m of Object.values(menus)) if (m.sections[id]) return m.sections[id];
  return ['✦', id, ''];
};

const inScope = (c, scope) =>
  scope === 'public' ? !['staff', 'developer'].includes(c.category) : scope === 'staff' ? c.category === 'staff' : c.category === 'developer';

const scopeOpen = (scope, i) =>
  scope === 'public' || (scope === 'staff' && access.isStaff(i.member)) || (scope === 'dev' && access.isDev(i.user.id));

/** [[sectionId, commands[]], …] this person may see in this menu.
 *  Public scope: old categories are mapped to the 7 slim sections
 *  (theme.publicCategoryMap) and commands whose module is off in this
 *  guild are hidden — counts elsewhere are computed from these lists,
 *  so they always match what is shown. */
function sectionsFor(client, i, scope) {
  const keys = Object.keys(menus[scope].sections);
  const buckets = new Map(keys.map((k) => [k, []]));
  const guildId = i.guildId ?? i.guild?.id;
  for (const c of client.commands.values()) {
    if (!inScope(c, scope) || !access.canUse(c, i.member, i.user)) continue;
    // module-off commands are hidden from help (setup/dev/help are never off)
    if (guildId) {
      const key = modules.moduleForCommand(c.data.name);
      if (key && !modules.isModuleOn(guildId, key)) continue;
    }
    const id = scope === 'public' ? (publicCategoryMap[c.category] ?? keys.at(-1)) : c.section;
    buckets.get(buckets.has(id) ? id : keys.at(-1)).push(c);
  }
  return [...buckets].filter(([, list]) => list.length);
}

/** one command: `/name or n!alias` on its own line, description in small
 *  subtext (`-# `) directly underneath — e.g.
 *    `/rank` or `n!level`
 *    -# see your level card */
function groupBlock(c) {
  const subs = (c.json.options ?? []).filter((o) => o.type === 1 || o.type === 2).map((o) => o.name);
  const pfx = c.aliases[0] ? `${prefix}${c.aliases[0]}` : `${prefix}${c.data.name}`;
  const head = `\`/${c.data.name}\` or \`${pfx}\``;
  const tail = subs.length
    ? `${plural(subs.length, 'subcommand')} • ${subs.slice(0, 4).join(', ')}${subs.length > 4 ? ' …' : ''}`
    : cap(String(c.json.description ?? '').slice(0, 60));
  return `${head}\n-# ${tail}`;
}

// ---------- dev help page ----------
// `n!dev help` used to fall through to the generic "pick a subcommand"
// parse error + a huge usage code block. This is the clean replacement:
// the /dev subcommands grouped sensibly, each on its own line with its
// description in small `-# ` subtext underneath — the same format as the
// other category pages. Descriptions come from the slash definitions, so
// the page stays in sync when subcommands are added or renamed.
const DEV_HELP_GROUPS = [
  ['Bot', ['help', 'stats', 'status', 'restart', 'reload', 'toggle']],
  ['Servers', ['guilds', 'guild', 'leave']],
  ['Data', ['give', 'reset', 'blacklist', 'db-export']],
  ['Diagnostics', ['health', 'cache', 'sync', 'logs', 'debug', 'test-error']],
  ['Run as', ['exec', 'exec-owner', 'say']],
  ['Icons', ['icons']],
];

/** flat dev subcommand entries in group order: [{ group, name, desc }] */
function devHelpEntries(client) {
  const dev = client.commands.get('dev');
  const subs = new Map((dev?.json.options ?? []).filter((o) => o.type === 1).map((o) => [o.name, cap(String(o.description ?? '').replace(/^\(owner\)\s*/i, '').slice(0, 90))]));
  const entries = [];
  for (const [group, names] of DEV_HELP_GROUPS) {
    for (const n of names) if (subs.has(n)) entries.push({ group, name: n, desc: subs.get(n) });
  }
  // any subcommand added later that isn't in a group yet — don't hide it
  const known = new Set(DEV_HELP_GROUPS.flatMap(([, names]) => names));
  for (const [n, desc] of subs) if (!known.has(n)) entries.push({ group: 'More', name: n, desc });
  return { entries, total: subs.size };
}

/** paginated dev help page — classic embed + action rows below it, same
 *  format as the other category pages: 6 commands per page, group headings
 *  where a group falls on that page, each command with its description in
 *  small `-# ` subtext underneath. Paginates by command count first, so no
 *  page is left mostly empty by a group heading.
 *  @returns {{ embed, components, pages, total, page }} */
function renderDevHelp(client, page = 0) {
  const { entries, total } = devHelpEntries(client);
  const pages = Math.max(1, Math.ceil(entries.length / PER_PAGE));
  page = Math.max(0, Math.min(page, pages - 1));
  const slice = entries.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE);

  const lines = ['Bot internals and diagnostics — developers only.', ''];
  let lastGroup = null;
  for (const e of slice) {
    if (e.group !== lastGroup) { lines.push(`**${e.group}**`); lastGroup = e.group; }
    lines.push(`\`/dev ${e.name}\` or \`${prefix}dev ${e.name}\`\n-# ${e.desc}`);
  }
  lines.push('');
  lines.push(`-# Page ${page + 1} of ${pages}`);
  if (page === pages - 1) lines.push(`-# Use \`${prefix}dev help\` any time to see this page ・ \`${prefix}dev <subcommand>\` to run one`);

  const icon = icons.tag('dev.tools', '🧰');
  const embed = new EmbedBuilder().setColor(colors.main).setFooter({ text: footer })
    .setTitle(`${icon} Dev · ${total} commands`)
    .setDescription(lines.join('\n').trimEnd());

  // row 1: jump to a section — each group jumps to the page its first command is on
  const groups = [];
  entries.forEach((e, idx) => {
    let g = groups.find((x) => x.label === e.group);
    if (!g) { g = { label: e.group, page: Math.floor(idx / PER_PAGE), count: 0 }; groups.push(g); }
    g.count++;
  });
  const currentGroup = slice[0]?.group;
  const components = [
    row(new StringSelectMenuBuilder().setCustomId('devhelp:select').setPlaceholder('Jump to a section')
      .addOptions(groups.map((g) => ({
        // value must be UNIQUE per option (Discord rejects duplicates):
        // several groups share a page, so encode the page AND a slug of
        // the group — e.g. Data → "1:data", Icons → "3:icons"
        label: g.label, value: `${g.page}:${g.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        description: `${plural(g.count, 'command')} · page ${g.page + 1}`.slice(0, 100),
        default: g.label === currentGroup,
      })))),
    // row 2: paging + refresh / delete, Ofrenda-style
    row(
      btn('devhelp:prev', null, '◀️', { disabled: page === 0 }),
      btn('devhelp:noop', `${page + 1}/${pages}`, null, { disabled: true }),
      btn('devhelp:next', null, '▶️', { disabled: page >= pages - 1 }),
      btn('devhelp:refresh', 'Refresh', '🔄'),
      btn('devhelp:delete', 'Delete', '🗑️', { style: ButtonStyle.Danger }),
    ),
  ];
  return { embed, components, pages, total, page };
}

/** interactive paginated dev help — works for slash (`/dev help`) and
 *  prefix (`n!dev help`) alike, same collector pattern as openMenu */
async function openDevHelp(i, client) {
  let page = 0;
  let pages = 1;
  const first = renderDevHelp(client, page);
  page = first.page; pages = first.pages;
  await i.reply({ embeds: [first.embed], components: first.components });
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 180_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) {
      return x.reply({ embeds: [embeds.warn('open your own with `/dev help`~')], flags: EPH });
    }
    const id = x.customId;
    if (id === 'devhelp:select') page = Math.max(0, Math.min(parseInt(String(x.values[0]).split(':')[0], 10) || 0, pages - 1)); // value is "<page>:<group-slug>"
    else if (id === 'devhelp:prev') page--;
    else if (id === 'devhelp:next') page++;
    else if (id === 'devhelp:refresh') { /* re-render the current page */ }
    else if (id === 'devhelp:delete') {
      collector.stop();
      await x.deferUpdate().catch(() => {});
      await x.message.delete().catch(() => {});
      return;
    } else return;
    const next = renderDevHelp(client, page);
    page = next.page; pages = next.pages;
    await x.update({ embeds: [next.embed], components: next.components });
  });

  collector.on('end', () => {
    const done = renderDevHelp(client, page);
    for (const r of done.components) for (const c of r.components) c.setDisabled(true);
    i.editReply({ embeds: [done.embed], components: done.components }).catch(() => {});
  });
}

// ---------- generic paginated command help ----------
// Same clean format as dev help, for the first-batch commands: bare
// `n!roles` / `n!antinuke` (and `… help`) used to fall through to the
// generic "pick a subcommand" error + a huge usage code block. Now each
// command gets a real `help` subcommand and this paginated page instead.
// Groups are leaf paths ("panel create", "ignore add"); entries are read
// from the slash definitions, so the page stays in sync.
const CMD_HELP = {
  antinuke: {
    title: 'Antinuke', iconKey: 'staff.automod', icon: '🛡️',
    intro: 'Guard the server against nukes — mass bans, kicks, deletes and more.',
    groups: [['Setup', ['status', 'toggle', 'punish']], ['Protection', ['module']], ['Whitelist', ['whitelist']], ['Permission watch', ['permwatch status', 'permwatch toggle', 'permwatch set']]],
  },
  roles: {
    title: 'Role menus', iconKey: 'cmd.roles', icon: '🎭',
    intro: 'Self-assign role menus — reactions, buttons or a dropdown.',
    groups: [['Reaction', ['reaction create', 'reaction add', 'reaction remove']], ['Button', ['button create', 'button add', 'button remove']], ['Dropdown', ['dropdown create', 'dropdown add', 'dropdown remove']], ['Manage', ['list', 'delete']]],
  },
  autoresponder: {
    title: 'Auto responders', iconKey: 'cmd.responder', icon: '💬',
    intro: 'Auto replies that fire when someone says a trigger word. Spite style: `autoresponder add Hi, Hello {user.mention}!` — add `--delete` to delete the trigger message so it doesn’t clog the channel. You can also attach an image or gif to the command and it’ll be the reply.',
    groups: [['Responders', ['add', 'edit', 'remove', 'list', 'reset', 'variables']]],
  },
  ticket: {
    title: 'Tickets', iconKey: 'staff.tickets', icon: '🎫',
    intro: 'Support tickets — panels, forms, claims and timers.',
    groups: [['Panels', ['panel create', 'panel list', 'panel post', 'panel delete']], ['Forms', ['form create', 'form list', 'form delete']], ['Blacklist', ['blacklist add', 'blacklist remove', 'blacklist list']], ['Staff profiles', ['staff profile', 'staff bio', 'staff list']], ['Settings', ['settings', 'timers']], ['Tickets', ['claim', 'unclaim', 'reopen', 'rename', 'move', 'moveto', 'reason', 'add', 'remove', 'close', 'delete', 'list', 'stats', 'export']]],
  },
  logs: {
    title: 'Event logs', iconKey: 'cmd.logs', icon: '📋',
    intro: 'Log server events to a channel or webhook.',
    groups: [['Setup', ['setup', 'list', 'test']], ['Events', ['enable', 'disable']], ['Ignore', ['ignore add', 'ignore remove', 'ignore list']]],
  },
  vclevels: {
    title: 'Voice levels', iconKey: 'cmd.vclevels', icon: '🎙️',
    intro: 'Manage voice levels — xp earned for time in voice.',
    groups: [['Voice levels', ['setxp', 'addxp', 'removexp', 'setlevel', 'toggle', 'channel']]],
  },
  counting: {
    title: 'Counting', iconKey: 'cmd.counting', icon: '🔢',
    intro: 'Counting channel game — count up together, don\'t break the run.',
    groups: [['Setup', ['setup', 'toggle', 'set', 'reset']], ['Play', ['stats', 'leaderboard']], ['Milestones', ['milestone add', 'milestone remove', 'milestone list']]],
  },
  sticky: {
    title: 'Sticky messages', iconKey: 'cmd.sticky', icon: '📌',
    intro: 'Keep a message pinned to the bottom of a channel.',
    groups: [['Sticky', ['add', 'embed', 'remove', 'list']]],
  },
  timer: {
    title: 'Timers', iconKey: 'cmd.timer', icon: '⏰',
    intro: 'Repeat a message in a channel on an interval.',
    groups: [['Timers', ['add', 'embed', 'remove', 'list']]],
  },
  bumpreminder: {
    title: 'Bump reminder', iconKey: 'cmd.bumpreminder', icon: '🔔',
    intro: 'Remind the server when it\'s time to bump again (DISBOARD).',
    groups: [['Bump reminder', ['config', 'toggle', 'status']]],
  },
  counter: {
    title: 'Live counters', iconKey: 'cmd.counter', icon: '📊',
    intro: 'Live counters in channel names, e.g. "Members: 123".',
    groups: [['Counters', ['add', 'remove', 'list', 'refresh']]],
  },
  achievements: {
    title: 'Achievements', iconKey: 'public.achievements', icon: '🏆',
    intro: 'Earn badges, finish quests and climb the leaderboard.',
    groups: [['Achievements', ['list', 'badges', 'quests', 'claim']], ['Progress', ['streak', 'milestones', 'leaderboard']]],
  },
  automod: {
    title: 'AutoMod', iconKey: 'staff.automod', icon: '🛡️',
    intro: 'Automatic moderation — spam, links, bad words and raid protection.',
    groups: [['AutoMod', ['status', 'toggle', 'spam', 'links', 'words', 'raid', 'exempt', 'log', 'test']], ['Filter points', ['points view', 'points clear']], ['Name filter', ['names add', 'names remove', 'names list', 'names toggle', 'namecleanup']]],
  },
  config: {
    title: 'Server setup', iconKey: 'staff.setup', icon: '⚙️',
    intro: 'Set up the server — welcome, goodbye, autorole, logs, levels and more.',
    groups: [['Welcome', ['welcome channel', 'welcome message', 'welcome embed', 'welcome card', 'welcome toggle', 'welcome test']], ['Goodbye', ['goodbye channel', 'goodbye message', 'goodbye embed', 'goodbye card', 'goodbye toggle', 'goodbye test']], ['Autorole', ['autorole add', 'autorole remove', 'autorole list']], ['Logs & levels', ['logs channel', 'levels toggle', 'levels channel', 'levels reward-add', 'levels reward-remove', 'levels reward-list']], ['More', ['repost toggle', 'trusted role', 'currency set', 'starboard channel', 'starboard threshold']]],
  },
  creator: {
    title: 'Creator tools', iconKey: 'public.creator', icon: '🎨',
    intro: 'Captions, bios, usernames, quotes and ideas for creators.',
    groups: [['Creator', ['caption', 'bio', 'username', 'quote', 'aesthetic', 'prompt', 'writing', 'idea', 'namegen']]],
  },
  customcommand: {
    title: 'Custom commands', iconKey: 'staff.customcmds', icon: '⌨️',
    intro: 'Make your own commands that reply with whatever you want.',
    groups: [['Custom commands', ['create', 'edit', 'delete', 'list']]],
  },
  settings: {
    title: 'Your settings', iconKey: 'public.customization', icon: '⚙️',
    intro: 'Your personal NOVI settings — theme, language and notifications.',
    groups: [['Settings', ['view', 'theme', 'language', 'notifications', 'privacy', 'reset']]],
  },
  shop: {
    title: 'Shop', iconKey: 'public.economy', icon: '🛍️',
    intro: 'Browse the shop, buy something cute, sell it back for half price.',
    groups: [['Shop', ['browse', 'buy', 'sell', 'inventory']], ['Staff', ['add', 'remove']]],
  },
  embed: {
    title: 'Embed builder', iconKey: 'staff.embeds', icon: '📝',
    intro: 'Build and send your own embeds, no code needed.',
    groups: [['Embeds', ['create', 'edit', 'send', 'update', 'list', 'delete', 'copy', 'script', 'code']]],
  },
  fmstats: {
    title: 'Last.fm stats', iconKey: 'public.music', icon: '🎵',
    intro: 'Your Last.fm stats — top artists, tracks and albums.',
    groups: [['Last.fm stats', ['artist', 'track', 'album', 'taste', 'weekly', 'monthly']]],
  },
  spotify: {
    title: 'Spotify remote', iconKey: 'public.music', icon: '🎵',
    intro: 'Control your own Spotify from Discord — play, queue, skip and more. Link with `n!spotify link`, authorize, then run `n!spotify link` again to collect it. Playback control needs Spotify Premium (Spotify\'s rule); search and now-playing work on free accounts too.',
    groups: [['Remote', ['remote']], ['Playback', ['play', 'queue', 'pause', 'skip', 'previous', 'like']], ['Account', ['now', 'link', 'disconnect', 'devices']]],
  },
  spotifycustom: {
    title: 'Spotify custom cards', iconKey: 'public.music', icon: '🎵',
    intro: 'Design your own Spotify now-playing card with a script, and give it its own command name. Your layout is yours alone — everyone who runs your card command sees their own card.',
    groups: [['Customise', ['set', 'preset', 'preview', 'reset', 'vars']], ['Card commands', ['bind', 'unbind', 'binds']], ['Panel', ['panel']]],
  },
  game: {
    title: 'Games', iconKey: 'public.entertainment', icon: '🎮',
    intro: 'Little games to play in the server.',
    groups: [['Games', ['wyr', 'hangman', 'numberguess']]],
  },
  giveaway: {
    title: 'Giveaways', iconKey: 'staff.giveaways', icon: '🎉',
    intro: 'Run giveaways — start one, end it, reroll a winner.',
    groups: [['Giveaways', ['start', 'end', 'reroll', 'list']]],
  },
  ai: {
    title: 'NOVI AI', iconKey: 'public.ai', icon: '🤖',
    intro: 'Ask NOVI AI to summarise, translate, explain or brainstorm.',
    groups: [['AI', ['summarise', 'translate', 'explain', 'rewrite', 'brainstorm', 'personality', 'clear', 'settings', 'server']]],
  },
  poll: {
    title: 'Polls', iconKey: 'public.community', icon: '📊',
    intro: 'Start a poll and see what the server thinks.',
    groups: [['Polls', ['create', 'end', 'results', 'config']]],
  },
  remind: {
    title: 'Reminders', iconKey: 'public.schedule', icon: '⏰',
    intro: 'Set reminders for yourself — NOVI will ping you when it\'s time.',
    groups: [['Reminders', ['add', 'list', 'delete', 'event']]],
  },
  birthday: {
    title: 'Birthdays', iconKey: 'public.schedule', icon: '🎂',
    intro: 'Track birthdays and celebrate them in the server.',
    groups: [['Birthdays', ['set', 'view', 'remove', 'list', 'channel']]],
  },
  countdown: {
    title: 'Countdowns', iconKey: 'public.schedule', icon: '⏳',
    intro: 'Countdowns to the moments that matter.',
    groups: [['Countdowns', ['create', 'list', 'delete']]],
  },
  timezone: {
    title: 'Timezone', iconKey: 'public.schedule', icon: '🌍',
    intro: 'Check the time anywhere, or set your own timezone.',
    groups: [['Timezone', ['set', 'view', 'now']]],
  },
  selfprefix: {
    title: 'Your prefix', iconKey: 'public.utilities', icon: '🔧',
    intro: 'Set your own personal prefix for NOVI\'s commands.',
    groups: [['Prefix', ['set', 'remove', 'view']]],
  },
  insights: {
    title: 'Server insights', iconKey: 'public.insights', icon: '📈',
    intro: 'See how the server is doing — members, activity and growth.',
    groups: [['Insights', ['server', 'members', 'roles', 'activity', 'growth', 'channels', 'engagement', 'dashboard', 'retention']]],
  },
  profile: {
    title: 'Profile', iconKey: 'public.social', icon: '👤',
    intro: 'Your profile — view it, write an about me, add friends.',
    groups: [['Profile', ['view', 'aboutme']], ['Friends', ['friend add', 'friend remove', 'friend list']]],
  },
  rep: {
    title: 'Reputation', iconKey: 'public.social', icon: '⭐',
    intro: 'Give rep to kind people and see who\'s loved most.',
    groups: [['Reputation', ['give', 'view', 'top']]],
  },
  confess: {
    title: 'Confessions', iconKey: 'public.social', icon: '🤫',
    intro: 'Send anonymous confessions to the confession channel.',
    groups: [['Confessions', ['send', 'setup', 'ban', 'unban', 'remove']]],
  },
  marry: {
    title: 'Marriage', iconKey: 'public.social', icon: '💍',
    intro: 'Propose, get married, or divorce — all in the server.',
    groups: [['Marriage', ['optin', 'propose', 'divorce', 'status']]],
  },
  suggest: {
    title: 'Suggestions', iconKey: 'staff.suggestions', icon: '💡',
    intro: 'Suggest ideas for the server and vote on them.',
    groups: [['Suggestions', ['new', 'status', 'list']]],
  },
  suggestion: {
    title: 'Suggestion setup', iconKey: 'staff.suggestions', icon: '💡',
    intro: 'Set up and manage the server\'s suggestion system.',
    groups: [['Suggestions', ['config', 'review', 'delete']]],
  },
  voicemaster: {
    title: 'VoiceMaster', iconKey: 'public.community', icon: '🔊',
    intro: 'Temporary voice channels that you control.',
    groups: [
      ['Room', ['setup', 'limit', 'lock', 'unlock', 'name', 'transfer']],
      ['Owner', ['claim', 'delete', 'music', 'kick']],
      ['Follow', ['follow', 'unfollow', 'following']],
      ['Random room', ['random set', 'random remove', 'random show']],
      ['Join role', ['joinrole set', 'joinrole remove', 'joinrole show']],
      ['Shield', ['shield add', 'shield remove', 'shield list', 'shield clear']],
      ['Name blacklist', ['blacklist add', 'blacklist remove', 'blacklist list', 'blacklist clear']],
      ['Categories', ['category overflow', 'category overflowremove', 'category private', 'category privateremove', 'category show']],
      ['Interface', ['interface set', 'interface show', 'interface post', 'interface reset']],
    ],
  },
  setup: {
    title: 'Server setup', iconKey: 'staff.setup', icon: '⚙️',
    intro: 'Turn NOVI\'s modules on or off for this server — changes apply instantly, no restart needed. Staff only. `n!setup safety` switches on the log channel, event logs, spam automod and analytics in one go, with antinuke behind a confirm button.',
    groups: [['Setup', ['panel', 'safety', 'toggle', 'help']]],
  },
  roleaudit: {
    title: 'Role audit', iconKey: 'staff.mod', icon: '🛡️',
    intro: 'Audit roles with moderation permissions — see who holds them, strip them off a member (remembered, so they can be restored), or copy / move roles between members. Managed, jail / mute / verification and higher roles are never copied, transferred or strip-restored, and administrator roles are never handed out by copying.',
    groups: [['Audit', ['audit']], ['Strip & restore', ['strip', 'restore']], ['Copy & move', ['copy', 'transfer']]],
  },
  highlight: {
    title: 'Highlights', iconKey: 'public.community', icon: '🔔',
    intro: 'Watch your own keywords — when someone else says one anywhere in this server, NOVI DMs you about it. Whole-word matching only, so `zpv` won’t fire on `zpvfakes`.',
    groups: [['Keywords', ['add', 'remove', 'list', 'reset']], ['Ignore', ['ignore add', 'ignore remove', 'ignore list']]],
  },
  channelcontrol: {
    title: 'Channel control', iconKey: 'staff.mod', icon: '💥',
    intro: 'Nuke a channel fresh, or set image-only and slash-only rules. Nuke is destructive — it asks first, and logs to the mod log.',
    groups: [['Image-only', ['imageonly add', 'imageonly remove', 'imageonly list']], ['Slash-only', ['slashonly add', 'slashonly remove', 'slashonly list']], ['Manage', ['status']]],
  },
  application: {
    title: 'Applications', iconKey: 'staff.tickets', icon: '📝',
    intro: 'Application forms — members apply from a panel dropdown, answering 5 questions per page (30 minutes total). Each submission is numbered per server and gets a review card with Approve / Deny buttons; approving grants the form\'s role(s) and DMs the applicant. Form names are one word in commands — use the form id (e.g. `f1`) after creating it.',
    groups: [['Forms', ['create', 'addquestion', 'removequestion', 'rename', 'setemoji', 'setdesc']], ['Roles & access', ['addrole', 'removerole', 'open', 'close', 'delete', 'list']], ['Panels', ['postpanel', 'panels', 'deletepanel']], ['Review', ['setreview', 'settings', 'addreviewer', 'removereviewer', 'review', 'submissions']]],
  },
  appeal: {
    title: 'Appeals', iconKey: 'staff.tickets', icon: '⚖️',
    intro: 'Appeal a punishment — a ban, timeout or warning — and staff will review it.',
    groups: [['Appeal', ['new']]],
  },
  appeals: {
    title: 'Appeal review', iconKey: 'staff.tickets', icon: '⚖️',
    intro: 'Staff review for punishment appeals — set the review channel, list appeals and decide them.',
    groups: [['Setup', ['config']], ['Review', ['list', 'view', 'file']]],
  },
  privacy: {
    title: 'Privacy', iconKey: 'public.customization', icon: '🔒',
    intro: 'See, pause or delete what NOVI stores about you — your data, your call. Everything here is about you only, and deletion really deletes it.',
    groups: [['Your data', ['view', 'optout']], ['Delete', ['delete']]],
  },
  streak: {
    title: 'Streaks', iconKey: 'public.community', icon: '🔥',
    intro: 'Daily chat streaks — chat every day to keep yours alive, earn milestone roles and climb the leaderboard. One restore token per month brings a lapsed streak back.',
    groups: [['Streaks', ['view', 'leaderboard', 'tokens', 'claim', 'restore']], ['Milestones', ['milestone add', 'milestone remove', 'milestone list']], ['Sticky', ['sticky set', 'sticky remove']]],
  },
  swearjar: {
    title: 'Swear Jar', iconKey: 'public.community', icon: '🫙',
    intro: 'The swear jar — every slip feeds the jar. Server and global leaderboards, profiles with top words, alerts and exemptions.',
    groups: [['Jar', ['profile', 'leaderboard', 'global', 'topwords']], ['Words', ['word add', 'word remove', 'word list']], ['Staff', ['toggle', 'alert', 'reset', 'exempt add', 'exempt remove', 'exempt list']]],
  },
  partner: {
    title: 'Partner', iconKey: 'public.community', icon: '🤝',
    intro: 'Partnership tracking — partner servers and the managers who run them, earning XP and levels.',
    groups: [['Partners', ['list', 'profile', 'leaderboard']], ['Manage', ['add', 'remove']], ['Managers', ['addxp', 'removexp', 'setlevel', 'setservers']]],
  },
  autopfp: {
    title: 'AutoPFP', iconKey: 'staff.setup', icon: '📌',
    intro: 'Auto-post pictures from a Pinterest profile or board into a channel on a timer. Keyless — no Pinterest key needed. Keyword search isn’t available without a key, so profiles and boards only.',
    groups: [['AutoPFP', ['add', 'remove', 'list', 'test', 'toggle']]],
  },
  autothread: {
    title: 'Autothread', iconKey: 'staff.setup', icon: '🧵',
    intro: 'Auto-create a discussion thread on every new message or media post in a channel.',
    groups: [['Autothread', ['add', 'remove', 'list', 'toggle']]],
  },
  autopurge: {
    title: 'Autopurge', iconKey: 'staff.setup', icon: '🧹',
    intro: 'Recurring scheduled batch-delete for a channel — clean it on a timer, optionally keeping recent messages. Pinned messages are always kept.',
    groups: [['Autopurge', ['add', 'remove', 'list', 'toggle', 'run']]],
  },
  feeds: {
    title: 'Creator feeds', iconKey: 'public.social', icon: '📡',
    intro: 'Track creators and get pinged when they post — YouTube uploads, TikTok videos, Kick going live, new subreddit posts, SoundCloud tracks and Pinterest pins. Feeds are checked every 10 minutes; only new posts are announced.',
    groups: [['Feeds', ['add', 'remove', 'list']], ['Ping', ['message', 'role']], ['Manage', ['check', 'status']]],
  },
  reposter: {
    title: 'Link reposter', iconKey: 'public.social', icon: '🔁',
    intro: 'When someone drops a TikTok, X, Instagram or YouTube link, I repost it as a card with the video, caption and a watch link. Off by default.',
    groups: [['Reposter', ['toggle', 'delete', 'suppress', 'embed', 'status']]],
  },
  fakeperms: {
    title: 'Fake permissions', iconKey: 'staff.automod', icon: '🎭',
    intro: 'Grant NOVI commands to roles or members without giving them the real Discord permissions.',
    groups: [['Grants', ['grant', 'revoke', 'list']], ['Check', ['status', 'effective']]],
  },
  honeypot: {
    title: 'Honeypot', iconKey: 'staff.automod', icon: '🍯',
    intro: 'A trap channel — the first person to post in it gets punished automatically. Never announce that it is a trap.',
    groups: [['Trap', ['setup', 'toggle', 'punish']], ['Safety', ['exempt']], ['History', ['status', 'hits', 'clear']]],
  },
  joingate: {
    title: 'Join gate', iconKey: 'staff.automod', icon: '🚪',
    intro: 'Verification queue for new members — they answer your questions, staff accept or deny them.',
    groups: [['Setup', ['status', 'toggle', 'channel', 'role', 'questions']], ['Applicants', ['apply', 'list', 'view']], ['Review', ['accept', 'deny', 'remove', 'acceptall', 'denyall']]],
  },
  roleguard: {
    title: 'Role guard', iconKey: 'staff.automod', icon: '🛡️',
    intro: 'Only authorised members may hand out sensitive roles — plus caps on how many members can hold a role.',
    groups: [['Setup', ['status', 'toggle', 'punish']], ['Guard', ['sensitive', 'authorize', 'blacklist']], ['Caps', ['cap set', 'cap remove', 'cap list']]],
  },
  crypto: {
    title: 'Crypto', iconKey: 'public.utilities', icon: '🪙',
    intro: 'Crypto prices, charts, wallets and price alerts — free data from CoinGecko and BlockCypher. Alerts and 10%+ move subscriptions DM you, so keep your DMs open.',
    groups: [['Prices', ['price', 'convert', 'top', 'chart']], ['Wallet', ['fees', 'wallet', 'txs']], ['Alerts', ['alert add', 'alert list', 'alert remove', 'subscribe', 'unsubscribe', 'subscriptions']]],
  },
  search: {
    title: 'Search', iconKey: 'public.utilities', icon: '🔍',
    intro: 'Search the web, ask a question, or look a topic up on Wikipedia. Answers use NOVI AI when it is set up, otherwise Wikipedia and the web.',
    groups: [['Search', ['web', 'ask', 'wiki']]],
  },
  coderunner: {
    title: 'Code runner', iconKey: 'public.entertainment', icon: '💻',
    intro: 'Run code in many languages, right from Discord. Runs are sandboxed, capped at 5 seconds, and never paste tokens or keys into code.',
    groups: [['Code runner', ['run', 'languages']]],
  },
  bank: {
    title: 'Bank', iconKey: 'public.economy', icon: '🏦',
    intro: 'Your bank — upgrade its capacity or padlock your wallet against robbers.',
    groups: [['Bank', ['info', 'upgrade', 'padlock']]],
  },
  econadmin: {
    title: 'Economy admin', iconKey: 'public.economy', icon: '📊',
    intro: 'Economy stats, the on/off switch, and resetting a member\'s money. Staff only.',
    groups: [['Admin', ['stats', 'toggle', 'reset']]],
  },
  script: {
    title: 'Embed scripts', iconKey: 'staff.embeds', icon: '📝',
    intro: 'Build embeds & cards from {blocks} — containers, galleries, selects, spoilers and {if:} conditions. Save one with `n!script save welcome {container}{text: hi {user}!}`, then send it, page through it as a sequence, or schedule it.',
    groups: [['Scripts', ['save', 'show', 'send', 'delete', 'syntax', 'variables']], ['Sequences', ['sequence create', 'sequence add', 'sequence list', 'sequence send', 'sequence remove']], ['Schedules', ['schedule add', 'schedule list', 'schedule remove']]],
  },
  analytics: {
    title: 'Server analytics', iconKey: 'public.insights', icon: '📊',
    intro: 'Rendered charts for messages, reactions, voice and joins — server-wide or per member.',
    groups: [['Analytics', ['chart', 'enable', 'disable', 'backfill']]],
  },
  jail: {
    title: 'Jail', iconKey: 'staff.automod', icon: '🔒',
    intro: 'Strip a member’s roles and jail them — unjail restores the roles they had. Run `n!jail setup` first (it can make the Jailed role for you).',
    groups: [['Jail', ['add', 'remove']], ['Setup', ['setup', 'status', 'list']]],
  },
  hardban: {
    title: 'Hardban', iconKey: 'staff.automod', icon: '🔨',
    intro: 'Ban someone onto the hard-ban list — a normal unban won’t lift it. Take them off the list first, then unban.',
    groups: [['Hard-ban', ['add', 'remove', 'list']]],
  },
  warntiers: {
    title: 'Warn tiers', iconKey: 'staff.automod', icon: '⚠',
    intro: 'Punishments that fire automatically when a member reaches a warn count — e.g. `n!warntiers add 3 timeout 1h`.',
    groups: [['Tiers', ['add', 'remove', 'list']]],
  },
  immune: {
    title: 'Punishment immunity', iconKey: 'staff.automod', icon: '🛡️',
    intro: 'Members and roles exempt from punishments — bans, kicks, timeouts, warns, jail, mutes and votes all respect it. The server owner is always immune.',
    groups: [['Immunity', ['add', 'remove', 'list']]],
  },
  case: {
    title: 'Cases', iconKey: 'cmd.logs', icon: '📋',
    intro: 'Numbered moderation cases — every action gets a case number, and you can attach up to 5 proof links (or an image) to any case.',
    groups: [['Cases', ['view']], ['Proof', ['proof add', 'proof remove', 'proof list']]],
  },
  forcenick: {
    title: 'Forced nicknames', iconKey: 'staff.automod', icon: '🏷️',
    intro: 'Force a member’s nickname — if they change it, NOVI puts it back, and it’s re-applied if they rejoin.',
    groups: [['Forcenick', ['set', 'remove', 'list']]],
  },
  voiceguard: {
    title: 'VoiceGuard', iconKey: 'staff.automod', icon: '🎙️',
    intro: 'Revert voice mutes and deafens made by people who shouldn’t — anyone without Moderate Members who isn’t whitelisted. Off by default; turn it on with `n!voiceguard toggle on`.',
    groups: [['VoiceGuard', ['status', 'toggle', 'whitelist']]],
  },
  autonuke: {
    title: 'Autonuke', iconKey: 'staff.automod', icon: '🧹',
    intro: 'Schedule a channel to be cleaned out on a timer — e.g. `n!autonuke add #spam 1d`. Jobs survive restarts.',
    groups: [['Autonuke', ['add', 'remove', 'list', 'toggle']]],
  },
  purge: {
    title: 'Purge', iconKey: 'staff.automod', icon: '🧹',
    intro: 'Bulk delete recent messages — `n!purge 20` still works, or pick a filter like `n!purge links 20`. Messages older than 14 days can’t be bulk deleted.',
    groups: [['Purge', ['all', 'bots', 'humans', 'links', 'images', 'files']], ['More filters', ['embeds', 'emoji', 'stickers', 'mentions', 'role', 'contains']], ['Text & range', ['startswith', 'endswith', 'before', 'after', 'between', 'upto']], ['Other', ['activity', 'reactions', 'webhooks', 'self']]],
  },
};

/** flat leaf entries in group order: [{ group, path, desc }] */
function cmdHelpEntries(client, key) {
  const cfg = CMD_HELP[key];
  const cmd = client.commands.get(key);
  const subs = new Map();
  for (const o of cmd?.json.options ?? []) {
    if (o.type === 1) subs.set(o.name, cap(String(o.description ?? '').slice(0, 90)));
    else if (o.type === 2) {
      for (const s of o.options ?? []) subs.set(`${o.name} ${s.name}`, cap(String(s.description ?? '').slice(0, 90)));
    }
  }
  const entries = [];
  for (const [group, paths] of cfg.groups) {
    for (const p of paths) if (subs.has(p)) entries.push({ group, path: p, desc: subs.get(p) });
  }
  const known = new Set(cfg.groups.flatMap(([, paths]) => paths));
  for (const [p, desc] of subs) {
    if (p === 'help' || known.has(p)) continue; // the help subcommand itself isn't listed
    entries.push({ group: 'More', path: p, desc });
  }
  return { entries, total: entries.length };
}

/** paginated command help page — classic embed + action rows below it.
 *  @returns {{ embed, components, pages, total, page }} */
function renderCmdHelp(client, key, page = 0) {
  const cfg = CMD_HELP[key];
  const { entries, total } = cmdHelpEntries(client, key);
  const pages = Math.max(1, Math.ceil(entries.length / PER_PAGE));
  page = Math.max(0, Math.min(page, pages - 1));
  const slice = entries.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE);

  const lines = [cfg.intro, ''];
  let lastGroup = null;
  for (const e of slice) {
    if (e.group !== lastGroup) { lines.push(`**${e.group}**`); lastGroup = e.group; }
    lines.push(`\`/${key} ${e.path}\` or \`${prefix}${key} ${e.path}\`\n-# ${e.desc}`);
  }
  lines.push('');
  if (pages > 1) lines.push(`-# Page ${page + 1} of ${pages}`);
  if (page === pages - 1) lines.push(`-# Use \`${prefix}${key} help\` any time to see this page ・ \`${prefix}${key} <subcommand>\` to run one`);

  const icon = icons.tag(cfg.iconKey, cfg.icon);
  const embed = new EmbedBuilder().setColor(colors.main).setFooter({ text: footer })
    .setTitle(`${icon} ${cfg.title} · ${total} subcommands`)
    .setDescription(lines.join('\n').trimEnd());

  // groups, each with the page its first command is on
  const groups = [];
  entries.forEach((e, idx) => {
    let g = groups.find((x) => x.label === e.group);
    if (!g) { g = { label: e.group, page: Math.floor(idx / PER_PAGE), count: 0 }; groups.push(g); }
    g.count++;
  });

  const components = [];
  // row 1: jump to a section — only when there's more than one page to jump between
  if (pages > 1) {
    const currentGroup = slice[0]?.group;
    components.push(row(new StringSelectMenuBuilder().setCustomId(`cmdhelp:${key}:select`).setPlaceholder('Jump to a section')
      .addOptions(groups.map((g) => ({
        // value must be UNIQUE per option (Discord rejects duplicates):
        // several groups share a page, so encode the page AND a slug of
        // the group — e.g. Data → "1:data" (see the E-AF7CE1 bug)
        label: g.label, value: `${g.page}:${g.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        description: `${plural(g.count, 'command')} · page ${g.page + 1}`.slice(0, 100),
        default: g.label === currentGroup,
      })))));
  }
  // paging row (only when there's more than one page) + refresh / delete
  if (pages > 1) {
    components.push(row(
      btn(`cmdhelp:${key}:prev`, null, '◀️', { disabled: page === 0 }),
      btn(`cmdhelp:${key}:noop`, `${page + 1}/${pages}`, null, { disabled: true }),
      btn(`cmdhelp:${key}:next`, null, '▶️', { disabled: page >= pages - 1 }),
      btn(`cmdhelp:${key}:refresh`, 'Refresh', '🔄'),
      btn(`cmdhelp:${key}:delete`, 'Delete', '🗑️', { style: ButtonStyle.Danger }),
    ));
  } else {
    components.push(row(
      btn(`cmdhelp:${key}:refresh`, 'Refresh', '🔄'),
      btn(`cmdhelp:${key}:delete`, 'Delete', '🗑️', { style: ButtonStyle.Danger }),
    ));
  }
  return { embed, components, pages, total, page };
}

/** interactive paginated command help — works for slash and prefix alike,
 *  same collector pattern as openDevHelp */
async function openCmdHelp(i, client, key) {
  let page = 0;
  let pages = 1;
  const first = renderCmdHelp(client, key, page);
  page = first.page; pages = first.pages;
  await i.reply({ embeds: [first.embed], components: first.components });
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 180_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) {
      return x.reply({ embeds: [embeds.warn(`open your own with \`/${key} help\`~`)], flags: EPH });
    }
    const id = x.customId;
    if (id === `cmdhelp:${key}:select`) page = Math.max(0, Math.min(parseInt(String(x.values[0]).split(':')[0], 10) || 0, pages - 1)); // value is "<page>:<group-slug>"
    else if (id === `cmdhelp:${key}:prev`) page--;
    else if (id === `cmdhelp:${key}:next`) page++;
    else if (id === `cmdhelp:${key}:refresh`) { /* re-render the current page */ }
    else if (id === `cmdhelp:${key}:delete`) {
      collector.stop();
      await x.deferUpdate().catch(() => {});
      await x.message.delete().catch(() => {});
      return;
    } else return;
    const next = renderCmdHelp(client, key, page);
    page = next.page; pages = next.pages;
    await x.update({ embeds: [next.embed], components: next.components });
  });

  collector.on('end', () => {
    const done = renderCmdHelp(client, key, page);
    for (const r of done.components) for (const c of r.components) c.setDisabled(true);
    i.editReply({ embeds: [done.embed], components: done.components }).catch(() => {});
  });
}

// ---------- variables list ----------
// The full {variable} catalogue (lib/vars.js), rendered clean like the help
// menus: one variable per line, description + example in small `-#` text
// underneath, grouped with headings, 6 per page. `filter` is a group id
// ('user', 'server', …) or null for every group.
const GROUP_LABEL = new Map(VARIABLE_GROUPS.map((g) => [g.id, g]));
/** @returns {{ embed, components, pages, total, page }} */
function renderVariables(client, page = 0, filter = null) {
  const entries = VARIABLES.filter((v) => !filter || v.group === filter);
  const pages = Math.max(1, Math.ceil(entries.length / PER_PAGE));
  page = Math.max(0, Math.min(page, pages - 1));
  const slice = entries.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE);

  const lines = [];
  if (filter) {
    const g = GROUP_LABEL.get(filter);
    lines.push(`${g?.blurb ?? ''} — ${plural(entries.length, 'variable')} in this group.`, '');
  } else {
    lines.push('Use these in embeds, scripts, autoresponders, welcome messages and custom commands.', '');
  }
  let lastGroup = null;
  for (const e of slice) {
    if (e.group !== lastGroup) { lines.push(`**${GROUP_LABEL.get(e.group)?.label ?? e.group}**`); lastGroup = e.group; }
    lines.push(`\`${e.name}\`\n-# ${e.desc} · e.g. ${e.sample}${e.ctx ? ` ・ ${e.ctx}` : ''}`);
  }
  lines.push('');
  if (pages > 1) lines.push(`-# Page ${page + 1} of ${pages}`);
  lines.push(filter
    ? `-# Use \`${prefix}variables\` to see every group`
    : `-# Use \`${prefix}variables <group>\` to see one group, e.g. \`${prefix}variables user\``);

  const icon = icons.tag('cmd.variables', '🔣');
  const title = filter
    ? `${icon} Variables · ${GROUP_LABEL.get(filter)?.label ?? filter} · ${plural(entries.length, 'variable')}`
    : `${icon} Variables · ${plural(VARIABLES.length, 'variable')}`;
  const embed = new EmbedBuilder().setColor(colors.main).setFooter({ text: footer })
    .setTitle(title)
    .setDescription(lines.join('\n').trimEnd());

  // groups, each with the page its first variable is on
  const groups = [];
  entries.forEach((e, idx) => {
    let g = groups.find((x) => x.label === (GROUP_LABEL.get(e.group)?.label ?? e.group));
    if (!g) { g = { label: GROUP_LABEL.get(e.group)?.label ?? e.group, id: e.group, page: Math.floor(idx / PER_PAGE), count: 0 }; groups.push(g); }
    g.count++;
  });

  const components = [];
  // row 1: jump to a group — only when there's more than one group in view
  if (groups.length > 1) {
    const currentGroup = slice[0]?.group;
    components.push(row(new StringSelectMenuBuilder().setCustomId('variables:select').setPlaceholder('Jump to a group')
      .addOptions(groups.map((g) => ({
        // value must be UNIQUE per option (Discord rejects duplicates):
        // several groups share a page, so encode the page AND a slug of
        // the group — e.g. Date & Time → "3:date-time" (see the E-AF7CE1 bug)
        label: g.label, value: `${g.page}:${g.id}`,
        description: `${plural(g.count, 'variable')} · page ${g.page + 1}`.slice(0, 100),
        default: g.id === currentGroup,
      })))));
  }
  // paging row (only when there's more than one page) + refresh / delete
  if (pages > 1) {
    components.push(row(
      btn('variables:prev', null, '◀️', { disabled: page === 0 }),
      btn('variables:noop', `${page + 1}/${pages}`, null, { disabled: true }),
      btn('variables:next', null, '▶️', { disabled: page >= pages - 1 }),
      btn('variables:refresh', 'Refresh', '🔄'),
      btn('variables:delete', 'Delete', '🗑️', { style: ButtonStyle.Danger }),
    ));
  } else {
    components.push(row(
      btn('variables:refresh', 'Refresh', '🔄'),
      btn('variables:delete', 'Delete', '🗑️', { style: ButtonStyle.Danger }),
    ));
  }
  return { embed, components, pages, total: entries.length, page };
}

/** interactive paginated variables list — same collector pattern as openDevHelp */
async function openVariables(i, client, filter = null, startPage = 0) {
  let page = startPage;
  let pages = 1;
  const first = renderVariables(client, page, filter);
  page = first.page; pages = first.pages;
  await i.reply({ embeds: [first.embed], components: first.components });
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 180_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) {
      return x.reply({ embeds: [embeds.warn(`open your own with \`${prefix}variables\`~`)], flags: EPH });
    }
    const id = x.customId;
    if (id === 'variables:select') page = Math.max(0, Math.min(parseInt(String(x.values[0]).split(':')[0], 10) || 0, pages - 1)); // value is "<page>:<group-id>"
    else if (id === 'variables:prev') page--;
    else if (id === 'variables:next') page++;
    else if (id === 'variables:refresh') { /* re-render the current page */ }
    else if (id === 'variables:delete') {
      collector.stop();
      await x.deferUpdate().catch(() => {});
      await x.message.delete().catch(() => {});
      return;
    } else return;
    const next = renderVariables(client, page, filter);
    page = next.page; pages = next.pages;
    await x.update({ embeds: [next.embed], components: next.components });
  });

  collector.on('end', () => {
    const done = renderVariables(client, page, filter);
    for (const r of done.components) for (const c of r.components) c.setDisabled(true);
    i.editReply({ embeds: [done.embed], components: done.components }).catch(() => {});
  });
}

// ---------- rendering (classic: plain embed + action rows below it) ----------
/** @returns {{ embed: EmbedBuilder, components: ActionRowBuilder[] }} */
function render(client, i, st, disabled = false) {
  const menu = menus[st.scope];
  const secs = sectionsFor(client, i, st.scope);
  const current = secs.find(([id]) => id === st.section);
  if (!current) { st.section = 'home'; st.page = 0; }

  const embed = new EmbedBuilder().setColor(colors[menu.color]).setFooter({ text: footer });
  // home count: public commands + staff commands this person can use; dev commands stay out.
  const total = secs.reduce((a, [, list]) => a + list.length, 0)
    + (st.scope === 'public' && scopeOpen('staff', i)
      ? sectionsFor(client, i, 'staff').reduce((a, [, list]) => a + list.length, 0)
      : 0);

  if (!current) {
    // ----- home: SHORT. title + intro, one stats line, browse hint.
    // No category list here — categories live ONLY in the select menu below,
    // so the whole home fits on one phone screen.
    embed
      .setTitle(menu.title)
      .setDescription(
        [
          menu.intro[0],
          '',
          `\`Prefix ${prefix}\`  \`Commands ${total}\`  \`Categories ${secs.length}\``,
          '',
          '**Browse By Category**',
          `Use \`${prefix}help <command>\` For Details On Any Command`,
          '',
          `-# ${prefix}help ・ /help ・ @Novi Help`,
        ].join('\n'),
      );
  } else {
    // ----- one category: one-line title + blurb, then one line per command, paginated -----
    const [id, list] = current;
    const [emoji, label, blurb] = meta(id);
    // title icon is the same Lucide icon as the dropdown (custom emoji when synced, unicode fallback otherwise)
    const icon = sectionIcon(st.scope, id, emoji);
    const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
    st.page = Math.max(0, Math.min(st.page, pages - 1));
    const slice = list.slice(st.page * PER_PAGE, st.page * PER_PAGE + PER_PAGE);
    embed
      .setTitle(`${icon} ${label} · ${plural(list.length, 'command')}`)
      .setDescription(
        [
          blurb,
          '',
          slice.map(groupBlock).join('\n'),
          '',
          `-# Page ${st.page + 1} of ${pages}`,
        ].join('\n'),
      );
  }

  // ----- components, OUTSIDE the embed -----
  const components = [];

  // row 1: one dropdown: sections + hops to the other menus (only the ones you may open)
  const options = secs.map(([id, list]) => {
    const [emoji, label, blurb] = meta(id);
    return { label, value: id, emoji: icons.emoji(SECTION_ICON_KEY[`${st.scope}.${id}`] ?? `${st.scope}.${id}`, emoji), description: `${blurb} · ${list.length}`.slice(0, 100), default: st.section === id };
  });
  const hops = [
    ['public', '✨', 'help menu', 'back to the main menu'],
    ['staff', '🛡️', 'staff menu', 'moderation & server tools'],
    ['dev', '🧪', 'dev menu', 'bot internals & diagnostics'],
  ].filter(([scope]) => scope !== st.scope && scopeOpen(scope, i));
  for (const [scope, emoji, label, description] of hops) options.push({ label, value: `scope:${scope}`, emoji: icons.emoji(`hop.${scope}`, emoji), description });

  if (options.length) {
    components.push(row(new StringSelectMenuBuilder().setCustomId('menu:select').setPlaceholder(menu.placeholder).addOptions(options)));
  }

  // row 2: paging + home + search (home: just home + search, refresh/delete join this row)
  if (!current) {
    components.push(row(
      btn('menu:home', 'Home', null, { disabled: true }),
      btn('menu:search', 'Search'),
      btn('menu:refresh', 'Refresh', '🔄'),
      btn('menu:delete', 'Delete', '🗑️', { style: ButtonStyle.Danger }),
    ));
  } else {
    const pages = Math.max(1, Math.ceil(current[1].length / PER_PAGE));
    components.push(row(
      btn('menu:prev', null, '◀️', { disabled: st.page === 0 }),
      btn('menu:noop', `${st.page + 1}/${pages}`, null, { disabled: true }),
      btn('menu:next', null, '▶️', { disabled: st.page >= pages - 1 }),
      btn('menu:home', 'Home'),
      btn('menu:search', 'Search'),
    ));
    // row 3: refresh / delete on their own row, Ofrenda-style
    components.push(row(
      btn('menu:refresh', 'Refresh', '🔄'),
      btn('menu:delete', 'Delete', '🗑️', { style: ButtonStyle.Danger }),
    ));
  }

  if (disabled) {
    for (const r of components) for (const x of r.components) x.setDisabled(true);
  }
  return { embed, components };
}

/** single-command detail page — classic embed, no components */
function renderDetail(cmd) {
  const sectionId = cmd.category === 'developer' || cmd.category === 'staff'
    ? (cmd.section ?? cmd.category)
    : (publicCategoryMap[cmd.category] ?? cmd.category);
  const [emoji, label] = meta(sectionId);
  const req = access.requiredBits(cmd);
  const lines = [`**Section** ・ ${label}`, `**Slash** ・ \`/${cmd.data.name}\``];
  if (cmd.aliases.length) lines.push(`**Aliases** ・ ${cmd.aliases.map((a) => `\`${prefix}${a}\``).join(' ')}`);
  if (req != null) lines.push(`**Requires** ・ ${access.permNames(req).join(' + ')}`);

  return new EmbedBuilder().setColor(colors.main).setFooter({ text: footer })
    .setTitle(cmd.data.name)
    .setDescription(
      [
        cap(cmd.json.description),
        '',
        '**Usage**',
        '```',
        usageLines(cmd.json).join('\n'),
        '```',
        '',
        lines.join('\n'),
      ].join('\n'),
    );
}

/** search results — classic embed, no components (sent as an ephemeral reply) */
function renderSearch(client, i, scope, query) {
  const q = query.toLowerCase().trim();
  const guildId = i.guildId ?? i.guild?.id;
  const hits = [...client.commands.values()]
    .filter((c) => inScope(c, scope) && access.canUse(c, i.member, i.user))
    .filter((c) => {
      if (!guildId) return true;
      const key = modules.moduleForCommand(c.data.name);
      return !key || modules.isModuleOn(guildId, key);
    })
    .filter((c) => [c.data.name, c.json.description, ...c.aliases, ...(c.json.options ?? []).filter((o) => o.type <= 2).map((o) => o.name)].some((s) => s.toLowerCase().includes(q)))
    .slice(0, 8);
  return new EmbedBuilder().setColor(colors[menus[scope].color]).setFooter({ text: footer })
    .setTitle(`Search results for “${query.slice(0, 40)}”`)
    .setDescription(hits.length ? hits.map(groupBlock).join('\n') : 'Nothing found — try a shorter word.');
}

// ---------- the interactive menu ----------
async function openMenu(i, client, scope = 'public', section = 'home') {
  const st = { scope, section, page: 0 };
  const first = render(client, i, st);
  await i.reply({ embeds: [first.embed], components: first.components });
  const msg = await i.fetchReply();
  const collector = msg.createMessageComponentCollector({ time: 180_000 });

  collector.on('collect', async (x) => {
    if (x.user.id !== i.user.id) {
      return x.reply({ embeds: [embeds.warn(`open your own with \`/${st.scope === 'public' ? 'help' : st.scope === 'staff' ? 'staff-menu' : 'dev-menu'}\`~`)], flags: EPH });
    }
    const id = x.customId;

    if (id === 'menu:select') {
      const v = x.values[0];
      if (v.startsWith('scope:')) {
        const target = v.slice(6);
        if (!menus[target] || !scopeOpen(target, i)) return x.reply({ embeds: [embeds.error("you can't open that menu.")], flags: EPH });
        st.scope = target; st.section = 'home'; st.page = 0;
      } else { st.section = v; st.page = 0; }
    }
    else if (id === 'menu:home') { st.section = 'home'; st.page = 0; }
    else if (id === 'menu:prev') st.page--;
    else if (id === 'menu:next') st.page++;
    else if (id === 'menu:refresh') { /* re-render the current view */ }
    else if (id === 'menu:delete') {
      collector.stop();
      await x.deferUpdate().catch(() => {});
      await x.message.delete().catch(() => {});
      return;
    }
    else if (id.startsWith('menu:scope:')) {
      const target = id.slice('menu:scope:'.length);
      if (!menus[target] || !scopeOpen(target, i)) return x.reply({ embeds: [embeds.error("you can't open that menu.")], flags: EPH });
      st.scope = target; st.section = 'home'; st.page = 0;
    } else if (id === 'menu:search') {
      const modal = new ModalBuilder().setCustomId(`menu:modal:${x.id}`).setTitle('search commands').addComponents(
        row(new TextInputBuilder().setCustomId('q').setLabel('what are you looking for?').setPlaceholder('ban, balance, giveaway…')
          .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(40)),
      );
      await x.showModal(modal);
      const sub = await x.awaitModalSubmit({ time: 60_000, filter: (m) => m.customId === `menu:modal:${x.id}` && m.user.id === x.user.id }).catch(() => null);
      if (!sub) return;
      return sub.reply({ embeds: [renderSearch(client, i, st.scope, sub.fields.getTextInputValue('q'))], flags: EPH });
    }

    const next = render(client, i, st);
    await x.update({ embeds: [next.embed], components: next.components });
  });

  collector.on('end', () => {
    const done = render(client, i, st, true);
    i.editReply({ embeds: [done.embed], components: done.components }).catch(() => {});
  });
}

module.exports = { openMenu, renderDetail, render, renderSearch, renderDevHelp, openDevHelp, renderCmdHelp, openCmdHelp, CMD_HELP, renderVariables, openVariables };
