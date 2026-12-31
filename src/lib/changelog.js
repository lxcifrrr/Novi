/**
 * NOVI update log — shown by `n!update`.
 *
 * HOW TO ADD AN UPDATE: put a new entry at the TOP of this list whenever
 * a command, feature or UI change ships. The update command reads this
 * file directly, so nothing else needs changing — newest first, short
 * user-facing lines, tag each line New / Improved / Fixed.
 */
module.exports = [
  {
    date: '2026-12-31',
    title: 'Update Command',
    items: [
      { tag: 'New', text: '`n!update` — See Every New Command, Feature And UI Change, Newest First' },
      { tag: 'New', text: 'Page Through Older Updates With The Buttons, Or Jump Straight There With `n!update 2`' },
    ],
  },
  {
    date: '2026-12-06',
    title: 'Last.fm Is Back',
    items: [
      { tag: 'Fixed', text: 'Last.fm Commands Work Again — `-fm`, Charts, Tops And Whoknows Are All Back' },
      { tag: 'Improved', text: 'Spotify Cards Now Show Your Real Lifetime Play Counts From Last.fm' },
      { tag: 'Fixed', text: 'Song Titles With Brackets No Longer Break The Link On `-fm` Cards' },
    ],
  },
  {
    date: '2026-12-05',
    title: 'Custom Spotify Cards And Variables',
    items: [
      { tag: 'New', text: '`n!spotifycustom` — Design Your Own Spotify Now-Playing Card, Just Like `-fmcustom`' },
      { tag: 'New', text: '`n!variables` — Browse All 156 Variables For Embeds, Scripts And Autoresponders' },
      { tag: 'Improved', text: 'Bind Your Spotify Card To Your Own Custom Command With `n!spotifycustom bind`' },
    ],
  },
  {
    date: '2026-12-04',
    title: 'The Big Update',
    items: [
      { tag: 'New', text: 'Dozens Of New Commands — Applications, Jail, Appeals, Highlight, Creator Feeds And More' },
      { tag: 'New', text: '`n!setup` — One Panel To Turn Server Modules On And Off' },
      { tag: 'Improved', text: 'Help Menus Slimmed Down To 7 Clean Categories' },
      { tag: 'New', text: 'Every Command Now Has A Short Alias — Try `n!bal`, `n!cfg` Or `n!wk`' },
    ],
  },
  {
    date: '2026-12-02',
    title: 'Spotify Remote And Fresh Looks',
    items: [
      { tag: 'New', text: 'Spotify Remote — Play, Pause, Skip And Queue With `n!remote`' },
      { tag: 'Improved', text: '`n!uicustom` — 12 Themes, 7 Ring Styles And A One-Tap Accent Picker' },
      { tag: 'Improved', text: 'Autoresponder Can Delete The Trigger Message With `--delete`' },
      { tag: 'Improved', text: 'Economy Commands Restyled Clean And Cute, With 7 New Shop Items' },
      { tag: 'New', text: 'Antinuke, Tickets, Event Logging, Counting And Bump Reminders' },
    ],
  },
  {
    date: '2026-12-01',
    title: 'A New Home',
    items: [
      { tag: 'Improved', text: 'NOVI Moved To A New Host With Levels, Coins And Settings Kept For Every Server' },
      { tag: 'Improved', text: 'Help Menus Restyled Clean And Compact In NOVI Violet' },
    ],
  },
];
