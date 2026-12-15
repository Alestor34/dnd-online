import test from 'node:test';
import assert from 'node:assert/strict';
import { abilityModifier, addCondition, conditionAttackMode, applyDamage, applyHealing, canTakeActions, concentrationSaveDc, consumeSpellSlot, exhaustionPenalty, findGridPath, gridDistanceFeet, movementSpeed, opportunityAttackProvoked, proficiencyBonus, resolveDamage, tickConditions } from '../src/combat-rules.ts';

test('ability modifiers use floor for odd and low scores', () => {
  assert.equal(abilityModifier(8), -1);
  assert.equal(abilityModifier(10), 0);
  assert.equal(abilityModifier(17), 3);
});

test('proficiency bonus follows character level bands', () => {
  assert.equal(proficiencyBonus(1), 2);
  assert.equal(proficiencyBonus(5), 3);
  assert.equal(proficiencyBonus(9), 4);
  assert.equal(proficiencyBonus(17), 6);
});

test('5-foot grid distance counts diagonal squares', () => {
  assert.equal(gridDistanceFeet(0, 0, 3, 1), 15);
  assert.equal(gridDistanceFeet(2, 2, 2, 2), 0);
});

test('damage is absorbed by temporary HP before current HP', () => {
  const result = applyDamage({ current: 12, max: 20, temp: 4 }, 7);
  assert.deepEqual(result.hitPoints, { current: 9, max: 20, temp: 0 });
  assert.equal(result.absorbedByTemp, 4);
  assert.equal(result.applied, 3);
  assert.equal(result.defeated, false);
});

test('damage cannot reduce current HP below zero', () => {
  const result = applyDamage({ current: 3, max: 10, temp: 0 }, 99);
  assert.equal(result.hitPoints.current, 0);
  assert.equal(result.defeated, true);
});

test('invalid scores and negative damage are rejected', () => {
  assert.throws(() => abilityModifier(0));
  assert.throws(() => proficiencyBonus(21));
  assert.throws(() => applyDamage({ current: 4, max: 10, temp: 0 }, -1));
});

test('resistance halves and vulnerability doubles damage, immunity prevents it', () => {
  const hp = { current: 20, max: 20, temp: 0 };
  assert.equal(resolveDamage(hp, 9, 'fire', { resistances: ['fire'] }).finalDamage, 4);
  assert.equal(resolveDamage(hp, 9, 'fire', { vulnerabilities: ['fire'] }).finalDamage, 18);
  assert.equal(resolveDamage(hp, 9, 'fire', { immunities: ['fire'] }).finalDamage, 0);
});

test('conditions constrain actions and movement', () => {
  const stunned = addCondition([], { name: 'stunned', remainingRounds: 2 });
  assert.equal(canTakeActions(stunned), false);
  assert.equal(movementSpeed(30, stunned), 0);
  assert.equal(tickConditions(stunned)[0].remainingRounds, 1);
});

test('condition durations expire at zero and can be removed', () => {
  const oneRound = addCondition([], { name: 'poisoned', remainingRounds: 1 });
  assert.deepEqual(tickConditions(oneRound), []);
});

test('spell slots are consumed only at their matching level', () => {
  const slots = [{ level: 1, max: 2, used: 0 }, { level: 2, max: 1, used: 1 }];
  assert.equal(consumeSpellSlot(slots, 1)[0].used, 1);
  assert.throws(() => consumeSpellSlot(slots, 2));
});

test('concentration save DC is at least 10 and scales with damage', () => {
  assert.equal(concentrationSaveDc(4), 10);
  assert.equal(concentrationSaveDc(26), 13);
});

test('healing cannot exceed maximum hit points', () => {
  assert.deepEqual(applyHealing({ current: 8, max: 10, temp: 2 }, 9), { current: 10, max: 10, temp: 2 });
});

test('pathfinding avoids blocked and occupied cells', () => {
  const path = findGridPath({ x: 0, y: 0 }, { x: 2, y: 0 }, 4, 3, new Set(['1,0']), new Set(), 20);
  assert.ok(path);
  assert.ok(!path.path.some((p) => p.x === 1 && p.y === 0));
  assert.equal(findGridPath({ x: 0, y: 0 }, { x: 2, y: 0 }, 4, 3, new Set(), new Set(['2,0']), 20), null);
});

test('diagonal path cannot cut through blocked corners', () => {
  assert.equal(findGridPath({ x: 0, y: 0 }, { x: 1, y: 1 }, 3, 3, new Set(['1,0', '0,1']), new Set(), 10), null);
});

test('opportunity attack triggers only when leaving reach', () => {
  assert.equal(opportunityAttackProvoked({ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 0, y: 1 }), true);
  assert.equal(opportunityAttackProvoked({ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 0, y: 1 }), false);
});

test('advantage and disadvantage cancel each other', () => {
  const attacker = addCondition([], { name: 'poisoned' });
  const target = addCondition([], { name: 'restrained' });
  assert.equal(conditionAttackMode(attacker, target), 'normal');
});

test('invisibility gives the defender the correct attack disadvantage', () => {
  const invisibleTarget = addCondition([], { name: 'invisible' });
  assert.equal(conditionAttackMode([], invisibleTarget), 'disadvantage');
});

test('prone targets grant melee advantage but ranged disadvantage', () => {
  const prone = addCondition([], { name: 'prone' });
  assert.equal(conditionAttackMode([], prone, true), 'advantage');
  assert.equal(conditionAttackMode([], prone, false), 'disadvantage');
});

test('exhaustion reduces d20 tests and Speed by level', () => {
  const exhaustion = addCondition([], { name: 'exhaustion', level: 2 });
  assert.equal(exhaustionPenalty(exhaustion), 4);
  assert.equal(movementSpeed(30, exhaustion), 20);
  assert.equal(canTakeActions(addCondition([], { name: 'exhaustion', level: 6 })), false);
});
