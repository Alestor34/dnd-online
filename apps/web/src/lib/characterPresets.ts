import type { Character } from './types';
import type { CharacterInput } from './characters';

export interface CharacterPreset {
  id: string;
  title: string;
  role: string;
  summary: string;
  icon: string;
  accent: string;
  input: Omit<CharacterInput, 'name'> & { name: string };
}

const skills = (...chosen: string[]) => [
  'acrobatics','animal-handling','arcana','athletics','deception','history','insight',
  'intimidation','investigation','medicine','nature','perception','performance',
  'persuasion','religion','sleight-of-hand','stealth','survival',
].map((key) => ({ key, proficient: chosen.includes(key) }));

function preset(data: {
  id: string; title: string; role: string; summary: string; icon: string; accent: string;
  name: string; race: string; cls: string; background: string; alignment: string;
  stats: Character['stats']; hitDie: number; armor: number; saves: string[];
  skills: string[]; biography: string; gear: string[]; spells?: string[];
}): CharacterPreset {
  const con = Math.floor((data.stats.con - 10) / 2);
  const hp = Math.max(1, data.hitDie + con);
  return {
    id: data.id, title: data.title, role: data.role, summary: data.summary,
    icon: data.icon, accent: data.accent,
    input: {
      name: data.name, race: data.race, cls: data.cls, background: data.background,
      alignment: data.alignment, level: 1, stats: data.stats,
      hit_points: { current: hp, max: hp, temp: 0 },
      armor_class: data.armor, speed: 30, skills: skills(...data.skills),
      saving_throws: data.saves,
      spells: (data.spells ?? []).map((name) => ({ name, level: 0, prepared: true })),
      equipment: data.gear.map((name) => ({ name, quantity: 1 })),
      biography: data.biography,
    },
  };
}

/** Ready-to-play level-one archetypes using the standard array. */
export const CHARACTER_PRESETS: CharacterPreset[] = [
  preset({
    id: 'human-guardian', title: 'The Guardian', role: 'Human Fighter', summary: 'Durable front-line protector; simple, reliable checks and strong endurance.',
    icon: '🛡️', accent: '#c58a43', name: 'Kael Ironmark', race: 'Human', cls: 'Fighter',
    background: 'Soldier', alignment: 'Lawful Good',
    stats: { str: 15, dex: 12, con: 14, int: 10, wis: 13, cha: 8 },
    hitDie: 10, armor: 16, saves: ['str','con'], skills: ['athletics','perception'],
    gear: ['Explorer’s pack','Travel cloak','Signet of the old company'],
    biography: 'Kael once guarded a remote mountain pass. After a storm buried the road and scattered his company, he began guiding travelers through dangerous country. He believes courage matters most when it protects someone else.',
  }),
  preset({
    id: 'elf-scholar', title: 'The Scholar', role: 'High Elf Wizard', summary: 'A thoughtful spellcaster focused on knowledge, investigation and utility magic.',
    icon: '✨', accent: '#6f93b3', name: 'Elyra Vey', race: 'High Elf', cls: 'Wizard',
    background: 'Sage', alignment: 'Neutral Good',
    stats: { str: 8, dex: 14, con: 13, int: 15, wis: 12, cha: 10 },
    hitDie: 6, armor: 12, saves: ['int','wis'], skills: ['arcana','investigation'],
    gear: ['Spellbook','Ink and parchment','Component pouch','Research notes'],
    spells: ['Arcane Spark','Mage Hand','Shielding Ward'],
    biography: 'Elyra left the university after discovering that several pages had been removed from its oldest atlas. She travels to recover the missing history, not realizing that the map is slowly changing.',
  }),
  preset({
    id: 'dwarf-healer', title: 'The Hearthkeeper', role: 'Hill Dwarf Cleric', summary: 'Support and healing specialist with strong insight and medical knowledge.',
    icon: '🌟', accent: '#d6b45b', name: 'Borin Stoneward', race: 'Hill Dwarf', cls: 'Cleric',
    background: 'Acolyte', alignment: 'Lawful Good',
    stats: { str: 13, dex: 10, con: 14, int: 8, wis: 15, cha: 12 },
    hitDie: 8, armor: 16, saves: ['wis','cha'], skills: ['insight','medicine'],
    gear: ['Holy symbol','Healer’s kit','Prayer journal','Traveler’s pack'],
    spells: ['Guiding Light','Sacred Flame','Healing Word'],
    biography: 'Borin served as the keeper of a small roadside shrine. He believes every traveler deserves shelter and every mystery deserves patience. His quiet pilgrimage has led him far beyond the hills he calls home.',
  }),
  preset({
    id: 'halfling-scout', title: 'The Wayfinder', role: 'Lightfoot Halfling Rogue', summary: 'Quick, observant and skilled at stealth, exploration and delicate tasks.',
    icon: '🍃', accent: '#83a66a', name: 'Pip Underbough', race: 'Lightfoot Halfling', cls: 'Rogue',
    background: 'Urchin', alignment: 'Chaotic Good',
    stats: { str: 8, dex: 15, con: 13, int: 12, wis: 10, cha: 14 },
    hitDie: 8, armor: 14, saves: ['dex','int'], skills: ['stealth','acrobatics','sleight-of-hand','perception'],
    gear: ['Explorer’s pack','Folded city maps','Small notebook','Disguise kit'],
    biography: 'Pip knows the hidden lanes and forgotten stairways of half a dozen cities. A small act of kindness once changed their life, and now they make a habit of helping people who have nowhere else to turn.',
  }),
  preset({
    id: 'tiefling-bard', title: 'The Storyteller', role: 'Tiefling Bard', summary: 'Social specialist who supports allies through inspiration and versatile magic.',
    icon: '🎼', accent: '#bd7181', name: 'Mira Embervoice', race: 'Tiefling', cls: 'Bard',
    background: 'Entertainer', alignment: 'Chaotic Good',
    stats: { str: 8, dex: 14, con: 12, int: 10, wis: 13, cha: 15 },
    hitDie: 8, armor: 13, saves: ['dex','cha'], skills: ['persuasion','performance','insight'],
    gear: ['Musical instrument','Traveler’s clothes','Collection of folktales','Disguise kit'],
    spells: ['Dissonant Note','Healing Word','Minor Illusion'],
    biography: 'Mira collects stories that people are afraid to tell aloud. Her performances turn old rumors into unforgettable tales, and her greatest ambition is to give a voice to the forgotten.',
  }),
  preset({
    id: 'half-elf-druid', title: 'The Greenwarden', role: 'Half-Elf Druid', summary: 'Nature-focused explorer with strong perception, survival and restorative magic.',
    icon: '🌿', accent: '#79a889', name: 'Thalia Greenwhisper', race: 'Half-Elf', cls: 'Druid',
    background: 'Outlander', alignment: 'Neutral',
    stats: { str: 10, dex: 13, con: 14, int: 12, wis: 15, cha: 8 },
    hitDie: 8, armor: 13, saves: ['int','wis'], skills: ['nature','survival','animal-handling'],
    gear: ['Herbalism kit','Field journal','Wooden token','Explorer’s pack'],
    spells: ['Nature’s Whisper','Goodberry','Entangling Vines'],
    biography: 'Thalia grew up at the edge of an ancient woodland where paths appear only to those who listen. She has come to the cities to understand why the rivers are changing their course.',
  }),
];
