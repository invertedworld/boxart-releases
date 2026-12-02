import { parseMarkdown, type Run } from './markdown';
import type { Asset, Layer, Rect, ShapeLayer, TextLayer } from '../types';
import { rad } from '../lib/util';

export const PT_TO_MM = 25.4 / 72;

/* ---------- image and font loading ---------- */

const images = new Map<string, HTMLImageElement>();
const listeners = new Set<() => void>();

/** Called whenever an image or font finishes loading so views can redraw. */
export function onResourceLoaded(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const notify = () => listeners.forEach((fn) => fn());
/** Tells the views a resource they draw has finished loading, so they redraw. */
export const resourceLoaded = notify;

export function getImage(asset: Asset | undefined): HTMLImageElement | null {
  if (!asset) return null;
  let img = images.get(asset.id);
  if (!img) {
    img = new Image();
    img.decoding = 'async';
    img.onload = notify;
    img.src = asset.dataUrl;
    images.set(asset.id, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

/** Resolves once the asset's image has decoded (immediately if it already has). */
export async function loadImage(asset: Asset | undefined): Promise<HTMLImageElement | null> {
  if (!asset) return null;
  getImage(asset);
  const img = images.get(asset.id)!;
  // Waits for the load event rather than img.decode(), which Chrome can hold back while the tab is
  // hidden, so a render started just before switching tabs would otherwise never begin.
  if (!img.complete) {
    await new Promise<void>((resolve) => {
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => resolve(), { once: true });
    });
  }
  return img.naturalWidth > 0 ? img : null;
}

const fontRequests = new Set<string>();
/** Font for a run of text: the layer's face, made bold or italic by Markdown markers. */
function fontString(l: TextLayer, sizePx: number, run?: Pick<Run, 'bold' | 'italic'>) {
  const italic = l.italic || !!run?.italic;
  const weight = run?.bold ? Math.max(700, Math.min(900, l.weight + 300)) : l.weight;
  return `${italic ? 'italic ' : ''}${weight} ${sizePx}px "${l.font}"`;
}
function ensureFont(l: TextLayer, run?: Run) {
  const font = fontString(l, 32, run);
  if (fontRequests.has(font)) return;
  fontRequests.add(font);
  document.fonts.load(font, run?.text ?? l.text).then(() => {
    measureCache.clear();
    notify();
  }, () => undefined);
}

export async function registerFontAsset(a: Asset) {
  if (!a.family) return;
  const face = new FontFace(a.family, `url(${a.dataUrl})`);
  await face.load();
  document.fonts.add(face);
  measureCache.clear();
  notify();
}

/* ---------- text measurement ---------- */

const measureCtx = document.createElement('canvas').getContext('2d')!;
interface MeasuredLine {
  runs: (Run & { w: number })[];
  /** Width, height and type size of the line in mm. */
  w: number;
  h: number;
  size: number;
  /** Space before the first run in mm, where a list item's text starts; included in w. */
  indent: number;
  /** Space above the line in mm, between one list item and the next; included in h. */
  before: number;
  /** Whether the line belongs to a list item, and whether it is the item's first line, which has the bullet. */
  list: boolean;
  bullet: boolean;
}
/** Where a list item's text starts, and the space between items, in ems of the line's type size. */
const LIST_INDENT = 1.1;
const ITEM_GAP = 0.3;
const measureCache = new Map<string, { w: number; h: number; lines: MeasuredLine[] }>();
const REF = 100; // measure at 100px and scale

export function measureText(l: TextLayer) {
  const wrap = l.wrap ?? null;
  const key = `${l.text}|${l.font}|${l.weight}|${l.italic}|${l.size}|${l.lineHeight}|${l.tracking}|${wrap}`;
  const hit = measureCache.get(key);
  if (hit) return hit;
  ensureFont(l);
  const sizeMm = l.size * PT_TO_MM;
  const track = (l.tracking / 1000) * REF;
  measureCtx.letterSpacing = `${track}px`;
  const lines: MeasuredLine[] = [];
  let inList = false;
  for (const md of parseMarkdown(l.text)) {
    const size = sizeMm * md.scale;
    const k = size / REF;
    const h = size * l.lineHeight;
    const list = !!md.bullet;
    const indent = list ? size * LIST_INDENT : 0;
    const gap = list && inList ? size * ITEM_GAP : 0;
    inList = list;
    // letterSpacing adds trailing space after the last glyph; it is taken off each line's width.
    const trail = track * k;
    const measure = (run: Run) => {
      ensureFont(l, run);
      measureCtx.font = fontString(l, REF, run);
      return { ...run, w: measureCtx.measureText(run.text).width * k };
    };
    const line = (runs: (Run & { w: number })[], first: boolean): MeasuredLine => {
      const w = indent + runs.reduce((a, r) => a + r.w, 0) - (runs.some((r) => r.text) ? trail : 0);
      const before = first ? gap : 0;
      return { runs, w: Math.max(0, w), h: h + before, size, indent, before, list, bullet: list && first };
    };
    if (wrap == null) {
      lines.push(line(md.runs.map(measure), true));
      continue;
    }
    // Words and the spaces between them, each measured in its own style, are laid along the line
    // until the next word would pass the wrap width. A word wider than the line is split between
    // letters.
    const pieces = md.runs.flatMap((run) => run.text.split(/(\s+)/).filter(Boolean).map((text) => measure({ ...run, text })));
    const room = wrap - indent;
    let cur: (Run & { w: number })[] = [];
    let curW = 0;
    let first = true;
    const flush = () => {
      while (cur.length && /^\s+$/.test(cur[cur.length - 1].text)) cur.pop();
      lines.push(line(cur, first));
      first = false;
      cur = [];
      curW = 0;
    };
    for (const p of pieces) {
      const space = /^\s+$/.test(p.text);
      if (space) {
        if (cur.length) {
          cur.push(p);
          curW += p.w;
        }
        continue;
      }
      if (cur.length && curW + p.w - trail > room) flush();
      if (p.w - trail <= room || p.text.length < 2) {
        cur.push(p);
        curW += p.w;
        continue;
      }
      // The word does not fit on a line of its own: take as many letters as fit, line by line.
      let rest = p.text;
      while (rest) {
        const avail = room - curW;
        let n = 1;
        while (n < rest.length && measure({ ...p, text: rest.slice(0, n + 1) }).w - trail <= avail) n++;
        const part = measure({ ...p, text: rest.slice(0, n) });
        cur.push(part);
        curW += part.w;
        rest = rest.slice(n);
        if (rest) flush();
      }
    }
    flush();
  }
  const w = wrap != null ? Math.max(0.5, wrap) : Math.max(sizeMm * 0.2, ...lines.map((x) => x.w));
  const h = lines.reduce((a, x) => a + x.h, 0);
  const res = { w, h, lines };
  measureCache.set(key, res);
  return res;
}

/** Unrotated size of a layer in mm. */
export function layerSize(l: Layer): { w: number; h: number } {
  if (l.type === 'text') {
    const m = measureText(l);
    return { w: m.w, h: m.h };
  }
  return { w: l.w, h: l.h };
}

/** Corners of the layer's box in net space, clockwise from top-left. */
export function layerCorners(l: Layer): [number, number][] {
  const { w, h } = layerSize(l);
  const c = Math.cos(rad(l.rotation));
  const s = Math.sin(rad(l.rotation));
  return [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ].map(([x, y]) => [l.x + x * c - y * s, l.y + x * s + y * c] as [number, number]);
}

/** Axis-aligned bounds of the rotated layer. */
export function layerAabb(l: Layer): Rect {
  const pts = layerCorners(l);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function unionRect(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Converts a net-space point to the layer's local, unrotated frame (origin at its centre). */
export function toLocal(l: Layer, x: number, y: number): [number, number] {
  const c = Math.cos(-rad(l.rotation));
  const s = Math.sin(-rad(l.rotation));
  const dx = x - l.x;
  const dy = y - l.y;
  return [dx * c - dy * s, dx * s + dy * c];
}

export function hitLayer(l: Layer, x: number, y: number, pad = 0): boolean {
  const [lx, ly] = toLocal(l, x, y);
  const { w, h } = layerSize(l);
  return Math.abs(lx) <= w / 2 + pad && Math.abs(ly) <= h / 2 + pad;
}

/* ---------- drawing ---------- */

export interface DrawOptions {
  /** Draw a solid silhouette in this colour instead of the layer's own colours. */
  solid?: string;
}

function shapePath(ctx: CanvasRenderingContext2D, l: ShapeLayer) {
  ctx.beginPath();
  if (l.type === 'ellipse') {
    ctx.ellipse(0, 0, l.w / 2, l.h / 2, 0, 0, Math.PI * 2);
  } else {
    const r = Math.min(l.radius, l.w / 2, l.h / 2);
    if (r > 0) ctx.roundRect(-l.w / 2, -l.h / 2, l.w, l.h, r);
    else ctx.rect(-l.w / 2, -l.h / 2, l.w, l.h);
  }
}

/**
 * Draws one layer into a context whose transform maps net millimetres to pixels.
 * `pxPerMm` is needed to pick a sensible font raster size.
 */
export function drawLayer(
  ctx: CanvasRenderingContext2D,
  l: Layer,
  assets: Record<string, Asset>,
  pxPerMm: number,
  opts: DrawOptions = {},
) {
  ctx.save();
  ctx.translate(l.x, l.y);
  ctx.rotate(rad(l.rotation));
  ctx.globalAlpha *= l.opacity;

  if (l.type === 'image') {
    const img = getImage(assets[l.asset]);
    if (img) {
      if (opts.solid) {
        // silhouette from the image alpha
        const tmp = silhouette(img, opts.solid);
        ctx.drawImage(tmp, -l.w / 2, -l.h / 2, l.w, l.h);
      } else {
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, -l.w / 2, -l.h / 2, l.w, l.h);
      }
    }
  } else if (l.type === 'text') {
    const m = measureText(l);
    const sizeMm = l.size * PT_TO_MM;
    // Render glyphs at a pixel size that matches the target resolution for crisp output.
    const pxSize = Math.max(4, sizeMm * pxPerMm);
    const k = sizeMm / pxSize;
    ctx.scale(k, k);
    ctx.letterSpacing = `${(l.tracking / 1000) * pxSize}px`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = opts.solid ?? l.color;
    const boxW = m.w / k;
    // Consecutive list items are aligned as one block, the width of their widest line, so their
    // bullets line up whatever the alignment.
    const alignW = m.lines.map((line) => line.w);
    for (let i = 0; i < m.lines.length; ) {
      let j = i;
      while (j < m.lines.length && m.lines[j].list) j++;
      if (j > i) alignW.fill(Math.max(...alignW.slice(i, j)), i, j);
      i = Math.max(j, i + 1);
    }
    let y = -m.h / k / 2;
    for (const [i, line] of m.lines.entries()) {
      const lw = alignW[i] / k;
      let x = -lw / 2;
      if (l.align === 'left') x = -boxW / 2;
      else if (l.align === 'right') x = boxW / 2 - lw;
      const px = (line.size / sizeMm) * pxSize;
      const mid = y + (line.before + (line.h - line.before) / 2) / k;
      ctx.letterSpacing = `${(l.tracking / 1000) * px}px`;
      if (line.bullet) {
        const first = line.runs[0];
        ctx.font = fontString(l, px, { bold: first?.bold ?? false, italic: false });
        ctx.fillStyle = opts.solid ?? first?.color ?? l.color;
        ctx.fillText('•', x, mid);
      }
      x += line.indent / k;
      for (const run of line.runs) {
        ctx.font = fontString(l, px, run);
        ctx.fillStyle = opts.solid ?? run.color ?? l.color;
        ctx.fillText(run.text, x, mid);
        x += run.w / k;
      }
      y += line.h / k;
    }
  } else {
    shapePath(ctx, l);
    if (opts.solid) {
      ctx.fillStyle = opts.solid;
      ctx.fill();
      if (l.strokeWidth > 0) {
        ctx.lineWidth = l.strokeWidth;
        ctx.strokeStyle = opts.solid;
        ctx.stroke();
      }
    } else {
      if (l.fill2) {
        const a = rad(l.gradientAngle);
        const dx = (Math.cos(a) * l.w) / 2;
        const dy = (Math.sin(a) * l.h) / 2;
        const g = ctx.createLinearGradient(-dx, -dy, dx, dy);
        g.addColorStop(0, l.fill);
        g.addColorStop(1, l.fill2);
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = l.fill;
      }
      if (l.fill !== 'transparent') ctx.fill();
      if (l.strokeWidth > 0) {
        ctx.lineWidth = l.strokeWidth;
        ctx.strokeStyle = l.stroke;
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

const silhouetteCache = new WeakMap<HTMLImageElement, Map<string, HTMLCanvasElement>>();
function silhouette(img: HTMLImageElement, color: string): HTMLCanvasElement {
  let m = silhouetteCache.get(img);
  if (!m) silhouetteCache.set(img, (m = new Map()));
  let c = m.get(color);
  if (!c) {
    c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const x = c.getContext('2d')!;
    x.drawImage(img, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = color;
    x.fillRect(0, 0, c.width, c.height);
    m.set(color, c);
  }
  return c;
}
