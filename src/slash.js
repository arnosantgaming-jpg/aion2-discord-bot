'use strict';
// Slash command definitions and how they map onto the bot's existing commands.
//   /gscp        everyone: register, remove (yourself), help
//   /gscp-admin  only members with Manage Server see it: set ..., settings, remove member
// (Discord can only hide whole commands, so the admin parts are a separate command.)

const cfg = require('../config');
const L = require('./lib');
const { SECTIONS } = require('./statscard');

// Bump when COMMANDS changes so the bot re-uploads them.
const COMMANDS_VERSION = 8;
const MANAGE_GUILD = String(1 << 5);

const SUB = 1, GROUP = 2, STRING = 3, BOOL = 5, USER = 6, CHANNEL = 7;
const TEXT_CHANNEL_TYPES = [0, 5];

const REGION = { type: STRING, name: 'region', description: 'Game region', required: true,
  choices: [{ name: 'Asia', value: 'as' }, { name: 'Europe', value: 'eu' }, { name: 'NA East', value: 'nae' }, { name: 'NA West', value: 'naw' }] };
const SERVER = { type: STRING, name: 'server', description: 'Server, e.g. siel', required: true, max_length: 32 };
const IGN = { type: STRING, name: 'ign', description: 'Character name (capitals matter)', required: true, max_length: 32 };

const COMMANDS = [{
  name: 'gscp',
  description: 'AION 2 Gear Score / Combat Power tracker',
  contexts: [0],                       // servers only, not DMs
  options: [
    {
      type: SUB, name: 'register', description: 'Register (or change) your main character',
      options: [REGION, SERVER, IGN],
    },
    {
      type: SUB, name: 'stats', description: 'Show live stats, gear, skills… for you or a member',
      options: [
        { type: STRING, name: 'section', description: 'Which part (default: overview)', choices: SECTIONS.map(x => ({ name: x.name, value: x.value })) },
        { type: USER, name: 'member', description: 'Someone else (default: you)' },
        { type: BOOL, name: 'share', description: 'Post it for everyone in the stats channel (default: only you see it)' },
      ],
    },
    { type: SUB, name: 'remove', description: 'Unregister yourself' },
    { type: SUB, name: 'help', description: 'How to use the bot' },
  ],
}, {
  name: 'gscp-admin',
  description: 'GS/CP tracker settings (admins)',
  contexts: [0],
  default_member_permissions: MANAGE_GUILD,   // hidden from members without Manage Server
  options: [
    { type: SUB, name: 'settings', description: "Show this server's settings" },
    { type: SUB, name: 'setup', description: 'Create any missing GS/CP channels (register, leaderboard, stats) and post the guide' },
    {
      type: SUB, name: 'register', description: 'Register a character for another member',
      options: [{ type: USER, name: 'member', description: 'Member to register', required: true }, REGION, SERVER, IGN],
    },
    {
      type: SUB, name: 'remove', description: "Remove a member's registration",
      options: [{ type: USER, name: 'member', description: 'Member to remove', required: true }],
    },
    {
      type: GROUP, name: 'set', description: 'Change settings',
      options: [
        { type: SUB, name: 'nicknames', description: 'Rename members to IGN | GS | CP, or stop',
          options: [{ type: BOOL, name: 'enabled', description: 'On or off', required: true }] },
        { type: SUB, name: 'leaderboard', description: 'Turn the leaderboard on/off or move it',
          options: [
            { type: BOOL, name: 'enabled', description: 'On or off' },
            { type: CHANNEL, name: 'channel', description: 'Post it in this channel', channel_types: TEXT_CHANNEL_TYPES },
          ] },
        { type: SUB, name: 'format', description: 'Nickname format, e.g. {ign} | GS {gs} | CP {cpk}',
          options: [{ type: STRING, name: 'format', description: '{ign} {gs} {cp} {cpk}, or "default"', required: true, max_length: 64 }] },
        { type: SUB, name: 'register-channel', description: 'Channel where typed !gscp sign-ups are read',
          options: [{ type: CHANNEL, name: 'channel', description: 'Channel', required: true, channel_types: TEXT_CHANNEL_TYPES }] },
        { type: SUB, name: 'log-channel', description: 'Admin channel that logs who registered or left (leave empty to turn off)',
          options: [{ type: CHANNEL, name: 'channel', description: 'Admin log channel', channel_types: TEXT_CHANNEL_TYPES }] },
        { type: SUB, name: 'stats-channel', description: 'Where shared /gscp stats go (leave empty = where the command is used)',
          options: [{ type: CHANNEL, name: 'channel', description: 'Stats channel', channel_types: TEXT_CHANNEL_TYPES }] },
        { type: SUB, name: 'guide-channel', description: 'Post (or refresh) the how-to-use guide in a channel',
          options: [{ type: CHANNEL, name: 'channel', description: 'Channel for the guide', required: true, channel_types: TEXT_CHANNEL_TYPES }] },
      ],
    },
  ],
}];

const opt = (list, name) => ((list || []).find(o => o.name === name) || {}).value;

/**
 * Turn a /gscp interaction into the same command object parseCommand() makes.
 * Returns { cmd, ephemeral } (ephemeral = only the user sees the reply).
 */
function toCommand(data) {
  const sub = (data.options || [])[0];
  if (!sub) return { cmd: { type: 'help' }, ephemeral: true };
  const o = sub.options;
  switch (sub.name) {
    case 'register': {
      // Same checks as the typed command (server name, IGN length, region).
      const cmd = L.parseCommand(`${cfg.prefix} ${opt(o, 'region')} ${String(opt(o, 'server') || '').trim()} ${String(opt(o, 'ign') || '').trim()}`,
        { prefix: cfg.prefix, regions: cfg.regions });
      const member = opt(o, 'member');                  // /gscp-admin register: someone else
      if (member && cmd.type === 'register') cmd.target = member;
      return { cmd, ephemeral: true };
    }
    case 'remove': {
      const target = opt(o, 'member');
      return { cmd: target ? { type: 'remove', target } : { type: 'remove' }, ephemeral: true };
    }
    case 'stats': {
      const cmd = { type: 'stats', section: opt(o, 'section') || 'overview' };
      const member = opt(o, 'member');
      if (member) cmd.target = member;
      if (opt(o, 'share')) cmd.share = true;
      return { cmd, ephemeral: true };   // shared cards are posted as a separate message
    }
    case 'settings': return { cmd: { type: 'settings' }, ephemeral: true };
    case 'setup': return { cmd: { type: 'setup' }, ephemeral: true };
    case 'help': return { cmd: { type: 'slash-help' }, ephemeral: true };
    case 'set': {
      const s = (sub.options || [])[0] || {};
      const so = s.options;
      const onoff = v => (v ? 'on' : 'off');
      if (s.name === 'nicknames') return { cmd: { type: 'set', key: 'nicknames', value: onoff(opt(so, 'enabled')) }, ephemeral: true };
      if (s.name === 'leaderboard') {
        const ch = opt(so, 'channel'), en = opt(so, 'enabled');
        if (ch) return { cmd: { type: 'set', key: 'leaderboard', value: `<#${ch}>` }, ephemeral: true };
        if (en === undefined) return { cmd: { type: 'error', error: 'Pick `enabled` or a `channel`.' }, ephemeral: true };
        return { cmd: { type: 'set', key: 'leaderboard', value: onoff(en) }, ephemeral: true };
      }
      if (s.name === 'format') return { cmd: { type: 'set', key: 'format', value: String(opt(so, 'format') || '') }, ephemeral: true };
      if (s.name === 'register-channel') return { cmd: { type: 'set', key: 'register', value: `<#${opt(so, 'channel')}>` }, ephemeral: true };
      if (s.name === 'log-channel') {
        const ch = opt(so, 'channel');
        return { cmd: { type: 'set', key: 'log', value: ch ? `<#${ch}>` : 'off' }, ephemeral: true };
      }
      if (s.name === 'stats-channel') {
        const ch = opt(so, 'channel');
        return { cmd: { type: 'set', key: 'stats', value: ch ? `<#${ch}>` : 'off' }, ephemeral: true };
      }
      if (s.name === 'guide-channel') return { cmd: { type: 'set', key: 'guide', value: `<#${opt(so, 'channel')}>` }, ephemeral: true };
      return { cmd: { type: 'error', error: 'Unknown setting.' }, ephemeral: true };
    }
  }
  return { cmd: { type: 'error', error: 'Unknown command.' }, ephemeral: true };
}

/** admin: show the admin section (the user has Manage Server or Administrator). */
function slashHelpEmbed(registerChannelId, admin = false) {
  const l = (c, what) => `**\`${c}\`**\n${what}`;
  return {
    title: '📖 GS/CP bot — commands',
    color: 0xc9a227,
    description: (registerChannelId ? `📍 Use these commands in <#${registerChannelId}>.\n` : '') +
      'Type `/gscp` and pick a command. Replies are instant and only you see them.',
    fields: [
      { name: '👤 Members', value: [
        l('/gscp register region server ign', 'Register your main (again to change it). Your nickname updates right away.'),
        l('/gscp stats section member share', 'Live stats: overview, daevanion, equipment, arcana, skills, pet & wings, skins, titles. Add `member` for someone else, `share` to post it in the stats channel.'),
        l('/gscp remove', 'Unregister yourself.'),
      ].join('\n\n') },
      ...(admin ? [{ name: '🛠️ Admins — /gscp-admin (only Manage Server can see it)', value: [
        l('/gscp-admin setup', 'Create any missing channels (register, leaderboard, stats) and post the guide.'),
        l('/gscp-admin settings', "This server's settings."),
        l('/gscp-admin register member region server ign', 'Register a character for someone else.'),
        l('/gscp-admin set nicknames enabled', 'Rename members to IGN | GS | CP, or stop.'),
        l('/gscp-admin set leaderboard enabled|channel', 'Turn the leaderboard on/off or move it.'),
        l('/gscp-admin set format format', 'Nickname format with {ign} {gs} {cp} {cpk}, or `default`.'),
        l('/gscp-admin set log-channel channel', 'Log who registered or left in an admin channel (empty = off).'),
        l('/gscp-admin set stats-channel channel', 'Where shared stats are posted (empty = where the command is used).'),
        l('/gscp-admin set guide-channel channel', 'Post the how-to-use guide in a channel.'),
        l('/gscp-admin set register-channel channel', 'Where members use the commands (shown in the guide).'),
        l('/gscp-admin remove member', "Remove someone's registration."),
      ].join('\n\n') }] : []),
      { name: 'ℹ️', value: `GS/CP refresh by themselves every few minutes. Typing \`${cfg.prefix} as siel Arno\` still works too (slower).` },
    ],
  };
}

/** Does the interaction's member have Manage Server or Administrator? (Discord sends the computed bitfield.) */
const canManage = member => { try { const p = BigInt((member && member.permissions) || '0'); return (p & 0x20n) !== 0n || (p & 0x8n) !== 0n; } catch { return false; } };

module.exports = { COMMANDS, COMMANDS_VERSION, NAMES: COMMANDS.map(c => c.name), toCommand, slashHelpEmbed, canManage };
