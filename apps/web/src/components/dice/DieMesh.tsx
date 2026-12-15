/**
 * One physics die on the tray.
 *
 * The body is a convex-hull rigid body wearing the die mesh; every face gets
 * a label decal from the cached canvas texture. Once the body stops moving
 * (or after a 7s failsafe, e.g. wedged against a wall) it tips over to rest
 * flat with the server's authoritative value facing the sky - the physically
 * valid pose a real die lands in. The correction is the smallest possible
 * one (minimal twist + yaw chosen so the label reads toward the camera),
 * played as a short hop-and-flick so it never looks like mid-air spinning.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { ConvexHullCollider, RigidBody, type RapierRigidBody } from '@react-three/rapier';
import * as THREE from 'three';
import { buildDieSpec, makeLabelTexture, type DieSkin } from '../../lib/diceGeometry';

const UP = new THREE.Vector3(0, 1, 0);
/** Where the settled label's top edge should point: away from the camera (camera sits at +z), like a book on a table. */
const LABEL_AWAY = new THREE.Vector3(0, 0, -1);
const ALIGN_MS = 520;     // duration of the settle->rest flick
const SETTLE_FRAMES = 24; // consecutive slow frames before we call it settled
const FAILSAFE_MS = 7000; // wedged? align anyway

export interface DieMeshProps {
  sides: number;
  labels?: number[];
  target: number;
  origin: [number, number, number];
  skin: DieSkin;
  onSettled?: (value: number) => void;
}

export default function DieMesh({ sides, labels, origin, skin, onSettled }: DieMeshProps) {
  const body = useRef<RapierRigidBody>(null);
  const spec = useMemo(() => buildDieSpec(sides, labels), [sides, labels]);

  // Deduped vertices for the convex-hull collider.
  const hull = useMemo(() => {
    const pos = spec.geometry.getAttribute('position');
    const seen = new Set<string>();
    const pts: number[] = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const k = `${x.toFixed(4)}|${y.toFixed(4)}|${z.toFixed(4)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      pts.push(x, y, z);
    }
    return pts;
  }, [spec]);

  // Toss: random spin + a drift toward the middle of the table.
  const spawn = useMemo(() => {
    const rot = new THREE.Euler(
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
    );
    return {
      rotation: rot,
      linearVelocity: [
        -origin[0] * 0.55 + (Math.random() - 0.5),
        -0.5,
        -origin[2] * 0.55 + (Math.random() - 0.5),
      ] as [number, number, number],
      angularVelocity: [
        (Math.random() - 0.5) * 16,
        (Math.random() - 0.5) * 16,
        (Math.random() - 0.5) * 16,
      ] as [number, number, number],
    };
  }, [origin]);

  const st = useRef({
    phase: 'toss' as 'toss' | 'done',
    still: 0,
    born: performance.now(),
    alignStart: 0,
    fromQ: new THREE.Quaternion(),
    toQ: new THREE.Quaternion(),
    fromPos: new THREE.Vector3(),
    pos: new THREE.Vector3(),
    hop: 0,
  });
  const tmp = useRef({
    x: new THREE.Vector3(),
    x2: new THREE.Vector3(),
    q1: new THREE.Quaternion(),
    qYaw: new THREE.Quaternion(),
    q: new THREE.Quaternion(),
  });

  useFrame(() => {
    const rb = body.current;
    if (!rb) return;
    const s = st.current;
    if (s.phase === 'done') return;
    const t = tmp.current;

    if (s.phase === 'toss') {
      const lv = rb.linvel();
      const av = rb.angvel();
      const slow = Math.hypot(lv.x, lv.y, lv.z) < 0.14 && Math.hypot(av.x, av.y, av.z) < 0.2;
      s.still = slow ? s.still + 1 : 0;
      if (s.still < SETTLE_FRAMES && performance.now() - s.born < FAILSAFE_MS) return;

      // Read the face that actually landed uppermost from the final body
      // rotation. The simulation itself determines the number shown.
      const rot = rb.rotation();
      t.q.set(rot.x, rot.y, rot.z, rot.w);
      let top = spec.faces[0];
      let highest = -Infinity;
      for (const face of spec.faces) {
        const dot = t.up.copy(face.normal).applyQuaternion(t.q).dot(UP);
        if (dot > highest) { highest = dot; top = face; }
      }
      s.phase = 'done';
      rb.setLinvel({ x: 0, y: 0, z: 0 }, false);
      rb.setAngvel({ x: 0, y: 0, z: 0 }, false);
      rb.sleep();
      onSettled?.(top.value);
    }
  });

  return (
    <RigidBody
      ref={body}
      colliders={false}
      position={origin}
      rotation={spawn.rotation}
      linearVelocity={spawn.linearVelocity}
      angularVelocity={spawn.angularVelocity}
      friction={0.9}
      restitution={0.22}
      linearDamping={0.12}
      angularDamping={0.45}
      ccd
    >
      <ConvexHullCollider args={[hull]} />
      <mesh castShadow receiveShadow geometry={spec.geometry}>
        <meshStandardMaterial color={skin.body} metalness={skin.metalness} roughness={skin.roughness} />
      </mesh>
      {spec.faces.map((f, i) => {
        // Orient the label so its top edge follows the face's up direction.
        const m = new THREE.Matrix4().makeBasis(
          new THREE.Vector3().crossVectors(f.up, f.normal), f.up, f.normal,
        );
        const q = new THREE.Quaternion().setFromRotationMatrix(m);
        const p = f.center.clone().addScaledVector(f.normal, 0.02);
        return (
          <mesh key={i} position={p} quaternion={q}>
            <planeGeometry args={[0.6, 0.6]} />
            <meshBasicMaterial map={makeLabelTexture(f.value, skin.label)} transparent depthWrite={false} toneMapped={false} />
          </mesh>
        );
      })}
    </RigidBody>
  );
}
