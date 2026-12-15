/**
 * Small, pure rules helpers for the D&D 5e (2024) tabletop engine.
 * Keep these functions independent from Cloudflare and Supabase so they can
 * be exercised with Node's built-in test runner.
 */
export interface HitPoints {
  current: number;
  max: number;
  temp: number;
}

export interface DamageResult {
  hitPoints: HitPoints;
  applied: number;
  absorbedByTemp: number;
  defeated: boolean;
}

export function abilityModifier(score: number): number {
  if (!Number.isFinite(score) || score < 1 || score > 30) {
    throw new Error('Ability score must be between 1 and 30');
  }
  return Math.floor((score - 10) / 2);
}

export function proficiencyBonus(level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > 20) {
    throw new Error('Character level must be between 1 and 20');
  }
  return 2 + Math.floor((level - 1) / 4);
}

/** 2024 grid play: each orthogonal or diagonal square costs 5 feet. */
export function gridDistanceFeet(fromX: number, fromY: number, toX: number, toY: number, feetPerSquare = 5): number {
  if (![fromX, fromY, toX, toY, feetPerSquare].every(Number.isFinite) || feetPerSquare <= 0) {
    throw new Error('Invalid grid coordinates');
  }
  return Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY)) * feetPerSquare;
}

export function applyDamage(hp: HitPoints, damage: number): DamageResult {
  if (![hp.current, hp.max, hp.temp, damage].every(Number.isFinite) || damage < 0 || hp.max < 1) {
    throw new Error('Invalid hit point or damage value');
  }
  const normalized = {
    current: Math.max(0, Math.min(hp.max, Math.trunc(hp.current))),
    max: Math.trunc(hp.max),
    temp: Math.max(0, Math.trunc(hp.temp)),
  };
  const absorbedByTemp = Math.min(normalized.temp, Math.trunc(damage));
  const remaining = Math.max(0, Math.trunc(damage) - absorbedByTemp);
  const next = {
    ...normalized,
    temp: normalized.temp - absorbedByTemp,
    current: Math.max(0, normalized.current - remaining),
  };
  return {
    hitPoints: next,
    applied: remaining,
    absorbedByTemp,
    defeated: next.current === 0,
  };
}

export interface CantripDefinition {
  name: string;
  rangeFeet: number;
  damage: string;
  attackAbility: 'int' | 'wis' | 'cha';
  school: string;
}

export const CANTRIPS: Record<string, CantripDefinition> = {
  'fire bolt': { name: 'Fire Bolt', rangeFeet: 120, damage: '1d10', attackAbility: 'int', school: 'evocation' },
  'ray of frost': { name: 'Ray of Frost', rangeFeet: 60, damage: '1d8', attackAbility: 'int', school: 'evocation' },
  'eldritch blast': { name: 'Eldritch Blast', rangeFeet: 120, damage: '1d10', attackAbility: 'cha', school: 'evocation' },
};
