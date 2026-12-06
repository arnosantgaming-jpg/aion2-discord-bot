'use strict';
// Guided Cloudflare setup. Started by scripts/install.sh (Linux/macOS) or scripts/install.ps1 (Windows),
// or directly:  bun scripts/setup-cloudflare.js   /   node scripts/setup-cloudflare.js
//
// Steps: Cloudflare login -> Discord app ID + public key -> D1 database -> wrangler.toml -> deploy
//        -> bot token (typed into wrangler, never seen by this script) -> next steps.
// Safe to run again: it reuses the database and only changes what you change.
//
// Options: --yes  keep every default without asking (needs DISCORD_APP_ID / DISCORD_PUBLIC_KEY in the
//                 environment or already in wrangler.toml; skips the token step if it's already set)

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TOML = path.join(ROOT, 'wrangler.toml');
const DB_NAME = 'aion2-gscp';
const YES = process.argv.includes('--yes');
const WIN = process.platform === 'win32';
// Manage Nicknames, Manage Channels (for /gscp-admin setup), View Channel, Send Messages, Embed Links, Read History, Add Reactions
const PERMISSIONS = '134302800';

const c = (code, s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const step = s => console.log('\n' + c('1;33', '▶ ' + s));
const ok = s => console.log(c('32', '  ✔ ' + s));
const warn = s => console.log(c('33', '  ! ' + s));
const die = s => { console.error(c('31', '\n✖ ' + s)); process.exit(1); };

// ------------------------------------------------------------------ wrangler

const runner = process.versions.bun ? [process.execPath, 'x', 'wrangler@4'] : ['npx', '--yes', 'wrangler@4'];
function wrangler(args, { inherit = false, input } = {}) {
  const r = spawnSync(runner[0], [...runner.slice(1), ...args], {
    cwd: ROOT, encoding: 'utf8', input,
    shell: WIN && runner[0] === 'npx',          // npx is a .cmd file on Windows; bun.exe runs directly (paths may have spaces)
    stdio: inherit ? 'inherit' : ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  if (r.error) die(`Couldn't run ${runner.join(' ')}: ${r.error.message}`);
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
// wrangler may print a banner first: parse from the first line that starts a JSON value.
const parseJson = s => { const m = s.match(/^\s*[[{]/m); if (!m) return null; try { return JSON.parse(s.slice(m.index)); } catch { return null; } };

// ------------------------------------------------------------------ prompts

// A fresh readline per question, closed right after, so wrangler can use the keyboard in between.
const ask = (q, def = '') => (YES ? Promise.resolve(def) : new Promise(res => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(`  ${q}${def ? c('2', ` [${def}]`) : ''}: `, a => { rl.close(); res(a.trim() || def); });
}));
const yes = async (q, def = true) => { if (YES) return def; const a = (await ask(`${q} (${def ? 'Y/n' : 'y/N'})`)).toLowerCase(); return a ? a.startsWith('y') : def; };

// ------------------------------------------------------------------ wrangler.toml

const read = () => fs.readFileSync(TOML, 'utf8');
const get = (toml, key) => (toml.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm')) || [])[1] || '';
const set = (toml, key, val) => toml.replace(new RegExp(`^(${key}\\s*=\\s*)"[^"]*"`, 'm'), `$1"${val}"`);

async function main() {
  console.log(c('1', '\nAION 2 GS/CP bot — Cloudflare setup'));
  console.log('Free Cloudflare account needed (https://dash.cloudflare.com/sign-up) and a Discord app with a bot');
  console.log('(https://discord.com/developers/applications → New Application → Bot).');
  if (!fs.existsSync(TOML)) die('wrangler.toml not found. Run this from the bot folder.');

  // 1. Cloudflare login
  step('1/6  Cloudflare login');
  let who = wrangler(['whoami']);
  if (/not authenticated|You are not logged in/i.test(who.out) || who.code !== 0) {
    console.log('  A browser window opens: log in to Cloudflare and click Allow.');
    if (wrangler(['login'], { inherit: true }).code !== 0) die('Cloudflare login failed. Run the installer again.');
    who = wrangler(['whoami']);
  }
  const acct = (who.out.match(/associated with the email\s+(\S+)/i) || [])[1];
  ok('Logged in' + (acct ? ` as ${acct}` : ''));

  // 2. Discord app
  step('2/6  Discord application');
  console.log('  Developer Portal → your app → General Information: copy APPLICATION ID and PUBLIC KEY.');
  let toml = read();
  const appId = process.env.DISCORD_APP_ID || await ask('Application ID', get(toml, 'DISCORD_APP_ID'));
  if (!/^\d{17,20}$/.test(appId)) die('That is not an application ID (17–20 digits).');
  const pubKey = process.env.DISCORD_PUBLIC_KEY || await ask('Public key', get(toml, 'DISCORD_PUBLIC_KEY'));
  if (!/^[0-9a-f]{64}$/i.test(pubKey)) die('That is not a public key (64 hex characters).');
  const name = await ask('Worker name', get(toml, 'name') || 'aion2-gscp-bot');
  if (!/^[a-z0-9-]{1,63}$/.test(name)) die('Worker names use lowercase letters, digits and dashes.');
  ok(`App ${appId}, worker "${name}"`);

  // 3. D1 database
  step('3/6  Database');
  const findDb = () => { const l = parseJson(wrangler(['d1', 'list', '--json']).out); return Array.isArray(l) ? l.find(d => d.name === DB_NAME) : null; };
  let db = findDb();
  if (db) ok(`Using existing database "${DB_NAME}"`);
  else {
    const r = wrangler(['d1', 'create', DB_NAME]);
    db = findDb();
    if (!db) die(`Couldn't create the database:\n${r.out}`);
    ok(`Created database "${DB_NAME}"`);
  }
  const dbId = db.uuid || db.id || db.database_id;

  // 4. wrangler.toml
  step('4/6  Saving settings to wrangler.toml');
  toml = set(toml, 'name', name);
  toml = set(toml, 'DISCORD_APP_ID', appId);
  toml = set(toml, 'DISCORD_PUBLIC_KEY', pubKey.toLowerCase());
  toml = set(toml, 'database_id', dbId);
  fs.writeFileSync(TOML, toml);
  ok('Saved');

  // 5. Deploy
  step('5/6  Deploying');
  let dep = wrangler(['deploy']);
  let url = (dep.out.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i) || [])[0];
  if (dep.code !== 0 && /subdomain/i.test(dep.out)) {
    // Brand-new Cloudflare account: wrangler asks you to pick a workers.dev name, which needs the keyboard.
    console.log('  First deploy on this account: Cloudflare asks you to choose your workers.dev name.');
    dep = wrangler(['deploy'], { inherit: true });
    if (dep.code === 0) url = await ask('Paste the https://….workers.dev URL printed above');
  }
  if (dep.code !== 0) die(`Deploy failed:\n${dep.out}`);
  if (!url) {
    warn('Deployed, but no workers.dev URL was printed. Turn on the workers.dev route in the Cloudflare dashboard.');
  } else ok(`Live at ${url}`);
  if (url) {
    try {
      const st = await (await fetch(url + '/selftest')).json();
      const good = Object.values(st).some(v => v && v.verifies && v.rejectsTampered);
      good ? ok('Signature check works') : warn('Self-test looks wrong: ' + JSON.stringify(st));
    } catch { warn('The new URL may take a minute to start answering; that is normal.'); }
  }

  // 6. Bot token (typed into wrangler, which hides it)
  step('6/6  Bot token');
  const secrets = parseJson(wrangler(['secret', 'list', '--format', 'json']).out);
  const hasToken = Array.isArray(secrets) && secrets.some(s => s.name === 'DISCORD_TOKEN');
  if (hasToken) ok('A bot token is already saved');
  if (!hasToken || (!YES && await yes('Replace the saved bot token?', false))) {
    console.log('  Developer Portal → your app → Bot → Reset Token → copy it, then paste it below (it stays hidden).');
    if (wrangler(['secret', 'put', 'DISCORD_TOKEN'], { inherit: true }).code !== 0) die('Saving the token failed. Run the installer again.');
    ok('Token saved (only Cloudflare has it)');
  }

  // Done
  console.log('\n' + c('1;32', '✔ Done! Two last clicks in the Discord Developer Portal:'));
  console.log(`  1. General Information → Interactions Endpoint URL → paste ${c('1', url || 'https://' + name + '.<you>.workers.dev')} → Save Changes.`);
  console.log('     (Discord checks the URL and the bot uploads its /gscp commands.)');
  console.log('  2. Invite the bot to your server:');
  console.log('     ' + c('1', `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot+applications.commands&permissions=${PERMISSIONS}`));
  console.log('  Then: Server Settings → Roles → drag the bot\'s role above your members, and run /gscp help.');
  console.log(c('2', '  Updating later: pull the new code and run this installer again (it keeps your settings).'));
}

main().catch(e => die(e.stack || String(e)));
