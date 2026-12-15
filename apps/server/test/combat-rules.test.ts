import test from 'node:test';
import assert from 'node:assert/strict';
import { abilityModifier, applyDamage, gridDistanceFeet, proficiencyBonus } from '../src/combat-rules.ts';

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
