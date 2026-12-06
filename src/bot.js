'use strict';
/**
 * One run of the bot (called every ~15 minutes by GitHub Actions):
 *   1. For every server: read new messages in the register channel and handle !gscp commands.
 *   2. Refresh GS/CP for every registered character (once per character, shared by all servers),
 *      with the battleground filter.
 *   3. For every server: update nicknames and the live leaderboard message.
 */
const cfg = require('../config');
const L = require('./lib');
const { guideEmbed } = require('./guide');

const TEXT_CHANNELS = new Set([0, 5]); // text, announcement
const byId = (a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
const fmt = n => (L.isGood(n) ? n.toLocaleString('en-US') : '—');

/** Channel by saved ID, else by name (or one of its older names from config.channelAliases). */
const MANAGE_CHANNELS_HELP = "❌ I need the **Manage Channels** permission to create channels. Server Settings → Roles → my role → " +
  'turn on **Manage Channels**, then run this again. (Or create #gscp-register, #gscp-leaderboard and #gscp-stats yourself; I find them by name.)';

function findChannel(channels, id, name) {
  const aliases = (cfg.channelAliases && cfg.channelAliases[name]) || [];
  const bare = n => String(n || '').replace(/^[^a-z0-9]+/i, '');     // "📝・gscp-register" -> "gscp-register"
  return channels.find(c => c.id === id) || channels.find(c => bare(c.name) === name) || channels.find(c => aliases.includes(bare(c.name)));
}

/** Full command list with examples, as a Discord embed. */
function commandsEmbed(p) {
  const line = (cmd, what, ex) => `**\`${cmd}\`**\n${what}\n↳ e.g. \`${ex}\``;
  return {
    title: '📖 GS/CP bot — all commands',
    color: 0xc9a227,
    description: `Post these in <#REG>. The bot answers within ~15 minutes.\nYou can also mention the bot instead of typing \`${p}\`.`,
    fields: [
      {
        name: '👤 Members',
        value: [
          line(`${p} <region> <server> <IGN>`, 'Register your main character (posting again replaces it).', `${p} as siel Arno`),
          line(`${p} remove`, 'Unregister yourself.', `${p} remove`),
          line(`${p} settings`, "Show this server's settings.", `${p} settings`),
          line(`${p} commands`, 'Show this list.', `${p} commands`),
        ].join('\n\n'),
      },
      {
        name: '🌏 Regions',
        value: '`as` Asia · `eu` Europe · `nae` NA East · `naw` NA West\nIGN capitals matter (`Arno` ≠ `arno`).',
      },
      {
        name: '🛠️ Admins (Manage Server)',
        value: [
          line(`${p} set nicknames on|off`, 'Rename members to IGN | GS | CP, or stop.', `${p} set nicknames on`),
          line(`${p} set leaderboard on|off|#channel`, 'Turn the live leaderboard on/off, or move it.', `${p} set leaderboard #rankings`),
          line(`${p} set format <text>`, 'Nickname format using {ign} {gs} {cp} {cpk}, or `default`.', `${p} set format {ign} [{cpk}]`),
          line(`${p} set register #channel`, 'Read sign-ups from another channel.', `${p} set register #sign-ups`),
          line(`${p} remove @member`, "Remove someone's registration.", `${p} remove @Zen`),
        ].join('\n\n'),
      },
    ],
    footer: { text: 'Nickname example: Arno | GS 2323 | CP 112.1k' },
  };
}

function helpText(p) {
  return [
    '**AION 2 GS/CP tracker**',
    `• See every command with examples: \`${p} commands\``,
    `• Register your main: \`${p} <region> <server> <IGN>\` e.g. \`${p} as siel Arno\``,
    '  Regions: `as` (Asia), `eu` (Europe), `nae` (NA East), `naw` (NA West). Posting again replaces it.',
    `• Your stats: \`${p} stats [overview|daevanion|equipment|arcana|skills|pet-wings|skins|titles] [@member]\``,
    `• Unregister: \`${p} remove\``,
    `• Current settings: \`${p} settings\``,
    '**Admins** (Manage Server):',
    `• \`${p} set nicknames on|off\` — rename members to IGN | GS | CP`,
    `• \`${p} set leaderboard on|off|#channel\` — live leaderboard message`,
    `• \`${p} set format <text>\` — nickname format with {ign} {gs} {cp} {cpk}, or \`default\``,
    `• \`${p} set register #channel\` — move sign-ups to another channel`,
    `• \`${p} remove @member\` — remove someone's registration`,
    'Changes are picked up every ~15 minutes.',
  ].join('\n');
}

function newGuild() {
  return {
    settings: { ...cfg.defaults },
    members: {},                 // userId -> { key, registeredAt }
    lastMessageId: null,
    registerChannelId: null,
    leaderboardChannelId: null,
    leaderboardMessageId: null,
  };
}

/**
 * limits (all optional, used on Cloudflare's free plan where one run may make only ~50 web requests):
 *   commands  max !gscp messages handled per server per run (the rest wait for the next run)
 *   refresh   max characters refreshed per run (least recently updated first)
 *   renames   max nickname changes per server per run
 */
async function run({ discord, game, state, log = console.log, dryRun = false, now = Date.now(), limits = {} }) {
  const summary = { guilds: 0, commands: 0, registered: 0, refreshed: 0, held: 0, renamed: 0, leaderboards: 0, problems: [] };
  const me = await discord.me();
  if (!discord.ok(me)) throw new Error('Discord rejected the bot token (HTTP ' + me.status + '). Check the DISCORD_TOKEN secret.');
  const botId = me.data.id;
  const guilds = await discord.guilds();
  log(`Bot ${me.data.username} is in ${guilds.length} server(s)${dryRun ? ' (DRY RUN)' : ''}`);

  // ------------------------------------------------ phase 1: commands
  const ctx = [];
  for (const gl of guilds) {
    const g = state.guilds[gl.id] = state.guilds[gl.id] || newGuild();
    g.settings = { ...cfg.defaults, ...g.settings };
    const tag = `[${gl.name}]`;
    try {
      const [gi, ch] = await Promise.all([discord.guild(gl.id), discord.channels(gl.id)]);
      if (!discord.ok(gi) || !discord.ok(ch)) throw new Error(`can't read server info (HTTP ${gi.status}/${ch.status})`);
      const guild = gi.data, channels = ch.data.filter(c => TEXT_CHANNELS.has(c.type));
      const find = (id, name) => findChannel(channels, id, name);
      const reg = find(g.registerChannelId, cfg.registerChannel);
      ctx.push({ gl, g, guild, channels, find, tag });
      summary.guilds++;
      if (!reg) { log(`${tag} no #${cfg.registerChannel} channel yet, skipping sign-ups`); continue; }
      g.registerChannelId = reg.id;
      const n = await handleCommands({ discord, game, state, g, guild, reg, channels, botId, tag, log, dryRun, now, summary, maxCommands: limits.commands });
      if (n) log(`${tag} handled ${n} command(s)`);
    } catch (err) {
      summary.problems.push(`${gl.name}: ${err.message}`);
      log(`${tag} ❌ ${err.message}`);
    }
  }

  // ------------------------------------------------ phase 2: refresh characters
  const used = new Set();
  for (const g of Object.values(state.guilds)) for (const m of Object.values(g.members)) used.add(m.key);
  for (const k of Object.keys(state.chars)) if (!used.has(k)) delete state.chars[k];   // forget unused
  let keys = [...used].filter(k => state.chars[k]);
  keys.sort((a, b) => (state.chars[a].updatedAt || 0) - (state.chars[b].updatedAt || 0));   // stalest first
  if (limits.refresh && keys.length > limits.refresh) {
    log(`Refreshing ${limits.refresh} of ${keys.length} character(s) (the rest next run)`);
    keys = keys.slice(0, limits.refresh);
  } else log(`Refreshing ${keys.length} character(s)`);
  await L.mapLimit(keys, cfg.apiConcurrency, async key => {
    const c = state.chars[key];
    const r = await refreshChar({ game, c, now, log });
    if (r === 'ok') summary.refreshed++;
    if (r === 'held') summary.held++;
  });

  // ------------------------------------------------ phase 3: nicknames + leaderboard
  for (const x of ctx) {
    try {
      // Guide text changed (new bot version, channel renamed/added)? Edit the post once.
      if (x.g.guideMessageId && JSON.stringify(guideBody(x.g, x.channels)) !== x.g.guideSig) {
        await refreshGuide({ discord, g: x.g, channels: x.channels, dryRun, log, tag: x.tag });
      }
      await updateGuild({ discord, state, botId, ...x, log, dryRun, now, summary, maxRenames: limits.renames });
    } catch (err) {
      summary.problems.push(`${x.gl.name}: ${err.message}`);
      log(`${x.tag} ❌ ${err.message}`);
    }
  }
  return summary;
}

// ---------------------------------------------------------------- commands

async function handleCommands({ discord, game, state, g, guild, reg, channels, botId, tag, log, dryRun, now, summary, maxCommands = Infinity }) {
  // Read new messages (oldest first).
  let msgs = [];
  if (g.lastMessageId) {
    let after = g.lastMessageId;
    for (let page = 0; page < 10; page++) {
      const r = await discord.messages(reg.id, `limit=100&after=${after}`);
      if (!discord.ok(r)) throw new Error(`can't read #${reg.name} (HTTP ${r.status}). Give the bot View Channel + Read Message History there.`);
      if (!r.data.length) break;
      msgs.push(...r.data);
      after = r.data.reduce((a, m) => (BigInt(m.id) > BigInt(a) ? m.id : a), after);
      if (r.data.length < 100) break;
    }
  } else {
    const r = await discord.messages(reg.id, `limit=${cfg.firstRunMessages}`);
    if (!discord.ok(r)) throw new Error(`can't read #${reg.name} (HTTP ${r.status}). Give the bot View Channel + Read Message History there.`);
    msgs = r.data;
  }
  msgs.sort(byId);
  if (!msgs.length) return 0;

  let handled = 0, emptyContent = 0;
  for (const m of msgs) {
    if (handled >= maxCommands) { log(`${tag} more commands waiting; handling them next run`); break; }
    g.lastMessageId = m.id;
    if (!m.author || m.author.bot) continue;
    if (!m.content && !(m.attachments || []).length) emptyContent++;
    const cmd = L.parseCommand(m.content, { prefix: cfg.prefix, botId, regions: cfg.regions });
    if (!cmd) continue;
    handled++; summary.commands++;
    const say = async (text, emoji, embeds) => {
      if (dryRun) { log(`${tag}   (dry run) reply to ${m.author.username}: ${(text || embeds[0].title).split('\n')[0]}`); return; }
      await discord.reply(reg.id, m.id, text, embeds);
      if (emoji) await discord.react(reg.id, m.id, emoji);
    };
    try {
      await handleOne({ discord, game, state, g, guild, channels, m, cmd, say, tag, log, now, summary, botId, dryRun });
    } catch (err) {
      log(`${tag}   ⚠️ command from ${m.author.username} failed: ${err.message}`);
      await say('⚠️ Something went wrong handling that. Please try again later.', '⚠️');
    }
  }
  if (emptyContent >= 3 && !handled) {
    log(`${tag} ⚠️ messages arrive with no text: turn on "Message Content Intent" in the Discord Developer Portal (Bot page), ` +
        'or members can mention the bot instead of typing the prefix.');
  }
  return handled;
}

async function needAdmin({ discord, guild, m, say }) {
  const mem = m.member ? { ...m.member, user: m.author } : (await discord.member(guild.id, m.author.id)).data;
  if (L.isAdmin({ member: mem, guild })) return true;
  await say('❌ Only members with **Manage Server** can do that.', '❌');
  return false;
}

/** The guide for this server, pointing at its register and leaderboard channels. */
function guideBody(g, channels) {
  const reg = g.registerChannelId || (findChannel(channels, null, cfg.registerChannel) || {}).id;
  const lb = g.settings.leaderboard ? (findChannel(channels, g.leaderboardChannelId, cfg.leaderboardChannel) || {}).id : null;
  const st = (findChannel(channels, g.statsChannelId, cfg.statsChannel) || {}).id;
  return { embeds: [guideEmbed(reg, lb, st)], allowed_mentions: { parse: [] } };
}

/** If a guide has been posted, update it in place (after channel / leaderboard settings change). */
async function refreshGuide({ discord, g, channels, dryRun, log, tag }) {
  if (!g.guideChannelId || !g.guideMessageId || dryRun) return;
  const body = guideBody(g, channels);
  const r = await discord.edit(g.guideChannelId, g.guideMessageId, body);
  if (!discord.ok(r)) log(`${tag}   ⚠️ couldn't update the guide post: HTTP ${r.status}`);
  else g.guideSig = JSON.stringify(body);           // remembered so the timer only edits it when the text changes
}

/** Post a line in the admin log channel, if one is set. */
async function postLog({ discord, g, channels, text, dryRun, log, tag }) {
  if (!g.logChannelId || !channels.find(c => c.id === g.logChannelId)) return;
  if (dryRun) { log(`${tag}   (dry run) log: ${text}`); return; }
  const r = await discord.send(g.logChannelId, { content: text, allowed_mentions: { parse: [] } });
  if (!discord.ok(r)) log(`${tag}   ❌ log channel: HTTP ${r.status} (bot needs Send Messages there)`);
}

async function handleOne({ discord, game, state, g, guild, channels, m, cmd, say, tag, log, now, summary, botId = null, instant = false, dryRun = false }) {
  const p = cfg.prefix;
  const adminLog = text => postLog({ discord, g, channels, text, dryRun, log, tag });
  switch (cmd.type) {
    case 'help': return say(helpText(p));
    case 'commands': {
      const e = commandsEmbed(p);
      e.description = e.description.replace('<#REG>', `<#${g.registerChannelId}>`);
      return say(null, null, [e]);
    }
    case 'error': return say('❌ ' + cmd.error, '❌');

    case 'settings': {
      if (!(await needAdmin({ discord, guild, m, say }))) return;
      const s = g.settings;
      const lb = findChannel(channels, g.leaderboardChannelId, cfg.leaderboardChannel);
      return say([
        '**Settings**',
        `• Nicknames: **${s.nicknames ? 'on' : 'off'}**`,
        `• Leaderboard: **${s.leaderboard ? 'on' : 'off'}**${lb ? ` in <#${lb.id}>` : ` (no #${cfg.leaderboardChannel} channel found)`}`,
        `• Nickname format: \`${s.format || cfg.formats[0]}\``,
        `• Admin log: ${g.logChannelId ? `<#${g.logChannelId}>` : '**off**'}`,
        `• Guide: ${g.guideChannelId ? `<#${g.guideChannelId}>` : '**not posted**'}`,
        `• Registered members: **${Object.keys(g.members).length}**`,
      ].join('\n'));
    }

    case 'remove': {
      const target = cmd.target || m.author.id;
      if (cmd.target && cmd.target !== m.author.id && !(await needAdmin({ discord, guild, m, say }))) return;
      if (!g.members[target]) return say(cmd.target ? `<@${target}> isn't registered.` : "You aren't registered.", '❌');
      const was = state.chars[g.members[target].key];
      delete g.members[target];
      log(`${tag}   removed registration for ${target}`);
      await adminLog(cmd.target && cmd.target !== m.author.id
        ? `🗑️ <@${m.author.id}> removed <@${target}>'s registration${was ? ` (**${was.name || was.ign}**)` : ''}`
        : `🗑️ <@${target}> unregistered${was ? ` (**${was.name || was.ign}**)` : ''}`);
      return say(`✅ Removed ${cmd.target ? `<@${target}>'s` : 'your'} registration. (The current nickname stays until changed by hand.)`, '✅');
    }

    case 'set': {
      if (!(await needAdmin({ discord, guild, m, say }))) return;
      const v = cmd.value.trim(), lv = v.toLowerCase();
      const onoff = lv === 'on' || lv === 'true' || lv === 'yes' ? true : lv === 'off' || lv === 'false' || lv === 'no' ? false : null;
      const chan = (v.match(/^<#(\d+)>$/) || [])[1];
      if (cmd.key === 'nicknames' || cmd.key === 'nickname') {
        if (onoff === null) return say('❌ Use `on` or `off`.', '❌');
        g.settings.nicknames = onoff;
        return say(`✅ Nicknames turned **${onoff ? 'on' : 'off'}**.`, '✅');
      }
      if (cmd.key === 'leaderboard') {
        if (chan) {
          if (!channels.find(c => c.id === chan)) return say("❌ I can't see that channel.", '❌');
          g.leaderboardChannelId = chan; g.leaderboardMessageId = null; g.settings.leaderboard = true;
          await refreshGuide({ discord, g, channels, dryRun, log, tag });
          return say(`✅ Leaderboard will be posted in <#${chan}>.`, '✅');
        }
        if (onoff === null) return say('❌ Use `on`, `off` or a #channel.', '❌');
        g.settings.leaderboard = onoff;
        await refreshGuide({ discord, g, channels, dryRun, log, tag });
        return say(`✅ Leaderboard turned **${onoff ? 'on' : 'off'}**.`, '✅');
      }
      if (cmd.key === 'format') {
        if (lv === 'default' || lv === 'reset') { g.settings.format = null; return say('✅ Nickname format reset to default.', '✅'); }
        if (!v.includes('{ign}')) return say('❌ The format must include `{ign}`. You can also use `{gs}`, `{cp}`, `{cpk}`.', '❌');
        g.settings.format = v.slice(0, 64);
        const sample = L.buildNick('Arno', 2323, 112046, [g.settings.format, ...cfg.formats.slice(1)]);
        return say(`✅ Nickname format set. Example: \`${sample}\``, '✅');
      }
      if (cmd.key === 'register') {
        if (!chan || !channels.find(c => c.id === chan)) return say('❌ Mention a channel I can see, e.g. `#sign-ups`.', '❌');
        g.registerChannelId = chan; g.lastMessageId = null;
        await refreshGuide({ discord, g, channels, dryRun, log, tag });
        return say(`✅ Sign-ups will be read from <#${chan}> from now on.`, '✅');
      }
      if (cmd.key === 'log' || cmd.key === 'log-channel') {
        if (onoff === false) { g.logChannelId = null; return say('✅ Admin log turned **off**.', '✅'); }
        if (!chan || !channels.find(c => c.id === chan)) return say('❌ Mention a channel I can see (or `off`).', '❌');
        g.logChannelId = chan;
        return say(`✅ Sign-ups and removals will be logged in <#${chan}>.`, '✅');
      }
      if (cmd.key === 'stats' || cmd.key === 'stats-channel') {
        if (onoff === false) { g.statsChannelId = null; return say('✅ Shared stats will be posted where the command is used.', '✅'); }
        if (!chan || !channels.find(c => c.id === chan)) return say('❌ Mention a channel I can see (or `off`).', '❌');
        g.statsChannelId = chan;
        await refreshGuide({ discord, g, channels, dryRun, log, tag });
        return say(`✅ Shared stats will be posted in <#${chan}>.`, '✅');
      }
      if (cmd.key === 'guide' || cmd.key === 'guide-channel') {
        if (!chan || !channels.find(c => c.id === chan)) return say('❌ Mention a channel I can see.', '❌');
        const body = guideBody(g, channels);
        let r = g.guideChannelId === chan && g.guideMessageId ? await discord.edit(chan, g.guideMessageId, body) : { status: 404 };
        if (r.status === 404 || r.status === 403) r = await discord.send(chan, body);
        if (!discord.ok(r)) return say(`❌ Couldn't post in <#${chan}> (HTTP ${r.status}). Give me Send Messages + Embed Links there.`, '❌');
        g.guideChannelId = chan; g.guideMessageId = r.data.id; g.guideSig = JSON.stringify(body);
        return say(`✅ Guide posted in <#${chan}>.`, '✅');
      }
      return say('❌ Unknown setting. Use `nicknames`, `leaderboard`, `format`, `register`, `log`, `stats` or `guide`.', '❌');
    }

    case 'setup': {
      if (!(await needAdmin({ discord, guild, m, say }))) return;
      if (dryRun) return say('(dry run) would create the missing channels.');
      const all = await discord.channels(guild.id);
      if (!discord.ok(all)) return say(`⚠️ I can't read this server's channels (HTTP ${all.status}).`, '⚠️');
      const N = cfg.setupNames;
      const VIEW = 1n << 10n, SEND = 1n << 11n, EMBED = 1n << 14n, HISTORY = 1n << 16n, THREADS = (1n << 35n) | (1n << 36n) | (1n << 38n), APP_CMDS = 1n << 31n;
      const OPEN = VIEW | SEND | HISTORY | APP_CMDS;     // everyone can see, post and use /gscp in the register channel
      const readOnly = [
        { id: guild.id, type: 0, allow: String(VIEW | HISTORY), deny: String(SEND | THREADS) },            // @everyone reads
        ...(botId ? [{ id: botId, type: 1, allow: String(VIEW | SEND | EMBED | HISTORY), deny: '0' }] : []), // the bot posts
      ];
      const want = [
        { key: 'register', field: 'registerChannelId', cfgName: cfg.registerChannel, name: N.register,
          topic: 'Sign up with /gscp register · see your stats with /gscp stats', open: true },
        { key: 'leaderboard', field: 'leaderboardChannelId', cfgName: cfg.leaderboardChannel, name: N.leaderboard,
          topic: 'Live GS / CP leaderboard, ranked by Combat Power · updates by itself', readOnly: true },
        { key: 'stats', field: 'statsChannelId', cfgName: cfg.statsChannel, name: N.stats,
          topic: 'Stats people share with /gscp stats share:True', readOnly: true },
      ];
      const text = all.data.filter(c => TEXT_CHANNELS.has(c.type));
      const found = want.map(w => findChannel(text, g[w.field], w.cfgName));
      // New channels go next to the existing ones; with none yet, into a (new) GS / CP category.
      let parent = (found.find(Boolean) || {}).parent_id || null;
      const bare = n => String(n || '').replace(/^[^a-z0-9]+/i, '').toLowerCase();
      if (!found.some(Boolean)) {
        const cat = all.data.find(c => c.type === 4 && bare(c.name) === bare(N.category));
        if (cat) parent = cat.id;
        else {
          const r = await discord.createChannel(guild.id, { name: N.category, type: 4 });
          if (r.status === 403) return say(MANAGE_CHANNELS_HELP, '❌');
          if (discord.ok(r)) parent = r.data.id;
        }
      }
      const made = [], kept = [], openToAll = [], opened = [], notOpened = [];
      for (let i = 0; i < want.length; i++) {
        const w = want[i];
        let ch = found[i];
        if (ch) {
          kept.push(ch.id);
          if (w.open) {
            // Existing register channel: make sure @everyone can see it, post and use slash commands (keep other denies).
            const ow = (ch.permission_overwrites || []).find(o => o.id === guild.id) || { allow: '0', deny: '0' };
            const allow = BigInt(ow.allow || 0) | OPEN, deny = BigInt(ow.deny || 0) & ~OPEN;
            if (allow !== BigInt(ow.allow || 0) || deny !== BigInt(ow.deny || 0)) {
              const r = await discord.setPermission(ch.id, guild.id, { type: 0, allow: String(allow), deny: String(deny) });
              if (discord.ok(r)) opened.push(ch.id); else notOpened.push(ch.id);
            }
          }
        }
        else {
          const body = { name: w.name, type: 0, topic: w.topic, ...(parent ? { parent_id: parent } : {}) };
          const overwrites = w.readOnly ? readOnly : w.open ? [{ id: guild.id, type: 0, allow: String(OPEN), deny: '0' }] : null;
          let r = await discord.createChannel(guild.id, overwrites ? { ...body, permission_overwrites: overwrites } : body);
          if (r.status === 403 && w.open) r = await discord.createChannel(guild.id, body);
          if (r.status === 403 && w.readOnly) { r = await discord.createChannel(guild.id, body); if (discord.ok(r)) openToAll.push(r.data.id); }
          if (r.status === 403) return say(MANAGE_CHANNELS_HELP + (made.length ? `\nCreated so far: ${made.map(id => `<#${id}>`).join(', ')}` : ''), '❌');
          if (!discord.ok(r)) return say(`⚠️ Couldn't create #${w.name} (HTTP ${r.status}). Try again in a minute.`, '⚠️');
          ch = r.data; made.push(ch.id); channels.push(ch);
        }
        if (w.key === 'leaderboard' && g.leaderboardChannelId !== ch.id) { g.leaderboardChannelId = ch.id; g.leaderboardMessageId = null; }
        else g[w.field] = ch.id;
      }
      g.settings.leaderboard = true;
      // The how-to guide goes at the top of the register channel if there isn't one yet.
      let guideNote = '';
      if (!g.guideMessageId) {
        const r = await discord.send(g.registerChannelId, guideBody(g, channels));
        if (discord.ok(r)) { g.guideChannelId = g.registerChannelId; g.guideMessageId = r.data.id; g.guideSig = JSON.stringify(guideBody(g, channels)); guideNote = `\n📖 Posted the how-to guide in <#${g.registerChannelId}>.`; }
      } else await refreshGuide({ discord, g, channels, dryRun, log, tag });
      log(`${tag}   setup: created ${made.length}, kept ${kept.length}`);
      return say([
        made.length ? `✅ Created ${made.map(id => `<#${id}>`).join(', ')}.` : '✅ All channels already exist.',
        kept.length ? `Using ${kept.map(id => `<#${id}>`).join(', ')}.` : '',
        opened.length ? `🔓 Opened ${opened.map(id => `<#${id}>`).join(', ')} to everyone.` : '',
        notOpened.length ? `⚠️ I couldn't open ${notOpened.map(id => `<#${id}>`).join(', ')} to everyone (I need **Manage Roles**, or edit the channel's permissions: @everyone → View Channel, Send Messages, Use Application Commands).` : '',
        openToAll.length ? `⚠️ I couldn't make ${openToAll.map(id => `<#${id}>`).join(', ')} read-only; set that in the channel's permissions if you want.` : '',
        'The leaderboard is on and appears in a moment.' + guideNote,
      ].filter(Boolean).join('\n'), '✅');
    }

    case 'stats': {
      const SC = require('./statscard');
      const section = cmd.section || 'overview';
      if (!SC.SECTIONS.some(x => x.value === section)) return say(`❌ Pick one of: ${SC.SECTIONS.map(x => '`' + x.value + '`').join(', ')}.`, '❌');
      const uid = cmd.target || m.author.id;
      const reg = g.members[uid];
      if (!reg) return say(cmd.target ? `<@${uid}> isn't registered.` : "You aren't registered yet. Use `/gscp register` first.", '❌');
      const c = state.chars[reg.key];
      if (!c || !c.ref) return say('❌ That character has no data yet. Try again in a few minutes.', '❌');
      const [pr, gear] = await Promise.all([game.profile(c.region, c.ref), SC.needsGear(section) ? game.gear(c.region, c.ref) : null]);
      const bad = x => !x || x === 'stale' || x.error;
      if (bad(pr) || (SC.needsGear(section) && bad(gear))) {
        const why = (pr && pr.error) || (gear && gear.error);
        return say(why ? `⚠️ NCSOFT didn't answer right now (${why}). Try again in a minute.`
          : '⚠️ NCSOFT no longer knows this character (renamed or recreated?). It gets looked up again on the next refresh.', '⚠️');
      }
      const card = SC.statsEmbed(pr, { member: cmd.target ? uid : null, section, gear });
      if (!cmd.share) return say(null, null, [card]);
      // Shared: post in the stats channel (or here if there is none), tell the user where.
      card.footer.text = `Shared by ${m.author.username} · ` + card.footer.text;
      const sc = findChannel(channels, g.statsChannelId, cfg.statsChannel);
      const where = sc ? sc.id : m.channelId;
      if (!where) return say(null, null, [card]);
      const r = dryRun ? { status: 200 } : await discord.send(where, { embeds: [card], allowed_mentions: { parse: [] } });
      if (!discord.ok(r)) return say(`⚠️ Couldn't post in <#${where}> (HTTP ${r.status}), so here it is just for you.`, '⚠️', [card]);
      return say(`📊 Shared in <#${where}>.`, '✅');
    }

    case 'register': {
      // cmd.target: an admin registering someone else.
      const forOther = cmd.target && cmd.target !== m.author.id;
      if (forOther && !(await needAdmin({ discord, guild, m, say }))) return;
      const uidFor = forOther ? cmd.target : m.author.id;
      const key = L.charKey(cmd.region, cmd.server, cmd.ign);
      const owner = Object.entries(g.members).find(([uid, r]) => r.key === key && uid !== uidFor);
      if (owner) return say(`❌ **${cmd.ign}** is already registered by <@${owner[0]}>. Ask an admin if that's wrong.`, '❌');

      let c = state.chars[key];
      if (!c) {
        const found = await game.lookup(cmd.region, cmd.server, cmd.ign);
        if (found === 'notfound') {
          return say(`❌ Couldn't find **${cmd.ign}** on **${cmd.server}** (${cfg.regionNames[cmd.region]}). ` +
            'Check the spelling, capitals and server.', '❌');
        }
        if (found.error) return say(`⚠️ Couldn't reach the character database right now (${found.error}). Please try again later.`, '⚠️');
        c = { region: cmd.region, server: cmd.server, ign: cmd.ign, ref: found.ref, status: 'new' };
      }
      const st = await game.stats(cmd.region, c.ref);
      if (st && st.cp !== undefined) {
        Object.assign(c, { gs: st.gs, cp: st.cp, level: st.level, cls: st.cls, name: st.name || c.ign, updatedAt: now, status: 'ok', pending: null });
      }
      state.chars[key] = c;
      const prev = g.members[uidFor] && g.members[uidFor].key !== key ? state.chars[g.members[uidFor].key] : null;
      g.members[uidFor] = { key, registeredAt: now, ...(forOther ? { by: m.author.id } : {}) };
      summary.registered++;
      await adminLog(`📝 ${forOther ? `<@${m.author.id}> registered <@${uidFor}> as` : `<@${uidFor}> registered`} **${c.name || c.ign}** (${cmd.server}, ${cfg.regionNames[cmd.region]})` +
        (L.isGood(c.cp) ? ` · GS ${fmt(c.gs)} · CP ${fmt(c.cp)}` : '') +
        (prev ? ` — was **${prev.name || prev.ign}**` : ''));
      log(`${tag}   registered ${forOther ? uidFor + ' (by ' + m.author.username + ')' : m.author.username} -> ${c.name || c.ign} (${cmd.server})`);
      const statsLine = L.isGood(c.cp) ? ` — ${c.cls ? c.cls + ' · ' : ''}GS **${fmt(c.gs)}** · CP **${fmt(c.cp)}**` : '';
      const whose = forOther ? 'their' : 'your';
      return say(`✅ Registered **${c.name || c.ign}** (${cmd.server}, ${cfg.regionNames[cmd.region]})${forOther ? ` for <@${uidFor}>` : ''}${statsLine}. ` +
        (instant ? `Updating ${whose} nickname and the leaderboard now.` : `${forOther ? 'Their' : 'Your'} nickname and the leaderboard update on the next run.`), '✅');
    }
  }
}

// ---------------------------------------------------------------- refresh

async function refreshChar({ game, c, now, log }) {
  let st = await game.stats(c.region, c.ref);
  if (st === 'stale') {                       // character recreated/renamed: look up again once
    const found = await game.lookup(c.region, c.server, c.ign);
    if (found === 'notfound') { c.status = 'notfound'; return 'notfound'; }
    if (found.error) return 'error';
    c.ref = found.ref;
    st = await game.stats(c.region, c.ref);
  }
  if (!st || st === 'stale' || st.error) return 'error';
  if (st.name && st.name.toLowerCase() !== L.clean(c.ign).toLowerCase()) { c.status = 'notfound'; return 'notfound'; }

  const v = L.boostVerdict({ prev: { gs: c.gs, cp: c.cp }, now: st, held: c.pending, at: now, f: cfg.boostFilter });
  if (v.action === 'hold') {
    if (!c.pending) c.pending = { gs: st.gs, cp: st.cp, firstSeen: now };
    log(`   ⏸️ ${c.name || c.ign}: CP ${fmt(c.cp)} → ${fmt(st.cp)}, GS ${fmt(c.gs)} → ${fmt(st.gs)} looks like a battleground boost; holding`);
    return 'held';
  }
  Object.assign(c, { gs: st.gs, cp: st.cp, level: st.level, cls: st.cls, name: st.name || c.ign, updatedAt: now, status: 'ok', pending: null });
  return 'ok';
}

// ---------------------------------------------------------------- nicknames + leaderboard

/**
 * Nicknames + leaderboard for one server.
 *   only        Set of user IDs: rename just these (used right after a slash command)
 *   maxRenames  stop renaming after this many (the rest happen next run)
 */
async function updateGuild({ discord, state, botId, gl, g, guild, find, tag, log, dryRun, now, summary, only = null, maxRenames = Infinity }) {
  const entries = Object.entries(g.members);
  if (!entries.length) return;
  const formats = g.settings.format ? [g.settings.format, ...cfg.formats.slice(1)] : cfg.formats;

  // One request for everyone when possible (needs Server Members intent); otherwise one per member.
  const list = discord.listMembers ? await discord.listMembers(gl.id) : { status: 0 };
  const byUid = discord.ok(list) ? new Map(list.data.map(m => [m.user.id, m])) : null;
  const getMember = async uid => {
    if (byUid) return byUid.has(uid) ? { status: 200, data: byUid.get(uid) } : { status: 404 };
    return discord.member(gl.id, uid);
  };

  const botMember = g.settings.nicknames ? await getMember(botId) : null;
  const botTop = botMember && discord.ok(botMember) ? L.topRolePosition(botMember.data.roles, guild) : 0;

  const rows = [], blocked = [];
  let renamed = 0, attempts = 0, deferred = 0;
  await L.mapLimit(entries, cfg.discordConcurrency, async ([uid, reg]) => {
    const c = state.chars[reg.key];
    if (!c || !L.isGood(c.cp)) return;
    if (!byUid && only && !only.has(uid)) { rows.push({ uid, c }); return; }   // skip per-member lookups
    const mr = await getMember(uid);
    if (mr.status === 404) { delete g.members[uid]; log(`${tag}   ${uid} left the server; registration removed`); return; }
    if (!discord.ok(mr)) return;
    const member = mr.data;
    rows.push({ uid, c });
    if (only && !only.has(uid)) return;
    if (!g.settings.nicknames || c.status !== 'ok') return;
    if (uid === guild.owner_id) { blocked.push(member.user.username + ' (owner)'); return; }
    if (L.topRolePosition(member.roles, guild) >= botTop) { blocked.push(member.user.username + ' (role above bot)'); return; }
    const nick = L.buildNick(c.name || c.ign, c.gs, c.cp, formats);
    if (member.nick === nick) return;
    if (attempts >= maxRenames) { deferred++; return; }
    attempts++;
    if (dryRun) { log(`${tag}   (dry run) ${member.user.username} → "${nick}"`); renamed++; return; }
    const r = await discord.setNick(gl.id, uid, nick);
    if (discord.ok(r)) { renamed++; } else { log(`${tag}   ❌ rename ${member.user.username}: HTTP ${r.status} ${(r.data && r.data.message) || ''}`); }
  });
  summary.renamed += renamed;
  if (renamed) log(`${tag} renamed ${renamed} member(s)`);
  if (deferred) log(`${tag} ${deferred} more rename(s) next run`);
  if (blocked.length) log(`${tag} can't rename (Discord doesn't allow it): ${blocked.join(', ')}`);

  if (!g.settings.leaderboard) return;
  const ch = find(g.leaderboardChannelId, cfg.leaderboardChannel);
  if (!ch) { log(`${tag} leaderboard on but no #${cfg.leaderboardChannel} channel; skipping`); return; }
  g.leaderboardChannelId = ch.id;
  const body = { embeds: leaderboardEmbeds(rows, gl.name, now), allowed_mentions: { parse: [] } };
  if (dryRun) { log(`${tag}   (dry run) leaderboard with ${rows.length} member(s) in #${ch.name}`); return; }
  let r = g.leaderboardMessageId ? await discord.edit(ch.id, g.leaderboardMessageId, body) : { status: 404 };
  // 404: message deleted. 403: posted by a different bot (e.g. after switching bot accounts). Post a new one.
  if (r.status === 404 || r.status === 403) {
    r = await discord.send(ch.id, body);
    if (discord.ok(r)) g.leaderboardMessageId = r.data.id;
  }
  if (discord.ok(r)) summary.leaderboards++;
  else log(`${tag} ❌ leaderboard: HTTP ${r.status} ${(r.data && r.data.message) || ''} (bot needs Send Messages + Embed Links in #${ch.name})`);
}

function leaderboardEmbeds(rows, guildName, now) {
  rows.sort((a, b) => (b.c.cp - a.c.cp) || ((b.c.gs || 0) - (a.c.gs || 0)));
  const lines = rows.map((r, i) =>
    `\`${String(i + 1).padStart(2)}.\` **${r.c.name || r.c.ign}** · CP **${fmt(r.c.cp)}** · GS ${fmt(r.c.gs)} · ${r.c.cls || '?'} · <@${r.uid}>`);
  if (!lines.length) lines.push(`Nobody registered yet. Use \`${cfg.prefix} <region> <server> <IGN>\` in #${cfg.registerChannel}.`);
  const chunks = [];
  let cur = '';
  for (const line of lines) {
    if ((cur + '\n' + line).length > 3900) { chunks.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
  }
  if (cur) chunks.push(cur);
  const embeds = chunks.slice(0, 10).map((d, i) => ({ description: d, color: 0xc9a227, ...(i === 0 ? { title: `🏆 ${guildName} — Combat Power` } : {}) }));
  embeds[embeds.length - 1].footer = { text: `${rows.length} registered · updated every ~15 min` };
  embeds[embeds.length - 1].timestamp = new Date(now).toISOString();
  return embeds;
}

module.exports = { run, helpText, commandsEmbed, leaderboardEmbeds, refreshChar, handleOne, updateGuild, newGuild, TEXT_CHANNELS, fmt, findChannel };
