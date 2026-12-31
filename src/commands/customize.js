/** /settings (theme, language, notifications, privacy) and /dashboard (your own private overview) */
const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder, ComponentType, MessageFlags } = require('discord.js');
const db = require('../lib/db');
const embeds = require('../lib/embeds');
const core = require('../lib/core');
const E = require('../lib/econ');
const { fromXp } = require('../lib/levels');
const { parseColor, hex } = require('../lib/embedkit');
const { ACH, context, earned, claimAll } = require('./achievements');
const { colors } = require('../lib/theme');
const { openCmdHelp } = require('../lib/menu');
const { bar } = require('../lib/ui');

const eph = MessageFlags.Ephemeral;
const LANGS = { en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', pt: 'Português', it: 'Italiano', nl: 'Nederlands', ja: '日本語', ko: '한국어', zh: '中文' };
const PRESETS = { violet: 0x9b7bff, lilac: 0xc4b5fd, pink: 0xf472b6, rose: 0xfb7185, peach: 0xfdba74, gold: 0xfbbf24, mint: 0x6ee7b7, sky: 0x7dd3fc, ocean: 0x38bdf8 };

function summary(uid) {
  const u = core.user(uid), p = u.prefs;
  return [
    `🎨 **embed color** ・ ${p.color != null ? hex(p.color) : 'default violet'}`,
    `🌍 **language** ・ ${LANGS[p.lang] ?? p.lang}`,
    `🔔 **reminders** ・ ${p.notif.reminders === 'dm' ? 'by DM' : 'in the channel'} ・ **dms** ${p.notif.dms ? 'on' : 'off'} ・ **birthday shout-outs** ${p.notif.birthday ? 'on' : 'off'}`,
    `🔒 **privacy** ・ birthday: ${p.privacy.birthday} ・ profile: ${p.privacy.profile} ・ show me in whoknows: ${p.privacy.whoknows ? 'yes' : 'no'} ・ marriage: ${p.privacy.marry ? 'opted in' : 'off'}`,
    `🕒 **timezone** ・ ${u.tz ?? 'not set'}`,
  ].join('\n');
}

const commands = [
  {
    defaultSub: 'view',
    shortcuts: { preferences: 'view', theme: 'theme', language: 'language', notifications: 'notifications', privacy: 'privacy', 'reset-settings': 'reset' },
    data: new SlashCommandBuilder().setName('settings').setDescription('your personal settings')
      .addSubcommand((s) => s.setName('view').setDescription('see all your settings'))
      .addSubcommand((s) => s.setName('theme').setDescription("pick the color of novi's embeds for you")
        .addStringOption((o) => o.setName('color').setDescription('a preset (violet, pink, mint…) or a hex like #f472b6 — empty = default').setMaxLength(12)))
      .addSubcommand((s) => s.setName('language').setDescription('your language (used for ai replies)')
        .addStringOption((o) => o.setName('language').setDescription('pick one').setRequired(true).addChoices(...Object.entries(LANGS).map(([value, name]) => ({ name, value })))))
      .addSubcommand((s) => s.setName('notifications').setDescription('how novi contacts you')
        .addStringOption((o) => o.setName('reminders').setDescription('where reminders go').addChoices({ name: 'DM me', value: 'dm' }, { name: 'post in the channel', value: 'channel' }))
        .addBooleanOption((o) => o.setName('dms').setDescription('allow novi to DM you'))
        .addBooleanOption((o) => o.setName('birthday').setDescription('allow birthday announcements about you')))
      .addSubcommand((s) => s.setName('privacy').setDescription('who can see what')
        .addStringOption((o) => o.setName('birthday').setDescription('who can see your birthday').addChoices({ name: 'anyone', value: 'public' }, { name: 'only this server', value: 'server' }, { name: 'nobody (also no announcements)', value: 'private' }))
        .addStringOption((o) => o.setName('profile').setDescription('your profile card & timezone').addChoices({ name: 'public', value: 'public' }, { name: 'private', value: 'private' }))
        .addBooleanOption((o) => o.setName('whoknows').setDescription('appear in /whoknows lists')))
      .addSubcommand((s) => s.setName('reset').setDescription('reset your preferences to the defaults')
        .addBooleanOption((o) => o.setName('confirm').setDescription('set to true to confirm').setRequired(true)))
      .addSubcommand((s) => s.setName('help').setDescription('show the settings help page')),

    async execute(i, client) {
      const sub = i.options.getSubcommand(), u = core.user(i.user.id), p = u.prefs;
      if (sub === 'help') return openCmdHelp(i, client, 'settings');
      const done = (m) => i.reply({ embeds: [embeds.success(m)], flags: eph });

      if (sub === 'view') return i.reply({ embeds: [embeds.base(summary(i.user.id), '⚙️ your settings')], flags: eph, private: true });
      if (sub === 'theme') {
        const raw = i.options.getString('color')?.trim().toLowerCase();
        if (!raw) { p.color = null; db.save(); return done('your embeds use the default color again'); }
        const c = PRESETS[raw] ?? parseColor(raw);
        if (c == null) return i.reply({ embeds: [embeds.error(`pick a preset (${Object.keys(PRESETS).join(', ')}) or a hex color like \`#f472b6\`.`)], flags: eph });
        p.color = c; db.save();
        return i.reply({ embeds: [embeds.make(c, `this is your new embed color (${hex(c)}) ♡`, '🎨 theme saved')], flags: eph });
      }
      if (sub === 'language') { p.lang = i.options.getString('language', true); db.save(); return done(`language set to **${LANGS[p.lang]}** — novi ai will reply in it`); }
      if (sub === 'notifications') {
        const r = i.options.getString('reminders'), d = i.options.getBoolean('dms'), b = i.options.getBoolean('birthday');
        if (r) p.notif.reminders = r; if (d !== null) p.notif.dms = d; if (b !== null) p.notif.birthday = b; db.save();
        return done('notification settings saved');
      }
      if (sub === 'privacy') {
        const b = i.options.getString('birthday'), pr = i.options.getString('profile'), w = i.options.getBoolean('whoknows');
        if (b) p.privacy.birthday = b; if (pr) p.privacy.profile = pr; if (w !== null) p.privacy.whoknows = w; db.save();
        return done('privacy settings saved');
      }
      if (!i.options.getBoolean('confirm', true)) return i.reply({ embeds: [embeds.info('nothing changed — set `confirm` to true to reset.')], flags: eph });
      const keep = { tz: u.tz };
      u.prefs = undefined; core.user(i.user.id); db.global().users[i.user.id].tz = keep.tz; db.save();
      return done('your preferences were reset (your data, balance and friends are untouched)');
    },
  },

  {
    data: new SlashCommandBuilder().setName('dashboard').setDescription('your private overview: level, money, achievements, reminders'),
    async execute(i) {
      if (i.isPrefix) return i.reply({ embeds: [embeds.info('use the slash command `/dashboard` — it shows private details, so it only appears privately to you ♡')] });
      const gid = i.guild.id, uid = i.user.id;
      const pages = {
        overview: () => {
          const g = db.guild(gid), xp = g.xp[uid]?.xp ?? 0, lv = fromXp(xp), a = E.acct(gid, uid), c = context(gid, uid), u = core.user(uid);
          const ready = ACH.filter((x) => Math.min(x.goal, x.prog(c)) >= x.goal && !c.s.ach[x.id]?.claimed).length;
          return embeds.base([
            `⭐ **level ${lv.level}** ${bar(lv.current / lv.needed, 10)} ${lv.current}/${lv.needed} xp`,
            `💎 **net worth** ${E.fmt(gid, a.wallet + a.bank)}`,
            `🏆 **achievements** ${earned(c).length}/${ACH.length}${ready ? ` ・ 🎁 ${ready} ready to claim` : ''}`,
            `💖 **rep** ${u.rep.count} ・ 🤝 **friends** ${u.friends.length}`,
            `🔥 **chat streak** ${c.s.streak.count} ・ 🎁 **daily streak** ${a.streak}`,
            `⏰ **reminders** ${db.global().reminders.filter((r) => r.uid === uid).length}`,
          ].join('\n'), `📊 ${i.user.username}'s dashboard`).setThumbnail(i.user.displayAvatarURL({ size: 128 }));
        },
        economy: () => {
          const a = E.acct(gid, uid), cat = E.catalog(gid), inv = Object.entries(a.inv).filter(([, q]) => q > 0);
          const hist = E.history(gid, uid, 5);
          return embeds.base([`**wallet** ${E.fmt(gid, a.wallet)}\n**bank** ${E.fmt(gid, a.bank)}\n**daily streak** ${a.streak}`, `\n**inventory**\n${inv.length ? inv.map(([id, q]) => `${cat[id]?.emoji ?? '🛍️'} ${cat[id]?.name ?? id} ×${q}`).join('\n') : 'empty'}`, `\n**recent**\n${hist.length ? hist.map((t) => `${t.d >= 0 ? '🟢 +' : '🔴 '}${t.d.toLocaleString('en-US')} ・ ${t.r}`).join('\n') : 'nothing yet'}`].join('\n'), '💎 economy');
        },
        achievements: () => {
          const c = context(gid, uid);
          const next = ACH.map((a) => ({ a, p: Math.min(a.goal, Math.floor(a.prog(c))) })).filter((x) => x.p < x.a.goal).sort((x, y) => y.p / y.a.goal - x.p / x.a.goal).slice(0, 4);
          return embeds.base(`**earned** ${earned(c).length}/${ACH.length}\n\n**closest to unlocking**\n${next.map(({ a, p }) => `${a.emoji} **${a.name}** ${bar(p / a.goal, 8)} ${p}/${a.goal}`).join('\n') || 'you have them all! ✧'}\n\n-# claim rewards with /achievements claim`, '🏆 achievements');
        },
        social: () => {
          const u = core.user(uid);
          return embeds.base([`**about me** ・ ${u.about ?? 'not set'}`, `**rep** ・ ${u.rep.count}`, `**friends** ・ ${u.friends.length}`, `**partner** ・ ${u.partner ? `<@${u.partner.id}>` : 'none'}`, `**birthday** ・ ${u.birthday ? `${u.birthday.m}/${u.birthday.d}` : 'not set'}`].join('\n'), '💖 social');
        },
        music: () => {
          const name = db.global().lastfm[uid], script = db.global().fmscripts[uid];
          return embeds.base(name ? `**last.fm** ・ [${name}](https://www.last.fm/user/${encodeURIComponent(name)})\n**custom /fm look** ・ ${script ? 'on' : 'default'}\n-# try /fm · /topartists · /chart · /whoknows` : 'link your account with `/login <last.fm username>` ♡', '🎧 music');
        },
        reminders: () => {
          const u = core.user(uid), mine = db.global().reminders.filter((r) => r.uid === uid).sort((a, b) => a.at - b.at).slice(0, 5);
          return embeds.base([`**timezone** ・ ${u.tz ?? 'not set'}`, `\n**next reminders**\n${mine.length ? mine.map((r) => `⏰ <t:${Math.floor(r.at / 1000)}:R> ・ ${r.text.slice(0, 50)}`).join('\n') : 'none'}`, `\n**countdowns**\n${u.countdowns.filter((c) => c.at > Date.now()).slice(0, 3).map((c) => `⏳ ${c.name} ・ <t:${Math.floor(c.at / 1000)}:R>`).join('\n') || 'none'}`].join('\n'), '⏰ schedule');
        },
        settings: () => embeds.base(summary(uid), '⚙️ settings'),
      };
      const menu = (sel) => new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('dash:page').setPlaceholder('jump to…').addOptions(
        [['overview', '📊'], ['economy', '💎'], ['achievements', '🏆'], ['social', '💖'], ['music', '🎧'], ['reminders', '⏰'], ['settings', '⚙️']].map(([value, emoji]) => ({ value, label: value, emoji, default: value === sel }))));
      await i.reply({ embeds: [pages.overview()], components: [menu('overview')], flags: eph });
      const msg = await i.fetchReply();
      const collector = msg.createMessageComponentCollector({ componentType: ComponentType.StringSelect, time: 10 * 60_000 });
      collector.on('collect', async (x) => { const k = x.values[0]; await x.update({ embeds: [pages[k]()], components: [menu(k)] }); });
      collector.on('end', () => i.editReply({ components: [] }).catch(() => {}));
    },
  },
];

module.exports = { category: 'customization', commands };
