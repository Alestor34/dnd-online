/** Shared frontend types (mirrors server types). */

export interface DiceRollResult {
  expression: string;
  rolls: { die: number; sides: number; value: number; kept?: boolean }[];
  modifier: number;
  total: number;
  rollerId: string;
  rollerName: string;
  timestamp: number;
}

export interface Character {
  id: string;
  campaign_id: string;
  owner_id: string;
  name: string;
  portrait_url: string | null;
  race: string;
  cls: string;
  background: string;
  alignment: string;
  level: number;
  stats: { str: number; dex: number; con: number; int: number; wis: number; cha: number };
  hit_points: { current: number; max: number; temp: number };
  armor_class: number;
  speed: number;
  skills: unknown[];
  spells: unknown[];
  equipment: unknown[];
  biography: string;
  history: unknown[];
  is_private: boolean;
  saving_throws?: string[];
  spell_slots?: Array<{ level: number; max: number; used: number }>;
  conditions?: Array<{ name: string; remainingRounds?: number }>;
  concentration?: { spell?: string; targetId?: string; acBonus?: number } | null;
  damage_resistances?: string[];
  damage_vulnerabilities?: string[];
  damage_immunities?: string[];
}

export interface Campaign {
  id: string;
  slug: string;
  name: string;
  description: string;
  gm_id: string;
  settings: Record<string, unknown>;
  created_at: string;
}

export const STAT_KEYS = ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const;

export function mod(stat: number): number {
  return Math.floor((stat - 10) / 2);
}

export function statLabel(key: (typeof STAT_KEYS)[number]): string {
  return { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' }[key];
}
