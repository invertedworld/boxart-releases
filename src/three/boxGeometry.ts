import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three/webgpu';
import type { BoxSpec, FaceId } from '../types';
import { BLEED, netLayout } from '../net';

interface FaceFrame {
  id: FaceId;
  n: Vector3;
  u: Vector3;
  v: Vector3;
  su: 'width' | 'depth';
  sv: 'height' | 'depth';
}

// u and v are the face's right and up directions as seen from outside; u × v = n.
const FACES: FaceFrame[] = [
  { id: 'front', n: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), su: 'width', sv: 'height' },
  { id: 'back', n: new Vector3(0, 0, -1), u: new Vector3(-1, 0, 0), v: new Vector3(0, 1, 0), su: 'width', sv: 'height' },
  { id: 'right', n: new Vector3(1, 0, 0), u: new Vector3(0, 0, -1), v: new Vector3(0, 1, 0), su: 'depth', sv: 'height' },
  { id: 'left', n: new Vector3(-1, 0, 0), u: new Vector3(0, 0, 1), v: new Vector3(0, 1, 0), su: 'depth', sv: 'height' },
  { id: 'top', n: new Vector3(0, 1, 0), u: new Vector3(1, 0, 0), v: new Vector3(0, 0, -1), su: 'width', sv: 'depth' },
  { id: 'bottom', n: new Vector3(0, -1, 0), u: new Vector3(-1, 0, 0), v: new Vector3(0, 0, -1), su: 'width', sv: 'depth' },
];

/** Grid coordinates in 0..1 with extra rows packed into the rounded margins. */
function stations(lengthMm: number, bevelMm: number, steps: number): number[] {
  const r = Math.min(bevelMm, lengthMm / 2 - 0.01) / lengthMm;
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) out.push((r * i) / steps);
  // interior rows carry the gentle bowing of the face
  for (let i = 1; i < 20; i++) out.push(r + ((1 - 2 * r) * i) / 20);
  for (let i = steps; i >= 0; i--) out.push(1 - (r * i) / steps);
  return out;
}

/**
 * A closed box with rounded edges, in metres, centred on the origin. Each face's grid wraps half
 * of each adjoining rounded edge, and its UVs address that face's panel in the net texture, so
 * artwork continues smoothly over the edges.
 */
export function createBoxGeometry(box: BoxSpec): BufferGeometry {
  const layout = netLayout(box);
  const texW = layout.width + BLEED * 2;
  const texH = layout.height + BLEED * 2;
  const bevel = Math.max(0.02, box.bevel);
  const half = new Vector3(box.width / 2, box.height / 2, box.depth / 2).multiplyScalar(0.001);
  const r = Math.min(bevel, box.width / 2 - 0.05, box.height / 2 - 0.05, box.depth / 2 - 0.05) * 0.001;
  const inner = half.clone().subScalar(r);

  const pos: number[] = [];
  const nor: number[] = [];
  const uvs: number[] = [];
  const tan: number[] = [];
  const idx: number[] = [];
  const p = new Vector3();
  const c = new Vector3();
  const d = new Vector3();
  const t = new Vector3();

  for (const f of FACES) {
    const lu = box[f.su];
    const lv = box[f.sv];
    const panel = layout.panels[f.id];
    const us = stations(lu, bevel, 6);
    const vs = stations(lv, bevel, 6);
    const base = pos.length / 3;
    for (const sv of vs) {
      for (const su of us) {
        p.copy(f.n)
          .multiply(half)
          .addScaledVector(f.u, (su - 0.5) * lu * 0.001)
          .addScaledVector(f.v, (sv - 0.5) * lv * 0.001);
        c.set(
          Math.max(-inner.x, Math.min(inner.x, p.x)),
          Math.max(-inner.y, Math.min(inner.y, p.y)),
          Math.max(-inner.z, Math.min(inner.z, p.z)),
        );
        d.subVectors(p, c);
        if (d.lengthSq() < 1e-14) d.copy(f.n);
        d.normalize();
        p.copy(c).addScaledVector(d, r);
        // Bow the flat part of the face outward; zero at the folds, greatest at the centre.
        const ru = Math.min(bevel, lu / 2 - 0.01) / lu;
        const rv = Math.min(bevel, lv / 2 - 0.01) / lv;
        const a = (su - ru) / (1 - 2 * ru);
        const b = (sv - rv) / (1 - 2 * rv);
        if (box.bulge > 0 && a > 0 && a < 1 && b > 0 && b < 1) {
          const sa = Math.sin(Math.PI * a);
          const sb = Math.sin(Math.PI * b);
          p.addScaledVector(f.n, (box.bulge / 1000) * sa * sb);
          const slopeU = (box.bulge * Math.PI * Math.cos(Math.PI * a) * sb) / (lu * (1 - 2 * ru));
          const slopeV = (box.bulge * Math.PI * sa * Math.cos(Math.PI * b)) / (lv * (1 - 2 * rv));
          d.copy(f.n).addScaledVector(f.u, -slopeU).addScaledVector(f.v, -slopeV).normalize();
        }
        pos.push(p.x, p.y, p.z);
        nor.push(d.x, d.y, d.z);
        t.copy(f.u).addScaledVector(d, -f.u.dot(d)).normalize();
        // Texture v runs down the image (no flipY), opposite to the face's up direction.
        tan.push(t.x, t.y, t.z, -1);
        const U = (BLEED + panel.x + su * panel.w) / texW;
        const V = (BLEED + panel.y + (1 - sv) * panel.h) / texH;
        uvs.push(U, V);
      }
    }
    const cols = us.length;
    for (let j = 0; j < vs.length - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = base + j * cols + i;
        const b = a + 1;
        const cc = a + cols + 1;
        const dd = a + cols;
        idx.push(a, b, cc, a, cc, dd);
      }
    }
  }

  const g = new BufferGeometry();
  g.setIndex(idx);
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  g.setAttribute('tangent', new Float32BufferAttribute(tan, 4));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
