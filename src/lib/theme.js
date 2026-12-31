module.exports = {
  name: 'novi',
  // key names kept stable across the codebase; values are the NOVI cosmic-purple palette
  colors: {
    main: 0x9b7bff,   // violet — the one accent used by the help menus and base embeds
    lilac: 0xc4b5fd,  // soft lilac
    mint: 0x8be9d6,   // success teal
    peach: 0xf0abfc,  // orchid accent
    sky: 0x7dd3fc,    // info blue
    red: 0xf87171,
    butter: 0xfde68a, // warnings
  },
  footer: 'Novi · Your All-In-One Server Companion',
  tagline: "hey! i'm novi — here to help",
  prefix: process.env.PREFIX || 'n!',

  // the three help menus. section -> [emoji, label, blurb]
  // keys must stay the same (they match command categories); labels/blurb/order are presentation only.
  // Batch 2: the PUBLIC menu is slimmed from 12 old categories to 7
  // sections — PUBLIC_CATEGORY_MAP (below) maps each command's old
  // `category` to its new section, so no command file was edited.
  menus: {
    public: {
      title: 'Novi Help',
      color: 'main',
      placeholder: 'Click This To Open A Category',
      intro: ['Your All-In-One Server Companion.'],
      sections: {
        general: ['🔧', 'General', 'Lookups, tools, reminders and handy extras'],
        community: ['👥', 'Community', 'Levels, ranks, polls, insights and server life'],
        economy: ['💎', 'Economy', 'Earn stardust, play games and get rich'],
        fun: ['🎮', 'Fun', 'Games and silly things to play with'],
        music: ['🎧', 'Music', 'Last.fm stats, charts, whoknows and Spotify'],
        socials: ['💖', 'Socials', 'Profiles, friends, AI, creator tools and relationships'],
        settings: ['⚙️', 'Settings', 'Themes, privacy and your dashboard'],
      },
    },
    staff: {
      title: 'Staff Menu',
      color: 'main',
      placeholder: 'Click This To Open A Section',
      intro: ['Keep The Server Safe And Organised.'],
      sections: {
        mod: ['🛡️', 'Moderation', 'Kick, ban, timeout, warn and clean up'],
        automod: ['🤖', 'Automod', 'Spam, links, words and raid protection'],
        setup: ['⚙️', 'Server Setup', 'Welcomes, autoroles, logs, levels, starboard'],
        tickets: ['🎫', 'Tickets', 'Support panel and ticket tools'],
        giveaways: ['🎉', 'Giveaways', 'Host giveaways with one click'],
        suggestions: ['💡', 'Suggestions', 'Set up and review suggestions'],
        embeds: ['🖼️', 'Embeds', 'Build, send and edit custom embeds'],
        customcmds: ['⌨️', 'Custom Commands', 'Make your own commands'],
        console: ['🎛️', 'Consoles & Menus', 'Your staff control panel'],
      },
    },
    dev: {
      title: 'Dev Menu',
      color: 'main',
      placeholder: 'Click This To Open A Section',
      intro: ['Bot Internals And Diagnostics.'],
      sections: {
        tools: ['🧰', 'Dev Tools', 'Stats, reload, toggles and more'],
        errors: ['🚨', 'Error Console', 'What broke, where and how to fix it'],
      },
    },
  },

  // Batch 2: old public command category -> new 7-section help menu.
  //   General   <- utilities + schedule
  //   Community <- community + achievements + insights
  //   Economy   <- economy
  //   Fun       <- entertainment
  //   Music     <- music
  //   Socials   <- social + creator + ai
  //   Settings  <- customization
  publicCategoryMap: {
    utilities: 'general', schedule: 'general',
    community: 'community', achievements: 'community', insights: 'community',
    economy: 'economy',
    entertainment: 'fun',
    music: 'music',
    social: 'socials', creator: 'socials', ai: 'socials',
    customization: 'settings',
  },
};
