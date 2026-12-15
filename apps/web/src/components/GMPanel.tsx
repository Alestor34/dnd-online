/**
 * Dungeon Master panel - only mounted for GMs (CampaignPage gates the tab,
 * the server rejects combat.update from non-GMs, and gm_notes RLS hides
 * notes from players). Two tools:
 *  - Encounter: initiative tracker. Rolls go through the server's
 *    authoritative /api/roll endpoint, never Math.random().
 *  - Notes: private GM notes persisted in Supabase (RLS: GM only).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRoom } from '../lib/roomStore';
import { API_URL, supabase } from '../lib/supabase';
import { listNotes, addNote, deleteNote, type GmNote } from '../lib/gmNotes';

interface Combatant {
  id: string;
  name: string;
  bonus: number;
  init: number | null;
}
interface CombatState {
  combatants: Combatant[];
  round: number;
  turn: number;
}

const EMPTY: CombatState = { combatants: [], round: 1, turn: 0 };

function sorted(c: CombatState): Combatant[] {
  return [...c.combatants].sort((a, b) => (b.init ?? -999) - (a.init ?? -999));
}

export default function GMPanel({ campaignId, userId, playerName }: { campaignId: string; userId: string; playerName: string }) {
  const [section, setSection] = useState<'encounter' | 'notes'>('encounter');
  const { gameState, sendCombat } = useRoom();

  return (
    <div className="p-4 max-w-3xl">
      <div className="flex items-center gap-2 mb-4">
        <span className="font-display text-ember text-lg">🛡️ Dungeon Master Panel</span>
        <span className="text-[10px] text-parchment-dim/60 border border-gold/20 rounded px-1.5 py-0.5">GM only — players cannot see this</span>
      </div>
      <div className="flex gap-2 mb-4">
        {(['encounter', 'notes'] as const).map((s) => (
          <button
            key={s}
            onClick={() => setSection(s)}
            className={`text-xs px-3 py-1.5 rounded border transition-colors ${section === s ? 'border-gold text-gold bg-gold/10' : 'border-gold/20 text-parchment-dim hover:text-parchment'}`}
          >
            {s === 'encounter' ? '⚔️ Encounter' : '📔 Private Notes'}
          </button>
        ))}
      </div>
      {section === 'encounter' ? (
        <EncounterTracker userId={userId} playerName={playerName} combat={(gameState.combat as CombatState | undefined) ?? EMPTY} push={sendCombat} />
      ) : (
        <Notes campaignId={campaignId} userId={userId} />
      )}
    </div>
  );
}

/* ---------------- Encounter tracker ---------------- */

function EncounterTracker({ userId: _userId, playerName: _playerName, combat, push }: { userId: string; playerName: string; combat: CombatState; push: (d: unknown) => void }) {
  const [name, setName] = useState('');
  const [bonus, setBonus] = useState(0);
  const [busy, setBusy] = useState(false);
  const combatRef = useRef(combat);
  combatRef.current = combat;

  // Avoid echo loops: only re-push when the payload actually differs.
  const lastPush = useRef<string>('');
  const update = useCallback((next: CombatState) => {
    const json = JSON.stringify(next);
    if (json === lastPush.current) return;
    lastPush.current = json;
    push(next);
  }, [push]);

  async function rollInit(c: Combatant): Promise<number | null> {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) return null;
      const res = await fetch(`${API_URL}/api/roll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ campaignId: (useRoom.getState().campaignId), expression: c.bonus ? `1d20${c.bonus > 0 ? '+' : ''}${c.bonus}` : '1d20' }),
      });
      if (!res.ok) return null;
      const r = (await res.json()) as { total: number };
      return r.total;
    } catch {
      return null;
    }
  }

  function addCombatant() {
    const n = name.trim();
    if (!n) return;
    update({ ...combat, combatants: [...combat.combatants, { id: crypto.randomUUID(), name: n, bonus, init: null }] });
    setName(''); setBonus(0);
  }

  async function rollOne(id: string) {
    const c = combat.combatants.find((x) => x.id === id);
    if (!c) return;
    setBusy(true);
    const init = await rollInit(c);
    setBusy(false);
    if (init == null) return;
    update({ ...combat, combatants: combat.combatants.map((x) => (x.id === id ? { ...x, init } : x)) });
  }

  async function rollAll() {
    setBusy(true);
    let cur = combatRef.current;
    for (const c of cur.combatants) {
      const init = await rollInit(c);
      if (init != null) cur = { ...cur, combatants: cur.combatants.map((x) => (x.id === c.id ? { ...x, init } : x)) };
    }
    setBusy(false);
    update(cur);
  }

  function nextTurn() {
    const order = sorted(combat);
    if (order.length === 0) return;
    const curId = order[combat.turn % order.length]?.id;
    let idx = order.findIndex((x) => x.id === curId);
    idx = (idx + 1) % order.length;
    update({ ...combat, turn: idx, round: idx === 0 ? combat.round + 1 : combat.round });
  }

  const order = sorted(combat);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label className="text-[10px] text-parchment-dim block mb-1">Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addCombatant()}
            placeholder="Goblin #3…" className="input w-40" />
        </div>
        <div>
          <label className="text-[10px] text-parchment-dim block mb-1">Init bonus</label>
          <input type="number" value={bonus} min={-5} max={20} onChange={(e) => setBonus(Number(e.target.value) || 0)} className="input w-20" />
        </div>
        <button onClick={addCombatant} className="btn-gold text-xs px-3 py-1.5">+ Add</button>
        <div className="flex-1" />
        <button onClick={rollAll} disabled={busy || order.length === 0} className="btn-ghost text-xs px-3 py-1.5 disabled:opacity-40">🎲 Roll all initiative</button>
      </div>

      {order.length === 0 && (
        <p className="text-parchment-dim/60 text-sm font-fell italic">No combatants yet — add players and monsters, then roll initiative.</p>
      )}

      {order.length > 0 && (
        <div className="panel-inset">
          <div className="flex items-center justify-between px-3 py-2 border-b border-gold/15">
            <span className="text-xs text-gold font-display">Round {combat.round}</span>
            <div className="flex gap-2">
              <button onClick={nextTurn} className="btn-gold text-xs px-3 py-1">Next turn ▶</button>
              <button onClick={() => update({ ...EMPTY })} className="btn-ghost text-xs px-2 py-1 text-burgundy-bright">Clear</button>
            </div>
          </div>
          <ul>
            {order.map((c, i) => (
              <li key={c.id} className={`flex items-center gap-3 px-3 py-2 border-b border-gold/10 last:border-0 ${i === combat.turn % order.length ? 'bg-gold/10' : ''}`}>
                <span className="w-8 text-center font-display text-gold text-lg">{c.init ?? '—'}</span>
                <span className="flex-1 text-sm text-parchment">{c.name}</span>
                <span className="text-[10px] text-parchment-dim">{c.bonus >= 0 ? `+${c.bonus}` : c.bonus}</span>
                <button onClick={() => rollOne(c.id)} disabled={busy} className="text-xs text-gold hover:text-gold-bright disabled:opacity-40">🎲</button>
                <button onClick={() => update({ ...combat, combatants: combat.combatants.filter((x) => x.id !== c.id), turn: 0 })}
                  className="text-xs text-burgundy-bright hover:text-red-400">✕</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[10px] text-parchment-dim/50">Initiative rolls are server-authoritative and the whole party sees the order.</p>
    </div>
  );
}

/* ---------------- Private notes ---------------- */

function Notes({ campaignId, userId }: { campaignId: string; userId: string }) {
  const [notes, setNotes] = useState<GmNote[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(() => {
    listNotes(campaignId).then(setNotes).catch((e) => setErr(String(e?.message ?? e)));
  }, [campaignId]);
  useEffect(refresh, [refresh]);

  async function save() {
    if (!title.trim() && !body.trim()) return;
    try {
      await addNote(campaignId, userId, title.trim(), body.trim());
      setTitle(''); setBody('');
      refresh();
    } catch (e) { setErr(String((e as Error)?.message ?? e)); }
  }

  return (
    <div className="space-y-3">
      <div className="panel-inset p-3 space-y-2">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Note title (e.g. the tavern owner's secret)" className="input w-full" />
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} placeholder="Secrets, loot, NPC names… (never visible to players)" className="input w-full resize-y" />
        <button onClick={save} className="btn-gold text-xs px-3 py-1.5">+ Save note</button>
        {err && <p className="text-xs text-burgundy-bright">{err}</p>}
      </div>
      {notes.length === 0 && <p className="text-parchment-dim/60 text-sm font-fell italic">No notes yet.</p>}
      <ul className="space-y-2">
        {notes.map((n) => (
          <li key={n.id} className="panel-inset p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-gold font-display">{n.title}</span>
              <button onClick={() => deleteNote(n.id).then(refresh)} className="text-xs text-burgundy-bright hover:text-red-400">delete</button>
            </div>
            {n.body && <p className="text-xs text-parchment-dim mt-1 whitespace-pre-wrap">{n.body}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
