/**
 * Physics tray: the 3D table every campaign member sees rolls land on.
 * Fixed floor + four walls keep dice on the felt; each roll spawns dynamic
 * RigidBodies (DieMesh) with randomized throw velocity.
 */
import { Canvas } from '@react-three/fiber';
import { Physics, RigidBody, CuboidCollider } from '@react-three/rapier';
import DieMesh from './DieMesh';
import type { DieSkin } from '../../lib/diceGeometry';

export interface TrayDie {
  key: string;
  sides: number;
  labels?: number[];
  target: number;   // authoritative value the die must show when settled
  origin: [number, number, number];
}

export default function DiceTray({ dice, skin, onSettled }: { dice: TrayDie[]; skin: DieSkin; onSettled?: (key: string, value: number) => void }) {
  return (
    <Canvas
      shadows
      dpr={[1, 1.75]}
      camera={{ position: [0, 7.5, 7.5], fov: 38 }}
      onCreated={({ camera }) => camera.lookAt(0, 0, 0)}
    >
      <color attach="background" args={['#120d14']} />
      <fog attach="fog" args={['#120d14', 15, 28]} />
      <ambientLight intensity={0.45} />
      <directionalLight
        position={[5, 9, 4]}
        intensity={1.4}
        castShadow
        shadow-mapSize={[1024, 1024]}
      />
      {/* warm candlelight over the table */}
      <pointLight position={[0, 4.5, 0]} intensity={26} color="#e8a24a" distance={14} decay={2} />

      <Physics gravity={[0, -20, 0]}>
        <RigidBody type="fixed" colliders={false}>
          {/* wooden table body (visual + floor collider) */}
          <mesh receiveShadow position={[0, -0.3, 0]}>
            <boxGeometry args={[11, 0.6, 8]} />
            <meshStandardMaterial color="#3a2417" roughness={0.9} />
          </mesh>
          {/* green felt top */}
          <mesh receiveShadow position={[0, 0.005, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[10.6, 7.6]} />
            <meshStandardMaterial color="#1e3a24" roughness={1} />
          </mesh>
          <CuboidCollider args={[5.5, 0.3, 4]} position={[0, -0.3, 0]} />
          {/* invisible walls so dice never leave the table */}
          <CuboidCollider args={[5.5, 1.4, 0.2]} position={[0, 0.8, -4]} />
          <CuboidCollider args={[5.5, 1.4, 0.2]} position={[0, 0.8, 4]} />
          <CuboidCollider args={[0.2, 1.4, 4]} position={[-5.5, 0.8, 0]} />
          <CuboidCollider args={[0.2, 1.4, 4]} position={[5.5, 0.8, 0]} />
        </RigidBody>

        {dice.map((d) => (
          <DieMesh
            key={d.key}
            sides={d.sides}
            labels={d.labels}
            target={d.target}
            origin={d.origin}
            skin={skin}
            onSettled={(value) => onSettled?.(d.key, value)}
          />
        ))}
      </Physics>
    </Canvas>
  );
}
