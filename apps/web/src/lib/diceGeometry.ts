/**
 * Procedural die geometry + face metadata for 3D dice.
 *
 * Every supported die (d4/d6/d8/d10/d12/d20) is built from explicit faces so
 * the physics layer can identify which face is physically uppermost when a
 * die settles. Face extraction groups coplanar triangles by normal; labels are placed
 * at each face center, oriented along the face normal.
 *
 * d10 is a pentagonal trapezohedron (the real d10 shape), built from two rings
 * of five vertices plus apexes. d100 is rendered as two d10s (tens + units)
 * with remapped labels - the caller supplies the label set.
 */
import * as THREE from 'three';

export interface DieFace {
  value: number;
  normal: THREE.Vector3;
  center: THREE.Vector3;
  /** In-plane "up" direction: where the label's top edge points when the face is settled. */
  up: THREE.Vector3;
}

export interface DieSpec {
  geometry: THREE.BufferGeometry;
  faces: DieFace[];
}

export interface DieSkin {
  id: string;
  name: string;
  body: string;
  label: string;
  metalness: number;
  roughness: number;
}

export const SKINS: DieSkin[] = [
  { id: 'bone', name: 'Bone', body: '#e8dcc0', label: '#3a2c1a', metalness: 0.05, roughness: 0.55 },
  { id: 'obsidian', name: 'Obsidian', body: '#1c1c22', label: '#d9b45b', metalness: 0.35, roughness: 0.3 },
  { id: 'ember', name: 'Ember', body: '#8a2f1d', label: '#f2d9a0', metalness: 0.15, roughness: 0.5 },
  { id: 'arcane', name: 'Arcane', body: '#2e4a7a', label: '#cfe0ff', metalness: 0.2, roughness: 0.4 },
  { id: 'verdant', name: 'Verdant', body: '#2f5e3a', label: '#e6f2d9', metalness: 0.15, roughness: 0.5 },
];

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** Group the triangles of a (non-indexed) geometry into flat faces by normal. */
function groupFaces(geo: THREE.BufferGeometry, valueOf: (n: THREE.Vector3, i: number) => number): DieFace[] {
  const pos = geo.getAttribute('position');
  const groups = new Map<string, { n: THREE.Vector3; verts: Map<string, THREE.Vector3> }>();
  const a = V(), b = V(), c = V(), ab = V(), ac = V(), n = V();
  const idx = geo.getIndex();
  const triCount = idx ? idx.count : pos.count;
  for (let t = 0; t < triCount; t += 3) {
    const i0 = idx ? idx.getX(t) : t;
    const i1 = idx ? idx.getX(t + 1) : t + 1;
    const i2 = idx ? idx.getX(t + 2) : t + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    n.crossVectors(ab, ac);
    if (n.lengthSq() < 1e-12) continue;
    n.normalize();
    const key = `${n.x.toFixed(2)}|${n.y.toFixed(2)}|${n.z.toFixed(2)}`;
    let g = groups.get(key);
    if (!g) { g = { n: n.clone(), verts: new Map() }; groups.set(key, g); }
    for (const v of [a, b, c]) g.verts.set(`${v.x.toFixed(3)}|${v.y.toFixed(3)}|${v.z.toFixed(3)}`, v.clone());
  }
  const faces: DieFace[] = [];
  let i = 0;
  for (const g of groups.values()) {
    const center = V();
    for (const v of g.verts.values()) center.add(v);
    center.divideScalar(g.verts.size);
    faces.push({ value: valueOf(g.n, i++), normal: g.n.clone(), center, up: V(0, 1, 0) });
  }
  return faces;
}

/**
 * Face "up": the direction the label reads toward. Convention for Platonic
 * dice: numbers point away from the apex opposite the face, so we take the
 * farthest vertex from the face center and project it into the face plane.
 * This makes the settled die look exactly like a real die photo.
 */
function computeUps(faces: DieFace[], vertices: THREE.Vector3[]) {
  for (const f of faces) {
    let far = vertices[0];
    let best = -1;
    for (const v of vertices) {
      const d = v.distanceToSquared(f.center);
      if (d > best) { best = d; far = v; }
    }
    const u = far.clone().sub(f.center);
    u.addScaledVector(f.normal, -u.dot(f.normal));
    if (u.lengthSq() < 1e-8) {
      u.set(0, 1, 0).addScaledVector(f.normal, -f.normal.y);
    }
    f.up.copy(u.normalize());
  }
}

/** d6 labels are axis-aligned on real dice, not pointed at corners. */
function boxUps(faces: DieFace[]) {
  for (const f of faces) {
    if (Math.abs(f.normal.y) > 0.5) f.up.set(0, 0, -1);
    else f.up.set(0, 1, 0);
  }
}

/**
 * Pentagon trapezohedron - the true d10 shape: two rings of five vertices
 * plus top/bottom apexes, ten kite faces. Built explicitly so face normals
 * and centers are exact (no triangle grouping needed).
 */
function buildTrapezohedron(labels: number[]): DieSpec {
  const r = 0.62, a = 0.3, h = 1.0;
  const U: THREE.Vector3[] = [], L: THREE.Vector3[] = [];
  for (let i = 0; i < 5; i++) {
    const ang = (i / 5) * Math.PI * 2;
    U.push(V(r * Math.cos(ang), a, r * Math.sin(ang)));
    const ang2 = ang + Math.PI / 5;
    L.push(V(r * Math.cos(ang2), -a, r * Math.sin(ang2)));
  }
  const T = V(0, h, 0), B = V(0, -h, 0);
  const faces: DieFace[] = [];
  const positions: number[] = [];
  const pushFace = (quad: THREE.Vector3[], value: number) => {
    const center = V();
    for (const q of quad) center.add(q);
    center.divideScalar(quad.length);
    const n = V().subVectors(quad[1], quad[0]).cross(V().subVectors(quad[2], quad[0])).normalize();
    if (n.dot(center) < 0) n.negate();
    faces.push({ value, normal: n, center, up: V(0, 1, 0) });
    positions.push(...quad[0].toArray(), ...quad[1].toArray(), ...quad[2].toArray());
    positions.push(...quad[0].toArray(), ...quad[2].toArray(), ...quad[3].toArray());
  };
  const allVerts = [T, B, ...U, ...L];
  for (let i = 0; i < 5; i++) {
    const j = (i + 1) % 5;
    pushFace([T, U[i], L[i], U[j]], labels[i]);      // upper kites
    pushFace([B, L[i], U[j], L[j]], labels[5 + i]);  // lower kites
  }
  computeUps(faces, allVerts);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return { geometry, faces };
}

/** Standard d6 layout: opposite faces sum to 7. */
function boxValue(n: THREE.Vector3): number {
  if (n.y > 0.5) return 1;
  if (n.y < -0.5) return 6;
  if (n.x > 0.5) return 3;
  if (n.x < -0.5) return 4;
  if (n.z > 0.5) return 2;
  return 5;
}

/** Die types we can render in 3D; anything else stays text-only in the log. */
export const SUPPORTED_SIDES = [4, 6, 8, 10, 12, 20, 100];

/**
 * Build geometry + face metadata for a die type.
 * `labels` overrides the d10 face values - used for d100 percentile pairs
 * (tens: [0,10..90], units: [1..9,0]).
 */
export function buildDieSpec(sides: number, labels?: number[]): DieSpec {
  if (sides === 10) return buildTrapezohedron(labels ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  let geo: THREE.BufferGeometry;
  if (sides === 4) geo = new THREE.TetrahedronGeometry(1.05);
  else if (sides === 6) geo = new THREE.BoxGeometry(1.2, 1.2, 1.2);
  else if (sides === 8) geo = new THREE.OctahedronGeometry(1.05);
  else if (sides === 12) geo = new THREE.DodecahedronGeometry(1.05);
  else geo = new THREE.IcosahedronGeometry(1.05); // d20 and fallback
  const faces = groupFaces(geo, sides === 6 ? boxValue : (_, i) => i + 1);
  if (sides === 6) boxUps(faces);
  else {
    const pos = geo.getAttribute('position');
    const verts: THREE.Vector3[] = [];
    for (let i = 0; i < pos.count; i++) {
      verts.push(V(pos.getX(i), pos.getY(i), pos.getZ(i)));
    }
    computeUps(faces, verts);
  }
  return { geometry: geo, faces };
}

/** Label texture cache: one canvas per (value, color) pair. */
const texCache = new Map<string, THREE.CanvasTexture>();
export function makeLabelTexture(value: number, color: string): THREE.CanvasTexture {
  const key = `${value}|${color}`;
  const hit = texCache.get(key);
  if (hit) return hit;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const ctx = cv.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);
  const text = String(value);
  ctx.font = `bold ${text.length >= 3 ? 44 : text.length === 2 ? 62 : 84}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 6;
  ctx.fillStyle = color;
  ctx.fillText(text, 64, 70);
  const tex = new THREE.CanvasTexture(cv);
  tex.anisotropy = 4;
  texCache.set(key, tex);
  return tex;
}
