'use strict';
/**
 * Cloudflare Worker version of the bot.
 *
 *   fetch      Discord sends every /gscp slash command here. We answer "thinking..." at once, then
 *              register / remove / change settings, rename that member and update the leaderboard.
 *   scheduled  Every few minutes: the same run as the GitHub Actions version (typed !gscp messages,
 *              GS/CP refresh, nicknames, leaderboard), with limits that fit Cloudflare's free plan.
 *
 * Storage is Cloudflare D1 (see schema.sql). Env:
 *   DISCORD_TOKEN       bot token (secret)
 *   DISCORD_APP_ID      application ID (wrangler.toml)
 *   DISCORD_PUBLIC_KEY  application public key (wrangler.toml), used to check requests really come from Discord
 *   DB                  D1 database binding
 */
const cfg = require('../config');
const B = require('./bot');
const Ops = require('./ops');
const S = require('./slash');
const { createDiscord } = require('./discord');

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const EPHEMERAL = 64;

// ---------------------------------------------------------------- storage (D1)

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, updated INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS ops (id INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS lock (id INTEGER PRIMARY KEY CHECK (id = 1), until INTEGER NOT NULL, owner TEXT NOT NULL)',
  "INSERT OR IGNORE INTO lock (id, until, owner) VALUES (1, 0, '')",
  'CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT)',
];

function createStore(db) {
  let ready = null;
  const ensure = () => (ready = ready || db.batch(SCHEMA.map(s => db.prepare(s))));
  return {
    /** Saved state with every waiting change record applied. maxOp = last record included. */
    async load() {
      await ensure();
      const row = await db.prepare('SELECT json FROM state WHERE id = 1').first();
      const state = row ? JSON.parse(row.json) : { v: 1, guilds: {}, chars: {} };
      state.guilds = state.guilds || {}; state.chars = state.chars || {};
      const { results } = await db.prepare('SELECT id, json FROM ops ORDER BY id').all();
      Ops.apply(state, results.map(r => JSON.parse(r.json)), B.newGuild);
      return { state, maxOp: results.length ? results[results.length - 1].id : 0 };
    },
    /** Save the full state and drop the change records it already contains. */
    async save(state, maxOp, now) {
      await ensure();
      await db.batch([
        db.prepare('INSERT INTO state (id, json, updated) VALUES (1, ?1, ?2) ON CONFLICT(id) DO UPDATE SET json = ?1, updated = ?2')
          .bind(JSON.stringify(state), now),
        db.prepare('DELETE FROM ops WHERE id <= ?1').bind(maxOp),
      ]);
    },
    async addOp(op, now) {
      await ensure();
      await db.prepare('INSERT INTO ops (json, at) VALUES (?1, ?2)').bind(JSON.stringify(op), now).run();
    },
    /** Only one timer run at a time; a crashed run's lock expires after ttlMs. */
    async lock(owner, now, ttlMs) {
      await ensure();
      const r = await db.prepare('UPDATE lock SET until = ?1, owner = ?2 WHERE id = 1 AND until < ?3').bind(now + ttlMs, owner, now).run();
      return r.meta.changes === 1;
    },
    /** Short diagnostic log (last 200 entries): what requests came in and how they ended. */
    async event(kind, detail, now) {
      try {
        await ensure();
        await db.batch([
          db.prepare('INSERT INTO events (at, kind, detail) VALUES (?1, ?2, ?3)').bind(now, kind, String(detail || '').slice(0, 500)),
          db.prepare('DELETE FROM events WHERE id <= (SELECT MAX(id) - 200 FROM events)'),
        ]);
      } catch { /* logging must never break the bot */ }
    },
    async unlock(owner) {
      await db.prepare('UPDATE lock SET until = 0 WHERE id = 1 AND owner = ?1').bind(owner).run();
    },
  };
}

// ---------------------------------------------------------------- Discord request signatures

const fromHex = h => (/^[0-9a-f]+$/i.test(h || '') && h.length % 2 === 0 ? new Uint8Array(h.match(/../g).map(b => parseInt(b, 16))) : null);

// Standard name first; older Workers runtimes only know the NODE-ED25519 spelling.
const ALGOS = [{ name: 'Ed25519' }, { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' }];

async function verify(publicKeyHex, sigHex, timestamp, body, log = () => {}) {
  const pk = fromHex(publicKeyHex), sig = fromHex(sigHex);
  if (!pk || !sig || !timestamp) return false;
  const data = new TextEncoder().encode(timestamp + body);
  for (const algo of ALGOS) {
    try {
      const key = await crypto.subtle.importKey('raw', pk, algo, false, ['verify']);
      return await crypto.subtle.verify(algo, key, sig, data);
    } catch (err) {
      log(`signature check with ${algo.name} failed: ${err.message}`);
    }
  }
  return false;
}

/** GET /selftest: checks this runtime can verify Discord signatures (no secrets involved). */
async function selfTest() {
  const out = {};
  for (const algo of ALGOS) {
    try {
      const kp = await crypto.subtle.generateKey(algo, true, ['sign', 'verify']);
      const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
      const hex = [...raw].map(b => b.toString(16).padStart(2, '0')).join('');
      const sig = new Uint8Array(await crypto.subtle.sign(algo, kp.privateKey, new TextEncoder().encode('1hello')));
      const sigHex = [...sig].map(b => b.toString(16).padStart(2, '0')).join('');
      out[algo.name] = { verifies: await verify(hex, sigHex, '1', 'hello'), rejectsTampered: !(await verify(hex, sigHex, '1', 'hellp')) };
    } catch (err) {
      out[algo.name] = { error: err.message };
    }
  }
  return out;
}

// ---------------------------------------------------------------- shared

function deps(env, d = {}) {
  // Shorter timeouts so a slash command always finishes inside Cloudflare's 30-second window.
  cfg.timeoutMs = cfg.cloudflare.timeoutMs;
  cfg.retries = cfg.cloudflare.retries;
  const log = d.log || console.log;
  return {
    log,
    now: d.now || (() => Date.now()),
    discord: d.discord || createDiscord(env.DISCORD_TOKEN, log),
    game: d.game || require('./game'),
    store: d.store || createStore(env.DB),
  };
}

async function registerCommands(d, env) {
  const r = await d.discord.putCommands(env.DISCORD_APP_ID, S.COMMANDS);
  const names = d.discord.ok(r) && Array.isArray(r.data) ? r.data.map(c => `/${c.name}${c.default_member_permissions ? ' (perm ' + c.default_member_permissions + ')' : ''}`).join(', ') : '';
  await d.store.event('commands', d.discord.ok(r) ? `uploaded v${S.COMMANDS_VERSION}: ${names}` :
    `upload failed: HTTP ${r.status} ${JSON.stringify(r.data || {}).slice(0, 300)}`, d.now());
  d.log(d.discord.ok(r) ? `Slash commands uploaded (v${S.COMMANDS_VERSION})` : `❌ Could not upload slash commands: HTTP ${r.status} ${(r.data && r.data.message) || ''}`);
  return d.discord.ok(r);
}

const emptySummary = () => ({ guilds: 0, commands: 0, registered: 0, refreshed: 0, held: 0, renamed: 0, leaderboards: 0, problems: [] });

// ---------------------------------------------------------------- slash commands

async function handleRequest(request, env, ctx, overrides) {
  if (request.method !== 'POST') {
    if (new URL(request.url).pathname === '/selftest') return json(await selfTest());
    if (new URL(request.url).pathname === '/whoami') {       // the bot's public profile, as Discord stores it
      const r = await deps(env, overrides).discord.me();
      const u = r.data || {};
      return json({ status: r.status, id: u.id, username: u.username, global_name: u.global_name, discriminator: u.discriminator });
    }
    return new Response('AION 2 GS/CP bot is running.');
  }
  const d = deps(env, overrides);
  const body = await request.text();
  const ok = await verify(env.DISCORD_PUBLIC_KEY, request.headers.get('x-signature-ed25519'), request.headers.get('x-signature-timestamp'), body, d.log);
  if (!ok) {
    d.log('Rejected a request with an invalid signature');
    ctx.waitUntil(d.store.event('bad-signature', request.headers.get('x-signature-timestamp') ? 'signed, but not by this app' : 'no signature', d.now()));
    return new Response('invalid request signature', { status: 401 });
  }

  const i = JSON.parse(body);
  ctx.waitUntil(d.store.event(i.type === 1 ? 'ping' : 'interaction',
    i.type === 1 ? 'Discord checked the endpoint URL' : `${(i.data && i.data.name) || '?'} ${JSON.stringify((i.data && i.data.options) || []).slice(0, 300)}`, d.now()));
  if (i.type === 1) {                                     // PING: Discord checking the URL when you save it
    ctx.waitUntil(registerCommands(d, env).catch(err => d.log('❌ ' + err.message)));
    return json({ type: 1 });
  }
  if (i.type === 2 && i.data && S.NAMES.includes(i.data.name)) {
    if (!i.guild_id || !i.member) return json({ type: 4, data: { content: 'Use this command in a server.', flags: EPHEMERAL } });
    const { cmd, ephemeral } = S.toCommand(i.data);
    // Static answers go back in one step; no follow-up needed.
    if (cmd.type === 'slash-help') {
      let regId = null;
      try { const g = (await d.store.load()).state.guilds[i.guild_id]; regId = g && g.registerChannelId; } catch { /* help still works */ }
      return json({ type: 4, data: { embeds: [S.slashHelpEmbed(regId, S.canManage(i.member))], flags: EPHEMERAL } });
    }
    if (cmd.type === 'error') return json({ type: 4, data: { content: '❌ ' + cmd.error, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });
    ctx.waitUntil(handleInteraction(i, cmd, d, env).catch(err => d.log('❌ slash command failed: ' + (err.stack || err))));
    return json({ type: 5, data: ephemeral ? { flags: EPHEMERAL } : {} });   // "Bot is thinking..."
  }
  return json({ type: 4, data: { content: 'Unknown command.', flags: EPHEMERAL } });
}

async function handleInteraction(i, cmd, d, env) {
  const { discord, game, store, log } = d;
  const now = d.now();
  const appId = env.DISCORD_APP_ID || i.application_id;
  let replied = false;
  const say = async (text, _emoji, embeds) => {
    replied = true;
    const body = { content: text || '', embeds: embeds || [], allowed_mentions: { parse: [] } };
    // Discord may not have registered our "thinking..." answer yet ("Unknown Webhook"): wait and retry.
    let r;
    for (let attempt = 1; attempt <= 6; attempt++) {
      r = await discord.editOriginal(appId, i.token, body);
      if (r.status !== 404) break;
      await new Promise(res => setTimeout(res, 300 * attempt));
    }
    if (!discord.ok(r)) {
      log(`❌ reply failed: HTTP ${r.status}`);
      await store.event('reply-failed', `HTTP ${r.status} ${(r.data && r.data.message) || ''}`, d.now());
    }
  };

  try {
    if (cmd.type === 'slash-help') return await say(null, null, [S.slashHelpEmbed(null)]);

    const { state } = await store.load();
    const before = Ops.clone(state);
    const gid = i.guild_id;
    const g = state.guilds[gid] = state.guilds[gid] || B.newGuild();
    g.settings = { ...cfg.defaults, ...g.settings };

    const [gi, ch] = await Promise.all([discord.guild(gid), discord.channels(gid)]);
    if (!discord.ok(gi) || !discord.ok(ch)) return await say(`⚠️ I can't read this server's info (HTTP ${gi.status}/${ch.status}). Check my permissions.`);
    const guild = gi.data, channels = ch.data.filter(c => B.TEXT_CHANNELS.has(c.type));
    const find = (id, name) => B.findChannel(channels, id, name);
    const tag = `[${guild.name || gid}]`;
    const user = i.member.user;
    const m = { id: i.id, author: user, member: i.member, channelId: i.channel_id };
    const summary = emptySummary();

    await B.handleOne({ discord, game, state, g, guild, channels, m, cmd, say, tag, log, now, summary, botId: appId, instant: true });

    if (cmd.type === 'register' || cmd.type === 'remove' || cmd.type === 'set' || cmd.type === 'setup') {
      // The bot user's ID is the application ID.
      await B.updateGuild({ discord, state, botId: appId, gl: { id: gid, name: guild.name || gid }, g, guild, find, tag, log,
        dryRun: false, now, summary, only: new Set([user.id, cmd.target].filter(Boolean)), maxRenames: 2 });
    }
    const op = Ops.diff(before, state, gid);
    if (op) await store.addOp(op, now);
    log(`${tag} /gscp ${cmd.type} by ${user.username}${summary.registered ? ' (registered)' : ''}${summary.renamed ? ', renamed' : ''}`);
  } catch (err) {
    log('❌ slash command error: ' + (err.stack || err));
    await store.event('error', err.stack || String(err), d.now());
    if (!replied) await say('⚠️ Something went wrong. Please try again in a minute.');
  }
}

/** Make the bot's username and display name match cfg.botName (the Developer Portal can't set the display name). */
async function syncProfile(d) {
  const { discord, store } = d;
  if (!discord.me || !discord.updateMe) return true;
  const me = await discord.me();
  if (!discord.ok(me)) { await store.event('profile', `couldn't read the bot profile: HTTP ${me.status}`, d.now()); return false; }
  const want = cfg.botName, u = me.data;
  const patch = {};
  if (u.username !== want) patch.username = want;
  if (u.global_name && u.global_name !== want) patch.global_name = null;   // a display name hides the username everywhere
  if (!Object.keys(patch).length) { await store.event('profile', `already "${want}"`, d.now()); return true; }
  const r = await discord.updateMe(patch);
  await store.event('profile', `was username "${u.username}", display name "${u.global_name || ''}" -> ${discord.ok(r) ? 'updated' : `HTTP ${r.status} ${JSON.stringify(r.data || {}).slice(0, 200)}`}`, d.now());
  return discord.ok(r);
}

// ---------------------------------------------------------------- timer

async function runCron(env, overrides) {
  const d = deps(env, overrides);
  const { discord, game, store, log } = d;
  const t0 = d.now(), owner = 'run-' + t0 + '-' + Math.random().toString(36).slice(2, 8);
  if (!(await store.lock(owner, t0, 4 * 60 * 1000))) { log('Another run is still going; skipping this one'); return null; }
  try {
    const { state, maxOp } = await store.load();
    if (state.commandsVersion !== S.COMMANDS_VERSION && (await registerCommands(d, env))) state.commandsVersion = S.COMMANDS_VERSION;
    if (cfg.botName && state.botName !== cfg.botName && (await syncProfile(d))) state.botName = cfg.botName;
    log(`===== AION 2 GS/CP bot (Cloudflare) ${new Date(t0).toISOString()} =====`);
    const s = await B.run({ discord, game, state, log, now: t0, limits: cfg.cloudflare.limits });
    await store.save(state, maxOp, d.now());
    await store.event('timer', `${s.guilds} server(s), ${s.commands} typed command(s), ${s.refreshed} refreshed, ${s.renamed} renamed` +
      (s.problems.length ? ` | problems: ${s.problems.join('; ')}` : ''), d.now());
    log(`===== DONE in ${((d.now() - t0) / 1000).toFixed(1)}s: ${s.guilds} server(s) | ${s.commands} command(s), ${s.registered} new | ` +
      `${s.refreshed} refreshed, ${s.held} held | ${s.renamed} renamed | ${s.leaderboards} leaderboard(s) =====`);
    return s;
  } finally {
    await store.unlock(owner);
  }
}

module.exports = { handleRequest, handleInteraction, runCron, createStore, verify, registerCommands };
