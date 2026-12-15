import { useEffect, useState } from 'react';
import type { Character } from '../lib/types';
import { listCharacters, deleteCharacter, setActiveCharacter, getActiveCharacterId } from '../lib/characters';
import CharacterSheet from './CharacterSheet';
import CharacterCreator from './CharacterCreator';

interface Props {
  campaignId: string;
  userId: string;
  isGM: boolean;
}

/**
 * Characters tab: list party characters, create new ones, open the sheet.
 * Each player manages their own characters; the GM can view (not edit)
 * non-private party characters and set any PC's private flag.
 */
export default function CharactersTab({ campaignId, userId, isGM }: Props) {
  const [characters, setCharacters] = useState<Character[]>([]);
  const [activeCharacterId, setActiveCharacterId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<Character | null>(null);
  const [creating, setCreating] = useState(false);

  async function reload() {
    try {
      const [party, activeId] = await Promise.all([listCharacters(campaignId), getActiveCharacterId(campaignId, userId)]);
      setCharacters(party);
      setActiveCharacterId(activeId);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load characters');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { reload(); /* eslint-disable-next-line */ }, [campaignId]);

  function classIcon(cls: string) {
    const name = cls.toLowerCase();
    if (name.includes('wizard')) return '✨';
    if (name.includes('cleric')) return '🌟';
    if (name.includes('rogue')) return '🍃';
    if (name.includes('bard')) return '🎼';
    if (name.includes('druid')) return '🌿';
    if (name.includes('fighter')) return '🛡️';
    return '🧙';
  }

  function handleSaved(saved: Character) {
    setCharacters((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
    setViewing(saved);
  }

  if (creating) {
    return (
      <CharacterCreator
        campaignId={campaignId}
        userId={userId}
        onCreated={(c) => { setCreating(false); reload(); setViewing(c); }}
        onClose={() => setCreating(false)}
      />
    );
  }

  if (viewing) {
    const isOwner = viewing.owner_id === userId;
    return (
      <CharacterSheet
        character={viewing}
        isOwner={isOwner}
        canRoll={isOwner || isGM}
        onSaved={handleSaved}
        onClose={() => setViewing(null)}
      />
    );
  }

  return (
    <div className="p-3 sm:p-5 max-w-5xl mx-auto w-full fade-in-up">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div><h2 className="font-display text-gold text-lg">The Adventuring Party</h2><p className="text-xs text-parchment-dim mt-1">Open a sheet, manage your hero, or choose who you play.</p></div>
        <button className="btn-gold text-xs sm:text-sm shrink-0" onClick={() => setCreating(true)}>+ Create Hero</button>
      </div>

      {error && <p className="text-burgundy-bright text-sm mb-3">{error}</p>}
      {loading ? (
        <p className="text-parchment-dim font-fell italic animate-pulse">Unrolling the scrolls…</p>
      ) : characters.length === 0 ? (
        <div className="panel p-8 text-center">
          <p className="text-parchment-dim font-fell mb-3">No characters yet in this campaign.</p>
          <button className="btn-gold text-sm" onClick={() => setCreating(true)}>Forge Your First Character</button>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {characters.map((c) => (
            <div key={c.id} className="panel p-3 sm:p-4 flex gap-3 items-center min-w-0 hover:border-gold/60 transition-colors">
              <div className="w-14 h-14 rounded border border-gold/40 overflow-hidden bg-black/40 shrink-0">
                {c.portrait_url ? <img src={c.portrait_url} alt="" className="w-full h-full object-cover" /> :
                  <div className="w-full h-full flex items-center justify-center text-3xl text-gold" style={{ background: "radial-gradient(circle at 30% 20%, #5a4831, #100d0b)" }}>{classIcon(c.cls)}</div>}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-parchment truncate">{c.name}</h3>
                <p className="text-[10px] text-gold-dim">{c.race || "Adventurer"} · {c.background || "Unbound"}</p>
                <p className="text-parchment-dim text-xs">Lvl {c.level} {c.cls || '—'} · HP {c.hit_points.current}/{c.hit_points.max} · AC {c.armor_class}</p>
                {activeCharacterId === c.id && <span className="inline-block text-[9px] text-green-400 border border-green-700/40 rounded px-1.5 py-0.5 mt-1">ACTIVE CHARACTER</span>}
                <p className="text-[10px] text-parchment-dim/60 mt-0.5">
                  {c.owner_id === userId ? 'Your character' : 'Party member'}{c.is_private && ' · private'}
                </p>
              </div>
              <div className="flex flex-col gap-1 shrink-0">
                <button className="btn-ghost text-xs px-2 py-1" onClick={() => setViewing(c)}>Open</button>
                {c.owner_id === userId && (
                  <button
                    className="text-[10px] text-parchment-dim hover:text-gold"
                    disabled={activeCharacterId === c.id}
                    onClick={() => setActiveCharacter(campaignId, userId, c.id).then(reload).catch((e) => setError(e instanceof Error ? e.message : 'Could not select character'))}
                  >
                    {activeCharacterId === c.id ? '✓ In play' : 'Use in play'}
                  </button>
                )}
                {isGM && c.owner_id !== userId && (
                  <button
                    className="text-[10px] text-parchment-dim hover:text-gold"
                    onClick={async () => {
                      const { error } = await (await import('../lib/supabase')).supabase.rpc('gm_set_character_private', { p_character_id: c.id, p_is_private: !c.is_private });
                      if (error) { setError(error.message); return; }
                      reload();
                    }}
                  >
                    {c.is_private ? 'Make public' : 'Make private'}
                  </button>
                )}
                {c.owner_id === userId && (
                  <button
                    className="text-[10px] text-burgundy-bright hover:text-red-400"
                    onClick={() => { if (confirm(`Delete ${c.name}? This cannot be undone.`)) deleteCharacter(c.id).then(reload); }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
