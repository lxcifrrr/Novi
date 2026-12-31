/**
 * /dev exec — run a command *as another member*: their identity, their permissions, no cooldowns, no stat side effects.
 * Every use is announced in the channel and written to an audit log (console + db.global().execlog).
 */
const { MessageContext, parseCommand, takeWord } = require('./ctx');
const { runCommand } = require('./dispatch');
const hooks = require('./hooks');
const db = require('./db');
const { prefix } = require('./theme');

class ExecError extends Error {}
exports.ExecError = ExecError;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** a message-like object to build the context from (a real prefix message, or one faked from a slash interaction) */
exports.baseFor = (i) => i.message ?? {
  client: i.client, guild: i.guild, guildId: i.guildId, channel: i.channel, channelId: i.channelId,
  createdTimestamp: i.createdTimestamp, attachments: Object.assign(new Map(), { first: () => undefined }), reference: null,
  reply: (o) => i.channel.send(o),
};

/** same message, but written by `target` */
function asMessage(base, target) {
  const fake = Object.create(base);
  Object.defineProperties(fake, { author: { value: target.user }, member: { value: target } });
  return fake;
}

/**
 * @param {{ client, base, executor: User, target: GuildMember, text: string, announce?: (label: string) => any }} o
 * throws ExecError for anything the developer should be told about
 */
exports.execAs = async ({ client, base, executor, target, text, announce }) => {
  if (target.user.bot) throw new ExecError("you can't run commands as a bot.");
  const cleaned = String(text ?? '').trim().replace(new RegExp(`^(?:${esc(prefix)}|/)`, 'i'), '').trim();
  if (!cleaned) throw new ExecError('tell me which command to run, e.g. `daily` or `balance`.');

  const { word, rest } = takeWord(cleaned);
  let cmd = client.commands.get(word) ?? client.aliases.get(word), input = rest;
  if (!cmd) { const sc = client.shortcuts?.get(word); if (sc) { cmd = sc.cmd; input = `${sc.path} ${rest}`.trim(); } }
  if (cmd?.data.name === 'dev') throw new ExecError("developer commands can't be run through exec.");

  const message = asMessage(base, target);
  const log = db.global().execlog ??= [];
  log.unshift({ at: Date.now(), by: executor.id, as: target.id, cmd: cleaned.slice(0, 150), guild: target.guild?.id });
  if (log.length > 100) log.length = 100;
  db.save();
  console.log(`[exec] ${executor.username} (${executor.id}) ran "${cleaned.slice(0, 100)}" as ${target.user.username} (${target.id})`);

  if (!cmd) { // maybe one of the server's custom commands
    await announce?.(word);
    if (await hooks.custom?.(client, message, word, rest).catch(() => false)) return { custom: true };
    throw new ExecError(`i don't know a command called \`${word}\`.`);
  }
  if (cmd.rewriteInput) input = cmd.rewriteInput(input);
  const parsed = await parseCommand(message, cmd.json, input, cmd.defaultSub);
  if (parsed.error) throw new ExecError(`${parsed.error}\n\`\`\`\n${parsed.usage.join('\n')}\n\`\`\``);

  const ctx = new MessageContext(message, cmd, parsed, input, { dmTo: executor }); // private replies go to YOU, not them
  ctx.member = target;
  await announce?.(cmd.data.name);
  await runCommand(client, cmd, ctx, 'exec', { bypassCooldown: true, noStats: true });
  return { command: cmd.data.name };
};
