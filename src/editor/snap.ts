import type { Guide, Layer, Rect } from '../types';
import { FACE_IDS } from '../types';
import type { NetLayout } from '../net';
import { BLEED } from '../net';
import { layerAabb } from './draw';

export interface SnapLine {
  axis: 'x' | 'y';
  pos: number;
  /** Extent of the line along the other axis, for drawing. */
  from: number;
  to: number;
  kind: 'guide' | 'face' | 'layer' | 'net';
  /** True when the line is the centre of a face or object rather than an edge. */
  centre?: boolean;
}

interface Target {
  pos: number;
  from: number;
  to: number;
  kind: SnapLine['kind'];
  centre?: boolean;
}

export interface SnapTargets {
  x: Target[];
  y: Target[];
}

/** Collects every line that a moving object's edges or centre may snap to. */
export function collectTargets(layout: NetLayout, guides: Guide[], others: Layer[], showGuides: boolean): SnapTargets {
  const x: Target[] = [];
  const y: Target[] = [];
  for (const id of FACE_IDS) {
    const r = layout.panels[id];
    [r.x, r.x + r.w / 2, r.x + r.w].forEach((px, i) => x.push({ pos: px, from: r.y, to: r.y + r.h, kind: 'face', centre: i === 1 }));
    [r.y, r.y + r.h / 2, r.y + r.h].forEach((py, i) => y.push({ pos: py, from: r.x, to: r.x + r.w, kind: 'face', centre: i === 1 }));
  }
  x.push({ pos: -BLEED, from: -BLEED, to: layout.height + BLEED, kind: 'net' });
  x.push({ pos: layout.width + BLEED, from: -BLEED, to: layout.height + BLEED, kind: 'net' });
  y.push({ pos: -BLEED, from: -BLEED, to: layout.width + BLEED, kind: 'net' });
  y.push({ pos: layout.height + BLEED, from: -BLEED, to: layout.width + BLEED, kind: 'net' });
  if (showGuides) {
    for (const g of guides) {
      if (g.axis === 'x') x.push({ pos: g.pos, from: -1e5, to: 1e5, kind: 'guide' });
      else y.push({ pos: g.pos, from: -1e5, to: 1e5, kind: 'guide' });
    }
  }
  for (const l of others) {
    if (!l.visible) continue;
    const b = layerAabb(l);
    [b.x, b.x + b.w / 2, b.x + b.w].forEach((px, i) => x.push({ pos: px, from: b.y, to: b.y + b.h, kind: 'layer', centre: i === 1 }));
    [b.y, b.y + b.h / 2, b.y + b.h].forEach((py, i) => y.push({ pos: py, from: b.x, to: b.x + b.w, kind: 'layer', centre: i === 1 }));
  }
  return { x, y };
}

const PRIORITY: Record<SnapLine['kind'], number> = { guide: 0, face: 1, layer: 2, net: 3 };

function best(candidates: number[], targets: Target[], threshold: number) {
  let bestD = threshold;
  let bestDelta: number | null = null;
  let bestPri = 9;
  for (const c of candidates) {
    for (const t of targets) {
      const d = Math.abs(t.pos - c);
      const pri = PRIORITY[t.kind];
      if (d < bestD - 1e-9 || (Math.abs(d - bestD) < 1e-9 && pri < bestPri)) {
        bestD = d;
        bestDelta = t.pos - c;
        bestPri = pri;
      }
    }
  }
  return bestDelta;
}

/**
 * Snaps a moving rectangle (its edges and centre) to the nearest targets within `threshold` mm.
 * Returns the correction and the lines that now coincide, for drawing smart guides.
 */
export function snapRect(rect: Rect, targets: SnapTargets, threshold: number, axes: { x: boolean; y: boolean } = { x: true, y: true }) {
  const xs = [rect.x, rect.x + rect.w / 2, rect.x + rect.w];
  const ys = [rect.y, rect.y + rect.h / 2, rect.y + rect.h];
  const dx = axes.x ? best(xs, targets.x, threshold) : null;
  const dy = axes.y ? best(ys, targets.y, threshold) : null;
  const moved = { x: rect.x + (dx ?? 0), y: rect.y + (dy ?? 0), w: rect.w, h: rect.h };
  return { dx: dx ?? 0, dy: dy ?? 0, lines: matchingLines(moved, targets, dx !== null, dy !== null) };
}

/** Snaps individual edge positions (used while resizing). */
export function snapEdges(xs: number[], ys: number[], targets: SnapTargets, threshold: number) {
  const dx = xs.length ? best(xs, targets.x, threshold) : null;
  const dy = ys.length ? best(ys, targets.y, threshold) : null;
  return { dx, dy };
}

export function matchingLines(rect: Rect, targets: SnapTargets, onX = true, onY = true): SnapLine[] {
  const lines: SnapLine[] = [];
  const eps = 1e-3;
  if (onX) {
    for (const c of [rect.x, rect.x + rect.w / 2, rect.x + rect.w]) {
      const hits = targets.x.filter((t) => Math.abs(t.pos - c) < eps);
      if (!hits.length) continue;
      const from = Math.min(rect.y, ...hits.map((h) => (h.kind === 'guide' ? rect.y : h.from)));
      const to = Math.max(rect.y + rect.h, ...hits.map((h) => (h.kind === 'guide' ? rect.y + rect.h : h.to)));
      lines.push({ axis: 'x', pos: c, from, to, kind: hits[0].kind });
    }
  }
  if (onY) {
    for (const c of [rect.y, rect.y + rect.h / 2, rect.y + rect.h]) {
      const hits = targets.y.filter((t) => Math.abs(t.pos - c) < eps);
      if (!hits.length) continue;
      const from = Math.min(rect.x, ...hits.map((h) => (h.kind === 'guide' ? rect.x : h.from)));
      const to = Math.max(rect.x + rect.w, ...hits.map((h) => (h.kind === 'guide' ? rect.x + rect.w : h.to)));
      lines.push({ axis: 'y', pos: c, from, to, kind: hits[0].kind });
    }
  }
  return lines;
}
