/** n!joingate (staff + applicants) — verification queue for new joins.
 *
 * When on, every new member gets a DM with the server's questions and is
 * added to the queue as "not yet applied". They answer with
 * `n!joingate apply answer 1 | answer 2 | answer 3` (answers separated by
 * `|`), and staff review with `n!joingate list` / `view`, then `accept`
 * (grants the verified role) or `deny` (kicks them) — one applicant or
 * the whole queue at once (`acceptall` / `denyall`). `remove` clears an
 * application without kicking. Applications are posted to the gate
 * channel so staff see them even if the member's DM is closed.
 *
 * `apply` is open to everyone (new members aren't staff yet); every other
 * subcommand is staff-only, gated inside execute() like counting does.
 */
const { SlashCommandBuilder, Events, MessageFlags, ChannelType, PermissionFlagsBits: P, EmbedBuilder } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const access = require('../lib/access');
const sec = require('../lib/security');
const { openCmdHelp } = require('../lib/menu');
const { isModuleOn } = require('../lib/modules');
const { colors } = require('../lib/theme');
const { rel } = require('../lib/ui');

const eph = MessageFlags.Ephemeral;
const KEY = 'joingate';
const onoff = (b) => (b ? '`on`' : '`off`');
const choice = (o, name, desc, list) => o.setName(name).setDescription(desc).addChoices(...list.map((x) => ({ name: x, value: x })));

/** staff-only subcommands are gated here (apply / help are public) */
async function needStaff(i) {
  if (access.isStaff(i.member)) return false;
  await i.reply({ embeds: [embeds.error('this is a **staff** command — you need moderation permissions to use it.')], flags: eph }).catch(() => {});
  return true;
}

const events = {
  [Events.GuildMemberAdd]: async (client, member) => {
    if (member.user.bot) return;
    if (!isModuleOn(member.guild.id, KEY)) return;
    const j = sec.joingateSettings(member.guild.id);
    if (!j.enabled) return;
    // queue them as "joined, not yet applied"
    j.pending[member.id] ??= { answers: [], at: Date.now() };
    db.save();
    const qs = j.questions.map((q, n) => `**${n + 1}.** ${q}`).join('\n');
    const dm = qs
      ? `welcome to **${member.guild.name}**! before you can chat, please answer these:\n\n${qs}\n\nreply in the server with \`n!joingate apply answer 1 | answer 2 | answer 3\``
      : `welcome to **${member.guild.name}**! a staff member will review your join — please run \`n!joingate apply\` in the server to introduce yourself.`;
    await member.send({ embeds: [embeds.base(dm, '🚪 join gate')] }).catch(() => {}); // DMs closed — they can still apply in the server
    if (j.channel) {
      const ch = await member.guild.channels.fetch(j.channel).catch(() => null);
      await ch?.send({ embeds: [new EmbedBuilder().setColor(colors.butter).setTitle('🚪 new applicant').setDescription(`${member} joined and is waiting to apply.\n-# ${rel(Date.now())} ・ \`n!joingate view ${member.user.id}\``)], allowedMentions: { parse: [] } }).catch(() => {});
    }
  },
};

const commands = [
  {
    section: 'automod', // sits with automod in the staff help menu
    slash: false,
    data: new SlashCommandBuilder().setName('joingate').setDescription('verification queue for new members — staff accept or deny applicants')
      .addSubcommand((s) => s.setName('help').setDescription('show the join gate help page'))
      .addSubcommand((s) => s.setName('status').setDescription('see join gate settings and queue size'))
      .addSubcommand((s) => s.setName('toggle').setDescription('turn the join gate on or off')
        .addBooleanOption((o) => o.setName('state').setDescription('on or off').setRequired(true)))
      .addSubcommand((s) => s.setName('channel').setDescription('where new applicants are announced (empty = off)')
        .addChannelOption((o) => o.setName('channel').setDescription('a staff channel').addChannelTypes(ChannelType.GuildText)))
      .addSubcommand((s) => s.setName('role').setDescription('the verified role accepted members get (empty = none)')
        .addRoleOption((o) => o.setName('role').setDescription('role to grant on accept')))
      .addSubcommand((s) => s.setName('questions').setDescription('manage the application questions (max 5)')
        .addStringOption((o) => choice(o, 'action', 'add, remove, or list the questions', ['add', 'remove', 'list']).setRequired(true))
        .addStringOption((o) => o.setName('text').setDescription('the question to add, or the number to remove').setMaxLength(200)))
      .addSubcommand((s) => s.setName('apply').setDescription('answer the join gate questions (separate answers with |)')
        .addStringOption((o) => o.setName('answers').setDescription('your answers, separated by |').setRequired(true).setMaxLength(1000)))
      .addSubcommand((s) => s.setName('list').setDescription('see everyone waiting in the queue'))
      .addSubcommand((s) => s.setName('view').setDescription("read one applicant's answers")
        .addUserOption((o) => o.setName('user').setDescription('the applicant').setRequired(true)))
      .addSubcommand((s) => s.setName('accept').setDescription('accept one applicant (grants the verified role)')
        .addUserOption((o) => o.setName('user').setDescription('the applicant').setRequired(true)))
      .addSubcommand((s) => s.setName('deny').setDescription('deny one applicant (kicks them from the server)')
        .addUserOption((o) => o.setName('user').setDescription('the applicant').setRequired(true)))
      .addSubcommand((s) => s.setName('remove').setDescription('clear one application without kicking')
        .addUserOption((o) => o.setName('user').setDescription('the applicant').setRequired(true)))
      .addSubcommand((s) => s.setName('acceptall').setDescription('accept everyone currently in the queue'))
      .addSubcommand((s) => s.setName('denyall').setDescription('deny everyone currently in the queue (kicks them)')),

    async execute(i, client) {
      const sub = i.options.getSubcommand();
      if (sub === 'help') return openCmdHelp(i, client, 'joingate');
      if (!isModuleOn(i.guild.id, KEY)) return i.reply({ embeds: [embeds.warn('the **Join gate** module is turned off in this server.')], flags: eph });
      const j = sec.joingateSettings(i.guild.id);
      const ok = (m) => i.reply({ embeds: [embeds.success(m)] });
      const bad = (m) => i.reply({ embeds: [embeds.error(m)], flags: eph });
      const save = () => db.save();
      const pendingIds = () => Object.keys(j.pending);

      // ---------- apply (open to everyone) ----------
      if (sub === 'apply') {
        if (!j.enabled) return bad('the join gate is off — you can chat freely ♡');
        const answers = i.options.getString('answers', true).split('|').map((a) => a.trim()).filter(Boolean);
        if (!answers.length) return bad('give me at least one answer.');
        if (j.questions.length && answers.length !== j.questions.length) {
          return bad(`there are **${j.questions.length}** questions — separate your answers with \`|\` (you gave ${answers.length}).`);
        }
        j.pending[i.user.id] = { answers, at: Date.now() };
        save();
        if (j.channel) {
          const ch = await i.guild.channels.fetch(j.channel).catch(() => null);
          const lines = answers.map((a, n) => `**${j.questions[n] ?? `answer ${n + 1}`}**\n${a}`).join('\n');
          await ch?.send({ embeds: [new EmbedBuilder().setColor(colors.main).setTitle('🚪 new application').setDescription(`${i.user} applied:\n${lines}\n-# \`n!joingate accept ${i.user.id}\` or \`n!joingate deny ${i.user.id}\``)], allowedMentions: { parse: [] } }).catch(() => {});
        }
        return ok('application sent — a staff member will review it soon ♡');
      }

      if (await needStaff(i)) return;

      if (sub === 'status') {
        const waiting = pendingIds().length;
        const applied = pendingIds().filter((id) => j.pending[id].answers.length).length;
        return i.reply({
          embeds: [embeds.base(null, '🚪 join gate').addFields(
            { name: 'gate', value: onoff(j.enabled), inline: true },
            { name: 'queue', value: `**${waiting}** waiting (${applied} applied)`, inline: true },
            { name: 'verified role', value: j.verifiedRole ? `<@&${j.verifiedRole}>` : '`not set`', inline: true },
            { name: 'channel', value: j.channel ? `<#${j.channel}>` : '`not set`', inline: true },
            { name: 'questions', value: j.questions.length ? j.questions.map((q, n) => `**${n + 1}.** ${q}`).join('\n') : 'none set — applicants just introduce themselves' },
          ).setFooter({ text: 'accept grants the verified role · deny kicks · remove just clears the application' })],
        });
      }
      if (sub === 'toggle') {
        j.enabled = i.options.getBoolean('state', true); save();
        return ok(j.enabled ? 'join gate is now **on** — new members will be asked the questions' : 'join gate is now **off**');
      }
      if (sub === 'channel') {
        const ch = i.options.getChannel('channel');
        j.channel = ch?.id ?? null; save();
        return ok(ch ? `applicants will be announced in ${ch}` : 'applicant announcements are off');
      }
      if (sub === 'role') {
        const role = i.options.getRole('role');
        if (role && (role.managed || role.position >= i.guild.members.me.roles.highest.position)) {
          return bad("i can't hand out that role — it must be below my highest role.");
        }
        j.verifiedRole = role?.id ?? null; save();
        return ok(role ? `accepted members will get ${role}` : 'no verified role — accepting just clears the queue');
      }
      if (sub === 'questions') {
        const action = i.options.getString('action', true);
        if (action === 'list') {
          return i.reply({ embeds: [embeds.base(j.questions.length ? j.questions.map((q, n) => `**${n + 1}.** ${q}`).join('\n') : 'no questions set yet', '🚪 join gate questions')], flags: eph });
        }
        const text = (i.options.getString('text') ?? '').trim();
        if (action === 'add') {
          if (!text) return bad('give me the question to add.');
          if (j.questions.length >= 5) return bad('5 questions max — remove one first.');
          j.questions.push(text); save();
          return ok(`added question **${j.questions.length}**: ${text}`);
        }
        const n = Number.parseInt(text, 10);
        if (!Number.isInteger(n) || n < 1 || n > j.questions.length) return bad(`pick a question number (1–${j.questions.length}).`);
        const removed = j.questions.splice(n - 1, 1)[0]; save();
        return ok(`removed question **${n}**: ${removed}`);
      }
      if (sub === 'list') {
        const rows = pendingIds().map((id) => {
          const p = j.pending[id];
          return `<@${id}> ・ ${p.answers.length ? `applied ${rel(p.at)}` : `joined ${rel(p.at)} — not applied yet`}`;
        });
        return i.reply({ embeds: [embeds.base(rows.join('\n') || 'the queue is empty ♡', '🚪 join gate queue')], flags: eph });
      }
      if (sub === 'view') {
        const user = i.options.getUser('user', true);
        const p = j.pending[user.id];
        if (!p) return bad(`${user} is not in the queue.`);
        const lines = p.answers.length
          ? p.answers.map((a, n) => `**${j.questions[n] ?? `answer ${n + 1}`}**\n${a}`).join('\n')
          : 'no answers yet — they joined but haven\'t applied.';
        return i.reply({ embeds: [embeds.base(`${lines}\n-# applied ${rel(p.at)}`, `🚪 application ・ ${user.username}`)], flags: eph });
      }
      if (sub === 'accept' || sub === 'deny' || sub === 'remove') {
        const user = i.options.getUser('user', true);
        const p = j.pending[user.id];
        if (!p) return bad(`${user} is not in the queue.`);
        delete j.pending[user.id];
        save();
        const member = await i.guild.members.fetch(user.id).catch(() => null);
        if (sub === 'accept') {
          let note = '';
          if (j.verifiedRole && member) {
            await member.roles.add(j.verifiedRole, 'join gate: accepted').catch(() => { note = ' — but I could not give them the verified role'; });
          }
          await member?.send({ embeds: [embeds.base(`you've been accepted into **${i.guild.name}** ♡`, '🚪 join gate')] }).catch(() => {});
          if (member) sec.addCase(client, i.guild, 'joingate accept', user.id, 'join gate: accepted');
          return ok(`${user} accepted${j.verifiedRole ? ` — gave them <@&${j.verifiedRole}>` : ''}${note}`);
        }
        if (sub === 'deny') {
          if (member) {
            await member.kick('join gate: denied').catch(() => {});
            sec.addCase(client, i.guild, 'joingate deny', user.id, 'join gate: denied');
          }
          return ok(`${user} denied and kicked.`);
        }
        return ok(`${user} removed from the queue (not kicked).`);
      }
      // acceptall / denyall
      const ids = pendingIds();
      if (!ids.length) return bad('the queue is empty.');
      const all = sub === 'acceptall';
      let done = 0;
      for (const id of ids) {
        delete j.pending[id];
        const member = await i.guild.members.fetch(id).catch(() => null);
        if (!member) continue;
        if (all) {
          if (j.verifiedRole) await member.roles.add(j.verifiedRole, 'join gate: accepted').catch(() => {});
          await member.send({ embeds: [embeds.base(`you've been accepted into **${i.guild.name}** ♡`, '🚪 join gate')] }).catch(() => {});
        } else {
          await member.kick('join gate: denied').catch(() => {});
        }
        done++;
      }
      save();
      return ok(all ? `accepted **${done}** applicant${done === 1 ? '' : 's'}${j.verifiedRole ? ` — gave them <@&${j.verifiedRole}>` : ''}` : `denied and kicked **${done}** applicant${done === 1 ? '' : 's'}.`);
    },
  },
];

module.exports = { category: 'joingate', commands, events };
