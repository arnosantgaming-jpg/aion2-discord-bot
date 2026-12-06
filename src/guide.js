'use strict';
// The "how to use the bot" post that admins put in a channel with /gscp-admin set guide-channel.
const cfg = require('../config');
const L = require('./lib');

/**
 * registerChannelId: where members should run the commands (shown as a clickable #channel).
 * leaderboardChannelId: where the leaderboard is (only when the leaderboard is on).
 */
function guideEmbed(registerChannelId, leaderboardChannelId = null, statsChannelId = null) {
  const where = registerChannelId ? `<#${registerChannelId}>` : null;
  const board = leaderboardChannelId ? `<#${leaderboardChannelId}>` : null;
  const statsCh = statsChannelId ? `<#${statsChannelId}>` : null;
  const example = L.buildNick('Arno', 2465, 118443, cfg.formats);
  return {
    title: '📖 How to use the GS/CP bot',
    color: 0xc9a227,
    description: 'The bot keeps your **nickname** and the **leaderboard** up to date with your main character\'s ' +
      'Gear Score and Combat Power, straight from NCSOFT.' +
      (where ? `\n\n📍 **Use the commands in ${where}**` : '') +
      (board ? `\n🏆 **Leaderboard:** ${board}` : '') +
      (statsCh ? `\n📊 **Shared stats:** ${statsCh}` : ''),
    fields: [
      { name: '1️⃣ Register your main', value: [
        where ? `In ${where}, type \`/gscp register\` and fill in:` : 'Type `/gscp register` and fill in:',
        '• **region** — Asia, Europe, NA East or NA West',
        '• **server** — e.g. `siel`',
        '• **ign** — your character name, capitals matter (`Arno` ≠ `arno`)',
        '',
        '**Example:** `/gscp register region:Asia server:siel ign:Arno`',
      ].join('\n') },
      { name: '2️⃣ That\'s it', value: [
        `Your nickname changes right away, e.g. \`${example}\`,`,
        board ? `and you appear on the leaderboard in ${board}. Numbers refresh by themselves every few minutes.`
          : 'and you appear on the leaderboard. Numbers refresh by themselves every few minutes.',
        'Only you see the bot\'s reply.',
      ].join('\n') },
      { name: '📊 See your stats', value: `\`/gscp stats\` — pick a **section**: overview, daevanion, equipment, arcana, skills, pet & wings, skins or titles. Add **member** to look at someone else, **share** to post it ${statsCh ? 'in ' + statsCh : 'for everyone'}.` },
      { name: '🔁 Changed main?', value: 'Run `/gscp register` again with the new character.' },
      { name: '🗑️ Leaving the tracker?', value: '`/gscp remove` (your nickname stays until you change it).' },
      { name: 'ℹ️ Good to know', value: [
        '• Big temporary jumps (battleground boosts) are ignored until they last 12 hours.',
        '• The server owner and people with roles above the bot can\'t be renamed (Discord rule).',
        '• `/gscp help` shows every command.',
        ...(board ? ['• The leaderboard is ranked by Combat Power and updates by itself.'] : []),
      ].join('\n') },
    ],
  };
}

module.exports = { guideEmbed };
