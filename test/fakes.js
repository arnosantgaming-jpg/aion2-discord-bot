const L = require('../src/lib');
'use strict';
// In-memory stand-ins for Discord and the game API, used by the tests.

let seq = 1000n;
const nextId = () => String(++seq);

function fakeDiscord({ guilds, noMemberList = false, noManageChannels = false }) {
  const sent = [], replies = [], reactions = [], renames = [], edits = [], interactionReplies = [], commandUploads = [];
  const g = id => guilds.find(x => x.id === id);
  const ok = r => r.status >= 200 && r.status < 300;
  const api = {
    sent, replies, reactions, renames, edits, interactionReplies, commandUploads, ok, calls: 0,
    async me() { return { status: 200, data: { id: '100000000000000000', username: 'GS/CP Tracker' } }; },
    async guilds() { return guilds.map(x => ({ id: x.id, name: x.name })); },
    async guild(id) { const x = g(id); return { status: 200, data: { id, name: x.name, owner_id: x.owner, roles: x.roles } }; },
    async channels(id) { return { status: 200, data: g(id).channels.map(c => ({ id: c.id, name: c.name, type: c.type || 0, parent_id: c.parent_id || null, permission_overwrites: c.overwrites || [] })) }; },
    async setPermission(cid, targetId, body) {
      if (noManageChannels) return { status: 403, data: { message: 'Missing Permissions' } };
      const ch = guilds.flatMap(x => x.channels).find(c => c.id === cid);
      ch.overwrites = [...(ch.overwrites || []).filter(o => o.id !== targetId), { id: targetId, ...body }];
      return { status: 204, data: null };
    },
    async createChannel(gid, body) {
      if (noManageChannels) return { status: 403, data: { message: 'Missing Permissions' } };
      const c = { id: nextId(), name: body.name, type: body.type || 0, parent_id: body.parent_id || null, topic: body.topic, overwrites: body.permission_overwrites, messages: [] };
      g(gid).channels.push(c);
      return { status: 201, data: c };
    },
    async member(gid, uid) {
      const m = g(gid).members[uid];
      return m ? { status: 200, data: { user: { id: uid, username: m.username }, nick: m.nick || null, roles: m.roles || [] } } : { status: 404, data: { message: 'Unknown Member' } };
    },
    async listMembers(gid) {
      if (noMemberList) return { status: 403, data: { message: 'Missing Access' } };
      return { status: 200, data: Object.entries(g(gid).members).map(([uid, m]) => ({ user: { id: uid, username: m.username }, nick: m.nick || null, roles: m.roles || [] })) };
    },
    async putCommands(appId, commands) { commandUploads.push({ appId, commands }); return { status: 200, data: commands }; },
    async editOriginal(appId, token, body) { interactionReplies.push({ token, body }); return { status: 200, data: {} }; },
    async setNick(gid, uid, nick) { g(gid).members[uid].nick = nick; renames.push([gid, uid, nick]); return { status: 200, data: {} }; },
    async messages(cid, q) {
      const ch = guilds.flatMap(x => x.channels).find(c => c.id === cid);
      const after = (q.match(/after=(\d+)/) || [])[1];
      const limit = +(q.match(/limit=(\d+)/) || [0, 50])[1];
      let list = ch.messages.filter(m => !after || BigInt(m.id) > BigInt(after));
      list = list.slice(-limit).reverse();             // newest first, like Discord
      return { status: 200, data: list };
    },
    async send(cid, body) { const id = nextId(); sent.push({ cid, id, body }); return { status: 200, data: { id } }; },
    async edit(cid, mid, body) {
      if (!sent.find(s => s.id === mid)) return { status: 404, data: {} };
      edits.push({ cid, mid, body }); return { status: 200, data: { id: mid } };
    },
    async react(cid, mid, emoji) { reactions.push([mid, emoji]); return { status: 204, data: null }; },
    async reply(cid, mid, content, embeds) { replies.push({ mid, content, embeds }); return { status: 200, data: { id: nextId() } }; },
  };
  return api;
}

function msg(author, content, extra = {}) {
  return { id: nextId(), author: { id: author.id, username: author.username, bot: false }, content, ...extra };
}

/** Characters: key `${region}|${server}|${ign lower}` -> { id, gs, cp, level, cls, name } */
function fakeGame(chars) {
  const calls = { lookup: 0, stats: 0 };
  return {
    calls, chars,
    async lookup(region, server, ign) {
      calls.lookup++;
      const c = chars[`${region}|${server}|${ign.toLowerCase()}`];
      return c ? { ref: { id: c.id, serverId: '1501' } } : 'notfound';
    },
    async stats(region, ref) {
      calls.stats++;
      const c = Object.values(chars).find(x => x.id === ref.id);
      return c ? { gs: c.gs, cp: c.cp, level: c.level || 45, cls: c.cls || 'Gladiator', name: c.name } : 'stale';
    },
    // Small NCSOFT-shaped JSON run through the real parsers.
    async profile(region, ref) {
      calls.profile = (calls.profile || 0) + 1;
      const c = Object.values(chars).find(x => x.id === ref.id);
      if (!c) return 'stale';
      return L.parseProfile({
        profile: { characterName: c.name, className: 'Gladiator', characterLevel: 45, serverName: 'Siel', regionName: 'Kopitiam',
          raceName: 'Elyos', titleName: 'Tour Guide', combatPower: c.cp },
        stat: { statList: [{ type: 'STR', name: 'STR', value: 120, statSecondList: ['Attack increase +5'] },
          { type: 'Nezekan', name: 'Nezekan', value: 30, statSecondList: ['Defense +60'] }, { type: 'ItemLevel', name: 'Item Level', value: c.gs }] },
        daevanion: { boardList: [{ name: 'Nezekan', open: 1, openPercent: 66, openNodeCount: 58, totalNodeCount: 88 }] },
        title: { ownedCount: 256, totalCount: 307, titleList: [{ equipCategory: 'Attack', grade: 'Unique', name: 'Unbound by Genus',
          ownedCount: 85, totalCount: 106, equipStatList: [{ desc: 'Critical Hit +68' }], statList: [{ desc: 'PvE Damage Boost +1%' }] }] },
      });
    },
    async gear(region, ref) {
      calls.gear = (calls.gear || 0) + 1;
      return L.parseGear({
        equipment: {
          equipmentList: [
            { slotPos: 41, slotPosName: 'Arcana1', name: 'Chalice of Vigor', grade: 'Unique', enchantLevel: 5, exceedLevel: 0 },
            { slotPos: 1, slotPosName: 'MainHand', name: 'Dragon Lord Greatsword', grade: 'Unique', enchantLevel: 15, exceedLevel: 4 },
          ],
          skinList: [{ slotPos: 3, slotPosName: 'Helmet', name: 'Lazy Day Pajamas (Helm)', grade: 'Special' }],
        },
        petwing: { pet: { name: 'Little Ghost', level: 3 }, wing: { name: 'Talisra Wings', grade: 'Unique', enchantLevel: 0 } },
        skill: { skillList: [{ name: 'Keen Strike', category: 'Active', skillLevel: 12, equip: 1, acquired: 1 },
          { name: 'Wrath Wave', category: 'Dp', skillLevel: 0, equip: 0, acquired: 0 }] },
      });
    },
  };
}

module.exports = { fakeDiscord, fakeGame, msg, nextId };
