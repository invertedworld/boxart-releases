import type { FaceId, Layer, Rect } from './types';
import { FACE_IDS } from './types';
import { reorderLayers, useStore, type ZOp } from './store';
import { faceAt, netLayout } from './net';
import { align, alignReference, distribute, type AlignOp, type DistributeOp } from './editor/align';
import { layerAabb, layerSize } from './editor/draw';
import { getImage } from './editor/draw';
import { newShape, newText } from './defaults';
import { uid } from './lib/util';

const st = () => useStore.getState();

function selected(): Layer[] {
  const { project, selection } = st();
  return project.layers.filter((l) => selection.includes(l.id));
}

export function deleteSelection() {
  const ids = new Set(st().selection);
  if (!ids.size) return;
  st().edit((p) => {
    p.layers = p.layers.filter((l) => !ids.has(l.id) || l.locked);
  });
  st().select([]);
}

function cloneLayers(layers: Layer[], offset: number): Layer[] {
  return layers.map((l) => ({ ...structuredClone(l), id: uid('l'), x: l.x + offset, y: l.y + offset }));
}

export function duplicateSelection() {
  const sel = selected();
  if (!sel.length) return;
  const copies = cloneLayers(sel, 3);
  st().edit((p) => {
    const top = Math.max(...sel.map((l) => p.layers.findIndex((x) => x.id === l.id)));
    p.layers.splice(top + 1, 0, ...copies);
  });
  st().select(copies.map((c) => c.id));
}

let clipboard: Layer[] = [];
let pasteCount = 0;
export function copySelection() {
  clipboard = structuredClone(selected());
  pasteCount = 0;
}
export function cutSelection() {
  copySelection();
  deleteSelection();
}
export function paste() {
  if (!clipboard.length) return;
  pasteCount++;
  const copies = cloneLayers(clipboard, 3 * pasteCount);
  st().edit((p) => {
    p.layers.push(...copies);
  });
  st().select(copies.map((c) => c.id));
}

export function selectAll() {
  st().select(st().project.layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
}

export function nudge(dx: number, dy: number) {
  const ids = new Set(st().selection);
  if (!ids.size) return;
  st().edit(
    (p) => {
      for (const l of p.layers) if (ids.has(l.id) && !l.locked) {
        l.x += dx;
        l.y += dy;
      }
    },
    { key: 'nudge' },
  );
}

export function zOrder(op: ZOp) {
  const ids = st().selection;
  if (!ids.length) return;
  st().edit((p) => {
    p.layers = reorderLayers(p.layers as Layer[], ids, op) as typeof p.layers;
  });
}

/** Moves one layer to a new index in the bottom-to-top list (used by drag reordering). */
export function moveLayerTo(id: string, index: number) {
  st().edit((p) => {
    const from = p.layers.findIndex((l) => l.id === id);
    if (from < 0) return;
    const [l] = p.layers.splice(from, 1);
    p.layers.splice(Math.max(0, Math.min(p.layers.length, index > from ? index - 1 : index)), 0, l);
  });
}

function applyDeltas(deltas: Map<string, [number, number]>) {
  st().edit((p) => {
    for (const l of p.layers) {
      const d = deltas.get(l.id);
      if (d && !l.locked) {
        l.x += d[0];
        l.y += d[1];
      }
    }
  });
}

export function alignSelection(op: AlignOp) {
  const sel = selected().filter((l) => !l.locked);
  if (!sel.length) return;
  const ref = alignReference(sel, st().ui.alignTo, netLayout(st().project.box));
  if (ref) applyDeltas(align(sel, op, ref));
}

export function distributeSelection(op: DistributeOp) {
  const sel = selected().filter((l) => !l.locked);
  const to = st().ui.alignTo;
  const ref = to === 'selection' ? undefined : alignReference(sel, to, netLayout(st().project.box)) ?? undefined;
  applyDeltas(distribute(sel, op, ref));
}

/**
 * Changes one of the box dimensions. Each object moves with the face it sits on, so artwork keeps
 * its place on that face. On each axis, an object centred on the face, centred on one of its edges
 * or aligned to one of its edges follows that line as the face changes size; any other object keeps
 * its distance from the face's top-left corner. Guides on a face's centre line or edge follow it too.
 */
export function setBoxDimension(key: 'width' | 'height' | 'depth', v: number) {
  const before = netLayout(st().project.box);
  st().edit(
    (p) => {
      p.box[key] = v;
      const after = netLayout(p.box);
      const eps = 1e-3;
      // Centre, start and end of a rectangle along one axis.
      const lines = (r: Rect, axis: 'x' | 'y') => (axis === 'x' ? [r.x + r.w / 2, r.x, r.x + r.w] : [r.y + r.h / 2, r.y, r.y + r.h]);
      const on = (pos: number, lns: number[]) => lns.findIndex((c) => Math.abs(pos - c) < eps);
      // The face an object belongs to: its clip face, else the face under its centre, else the nearest.
      const faceOf = (l: Layer, b: Rect): FaceId => {
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        const hit = l.clip ?? faceAt(before, cx, cy);
        if (hit) return hit;
        const dist = (r: Rect) => Math.hypot(Math.max(r.x - cx, 0, cx - r.x - r.w), Math.max(r.y - cy, 0, cy - r.y - r.h));
        return FACE_IDS.reduce((a, id) => (dist(before.panels[id]) < dist(before.panels[a]) ? id : a));
      };
      const follow = (b: Rect, id: FaceId, axis: 'x' | 'y') => {
        const fa = lines(before.panels[id], axis);
        const fb = lines(after.panels[id], axis);
        const [c, lo, hi] = lines(b, axis);
        const i = [on(c, fa), on(lo, fa) === 1 ? 1 : -1, on(hi, fa) === 2 ? 2 : -1].find((x) => x >= 0) ?? 1;
        return fb[i] - fa[i];
      };
      for (const l of p.layers) {
        const b = layerAabb(l);
        const id = faceOf(l, b);
        l.x += follow(b, id, 'x');
        l.y += follow(b, id, 'y');
      }
      for (const g of p.guides) {
        for (const id of FACE_IDS) {
          const i = on(g.pos, lines(before.panels[id], g.axis));
          if (i < 0) continue;
          g.pos += lines(after.panels[id], g.axis)[i] - lines(before.panels[id], g.axis)[i];
          break;
        }
      }
    },
    { key: `box:${key}` },
  );
}

/** The face that new objects should go on: the selection's face, else the front. */
function targetFace(): FaceId {
  const L = netLayout(st().project.box);
  const sel = selected()[0];
  return (sel && (sel.clip ?? faceAt(L, sel.x, sel.y))) || 'front';
}

export function addText() {
  const L = netLayout(st().project.box);
  const r = L.panels[targetFace()];
  const l = newText(r.x + r.w / 2, r.y + r.h / 2, { size: Math.max(8, Math.round(r.w / 8)) });
  st().edit((p) => {
    p.layers.push(l);
  });
  st().select([l.id]);
  st().setUi({ tab: 'layers' });
}

export function addShape(type: 'rect' | 'ellipse') {
  const L = netLayout(st().project.box);
  const r = L.panels[targetFace()];
  const s = Math.min(r.w, r.h) * 0.4;
  const l = newShape(type, r.x + r.w / 2, r.y + r.h / 2, { w: s, h: s });
  st().edit((p) => {
    p.layers.push(l);
  });
  st().select([l.id]);
}

/**
 * Sizes the selected layer to its face. `cover` fills the face completely (cropping by the face
 * clip), `contain` fits inside it, `stretch` matches it exactly.
 */
export function fitToFace(mode: 'cover' | 'contain' | 'stretch') {
  const sel = selected();
  if (sel.length !== 1) return;
  const l = sel[0];
  const L = netLayout(st().project.box);
  const face = l.clip ?? faceAt(L, l.x, l.y) ?? 'front';
  const r = L.panels[face];
  st().edit((p) => {
    const t = p.layers.find((x) => x.id === l.id);
    if (!t) return;
    t.x = r.x + r.w / 2;
    t.y = r.y + r.h / 2;
    t.rotation = 0;
    if (t.type === 'text') return;
    let aspect = t.w / t.h;
    if (t.type === 'image') {
      const img = getImage(st().assets[t.asset]);
      if (img) aspect = img.naturalWidth / img.naturalHeight;
    }
    if (mode === 'stretch') {
      t.w = r.w;
      t.h = r.h;
    } else {
      const wide = aspect > r.w / r.h;
      const useWidth = mode === 'cover' ? !wide : wide;
      t.w = useWidth ? r.w : r.h * aspect;
      t.h = useWidth ? r.w / aspect : r.h;
    }
    if (mode === 'cover') t.clip = face;
  });
}

/** Restores an image layer to its file's proportions, keeping its width. */
export function resetAspect() {
  const l = selected()[0];
  if (!l || l.type !== 'image') return;
  const img = getImage(st().assets[l.asset]);
  if (!img) return;
  st().edit((p) => {
    const t = p.layers.find((x) => x.id === l.id);
    if (t && t.type === 'image') t.h = (t.w * img.naturalHeight) / img.naturalWidth;
  });
}

export function selectionBounds() {
  const sel = selected();
  if (!sel.length) return null;
  const rects = sel.map(layerAabb);
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  return { x: x0, y: y0, w: Math.max(...rects.map((r) => r.x + r.w)) - x0, h: Math.max(...rects.map((r) => r.y + r.h)) - y0 };
}

export { layerSize };
