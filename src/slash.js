'use strict';
// Slash command definitions (/gscp ...) and how they map onto the bot's existing commands.

const cfg = require('../config');
const L = require('./lib');

// Bump when COMMANDS changes so the bot re-uploads them.
const COMMANDS_VERSION = 2;

const SUB = 1, GROUP = 2, STRING = 3, BOOL = 5, USER = 6, CHANNEL = 7;
const TEXT_CHANNEL_TYPES = [0, 5];

const COMMANDS = [{
  name: 'gscp',
  description: 'AION 2 Gear Score / Combat Power tracker',
  contexts: [0],                       // servers only, not DMs
  options: [
    {
      type: SUB, name: 'register', description: 'Register (or change) your main character',
      options: [
        { type: STRING, name: 'region', description: 'Game region', required: true,
          choices: [{ name: 'Asia', value: 'as' }, { name: 'Europe', value: 'eu' }, { name: 'NA East', value: 'nae' }, { name: 'NA West', value: 'naw' }] },
        { type: STRING, name: 'server', description: 'Server, e.g. siel', required: true, max_length: 32 },
        { type: STRING, name: 'ign', description: 'Character name (capitals matter)', required: true, max_length: 32 },
      ],
    },
    {
      type: SUB, name: 'remove', description: 'Unregister yourself (admins: pick a member to remove them)',
      options: [{ type: USER, name: 'member', description: 'Admins only: member to remove' }],
    },
    { type: SUB, name: 'settings', description: "Show this server's settings" },
    { type: SUB, name: 'help', description: 'Show every command' },
    {
      type: GROUP, name: 'set', description: 'Admins: change settings',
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
    case 'register':
      // Same checks as the typed command (server name, IGN length, region).
      return { cmd: L.parseCommand(`${cfg.prefix} ${opt(o, 'region')} ${String(opt(o, 'server') || '').trim()} ${String(opt(o, 'ign') || '').trim()}`,
        { prefix: cfg.prefix, regions: cfg.regions }), ephemeral: true };
    case 'remove': {
      const target = opt(o, 'member');
      return { cmd: target ? { type: 'remove', target } : { type: 'remove' }, ephemeral: true };
    }
    case 'settings': return { cmd: { type: 'settings' }, ephemeral: true };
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
      if (s.name === 'guide-channel') return { cmd: { type: 'set', key: 'guide', value: `<#${opt(so, 'channel')}>` }, ephemeral: true };
      return { cmd: { type: 'error', error: 'Unknown setting.' }, ephemeral: true };
    }
  }
  return { cmd: { type: 'error', error: 'Unknown command.' }, ephemeral: true };
}

function slashHelpEmbed(registerChannelId) {
  const l = (c, what) => `**\`${c}\`**\n${what}`;
  return {
    title: '📖 GS/CP bot — commands',
    color: 0xc9a227,
    description: (registerChannelId ? `📍 Use these commands in <#${registerChannelId}>.\n` : '') +
      'Type `/gscp` and pick a command. Replies are instant and only you see them.',
    fields: [
      { name: '👤 Members', value: [
        l('/gscp register region server ign', 'Register your main (again to change it). Your nickname updates right away.'),
        l('/gscp remove', 'Unregister yourself.'),
        l('/gscp settings', "This server's settings."),
      ].join('\n\n') },
      { name: '🛠️ Admins (Manage Server)', value: [
        l('/gscp set nicknames enabled', 'Rename members to IGN | GS | CP, or stop.'),
        l('/gscp set leaderboard enabled|channel', 'Turn the leaderboard on/off or move it.'),
        l('/gscp set format format', 'Nickname format with {ign} {gs} {cp} {cpk}, or `default`.'),
        l('/gscp set log-channel channel', 'Log who registered or left in an admin channel (empty = off).'),
        l('/gscp set guide-channel channel', 'Post the how-to-use guide in a channel.'),
        l('/gscp remove member', "Remove someone's registration."),
      ].join('\n\n') },
      { name: 'ℹ️', value: `GS/CP refresh by themselves every few minutes. Typing \`${cfg.prefix} as siel Arno\` still works too (slower).` },
    ],
  };
}

module.exports = { COMMANDS, COMMANDS_VERSION, toCommand, slashHelpEmbed };
