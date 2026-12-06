// =====================================================================
//  Bot-wide defaults. Most things are changed per server with
//  "!gscp set ..." commands in Discord, so you rarely need to edit this.
// =====================================================================

module.exports = {
  prefix: '!gscp',

  // Channel names the bot looks for in each server (admins can override with commands).
  registerChannel: 'gscp-register',      // where members sign up and admins run commands
  leaderboardChannel: 'gscp-leaderboard', // where the live leaderboard message lives
  statsChannel: 'gscp-stats',
  botName: 'GS/CP Tracker',              // the bot sets its own username / display name to this (once per change)
  // /gscp-admin setup creates missing channels with these names, in this category.
  setupNames: { category: '🏆 GS / CP', register: '📝・gscp-register', leaderboard: '🏆・gscp-leaderboard', stats: '📊・gscp-stats' },             // where /gscp stats share:True posts go
  // Older channel names that also work (servers set up before the !gscs -> !gscp rename).
  channelAliases: { 'gscp-register': ['gscs-register'], 'gscp-leaderboard': ['gscs-leaderboard'] },

  // Defaults for a server that hasn't changed anything yet.
  defaults: {
    nicknames: true,
    leaderboard: true,
    format: null,           // null = use `formats` below
  },

  // Region codes members can type, mapped to the game API region.
  regions: {
    as: 'as', asia: 'as',
    eu: 'eu', europe: 'eu',
    nae: 'nae', 'na-east': 'nae', naeast: 'nae', na: 'nae',
    naw: 'naw', 'na-west': 'naw', nawest: 'naw',
  },
  regionNames: { as: 'Asia', eu: 'Europe', nae: 'NA East', naw: 'NA West' },

  // Nickname formats: the first that fits Discord's 32-character limit is used.
  // {ign} {gs} {cp}=102,299 {cpk}=102.3k
  formats: [
    '{ign} | GS {gs} | CP {cpk}',
    '{ign} | {gs} | {cpk}',
  ],

  // Battleground filter: battleground mode boosts CP/GS a lot (e.g. 111k -> 300k).
  // A jump bigger than these ratios isn't saved until it has lasted holdHours. Drops always apply.
  boostFilter: {
    enabled: true,
    maxCpRatio: 1.5,
    maxGsRatio: 1.25,
    holdHours: 12,
    minLevel: 45,
  },

  // How far back to read the register channel the first time the bot sees a server.
  firstRunMessages: 50,

  // Cloudflare version: the free plan allows ~50 web requests per run, so each timer run does a
  // slice of the work (stalest characters first) and the next run carries on.
  cloudflare: {
    limits: { commands: 3, refresh: 15, renames: 8 },
    timeoutMs: 8000,      // shorter, so a slash command always answers within Cloudflare's 30s window
    retries: 2,
  },

  // Request tuning
  apiConcurrency: 6,
  discordConcurrency: 3,
  retries: 3,
  timeoutMs: 15000,
};
