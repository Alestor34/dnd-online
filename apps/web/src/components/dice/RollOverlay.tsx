/**
 * Table-wide dice overlay.
 *
 * Watches for live dice.roll broadcasts, drops the authoritative dice onto
 * the 3D tray, and reveals the total once every die has settled on its
 * server value. Rolls containing die types we cannot render in 3D stay
 * text-only in the chat log.
 */
import { useEffect, useMemo, useState } from 'react';
import { useRoom } from '../../lib/roomStore';
import type { DiceRollResult } from '../../lib/types';
import DiceTray, { type TrayDie } from './DiceTray';
import { SKINS, SUPPORTED_SIDES } from '../../lib/diceGeometry';

const SKIN_KEY = 'dnd-die-skin';
const D10_TENS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90];
const D10_UNITS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

function buildDice(result: DiceRollResult): TrayDie[] | null {
  const rolls = result.rolls;
  if (!rolls.length) return null;
  // Anything we cannot render physically stays text-only.
  if (rolls.some((r) => r.sides !== 100 && !SUPPORTED_SIDES.includes(r.sides))) return null;
  const dice: TrayDie[] = [];
  rolls.forEach((r, i) => {
    const idx = dice.length;
    const origin: [number, number, number] = [
      ((idx % 4) - 1.5) * 1.8 + (Math.random() - 0.5) * 0.6,
      4.2 + Math.random() * 1.1,
      (Math.floor(idx / 4) - 0.5) * 1.7 + (Math.random() - 0.5) * 0.6,
    ];
    if (r.sides === 100) {
      // percentile pair: tens die + units die
      dice.push({ key: `d${i}t`, sides: 10, labels: D10_TENS, target: r.value === 100 ? 0 : Math.floor(r.value / 10) * 10, origin });
      dice.push({
        key: `d${i}u`, sides: 10, labels: D10_UNITS, target: r.value === 100 ? 0 : r.value % 10,
        origin: [origin[0] + 1, origin[1] + 0.3, origin[2] + 0.5],
      });
    } else {
      dice.push({ key: `d${i}`, sides: r.sides, target: r.value, origin });
    }
  });
  return dice;
}

export default function RollOverlay() {
  const liveRoll = useRoom((s) => s.liveRoll);
  const dismissLiveRoll = useRoom((s) => s.dismissLiveRoll);
  const [skinId, setSkinId] = useState(() => localStorage.getItem(SKIN_KEY) ?? 'bone');
  const [settledCount, setSettledCount] = useState(0);

  const skin = SKINS.find((s) => s.id === skinId) ?? SKINS[0];
  const dice = useMemo(() => (liveRoll ? buildDice(liveRoll.result) : null), [liveRoll]);
  const allSettled = !!dice && settledCount >= dice.length;

  useEffect(() => setSettledCount(0), [liveRoll?.id]);

  // Reveal, then auto-close; Escape or a click closes at any time.
  useEffect(() => {
    if (!allSettled) return;
    const t = setTimeout(dismissLiveRoll, 4500);
    return () => clearTimeout(t);
  }, [allSettled, dismissLiveRoll]);

  useEffect(() => {
    if (!liveRoll) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismissLiveRoll(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [liveRoll, dismissLiveRoll]);

  if (!liveRoll || !dice) return null;
  const result = liveRoll.result;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5" onClick={dismissLiveRoll}>
      <section className="w-full max-w-6xl h-[min(92dvh,900px)] flex flex-col overflow-hidden rounded-xl border border-gold/30 bg-ink shadow-2xl" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-b border-gold/15">
        <div>
          <div className="font-display text-gold text-lg">{result.expression}</div>
          <div className="text-xs text-parchment-dim font-fell italic">{result.rollerName} rolls the dice</div>
        </div>
        <div className="flex items-center gap-2">
          {SKINS.map((s) => (
            <button
              key={s.id}
              title={s.name}
              onClick={() => { setSkinId(s.id); localStorage.setItem(SKIN_KEY, s.id); }}
              className={`w-6 h-6 rounded-full border-2 transition-transform ${s.id === skinId ? 'border-gold scale-110' : 'border-white/20 hover:scale-105'}`}
              style={{ background: s.body }}
            />
          ))}
          <button className="btn-ghost text-xs px-3 py-1 ml-2" onClick={dismissLiveRoll}>Close ✕</button>
        </div>
      </div>

      <div className="flex-1 min-h-0">
        <DiceTray key={liveRoll.id} dice={dice} skin={skin} onSettled={() => setSettledCount((n) => n + 1)} />
      </div>

      <div className="px-3 sm:px-6 py-3 border-t border-gold/15 flex items-center justify-center gap-3 flex-wrap">
        {allSettled ? (
          <>
            {result.rolls.map((r, i) => (
              <span key={i} className="text-xs px-2 py-1 rounded border border-gold/30 text-parchment-dim bg-black/30">
                d{r.sides}: <span className="text-gold-bright">{r.value}</span>
              </span>
            ))}
            {result.modifier !== 0 && (
              <span className="text-xs text-parchment-dim">{result.modifier > 0 ? `+${result.modifier}` : result.modifier} mod</span>
            )}
            <span className="font-display text-3xl text-gold-bright ml-2">{result.total}</span>
          </>
        ) : (
          <span className="text-xs text-parchment-dim animate-pulse font-fell italic">the dice are falling…</span>
        )}
      </div>
      </section>
    </div>
  );
}
