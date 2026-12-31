/**
 * Fix requests — the "🛠️ Fix it" button in the error console.
 *
 * The bot CANNOT safely rewrite its own code, so a code bug can't be
 * auto-fixed from Discord. What this does instead is queue a fix request
 * for Muse (who has the code): one JSON file per error id, which Muse
 * picks up, fixes, and restarts the bot for.
 *
 * Files live outside the bot repo so they survive restarts/reloads:
 *   <goal>/hidden_files/fix-requests/<ERROR-ID>.json
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const DIR = path.resolve(ROOT, '../../..', 'hidden_files', 'fix-requests');

/** error ids look like E-AF7CE1 — strip anything that isn't safe in a filename */
const safeId = (id) => String(id ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24) || 'E-UNKNOWN';

/**
 * Queue a fix request for an error record (from src/lib/errors.js).
 * Returns { already, file, data }. If a pending request for this error id
 * already exists, nothing is written again — the existing one is returned.
 */
function queue(rec, { requestedBy = null, requestedByTag = null, note = null } = {}) {
  fs.mkdirSync(DIR, { recursive: true });
  const id = safeId(rec?.id ?? rec?.error_id);
  const file = path.join(DIR, `${id}.json`);

  if (fs.existsSync(file)) {
    try {
      const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (existing && existing.status === 'pending') return { already: true, file, data: existing };
    } catch { /* corrupt file — fall through and rewrite it */ }
  }

  const last = rec?.last ?? {};
  const data = {
    error_id: id,
    status: 'pending',
    requested_at: new Date().toISOString(),
    requested_by: requestedBy,
    requested_by_tag: requestedByTag,
    note: note || null,
    title: rec?.title ?? null,
    severity: rec?.severity ?? null,
    count: rec?.count ?? 1,
    first_seen: rec?.firstAt ? new Date(rec.firstAt).toISOString() : null,
    last_seen: rec?.lastAt ? new Date(rec.lastAt).toISOString() : null,
    message: rec?.message ?? null,
    raw_error: `${rec?.name ?? 'Error'}${rec?.code ? ` [${rec.code}]` : ''}: ${rec?.message ?? ''}`.slice(0, 1000),
    stack: rec?.stack ?? null,
    frames: rec?.frames ?? [],
    hints: rec?.hints ?? [],
    triggered_by: {
      command: last.command ?? null,
      source: last.source ?? null,
      input: last.input ?? null,
      user_id: last.userId ?? null,
      guild_id: last.guildId ?? null,
    },
  };
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return { already: false, file, data };
}

module.exports = { queue, DIR, safeId };
