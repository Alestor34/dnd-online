/**
 * Procedural low-poly 3D hero figure, built from three.js primitives.
 *
 * The character's race shapes the build (dwarves are stocky, elves tall and
 * lean, orcs green-skinned...) and the class decides the gear: sword &
 * shield for fighters, staff & pointed hat for wizards, daggers for rogues,
 * a lute for bards, and so on. Figures idle-bob and slowly rotate; drag to
 * orbit, scroll to zoom.
 */
import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { Group } from 'three';

export interface FigureSpec {
  skin: string;
  cloth: string;
  leather: string;
  metal: string;
  accent: string;
  height: number;   // overall scale
  stocky: boolean;
  pointedEars: boolean;
  gear: 'sword' | 'staff' | 'daggers' | 'bow' | 'lute' | 'mace';
  hat: boolean;
  hair: string;
  beard: boolean;
  horns: boolean;
  cape: boolean;
  pauldrons: boolean;
  strap: boolean;
}

const lower = (s: string) => (s || '').toLowerCase();

export function figureSpec(race: string, cls: string): FigureSpec {
  const r = lower(race);
  const c = lower(cls);

  // --- Build & palette by race ---
  let skin = '#e8b98a';        // human
  let height = 1;
  let stocky = false;
  let pointedEars = false;
  if (r.includes('elf')) { skin = '#f0d5b8'; height = 1.06; pointedEars = true; }
  else if (r.includes('half-elf') || r.includes('half elf')) { height = 1.03; pointedEars = true; }
  else if (r.includes('dwarf')) { skin = '#d9a877'; height = 0.82; stocky = true; }
  else if (r.includes('halfling') || r.includes('halfing')) { skin = '#e8b98a'; height = 0.78; }
  else if (r.includes('gnome')) { skin = '#eac39a'; height = 0.8; }
  else if (r.includes('orc')) { skin = '#7ba05b'; height = 1.04; stocky = true; }
  else if (r.includes('goliath')) { skin = '#b08d6e'; height = 1.12; stocky = true; }
  else if (r.includes('tiefling')) { skin = '#c46a6a'; height = 1.03; pointedEars = true; }
  else if (r.includes('dragonborn')) { skin = '#8a5fb0'; height = 1.08; }
  else if (r.includes('tabaxi') || r.includes('cat')) { skin = '#c9a06a'; height = 0.98; }

  // --- Gear by class ---
  let gear: FigureSpec['gear'] = 'staff';
  let hat = false;
  let cloth = '#5a4632';       // traveller's brown
  let metal = '#9aa3ad';
  if (/(fighter|warrior|knight|paladin|barbarian)/.test(c)) { gear = 'sword'; cloth = '#7a2230'; metal = '#b8c0c8'; }
  else if (/(wizard|sorcerer|sorcery)/.test(c)) { gear = 'staff'; cloth = '#2c3e6e'; hat = true; }
  else if (/(warlock)/.test(c)) { gear = 'staff'; cloth = '#3d2c5e'; }
  else if (/(rogue|thief|assassin|monk)/.test(c)) { gear = 'daggers'; cloth = '#33383d'; }
  else if (/(ranger)/.test(c)) { gear = 'bow'; cloth = '#3d5237'; }
  else if (/(bard)/.test(c)) { gear = 'lute'; cloth = '#7a3b6e'; }
  else if (/(cleric|druid)/.test(c)) { gear = 'mace'; cloth = '#8a7a5a'; }
  else if (/(artificer|smith)/.test(c)) { gear = 'mace'; cloth = '#6e5a3a'; metal = '#c08b3a'; }

  // Accent from class flavour
  let accent = '#c9a227';
  if (/(wizard|sorcerer|warlock)/.test(c)) accent = '#6a8bd6';
  else if (/(rogue|assassin)/.test(c)) accent = '#4a4f55';
  else if (/(paladin|cleric)/.test(c)) accent = '#e0d8c0';
  else if (/(barbarian|ranger)/.test(c)) accent = '#7a5230';

  // Hair, beard, horns and silhouette flourishes
  let hair = '#3a2a1a';
  if (r.includes('elf')) hair = '#c9b06a';
  else if (r.includes('dwarf')) hair = '#5e3a1e';
  else if (r.includes('gnome')) hair = '#8a4a2a';
  else if (r.includes('tiefling')) hair = '#241a2a';
  else if (r.includes('tabaxi')) hair = '#e0d8c8';
  const beard = r.includes('dwarf') && !/(wizard|sorcerer)/.test(c);
  const horns = r.includes('tiefling');
  const cape = /(fighter|paladin|barbarian|warlock)/.test(c);
  const pauldrons = gear === 'sword' || gear === 'mace';
  const strap = gear === 'daggers' || gear === 'bow';

  return { skin, cloth, leather: '#4a3626', metal, accent, height, stocky, pointedEars, gear, hat,
           hair, beard, horns, cape, pauldrons, strap };
}

/** One limb segment: a capsule from (0,0,0) pointing down -Y. */
function Limb({ len, rad, color, ...props }: { len: number; rad: number; color: string; position?: [number, number, number]; rotation?: [number, number, number] }) {
  return (
    <mesh castShadow position={props.position} rotation={props.rotation}>
      <capsuleGeometry args={[rad, len, 4, 10]} />
      <meshStandardMaterial color={color} roughness={0.8} />
    </mesh>
  );
}

function Gear({ spec }: { spec: FigureSpec }) {
  const g = spec.gear;
  if (g === 'sword') {
    return (
      <group position={[0.62, 0.78, 0.12]} rotation={[0, 0, -0.15]}>
        {/* blade */}
        <mesh position={[0, 0.62, 0]} castShadow>
          <boxGeometry args={[0.075, 0.85, 0.022]} />
          <meshStandardMaterial color={spec.metal} metalness={0.85} roughness={0.25} />
        </mesh>
        {/* fuller groove down the blade */}
        <mesh position={[0, 0.62, 0.012]}>
          <boxGeometry args={[0.02, 0.78, 0.004]} />
          <meshStandardMaterial color="#6a7078" metalness={0.9} roughness={0.4} />
        </mesh>
        {/* tip */}
        <mesh position={[0, 1.08, 0]} rotation={[0, Math.PI / 4, 0]}>
          <coneGeometry args={[0.053, 0.14, 4]} />
          <meshStandardMaterial color={spec.metal} metalness={0.85} roughness={0.25} />
        </mesh>
        {/* crossguard with gems */}
        <mesh position={[0, 0.16, 0]}>
          <boxGeometry args={[0.24, 0.04, 0.04]} />
          <meshStandardMaterial color={spec.accent} metalness={0.6} roughness={0.4} />
        </mesh>
        {[-0.12, 0.12].map((x) => (
          <mesh key={x} position={[x, 0.16, 0.025]}>
            <sphereGeometry args={[0.018, 8, 8]} />
            <meshStandardMaterial color={spec.accent} emissive={spec.accent} emissiveIntensity={0.5} />
          </mesh>
        ))}
        {/* grip + pommel */}
        <mesh position={[0, 0.05, 0]}>
          <cylinderGeometry args={[0.026, 0.026, 0.18, 8]} />
          <meshStandardMaterial color={spec.leather} roughness={0.9} />
        </mesh>
        <mesh position={[0, -0.06, 0]}>
          <sphereGeometry args={[0.04, 10, 10]} />
          <meshStandardMaterial color={spec.accent} metalness={0.6} roughness={0.35} />
        </mesh>
        {/* shield on the other arm */}
        <group position={[-0.58, 0.72, 0.1]} rotation={[0.1, 0, 0.1]}>
          <mesh castShadow>
            <cylinderGeometry args={[0.26, 0.26, 0.04, 24]} />
            <meshStandardMaterial color={spec.cloth} roughness={0.7} />
          </mesh>
          <mesh position={[0, 0.025, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.26, 0.022, 8, 24]} />
            <meshStandardMaterial color={spec.metal} metalness={0.7} roughness={0.3} />
          </mesh>
          {/* rim studs */}
          {[0, 1, 2, 3, 4, 5].map((k) => {
            const a = (k / 6) * Math.PI * 2;
            return (
              <mesh key={k} position={[Math.cos(a) * 0.26, 0.03, Math.sin(a) * 0.26]}>
                <sphereGeometry args={[0.02, 8, 8]} />
                <meshStandardMaterial color={spec.metal} metalness={0.7} roughness={0.3} />
              </mesh>
            );
          })}
          {/* heraldic boss + cross */}
          <mesh position={[0, 0.03, 0]}>
            <sphereGeometry args={[0.07, 12, 12]} />
            <meshStandardMaterial color={spec.accent} metalness={0.6} roughness={0.35} />
          </mesh>
          <mesh position={[0, 0.024, 0]}>
            <boxGeometry args={[0.05, 0.01, 0.4]} />
            <meshStandardMaterial color={spec.accent} metalness={0.5} roughness={0.4} />
          </mesh>
          <mesh position={[0, 0.024, 0]}>
            <boxGeometry args={[0.3, 0.01, 0.05]} />
            <meshStandardMaterial color={spec.accent} metalness={0.5} roughness={0.4} />
          </mesh>
        </group>
      </group>
    );
  }
  if (g === 'staff') {
    return (
      <group position={[0.6, 0.1, 0.1]} rotation={[0, 0, 0.06]}>
        <mesh position={[0, 0.95, 0]} castShadow>
          <cylinderGeometry args={[0.03, 0.04, 1.9, 8]} />
          <meshStandardMaterial color={spec.leather} roughness={0.9} />
        </mesh>
        {/* binding rings */}
        {[1.55, 1.7].map((y) => (
          <mesh key={y} position={[0, y, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.045, 0.012, 8, 16]} />
            <meshStandardMaterial color={spec.accent} metalness={0.6} roughness={0.35} />
          </mesh>
        ))}
        {/* claw setting around the orb */}
        {[0, 1, 2].map((k) => {
          const a = (k / 3) * Math.PI * 2;
          return (
            <mesh key={k} position={[Math.cos(a) * 0.06, 1.87, Math.sin(a) * 0.06]} rotation={[Math.cos(a) * 0.4, 0, -Math.sin(a) * 0.4]}>
              <coneGeometry args={[0.015, 0.12, 6]} />
              <meshStandardMaterial color={spec.accent} metalness={0.6} roughness={0.35} />
            </mesh>
          );
        })}
        <mesh position={[0, 1.95, 0]}>
          <octahedronGeometry args={[0.11, 0]} />
          <meshStandardMaterial color={spec.accent} emissive={spec.accent} emissiveIntensity={0.9} roughness={0.2} />
        </mesh>
        <pointLight position={[0, 1.95, 0]} intensity={1.6} distance={2.6} color={spec.accent} />
      </group>
    );
  }
  if (g === 'daggers') {
    return (
      <group>
        {[0.62, -0.62].map((x) => (
          <group key={x} position={[x, 0.75, 0.14]} rotation={[0, 0, x > 0 ? -0.2 : 0.2]}>
            <mesh position={[0, 0.2, 0]} castShadow>
              <boxGeometry args={[0.045, 0.34, 0.015]} />
              <meshStandardMaterial color={spec.metal} metalness={0.85} roughness={0.25} />
            </mesh>
            <mesh position={[0, 0.02, 0]}>
              <boxGeometry args={[0.12, 0.025, 0.025]} />
              <meshStandardMaterial color={spec.accent} metalness={0.5} roughness={0.4} />
            </mesh>
          </group>
        ))}
      </group>
    );
  }
  if (g === 'bow') {
    return (
      <group>
        <group position={[-0.6, 0.85, 0.1]} rotation={[0, 0, 0.12]}>
          <mesh castShadow>
            <torusGeometry args={[0.42, 0.025, 8, 24, Math.PI]} />
            <meshStandardMaterial color={spec.leather} roughness={0.85} />
          </mesh>
          {/* grip wrap */}
          <mesh position={[0, -0.42, 0]}>
            <cylinderGeometry args={[0.035, 0.035, 0.16, 8]} />
            <meshStandardMaterial color="#2e2118" roughness={0.95} />
          </mesh>
          <mesh position={[0, 0, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.006, 0.006, 0.84, 6]} />
            <meshStandardMaterial color="#d8d2c0" />
          </mesh>
        </group>
        {/* quiver on the back with arrows */}
        <group position={[0.18, 0.95, -0.24]} rotation={[0.25, 0, -0.3]}>
          <mesh castShadow>
            <cylinderGeometry args={[0.07, 0.06, 0.5, 10]} />
            <meshStandardMaterial color={spec.leather} roughness={0.9} />
          </mesh>
          {[-0.03, 0, 0.03].map((dx, i) => (
            <group key={i} position={[dx, 0.34, dx * 0.5]}>
              <mesh>
                <cylinderGeometry args={[0.008, 0.008, 0.3, 6]} />
                <meshStandardMaterial color="#8a6a3a" roughness={0.8} />
              </mesh>
              <mesh position={[0, 0.17, 0]}>
                <coneGeometry args={[0.02, 0.05, 4]} />
                <meshStandardMaterial color={spec.metal} metalness={0.8} roughness={0.3} />
              </mesh>
              <mesh position={[0, -0.13, 0]}>
                <boxGeometry args={[0.035, 0.06, 0.004]} />
                <meshStandardMaterial color="#d8d2c0" />
              </mesh>
            </group>
          ))}
        </group>
      </group>
    );
  }
  if (g === 'lute') {
    return (
      <group position={[0.32, 0.72, 0.22]} rotation={[0.25, 0, -0.5]}>
        <mesh castShadow scale={[1, 1.25, 0.55]}>
          <sphereGeometry args={[0.22, 16, 16]} />
          <meshStandardMaterial color="#8a5a2e" roughness={0.6} />
        </mesh>
        {/* sound hole */}
        <mesh position={[0, 0.06, 0.121]}>
          <circleGeometry args={[0.05, 16]} />
          <meshStandardMaterial color="#241608" />
        </mesh>
        {/* strings */}
        {[-0.02, 0, 0.02].map((dx) => (
          <mesh key={dx} position={[dx, 0.35, 0.12]}>
            <boxGeometry args={[0.004, 0.62, 0.004]} />
            <meshStandardMaterial color="#e8dcc0" />
          </mesh>
        ))}
        <mesh position={[0, 0.42, 0]}>
          <boxGeometry args={[0.05, 0.5, 0.04]} />
          <meshStandardMaterial color="#5a3a1e" roughness={0.7} />
        </mesh>
        {/* headstock with pegs */}
        <mesh position={[0, 0.7, 0]}>
          <boxGeometry args={[0.08, 0.12, 0.05]} />
          <meshStandardMaterial color="#3a2614" roughness={0.7} />
        </mesh>
        {[-0.05, 0, 0.05].map((dy) => (
          <mesh key={dy} position={[0.05, 0.7 + dy, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.008, 0.008, 0.05, 6]} />
            <meshStandardMaterial color="#e8dcc0" />
          </mesh>
        ))}
      </group>
    );
  }
  // flanged mace
  return (
    <group position={[0.62, 0.75, 0.12]} rotation={[0, 0, -0.15]}>
      <mesh position={[0, 0.3, 0]}>
        <cylinderGeometry args={[0.028, 0.028, 0.55, 8]} />
        <meshStandardMaterial color={spec.leather} roughness={0.9} />
      </mesh>
      <mesh position={[0, 0.03, 0]}>
        <sphereGeometry args={[0.045, 10, 10]} />
        <meshStandardMaterial color={spec.metal} metalness={0.7} roughness={0.35} />
      </mesh>
      <mesh position={[0, 0.66, 0]} castShadow>
        <dodecahedronGeometry args={[0.12, 0]} />
        <meshStandardMaterial color={spec.metal} metalness={0.8} roughness={0.3} />
      </mesh>
      {/* four flanges */}
      {[0, 1, 2, 3].map((k) => {
        const a = (k / 4) * Math.PI * 2;
        return (
          <mesh key={k} position={[Math.cos(a) * 0.11, 0.66, Math.sin(a) * 0.11]} rotation={[0, -a, 0]}>
            <boxGeometry args={[0.02, 0.26, 0.09]} />
            <meshStandardMaterial color={spec.metal} metalness={0.8} roughness={0.3} />
          </mesh>
        );
      })}
    </group>
  );
}

export function Hero({ spec }: { spec: FigureSpec }) {
  const root = useRef<Group>(null);
  const w = spec.stocky ? 1.22 : 1;   // body width multiplier
  useFrame(({ clock }) => {
    if (!root.current) return;
    const t = clock.getElapsedTime();
    root.current.rotation.y = t * 0.45;
    root.current.position.y = Math.sin(t * 2) * 0.03; // idle breathing bob
  });

  return (
    <group ref={root} scale={spec.height}>
      {/* legs */}
      <Limb len={0.34} rad={0.085 * w} color={spec.leather} position={[-0.14 * w, 0.32, 0]} />
      <Limb len={0.34} rad={0.085 * w} color={spec.leather} position={[0.14 * w, 0.32, 0]} />
      {/* boots */}
      <mesh position={[-0.14 * w, 0.06, 0.04]} castShadow>
        <boxGeometry args={[0.14, 0.1, 0.24]} />
        <meshStandardMaterial color="#2e2118" roughness={0.9} />
      </mesh>
      <mesh position={[0.14 * w, 0.06, 0.04]} castShadow>
        <boxGeometry args={[0.14, 0.1, 0.24]} />
        <meshStandardMaterial color="#2e2118" roughness={0.9} />
      </mesh>
      {/* cape (fighters, paladins, barbarians, warlocks) */}
      {spec.cape && (
        <mesh position={[0, 0.78, -0.1]} scale={[w * 1.05, 1, 1]} castShadow>
          <cylinderGeometry args={[0.2, 0.46, 1.0, 14, 1, true, Math.PI * 0.15, Math.PI * 1.7]} />
          <meshStandardMaterial color={spec.cloth} roughness={0.85} side={2} />
        </mesh>
      )}
      {/* torso */}
      <mesh position={[0, 0.86, 0]} castShadow>
        <capsuleGeometry args={[0.21 * w, 0.4, 6, 14]} />
        <meshStandardMaterial color={spec.cloth} roughness={0.75} />
      </mesh>
      {/* chest plate highlight for armored melee */}
      {spec.pauldrons && (
        <mesh position={[0, 0.94, 0.13 * w]} scale={[1, 1.15, 0.55]} castShadow>
          <sphereGeometry args={[0.17, 14, 14]} />
          <meshStandardMaterial color={spec.metal} metalness={0.75} roughness={0.3} />
        </mesh>
      )}
      {/* leather strap across the chest (rogues, rangers) */}
      {spec.strap && (
        <mesh position={[0, 0.9, 0]} rotation={[0.15, 0, 0.65]}>
          <torusGeometry args={[0.225 * w, 0.022, 8, 24]} />
          <meshStandardMaterial color={spec.leather} roughness={0.9} />
        </mesh>
      )}
      {/* belt */}
      <mesh position={[0, 0.62, 0]}>
        <cylinderGeometry args={[0.215 * w, 0.215 * w, 0.07, 16]} />
        <meshStandardMaterial color={spec.leather} roughness={0.85} />
      </mesh>
      <mesh position={[0, 0.62, 0.21 * w]}>
        <boxGeometry args={[0.08, 0.06, 0.03]} />
        <meshStandardMaterial color={spec.accent} metalness={0.6} roughness={0.35} />
      </mesh>
      {/* arms */}
      <Limb len={0.4} rad={0.065 * w} color={spec.cloth} position={[-0.34 * w, 0.92, 0]} rotation={[0, 0, 0.5]} />
      <Limb len={0.4} rad={0.065 * w} color={spec.cloth} position={[0.34 * w, 0.92, 0]} rotation={[0, 0, -0.5]} />
      {/* pauldrons */}
      {spec.pauldrons && (
        <>
          <mesh position={[-0.33 * w, 1.07, 0]} scale={[1, 0.62, 1]} castShadow>
            <sphereGeometry args={[0.13, 12, 12]} />
            <meshStandardMaterial color={spec.metal} metalness={0.75} roughness={0.3} />
          </mesh>
          <mesh position={[0.33 * w, 1.07, 0]} scale={[1, 0.62, 1]} castShadow>
            <sphereGeometry args={[0.13, 12, 12]} />
            <meshStandardMaterial color={spec.metal} metalness={0.75} roughness={0.3} />
          </mesh>
        </>
      )}
      {/* hands */}
      <mesh position={[-0.52 * w, 0.72, 0]}>
        <sphereGeometry args={[0.07, 10, 10]} />
        <meshStandardMaterial color={spec.skin} roughness={0.7} />
      </mesh>
      <mesh position={[0.52 * w, 0.72, 0]}>
        <sphereGeometry args={[0.07, 10, 10]} />
        <meshStandardMaterial color={spec.skin} roughness={0.7} />
      </mesh>
      {/* neck */}
      <mesh position={[0, 1.14, 0]}>
        <cylinderGeometry args={[0.07, 0.08, 0.12, 10]} />
        <meshStandardMaterial color={spec.skin} roughness={0.7} />
      </mesh>
      {/* head */}
      <mesh position={[0, 1.34, 0]} scale={[0.96, 1.05, 0.98]} castShadow>
        <sphereGeometry args={[0.185, 20, 20]} />
        <meshStandardMaterial color={spec.skin} roughness={0.65} />
      </mesh>
      {/* hair cap */}
      {!spec.hat && (
        <mesh position={[0, 1.42, -0.015]} scale={[1.02, 0.72, 1.02]}>
          <sphereGeometry args={[0.185, 16, 16]} />
          <meshStandardMaterial color={spec.hair} roughness={0.9} />
        </mesh>
      )}
      {/* nose */}
      <mesh position={[0, 1.32, 0.175]} rotation={[Math.PI / 2.3, 0, 0]}>
        <coneGeometry args={[0.024, 0.06, 8]} />
        <meshStandardMaterial color={spec.skin} roughness={0.65} />
      </mesh>
      {/* dwarf beard */}
      {spec.beard && (
        <mesh position={[0, 1.22, 0.09]} scale={[1.05, 1.15, 0.75]}>
          <sphereGeometry args={[0.135, 12, 12]} />
          <meshStandardMaterial color={spec.hair} roughness={0.95} />
        </mesh>
      )}
      {/* tiefling horns */}
      {spec.horns && (
        <>
          <mesh position={[-0.11, 1.5, 0]} rotation={[0, 0, 0.35]}>
            <coneGeometry args={[0.03, 0.16, 8]} />
            <meshStandardMaterial color="#2a1f2a" roughness={0.6} />
          </mesh>
          <mesh position={[0.11, 1.5, 0]} rotation={[0, 0, -0.35]}>
            <coneGeometry args={[0.03, 0.16, 8]} />
            <meshStandardMaterial color="#2a1f2a" roughness={0.6} />
          </mesh>
        </>
      )}
      {/* eyes */}
      <mesh position={[-0.065, 1.37, 0.16]}>
        <sphereGeometry args={[0.022, 8, 8]} />
        <meshStandardMaterial color="#1a1410" />
      </mesh>
      <mesh position={[0.065, 1.37, 0.16]}>
        <sphereGeometry args={[0.022, 8, 8]} />
        <meshStandardMaterial color="#1a1410" />
      </mesh>
      {/* pointed ears */}
      {spec.pointedEars && (
        <>
          <mesh position={[-0.19, 1.36, 0]} rotation={[0, 0, 0.5]}>
            <coneGeometry args={[0.035, 0.14, 8]} />
            <meshStandardMaterial color={spec.skin} roughness={0.65} />
          </mesh>
          <mesh position={[0.19, 1.36, 0]} rotation={[0, 0, -0.5]}>
            <coneGeometry args={[0.035, 0.14, 8]} />
            <meshStandardMaterial color={spec.skin} roughness={0.65} />
          </mesh>
        </>
      )}
      {/* wizard hat */}
      {spec.hat && (
        <group position={[0, 1.5, 0]}>
          <mesh>
            <cylinderGeometry args={[0.26, 0.3, 0.03, 20]} />
            <meshStandardMaterial color={spec.cloth} roughness={0.75} />
          </mesh>
          <mesh position={[0, 0.22, 0]} rotation={[0, 0, 0.08]}>
            <coneGeometry args={[0.17, 0.45, 16]} />
            <meshStandardMaterial color={spec.cloth} roughness={0.75} />
          </mesh>
          <mesh position={[0.02, 0.1, 0.14]}>
            <sphereGeometry args={[0.025, 8, 8]} />
            <meshStandardMaterial color={spec.accent} emissive={spec.accent} emissiveIntensity={0.8} />
          </mesh>
        </group>
      )}
      <Gear spec={spec} />
    </group>
  );
}

export default function CharacterModel({ race, cls, className }: { race: string; cls: string; className?: string }) {
  const spec = useMemo(() => figureSpec(race, cls), [race, cls]);
  return (
    <div className={className ?? 'w-full h-64'}>
      <Canvas camera={{ position: [0, 1.3, 3.4], fov: 42 }} dpr={[1, 1.75]} gl={{ antialias: true, alpha: true }}>
        <ambientLight intensity={0.7} />
        <directionalLight position={[3, 5, 4]} intensity={1.4} />
        <directionalLight position={[-4, 2, -3]} intensity={0.4} color="#8fb0ff" />
        {/* pedestal */}
        <mesh position={[0, -0.06, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[1.15, 40]} />
          <meshStandardMaterial color="#241a10" roughness={0.9} />
        </mesh>
        <mesh position={[0, -0.05, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[1.05, 1.15, 40]} />
          <meshStandardMaterial color="#c9a227" emissive="#c9a227" emissiveIntensity={0.25} />
        </mesh>
        <Hero spec={spec} />
        <OrbitControls enablePan={false} minDistance={2} maxDistance={6} maxPolarAngle={Math.PI / 2.05} target={[0, 0.9, 0]} />
      </Canvas>
    </div>
  );
}
