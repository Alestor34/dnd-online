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
              <span key={r.die} className={`mr-1 ${r.value === 0 ? 'line-through opacity-40' : r.value === 20 ? 'text-gold-bright' : r.value === 1 ? 'text-burgundy-bright' : ''}`}>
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

export default function ChatPanel() {
  const { messages, sendChat, sendRoll, myUserId } = useRoom();
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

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
              <div className="flex flex-col gap-0.5 ${mine ? 'items-end' : 'items-start'}">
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
