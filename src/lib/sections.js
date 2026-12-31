// which sub-section of the staff / dev menu a command lives in (everything else uses its category)
module.exports = {
  ban: 'mod', unban: 'mod', kick: 'mod', timeout: 'mod', untimeout: 'mod', warn: 'mod',
  warnings: 'mod', role: 'mod', clearwarns: 'mod', purge: 'mod', lock: 'mod', unlock: 'mod', slowmode: 'mod',
  config: 'setup',
  setup: 'setup',
  automod: 'automod', antinuke: 'automod', modlogs: 'mod', suggestion: 'suggestions', customcommand: 'customcmds', responder: 'customcmds', autoresponder: 'customcmds',
  ticket: 'tickets', roles: 'setup', bumpreminder: 'setup', counter: 'setup', sticky: 'setup', timer: 'setup',
  embed: 'embeds', createembed: 'embeds', script: 'embeds',
  application: 'tickets',
  feeds: 'setup', reposter: 'setup',
  autopfp: 'setup', autothread: 'setup', autopurge: 'setup',
  giveaway: 'giveaways',
  'staff-console': 'console', 'staff-menu': 'console',
  dev: 'tools', 'dev-menu': 'tools', restart: 'tools', reload: 'tools',
  'error-console': 'errors',
};
