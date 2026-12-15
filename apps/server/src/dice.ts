/**
 * Secure, server-authoritative dice engine.
 * All roll results are computed here and never trusted from clients.
 * Uses WebCrypto (crypto.getRandomValues) - cryptographically secure RNG.
 */

export interface DiceRollResult {
  expression: string;
  rolls: { die: number; sides: number; value: number; kept?: boolean }[];
  modifier: number;
  total: number;
  rollerId: string;
  rollerName: string;
  timestamp: number;
}

const MAX_DICE = 50;      // total dice per roll
const MAX_SIDES = 1000;   // sides per die
const MAX_MODIFIER = 1000;
const MAX_TERM_LENGTH = 64;

/** Uniform secure integer in [1, sides]. */
function secureRoll(sides: number): number {
  if (sides <= 0) throw new Error('Die must have at least 1 side');
  // Rejection sampling to avoid modulo bias.
  const max = 0xffffffff;
  const limit = max - (max % sides);
  const buf = new Uint32Array(1);
  let v: number;
  do {
    crypto.getRandomValues(buf);
    v = buf[0];
  } while (v >= limit);
  return (v % sides) + 1;
}

/**
 * Parse and evaluate expressions like:
 *   "20", "1d20", "2d6+3", "4d6", "1d100", "3d8 - 1", "2d20kh1"
 * Supports dice notation with optional keep-highest (khN) / keep-lowest (klN)
 * and an optional flat modifier. d100 = percentile.
 */
export function rollDice(expression: string, rollerId: string, rollerName: string): DiceRollResult {
  const expr = expression.trim().toLowerCase().replace(/\s+/g, '');
  if (!expr || expr.length > MAX_TERM_LENGTH) throw new Error('Invalid dice expression');

  const m = /^(?:(\d*)d(\d+)((?:kh|kl)\d+)?|(-?\d+))([+-]\d+)?$/.exec(expr);
  if (!m) throw new Error('Unrecognized dice expression');

  const modifier = m[5] ? parseInt(m[5], 10) : 0;
  if (Math.abs(modifier) > MAX_MODIFIER) throw new Error('Modifier out of range');

  const rolls: { die: number; sides: number; value: number; kept?: boolean }[] = [];

  if (m[2] !== undefined) {
    const count = m[1] === '' || m[1] === undefined ? 1 : parseInt(m[1], 10);
    const sides = parseInt(m[2], 10);
    if (count < 1 || count > MAX_DICE) throw new Error(`Dice count must be 1-${MAX_DICE}`);
    if (sides < 2 || sides > MAX_SIDES) throw new Error(`Die sides must be 2-${MAX_SIDES}`);

    for (let i = 0; i < count; i++) rolls.push({ die: i + 1, sides, value: secureRoll(sides), kept: true });

    // keep-highest / keep-lowest (e.g. 4d6kh3)
    const keepMatch = m[3] ? /^(kh|kl)(\d+)$/.exec(m[3]) : null;
    if (keepMatch) {
      const n = parseInt(keepMatch[2], 10);
      if (!Number.isInteger(n) || n < 1 || n > rolls.length) {
        throw new Error(`Keep count must be 1-${rolls.length}`);
      }
      const sorted = [...rolls].sort((a, b) => (keepMatch[1] === 'kh' ? b.value - a.value : a.value - b.value));
      const kept = new Set(sorted.slice(0, n).map((r) => r.die));
      // Preserve every rolled face for the log/animation; kept controls scoring.
      for (const r of rolls) r.kept = kept.has(r.die);
    }
  }
  // else: flat number expression like "17" -> no dice, value handled as total below

  const diceTotal = rolls.reduce((s, r) => s + (r.kept === false ? 0 : r.value), 0);
  const flat = m[2] === undefined ? parseInt(m[4] ?? '0', 10) : 0;
  const total = diceTotal + flat + modifier;

  return { expression, rolls, modifier, total, rollerId, rollerName, timestamp: Date.now() };
}

/** Quick ability check: roll 1d20 + mod with advantage/disadvantage. */
export function rollAbility(modifier: number, mode: 'normal' | 'advantage' | 'disadvantage', rollerId: string, rollerName: string): DiceRollResult {
  if (mode === 'normal') return rollDice(`1d20+${modifier}`, rollerId, rollerName);
  const res = rollDice(`2d20+${modifier}`, rollerId, rollerName);
  const [a, b] = res.rolls;
  const keptDie = mode === 'advantage'
    ? (a.value >= b.value ? a : b)
    : (a.value <= b.value ? a : b);
  res.rolls = res.rolls.map((die) => ({ ...die, kept: die.die === keptDie.die }));
  res.total = keptDie.value + modifier;
  return res;
}
