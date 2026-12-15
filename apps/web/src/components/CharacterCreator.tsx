import { useState } from 'react';
import type { Character } from '../lib/types';
import { STAT_KEYS, statLabel } from '../lib/types';
import { createCharacter, emptyCharacter, type CharacterInput } from '../lib/characters';
import CharacterModel from './CharacterModel';

const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];

interface Props {
  campaignId: string;
  userId: string;
  onCreated: (c: Character) => void;
  onClose: () => void;
}

export default function CharacterCreator({ campaignId, userId, onCreated, onClose }: Props) {
  const [input, setInput] = useState<CharacterInput>(emptyCharacter());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function set<K extends keyof CharacterInput>(key: K, value: CharacterInput[K]) {
    setInput((prev) => ({ ...prev, [key]: value }));
  }

  function setStat(k: (typeof STAT_KEYS)[number], delta: number) {
    setInput((prev) => ({ ...prev, stats: { ...prev.stats, [k]: Math.max(1, Math.min(20, prev.stats[k] + delta)) } }));
  }

  function applyStandardArray() {
    const stats = { ...input.stats };
    const order: (typeof STAT_KEYS)[number][] = ['str', 'con', 'dex', 'cha', 'int', 'wis'];
    order.forEach((k, i) => { stats[k] = STANDARD_ARRAY[i]; });
    // HP recalculation suggestion: level 1 → 10 + con mod for a fresh hero is class-dependent;
    // keep it simple: max HP = 10 + con mod + 2 per level beyond 1.
    const conMod = Math.floor((stats.con - 10) / 2);
    set('stats', stats);
    set('hit_points', { current: 10 + conMod, max: 10 + conMod, temp: 0 });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!input.name.trim()) { setError('Your character needs a name.'); return; }
    setBusy(true);
    setError(null);
    try {
      const c = await createCharacter(campaignId, userId, { ...input, name: input.name.trim() });
      onCreated(c);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create character');
    } finally {
      setBusy(false);
    }
  }

  const totalPoints = STAT_KEYS.reduce((s, k) => s + (input.stats[k] - 8), 0);

  return (
    <form onSubmit={submit} className="panel p-5 max-w-2xl mx-auto w-full fade-in-up">
      <h2 className="font-display text-gold text-xl mb-4">Forge a Character</h2>

      <div className="grid gap-3 sm:grid-cols-2 mb-4">
        <input className="input-rune" placeholder="Character name *" value={input.name} onChange={(e) => set('name', e.target.value)} maxLength={60} required />
        <input className="input-rune" placeholder="Race / species" value={input.race} onChange={(e) => set('race', e.target.value)} maxLength={40} />
        <input className="input-rune" placeholder="Class" value={input.cls} onChange={(e) => set('cls', e.target.value)} maxLength={40} />
        <input className="input-rune" placeholder="Background" value={input.background} onChange={(e) => set('background', e.target.value)} maxLength={40} />
        <input className="input-rune" placeholder="Alignment (e.g. Chaotic Good)" value={input.alignment} onChange={(e) => set('alignment', e.target.value)} maxLength={40} />
        <div className="flex items-center gap-2 text-sm text-parchment-dim">
          Level
          <input type="number" min={1} max={20} className="input-rune !py-1 w-20 text-center" value={input.level}
            onChange={(e) => set('level', Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)))} />
        </div>
      </div>

      <div className="flex items-center justify-between mb-2">
        <h3 className="font-display text-gold text-sm">Ability Scores</h3>
        <div className="flex gap-2">
          <button type="button" className="btn-ghost text-xs px-2 py-1" onClick={applyStandardArray}>Standard Array</button>
          <span className="text-xs text-parchment-dim self-center">({totalPoints} pts over 8)</span>
        </div>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 mb-4">
        {STAT_KEYS.map((k) => (
          <div key={k} className="panel-inset p-2 text-center">
            <div className="text-[9px] uppercase tracking-widest text-parchment-dim">{statLabel(k)}</div>
            <div className="text-xl font-display text-gold">{input.stats[k]}</div>
            <div className="flex justify-center gap-1 mt-1">
              <button type="button" className="w-6 h-6 rounded border border-gold/30 text-gold hover:bg-gold/10" onClick={() => setStat(k, -1)}>−</button>
              <button type="button" className="w-6 h-6 rounded border border-gold/30 text-gold hover:bg-gold/10" onClick={() => setStat(k, 1)}>+</button>
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-3 mb-4 text-sm">
        <label className="text-parchment-dim">Max HP
          <input type="number" className="input-rune mt-1" value={input.hit_points.max}
            onChange={(e) => { const max = Math.max(1, parseInt(e.target.value, 10) || 1); set('hit_points', { current: max, max, temp: 0 }); }} />
        </label>
        <label className="text-parchment-dim">Armor Class
          <input type="number" className="input-rune mt-1" value={input.armor_class} onChange={(e) => set('armor_class', parseInt(e.target.value, 10) || 0)} />
        </label>
        <label className="text-parchment-dim">Speed (ft)
          <input type="number" className="input-rune mt-1" value={input.speed} onChange={(e) => set('speed', parseInt(e.target.value, 10) || 0)} />
        </label>
      </div>

      <textarea className="input-rune min-h-20 mb-4" placeholder="Biography (optional)" value={input.biography} onChange={(e) => set('biography', e.target.value)} />

      {/* Live 3D preview: the hero reshapes as you type race & class */}
      <div className="panel-inset mb-4 relative">
        <CharacterModel race={input.race} cls={input.cls} className="w-full h-64" />
        <p className="absolute top-2 inset-x-0 text-center text-[10px] text-parchment-dim/70 font-fell italic pointer-events-none">
          your hero takes shape — try “elf” + “wizard”, “dwarf” + “fighter”…
        </p>
      </div>

      {error && <p className="text-burgundy-bright text-sm mb-3">{error}</p>}
      <div className="flex gap-3 justify-end">
        <button type="button" className="btn-ghost text-sm" onClick={onClose}>Cancel</button>
        <button className="btn-gold" disabled={busy}>{busy ? '…' : 'Create Character'}</button>
      </div>
    </form>
  );
}
