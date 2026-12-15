import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import type { Group } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { supabase } from '../lib/supabase';
import { useRoom } from '../lib/roomStore';
import { listCharacters } from '../lib/characters';
import type { Character } from '../lib/types';
import { Hero, figureSpec } from './CharacterModel';

interface GameMap { id: string; name: string; image_path: string; cells_wide: number; cells_high: number; grid_size: number; is_active: boolean }
interface GameToken { id: string; map_id: string; character_id: string | null; name: string; kind: 'pc' | 'npc' | 'monster'; x: number; y: number; color: string; data: Record<string, unknown> }
interface Combatant { id: string; name: string; init: number | null; movementUsed?: number; actionUsed?: boolean; bonusActionUsed?: boolean; reactionUsed?: boolean; disengaged?: boolean; dash?: boolean; dodging?: boolean }
interface CombatEvent { id: string; kind: string; actorId: string; targetId: string; ts: number; hit?: boolean; spell?: string }
interface CombatState { mapId?: string; active?: boolean; combatants?: Combatant[]; round?: number; turn?: number; log?: Array<{ id: string; text: string }>; events?: CombatEvent[]; terrain?: { blocked?: string[] } }
const CREATURES = [
  { name: 'Goblin', race: 'Goblin', hp: 7, ac: 15, speed: 30, color: '#8b9b45' },
  { name: 'Orc', race: 'Orc', hp: 15, ac: 13, speed: 30, color: '#78934e' },
  { name: 'Skeleton', race: 'Skeleton', hp: 13, ac: 13, speed: 30, color: '#c9c1a8' },
  { name: 'Wolf', race: 'Wolf', hp: 11, ac: 13, speed: 40, color: '#8b8274' },
  { name: 'Ogre', race: 'Ogre', hp: 59, ac: 11, speed: 40, color: '#a17a55' },
];

function Terrain({ width, depth }: { width: number; depth: number }) {
  const props = useMemo(() => Array.from({ length: Math.min(34, Math.floor(width * depth / 10)) }, (_, i) => {
    const x = ((i * 7 + 3) % Math.max(1, width - 2)) - (width - 1) / 2;
    const z = ((i * 11 + 5) % Math.max(1, depth - 2)) - (depth - 1) / 2;
    return { x, z, tree: i % 3 !== 0, scale: 0.65 + (i % 4) * 0.12 };
  }), [width, depth]);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.08, 0]} receiveShadow>
        <planeGeometry args={[width, depth]} />
        <meshStandardMaterial color="#596044" roughness={1} />
      </mesh>
      <gridHelper args={[Math.max(width, depth), Math.max(width, depth), '#d5bd79', '#9d9876']} position={[0, 0.005, 0]} />
      {props.map((p, i) => (
        <group key={i} position={[p.x, 0, p.z]} scale={p.scale}>
          {p.tree ? (
            <>
              <mesh position={[0, 0.34, 0]} castShadow><cylinderGeometry args={[0.09, 0.13, 0.7, 7]} /><meshStandardMaterial color="#59432d" /></mesh>
              <mesh position={[0, 0.95, 0]} castShadow><coneGeometry args={[0.48, 1.25, 7]} /><meshStandardMaterial color={i % 2 ? '#334c35' : '#405a38'} roughness={1} /></mesh>
              <mesh position={[0, 1.5, 0]} castShadow><coneGeometry args={[0.31, 0.9, 7]} /><meshStandardMaterial color="#496443" roughness={1} /></mesh>
            </>
          ) : (
            <mesh position={[0, 0.22, 0]} castShadow><dodecahedronGeometry args={[0.34, 0]} /><meshStandardMaterial color="#777568" roughness={1} /></mesh>
          )}
        </group>
      ))}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.1, 0]} receiveShadow>
        <planeGeometry args={[width + 1, depth + 1]} />
        <meshStandardMaterial color="#25271f" roughness={1} />
      </mesh>
    </group>
  );
}

function BoardToken({ token, character, selected, onSelect }: {
  token: GameToken; character?: Character; selected: boolean; onSelect: (id: string) => void;
}) {
  const race = character?.race || (token.kind === 'monster' ? String(token.data.creature ?? 'Orc') : 'Human');
  const cls = character?.cls || (token.kind === 'monster' ? 'Barbarian' : token.kind === 'npc' ? 'Bard' : 'Fighter');
  return (
    <group position={[token.x, 0.02, token.y]} onClick={(event: ThreeEvent<MouseEvent>) => { event.stopPropagation(); onSelect(token.id); }}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 0]}>
        <circleGeometry args={[selected ? 0.58 : 0.48, 28]} />
        <meshStandardMaterial color={selected ? '#f5d46d' : token.color || '#c9a227'} emissive={selected ? '#8a6b22' : '#000000'} emissiveIntensity={0.45} />
      </mesh>
      <group position={[0, 0.03, 0]} scale={0.48}>
        <Hero spec={figureSpec(race, cls)} />
      </group>
    </group>
  );
}


function CombatProjectile({ event, tokens, width, height }: { event?: CombatEvent; tokens: GameToken[]; width: number; height: number }) {
  const ref = useRef<Group>(null);
  const impactRef = useRef<Group>(null);
  const from = tokens.find((t) => t.id === event?.actorId);
  const to = tokens.find((t) => t.id === event?.targetId);
  useFrame(() => {
    if (!event || !from || !to) return;
    const elapsed = Math.max(0, (Date.now() - event.ts) / 1000);
    const sx = from.x - (width - 1) / 2, sz = from.y - (height - 1) / 2;
    const tx = to.x - (width - 1) / 2, tz = to.y - (height - 1) / 2;
    if (ref.current) {
      if (elapsed > 0.68) ref.current.visible = false;
      else {
        ref.current.visible = true;
        const t = Math.min(1, elapsed / 0.62);
        ref.current.position.set(sx + (tx - sx) * t, 0.45 + Math.sin(t * Math.PI) * 1.4, sz + (tz - sz) * t);
        ref.current.scale.setScalar(0.7 + Math.sin(t * Math.PI) * 0.5);
      }
    }
    if (impactRef.current) {
      const active = elapsed >= 0.58 && elapsed <= 1.05;
      impactRef.current.visible = active;
      if (active) {
        const t = (elapsed - 0.58) / 0.47;
        impactRef.current.position.set(tx, 0.22, tz);
        impactRef.current.scale.setScalar(0.35 + t * 1.5);
      }
    }
  });
  if (!event || !from || !to) return null;
  const color = event.hit === false ? '#e46b58' : event.kind.includes('spell') || event.kind === 'auto' ? '#70c8ff' : event.kind === 'opportunity-attack' ? '#ff8b55' : '#f5d46d';
  return <>
    <group ref={ref}>
      <mesh><icosahedronGeometry args={[0.22, 1]} /><meshBasicMaterial color={color} toneMapped={false} /></mesh>
      <mesh rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[0.34, 0.035, 8, 24]} /><meshBasicMaterial color={color} transparent opacity={0.75} /></mesh>
    </group>
    <group ref={impactRef} visible={false}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[0.18, 0.34, 24]} /><meshBasicMaterial color={color} transparent opacity={0.8} /></mesh>
      <mesh><octahedronGeometry args={[0.2, 0]} /><meshBasicMaterial color={color} transparent opacity={0.8} toneMapped={false} /></mesh>
    </group>
  </>;
}

function TerrainBlock({ x, y, width, height, onClick }: { x: number; y: number; width: number; height: number; onClick: (event: ThreeEvent<MouseEvent>) => void }) {
  return <mesh position={[x - (width - 1) / 2, 0.13, y - (height - 1) / 2]} onClick={onClick} castShadow>
    <boxGeometry args={[0.82, 0.26, 0.82]} />
    <meshStandardMaterial color="#817b68" roughness={0.95} />
  </mesh>;
}

export default function TabletopTab({ campaignId, userId, isGM }: { campaignId: string; userId: string; isGM: boolean }) {
  const [maps, setMaps] = useState<GameMap[]>([]);
  const [map, setMap] = useState<GameMap | null>(null);
  const [tokens, setTokens] = useState<GameToken[]>([]);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [combatTarget, setCombatTarget] = useState('');
  const [weapon, setWeapon] = useState('longsword');
  const [spell, setSpell] = useState('fire bolt');
  const [terrainEdit, setTerrainEdit] = useState(false);
  const [conditionName, setConditionName] = useState('poisoned');
  const [conditionLevel, setConditionLevel] = useState(1);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'npc' | 'monster' | 'pc'>('npc');
  const [creatureName, setCreatureName] = useState('Goblin');
  const [characterId, setCharacterId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sendTokenMove = useRoom((s) => s.sendTokenMove);
  const sendCombatCommand = useRoom((s) => s.sendCombatCommand);
  const sendCombatAction = useRoom((s) => s.sendCombatAction);
  const sendCombatCondition = useRoom((s) => s.sendCombatCondition);
  const sendCombatTerrain = useRoom((s) => s.sendCombatTerrain);
  const sendCombatLongRest = useRoom((s) => s.sendCombatLongRest);
  const sendCombatTacticalAction = useRoom((s) => s.sendCombatTacticalAction);
  const tokenEvent = useRoom((s) => s.gameState.token as { tokenId?: string; x?: number; y?: number } | undefined);
  const combat = useRoom((s) => s.gameState.combat as CombatState | undefined);

  const refresh = useCallback(async () => {
    const [mapRes, tokenRes, charList] = await Promise.all([
      supabase.from('maps').select('*').eq('campaign_id', campaignId).order('created_at', { ascending: false }),
      supabase.from('tokens').select('*').eq('campaign_id', campaignId),
      listCharacters(campaignId),
    ]);
    if (mapRes.error) throw mapRes.error;
    if (tokenRes.error) throw tokenRes.error;
    let available = (mapRes.data ?? []) as GameMap[];
    if (available.length === 0 && isGM) {
      const { data: created, error: createError } = await supabase.from('maps').insert({
        campaign_id: campaignId, name: 'The Verdant Ruins', image_path: '', is_active: true,
        created_by: userId, cells_wide: 24, cells_high: 16, grid_size: 5,
      }).select('*').single();
      if (createError) throw createError;
      available = [created as GameMap];
    }
    setMaps(available);
    setMap(available.find((m) => m.is_active) ?? available[0] ?? null);
    setTokens((tokenRes.data ?? []) as GameToken[]);
    setCharacters(charList);
  }, [campaignId, isGM, userId]);

  useEffect(() => { refresh().catch((e) => setError(e.message ?? 'Could not load tabletop')); }, [refresh]);
  useEffect(() => {
    const channel = supabase.channel(`tabletop-${campaignId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tokens', filter: `campaign_id=eq.${campaignId}` }, () => refresh().catch((e) => setError(e instanceof Error ? e.message : 'Could not refresh tokens')))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'maps', filter: `campaign_id=eq.${campaignId}` }, () => refresh().catch((e) => setError(e instanceof Error ? e.message : 'Could not refresh maps')))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'characters', filter: `campaign_id=eq.${campaignId}` }, () => refresh().catch((e) => setError(e instanceof Error ? e.message : 'Could not refresh characters')))
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [campaignId, refresh]);
  useEffect(() => {
    if (!tokenEvent?.tokenId) return;
    setTokens((prev) => prev.map((t) => t.id === tokenEvent.tokenId ? { ...t, x: tokenEvent.x ?? t.x, y: tokenEvent.y ?? t.y } : t));
  }, [tokenEvent]);

  const mapTokens = useMemo(() => tokens.filter((t) => t.map_id === map?.id), [tokens, map]);
  const selectedToken = mapTokens.find((t) => t.id === selected);
  const selectedCharacter = selectedToken?.character_id ? characters.find((c) => c.id === selectedToken.character_id) : undefined;

  async function createBlankMap() {
    setBusy(true); setError('');
    try {
      const { error: offError } = await supabase.from('maps').update({ is_active: false }).eq('campaign_id', campaignId);
      if (offError) throw offError;
      const { error: insertError } = await supabase.from('maps').insert({
        campaign_id: campaignId, name: 'New Encounter', image_path: '', is_active: true,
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
    const creature = CREATURES.find((c) => c.name === creatureName) ?? CREATURES[0];
    try {
      const { error: insertError } = await supabase.from('tokens').insert({
        campaign_id: campaignId, map_id: map.id, name: name.trim(), kind,
        character_id: kind === 'pc' ? (characterId || null) : null,
        x: Math.floor(map.cells_wide / 2), y: Math.floor(map.cells_high / 2),
        color: kind === 'monster' ? creature.color : kind === 'npc' ? '#4b83a6' : '#c9a227',
        data: kind === 'monster' ? { creature: creature.name, hp: creature.hp, maxHp: creature.hp, ac: creature.ac, speed: creature.speed } : {},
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

  function handleBoardClick(event: ThreeEvent<MouseEvent>) {
    if (!map) return;
    const x = Math.max(0, Math.min(map.cells_wide - 1, Math.floor(event.point.x + map.cells_wide / 2)));
    const y = Math.max(0, Math.min(map.cells_high - 1, Math.floor(event.point.z + map.cells_high / 2)));
    if (terrainEdit && isGM && combat?.active) { sendCombatTerrain(x, y); return; }
    if (!selectedToken || !canMoveToken(selectedToken)) return;
    sendTokenMove(selectedToken.id, x, y);
    setSelected(null);
  }


  async function adjustMonsterHp(delta: number) {
    if (!isGM || !selectedToken || selectedToken.kind !== 'monster') return;
    const maxHp = Number(selectedToken.data.maxHp ?? selectedToken.data.hp ?? 1);
    const hp = Math.max(0, Math.min(maxHp, Number(selectedToken.data.hp ?? maxHp) + delta));
    const nextData = { ...selectedToken.data, hp };
    const { error: updateError } = await supabase.from('tokens').update({ data: nextData }).eq('id', selectedToken.id);
    if (updateError) setError(updateError.message);
    else setTokens((prev) => prev.map((token) => token.id === selectedToken.id ? { ...token, data: nextData } : token));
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
        <div><h2 className="font-display text-gold text-lg">The Tabletop</h2><p className="text-xs text-parchment-dim">3D encounter board · drag to orbit · scroll to zoom · select a miniature, then click the ground to move.</p></div>
        <div className="flex items-center gap-2">{map && <button className="btn-ghost text-xs px-3 py-1.5" onClick={() => refresh().catch((e) => setError(e instanceof Error ? e.message : 'Refresh failed'))} disabled={busy}>↻ Refresh</button>}{isGM && combat?.active && <button className={terrainEdit ? 'btn-gold text-xs px-3 py-1.5' : 'btn-ghost text-xs px-3 py-1.5'} onClick={() => setTerrainEdit((v) => !v)}>{terrainEdit ? 'Finish terrain edit' : 'Edit obstacles'}</button>}{isGM && <button className="btn-gold text-xs px-3 py-1.5" onClick={createBlankMap} disabled={busy}>+ New encounter</button>}</div>
      </div>
      {error && <p className="text-xs text-burgundy-bright">{error}</p>}
      {isGM && maps.length > 1 && <div className="flex flex-wrap gap-2">{maps.map((m) => <button key={m.id} onClick={() => activateMap(m.id)} className={`text-xs px-3 py-1.5 rounded border ${m.id === map?.id ? 'border-gold text-gold bg-gold/10' : 'border-gold/20 text-parchment-dim'}`}>{m.name}{m.is_active ? ' · Active' : ''}</button>)}</div>}
      {!map ? <div className="panel p-8 text-center text-sm text-parchment-dim">{isGM ? 'Create a map to open the tabletop.' : 'The GM has not added a map yet.'}</div> : (
        <div className="panel p-2 sm:p-3">
          <div className="flex justify-between items-center gap-2 mb-2"><h3 className="font-display text-parchment">{map.name}</h3><span className="text-[10px] text-parchment-dim">{map.cells_wide} × {map.cells_high} squares · {map.grid_size} ft / square</span></div>
          <div className="relative w-full overflow-hidden rounded border border-gold/30 bg-[#24271f]" style={{ aspectRatio: `${map.cells_wide} / ${map.cells_high}`, minHeight: 360 }}>
            <Canvas shadows camera={{ position: [0, Math.max(map.cells_wide, map.cells_high) * 0.9, Math.max(map.cells_wide, map.cells_high) * 0.82], fov: 42, near: 0.1, far: 180 }} dpr={[1, 1.5]}>
              <color attach="background" args={['#25291f']} />
              <fog attach="fog" args={['#25291f', 24, 75]} />
              <ambientLight intensity={0.75} />
              <hemisphereLight args={['#dce7ff', '#55503a', 0.85]} />
              <directionalLight position={[-8, 18, 9]} intensity={2.1} castShadow shadow-mapSize-width={1024} shadow-mapSize-height={1024} />
              <Terrain width={map.cells_wide} depth={map.cells_high} />
              {(combat?.mapId === map.id ? combat.terrain?.blocked ?? [] : []).map((cell) => { const [bx, by] = cell.split(',').map(Number); return <TerrainBlock key={cell} x={bx} y={by} width={map.cells_wide} height={map.cells_high} onClick={handleBoardClick} />; })}
              <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.001, 0]} onClick={handleBoardClick}>
                <planeGeometry args={[map.cells_wide, map.cells_high]} />
                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
              </mesh>
              {mapTokens.map((token) => {
                const linked = token.character_id ? characters.find((c) => c.id === token.character_id) : undefined;
                return <BoardToken key={token.id} token={{ ...token, x: token.x - (map.cells_wide - 1) / 2, y: token.y - (map.cells_high - 1) / 2 }} character={linked} selected={selected === token.id} onSelect={(id) => { if (canMoveToken(token)) setSelected(id); else if (isGM) setSelected(id); }} />;
              })}
              <CombatProjectile event={combat?.events?.[combat.events.length - 1]} tokens={mapTokens} width={map.cells_wide} height={map.cells_high} />
              <OrbitControls makeDefault enableDamping dampingFactor={0.08} minDistance={8} maxDistance={48} maxPolarAngle={Math.PI / 2.15} target={[0, 0, 0]} />
            </Canvas>
          </div>
          <div className="flex flex-wrap gap-2 items-center mt-2 text-xs">
            {selectedToken ? <><span className="text-gold">Selected: {selectedToken.name}</span><button className="btn-ghost px-2 py-1" onClick={() => setSelected(null)}>Cancel</button><span className="text-parchment-dim">Click a square on the ground to move.</span></> : <span className="text-parchment-dim">Select a miniature to inspect or move it.</span>}
          </div>
          {selectedToken && <div className="mt-2 rounded border border-gold/20 bg-black/20 p-2 flex flex-wrap gap-3 text-xs"><strong className="text-gold">{selectedToken.name}</strong><span className="text-parchment-dim capitalize">{selectedToken.kind}</span>{selectedCharacter && <><span className="text-parchment">HP {selectedCharacter.hit_points.current} / {selectedCharacter.hit_points.max}{selectedCharacter.hit_points.temp ? ` (+${selectedCharacter.hit_points.temp} temp)` : ''}</span><span className="text-parchment">AC {selectedCharacter.armor_class}</span><span className="text-parchment">Speed {selectedCharacter.speed} ft</span></>}{selectedToken.kind === 'monster' && <><span className="text-parchment">HP {String(selectedToken.data.hp ?? '—')} / {String(selectedToken.data.maxHp ?? '—')}</span><span className="text-parchment">AC {String(selectedToken.data.ac ?? '—')}</span><span className="text-parchment">Speed {String(selectedToken.data.speed ?? '—')} ft</span>{isGM && <><button className="btn-ghost px-2 py-1" onClick={() => void adjustMonsterHp(-1)}>− HP</button><button className="btn-ghost px-2 py-1" onClick={() => void adjustMonsterHp(1)}>+ HP</button></>}</>}{(selectedCharacter?.conditions ?? (Array.isArray(selectedToken.data.conditions) ? selectedToken.data.conditions as Array<{ name: string }> : [])).map((c, i) => <span key={i} className="rounded border border-ember/40 px-2 py-0.5 text-ember">{c.name}</span>)}</div>}
        </div>
      )}
      <section className="panel-inset p-3"><div className="flex items-center justify-between gap-2 mb-2"><h3 className="font-display text-gold text-sm">Combat order · D&D 5e (2024)</h3><div className="flex items-center gap-2"><span className="text-[10px] text-parchment-dim">{combat?.active ? `Round ${combat.round ?? 1}` : 'Not started'}</span>{isGM && <button className="btn-gold text-xs px-2 py-1" onClick={() => sendCombatCommand('start')} disabled={!mapTokens.length}>Start combat · Roll initiative</button>}{combat?.active && <button className="btn-ghost text-xs px-2 py-1" onClick={() => sendCombatCommand('next')}>End turn →</button>}</div></div>{combat?.combatants?.length ? <ol className="grid gap-1 sm:grid-cols-2">{combat.combatants.map((entry, index) => <li key={entry.id} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${index === (combat.turn ?? 0) ? 'bg-gold/15 text-gold' : 'text-parchment-dim'}`}><span className="w-5 text-center">{index + 1}.</span><span className="flex-1">{entry.name}</span><span>{entry.init ?? '—'}</span>{entry.actionUsed && <span className="text-[9px] text-ember">Action spent</span>}{entry.bonusActionUsed && <span className="text-[9px] text-ember">Bonus spent</span>}{entry.dodging && <span className="text-[9px] text-arcane-bright">Dodging</span>}{entry.disengaged && <span className="text-[9px] text-arcane-bright">Disengaged</span>}{index === (combat.turn ?? 0) && <span className="text-[9px] uppercase">Current</span>}</li>)}</ol> : <p className="text-xs text-parchment-dim">Add miniatures, then the GM can start the encounter. Initiative is rolled automatically.</p>}</section>
      {combat?.active && <section className="panel-inset p-3">
        <div className="flex items-center justify-between gap-2 flex-wrap"><h3 className="font-display text-gold text-sm">Conditions & encounter tools</h3>{isGM && <button className="btn-ghost text-xs px-2 py-1" onClick={sendCombatLongRest}>Grant long rest</button>}</div>
        {isGM && <div className="flex flex-wrap gap-2 items-end mt-2">
          <label className="text-[10px] text-parchment-dim">Target
            <select className="input block mt-1" value={combatTarget} onChange={(e) => setCombatTarget(e.target.value)}><option value="">Choose miniature…</option>{mapTokens.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          </label>
          <label className="text-[10px] text-parchment-dim">Condition
            <select className="input block mt-1" value={conditionName} onChange={(e) => setConditionName(e.target.value)}>
              {['blinded','charmed','deafened','frightened','grappled','incapacitated','invisible','paralyzed','petrified','poisoned','prone','restrained','stunned','unconscious','exhaustion'].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          {conditionName === 'exhaustion' && <label className="text-[10px] text-parchment-dim">Level <input className="input mt-1 w-14" type="number" min={1} max={6} value={conditionLevel} onChange={(e) => setConditionLevel(Math.max(1, Math.min(6, Number(e.target.value) || 1)))} /></label>}
          <button className="btn-gold text-xs px-3 py-1.5" disabled={!combatTarget} onClick={() => sendCombatCondition({ targetId: combatTarget, condition: conditionName, ...(conditionName === 'exhaustion' ? { level: conditionLevel } : { rounds: 1 }) })}>Apply condition</button>
          <button className="btn-ghost text-xs px-3 py-1.5" disabled={!combatTarget} onClick={() => sendCombatCondition({ targetId: combatTarget, condition: conditionName, remove: true })}>Remove</button>
        </div>}
        <p className="text-[10px] text-parchment-dim mt-2">{terrainEdit ? 'Click cells on the board to add or remove blocking terrain.' : 'The GM can edit blocked squares and apply or remove conditions.'}</p>
      </section>}
      {combat?.active && combat.combatants?.[combat.turn ?? 0] && <section className="panel-inset p-3">
        <h3 className="font-display text-gold text-sm mb-2">Your combat actions</h3>
        <p className="text-xs text-parchment-dim mb-2">Active turn: <strong className="text-gold">{combat.combatants[combat.turn ?? 0].name}</strong>. Movement is limited by Speed. Conditions, reactions and spell slots are tracked by the server.</p>
        <div className="flex flex-wrap gap-2 items-end">
          <label className="text-[10px] text-parchment-dim">Target
            <select className="input block mt-1" value={combatTarget} onChange={(e) => setCombatTarget(e.target.value)}>
              <option value="">Choose target…</option>
              {mapTokens.filter((t) => t.id !== combat.combatants?.[combat.turn ?? 0]?.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="text-[10px] text-parchment-dim">Weapon
            <select className="input block mt-1" value={weapon} onChange={(e) => setWeapon(e.target.value)}>
              <option value="longsword">Longsword (1d8)</option><option value="battleaxe">Battleaxe (1d8)</option><option value="dagger">Dagger (1d4, finesse)</option><option value="shortsword">Shortsword (1d6, finesse)</option>
            </select>
          </label>
          <button className="btn-gold text-xs px-3 py-1.5" disabled={!combatTarget || !!combat.combatants[combat.turn ?? 0]?.actionUsed} onClick={() => sendCombatAction('attack', { targetId: combatTarget, weapon })}>Attack</button>
          <button className="btn-ghost text-xs px-3 py-1.5" disabled={!!combat.combatants[combat.turn ?? 0]?.actionUsed} onClick={() => sendCombatTacticalAction('dash')}>Dash</button>
          <button className="btn-ghost text-xs px-3 py-1.5" disabled={!!combat.combatants[combat.turn ?? 0]?.actionUsed} onClick={() => sendCombatTacticalAction('disengage')}>Disengage</button>
          <button className="btn-ghost text-xs px-3 py-1.5" disabled={!!combat.combatants[combat.turn ?? 0]?.actionUsed} onClick={() => sendCombatTacticalAction('dodge')}>Dodge</button>
          <label className="text-[10px] text-parchment-dim">Spell
            <select className="input block mt-1" value={spell} onChange={(e) => setSpell(e.target.value)}>
              <option value="fire bolt">Fire Bolt · Cantrip</option><option value="ray of frost">Ray of Frost · Cantrip</option><option value="eldritch blast">Eldritch Blast · Cantrip</option><option value="magic missile">Magic Missile · 1st</option><option value="guiding bolt">Guiding Bolt · 1st</option><option value="cure wounds">Cure Wounds · 1st</option><option value="hold person">Hold Person · 2nd</option><option value="shield of faith">Shield of Faith · 1st</option>
            </select>
          </label>
          <button className="btn-ghost text-xs px-3 py-1.5" disabled={((spell === 'shield of faith' ? !!combat.combatants[combat.turn ?? 0]?.bonusActionUsed : !!combat.combatants[combat.turn ?? 0]?.actionUsed) || (!combatTarget && !['shield of faith', 'cure wounds'].includes(spell)))} onClick={() => sendCombatAction('cast', { targetId: combatTarget || undefined, spell })}>Cast spell</button>
        </div>
        {!!combat.log?.length && <ul className="mt-3 border-t border-gold/15 pt-2 space-y-1 text-[11px] text-parchment-dim">{combat.log.slice(-4).reverse().map((entry) => <li key={entry.id}>{entry.text}</li>)}</ul>}
      </section>}
      <div className="panel-inset p-3">
        <h3 className="font-display text-gold text-sm mb-2">Creatures & party</h3>
        <div className="flex flex-wrap gap-2">{mapTokens.map((t) => <button key={t.id} onClick={() => setSelected(t.id)} className={`text-xs px-2 py-1 rounded border ${selected === t.id ? 'border-gold text-gold' : 'border-gold/20 text-parchment-dim'}`}>{t.name} · {t.kind}</button>)}{mapTokens.length === 0 && <span className="text-xs text-parchment-dim">No miniatures on this encounter yet.</span>}</div>
        {isGM && map && <div className="flex flex-wrap gap-2 items-end mt-3 pt-3 border-t border-gold/15">
          <label className="text-[10px] text-parchment-dim">Name<input className="input w-36 block mt-1" value={name} onChange={(e) => setName(e.target.value)} placeholder="Creature or hero name" /></label>
          <label className="text-[10px] text-parchment-dim">Type<select className="input block mt-1" value={kind} onChange={(e) => setKind(e.target.value as 'npc' | 'monster' | 'pc')}><option value="npc">NPC</option><option value="monster">Monster</option><option value="pc">Player character</option></select></label>
          {kind === 'monster' && <label className="text-[10px] text-parchment-dim">Creature<select className="input block mt-1" value={creatureName} onChange={(e) => setCreatureName(e.target.value)}>{CREATURES.map((c) => <option key={c.name} value={c.name}>{c.name} · HP {c.hp} · AC {c.ac}</option>)}</select></label>}
          {kind === 'pc' && <label className="text-[10px] text-parchment-dim">Character<select className="input block mt-1" value={characterId} onChange={(e) => setCharacterId(e.target.value)}><option value="">Choose…</option>{characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
          <button className="btn-gold text-xs px-3 py-1.5" disabled={busy || !name.trim() || (kind === 'pc' && !characterId)} onClick={createToken}>Add to encounter</button>
        </div>}
      </div>
    </div>
  );
}
