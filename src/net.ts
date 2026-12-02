import type { BoxSpec, FaceId, Rect } from './types';
import { FACE_IDS } from './types';

/** Bleed allowance drawn around the net and included in the print file, in mm. */
export const BLEED = 3;

export interface NetLayout {
  panels: Record<FaceId, Rect>;
  width: number;
  height: number;
}

/**
 * Lays the six faces out as a flat net (millimetres, y pointing down):
 *
 *   [top  ]
 *   [front][right][back ][left]
 *                 [bottom]
 *
 * Every face is seen from outside. The top's lower edge meets the front's upper edge, and the
 * bottom's upper edge meets the back's lower edge, so artwork may run continuously across those folds.
 */
export function netLayout(box: Pick<BoxSpec, 'width' | 'height' | 'depth'>): NetLayout {
  const { width: W, height: H, depth: D } = box;
  const panels: Record<FaceId, Rect> = {
    top: { x: 0, y: 0, w: W, h: D },
    front: { x: 0, y: D, w: W, h: H },
    right: { x: W, y: D, w: D, h: H },
    back: { x: W + D, y: D, w: W, h: H },
    left: { x: 2 * W + D, y: D, w: D, h: H },
    bottom: { x: W + D, y: D + H, w: W, h: D },
  };
  return { panels, width: 2 * W + 2 * D, height: 2 * D + H };
}

export function faceAt(layout: NetLayout, x: number, y: number): FaceId | null {
  for (const id of FACE_IDS) {
    const r = layout.panels[id];
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return id;
  }
  return null;
}

/** Pairs of faces that share a fold in the net, as line segments in net space. */
export function netFolds(layout: NetLayout): [number, number, number, number][] {
  const p = layout.panels;
  return [
    [p.top.x, p.top.y + p.top.h, p.top.x + p.top.w, p.top.y + p.top.h],
    [p.right.x, p.right.y, p.right.x, p.right.y + p.right.h],
    [p.back.x, p.back.y, p.back.x, p.back.y + p.back.h],
    [p.left.x, p.left.y, p.left.x, p.left.y + p.left.h],
    [p.bottom.x, p.bottom.y, p.bottom.x + p.bottom.w, p.bottom.y],
  ];
}

/** The outer cut path of the net as a polygon (clockwise, y down). */
export function netOutline(layout: NetLayout): [number, number][] {
  const p = layout.panels;
  return [
    [p.top.x, p.top.y],
    [p.top.x + p.top.w, p.top.y],
    [p.right.x, p.right.y],
    [p.left.x + p.left.w, p.left.y],
    [p.left.x + p.left.w, p.left.y + p.left.h],
    [p.bottom.x + p.bottom.w, p.bottom.y],
    [p.bottom.x + p.bottom.w, p.bottom.y + p.bottom.h],
    [p.bottom.x, p.bottom.y + p.bottom.h],
    [p.back.x, p.back.y + p.back.h],
    [p.front.x, p.front.y + p.front.h],
  ];
}

/**
 * Where the rulers start counting from: the left edge of each face across the middle row, and the
 * top edge of each row. Every face therefore measures from its own top-left corner.
 */
export function rulerOrigins(layout: NetLayout): { x: number[]; y: number[] } {
  const p = layout.panels;
  return {
    x: [p.front.x, p.right.x, p.back.x, p.left.x].sort((a, b) => a - b),
    y: [p.top.y, p.front.y, p.bottom.y].sort((a, b) => a - b),
  };
}

/** The origin a position is measured from: the nearest origin at or before it (the first one before the net). */
export function originFor(origins: number[], v: number) {
  let o = origins[0];
  for (const x of origins) if (x <= v + 1e-6) o = x;
  return o;
}

/**
 * The stretch of the net a position falls in along one axis: from its ruler origin to the next
 * one, or to the far edge of the net. A face's width (x) or row's height (y).
 */
export function spanFor(layout: NetLayout, axis: 'x' | 'y', v: number): { start: number; end: number } {
  const origins = rulerOrigins(layout)[axis];
  const start = originFor(origins, v);
  const next = origins.find((o) => o > start + 1e-6);
  return { start, end: next ?? (axis === 'x' ? layout.width : layout.height) };
}
