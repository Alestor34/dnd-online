import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useRoom } from '../lib/roomStore';
import { listCharacters } from '../lib/characters';
import type { Character } from '../lib/types';
import { Canvas } from '@react-three/fiber';
import { Hero, figureSpec } from './CharacterModel';

interface GameMap { id: string; name: string; image_path: string; cells_wide: number; cells_high: number; grid_size: number; is_active: boolean }
interface GameToken { id: string; map_id: string; character_id: string | null; name: string; kind: 'pc' | 'npc' | 'monster'; x: number; y: number; color: string; data: Record<string, unknown> }

export default function TabletopTab({ campaignId, userId, isGM }: { campaignId: string; userId: string; isGM: boolean }) {
  const [maps, setMaps] = useState<GameMap[]>([]);
  const [map, setMap] = useState<GameMap | null>(null);
  const [tokens, setTokens] = useState<GameToken[]>([]);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'npc' | 'monster' | 'pc'>('npc');
  const [characterId, setCharacterId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sendTokenMove = useRoom((s) => s.sendTokenMove);
  const tokenEvent = useRoom((s) => s.gameState.token as { tokenId?: string; x?: number; y?: number } | undefined);
  const combat = useRoom((s) => s.gameState.combat as { combatants?: Array<{ id: string; name: string; init: number | null }>; round?: number; turn?: number } | undefined);

  const refresh = useCallback(async () => {
    const [mapRes, tokenRes, charList] = await Promise.all([
      supabase.from('maps').select('*').eq('campaign_id', campaignId).order('created_at', { ascending: false }),
      supabase.from('tokens').select('*').eq('campaign_id', campaignId),
      listCharacters(campaignId),
    ]);
    if (mapRes.error) throw mapRes.error;
    if (tokenRes.error) throw tokenRes.error;
    let available = (mapRes.data ?? []) as GameMap[];
    // Give a GM a usable board the first time they open the tabletop.
    if (available.length === 0 && isGM) {
      const { data: created, error: createError } = await supabase.from('maps').insert({
        campaign_id: campaignId, name: 'Battle Map', image_path: '', is_active: true,
        created_by: userId, cells_wide: 24, cells_high: 16, grid_size: 5,
      }).select('*').single();
      if (createError) throw createError;
      available = [created as GameMap];
    }
    setMaps(available);
    const active = available.find((m) => m.is_active) ?? available[0] ?? null;
    setMap(active);
    setTokens((tokenRes.data ?? []) as GameToken[]);
    setCharacters(charList);
  }, [campaignId, isGM, userId]);

  useEffect(() => { refresh().catch((e) => setError(e.message ?? 'Could not load tabletop')); }, [refresh]);

  useEffect(() => {
    const channel = supabase.channel(`tabletop-${campaignId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tokens', filter: `campaign_id=eq.${campaignId}` }, () => {
        refresh().catch((e) => setError(e instanceof Error ? e.message : 'Could not refresh tokens'));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'maps', filter: `campaign_id=eq.${campaignId}` }, () => {
        refresh().catch((e) => setError(e instanceof Error ? e.message : 'Could not refresh maps'));
      })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [campaignId, refresh]);

  useEffect(() => {
    if (!tokenEvent?.tokenId) return;
    setTokens((prev) => prev.map((t) => t.id === tokenEvent.tokenId ? { ...t, x: tokenEvent.x ?? t.x, y: tokenEvent.y ?? t.y } : t));
  }, [tokenEvent]);

  const mapTokens = useMemo(() => tokens.filter((t) => t.map_id === map?.id), [tokens, map]);
  const imageUrl = map?.image_path ? supabase.storage.from('maps').getPublicUrl(map.image_path).data.publicUrl : '';

  async function createBlankMap() {
    setBusy(true); setError('');
    try {
      const { error: offError } = await supabase.from('maps').update({ is_active: false }).eq('campaign_id', campaignId);
      if (offError) throw offError;
      const { error: insertError } = await supabase.from('maps').insert({
        campaign_id: campaignId, name: 'Battle Map', image_path: '', is_active: true,
        created_by: userId, cells_wide: 24, cells_high: 16, grid_size: 5,
      });
      if (insertError) throw insertError;
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Map creation failed'); }
    finally { setBusy(false); }
  }

  async function createToken() {
    if (!map || !name.trim()) return;
    setBusy(true); setError('');
    try {
      const { error: insertError } = await supabase.from('tokens').insert({
        campaign_id: campaignId, map_id: map.id, name: name.trim(), kind,
        character_id: kind === 'pc' ? (characterId || null) : null,
        x: 1, y: 1, color: kind === 'monster' ? '#a64b4b' : kind === 'npc' ? '#4b83a6' : '#c9a227',
      });
      if (insertError) throw insertError;
      setName(''); await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Token creation failed'); }
    finally { setBusy(false); }
  }

  function canMoveToken(token: GameToken) {
    if (isGM) return true;
    if (token.kind !== 'pc' || !token.character_id) return false;
    return characters.some((character) => character.id === token.character_id && character.owner_id === userId);
  }

  function moveSelected(x: number, y: number) {
    if (!selected) return;
    sendTokenMove(selected, x, y);
    setSelected(null);
  }

  async function activateMap(id: string) {
    if (!isGM) return;
    setBusy(true);
    try {
      const { error: offError } = await supabase.from('maps').update({ is_active: false }).eq('campaign_id', campaignId);
      if (offError) throw offError;
      const { error: onError } = await supabase.from('maps').update({ is_active: true }).eq('id', id);
      if (onError) throw onError;
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not switch map'); }
    finally { setBusy(false); }
  }

  return (
    <div className="p-3 sm:p-4 flex flex-col gap-3 max-w-6xl w-full mx-auto">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-display text-gold text-lg">The Tabletop</h2>
          <p className="text-xs text-parchment-dim">Select one of your tokens, then choose a square to move it.</p>
        </div>
        <div className="flex items-center gap-2">{map && <button className="btn-ghost text-xs px-3 py-1.5" onClick={() => refresh().catch((e) => setError(e instanceof Error ? e.message : 'Refresh failed'))} disabled={busy}>↻ Refresh</button>}{isGM && <button className="btn-gold text-xs px-3 py-1.5" onClick={createBlankMap} disabled={busy}>+ New map</button>}</div>
      </div>
      {error && <p className="text-xs text-burgundy-bright">{error}</p>}
      {isGM && maps.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {maps.map((m) => <button key={m.id} onClick={() => activateMap(m.id)} className={`text-xs px-3 py-1.5 rounded border ${m.id === map?.id ? 'border-gold text-gold bg-gold/10' : 'border-gold/20 text-parchment-dim'}`}>{m.name}{m.is_active ? ' · Active' : ''}</button>)}
        </div>
      )}
      {!map ? (
        <div className="panel p-8 text-center text-sm text-parchment-dim">{isGM ? 'Create a blank map to open the tabletop.' : 'The GM has not added a map yet.'}</div>
      ) : (
        <div className="panel p-2 sm:p-3">
          <div className="flex justify-between items-center gap-2 mb-2">
            <h3 className="font-display text-parchment">{map.name}</h3>
            <span className="text-[10px] text-parchment-dim">{map.cells_wide} × {map.cells_high} squares</span>
          </div>
          <div className="relative w-full overflow-hidden rounded border border-gold/30 bg-[#171511]" style={{ aspectRatio: `${map.cells_wide} / ${map.cells_high}`, backgroundImage: imageUrl ? `linear-gradient(#17151166,#17151166),url("${imageUrl}")` : 'radial-gradient(ellipse at center, #51412b 0%, #211b14 75%)', backgroundSize: 'cover', backgroundPosition: 'center' }}>
            <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${map.cells_wide}, minmax(0,1fr))`, gridTemplateRows: `repeat(${map.cells_high}, minmax(0,1fr))` }}>
              {Array.from({ length: map.cells_wide * map.cells_high }, (_, i) => {
                const x = i % map.cells_wide, y = Math.floor(i / map.cells_wide);
                return <button key={i} aria-label={`Move selected token to ${x + 1}, ${y + 1}`} onClick={() => moveSelected(x, y)} className="border border-white/10 hover:bg-gold/15 focus:bg-gold/20" />;
              })}
            </div>
            <div className="absolute inset-0 pointer-events-none z-[2]">
              <Canvas orthographic camera={{ position: [0, 25, 10], zoom: 0.12, near: 0.1, far: 100 }} gl={{ alpha: true, antialias: true }} dpr={[1, 1.5]}>
                <ambientLight intensity={1.1} />
                <directionalLight position={[4, 12, 5]} intensity={1.8} castShadow />
                <gridHelper args={[Math.max(map.cells_wide, map.cells_high), Math.max(map.cells_wide, map.cells_high), "#c9a227", "#8a7958"]} position={[0, 0.02, 0]} />
                {mapTokens.map((token) => {
                  const linked = token.character_id ? characters.find((character) => character.id === token.character_id) : undefined;
                  const race = linked?.race || (token.kind === "monster" ? "Orc" : "Human");
                  const cls = linked?.cls || (token.kind === "monster" ? "Barbarian" : "Fighter");
                  return <group key={token.id} position={[token.x - (map.cells_wide - 1) / 2, 0, token.y - (map.cells_high - 1) / 2]} scale={0.48}>
                    <Hero spec={figureSpec(race, cls)} />
                  </group>;
                })}
              </Canvas>
            </div>
            {mapTokens.map((t) => (
              <button key={t.id} onClick={() => { if (canMoveToken(t)) setSelected(t.id); }} title={canMoveToken(t) ? t.name : `${t.name} · GM controlled`} className={`absolute -translate-x-1/2 -translate-y-1/2 w-10 h-10 sm:w-12 sm:h-12 rounded-full border-2 bg-transparent shadow-[0_0_12px_rgba(0,0,0,.7)] flex items-center justify-center text-[9px] text-transparent ${selected === t.id ? 'ring-2 ring-white scale-110' : canMoveToken(t) ? 'cursor-pointer' : 'cursor-not-allowed opacity-75'}`}
                style={{ left: `${((t.x + 0.5) / map.cells_wide) * 100}%`, top: `${((t.y + 0.5) / map.cells_high) * 100}%`, backgroundColor: t.color || '#c9a227', borderColor: t.kind === 'monster' ? '#e28b8b' : '#e5c76b' }}>
                {t.kind === 'monster' ? '☠' : t.kind === 'npc' ? '♟' : '♙'}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 items-center mt-2 text-xs">
            {selected ? <><span className="text-gold">Selected: {mapTokens.find((t) => t.id === selected)?.name}</span><button className="btn-ghost px-2 py-1" onClick={() => setSelected(null)}>Cancel</button><span className="text-parchment-dim">Tap a square to move.</span></> : <span className="text-parchment-dim">Select a token to move it.</span>}
          </div>
        </div>
      )}
      {combat?.combatants?.length ? (
        <section className="panel-inset p-3">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-display text-gold text-sm">Combat order</h3>
            <span className="text-[10px] text-parchment-dim">Round {combat.round ?? 1}</span>
          </div>
          <ol className="grid gap-1 sm:grid-cols-2">
            {[...combat.combatants].sort((a, b) => (b.init ?? -999) - (a.init ?? -999)).map((entry, index) => (
              <li key={entry.id} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${index === (combat.turn ?? 0) ? 'bg-gold/15 text-gold' : 'text-parchment-dim'}`}>
                <span className="w-5 text-center">{index + 1}.</span><span className="flex-1">{entry.name}</span><span>{entry.init ?? '—'}</span>
                {index === (combat.turn ?? 0) && <span className="text-[9px] uppercase">Current</span>}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <div className="panel-inset p-3">
        <h3 className="font-display text-gold text-sm mb-2">Tokens</h3>
        <div className="flex flex-wrap gap-2">
          {mapTokens.map((t) => <button key={t.id} onClick={() => { if (canMoveToken(t)) setSelected(t.id); }} className={`text-xs px-2 py-1 rounded border ${selected === t.id ? 'border-gold text-gold' : 'border-gold/20 text-parchment-dim'}`}>{t.name} · {t.kind}</button>)}
          {mapTokens.length === 0 && <span className="text-xs text-parchment-dim">No tokens on this map yet.</span>}
        </div>
        {isGM && map && (
          <div className="flex flex-wrap gap-2 items-end mt-3 pt-3 border-t border-gold/15">
            <label className="text-[10px] text-parchment-dim">Name<input className="input w-36 block mt-1" value={name} onChange={(e) => setName(e.target.value)} placeholder="Goblin, hero…" /></label>
            <label className="text-[10px] text-parchment-dim">Type<select className="input block mt-1" value={kind} onChange={(e) => setKind(e.target.value as 'npc' | 'monster' | 'pc')}><option value="npc">NPC</option><option value="monster">Monster</option><option value="pc">Player character</option></select></label>
            {kind === 'pc' && <label className="text-[10px] text-parchment-dim">Character<select className="input block mt-1" value={characterId} onChange={(e) => setCharacterId(e.target.value)}><option value="">Choose…</option>{characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
            <button className="btn-gold text-xs px-3 py-1.5" disabled={busy || !name.trim() || (kind === 'pc' && !characterId)} onClick={createToken}>Add token</button>
          </div>
        )}
      </div>
    </div>
  );
}
