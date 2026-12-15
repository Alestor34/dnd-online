/**
 * Local physical dice roller. The requesting browser simulates each die,
 * reads the upper face after it settles, and submits those faces to the room.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRoom } from '../../lib/roomStore';
import DiceTray, { type TrayDie } from './DiceTray';
import { SKINS, SUPPORTED_SIDES } from '../../lib/diceGeometry';

const SKIN_KEY = 'dnd-die-skin';
const D10_TENS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90];
const D10_UNITS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

function makeOrigin(index: number): [number, number, number] {
  return [((index % 4) - 1.5) * 1.8 + (Math.random() - 0.5) * 0.6, 4.2 + Math.random() * 1.1,
    (Math.floor(index / 4) - 0.5) * 1.7 + (Math.random() - 0.5) * 0.6];
}

function prepare(expression: string): { dice: TrayDie[]; logical: Array<{ sides: number; keys: string[] }> } | null {
  const normalized = expression.toLowerCase().replace(/\s+/g, '');
  const match = /^(\d*)d(\d+)((?:kh|kl)\d+)?([+-]\d+)?$/.exec(normalized);
  if (!match) return null;
  const count = match[1] ? Number(match[1]) : 1;
  const sides = Number(match[2]);
  if (count < 1 || count > 50 || (sides !== 100 && !SUPPORTED_SIDES.includes(sides))) return null;
  const dice: TrayDie[] = [];
  const logical: Array<{ sides: number; keys: string[] }> = [];
  for (let i = 0; i < count; i++) {
    const origin = makeOrigin(dice.length);
    if (sides === 100) {
      const tens = `d${i}t`, units = `d${i}u`;
      dice.push({ key: tens, sides: 10, labels: D10_TENS, origin });
      dice.push({ key: units, sides: 10, labels: D10_UNITS, origin: [origin[0] + 1, origin[1] + 0.3, origin[2] + 0.5] });
      logical.push({ sides: 100, keys: [tens, units] });
    } else {
      const key = `d${i}`;
      dice.push({ key, sides, origin });
      logical.push({ sides, keys: [key] });
    }
  }
  return { dice, logical };
}

export default function RollOverlay() {
  const pending = useRoom((s) => s.pendingPhysicalRoll);
  const submitPhysicalRoll = useRoom((s) => s.submitPhysicalRoll);
  const cancelPhysicalRoll = useRoom((s) => s.cancelPhysicalRoll);
  const [skinId, setSkinId] = useState(() => localStorage.getItem(SKIN_KEY) ?? 'bone');
  const [faces, setFaces] = useState<Record<string, number>>({});
  const [showing, setShowing] = useState(false);
  const faceRef = useRef<Record<string, number>>({});
  const prepared = useMemo(() => pending ? prepare(pending.expression) : null, [pending?.expression, pending?.requestId]);
  const skin = SKINS.find((s) => s.id === skinId) ?? SKINS[0];

  useEffect(() => {
    faceRef.current = {};
    setFaces({});
    setShowing(!!pending && !!prepared);
  }, [pending?.requestId, prepared]);

  function settle(key: string, value: number) {
    if (!pending || !prepared || faceRef.current[key] !== undefined) return;
    const next = { ...faceRef.current, [key]: value };
    faceRef.current = next;
    setFaces(next);
    if (Object.keys(next).length !== prepared.dice.length) return;

    const rolls = prepared.logical.map((die, index) => {
      let value = next[die.keys[0]];
      if (die.sides === 100) {
        const tens = next[die.keys[0]];
        const units = next[die.keys[1]];
        value = tens + units;
        if (value === 0) value = 100;
      }
      return { die: index + 1, sides: die.sides, value, kept: true };
    });
    const normalized = pending.expression.toLowerCase().replace(/\s+/g, '');
    const keep = /kh(\d+)|kl(\d+)/.exec(normalized);
    if (keep) {
      const high = normalized.includes('kh');
      const count = Number(keep[1] ?? keep[2]);
      const ranked = [...rolls].sort((a, b) => high ? b.value - a.value : a.value - b.value);
      const kept = new Set(ranked.slice(0, count).map((r) => r.die));
      rolls.forEach((r) => { r.kept = kept.has(r.die); });
    }
    submitPhysicalRoll(rolls);
    setShowing(false);
  }

  useEffect(() => {
    if (!showing) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancelPhysicalRoll(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showing, cancelPhysicalRoll]);

  if (!showing || !pending || !prepared) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5" onClick={cancelPhysicalRoll}>
      <section className="w-full max-w-6xl h-[min(92dvh,900px)] flex flex-col overflow-hidden rounded-xl border border-gold/30 bg-ink shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-b border-gold/15">
          <div>
            <div className="font-display text-gold text-lg">{pending.label ?? pending.expression}</div>
            <div className="text-xs text-parchment-dim font-fell italic">Your dice are rolling — the top faces decide the result.</div>
          </div>
          <div className="flex items-center gap-2">
            {SKINS.map((s) => (
              <button key={s.id} title={s.name} onClick={() => { setSkinId(s.id); localStorage.setItem(SKIN_KEY, s.id); }}
                className={`w-6 h-6 rounded-full border-2 transition-transform ${s.id === skinId ? 'border-gold scale-110' : 'border-white/20 hover:scale-105'}`}
                style={{ background: s.body }} />
            ))}
            <button className="btn-ghost text-xs px-3 py-1 ml-2" onClick={cancelPhysicalRoll}>Cancel ✕</button>
          </div>
        </div>
        <div className="flex-1 min-h-0">
          <DiceTray key={pending.expression} dice={prepared.dice} skin={skin} onSettled={settle} />
        </div>
        <div className="px-3 sm:px-6 py-3 border-t border-gold/15 flex items-center justify-center gap-3 flex-wrap">
          <span className="text-xs text-parchment-dim animate-pulse font-fell italic">
            {Object.keys(faces).length} / {prepared.dice.length} dice settled…
          </span>
        </div>
      </section>
    </div>
  );
}
