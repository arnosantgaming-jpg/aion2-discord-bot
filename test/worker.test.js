'use strict';
// Cloudflare Worker version: signed slash commands, instant rename, timer runs, D1 storage.
const test = require('node:test');
const assert = require('node:assert');
const app = require('../src/app');
const Ops = require('../src/ops');
const S = require('../src/slash');
const { newGuild } = require('../src/bot');
const { fakeDiscord, fakeGame, msg } = require('./fakes');

// ---------- D1 stand-in on SQLite (bun:sqlite or node:sqlite) ----------
function openSqlite() {
  try { const { Database } = require('bun:sqlite'); return new Database(':memory:'); } catch {}
  const { DatabaseSync } = require('node:sqlite'); return new DatabaseSync(':memory:');
}
function fakeD1() {
  const db = openSqlite();
  const stmt = (sql, params = []) => ({
    bind: (...p) => stmt(sql, p),
    first: async () => db.prepare(sql).get(...params) || null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: db.prepare(sql).run(...params).changes } }),
  });
  return { prepare: sql => stmt(sql), batch: async list => { for (const s of list) await s.run(); }, raw: db };
}

// ---------- signed requests ----------
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function keys() {
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  return { kp, publicHex: toHex(await crypto.subtle.exportKey('raw', kp.publicKey)) };
}
async function signed(kp, payload, { tamper = false } = {}) {
  const body = JSON.stringify(payload), ts = String(Math.floor(Date.now() / 1000));
  const sig = toHex(await crypto.subtle.sign({ name: 'Ed25519' }, kp.privateKey, new TextEncoder().encode(ts + body)));
  return new Request('https://bot.example/', {
    method: 'POST', body: tamper ? body.replace('gscp', 'gscx') : body,
    headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts, 'content-type': 'application/json' },
  });
}
function fakeCtx() {
  const jobs = [];
  return { waitUntil: p => jobs.push(p), done: () => Promise.all(jobs) };
}

// ---------- a small server ----------
const BOT = '100000000000000000';
const ADMIN = { id: '111111111111111111', username: 'arno' };
const MEMBER = { id: '222222222222222222', username: 'flora' };
const OWNER = { id: '999999999999999999', username: 'boss' };

function world() {
  const reg = { id: 'C1', name: 'gscp-register', messages: [] };
  const lb = { id: 'C2', name: 'gscp-leaderboard', messages: [] };
  const guild = {
    id: 'G1', name: 'Arno Gaming', owner: OWNER.id,
    roles: [
      { id: 'G1', position: 0, permissions: '0' },
      { id: 'R_OFFICER', position: 3, permissions: String(1 << 5) },
      { id: 'R_BOT', position: 5, permissions: '0' },
    ],
    channels: [reg, lb],
    members: {
      [BOT]: { username: 'GS/CP Tracker', roles: ['R_BOT'] },
      [ADMIN.id]: { username: ADMIN.username, roles: ['R_OFFICER'] },
      [MEMBER.id]: { username: MEMBER.username, roles: [] },
      [OWNER.id]: { username: OWNER.username, roles: [] },
    },
  };
  const game = fakeGame({
    'as|siel|arno': { id: 'ID_ARNO', name: 'Arno', gs: 2323, cp: 112046 },
    'as|siel|flora': { id: 'ID_FLORA', name: 'flora', gs: 2100, cp: 102099 },
  });
  const discord = fakeDiscord({ guilds: [guild] });
  const D1 = fakeD1();
  let clock = 1e12;
  const over = { discord, game, log: () => {}, now: () => clock, store: app.createStore(D1) };
  return { reg, lb, guild, game, discord, D1, over, tick: ms => { clock += ms; }, store: over.store };
}

function interaction(user, data, extra = {}) {
  return {
    type: 2, id: 'I' + Math.random(), application_id: BOT, token: 'tok-' + user.id, guild_id: 'G1',
    member: { user: { id: user.id, username: user.username }, roles: extra.roles || [] },
    data: { name: 'gscp', ...data },
  };
}
const register = (region, server, ign) => ({ options: [{ type: 1, name: 'register', options: [
  { name: 'region', value: region }, { name: 'server', value: server }, { name: 'ign', value: ign }] }] });

async function send(w, env, kp, payload) {
  const ctx = fakeCtx();
  const res = await app.handleRequest(await signed(kp, payload), env, ctx, w.over);
  await ctx.done();
  return res;
}

// ---------- tests ----------

test('requests without a valid Discord signature are rejected', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  const res = await app.handleRequest(await signed(kp, { type: 1 }, { tamper: false }), env, fakeCtx(), w.over);
  assert.equal(res.status, 200);
  const bad = await app.handleRequest(await signed(kp, interaction(MEMBER, register('as', 'siel', 'flora')), { tamper: true }), env, fakeCtx(), w.over);
  assert.equal(bad.status, 401);
  const none = await app.handleRequest(new Request('https://bot.example/', { method: 'POST', body: '{}' }), env, fakeCtx(), w.over);
  assert.equal(none.status, 401);
});

test('PING answers PONG and uploads the slash commands', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const res = await send(w, { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT }, kp, { type: 1 });
  assert.deepEqual(await res.json(), { type: 1 });
  assert.equal(w.discord.commandUploads.length, 1);
  assert.equal(w.discord.commandUploads[0].commands[0].name, 'gscp');
});

test('/gscp register: answers at once, renames the member and posts the leaderboard right away', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  const res = await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora')));
  assert.deepEqual(await res.json(), { type: 5, data: { flags: 64 } }, 'only the user sees the reply');

  const reply = w.discord.interactionReplies[0].body.content;
  assert.match(reply, /✅ Registered \*\*flora\*\*.*CP \*\*102,099\*\*.*now/);
  assert.deepEqual(w.discord.renames, [['G1', MEMBER.id, 'flora | GS 2100 | CP 102.1k']], 'renamed instantly');
  assert.equal(w.discord.sent.length, 1, 'leaderboard posted');

  // Saved as a change record; the next load sees it.
  const { state } = await w.store.load();
  assert.deepEqual(state.guilds.G1.members[MEMBER.id].key, 'as|siel|flora');
  assert.ok(state.guilds.G1.leaderboardMessageId, 'leaderboard message remembered');
});

test('/gscp register validates input and protects other members\' characters', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  const bad = await (await send(w, env, kp, interaction(MEMBER, register('as', 'si3l', 'flora')))).json();
  assert.equal(bad.type, 4, 'input errors answer in one step');
  assert.match(bad.data.content, /doesn't look like a server name/);
  await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'Nobody')));
  assert.match(w.discord.interactionReplies.pop().body.content, /Couldn't find \*\*Nobody\*\*/);
  await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora')));
  await send(w, env, kp, interaction(ADMIN, register('as', 'siel', 'flora')));
  assert.match(w.discord.interactionReplies.pop().body.content, /already registered by <@222222222222222222>/);
});

test('admin-only settings; ephemeral replies; help', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  const setNick = on => ({ name: 'gscp-admin', options: [{ type: 2, name: 'set', options: [{ type: 1, name: 'nicknames', options: [{ name: 'enabled', value: on }] }] }] });

  const r1 = await send(w, env, kp, interaction(MEMBER, setNick(false)));
  assert.deepEqual(await r1.json(), { type: 5, data: { flags: 64 } }, 'only the user sees it');
  assert.match(w.discord.interactionReplies.pop().body.content, /Only members with \*\*Manage Server\*\*/);

  await send(w, env, kp, interaction(ADMIN, setNick(false), { roles: ['R_OFFICER'] }));
  assert.match(w.discord.interactionReplies.pop().body.content, /Nicknames turned \*\*off\*\*/);
  assert.equal((await w.store.load()).state.guilds.G1.settings.nicknames, false);

  const h = await send(w, env, kp, interaction(MEMBER, { options: [{ type: 1, name: 'help' }] }));
  const hj = await h.json();
  assert.equal(hj.type, 4, 'help answers in one step');
  assert.equal(hj.data.flags, 64);
  assert.match(hj.data.embeds[0].title, /commands/);
});

test('timer run folds in slash-command changes, refreshes, and saves', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora')));
  assert.equal(w.D1.raw.prepare('SELECT COUNT(*) AS n FROM ops').get().n, 1);

  w.tick(300000); w.game.chars['as|siel|flora'].cp = 104500;
  const s = await app.runCron(env, w.over);
  assert.equal(s.refreshed, 1);
  assert.equal(w.D1.raw.prepare('SELECT COUNT(*) AS n FROM ops').get().n, 0, 'change records folded into the saved state');
  assert.equal(w.guild.members[MEMBER.id].nick, 'flora | GS 2100 | CP 104.5k');
  assert.equal(w.discord.edits.length, 1, 'leaderboard edited, not reposted');
  assert.equal(w.discord.commandUploads.length, 1, 'commands uploaded once');
  await app.runCron(env, w.over);
  assert.equal(w.discord.commandUploads.length, 1, 'not uploaded again');

  // Typed !gscp messages still work through the timer.
  w.reg.messages.push(msg(ADMIN, '!gscp as siel Arno'));
  w.tick(300000);
  const s2 = await app.runCron(env, w.over);
  assert.equal(s2.registered, 1);
  assert.equal(w.guild.members[ADMIN.id].nick, 'Arno | GS 2323 | CP 112k');
});

test('a slash command during a timer run is not lost', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  // Register Flora in the middle of a timer run (after it loaded the state, before it saved).
  const realRefresh = w.game.stats;
  let fired = false;
  await send(w, env, kp, interaction(ADMIN, register('as', 'siel', 'Arno')));
  w.game.stats = async (...a) => {
    if (!fired) { fired = true; await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora'))); }
    return realRefresh(...a);
  };
  await app.runCron(env, w.over);
  const { state } = await w.store.load();
  assert.ok(state.guilds.G1.members[MEMBER.id], 'Flora kept');
  assert.ok(state.guilds.G1.members[ADMIN.id], 'Arno kept');
});

test('only one timer run at a time', async () => {
  const w = world();
  const env = { DISCORD_APP_ID: BOT };
  assert.equal(await w.store.lock('a', w.over.now(), 60000), true);
  assert.equal(await app.runCron(env, w.over), null, 'skipped while locked');
  await w.store.unlock('a');
  assert.ok(await app.runCron(env, w.over));
});

test('limits: refresh stalest first, cap renames', async () => {
  const w = world();
  const env = { DISCORD_APP_ID: BOT };
  const st = { v: 1, guilds: { G1: { ...newGuild(), members: {} } }, chars: {} };
  for (let n = 0; n < 20; n++) {
    const uid = String(500000000000000000n + BigInt(n));
    w.guild.members[uid] = { username: 'u' + n, roles: [] };
    w.game.chars[`as|siel|c${n}`] = { id: 'ID' + n, name: 'C' + n, gs: 2000, cp: 100000 + n };
    st.guilds.G1.members[uid] = { key: `as|siel|c${n}`, registeredAt: 1 };
    st.chars[`as|siel|c${n}`] = { region: 'as', server: 'siel', ign: 'C' + n, ref: { id: 'ID' + n, serverId: '1501' }, gs: 2000, cp: 100000 + n, status: 'ok', updatedAt: n };
  }
  await w.store.save(st, 0, 1);
  const s = await app.runCron(env, w.over);
  assert.equal(s.refreshed, 15, 'refresh limit');
  assert.equal(s.renamed, 8, 'rename limit');
  const { state } = await w.store.load();
  assert.equal(state.chars['as|siel|c19'].updatedAt, 19, 'freshest ones wait for the next run');
});

test('ops: diff + apply round-trip, never overwrite newer stats', () => {
  const a = { guilds: { G: { ...newGuild() } }, chars: {} };
  const b = Ops.clone(a);
  b.guilds.G.members.U = { key: 'k', registeredAt: 5 };
  b.guilds.G.settings.nicknames = false;
  b.guilds.G.leaderboardMessageId = 'M';
  b.chars.k = { cp: 1, updatedAt: 10 };
  const op = Ops.diff(a, b, 'G');
  assert.equal(Ops.diff(a, a, 'G'), null);
  const c = Ops.apply(Ops.clone(a), [op], newGuild);
  assert.deepEqual(c, b);
  const newer = Ops.clone(b); newer.chars.k = { cp: 2, updatedAt: 20 };
  Ops.apply(newer, [op], newGuild);
  assert.equal(newer.chars.k.cp, 2);
});

test('slash command definitions are valid for Discord', () => {
  const walk = (opts, depth) => {
    for (const o of opts || []) {
      assert.match(o.name, /^[a-z0-9-]{1,32}$/);
      assert.ok(o.description.length >= 1 && o.description.length <= 100, o.name);
      walk(o.options, depth + 1);
    }
  };
  walk(S.COMMANDS, 0);
});

test('old #gscs-* channel names still work', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  w.reg.name = 'gscs-register'; w.lb.name = 'gscs-leaderboard';
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora')));
  assert.equal(w.discord.sent[0].cid, 'C2', 'leaderboard posted in #gscs-leaderboard');
  w.reg.messages.push(msg(ADMIN, '!gscp as siel Arno'));
  const s = await app.runCron(env, w.over);
  assert.equal(s.registered, 1, 'typed sign-up read from #gscs-register');
});

test('admin log channel records sign-ups and removals; guide is posted once and refreshed in place', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  w.guild.channels.push({ id: '303', name: 'mod-log', messages: [] }, { id: '404', name: '🔄・aion2-sync', messages: [] });
  const set = (name, options) => ({ name: 'gscp-admin', options: [{ type: 2, name: 'set', options: [{ type: 1, name, options }] }] });

  await send(w, env, kp, interaction(MEMBER, set('log-channel', [{ name: 'channel', value: '303' }])));
  assert.match(w.discord.interactionReplies.pop().body.content, /Only members with/, 'admins only');
  await send(w, env, kp, interaction(ADMIN, set('log-channel', [{ name: 'channel', value: '303' }]), { roles: ['R_OFFICER'] }));
  assert.match(w.discord.interactionReplies.pop().body.content, /logged in <#303>/);

  await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora')));
  const logs = () => w.discord.sent.filter(x => x.cid === '303').map(x => x.body.content);
  assert.match(logs()[0], /📝 <@222222222222222222> registered \*\*flora\*\* \(siel, Asia\) · GS 2,100 · CP 102,099/);
  assert.deepEqual(w.discord.sent.find(x => x.cid === '303').body.allowed_mentions, { parse: [] }, 'nobody gets pinged');
  await send(w, env, kp, interaction(MEMBER, { options: [{ type: 1, name: 'remove' }] }));
  assert.match(logs()[1], /🗑️ <@222222222222222222> unregistered \(\*\*flora\*\*\)/);

  await send(w, env, kp, interaction(ADMIN, set('guide-channel', [{ name: 'channel', value: '404' }]), { roles: ['R_OFFICER'] }));
  assert.match(w.discord.interactionReplies.pop().body.content, /Guide posted in <#404>/);
  const guide = w.discord.sent.filter(x => x.cid === '404');
  assert.equal(guide.length, 1);
  assert.match(guide[0].body.embeds[0].title, /How to use/);
  assert.match(guide[0].body.embeds[0].description, /Use the commands in <#C1>/, 'points at the register channel');
  assert.match(guide[0].body.embeds[0].description, /Leaderboard:\*\* <#C2>/, 'and the leaderboard channel');
  // Turning the leaderboard off updates the guide by itself.
  await send(w, env, kp, interaction(ADMIN, set('leaderboard', [{ name: 'enabled', value: false }]), { roles: ['R_OFFICER'] }));
  const lastGuide = w.discord.edits.filter(e => e.cid === '404').pop();
  assert.ok(lastGuide, 'guide edited after leaderboard change');
  assert.doesNotMatch(lastGuide.body.embeds[0].description, /Leaderboard/);
  await send(w, env, kp, interaction(ADMIN, set('leaderboard', [{ name: 'enabled', value: true }]), { roles: ['R_OFFICER'] }));
  await send(w, env, kp, interaction(ADMIN, set('guide-channel', [{ name: 'channel', value: '404' }]), { roles: ['R_OFFICER'] }));
  assert.equal(w.discord.sent.filter(x => x.cid === '404').length, 1, 'second time edits the same post');

  // Turning the log off.
  await send(w, env, kp, interaction(ADMIN, set('log-channel', []), { roles: ['R_OFFICER'] }));
  assert.match(w.discord.interactionReplies.pop().body.content, /Admin log turned \*\*off\*\*/);
});

test('reply retries while Discord has not registered the "thinking..." answer yet', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  const real = w.discord.editOriginal; let fails = 2;
  w.discord.editOriginal = async (...a) => (fails-- > 0 ? { status: 404, data: { message: 'Unknown Webhook' } } : real(...a));
  await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora')));
  assert.match(w.discord.interactionReplies[0].body.content, /✅ Registered/);
});

test('admin commands live in /gscp-admin, hidden from members; help hides the admin section', async () => {
  const [member, admin] = S.COMMANDS;
  assert.equal(member.name, 'gscp');
  assert.deepEqual(member.options.map(o => o.name), ['register', 'stats', 'remove', 'help']);
  assert.ok(!member.default_member_permissions, 'members see /gscp');
  assert.equal(admin.name, 'gscp-admin');
  assert.equal(admin.default_member_permissions, String(1 << 5), 'only Manage Server sees /gscp-admin');

  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  const help = async perms => {
    const it = interaction(MEMBER, { options: [{ type: 1, name: 'help' }] });
    it.member.permissions = perms;
    return (await (await send(w, env, kp, it)).json()).data.embeds[0].fields.map(f => f.name).join(' | ');
  };
  assert.doesNotMatch(await help('0'), /Admins/);
  assert.match(await help(String(1 << 5)), /Admins/);

  // Even if a member reaches settings (typed command), they're refused.
  await send(w, env, kp, interaction(MEMBER, { name: 'gscp-admin', options: [{ type: 1, name: 'settings' }] }));
  assert.match(w.discord.interactionReplies.pop().body.content, /Only members with \*\*Manage Server\*\*/);
  await send(w, env, kp, interaction(ADMIN, { name: 'gscp-admin', options: [{ type: 1, name: 'settings' }] }, { roles: ['R_OFFICER'] }));
  assert.match(w.discord.interactionReplies.pop().body.content, /\*\*Settings\*\*/);
});

test('/gscp-admin register: admins register someone else, renamed at once and logged', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  w.guild.channels.push({ id: '303', name: 'mod-log', messages: [] });
  const adminReg = (by, roles) => interaction(by, { name: 'gscp-admin', options: [{ type: 1, name: 'register', options: [
    { name: 'member', value: MEMBER.id }, { name: 'region', value: 'as' }, { name: 'server', value: 'siel' }, { name: 'ign', value: 'flora' }] }] }, { roles });

  await send(w, env, kp, interaction(ADMIN, { name: 'gscp-admin', options: [{ type: 2, name: 'set', options: [{ type: 1, name: 'log-channel', options: [{ name: 'channel', value: '303' }] }] }] }, { roles: ['R_OFFICER'] }));
  await send(w, env, kp, adminReg(OWNER, []));      // owner counts as admin
  w.discord.interactionReplies.length = 0;

  // A member can't register someone else.
  const w2 = world();
  await send(w2, env, kp, interaction(MEMBER, { name: 'gscp-admin', options: [{ type: 1, name: 'register', options: [
    { name: 'member', value: ADMIN.id }, { name: 'region', value: 'as' }, { name: 'server', value: 'siel' }, { name: 'ign', value: 'Arno' }] }] }));
  assert.match(w2.discord.interactionReplies.pop().body.content, /Only members with \*\*Manage Server\*\*/);

  const { state } = await w.store.load();
  assert.equal(state.guilds.G1.members[MEMBER.id].key, 'as|siel|flora', 'registered for Flora');
  assert.equal(state.guilds.G1.members[MEMBER.id].by, OWNER.id);
  assert.ok(!state.guilds.G1.members[OWNER.id], 'not for the admin');
  assert.equal(w.guild.members[MEMBER.id].nick, 'flora | GS 2100 | CP 102.1k', 'Flora renamed right away');
  const log = w.discord.sent.filter(x => x.cid === '303').pop().body.content;
  assert.match(log, /📝 <@999999999999999999> registered <@222222222222222222> as \*\*flora\*\*/);
});

test('/gscp stats: every section renders; private by default, share posts publicly; member option', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  const stats = opts => ({ options: [{ type: 1, name: 'stats', options: opts }] });

  let res = await send(w, env, kp, interaction(MEMBER, stats([])));
  assert.match(w.discord.interactionReplies.pop().body.content, /aren't registered/);
  await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora')));

  res = await send(w, env, kp, interaction(MEMBER, stats([])));
  assert.deepEqual(await res.json(), { type: 5, data: { flags: 64 } });
  let e = w.discord.interactionReplies.pop().body.embeds[0];
  assert.match(e.title, /flora — Gladiator · Lv\. 45/);
  assert.match(e.fields[0].value, /\*\*STR\*\* 120 — Attack \+5/);
  assert.equal(w.game.calls.gear || 0, 0, 'overview needs no equipment call');

  const expect = { daevanion: /Nezekan/, equipment: /Main hand\*\* Dragon Lord Greatsword \+15 ★4/, arcana: /Chalice of Vigor \+5/,
    skills: /✅ Keen Strike — Lv\. 12/, 'pet-wings': /Little Ghost — Lv\. 3/, skins: /Lazy Day Pajamas/, titles: /Unbound by Genus/ };
  for (const [section, re] of Object.entries(expect)) {
    await send(w, env, kp, interaction(MEMBER, stats([{ name: 'section', value: section }])));
    e = w.discord.interactionReplies.pop().body.embeds[0];
    assert.match(JSON.stringify(e.fields), re, section);
    for (const f of e.fields) assert.ok(f.value.length <= 1024 && f.name.length <= 256, section + ' within Discord limits');
  }
  assert.ok(!/Wrath Wave/.test(JSON.stringify(e)), 'unlearned skills hidden');

  // No stats channel: shared card is posted where the command was used.
  const shared = interaction(ADMIN, stats([{ name: 'member', value: MEMBER.id }, { name: 'share', value: true }]));
  shared.channel_id = 'C1';
  await send(w, env, kp, shared);
  assert.match(w.discord.interactionReplies.pop().body.content, /Shared in <#C1>/);
  assert.match(w.discord.sent.filter(x => x.cid === 'C1').pop().body.embeds[0].description, /<@222222222222222222>/);
});

test('channels with emoji prefixes are found; shared stats go to the stats channel', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  w.reg.name = '📝・gscp-register'; w.lb.name = '🏆・gscp-leaderboard';
  w.guild.channels.push({ id: '505', name: '📊・gscp-stats', messages: [] });
  await send(w, env, kp, interaction(MEMBER, register('as', 'siel', 'flora')));
  assert.equal(w.discord.sent[0].cid, 'C2', 'leaderboard found by its emoji name');

  const res = await send(w, env, kp, interaction(MEMBER, { options: [{ type: 1, name: 'stats', options: [{ name: 'section', value: 'skills' }, { name: 'share', value: true }] }] }));
  assert.deepEqual(await res.json(), { type: 5, data: { flags: 64 } }, 'the confirmation is private');
  assert.match(w.discord.interactionReplies.pop().body.content, /Shared in <#505>/);
  const post = w.discord.sent.filter(x => x.cid === '505').pop();
  assert.match(post.body.embeds[0].footer.text, /Shared by flora_member|Shared by /);
});

test('timer edits the guide post once when its text changes (e.g. a stats channel appears)', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  w.guild.channels.push({ id: '404', name: '🔄・aion2-sync', messages: [] });
  await send(w, env, kp, interaction(ADMIN, { name: 'gscp-admin', options: [{ type: 2, name: 'set', options: [{ type: 1, name: 'guide-channel', options: [{ name: 'channel', value: '404' }] }] }] }, { roles: ['R_OFFICER'] }));
  const guideEdits = () => w.discord.edits.filter(e => e.cid === '404').length;
  await app.runCron(env, w.over); w.tick(400000);
  assert.equal(guideEdits(), 0, 'unchanged guide is left alone');
  w.guild.channels.push({ id: '505', name: '📊・gscp-stats', messages: [] });
  await app.runCron(env, w.over); w.tick(400000);
  assert.equal(guideEdits(), 1, 'edited once');
  assert.match(JSON.stringify(w.discord.edits.filter(e => e.cid === '404').pop()), /<#505>/);
  await app.runCron(env, w.over);
  assert.equal(guideEdits(), 1, 'not again');
});

test('/gscp-admin setup creates only the missing channels, read-only where it should, and posts the guide', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  w.guild.channels.splice(1, 1);                       // no leaderboard channel; register (C1) exists, no stats
  w.reg.overwrites = [{ id: 'G1', type: 0, allow: '0', deny: String(1 << 10) }];   // hidden from @everyone
  const setup = () => interaction(ADMIN, { name: 'gscp-admin', options: [{ type: 1, name: 'setup' }] }, { roles: ['R_OFFICER'] });

  await send(w, env, kp, interaction(MEMBER, { name: 'gscp-admin', options: [{ type: 1, name: 'setup' }] }));
  assert.match(w.discord.interactionReplies.pop().body.content, /Manage Server/, 'members cannot');

  await send(w, env, kp, setup());
  const reply = w.discord.interactionReplies.pop().body.content;
  assert.match(reply, /Created <#\d+>, <#\d+>/);
  assert.match(reply, /Using <#C1>/);
  assert.match(reply, /Opened <#C1> to everyone/);
  const ev = w.reg.overwrites.find(o => o.id === 'G1');
  assert.equal(BigInt(ev.deny) & (1n << 10n), 0n, 'no longer hidden');
  assert.ok(BigInt(ev.allow) & (1n << 31n), 'slash commands allowed');
  const names = w.guild.channels.map(c => c.name);
  assert.ok(names.includes('🏆・gscp-leaderboard') && names.includes('📊・gscp-stats'), names.join());
  assert.ok(!names.includes('🏆 GS / CP'), 'joins the existing channels instead of making a category');
  const lb = w.guild.channels.find(c => c.name === '🏆・gscp-leaderboard');
  assert.equal(lb.overwrites[0].deny !== '0', true, 'members cannot post in the leaderboard');
  assert.ok(lb.overwrites.some(o => o.id === BOT), 'the bot can');
  assert.ok(w.discord.sent.some(x => x.cid === 'C1' && x.body.embeds[0].title.includes('How to use')), 'guide posted in register');

  const { state } = await w.store.load();
  assert.equal(state.guilds.G1.leaderboardChannelId, lb.id);
  assert.ok(state.guilds.G1.statsChannelId);

  const before = w.guild.channels.length;
  await send(w, env, kp, setup());
  assert.match(w.discord.interactionReplies.pop().body.content, /All channels already exist/);
  assert.equal(w.guild.channels.length, before, 'second run creates nothing');
});

test('/gscp-admin setup without Manage Channels explains what to do', async () => {
  const w = world(); const { kp, publicHex } = await keys();
  const env = { DISCORD_PUBLIC_KEY: publicHex, DISCORD_APP_ID: BOT };
  w.discord = Object.assign(w.discord, { createChannel: async () => ({ status: 403, data: { message: 'Missing Permissions' } }) });
  w.guild.channels.length = 0;
  await send(w, env, kp, interaction(OWNER, { name: 'gscp-admin', options: [{ type: 1, name: 'setup' }] }));
  assert.match(w.discord.interactionReplies.pop().body.content, /Manage Channels/);
});
