/**
 * Pure D&D 5e (2024) combat primitives.
 * These helpers intentionally contain no database or Cloudflare dependencies.
 */
export interface HitPoints { current: number; max: number; temp: number }
export interface DamageResult { hitPoints: HitPoints; applied: number; absorbedByTemp: number; defeated: boolean }
export type Ability = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
export type DamageType = 'acid' | 'bludgeoning' | 'cold' | 'fire' | 'force' | 'lightning' | 'necrotic' | 'piercing' | 'poison' | 'psychic' | 'radiant' | 'slashing' | 'thunder';
export type ConditionName =
  | 'blinded' | 'charmed' | 'deafened' | 'exhaustion' | 'frightened' | 'grappled'
  | 'incapacitated' | 'invisible' | 'paralyzed' | 'petrified' | 'poisoned'
  | 'prone' | 'restrained' | 'stunned' | 'unconscious';

export interface ConditionState {
  name: ConditionName;
  sourceId?: string;
  remainingRounds?: number;
  level?: number;
  saveAtEnd?: { ability: Ability; dc: number };
}
export interface Defenses {
  resistances?: DamageType[];
  vulnerabilities?: DamageType[];
  immunities?: DamageType[];
}
export interface SpellSlotState { level: number; max: number; used: number }
export interface GridPoint { x: number; y: number }
export interface GridPathResult { path: GridPoint[]; costFeet: number }

export function abilityModifier(score: number): number {
  if (!Number.isFinite(score) || score < 1 || score > 30) throw new Error('Ability score must be between 1 and 30');
  return Math.floor((score - 10) / 2);
}
export function proficiencyBonus(level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > 20) throw new Error('Character level must be between 1 and 20');
  return 2 + Math.floor((level - 1) / 4);
}
export function gridDistanceFeet(fromX: number, fromY: number, toX: number, toY: number, feetPerSquare = 5): number {
  if (![fromX, fromY, toX, toY, feetPerSquare].every(Number.isFinite) || feetPerSquare <= 0) throw new Error('Invalid grid coordinates');
  return Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY)) * feetPerSquare;
}
export function applyDamage(hp: HitPoints, damage: number): DamageResult {
  if (![hp.current, hp.max, hp.temp, damage].every(Number.isFinite) || damage < 0 || hp.max < 1) throw new Error('Invalid hit point or damage value');
  const normalized = { current: Math.max(0, Math.min(hp.max, Math.trunc(hp.current))), max: Math.trunc(hp.max), temp: Math.max(0, Math.trunc(hp.temp)) };
  const absorbedByTemp = Math.min(normalized.temp, Math.trunc(damage));
  const remaining = Math.max(0, Math.trunc(damage) - absorbedByTemp);
  const next = { ...normalized, temp: normalized.temp - absorbedByTemp, current: Math.max(0, normalized.current - remaining) };
  return { hitPoints: next, applied: remaining, absorbedByTemp, defeated: next.current === 0 };
}
export function resolveDamage(hp: HitPoints, amount: number, type: DamageType, defenses: Defenses = {}): DamageResult & { multiplier: number; finalDamage: number } {
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Damage must be non-negative');
  let multiplier = 1;
  if (defenses.immunities?.includes(type)) multiplier = 0;
  else {
    if (defenses.resistances?.includes(type)) multiplier *= 0.5;
    if (defenses.vulnerabilities?.includes(type)) multiplier *= 2;
  }
  const finalDamage = Math.floor(amount * multiplier);
  return { ...applyDamage(hp, finalDamage), multiplier, finalDamage };
}
export function addCondition(conditions: ConditionState[], next: ConditionState): ConditionState[] {
  const valid: ConditionName[] = ['blinded','charmed','deafened','exhaustion','frightened','grappled','incapacitated','invisible','paralyzed','petrified','poisoned','prone','restrained','stunned','unconscious'];
  if (!valid.includes(next.name)) throw new Error('Unknown condition');
  if (next.remainingRounds !== undefined && (!Number.isInteger(next.remainingRounds) || next.remainingRounds < 1 || next.remainingRounds > 100)) throw new Error('Condition duration must be 1-100 rounds');
  if (next.name === 'exhaustion' && (!Number.isInteger(next.level ?? 1) || (next.level ?? 1) < 1 || (next.level ?? 1) > 6)) throw new Error('Exhaustion level must be 1-6');
  return [...conditions.filter((c) => c.name !== next.name), next];
}
export function tickConditions(conditions: ConditionState[]): ConditionState[] {
  return conditions.flatMap((c) => c.remainingRounds === undefined ? [c] : c.remainingRounds <= 1 ? [] : [{ ...c, remainingRounds: c.remainingRounds - 1 }]);
}
export function conditionAttackMode(attackerConditions: ConditionState[], targetConditions: ConditionState[], melee = true): 'advantage' | 'disadvantage' | 'normal' {
  const attacker = new Set(attackerConditions.map((c) => c.name));
  const target = new Set(targetConditions.map((c) => c.name));
  const advantage = attacker.has('invisible') || target.has('blinded') || target.has('restrained')
    || target.has('stunned') || target.has('paralyzed') || target.has('unconscious')
    || (melee && target.has('prone'));
  const disadvantage = attacker.has('blinded') || attacker.has('frightened') || attacker.has('poisoned')
    || attacker.has('restrained') || attacker.has('prone') || target.has('invisible')
    || (!melee && target.has('prone'));
  if (advantage === disadvantage) return 'normal';
  return advantage ? 'advantage' : 'disadvantage';
}
export function canTakeActions(conditions: ConditionState[]): boolean {
  return !conditions.some((c) => ['incapacitated','paralyzed','petrified','stunned','unconscious'].includes(c.name) || (c.name === 'exhaustion' && (c.level ?? 1) >= 6));
}
export function exhaustionPenalty(conditions: ConditionState[]): number {
  const exhaustion = conditions.find((c) => c.name === 'exhaustion');
  return 2 * (exhaustion?.level ?? 0);
}
export function movementSpeed(baseSpeed: number, conditions: ConditionState[]): number {
  if (conditions.some((c) => ['grappled','paralyzed','petrified','restrained','stunned','unconscious'].includes(c.name))) return 0;
  return Math.max(0, Math.trunc(baseSpeed) - 5 * (conditions.find((c) => c.name === 'exhaustion')?.level ?? 0));
}
export function consumeSpellSlot(slots: SpellSlotState[], level: number): SpellSlotState[] {
  if (!Number.isInteger(level) || level < 1 || level > 9) throw new Error('Spell level must be 1-9');
  const index = slots.findIndex((slot) => slot.level === level);
  if (index < 0 || slots[index].used >= slots[index].max) throw new Error('No spell slot available at that level');
  return slots.map((slot, i) => i === index ? { ...slot, used: slot.used + 1 } : slot);
}
export function restoreSpellSlots(slots: SpellSlotState[]): SpellSlotState[] {
  return slots.map((slot) => ({ ...slot, used: 0 }));
}
export function concentrationSaveDc(damage: number): number {
  if (!Number.isFinite(damage) || damage < 0) throw new Error('Damage must be non-negative');
  return Math.max(10, Math.floor(damage / 2));
}
/** Uniform-cost 5-foot grid pathfinder; diagonal moves cost 5 ft and corner cutting is forbidden. */
export function findGridPath(start: GridPoint, goal: GridPoint, width: number, height: number, blocked: Set<string>, occupied: Set<string>, maxFeet: number, feetPerSquare = 5): GridPathResult | null {
  const key = (p: GridPoint) => `${p.x},${p.y}`;
  const inside = (p: GridPoint) => Number.isInteger(p.x) && Number.isInteger(p.y) && p.x >= 0 && p.y >= 0 && p.x < width && p.y < height;
  if (!inside(start) || !inside(goal) || !Number.isFinite(maxFeet) || maxFeet < 0 || feetPerSquare <= 0) return null;
  if (key(start) !== key(goal) && (blocked.has(key(goal)) || occupied.has(key(goal)))) return null;
  const queue: Array<{ p: GridPoint; path: GridPoint[]; cost: number }> = [{ p: start, path: [start], cost: 0 }];
  const best = new Map<string, number>([[key(start), 0]]);
  while (queue.length) {
    queue.sort((a, b) => a.cost - b.cost);
    const current = queue.shift()!;
    if (key(current.p) === key(goal)) return { path: current.path, costFeet: current.cost };
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy) continue;
      const next = { x: current.p.x + dx, y: current.p.y + dy };
      const nextKey = key(next);
      if (!inside(next) || blocked.has(nextKey) || (occupied.has(nextKey) && nextKey !== key(goal))) continue;
      if (dx && dy && (blocked.has(`${current.p.x + dx},${current.p.y}`) || blocked.has(`${current.p.x},${current.p.y + dy}`))) continue;
      const cost = current.cost + feetPerSquare;
      if (cost > maxFeet || cost >= (best.get(nextKey) ?? Infinity)) continue;
      best.set(nextKey, cost);
      queue.push({ p: next, path: [...current.path, next], cost });
    }
  }
  return null;
}
export function opportunityAttackProvoked(from: GridPoint, to: GridPoint, enemy: GridPoint, reachFeet = 5, feetPerSquare = 5): boolean {
  return gridDistanceFeet(from.x, from.y, enemy.x, enemy.y, feetPerSquare) <= reachFeet
    && gridDistanceFeet(to.x, to.y, enemy.x, enemy.y, feetPerSquare) > reachFeet;
}
export interface CantripDefinition { name: string; rangeFeet: number; damage: string; attackAbility: 'int' | 'wis' | 'cha'; school: string; damageType: DamageType }
export const CANTRIPS: Record<string, CantripDefinition> = {
  'fire bolt': { name: 'Fire Bolt', rangeFeet: 120, damage: '1d10', attackAbility: 'int', school: 'evocation', damageType: 'fire' },
  'ray of frost': { name: 'Ray of Frost', rangeFeet: 60, damage: '1d8', attackAbility: 'int', school: 'evocation', damageType: 'cold' },
  'eldritch blast': { name: 'Eldritch Blast', rangeFeet: 120, damage: '1d10', attackAbility: 'cha', school: 'evocation', damageType: 'force' },
};

export interface CombatSpell {
  name: string;
  level: number;
  rangeFeet: number;
  kind: 'attack' | 'save' | 'heal' | 'auto';
  damage?: string;
  damageType?: DamageType;
  saveAbility?: Ability;
  concentration?: boolean;
  acBonus?: number;
}
export const COMBAT_SPELLS: Record<string, CombatSpell> = {
  'magic missile': { name: 'Magic Missile', level: 1, rangeFeet: 120, kind: 'auto', damage: '3d4+3', damageType: 'force' },
  'guiding bolt': { name: 'Guiding Bolt', level: 1, rangeFeet: 120, kind: 'attack', damage: '4d6', damageType: 'radiant' },
  'cure wounds': { name: 'Cure Wounds', level: 1, rangeFeet: 5, kind: 'heal', damage: '1d8' },
  'hold person': { name: 'Hold Person', level: 2, rangeFeet: 60, kind: 'save', saveAbility: 'wis', concentration: true },
  'shield of faith': { name: 'Shield of Faith', level: 1, rangeFeet: 60, kind: 'auto', concentration: true, acBonus: 2 },
};
export function applyHealing(hp: HitPoints, amount: number): HitPoints {
  if (![hp.current, hp.max, hp.temp, amount].every(Number.isFinite) || amount < 0 || hp.max < 1) throw new Error('Invalid healing value');
  return { current: Math.min(Math.trunc(hp.max), Math.max(0, Math.trunc(hp.current)) + Math.trunc(amount)), max: Math.trunc(hp.max), temp: Math.max(0, Math.trunc(hp.temp)) };
}
export function concentrationSaveSucceeds(d20: number, constitutionModifier: number, proficiency: number, dc: number, proficient = false): boolean {
  return d20 + constitutionModifier + (proficient ? proficiency : 0) >= dc;
}
