const { MessageFlags } = require('discord.js');
const embeds = require('./embeds');
const access = require('./access');
const errors = require('./errors');
const { MessageContext, parseCommand, takeWord } = require('./ctx');
const { prefix, colors } = require('./theme');
const db = require('./db');
const als = require('./ctxstore');
const cooldowns = require('./cooldowns');
const hooks = require('./hooks');
const core = require('./core');
const modules = require('./modules');
const sec = require('./security');

/** Fake-perm override (Batch 2): a grant clears an access denial — but
 *  NEVER for dev-only commands, blocked-grant commands (help/setup/dev…),
 *  blacklisted users, or disabled commands. Module-off gating below still
 *  applies afterwards, so a grant can never bypass a switched-off module. */
function fakePermClears(cmd, guildId, member, user) {
  if (cmd.category === 'developer') return false;
  if (sec.BLOCKED_GRANTS.has(cmd.data.name)) return false;
  if (db.global().blacklist.includes(user.id)) return false;
  if (db.global().disabled.includes(cmd.data.name)) return false;
  return sec.hasFakePerm(guildId, member, cmd.data.name);
}

/** module-off reply: short, clean, points at n!setup */
const moduleOffEmbed = (key) => {
  const label = modules.moduleByKey(key)?.label ?? key;
  return embeds.warn(`the **${label}** module is turned off in this server — a staff member can turn it on with \`${prefix}setup\``);
};

const eph = MessageFlags.Ephemeral;

/** run a command from ANY entry point (slash, n!prefix, @mention) with gating + error handling */
async function runCommand(client, cmd, ctx, source, opts = {}) {
  let denial = access.check(cmd, ctx.member, ctx.user);
  if (denial && fakePermClears(cmd, ctx.guildId, ctx.member, ctx.user)) denial = null;
  if (denial) {
    if (denial.silent && source === 'prefix') return;
    return ctx.reply({ embeds: [embeds.error(denial.message)], flags: eph }).catch(() => {});
  }
  // per-server module gate (Batch 2): never gate setup itself, dev
  // commands, or help — help pages hide disabled-module commands instead.
  // Unmapped commands and the always-on `core` module default to ON.
  if (ctx.guildId && cmd.data.name !== 'setup' && cmd.category !== 'developer' && cmd.data.name !== 'help') {
    const key = modules.moduleForCommand(cmd.data.name);
    if (key && !modules.isModuleOn(ctx.guildId, key)) {
      return ctx.reply({ embeds: [moduleOffEmbed(key)], flags: eph }).catch(() => {});
    }
  }
  const wait = access.isDev(ctx.user.id) || opts.bypassCooldown ? 0 : cooldowns.check(cmd.data.name, ctx.user.id, cmd.cooldown);
  if (wait) return ctx.reply({ embeds: [embeds.warn(`give me a moment before trying that again (${wait}s)`)], flags: eph }).catch(() => {});
  try {
    await als.run(ctx.user.id, () => cmd.execute(ctx, client));
    if (ctx.guildId && !opts.noStats) core.noteCommand(ctx.guildId, ctx.user.id, cmd.data.name);
  } catch (err) {
    const rec = errors.report(client, err, {
      source, command: cmd.data.name, userId: ctx.user.id, guildId: ctx.guildId, channelId: ctx.channelId, input: ctx.input ?? ctx.options?.data?.map?.((o) => o.name).join(' '),
    });
    const payload = { embeds: [errors.userEmbed(rec, access.isDev(ctx.user.id))], flags: eph };
    if (ctx.deferred && !ctx.replied) ctx.editReply({ embeds: payload.embeds, components: [], files: [] }).catch(() => {});
    else if (ctx.replied) ctx.followUp(payload).catch(() => {});
    else ctx.reply(payload).catch(() => {});
  }
}

const hello = () =>
  embeds.base(
    [
      "hey! i'm **novi** — here to help ♡",
      '',
      `**prefix** ・ \`${prefix}help\``,
      '**slash** ・ `/help`',
      '**mention** ・ `@Novi Help`',
    ].join('\n'),
    'novi',
  );

/** which way was the bot called?  @NOVI cmd  ·  n!cmd  ·  the author's own prefix */
function extract(content, botId, userId) {
  const mention = new RegExp(`^<@!?${botId}>\\s*`);
  if (mention.test(content)) return { rest: content.replace(mention, '').trim(), viaMention: true };
  const lower = content.toLowerCase();
  if (lower.startsWith(prefix.toLowerCase())) return { rest: content.slice(prefix.length).trim(), viaMention: false };
  const mine = db.global().selfprefixes?.[userId];
  if (mine && lower.startsWith(mine.toLowerCase())) return { rest: content.slice(mine.length).trim(), viaMention: false };
  return null;
}

/** n!command  /  @NOVI command  /  your own prefix */
async function handleMessage(client, message) {
  if (message.author.bot || !message.guild || message.webhookId) return;
  const content = message.content ?? '';

  const found = extract(content, client.user.id, message.author.id);
  if (!found) return;
  const { rest, viaMention } = found;
  if (viaMention && !rest) return void message.reply({ embeds: [hello()], failIfNotFound: false }).catch(() => {});
  if (!rest) return;

  const { word, rest: input0 } = takeWord(rest);
  let cmd = client.commands.get(word) ?? client.aliases.get(word);
  let input = input0;
  if (!cmd) { // roadmap-style names like n!ask / n!remind -> /ai ask, /remind add …
    const sc = client.shortcuts?.get(word);
    if (sc) { cmd = sc.cmd; input = `${sc.path} ${input0}`.trim(); }
  }
  if (!cmd) {
    if (await hooks.spotifyCard?.(client, message, word).catch(() => false)) return;
    if (await hooks.custom?.(client, message, word, input0).catch(() => false)) return;
    if (viaMention) {
      if (await hooks.mention?.(client, message, rest).catch(() => false)) return;
      message.reply({ embeds: [embeds.warn(`i don't know \`${word}\` — try \`${prefix}help\``)], failIfNotFound: false }).catch(() => {});
    }
    return;
  }

  const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  let denial = access.check(cmd, member, message.author);
  if (denial && fakePermClears(cmd, message.guildId, member, message.author)) denial = null;
  if (denial) {
    if (denial.silent) return; // developer commands stay invisible
    return void message.reply({ embeds: [embeds.error(denial.message)], failIfNotFound: false }).catch(() => {});
  }

  if (cmd.rewriteInput) input = cmd.rewriteInput(input); // e.g. `n!dev exec! daily` -> `exec-owner daily`
  try {
    const parsed0 = await parseCommand(message, cmd.json, input, cmd.defaultSub);
    let parsed = parsed0;
    // Bare invocation of a command with a clean help page (e.g. `n!roles`,
    // `n!antinuke`): show the paginated help page instead of the generic
    // "pick a subcommand" error + usage code block. Only when nothing was
    // typed after the command — a bogus subcommand still gets the error.
    if (parsed.error && !input.trim() && (cmd.json.options ?? []).some((o) => o.type === 1 && o.name === 'help')) {
      parsed = { sub: 'help', group: null, values: new Map() };
    }
    if (parsed.error) {
      return void message.reply({
        embeds: [embeds.make(colors.butter, `⚠ ${parsed.error}\n\n**usage**\n\`\`\`\n${parsed.usage.join('\n')}\n\`\`\``)],
        failIfNotFound: false,
      }).catch(() => {});
    }
    const ctx = new MessageContext(message, cmd, parsed, input);
    ctx.member = member;
    await runCommand(client, cmd, ctx, 'prefix');
  } catch (err) {
    errors.report(client, err, { source: 'prefix', command: cmd.data.name, userId: message.author.id, guildId: message.guildId, input });
  }
}

module.exports = { runCommand, handleMessage, extract };
