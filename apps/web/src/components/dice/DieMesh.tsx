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

      // Settle pose: the authoritative face flat against the sky, exactly
      // how a real die comes to rest. First the minimal-twist rotation that
      // puts that face on top, then, among all yaws that keep it on top, the
      // one that turns the label toward the camera. This is the smallest
      // physically valid correction from wherever the die actually stopped.
      const rot = rb.rotation();
      const face = spec.faces.find((f) => f.value === target) ?? spec.faces[0];
      t.q1.setFromUnitVectors(face.normal, UP);
      t.x.copy(face.up).applyQuaternion(t.q1); // label's up after that flip
      t.x.y = 0;
      if (t.x.lengthSq() < 1e-8) t.x.copy(LABEL_AWAY);
      t.x.normalize();
      const theta = Math.atan2(t.x2.crossVectors(t.x, LABEL_AWAY).y, t.x.dot(LABEL_AWAY));
      t.qYaw.setFromAxisAngle(UP, theta);
      s.fromQ.set(rot.x, rot.y, rot.z, rot.w);
      s.toQ.copy(t.qYaw).multiply(t.q1);
      const tr = rb.translation();
      s.fromPos.set(tr.x, tr.y, tr.z);
      // Rest the actual target face on the felt. Keeping the old center height
      // made different faces float or sink because each face has a different
      // distance from the die's center of mass.
      const supportHeight = face.center.dot(face.normal);
      s.pos.set(tr.x, Math.max(0.02, supportHeight + 0.02), tr.z);
      // A restrained hop accompanies both the rotation and vertical correction.
      s.hop = Math.min(0.28, Math.max(0.06, s.fromQ.angleTo(s.toQ) * 0.08));
      s.alignStart = performance.now();
      s.phase = 'align';
      rb.setLinvel({ x: 0, y: 0, z: 0 }, false);
      rb.setAngvel({ x: 0, y: 0, z: 0 }, false);
      return;
    }

    // align: a short flick - the die hops slightly, tips over and lands flat
    // on its authoritative face. No mid-air gyroscope spinning.
    const k = Math.min(1, (performance.now() - s.alignStart) / ALIGN_MS);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; // easeInOutCubic
    t.q.slerpQuaternions(s.fromQ, s.toQ, e);
    t.x.lerpVectors(s.fromPos, s.pos, e);
    t.x.y += s.hop * Math.sin(Math.PI * k);
    rb.setTranslation(t.x, false);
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
