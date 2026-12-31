const need = (lvl) => 5 * lvl * lvl + 50 * lvl + 100;

/** total xp -> { level, current, needed } */
exports.fromXp = (xp) => {
  let level = 0, rem = xp;
  while (rem >= need(level)) { rem -= need(level); level++; }
  return { level, current: rem, needed: need(level) };
};
