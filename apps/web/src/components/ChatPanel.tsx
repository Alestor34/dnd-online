import { useEffect, useRef, useState } from 'react';
import { useRoom } from '../lib/roomStore';
import type { DiceRollResult } from '../lib/types';

/** Parses "/roll 2d20+3" style commands; returns null if not a roll command. */
function parseRollCommand(text: string): string | null {
  const m = /^\/roll\s+(.+)/i.exec(text.trim());
  return m ? m[1] : null;
}

function RollDisplay({ roll }: { roll: DiceRollResult }) {
  return (
    <div className="panel-inset inline-block px-3 py-2 my-0.5">
      <div className="flex items-center gap-3">
        <span className="text-2xl font-display text-gold-bright">{roll.total}</span>
        <div className="text-xs text-parchment-dim">
          <div className="font-fell italic">{roll.expression}</div>
          <div>
            {roll.rolls.map((r) => (
              <span key={r.die} className={`mr-1 ${r.kept === false ? 'line-through opacity-40' : r.value === 20 ? 'text-gold-bright' : r.value === 1 ? 'text-burgundy-bright' : ''}`}>
                d{r.sides}:{r.value}
              </span>
            ))}
            {roll.modifier !== 0 && <span> {roll.modifier > 0 ? '+' : ''}{roll.modifier} mod</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

const QUICK_DICE = [4, 6, 8, 10, 12, 20, 100] as const;
type RollMode = 'normal' | 'advantage' | 'disadvantage';

export default function ChatPanel() {
  const { messages, sendChat, sendRoll, sendAbility, myUserId } = useRoom();
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  // Quick-actions state
  const [showActions, setShowActions] = useState(true);
  const [count, setCount] = useState(1);
  const [modifier, setModifier] = useState(0);
  const [mode, setMode] = useState<RollMode>('normal');
  const [custom, setCustom] = useState('');
  const [showGuide, setShowGuide] = useState(() => localStorage.getItem('dnd-chat-guide-dismissed') !== '1');

  function rollQuick(sides: number) {
    if (sides === 20 && mode !== 'normal') { sendAbility(mode, modifier); return; } // advantage/disadvantage only applies to d20 checks
    const mod = modifier > 0 ? `+${modifier}` : modifier < 0 ? `${modifier}` : '';
    sendRoll(`${count}d${sides}${mod}`);
  }

  function rollCustom() {
    const expr = custom.trim();
    if (!expr) return;
    sendRoll(expr); // server validates the expression; bad ones come back as an error
    setCustom('');
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    const rollExpr = parseRollCommand(draft);
    if (rollExpr) sendRoll(rollExpr); // server validates + announces the result
    else sendChat(draft);
    setDraft('');
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {showGuide && (
        <section className="mx-3 mt-3 panel-inset p-3 fade-in-up">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-gold text-xs">Your first turn</h3>
            <button className="text-[10px] text-parchment-dim hover:text-gold" onClick={() => { setShowGuide(false); localStorage.setItem('dnd-chat-guide-dismissed', '1'); }}>Got it ✕</button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3 mt-2 text-xs">
            <div><span className="text-ember font-semibold">1. Character</span><p className="text-parchment-dim mt-0.5">Open Characters and create or select your adventurer.</p></div>
            <div><span className="text-ember font-semibold">2. Roll</span><p className="text-parchment-dim mt-0.5">Use the dice below. For checks, choose d20 and add your modifier.</p></div>
            <div><span className="text-ember font-semibold">3. Play</span><p className="text-parchment-dim mt-0.5">Describe your action in chat; the Game Master guides the scene.</p></div>
          </div>
        </section>
      )}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
        {messages.length === 0 && (
          <p className="text-parchment-dim/50 font-fell italic text-center mt-10">The table is quiet… for now.</p>
        )}
        {messages.map((m) => {
          if (m.kind === 'system') {
            return <p key={m.id} className="text-center text-xs text-arcane-bright/70 font-fell italic">{m.text}</p>;
          }
          if (m.kind === 'dice.roll' && m.roll) {
            return (
              <div key={m.id} className="text-sm">
                <span className="text-parchment-dim text-xs">{m.fromName}</span>{' '}
                <span className="text-ember text-xs">rolls dice</span>
                <div><RollDisplay roll={m.roll} /></div>
              </div>
            );
          }
          const mine = m.from === myUserId;
          return (
            <div key={m.id} className={`text-sm ${mine ? 'text-right' : ''}`}>
              <div className={`flex flex-col gap-0.5 ${mine ? 'items-end' : 'items-start'}`}>
                <span className="text-[10px] text-parchment-dim/70">
                  {m.fromName}
                  {m.kind === 'chat.private' && <span className="text-burgundy-bright ml-1">(whisper)</span>}
                </span>
                <span className={`px-3 py-1.5 rounded-lg max-w-[80%] inline-block ${mine ? 'bg-arcane/25 border border-arcane/30' : 'bg-wood-light border border-gold/15'}`}>
                  {m.text}
                </span>
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {/* Quick actions: dice buttons instead of typed commands */}
      <div className="border-t border-gold/20 bg-wood/50 px-3">
        <button
          className="w-full text-left py-1.5 text-xs font-display text-gold/90 hover:text-gold flex items-center gap-2"
          onClick={() => setShowActions((v) => !v)}
        >
          ⚔ Quick Actions
          <span className="text-parchment-dim/60 text-[10px] font-sans">{showActions ? '▾ hide' : '▸ show'}</span>
        </button>

        {showActions && (
          <div className="pb-2.5 space-y-2 fade-in-up">
            {/* Row 1: count, dice, modifier, mode */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="flex items-center gap-1 text-xs text-parchment-dim">
                <button className="w-6 h-6 rounded border border-gold/30 text-gold hover:bg-gold/10" onClick={() => setCount((c) => Math.max(1, c - 1))}>−</button>
                <span className="w-5 text-center text-gold-bright">{count}</span>
                <button className="w-6 h-6 rounded border border-gold/30 text-gold hover:bg-gold/10" onClick={() => setCount((c) => Math.min(10, c + 1))}>+</button>
              </div>
              {QUICK_DICE.map((s) => (
                <button
                  key={s}
                  onClick={() => rollQuick(s)}
                  title={mode !== 'normal' ? 'Ability mode rolls a single d20' : `Roll ${count}d${s}${modifier ? (modifier > 0 ? `+${modifier}` : modifier) : ''}`}
                  className="px-2 py-1 rounded border border-gold/25 bg-black/25 text-xs text-parchment hover:border-gold hover:text-gold-bright transition-colors"
                >
                  d{s === 100 ? '%' : s}
                </button>
              ))}
              <span className="text-parchment-dim/50 text-[10px] mx-1">mod</span>
              <input
                type="number" min={-20} max={20}
                className="input-rune !py-0.5 !px-1.5 w-14 text-center text-xs"
                value={modifier}
                onChange={(e) => setModifier(Math.max(-20, Math.min(20, parseInt(e.target.value, 10) || 0)))}
              />
              <div className="flex rounded border border-gold/25 overflow-hidden ml-1">
                {([['normal', 'Normal'], ['advantage', 'Adv'], ['disadvantage', 'Dis']] as const).map(([m, label]) => (
                  <button
                    key={m}
                    onClick={() => setMode(m)}
                    className={`px-2 py-1 text-[10px] transition-colors ${mode === m ? 'bg-gold/20 text-gold-bright' : 'text-parchment-dim hover:text-parchment'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Row 2: custom expression + initiative shortcut */}
            <div className="flex gap-1.5">
              <input
                className="input-rune flex-1 !py-1 text-xs"
                placeholder="Custom expression — e.g. 3d8+2, 4d6kh3, 2d10-1…"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); rollCustom(); } }}
                maxLength={64}
              />
              <button className="btn-gold text-xs px-3" onClick={rollCustom} disabled={!custom.trim() && mode === 'normal'}>
                🎲 Roll
              </button>
              <button
                className="btn-ghost text-xs px-3"
                title="Roll initiative: 1d20 + your modifier"
                onClick={() => {
                  const mod = modifier > 0 ? `+${modifier}` : modifier < 0 ? `${modifier}` : '';
                  sendRoll(`1d20${mod}`);
                }}
              >
                ⚡ Init
              </button>
            </div>

            {mode !== 'normal' && (
              <p className="text-[10px] text-arcane-bright/80 font-fell italic">
                {mode === 'advantage' ? '⚜ Advantage' : '⚜ Disadvantage'} applies to d20 checks: the server rolls 2d20 and keeps the {mode === 'advantage' ? 'highest' : 'lowest'} + modifier. Other dice and custom formulas roll normally.
              </p>
            )}
          </div>
        )}
      </div>

      <form onSubmit={submit} className="border-t border-gold/20 p-3 flex gap-2">
        <input
          className="input-rune flex-1"
          placeholder="Say something… (or roll dice with /roll 1d20+3)"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={2000}
        />
        <button className="btn-gold text-sm" disabled={!draft.trim()}>Send</button>
      </form>
    </div>
  );
}
