'use strict';
// The /gscp stats cards (Discord embeds), one per section, built from L.parseProfile() and L.parseGear().
const fmt = n => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US') : '—');
const cap = (s, n = 1024) => (s.length > n ? s.slice(0, n - 1) + '…' : s) || '—';

// value: shown in the slash command's choice list. gear: needs the equipment API too.
const SECTIONS = [
  { value: 'overview', name: 'Overview (main stats)', gear: false },
  { value: 'daevanion', name: 'Daevanion (god stats + boards)', gear: false },
  { value: 'equipment', name: 'Equipment', gear: true },
  { value: 'arcana', name: 'Arcana, runes & amulet', gear: true },
  { value: 'skills', name: 'Skills', gear: true },
  { value: 'pet-wings', name: 'Pet & wings', gear: true },
  { value: 'skins', name: 'Skins (appearance)', gear: true },
  { value: 'titles', name: 'Titles', gear: false },
];
const needsGear = section => !!(SECTIONS.find(s => s.value === section) || {}).gear;

// Colors from NCSOFT's character pages. The API's grade names are older than the game's:
//   API Legend = in-game Epic (blue), API Epic = in-game Heroic (orange).
// In-game order: Common < Rare < Epic < Unique < Heroic (< Mythic); Special (runes, wing looks) is separate.
const GRADE = { Common: '⬜', Rare: '🟩', Legend: '🟦', Unique: '🟨', Epic: '🟧', Mythic: '🟥', Special: '💠' };
const GRADE_KEY = '⬜ Common · 🟩 Rare · 🟦 Epic · 🟨 Unique · 🟧 Heroic · 💠 Special';
const dot = g => GRADE[g] || '▫️';
const SLOT = {
  MainHand: 'Main hand', SubHand: 'Off hand', Torso: 'Chest', Pants: 'Legs', Helmet: 'Head', Shoulder: 'Shoulders',
  Cape: 'Cloak', Earring1: 'Earring', Earring2: 'Earring', Ring1: 'Ring', Ring2: 'Ring', Bracelet1: 'Bracelet', Bracelet2: 'Bracelet',
  Rune1: 'Rune', Rune2: 'Rune', EarringL: 'Earring', EarringR: 'Earring',
};
const slot = s => SLOT[s] || s.replace(/(\d+)$/, ' $1');
const plus = it => `${it.enchant ? ` +${it.enchant}` : ''}${it.exceed ? ` ★${it.exceed}` : ''}`;
const itemLine = it => `${dot(it.grade)} **${slot(it.slot)}** ${it.name}${plus(it)}`;

function header(pr, member, section) {
  const who = [pr.cls, pr.level ? `Lv. ${pr.level}` : '', pr.race].filter(Boolean).join(' · ');
  const label = (SECTIONS.find(s => s.value === section) || SECTIONS[0]).name.replace(/ \(.*\)$/, '');
  return {
    title: `📊 ${pr.name}${who ? ' — ' + who : ''}`,
    color: 0xc9a227,
    description: [
      `${pr.server}${pr.legion ? ` · Legion **${pr.legion}**` : ''}${member ? ` · <@${member}>` : ''}`,
      `Gear Score **${fmt(pr.gs)}** · Combat Power **${fmt(pr.cp)}**`,
      `**${label}**`,
    ].join('\n'),
    fields: [],
    footer: { text: 'Live from NCSOFT · /gscp stats section: to see other parts' },
  };
}

/** Lines into fields of up to 1024 chars (Discord's limit), at most `max` fields. */
function chunk(name, lines, { inline = false, max = 6 } = {}) {
  const out = [];
  let cur = '';
  for (const l of lines) {
    if (cur && cur.length + l.length + 1 > 1024) { out.push(cur); cur = ''; }
    cur = cur ? cur + '\n' + l : cap(l);
  }
  if (cur) out.push(cur);
  return out.slice(0, max).map((value, i) => ({ name: i ? '​' : name, value, inline }));
}

const statLine = s => `**${s.name}** ${s.value}${s.bonus.length ? ` — ${s.bonus.join(', ')}` : ''}`;

/** pr: profile, gear: parseGear() result (only needed for gear sections). */
function statsEmbed(pr, { member, section = 'overview', gear = null } = {}) {
  const e = header(pr, member, section);
  const f = e.fields;
  switch (section) {
    case 'daevanion': {
      const half = Math.ceil(pr.gods.length / 2);
      if (pr.gods.length) {
        f.push({ name: '✨ Daevanion stats', value: cap(pr.gods.slice(0, half).map(statLine).join('\n')), inline: true });
        f.push({ name: '​', value: cap(pr.gods.slice(half).map(statLine).join('\n')), inline: true });
      }
      if (pr.boards.length) f.push({ name: '🗺️ Boards', value: cap(pr.boards.map(b => `**${b.name}** ${b.percent}% (${b.open}/${b.total})`).join('\n')) });
      if (!f.length) f.push({ name: '✨ Daevanion', value: 'Nothing unlocked yet.' });
      break;
    }
    case 'equipment':
      e.footer.text = GRADE_KEY + '\n' + e.footer.text;
      f.push(...chunk('🛡️ Equipment', gear.gear.map(itemLine)));
      if (!gear.gear.length) f.push({ name: '🛡️ Equipment', value: 'Nothing equipped.' });
      break;
    case 'arcana':
      e.footer.text = GRADE_KEY + '\n' + e.footer.text;
      f.push(...chunk('🔮 Arcana, runes & amulet', gear.arcana.map(itemLine)));
      if (!gear.arcana.length) f.push({ name: '🔮 Arcana', value: 'Nothing equipped.' });
      break;
    case 'skills': {
      const groups = [['Active', '⚔️ Active skills'], ['Passive', '🛡️ Passive skills'], ['Dp', '💥 DP skills']];
      const known = new Set(groups.map(g => g[0]));
      for (const [cat, title] of groups) {
        const list = gear.skills.filter(k => k.category === cat).sort((a, b) => b.equipped - a.equipped || b.level - a.level);
        if (list.length) f.push(...chunk(title, list.map(k => `${cat === 'Passive' ? '•' : k.equipped ? '✅' : '▫️'} ${k.name}${k.level ? ` — Lv. ${k.level}` : ''}`), { inline: true, max: 2 }));
      }
      const other = gear.skills.filter(k => !known.has(k.category));
      if (other.length) f.push(...chunk('Other skills', other.map(k => `${k.name} — Lv. ${k.level}`), { max: 1 }));
      if (!gear.skills.length) f.push({ name: 'Skills', value: 'No skills listed.' });
      else e.footer.text = '✅ = on the skill bar · ' + e.footer.text;
      break;
    }
    case 'pet-wings': {
      const w = x => (x ? `${dot(x.grade)} ${x.name}${x.enchant ? ` +${x.enchant}` : ''}` : '—');
      f.push({ name: '🐾 Pet', value: gear.pet ? `${gear.pet.name} — Lv. ${gear.pet.level}` : '—', inline: true });
      f.push({ name: '🪽 Wings', value: w(gear.wing), inline: true });
      f.push({ name: '🎨 Wing look', value: w(gear.wingSkin), inline: true });
      break;
    }
    case 'skins':
      e.footer.text = GRADE_KEY + '\n' + e.footer.text;
      f.push(...chunk('👗 Appearance', gear.skins.map(it => `${dot(it.grade)} **${slot(it.slot)}** ${it.name}`)));
      if (!gear.skins.length) f.push({ name: '👗 Appearance', value: 'No skins equipped.' });
      break;
    case 'titles': {
      const t = pr.titles || { list: [] };
      e.description += `\nTitle shown: **${pr.title || '—'}**` + (t.total ? ` · ${fmt(t.owned)}/${fmt(t.total)} collected` : '');
      for (const x of t.list.slice(0, 10)) {
        f.push({ name: `${dot(x.grade)} ${x.category}: ${x.name}`,
          value: cap([x.equip.length ? `Equipped: ${x.equip.join(', ')}` : '', x.base.length ? `Owned: ${x.base.join(', ')}` : '',
            x.total ? `${x.owned}/${x.total} in this category` : ''].filter(Boolean).join('\n')) });
      }
      if (!t.list.length) f.push({ name: '🏷️ Titles', value: 'No titles equipped.' });
      break;
    }
    default:
      if (pr.title) e.description += `\n🏷️ ${pr.title}`;
      if (pr.main.length) f.push({ name: '💪 Main stats', value: cap(pr.main.map(statLine).join('\n')) });
      if (pr.boards.length) f.push({ name: '🗺️ Daevanion boards', value: cap(pr.boards.map(b => `${b.name} **${b.percent}%**`).join(' · ')) });
      e.footer.text = 'Live from NCSOFT · Attack, Defense, HP etc. are only shown in-game';
  }
  return e;
}

module.exports = { statsEmbed, SECTIONS, needsGear };
