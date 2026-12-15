import { useState } from 'react';
import type { Character } from '../lib/types';
import { STAT_KEYS, statLabel } from '../lib/types';
import { createCharacter, emptyCharacter, type CharacterInput } from '../lib/characters';
import CharacterModel from './CharacterModel';
import { CHARACTER_PRESETS } from '../lib/characterPresets';

const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];
const RACES = ['Human', 'Elf', 'High Elf', 'Wood Elf', 'Half-Elf', 'Dwarf', 'Hill Dwarf', 'Mountain Dwarf', 'Halfling', 'Lightfoot Halfling', 'Stout Halfling', 'Gnome', 'Tiefling', 'Dragonborn', 'Half-Orc', 'Orc', 'Goliath', 'Tabaxi'];
const CLASSES = ['Barbarian', 'Bard', 'Cleric', 'Druid', 'Fighter', 'Monk', 'Paladin', 'Ranger', 'Rogue', 'Sorcerer', 'Warlock', 'Wizard'];
const BACKGROUNDS = ['Acolyte', 'Charlatan', 'Criminal', 'Entertainer', 'Folk Hero', 'Guild Artisan', 'Hermit', 'Noble', 'Outlander', 'Sage', 'Sailor', 'Soldier', 'Urchin'];

interface Props {
  campaignId: string;
  userId: string;
  onCreated: (c: Character) => void;
  onClose: () => void;
}

export default function CharacterCreator({ campaignId, userId, onCreated, onClose }: Props) {
  const [input, setInput] = useState<CharacterInput>(emptyCharacter());
  const [selectedPreset, setSelectedPreset] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function applyPreset(id: string) {
    const preset = CHARACTER_PRESETS.find((item) => item.id === id);
    if (!preset) return;
    setInput({ ...preset.input });
    setSelectedPreset(id);
    setError(null);
  }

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
    const conMod = Math.floor((stats.con - 10) / 2);
    const cls = input.cls.toLowerCase();
    const hitDie = cls.includes('wizard') ? 6
      : ['bard', 'cleric', 'druid', 'rogue', 'monk', 'warlock'].some((name) => cls.includes(name)) ? 8
      : ['fighter', 'paladin', 'ranger'].some((name) => cls.includes(name)) ? 10
      : cls.includes('barbarian') ? 12 : 8;
    const hp = Math.max(1, hitDie + conMod);
    set('stats', stats);
    set('hit_points', { current: hp, max: hp, temp: 0 });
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
      <div className="flex items-start justify-between gap-3 mb-4">
        <div><h2 className="font-display text-gold text-xl">Create your character</h2><p className="text-xs text-parchment-dim mt-1">Start with a ready-made hero, then customize anything.</p></div>
        <button type="button" className="btn-ghost text-xs px-3 py-1" onClick={onClose}>← Back</button>
      </div>

      <section className="mb-5">
        <div className="flex items-center justify-between gap-2 mb-2"><h3 className="font-display text-gold text-sm">Choose an archetype</h3><span className="text-[10px] text-parchment-dim">Level 1 · editable</span></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {CHARACTER_PRESETS.map((preset) => (
            <button type="button" key={preset.id} onClick={() => applyPreset(preset.id)}
              className={`text-left rounded-lg border p-3 transition-all ${selectedPreset === preset.id ? 'border-gold bg-gold/10 shadow-[0_0_16px_rgba(201,162,39,.12)]' : 'border-gold/15 bg-black/20 hover:border-gold/50 hover:bg-white/[.03]'}`}>
              <div className="flex items-center gap-2 mb-1"><span className="text-2xl">{preset.icon}</span><span className="min-w-0"><span className="block text-sm font-display text-parchment">{preset.title}</span><span className="block text-[10px]" style={{ color: preset.accent }}>{preset.role}</span></span>{selectedPreset === preset.id && <span className="ml-auto text-gold text-xs">✓</span>}</div>
              <p className="text-[11px] leading-relaxed text-parchment-dim">{preset.summary}</p>
            </button>
          ))}
        </div>
      </section>

      <div className="flex items-center justify-between gap-2 mb-2"><h3 className="font-display text-gold text-sm">Personal details</h3><span className="text-[10px] text-parchment-dim">All fields can be changed</span></div>
      <div className="grid gap-3 sm:grid-cols-2 mb-4">
        <input className="input-rune" placeholder="Character name *" value={input.name} onChange={(e) => set('name', e.target.value)} maxLength={60} required />
        <label className="text-xs text-parchment-dim">Race<select className="input-rune mt-1 w-full" value={input.race} onChange={(e) => set('race', e.target.value)}><option value="">Choose a race…</option>{RACES.map((race) => <option key={race} value={race}>{race}</option>)}</select></label>
        <label className="text-xs text-parchment-dim">Class<select className="input-rune mt-1 w-full" value={input.cls} onChange={(e) => set('cls', e.target.value)}><option value="">Choose a class…</option>{CLASSES.map((cls) => <option key={cls} value={cls}>{cls}</option>)}</select></label>
        <label className="text-xs text-parchment-dim">Background<select className="input-rune mt-1 w-full" value={input.background} onChange={(e) => set('background', e.target.value)}><option value="">Choose a background…</option>{BACKGROUNDS.map((background) => <option key={background} value={background}>{background}</option>)}</select></label>
        <label className="text-xs text-parchment-dim">Alignment<select className="input-rune mt-1 w-full" value={input.alignment} onChange={(e) => set('alignment', e.target.value)}><option value="">Choose alignment…</option>{['Lawful Good','Neutral Good','Chaotic Good','Lawful Neutral','True Neutral','Chaotic Neutral','Lawful Evil','Neutral Evil','Chaotic Evil','Unaligned'].map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
        <div className="flex items-center gap-2 text-sm text-parchment-dim">
          Level
          <input type="number" min={1} max={20} className="input-rune !py-1 w-20 text-center" value={input.level}
            onChange={(e) => set('level', Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)))} />
        </div>
      </div>

      <div className="flex items-center justify-between mb-2">
        <h3 className="font-display text-gold text-sm">Ability Scores</h3>
        <div className="flex gap-2">
          <button type="button" className="btn-ghost text-xs px-2 py-1" onClick={applyStandardArray}>Use Standard Array</button>
          <span className="text-xs text-parchment-dim self-center">({totalPoints} points above 8)</span>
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

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4 text-sm">
        <label className="text-parchment-dim">Spells / special abilities <span className="text-[10px]">(one per line)</span>
          <textarea className="input-rune mt-1 min-h-20" value={input.spells.map((v) => typeof v === 'string' ? v : String((v as { name?: string }).name ?? '')).join('\n')}
            onChange={(e) => set('spells', e.target.value.split('\n').map((name) => name.trim()).filter(Boolean).map((name) => ({ name, level: 0, prepared: true })))} placeholder="Add abilities or spells…" />
        </label>
        <label className="text-parchment-dim">Travel gear <span className="text-[10px]">(one per line)</span>
          <textarea className="input-rune mt-1 min-h-20" value={input.equipment.map((v) => typeof v === 'string' ? v : String((v as { name?: string }).name ?? '')).join('\n')}
            onChange={(e) => set('equipment', e.target.value.split('\n').map((name) => name.trim()).filter(Boolean).map((name) => ({ name, quantity: 1 })))} placeholder="Add useful gear…" />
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
