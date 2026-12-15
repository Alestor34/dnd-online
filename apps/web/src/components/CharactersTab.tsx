import { useEffect, useState } from 'react';
import type { Character } from '../lib/types';
import { listCharacters, deleteCharacter, setActiveCharacter } from '../lib/characters';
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<Character | null>(null);
  const [creating, setCreating] = useState(false);

  async function reload() {
    try {
      setCharacters(await listCharacters(campaignId));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load characters');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { reload(); /* eslint-disable-next-line */ }, [campaignId]);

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
    <div className="p-4 max-w-4xl mx-auto w-full">
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-display text-gold text-lg">Party Characters</h2>
        <button className="btn-gold text-sm" onClick={() => setCreating(true)}>+ New Character</button>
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
        <div className="grid gap-3 sm:grid-cols-2">
          {characters.map((c) => (
            <div key={c.id} className="panel p-4 flex gap-3 items-center">
              <div className="w-14 h-14 rounded border border-gold/40 overflow-hidden bg-black/40 shrink-0">
                {c.portrait_url ? <img src={c.portrait_url} alt="" className="w-full h-full object-cover" /> :
                  <div className="w-full h-full flex items-center justify-center text-2xl text-gold-dim">🛡</div>}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-parchment truncate">{c.name}</h3>
                <p className="text-parchment-dim text-xs">Lvl {c.level} {c.cls || '—'} · HP {c.hit_points.current}/{c.hit_points.max} · AC {c.armor_class}</p>
                <p className="text-[10px] text-parchment-dim/60 mt-0.5">
                  {c.owner_id === userId ? 'Your character' : 'Party member'}{c.is_private && ' · private'}
                </p>
              </div>
              <div className="flex flex-col gap-1 shrink-0">
                <button className="btn-ghost text-xs px-2 py-1" onClick={() => setViewing(c)}>Open</button>
                {c.owner_id === userId && (
                  <button
                    className="text-[10px] text-parchment-dim hover:text-gold"
                    onClick={() => setActiveCharacter(campaignId, userId, c.id).then(reload)}
                  >
                    Use in play
                  </button>
                )}
                {isGM && c.owner_id !== userId && (
                  <button
                    className="text-[10px] text-parchment-dim hover:text-gold"
                    onClick={async () => {
                      const { error } = await (await import('../lib/supabase')).supabase.rpc('gm_set_character_private', { p_character_id: c.id, p_is_private: !c.is_private });
                      if (error) throw error;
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
