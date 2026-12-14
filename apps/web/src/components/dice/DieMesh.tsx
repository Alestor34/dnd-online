/**
 * One physics die on the tray.
 *
 * The body is a convex-hull rigid body wearing the die mesh; every face gets
 * a label decal from the cached canvas texture. Once the body stops moving
 * (or after a 7s failsafe, e.g. wedged against a wall) it is rotated so the
 * face carrying the server's authoritative value points at the ceiling, then
 * put to sleep - what the player sees is exactly what the server rolled.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { ConvexHullCollider, RigidBody, type RapierRigidBody } from '@react-three/rapier';
import * as THREE from 'three';
import { buildDieSpec, makeLabelTexture, type DieSkin } from '../../lib/diceGeometry';

const UP = new THREE.Vector3(0, 1, 0);
const ALIGN_MS = 380;     // duration of the settle->reveal rotation
const SETTLE_FRAMES = 24; // consecutive slow frames before we call it settled
const FAILSAFE_MS = 7000; // wedged? align anyway

export interface DieMeshProps {
  sides: number;
  labels?: number[];
  target: number;
  origin: [number, number, number];
  skin: DieSkin;
  onSettled?: () => void;
}

export default function DieMesh({ sides, labels, target, origin, skin, onSettled }: DieMeshProps) {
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
    phase: 'toss' as 'toss' | 'align' | 'done',
    still: 0,
    born: performance.now(),
    alignStart: 0,
    fromQ: new THREE.Quaternion(),
    toQ: new THREE.Quaternion(),
    pos: new THREE.Vector3(),
  });
  const tmp = useRef({
    n: new THREE.Vector3(),
    axis: new THREE.Vector3(),
    q: new THREE.Quaternion(),
    r: new THREE.Quaternion(),
    flip: new THREE.Vector3(1, 0, 0),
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

      // Compute the rotation that puts the target face toward +Y.
      const face = spec.faces.find((f) => f.value === target) ?? spec.faces[0];
      const rot = rb.rotation();
      t.q.set(rot.x, rot.y, rot.z, rot.w);
      t.n.copy(face.normal).applyQuaternion(t.q); // world normal of the target face
      t.axis.crossVectors(t.n, UP);
      const dot = THREE.MathUtils.clamp(t.n.dot(UP), -1, 1);
      if (t.axis.lengthSq() < 1e-10) {
        if (dot < 0) t.r.setFromAxisAngle(t.flip, Math.PI); // facing straight down: flip
        else t.r.identity();                                // already face-up
      } else {
        t.r.setFromAxisAngle(t.axis.normalize(), Math.acos(dot));
      }
      t.q.premultiply(t.r); // world-space correction applied on top of current orientation
      s.fromQ.set(rot.x, rot.y, rot.z, rot.w);
      s.toQ.copy(t.q);
      const tr = rb.translation();
      s.pos.set(tr.x, tr.y, tr.z);
      s.alignStart = performance.now();
      s.phase = 'align';
      rb.setLinvel({ x: 0, y: 0, z: 0 }, false);
      rb.setAngvel({ x: 0, y: 0, z: 0 }, false);
      return;
    }

    // align: ease into the authoritative pose, planted in place
    const k = Math.min(1, (performance.now() - s.alignStart) / ALIGN_MS);
    const e = 1 - Math.pow(1 - k, 3); // easeOutCubic
    t.q.slerpQuaternions(s.fromQ, s.toQ, e);
    rb.setTranslation(s.pos, false);
    rb.setRotation(t.q, false);
    if (k >= 1) {
      s.phase = 'done';
      rb.sleep();
      onSettled?.();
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
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), f.normal);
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
