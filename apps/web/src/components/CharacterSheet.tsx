import { useRef, useState } from 'react';
import type { Character } from '../lib/types';
import { STAT_KEYS, statLabel } from '../lib/types';
import { derived, updateCharacter } from '../lib/characters';
import { supabase } from '../lib/supabase';
import CharacterModel from './CharacterModel';
import { useRoom } from '../lib/roomStore';

interface Props {
  character: Character;
  isOwner: boolean;
  canRoll?: boolean;
  onSaved: (c: Character) => void;
  onClose: () => void;
}

/**
 * Editable character sheet with debounced autosave (800ms after last edit).
 * Owners edit everything; non-owners get a read-only view.
 */
export default function CharacterSheet({ character, isOwner, canRoll = isOwner, onSaved, onClose }: Props) {
  const sendCharacterCheck = useRoom((s) => s.sendCharacterCheck);
  const [draft, setDraft] = useState<Character>(character);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [hpDelta, setHpDelta] = useState('');
  const [show3d, setShow3d] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Partial<Character>>({});

  const d = derived(draft);
  const itemName = (item: unknown) => typeof item === 'string' ? item : String((item as { name?: string })?.name ?? '');
  const spellsText = (draft.spells ?? []).map(itemName).filter(Boolean).join('\n');
  const equipmentText = (draft.equipment ?? []).map(itemName).filter(Boolean).join('\n');

  function patch(p: Partial<Character>) {
    if (!isOwner) return;
    setDraft((prev) => ({ ...prev, ...p }));
    pending.current = { ...pending.current, ...p };
    setSaveState('saving');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      const update = pending.current;
      pending.current = {};
      try {
        const saved = await updateCharacter(character.id, update);
        onSaved(saved);
        setSaveState('saved');
        setTimeout(() => setSaveState('idle'), 1500);
      } catch (e) {
        console.error('autosave failed', e);
        setSaveState('error');
      }
    }, 800);
  }

  async function uploadPortrait(file: File) {
    if (!isOwner) return;
    try {
      const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${draft.owner_id}/${Date.now()}-${safe}`;
      const { error } = await supabase.storage.from('portraits').upload(path, file, { upsert: true });
      if (error) throw error;
      const { data } = supabase.storage.from('portraits').getPublicUrl(path);
      patch({ portrait_url: data.publicUrl });
    } catch (e) {
      console.error('portrait upload failed', e);
    }
  }

  function applyHp(delta: number) {
    const n = Math.abs(parseInt(hpDelta, 10));
    if (!n || Number.isNaN(n)) return;
    const current = Math.max(0, Math.min(draft.hit_points.max, draft.hit_points.current + delta * n));
    patch({ hit_points: { ...draft.hit_points, current } });
    setHpDelta('');
  }

  const stepper = (onDec: () => void, onInc: () => void) =>
    isOwner ? (
      <div className="flex justify-center gap-1 mt-1">
        <button className="w-6 h-6 rounded border border-gold/30 text-gold hover:bg-gold/10 text-sm leading-none" onClick={onDec}>−</button>
        <button className="w-6 h-6 rounded border border-gold/30 text-gold hover:bg-gold/10 text-sm leading-none" onClick={onInc}>+</button>
      </div>
    ) : null;

  return (
    <div className="panel p-5 max-w-3xl mx-auto w-full fade-in-up">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div className="flex gap-4 items-center">
          {/* Portrait */}
          <div className="w-20 h-20 rounded border border-gold/40 overflow-hidden bg-black/40 shrink-0 relative group">
            {draft.portrait_url ? (
              <img src={draft.portrait_url} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-3xl text-gold-dim">🛡</div>
            )}
            {isOwner && (
              <label className="absolute inset-0 flex items-center justify-center bg-black/70 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer text-xs text-gold">
                Change
                <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && uploadPortrait(e.target.files[0])} />
              </label>
            )}
          </div>
          <div>
            {isOwner ? (
              <input className="input-rune font-display text-xl !py-1 mb-1" value={draft.name} onChange={(e) => patch({ name: e.target.value })} placeholder="Character name" />
            ) : (
              <h2 className="font-display text-gold text-xl">{draft.name}</h2>
            )}
            <p className="text-parchment-dim text-sm">
              Level {draft.level} {draft.cls || '—'} · {draft.race || '—'} · {draft.background || '—'}
              {draft.alignment && <> · {draft.alignment}</>}
            </p>
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <button className="btn-ghost text-xs px-3 py-1" onClick={onClose}>← Back</button>
          <span className={`text-[10px] ${saveState === 'error' ? 'text-burgundy-bright' : saveState === 'idle' ? 'text-transparent' : 'text-arcane-bright'}`}>
            {saveState === 'saving' ? 'saving…' : saveState === 'saved' ? '✓ saved' : saveState === 'error' ? 'save failed' : '·'}
          </span>
        </div>
      </div>

      {/* 3D figure */}
      <div className="mb-4">
        <button
          className="btn-ghost text-xs px-3 py-1"
          onClick={() => setShow3d((v) => !v)}
        >
          {show3d ? '▾ Hide 3D figure' : '▸ View 3D figure'}
        </button>
        {show3d && (
          <div className="panel-inset mt-2 relative fade-in-up">
            <CharacterModel race={draft.race} cls={draft.cls} className="w-full h-72" />
            <p className="absolute bottom-2 inset-x-0 text-center text-[10px] text-parchment-dim/70 font-fell italic pointer-events-none">
              drag to orbit · scroll to zoom — gear follows class, build follows race
            </p>
          </div>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 mb-4">
        {STAT_KEYS.map((k) => (
          <div key={k} className="panel-inset p-2 text-center">
            <div className="text-[9px] uppercase tracking-widest text-parchment-dim">{statLabel(k)}</div>
            <div className="text-2xl font-display text-gold">{draft.stats[k]}</div>
            <div className="text-xs text-arcane-bright">{d.statMods[k] >= 0 ? '+' : ''}{d.statMods[k]}</div>
            {stepper(
              () => patch({ stats: { ...draft.stats, [k]: Math.max(1, draft.stats[k] - 1) } }),
              () => patch({ stats: { ...draft.stats, [k]: Math.min(20, draft.stats[k] + 1) } }),
            )}
            {canRoll && <button className="mt-1 text-[10px] text-gold hover:text-gold-bright" onClick={() => sendCharacterCheck(draft.id, undefined, k, 'normal', 'ability')}>Check</button>}
          </div>
        ))}
      </div>

      {/* Combat basics + level */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-4 text-center">
        <div className="panel-inset p-2">
          <div className="text-[9px] uppercase tracking-widest text-parchment-dim">Level</div>
          <div className="text-lg font-display text-parchment">{isOwner ? (
            <input type="number" min={1} max={20} className="input-rune !py-0 text-center w-16" value={draft.level}
              onChange={(e) => patch({ level: Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)) })} />) : draft.level}</div>
        </div>
        <div className="panel-inset p-2">
          <div className="text-[9px] uppercase tracking-widest text-parchment-dim">Armor Class</div>
          <div className="text-lg font-display text-parchment">{isOwner ? (
            <input type="number" className="input-rune !py-0 text-center w-16" value={draft.armor_class}
              onChange={(e) => patch({ armor_class: parseInt(e.target.value, 10) || 0 })} />) : draft.armor_class}</div>
        </div>
        <div className="panel-inset p-2">
          <div className="text-[9px] uppercase tracking-widest text-parchment-dim">Initiative</div>
          <div className="text-lg font-display text-parchment">{d.initiative >= 0 ? '+' : ''}{d.initiative}</div>
        </div>
        <div className="panel-inset p-2">
          <div className="text-[9px] uppercase tracking-widest text-parchment-dim">Speed</div>
          <div className="text-lg font-display text-parchment">{isOwner ? (
            <input type="number" className="input-rune !py-0 text-center w-16" value={draft.speed}
              onChange={(e) => patch({ speed: parseInt(e.target.value, 10) || 0 })} />) : draft.speed}</div>
        </div>
        <div className="panel-inset p-2">
          <div className="text-[9px] uppercase tracking-widest text-parchment-dim">Proficiency</div>
          <div className="text-lg font-display text-parchment">+{d.proficiency}</div>
        </div>
      </div>

      {/* Hit points */}
      <div className="panel-inset p-3 mb-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <span className="text-[9px] uppercase tracking-widest text-parchment-dim mr-2">Hit Points</span>
            <span className={`font-display text-xl ${draft.hit_points.current <= 0 ? 'text-burgundy-bright' : 'text-gold-bright'}`}>
              {draft.hit_points.current}</span>
            <span className="text-parchment-dim"> / {draft.hit_points.max}</span>
            {draft.hit_points.temp > 0 && <span className="text-arcane-bright text-sm ml-2">+{draft.hit_points.temp} temp</span>}
          </div>
          {isOwner && (
            <div className="flex items-center gap-2">
              <input className="input-rune !py-1 w-20 text-center" type="number" placeholder="amt" value={hpDelta}
                onChange={(e) => setHpDelta(e.target.value)} />
              <button className="btn-ghost text-xs px-3 py-1 !border-burgundy-bright/50 !text-burgundy-bright" onClick={() => applyHp(-1)}>Damage</button>
              <button className="btn-ghost text-xs px-3 py-1 !border-green-700/60 !text-green-400" onClick={() => applyHp(1)}>Heal</button>
              <label className="text-[10px] text-parchment-dim">Max
                <input type="number" className="input-rune !py-0.5 !w-16 ml-1 text-center"
                  value={draft.hit_points.max}
                  onChange={(e) => {
                    const max = Math.max(1, parseInt(e.target.value, 10) || 1);
                    patch({ hit_points: { ...draft.hit_points, max, current: Math.min(draft.hit_points.current, max) } });
                  }} />
              </label>
            </div>
          )}
        </div>
        {/* HP bar */}
        <div className="h-2 mt-2 rounded bg-black/50 overflow-hidden">
          <div className={`h-full transition-all ${draft.hit_points.current / draft.hit_points.max > 0.5 ? 'bg-green-700' : draft.hit_points.current / draft.hit_points.max > 0.25 ? 'bg-ember' : 'bg-burgundy-bright'}`}
            style={{ width: `${Math.max(0, Math.min(100, (draft.hit_points.current / draft.hit_points.max) * 100))}}%` }} />
        </div>
      </div>

      {/* Saving throws */}
      <div className="mb-4">
        <h3 className="font-display text-gold text-sm mb-2">Saving Throws</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {STAT_KEYS.map((k) => {
            const proficient = Array.isArray(draft.saving_throws) && draft.saving_throws.includes(k);
            return (
              <div key={k} className="panel-inset px-2 py-1.5 flex items-center justify-between gap-2 text-xs">
                <span className="text-parchment-dim flex items-center gap-1">{isOwner && <input type="checkbox" checked={proficient} onChange={(e) => patch({ saving_throws: e.target.checked ? [...(draft.saving_throws ?? []), k] : (draft.saving_throws ?? []).filter((s) => s !== k) })} className="accent-[#c9a227]" />} {statLabel(k)} {proficient ? '★' : ''}</span>
                {canRoll && <button className="text-gold hover:text-gold-bright" onClick={() => sendCharacterCheck(draft.id, undefined, k, 'normal', 'save')}>Roll</button>}
              </div>
            );
          })}
        </div>
        <p className="text-[10px] text-parchment-dim/60 mt-1">★ indicates proficiency configured in the character data.</p>
      </div>

      {/* Skills */}
      <div className="mb-4">
        <h3 className="font-display text-gold text-sm mb-2">Skills <span className="text-parchment-dim/60 text-xs font-body">(+{d.proficiency} when proficient)</span></h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
          {d.skillBonuses.map((s) => (
            <label key={s.key} className="flex items-center justify-between text-sm px-1 py-0.5 rounded hover:bg-white/5">
              <span className="flex items-center gap-2">
                {isOwner && (
                  <input type="checkbox" checked={s.proficient}
                    onChange={(e) => patch({ skills: draft.skills.map((sk) => (sk as { key: string }).key === s.key ? { key: s.key, proficient: e.target.checked } : sk) })}
                    className="accent-[#c9a227]" />
                )}
                <span className={s.proficient ? 'text-parchment' : 'text-parchment-dim'}>{s.label}</span>
              </span>
              <span className="flex items-center gap-2">
                <span className={s.proficient ? 'text-gold-bright font-display' : 'text-parchment-dim'}>{s.bonus >= 0 ? '+' : ''}{s.bonus}</span>
                {canRoll && <button className="text-[10px] text-gold hover:text-gold-bright" onClick={() => sendCharacterCheck(draft.id, s.key)}>Roll</button>}
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* Spell slots */}
      <section className="panel-inset p-3 mb-4">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h3 className="font-display text-gold text-sm">Spell Slots</h3>
          {isOwner && <button className="btn-ghost text-[10px] px-2 py-1" onClick={() => patch({ spell_slots: [...(draft.spell_slots ?? []), { level: Math.max(1, Math.min(9, Math.max(0, ...(draft.spell_slots ?? []).map((s) => s.level)) + 1)), max: 2, used: 0 }] })} disabled={(draft.spell_slots ?? []).length >= 9}>+ Add slot level</button>}
        </div>
        {(draft.spell_slots ?? []).length ? <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {[...(draft.spell_slots ?? [])].sort((a, b) => a.level - b.level).map((slot) => (
            <div key={slot.level} className="rounded border border-gold/20 p-2 flex items-center justify-between gap-2 text-xs">
              <strong className="text-parchment">Level {slot.level}</strong>
              {isOwner ? <>
                <label className="text-parchment-dim">Max <input type="number" min={0} max={20} className="input-rune !py-0 w-12 text-center" value={slot.max} onChange={(e) => patch({ spell_slots: (draft.spell_slots ?? []).map((v) => v.level === slot.level ? { ...v, max: Math.max(0, Math.min(20, Number(e.target.value) || 0)), used: Math.min(v.used, Math.max(0, Number(e.target.value) || 0)) } : v) })} /></label>
                <label className="text-parchment-dim">Used <input type="number" min={0} max={slot.max} className="input-rune !py-0 w-12 text-center" value={slot.used} onChange={(e) => patch({ spell_slots: (draft.spell_slots ?? []).map((v) => v.level === slot.level ? { ...v, used: Math.max(0, Math.min(v.max, Number(e.target.value) || 0)) } : v) })} /></label>
              </> : <span className="text-gold">{Math.max(0, slot.max - slot.used)} / {slot.max} available</span>}
            </div>
          ))}
        </div> : <p className="text-xs text-parchment-dim">No spell slots configured. The character owner can add slot levels and set maximum uses here.</p>}
        {draft.concentration?.spell && <p className="text-xs text-arcane-bright mt-2">Concentrating on {draft.concentration.spell}.</p>}
      </section>

      {/* Damage defenses */}
      <section className="panel-inset p-3 mb-4">
        <h3 className="font-display text-gold text-sm mb-2">Damage Defenses</h3>
        <p className="text-[10px] text-parchment-dim mb-2">Enter damage types separated by commas. These affect damage resolution during combat.</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {([
            ['damage_resistances', 'Resistances'],
            ['damage_vulnerabilities', 'Vulnerabilities'],
            ['damage_immunities', 'Immunities'],
          ] as const).map(([field, label]) => (
            <label key={field} className="text-[10px] text-parchment-dim">{label}
              {isOwner ? <input className="input-rune mt-1 text-xs" value={(draft[field] ?? []).join(', ')} onChange={(e) => patch({ [field]: e.target.value.split(',').map((v) => v.trim().toLowerCase()).filter(Boolean) } as Partial<Character>)} placeholder="fire, cold…" />
                : <p className="text-xs text-parchment mt-1">{(draft[field] ?? []).join(', ') || 'None'}</p>}
            </label>
          ))}
        </div>
      </section>

      {/* Spells and gear */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
        <section className="panel-inset p-3 min-w-0">
          <div className="flex items-center justify-between mb-2"><h3 className="font-display text-gold text-sm">✨ Spells & abilities</h3><span className="text-[10px] text-parchment-dim">{(draft.spells ?? []).length} entries</span></div>
          {isOwner ? (
            <textarea className="input-rune min-h-24 text-sm" value={spellsText}
              onChange={(e) => patch({ spells: e.target.value.split('\n').map((name) => name.trim()).filter(Boolean).map((name) => ({ name, level: 0, prepared: true })) })}
              placeholder="One spell or ability per line…" />
          ) : (draft.spells ?? []).length ? (
            <ul className="space-y-1 text-sm text-parchment-dim">{(draft.spells ?? []).map((item, i) => <li key={i}>✦ {itemName(item)}</li>)}</ul>
          ) : <p className="text-xs text-parchment-dim/60 italic">No spells or special abilities listed.</p>}
        </section>
        <section className="panel-inset p-3 min-w-0">
          <div className="flex items-center justify-between mb-2"><h3 className="font-display text-gold text-sm">🎒 Equipment & gear</h3><span className="text-[10px] text-parchment-dim">{(draft.equipment ?? []).length} entries</span></div>
          {isOwner ? (
            <textarea className="input-rune min-h-24 text-sm" value={equipmentText}
              onChange={(e) => patch({ equipment: e.target.value.split('\n').map((name) => name.trim()).filter(Boolean).map((name) => ({ name, quantity: 1 })) })}
              placeholder="One item per line…" />
          ) : (draft.equipment ?? []).length ? (
            <ul className="space-y-1 text-sm text-parchment-dim">{(draft.equipment ?? []).map((item, i) => <li key={i}>• {itemName(item)}</li>)}</ul>
          ) : <p className="text-xs text-parchment-dim/60 italic">No gear listed.</p>}
        </section>
      </div>

      {/* Biography */}
      <div>
        <h3 className="font-display text-gold text-sm mb-2">Biography</h3>
        {isOwner ? (
          <textarea className="input-rune min-h-24" value={draft.biography} onChange={(e) => patch({ biography: e.target.value })} placeholder="Your character's story…" />
        ) : (
          <p className="text-parchment-dim text-sm whitespace-pre-wrap">{draft.biography || <em>No biography yet.</em>}</p>
        )}
      </div>

      {/* History */}
      {Array.isArray(draft.history) && draft.history.length > 0 && (
        <div className="mt-4">
          <h3 className="font-display text-gold text-sm mb-1">History</h3>
          <ul className="text-xs text-parchment-dim space-y-0.5">
            {(draft.history as Array<{ ts: number; event: string; level?: number }>).slice(-8).reverse().map((h, i) => (
              <li key={i}>{new Date(h.ts).toLocaleDateString()} — {h.event}{h.level ? ` (level ${h.level})` : ''}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
