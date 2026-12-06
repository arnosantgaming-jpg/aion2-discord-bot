'use strict';
/**
 * Change records ("ops") for the Cloudflare version.
 *
 * The timer run owns the saved state. A slash command never rewrites it; it saves a small
 * record of what it changed instead. Every reader (slash commands and the timer) applies the
 * waiting records on top of the saved state, and the timer folds them in for good when it saves.
 * So a slash command and the timer can never overwrite each other's work.
 */

const clone = o => JSON.parse(JSON.stringify(o));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const GUILD_FIELDS = ['lastMessageId', 'registerChannelId', 'leaderboardChannelId', 'leaderboardMessageId', 'logChannelId', 'guideChannelId', 'guideMessageId', 'statsChannelId', 'guideSig'];

/** What changed for one server (and the characters it uses) between two copies of the state. */
function diff(before, after, gid) {
  const b = (before.guilds && before.guilds[gid]) || { settings: {}, members: {} };
  const a = (after.guilds && after.guilds[gid]) || { settings: {}, members: {} };
  const op = { t: 'patch', gid, members: {}, settings: {}, fields: {}, chars: {} };

  for (const uid of new Set([...Object.keys(b.members || {}), ...Object.keys(a.members || {})])) {
    const x = (b.members || {})[uid], y = (a.members || {})[uid];
    if (!same(x, y)) op.members[uid] = y || null;
  }
  for (const k of Object.keys(a.settings || {})) if (!same((b.settings || {})[k], a.settings[k])) op.settings[k] = a.settings[k];
  for (const k of GUILD_FIELDS) if (!same(b[k], a[k])) op.fields[k] = a[k] === undefined ? null : a[k];
  for (const k of Object.keys(after.chars || {})) {
    if (!same((before.chars || {})[k], after.chars[k])) op.chars[k] = after.chars[k];
  }
  const empty = !Object.keys(op.members).length && !Object.keys(op.settings).length &&
    !Object.keys(op.fields).length && !Object.keys(op.chars).length;
  return empty ? null : op;
}

/** Apply records in order. newGuild() makes a blank server entry. Mutates and returns state. */
function apply(state, ops, newGuild) {
  for (const op of ops) {
    if (!op || op.t !== 'patch') continue;
    const g = state.guilds[op.gid] = state.guilds[op.gid] || newGuild();
    for (const [uid, reg] of Object.entries(op.members || {})) {
      if (reg) g.members[uid] = reg; else delete g.members[uid];
    }
    Object.assign(g.settings, op.settings || {});
    for (const [k, v] of Object.entries(op.fields || {})) g[k] = v;
    for (const [k, c] of Object.entries(op.chars || {})) {
      const cur = state.chars[k];
      // Never replace newer numbers (from a timer run) with older ones.
      if (!cur || !cur.updatedAt || (c.updatedAt || 0) >= cur.updatedAt) state.chars[k] = c;
    }
  }
  return state;
}

module.exports = { diff, apply, clone };
