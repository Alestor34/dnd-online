/**
 * Character data layer + creation helpers.
 * Automatic calculations (modifiers, proficiencies, HP) live here so the
 * UI stays declarative. All writes go through Supabase with RLS.
 */
import { supabase } from './supabase';
import type { Character } from './types';
import { STAT_KEYS, mod } from './types';

export const SKILLS: { key: string; label: string; stat: (typeof STAT_KEYS)[number] }[] = [
  { key: 'acrobatics', label: 'Acrobatics', stat: 'dex' },
  { key: 'animal-handling', label: 'Animal Handling', stat: 'wis' },
  { key: 'arcana', label: 'Arcana', stat: 'int' },
  { key: 'athletics', label: 'Athletics', stat: 'str' },
  { key: 'deception', label: 'Deception', stat: 'cha' },
  { key: 'history', label: 'History', stat: 'int' },
  { key: 'insight', label: 'Insight', stat: 'wis' },
  { key: 'intimidation', label: 'Intimidation', stat: 'cha' },
  { key: 'investigation', label: 'Investigation', stat: 'int' },
  { key: 'medicine', label: 'Medicine', stat: 'wis' },
  { key: 'nature', label: 'Nature', stat: 'int' },
  { key: 'perception', label: 'Perception', stat: 'wis' },
  { key: 'performance', label: 'Performance', stat: 'cha' },
  { key: 'persuasion', label: 'Persuasion', stat: 'cha' },
  { key: 'religion', label: 'Religion', stat: 'wis' },
  { key: 'sleight-of-hand', label: 'Sleight of Hand', stat: 'dex' },
  { key: 'stealth', label: 'Stealth', stat: 'dex' },
  { key: 'survival', label: 'Survival', stat: 'wis' },
];

export interface CharacterInput {
  name: string;
  race: string;
  cls: string;
  background: string;
  alignment: string;
  level: number;
  stats: Character['stats'];
  hit_points: Character['hit_points'];
  armor_class: number;
  speed: number;
  skills: { key: string; proficient: boolean }[];
  saving_throws?: string[];
  spells: unknown[];
  equipment: unknown[];
  biography: string;
  portrait_url?: string | null;
}

export function emptyCharacter(): CharacterInput {
  return {
    name: '',
    race: '',
    cls: '',
    background: '',
    alignment: '',
    level: 1,
    stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    hit_points: { current: 10, max: 10, temp: 0 },
    armor_class: 10,
    speed: 30,
    skills: SKILLS.map((s) => ({ key: s.key, proficient: false })),
    saving_throws: [],
    spells: [],
    equipment: [],
    biography: '',
  };
}

/** Derived values used across the sheet UI. */
export function derived(c: Pick<Character, 'stats' | 'level' | 'skills' | 'hit_points' | 'armor_class'>) {
  const proficiency = 2 + Math.floor((c.level - 1) / 4);
  const skills = c.skills.map((entry) => {
    const meta = SKILLS.find((s) => s.key === (entry as { key: string }).key);
    const prof = (entry as { proficient: boolean }).proficient;
    const statMod = meta ? mod(c.stats[meta.stat]) : 0;
    return { ...(entry as { key: string; proficient: boolean }), label: meta?.label ?? (entry as { key: string }).key, bonus: statMod + (prof ? proficiency : 0) };
  });
  return {
    proficiency,
    skillBonuses: skills,
    statMods: Object.fromEntries(STAT_KEYS.map((k) => [k, mod(c.stats[k])])) as Record<(typeof STAT_KEYS)[number], number>,
    initiative: mod(c.stats.dex),
    maxHp: c.hit_points.max,
  };
}

export async function listCharacters(campaignId: string): Promise<Character[]> {
  const { data, error } = await supabase
    .from('characters')
    .select('*')
    .eq('campaign_id', campaignId)
    .order('name');
  if (error) throw error;
  return (data ?? []) as Character[];
}

export async function createCharacter(campaignId: string, ownerId: string, input: CharacterInput): Promise<Character> {
  const { data, error } = await supabase
    .from('characters')
    .insert({ ...input, campaign_id: campaignId, owner_id: ownerId, history: [{ ts: Date.now(), event: 'created', level: input.level }] })
    .select()
    .single();
  if (error) throw error;
  return data as Character;
}

export async function updateCharacter(id: string, patch: Partial<Character>): Promise<Character> {
  const { data, error } = await supabase
    .from('characters')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data as Character;
}

export async function deleteCharacter(id: string): Promise<void> {
  const { error } = await supabase.from('characters').delete().eq('id', id);
  if (error) throw error;
}

/** Point the member's active character slot at this character. */
export async function setActiveCharacter(campaignId: string, _userId: string, characterId: string | null) {
  const { error } = await supabase.rpc('set_active_character', {
    p_campaign_id: campaignId,
    p_character_id: characterId,
  });
  if (error) throw error;
}

/** Read the current member's selected character for this campaign. */
export async function getActiveCharacterId(campaignId: string, userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('campaign_members')
    .select('character_id')
    .eq('campaign_id', campaignId)
    .eq('user_id', userId)
    .single();
  if (error) throw error;
  return data?.character_id ?? null;
}
