'use strict';
// One-off: tidy the GS/CP channels with an admin bot (e.g. Santiago).
//   TIDY_TOKEN=<bot token> bun scripts/tidy-channels.js           -> shows the plan, changes nothing
//   TIDY_TOKEN=<bot token> bun scripts/tidy-channels.js --apply   -> does it
// Optional: GUILD_ID=<server id> if the bot is in several servers with GS/CP channels.
//
// What it does:
//   • renames #gscp-register / #gscs-register -> 📝・gscp-register, leaderboard -> 🏆・gscp-leaderboard
//   • creates 📊・gscp-stats (read-only for members; GS/CP Tracker posts shared /gscp stats there)
//   • puts them in the same category as the aion2-sync guide channel (or a new "🏆 GS / CP" category), in order
//   • sets short channel topics

const API = 'https://discord.com/api/v10';
const TOKEN = process.env.TIDY_TOKEN;
const APPLY = process.argv.includes('--apply');
const GSCP_TRACKER = '1560451771602567289';            // the bot that posts the leaderboard / shared stats
const SEP = '・';

const VIEW = 1n << 10n, SEND = 1n << 11n, EMBED = 1n << 14n, HISTORY = 1n << 16n, THREADS = (1n << 35n) | (1n << 36n) | (1n << 38n);
const bare = n => String(n || '').replace(/^[^a-z0-9]+/i, '');

async function api(method, path, body) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(API + path, {
      method,
      headers: { Authorization: 'Bot ' + TOKEN, 'Content-Type': 'application/json', 'X-Audit-Log-Reason': 'Tidy GS/CP channels' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429) { const wait = ((await r.json().catch(() => ({}))).retry_after || 1) * 1000 + 200; await new Promise(res => setTimeout(res, wait)); continue; }
    const data = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) throw new Error(`${method} ${path} -> HTTP ${r.status} ${(data && data.message) || ''}`);
    return data;
  }
  throw new Error('rate limited');
}

async function main() {
  if (!TOKEN) { console.error('Set TIDY_TOKEN to the bot token first.'); process.exit(1); }
  const me = await api('GET', '/users/@me');
  console.log(`Bot: ${me.username} (${me.id})`);

  const guilds = await api('GET', '/users/@me/guilds');
  let pick = null, channels = null;
  for (const g of guilds) {
    if (process.env.GUILD_ID && g.id !== process.env.GUILD_ID) continue;
    const ch = await api('GET', `/guilds/${g.id}/channels`);
    if (ch.some(c => /^gsc[ps]-(register|leaderboard)$/.test(bare(c.name)))) { pick = g; channels = ch; break; }
  }
  if (!pick) { console.error('No server with gscp-register / gscp-leaderboard channels found for this bot.'); process.exit(1); }
  console.log(`Server: ${pick.name} (${pick.id})\n`);

  const find = names => channels.find(c => c.type === 0 && names.includes(bare(c.name)));
  const reg = find(['gscp-register', 'gscs-register']);
  const lb = find(['gscp-leaderboard', 'gscs-leaderboard']);
  const stats = find(['gscp-stats', 'gscs-stats']);
  const guide = channels.find(c => c.type === 0 && /aion2-sync/.test(c.name));
  let category = (guide && guide.parent_id) || (reg && reg.parent_id) || null;

  const plan = [];
  if (!category) plan.push({ what: 'create category "🏆 GS / CP"', key: 'category' });
  const want = [
    [reg, `📝${SEP}gscp-register`, 'Sign up with /gscp register · see your stats with /gscp stats'],
    [lb, `🏆${SEP}gscp-leaderboard`, 'Live GS / CP leaderboard, ranked by Combat Power · updates by itself'],
  ];
  for (const [c, name, topic] of want) {
    if (!c) continue;
    const ch = {};
    if (c.name !== name) ch.name = name;
    if ((c.topic || '') !== topic) ch.topic = topic;
    if (category && c.parent_id !== category) ch.parent_id = category;
    if (Object.keys(ch).length) plan.push({ what: `#${c.name}: ${Object.keys(ch).map(k => k === 'parent_id' ? 'move to category' : `${k} → ${ch[k]}`).join(', ')}`, id: c.id, patch: ch });
  }
  const statsName = `📊${SEP}gscp-stats`;
  const statsTopic = 'Stats people share with /gscp stats share:True';
  if (!stats) plan.push({ what: `create #${statsName} (members read-only, GS/CP Tracker can post)`, key: 'stats' });
  else if (stats.name !== statsName || stats.topic !== statsTopic) plan.push({ what: `#${stats.name}: rename/topic`, id: stats.id, patch: { name: statsName, topic: statsTopic } });
  plan.push({ what: 'order: guide, register, leaderboard, stats', key: 'order' });

  console.log('Found: ' + [guide, reg, lb, stats].map(c => (c ? '#' + c.name : '—')).join(', '));
  for (const p of plan) console.log('• ' + p.what);
  if (!APPLY) { console.log('\nNothing changed. Run again with --apply to do it.'); return; }

  if (!category) category = (await api('POST', `/guilds/${pick.id}/channels`, { name: '🏆 GS / CP', type: 4 })).id;
  for (const p of plan) if (p.patch) await api('PATCH', `/channels/${p.id}`, { ...p.patch, ...(category ? { parent_id: category } : {}) });
  let statsCh = stats;
  if (!stats) {
    statsCh = await api('POST', `/guilds/${pick.id}/channels`, {
      name: statsName, type: 0, topic: statsTopic, parent_id: category,
      permission_overwrites: [
        { id: pick.id, type: 0, allow: String(VIEW | HISTORY), deny: String(SEND | THREADS) },      // @everyone: read only
        { id: GSCP_TRACKER, type: 1, allow: String(VIEW | SEND | EMBED | HISTORY), deny: '0' },       // GS/CP Tracker posts
      ],
    });
  }
  // The guide only joins the order if it already lives in this category (don't drag it out of its own).
  const order = [guide && guide.parent_id === category ? guide : null, reg, lb, statsCh].filter(Boolean);
  const base = Math.min(...order.map(c => c.position || 0));
  // Discord moves one channel into a category per request, then positions can be set together.
  for (const c of order) if (c.parent_id !== category) { await api('PATCH', `/channels/${c.id}`, { parent_id: category }); c.parent_id = category; }
  await api('PATCH', `/guilds/${pick.id}/channels`, order.map((c, i) => ({ id: c.id, position: base + i })));
  console.log(`\n✅ Done. Shared stats now go to #${statsName}.`);
}

main().catch(e => { console.error('❌ ' + e.message); process.exit(1); });
