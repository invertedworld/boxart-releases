import type { Layer, Rect } from '../types';
import { faceAt, type NetLayout } from '../net';
import { layerAabb, unionRect } from './draw';

export type AlignOp = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';
export type DistributeOp = 'hcenters' | 'vcenters' | 'hspace' | 'vspace';
export type AlignTo = 'selection' | 'face' | 'net';

/** The rectangle that alignment refers to. */
export function alignReference(layers: Layer[], to: AlignTo, layout: NetLayout): Rect | null {
  const boxes = layers.map(layerAabb);
  const sel = unionRect(boxes);
  if (!sel) return null;
  if (to === 'net') return { x: 0, y: 0, w: layout.width, h: layout.height };
  if (to === 'face') {
    const first = layers[0];
    const face = first.clip ?? faceAt(layout, sel.x + sel.w / 2, sel.y + sel.h / 2) ?? faceAt(layout, first.x, first.y);
    return face ? layout.panels[face] : sel;
  }
  // A single object aligned to "selection" has nothing to align against; use its face.
  if (layers.length === 1) {
    const face = layers[0].clip ?? faceAt(layout, layers[0].x, layers[0].y);
    return face ? layout.panels[face] : sel;
  }
  return sel;
}

/** Returns the translation for each layer id. */
export function align(layers: Layer[], op: AlignOp, ref: Rect): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  for (const l of layers) {
    const b = layerAabb(l);
    let dx = 0;
    let dy = 0;
    if (op === 'left') dx = ref.x - b.x;
    if (op === 'hcenter') dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
    if (op === 'right') dx = ref.x + ref.w - (b.x + b.w);
    if (op === 'top') dy = ref.y - b.y;
    if (op === 'vcenter') dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
    if (op === 'bottom') dy = ref.y + ref.h - (b.y + b.h);
    out.set(l.id, [dx, dy]);
  }
  return out;
}

/**
 * Spreads three or more layers evenly between the outermost two, either by centre or by equal
 * gaps between neighbouring edges. With `ref` given (face or net), the spread spans that area.
 */
export function distribute(layers: Layer[], op: DistributeOp, ref?: Rect): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const horizontal = op === 'hcenters' || op === 'hspace';
  const items = layers.map((l) => ({ l, b: layerAabb(l) }));
  if (items.length < (ref ? 2 : 3)) return out;
  const start = (b: Rect) => (horizontal ? b.x : b.y);
  const size = (b: Rect) => (horizontal ? b.w : b.h);
  const centre = (b: Rect) => start(b) + size(b) / 2;
  items.sort((a, b) => centre(a.b) - centre(b.b));
  const n = items.length;
  const set = (l: Layer, delta: number) => out.set(l.id, horizontal ? [delta, 0] : [0, delta]);

  if (op === 'hcenters' || op === 'vcenters') {
    let c0 = centre(items[0].b);
    let c1 = centre(items[n - 1].b);
    if (ref) {
      const r0 = horizontal ? ref.x : ref.y;
      const r1 = r0 + (horizontal ? ref.w : ref.h);
      c0 = r0 + size(items[0].b) / 2;
      c1 = r1 - size(items[n - 1].b) / 2;
    }
    items.forEach((it, i) => set(it.l, c0 + ((c1 - c0) * i) / (n - 1) - centre(it.b)));
  } else {
    let lo = start(items[0].b);
    let hi = start(items[n - 1].b) + size(items[n - 1].b);
    if (ref) {
      lo = horizontal ? ref.x : ref.y;
      hi = lo + (horizontal ? ref.w : ref.h);
    }
    const total = items.reduce((s, it) => s + size(it.b), 0);
    const gap = (hi - lo - total) / (n - 1);
    let cursor = lo;
    for (const it of items) {
      set(it.l, cursor - start(it.b));
      cursor += size(it.b) + gap;
    }
  }
  return out;
}
