import type { Asset, Guide, Layer, Project } from '../types';
import { FACE_IDS, FACE_NAMES } from '../types';
import { useStore } from '../store';
import { BLEED, faceAt, netFolds, netLayout, netOutline, originFor, rulerOrigins, type NetLayout } from '../net';
import { boxTextureImages, fillWithTexture } from './boxTexture';
import { drawLayer, hitLayer, layerAabb, layerCorners, layerSize, measureText, onResourceLoaded, toLocal, unionRect } from './draw';
import { collectTargets, matchingLines, snapEdges, snapRect, type SnapLine, type SnapTargets } from './snap';
import { uid, rad, readFileAsDataUrl } from '../lib/util';
import { newImage } from '../defaults';
import { FOILS } from '../materials';

const RULER = 20;
const HANDLE = 7;
const ROT_OFFSET = 26;
const SNAP_PX = 6;
/** How many snap distances away a dragged guide starts highlighting the line it is nearing. */
const APPROACH = 4;

const C = {
  bg: '#e9ebee',
  bleedFill: '#f6f7f8',
  line: '#a3a9b1',
  fold: '#a3a9b1',
  dim: '#3b7be0',
  guide: '#18a0fb',
  smart: '#ec2fa0',
  smartCentre: '#f5c400',
  sel: '#2f6fde',
  ruler: '#f7f8f9',
  rulerText: '#7d838c',
  label: '#9aa0a8',
};

type Handle = { hx: -1 | 0 | 1; hy: -1 | 0 | 1 } | 'rotate';

type Drag =
  | { kind: 'move'; sx: number; sy: number; orig: Map<string, { x: number; y: number }>; targets: SnapTargets; moved: boolean }
  | { kind: 'resize'; id: string; hx: -1 | 0 | 1; hy: -1 | 0 | 1; orig: Layer; targets: SnapTargets }
  | { kind: 'rotate'; id: string; orig: number; start: number }
  | { kind: 'marquee'; sx: number; sy: number; x: number; y: number; base: string[] }
  | { kind: 'pan'; px: number; py: number; ox: number; oy: number }
  | { kind: 'guide'; id: string; axis: 'x' | 'y'; isNew: boolean; targets: SnapTargets };

function offsetRectilinear(pts: [number, number][], d: number): [number, number][] {
  const n = pts.length;
  const normals = pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
  });
  return pts.map((p, i) => {
    const n0 = normals[(i - 1 + n) % n];
    const n1 = normals[i];
    return [p[0] + d * (n0[0] + n1[0]), p[1] + d * (n0[1] + n1[1])] as [number, number];
  });
}

export class EditorController {
  zoom = 2;
  ox = 60;
  oy = 60;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private w = 0;
  private h = 0;
  private drag: Drag | null = null;
  private smart: SnapLine[] = [];
  private hover: string | null = null;
  private hoverGuide: string | null = null;
  private spaceDown = false;
  private pointer: [number, number] | null = null;
  private frame = 0;
  private unsubs: (() => void)[] = [];
  private fittedFor = '';
  onViewChange?: () => void;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.unsubs.push(useStore.subscribe(() => this.invalidate()));
    this.unsubs.push(onResourceLoaded(() => this.invalidate()));
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onUp);
    canvas.addEventListener('pointerleave', this.onLeave);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('dblclick', this.onDblClick);
    canvas.addEventListener('dragover', this.onDragOver);
    canvas.addEventListener('drop', this.onDrop);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);
  }

  dispose() {
    this.unsubs.forEach((u) => u());
    cancelAnimationFrame(this.frame);
    const c = this.canvas;
    c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointermove', this.onMove);
    c.removeEventListener('pointerup', this.onUp);
    c.removeEventListener('pointercancel', this.onUp);
    c.removeEventListener('pointerleave', this.onLeave);
    c.removeEventListener('wheel', this.onWheel);
    c.removeEventListener('dblclick', this.onDblClick);
    c.removeEventListener('dragover', this.onDragOver);
    c.removeEventListener('drop', this.onDrop);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
  }

  resize(w: number, h: number) {
    this.dpr = window.devicePixelRatio || 1;
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    const key = this.layoutKey();
    if (this.fittedFor !== key) this.fit();
    this.invalidate();
  }

  private layoutKey() {
    const b = useStore.getState().project.box;
    return `${b.width}x${b.height}x${b.depth}`;
  }

  fit() {
    const L = netLayout(useStore.getState().project.box);
    const pad = 36;
    const aw = this.w - RULER - pad * 2;
    const ah = this.h - RULER - pad * 2;
    if (aw <= 0 || ah <= 0) return;
    const tw = L.width + BLEED * 2;
    const th = L.height + BLEED * 2;
    this.zoom = Math.min(aw / tw, ah / th);
    this.ox = RULER + pad + (aw - tw * this.zoom) / 2 + BLEED * this.zoom;
    this.oy = RULER + pad + (ah - th * this.zoom) / 2 + BLEED * this.zoom;
    this.fittedFor = this.layoutKey();
    this.invalidate();
    this.onViewChange?.();
  }

  zoomBy(f: number, cx = this.w / 2, cy = this.h / 2) {
    const z = Math.min(80, Math.max(0.2, this.zoom * f));
    const k = z / this.zoom;
    this.ox = cx - (cx - this.ox) * k;
    this.oy = cy - (cy - this.oy) * k;
    this.zoom = z;
    this.invalidate();
    this.onViewChange?.();
  }

  /** Centre of the visible area in net millimetres, for placing new objects. */
  viewCentre(): [number, number] {
    return this.toMm(RULER + (this.w - RULER) / 2, RULER + (this.h - RULER) / 2);
  }

  toMm(sx: number, sy: number): [number, number] {
    return [(sx - this.ox) / this.zoom, (sy - this.oy) / this.zoom];
  }
  toPx(x: number, y: number): [number, number] {
    return [this.ox + x * this.zoom, this.oy + y * this.zoom];
  }

  invalidate() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  /* ------------------------------------------------------------------ drawing */

  private draw() {
    const { ctx, dpr, zoom } = this;
    const { project, assets, selection, ui } = useStore.getState();
    const L = netLayout(project.box);
    if (this.fittedFor !== this.layoutKey() && this.w) this.fit();

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // Net space
    const toNet = () => ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * this.ox, dpr * this.oy);
    toNet();
    const px = 1 / zoom; // one screen pixel in mm
    const outline = netOutline(L);
    const bleedOutline = offsetRectilinear(outline, BLEED);
    const path = (pts: [number, number][]) => {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.closePath();
    };

    // Bleed area and face backgrounds
    path(bleedOutline);
    ctx.fillStyle = C.bleedFill;
    ctx.fill();
    for (const id of FACE_IDS) {
      const r = L.panels[id];
      ctx.fillStyle = project.faces[id].bg;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    // A texture covering the box takes the place of the face colours.
    const tex = project.boxTexture;
    const texImages = tex ? boxTextureImages(tex) : null;
    if (tex && texImages) for (const id of FACE_IDS) {
      const r = L.panels[id];
      fillWithTexture(ctx, texImages.color, tex, r.x, r.y, r.w, r.h);
    }

    // Artwork
    for (const l of project.layers) {
      if (!l.visible) continue;
      // Foil is previewed in its metal colour, as it will print.
      const opts = l.finish === 'foil' ? { solid: FOILS[l.foil].color } : {};
      if (l.clip) {
        const r = L.panels[l.clip];
        ctx.save();
        ctx.beginPath();
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.clip();
        drawLayer(ctx, l, assets, zoom * dpr, opts);
        ctx.restore();
      } else drawLayer(ctx, l, assets, zoom * dpr, opts);
    }

    // Veil over everything outside the net: lighter across the bleed, nearly opaque beyond it.
    const big = 1e5;
    ctx.beginPath();
    ctx.rect(-big, -big, big * 2, big * 2);
    bleedOutline.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.fillStyle = 'rgba(233,235,238,0.86)';
    ctx.fill('evenodd');
    ctx.beginPath();
    bleedOutline.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    outline.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.fillStyle = 'rgba(246,247,248,0.5)';
    ctx.fill('evenodd');

    // Bleed line, cut line and folds
    ctx.lineWidth = px;
    path(bleedOutline);
    ctx.strokeStyle = '#c4c8ce';
    ctx.stroke();
    path(outline);
    ctx.strokeStyle = C.line;
    ctx.stroke();
    ctx.setLineDash([4 * px, 3 * px]);
    ctx.strokeStyle = C.fold;
    for (const [x0, y0, x1, y1] of netFolds(L)) {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    if (ui.showLabels) this.drawLabels(L);
    if (ui.showDimensions) this.drawDimensions(L, project);

    // Guides
    if (ui.showGuides) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const g of project.guides) {
        ctx.strokeStyle = g.id === this.hoverGuide || (this.drag?.kind === 'guide' && this.drag.id === g.id) ? '#0b6fd6' : C.guide;
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (g.axis === 'x') {
          const x = Math.round(this.toPx(g.pos, 0)[0]) + 0.5;
          ctx.moveTo(x, RULER);
          ctx.lineTo(x, this.h);
        } else {
          const y = Math.round(this.toPx(0, g.pos)[1]) + 0.5;
          ctx.moveTo(RULER, y);
          ctx.lineTo(this.w, y);
        }
        ctx.stroke();
      }
    }

    // Smart guides go under the selection, except while dragging a guide, when they go on top.
    if (this.drag?.kind !== 'guide') this.drawSmart();

    // Hover and selection
    const sel = project.layers.filter((l) => selection.includes(l.id));
    if (this.hover && !selection.includes(this.hover) && !this.drag) {
      const l = project.layers.find((x) => x.id === this.hover);
      if (l) this.strokeLayerBox(l, 'rgba(47,111,222,0.6)');
    }
    for (const l of sel) this.strokeLayerBox(l, C.sel);
    if (sel.length > 1) {
      const u = unionRect(sel.map(layerAabb))!;
      const [x0, y0] = this.toPx(u.x, u.y);
      const [x1, y1] = this.toPx(u.x + u.w, u.y + u.h);
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = C.sel;
      ctx.strokeRect(x0 - 0.5, y0 - 0.5, x1 - x0 + 1, y1 - y0 + 1);
      ctx.setLineDash([]);
    }
    if (sel.length === 1 && !sel[0].locked) this.drawHandles(sel[0]);

    if (this.drag?.kind === 'marquee') {
      const d = this.drag;
      const [ax, ay] = this.toPx(d.sx, d.sy);
      const [bx, by] = this.toPx(d.x, d.y);
      ctx.fillStyle = 'rgba(47,111,222,0.08)';
      ctx.strokeStyle = C.sel;
      ctx.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
      ctx.strokeRect(Math.min(ax, bx) + 0.5, Math.min(ay, by) + 0.5, Math.abs(bx - ax), Math.abs(by - ay));
    }

    if (this.drag?.kind === 'guide') this.drawSmart();

    // Live readout while dragging
    if (this.drag && this.pointer && (this.drag.kind === 'move' || this.drag.kind === 'resize' || this.drag.kind === 'rotate' || this.drag.kind === 'guide')) {
      this.drawReadout(sel, project);
    }

    this.drawRulers(sel, project.guides, ui.showGuides);
  }

  private drawSmart() {
    const { ctx, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 1;
    for (const s of this.smart) {
      ctx.strokeStyle = s.centre ? C.smartCentre : C.smart;
      ctx.beginPath();
      if (s.axis === 'x') {
        const [x, y0] = this.toPx(s.pos, s.from);
        const y1 = this.toPx(s.pos, s.to)[1];
        ctx.moveTo(Math.round(x) + 0.5, y0 - 8);
        ctx.lineTo(Math.round(x) + 0.5, y1 + 8);
      } else {
        const [x0, y] = this.toPx(s.from, s.pos);
        const x1 = this.toPx(s.to, s.pos)[0];
        ctx.moveTo(x0 - 8, Math.round(y) + 0.5);
        ctx.lineTo(x1 + 8, Math.round(y) + 0.5);
      }
      ctx.stroke();
    }
  }

  private strokeLayerBox(l: Layer, color: string) {
    const { ctx } = this;
    const pts = layerCorners(l).map(([x, y]) => this.toPx(x, y));
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  private handlePositions(l: Layer): { h: Handle; x: number; y: number }[] {
    const { w, h } = layerSize(l);
    const c = Math.cos(rad(l.rotation));
    const s = Math.sin(rad(l.rotation));
    const world = (lx: number, ly: number) => this.toPx(l.x + lx * c - ly * s, l.y + lx * s + ly * c);
    const list: { h: Handle; x: number; y: number }[] = [];
    // Text has corner handles, which scale the type, and side handles, which set the wrap width.
    const text = l.type === 'text';
    for (const hy of [-1, 0, 1] as const)
      for (const hx of [-1, 0, 1] as const) {
        if (hx === 0 && hy === 0) continue;
        if (text && hx === 0) continue;
        const [x, y] = world((hx * w) / 2, (hy * h) / 2);
        list.push({ h: { hx, hy }, x, y });
      }
    const [tx, ty] = world(0, -h / 2);
    // rotation handle sits a fixed screen distance beyond the top edge
    list.push({ h: 'rotate', x: tx + Math.sin(rad(l.rotation)) * ROT_OFFSET, y: ty - Math.cos(rad(l.rotation)) * ROT_OFFSET });
    return list;
  }

  private drawHandles(l: Layer) {
    const { ctx } = this;
    const hs = this.handlePositions(l);
    const rot = hs.find((h) => h.h === 'rotate')!;
    const { h } = layerSize(l);
    const c = Math.cos(rad(l.rotation));
    const s = Math.sin(rad(l.rotation));
    const [tx, ty] = this.toPx(l.x + (h / 2) * s, l.y - (h / 2) * c);
    ctx.strokeStyle = C.sel;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(rot.x, rot.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(rot.x, rot.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.stroke();
    for (const p of hs) {
      if (p.h === 'rotate') continue;
      ctx.fillStyle = '#fff';
      ctx.fillRect(p.x - HANDLE / 2, p.y - HANDLE / 2, HANDLE, HANDLE);
      ctx.strokeRect(p.x - HANDLE / 2 + 0.5, p.y - HANDLE / 2 + 0.5, HANDLE - 1, HANDLE - 1);
    }
  }

  private drawLabels(L: NetLayout) {
    const { ctx, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '600 10px Inter, system-ui, sans-serif';
    ctx.letterSpacing = '0.6px';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    for (const id of FACE_IDS) {
      const r = L.panels[id];
      const [x, y] = this.toPx(r.x, r.y);
      if (r.w * this.zoom < 50) continue;
      const text = FACE_NAMES[id].toUpperCase();
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      const tw = ctx.measureText(text).width;
      ctx.fillRect(x + 5, y + 5, tw + 8, 15);
      ctx.fillStyle = C.label;
      ctx.fillText(text, x + 9, y + 8);
    }
    ctx.letterSpacing = '0px';
  }

  private drawDimensions(L: NetLayout, p: Project) {
    const { ctx, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fmt = (v: number) => `${+v.toFixed(1)} mm`;
    const arrow = (x0: number, y0: number, x1: number, y1: number, label: string) => {
      const [ax, ay] = this.toPx(x0, y0);
      const [bx, by] = this.toPx(x1, y1);
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 40) return;
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      ctx.strokeStyle = C.dim;
      ctx.fillStyle = C.dim;
      ctx.lineWidth = 1;
      ctx.font = '500 11px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 10;
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const gap = Math.abs(ux) > 0.5 ? tw / 2 : 9;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(mx - ux * gap, my - uy * gap);
      ctx.moveTo(mx + ux * gap, my + uy * gap);
      ctx.lineTo(bx, by);
      ctx.stroke();
      const head = (x: number, y: number, dx: number, dy: number) => {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - dx * 7 - dy * 3.5, y - dy * 7 + dx * 3.5);
        ctx.lineTo(x - dx * 7 + dy * 3.5, y - dy * 7 - dx * 3.5);
        ctx.closePath();
        ctx.fill();
      };
      head(ax, ay, -ux, -uy);
      head(bx, by, ux, uy);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mx, my);
    };
    const f = L.panels.front;
    const r = L.panels.right;
    const b = L.panels.back;
    arrow(f.x, f.y + f.h * 0.82, f.x + f.w, f.y + f.h * 0.82, fmt(p.box.width));
    arrow(r.x, r.y + r.h * 0.25, r.x + r.w, r.y + r.h * 0.25, fmt(p.box.depth));
    arrow(b.x + b.w * 0.75, b.y, b.x + b.w * 0.75, b.y + b.h, fmt(p.box.height));
  }

  private drawReadout(sel: Layer[], project: Project) {
    const { ctx } = this;
    const d = this.drag!;
    let text = '';
    if (d.kind === 'guide') {
      const g = project.guides.find((x) => x.id === d.id);
      if (g) {
        const o = rulerOrigins(netLayout(project.box))[g.axis];
        text = `${g.axis === 'x' ? 'X' : 'Y'} ${(g.pos - originFor(o, g.pos)).toFixed(1)} mm`;
      }
    } else if (d.kind === 'rotate' && sel[0]) {
      text = `${sel[0].rotation.toFixed(1)}°`;
    } else if (d.kind === 'resize' && sel[0]) {
      const s = layerSize(sel[0]);
      text = sel[0].type !== 'text' ? `${s.w.toFixed(1)} × ${s.h.toFixed(1)} mm` : d.hy === 0 ? `Wrap ${s.w.toFixed(1)} mm` : `${sel[0].size.toFixed(1)} pt`;
    } else if (sel.length) {
      const u = unionRect(sel.map(layerAabb))!;
      const o = rulerOrigins(netLayout(project.box));
      text = `X ${(u.x - originFor(o.x, u.x)).toFixed(1)}  Y ${(u.y - originFor(o.y, u.y)).toFixed(1)} mm`;
    }
    if (!text || !this.pointer) return;
    ctx.font = '500 11px Inter, system-ui, sans-serif';
    const tw = ctx.measureText(text).width + 12;
    const [px, py] = this.pointer;
    ctx.fillStyle = 'rgba(29,29,31,0.85)';
    ctx.beginPath();
    ctx.roundRect(px + 14, py + 14, tw, 20, 4);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + 20, py + 24);
  }

  private drawRulers(sel: Layer[], guides: Guide[], showGuides: boolean) {
    const { ctx, dpr, zoom } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.ruler;
    ctx.fillRect(0, 0, this.w, RULER);
    ctx.fillRect(0, 0, RULER, this.h);

    // Selection extent
    const u = unionRect(sel.map(layerAabb));
    if (u) {
      ctx.fillStyle = 'rgba(47,111,222,0.14)';
      const [x0, y0] = this.toPx(u.x, u.y);
      const [x1, y1] = this.toPx(u.x + u.w, u.y + u.h);
      ctx.fillRect(Math.max(RULER, x0), 0, x1 - Math.max(RULER, x0), RULER);
      ctx.fillRect(0, Math.max(RULER, y0), RULER, y1 - Math.max(RULER, y0));
    }

    const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500];
    const major = steps.find((s) => s * zoom >= 60) ?? 500;
    const minor = major / (major === 2 || major === 20 || major === 200 ? 4 : 5);
    ctx.strokeStyle = '#b9bec5';
    ctx.fillStyle = C.rulerText;
    ctx.font = '9px Inter, system-ui, sans-serif';
    ctx.lineWidth = 1;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    // Each face counts from its own top-left corner, so the numbering restarts at every face edge.
    const origins = rulerOrigins(netLayout(useStore.getState().project.box));
    const [mx0] = this.toMm(RULER, 0);
    const [mx1] = this.toMm(this.w, 0);
    const [, my0] = this.toMm(0, RULER);
    const [, my1] = this.toMm(0, this.h);
    ctx.beginPath();
    rulerTicks(origins.x, mx0, mx1, minor, major, (v, label, isMajor) => {
      const x = Math.round(this.toPx(v, 0)[0]) + 0.5;
      if (x < RULER) return;
      ctx.moveTo(x, RULER);
      ctx.lineTo(x, isMajor ? 4 : RULER - 5);
      if (isMajor) ctx.fillText(String(label), x + 3, 3);
    });
    rulerTicks(origins.y, my0, my1, minor, major, (v, label, isMajor) => {
      const y = Math.round(this.toPx(0, v)[1]) + 0.5;
      if (y < RULER) return;
      ctx.moveTo(RULER, y);
      ctx.lineTo(isMajor ? 4 : RULER - 5, y);
      if (isMajor) {
        ctx.save();
        ctx.translate(3, y + 3);
        ctx.rotate(Math.PI / 2);
        ctx.fillText(String(label), 0, -9);
        ctx.restore();
      }
    });
    ctx.stroke();

    // Guide markers on the rulers
    if (showGuides) {
      ctx.fillStyle = C.guide;
      for (const g of guides) {
        if (g.axis === 'x') {
          const x = this.toPx(g.pos, 0)[0];
          if (x > RULER) ctx.fillRect(x - 1, RULER - 6, 3, 6);
        } else {
          const y = this.toPx(0, g.pos)[1];
          if (y > RULER) ctx.fillRect(RULER - 6, y - 1, 6, 3);
        }
      }
    }
    // Cursor position
    if (this.pointer) {
      ctx.strokeStyle = '#2f6fde';
      ctx.beginPath();
      const [px, py] = this.pointer;
      if (px > RULER) {
        ctx.moveTo(Math.round(px) + 0.5, 0);
        ctx.lineTo(Math.round(px) + 0.5, RULER);
      }
      if (py > RULER) {
        ctx.moveTo(0, Math.round(py) + 0.5);
        ctx.lineTo(RULER, Math.round(py) + 0.5);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = '#d6d9de';
    ctx.beginPath();
    ctx.moveTo(0, RULER + 0.5);
    ctx.lineTo(this.w, RULER + 0.5);
    ctx.moveTo(RULER + 0.5, 0);
    ctx.lineTo(RULER + 0.5, this.h);
    ctx.stroke();
    ctx.fillStyle = C.ruler;
    ctx.fillRect(0, 0, RULER, RULER);
  }

  /* ------------------------------------------------------------------ hit testing */

  private local(e: PointerEvent | MouseEvent | DragEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private hitHandle(sx: number, sy: number): Handle | null {
    const { project, selection } = useStore.getState();
    if (selection.length !== 1) return null;
    const l = project.layers.find((x) => x.id === selection[0]);
    if (!l || l.locked) return null;
    for (const p of this.handlePositions(l)) {
      const r = p.h === 'rotate' ? 7 : HANDLE;
      if (Math.abs(p.x - sx) <= r && Math.abs(p.y - sy) <= r) return p.h;
    }
    return null;
  }

  private hitGuide(sx: number, sy: number): Guide | null {
    const { project, ui } = useStore.getState();
    if (!ui.showGuides) return null;
    for (const g of [...project.guides].reverse()) {
      if (g.axis === 'x' && Math.abs(this.toPx(g.pos, 0)[0] - sx) <= 3) return g;
      if (g.axis === 'y' && Math.abs(this.toPx(0, g.pos)[1] - sy) <= 3) return g;
    }
    return null;
  }

  private hitLayerAt(x: number, y: number): Layer | null {
    const { project } = useStore.getState();
    const pad = 2 / this.zoom;
    for (let i = project.layers.length - 1; i >= 0; i--) {
      const l = project.layers[i];
      if (!l.visible || l.locked) continue;
      if (hitLayer(l, x, y, pad)) return l;
    }
    return null;
  }

  private cursorFor(h: Handle, l: Layer): string {
    if (h === 'rotate') return 'grab';
    const angle = (Math.atan2(h.hy, h.hx) * 180) / Math.PI + l.rotation;
    const a = ((angle % 180) + 180) % 180;
    if (a < 22.5 || a >= 157.5) return 'ew-resize';
    if (a < 67.5) return 'nwse-resize';
    if (a < 112.5) return 'ns-resize';
    return 'nesw-resize';
  }

  /* ------------------------------------------------------------------ events */

  private snapThreshold() {
    return SNAP_PX / this.zoom;
  }

  private onDown = (e: PointerEvent) => {
    const [sx, sy] = this.local(e);
    const [mx, my] = this.toMm(sx, sy);
    const store = useStore.getState();
    const { project, selection } = store;
    this.canvas.setPointerCapture(e.pointerId);
    (document.activeElement as HTMLElement | null)?.blur?.();

    if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
      this.drag = { kind: 'pan', px: sx, py: sy, ox: this.ox, oy: this.oy };
      this.canvas.style.cursor = 'grabbing';
      return;
    }
    if (e.button !== 0) return;

    const L = netLayout(project.box);
    const targetsFor = (exclude: Set<string>) =>
      collectTargets(L, project.guides, project.layers.filter((l) => !exclude.has(l.id)), store.ui.showGuides);

    // Rulers create guides
    if (sx < RULER || sy < RULER) {
      if (sx < RULER && sy < RULER) return;
      const axis = sy < RULER ? 'y' : 'x';
      const g: Guide = { id: uid('g'), axis, pos: axis === 'x' ? mx : my };
      store.edit((p) => {
        p.guides.push(g);
      });
      if (!store.ui.showGuides) store.setUi({ showGuides: true });
      this.drag = { kind: 'guide', id: g.id, axis, isNew: true, targets: targetsFor(new Set()) };
      return;
    }

    const handle = this.hitHandle(sx, sy);
    if (handle) {
      const l = project.layers.find((x) => x.id === selection[0])!;
      store.checkpoint();
      if (handle === 'rotate') {
        this.drag = { kind: 'rotate', id: l.id, orig: l.rotation, start: Math.atan2(my - l.y, mx - l.x) };
      } else {
        this.drag = { kind: 'resize', id: l.id, hx: handle.hx, hy: handle.hy, orig: l, targets: targetsFor(new Set([l.id])) };
      }
      return;
    }

    const guide = this.hitGuide(sx, sy);
    const layer = this.hitLayerAt(mx, my);
    if (guide && !(layer && selection.includes(layer.id))) {
      store.checkpoint();
      this.drag = { kind: 'guide', id: guide.id, axis: guide.axis, isNew: false, targets: targetsFor(new Set()) };
      return;
    }

    if (layer) {
      let ids = selection;
      if (e.shiftKey) {
        ids = selection.includes(layer.id) ? selection.filter((i) => i !== layer.id) : [...selection, layer.id];
        store.select(ids);
        if (!ids.includes(layer.id)) return;
      } else if (!selection.includes(layer.id)) {
        ids = [layer.id];
        store.select(ids);
      }
      store.checkpoint();
      if (e.altKey) {
        // Alt-drag duplicates the selection and moves the copies
        const copies: Layer[] = [];
        store.edit(
          (p) => {
            for (const id of ids) {
              const src = p.layers.find((l) => l.id === id);
              if (!src) continue;
              const copy = { ...JSON.parse(JSON.stringify(src)), id: uid('l'), name: `${src.name} copy` } as Layer;
              copies.push(copy);
              p.layers.push(copy);
            }
          },
          { history: false },
        );
        ids = copies.map((c) => c.id);
        store.select(ids);
      }
      const current = useStore.getState().project.layers;
      const movable = current.filter((l) => ids.includes(l.id) && !l.locked);
      this.drag = {
        kind: 'move',
        sx: mx,
        sy: my,
        orig: new Map(movable.map((l) => [l.id, { x: l.x, y: l.y }])),
        targets: targetsFor(new Set(ids)),
        moved: false,
      };
      return;
    }

    // Empty space: marquee
    const base = e.shiftKey ? selection : [];
    if (!e.shiftKey) store.select([]);
    this.drag = { kind: 'marquee', sx: mx, sy: my, x: mx, y: my, base };
  };

  private onMove = (e: PointerEvent) => {
    const [sx, sy] = this.local(e);
    const [mx, my] = this.toMm(sx, sy);
    this.pointer = [sx, sy];
    const d = this.drag;
    const store = useStore.getState();
    const snapOn = store.ui.snap !== e.metaKey; // hold Cmd to invert snapping

    if (!d) {
      // hover feedback
      const handle = this.hitHandle(sx, sy);
      const { project, selection } = store;
      if (sx < RULER || sy < RULER) {
        this.canvas.style.cursor = sy < RULER ? 'row-resize' : 'col-resize';
        this.hover = null;
      } else if (this.spaceDown) {
        this.canvas.style.cursor = 'grab';
      } else if (handle) {
        this.canvas.style.cursor = this.cursorFor(handle, project.layers.find((x) => x.id === selection[0])!);
      } else {
        const g = this.hitGuide(sx, sy);
        const l = this.hitLayerAt(mx, my);
        this.hoverGuide = g && !(l && selection.includes(l.id)) ? g.id : null;
        this.hover = l?.id ?? null;
        this.canvas.style.cursor = this.hoverGuide ? (g!.axis === 'x' ? 'col-resize' : 'row-resize') : l ? 'move' : 'default';
      }
      this.invalidate();
      return;
    }

    if (d.kind === 'pan') {
      this.ox = d.ox + (sx - d.px);
      this.oy = d.oy + (sy - d.py);
      this.invalidate();
      return;
    }

    if (d.kind === 'marquee') {
      d.x = mx;
      d.y = my;
      const x0 = Math.min(d.sx, mx);
      const y0 = Math.min(d.sy, my);
      const x1 = Math.max(d.sx, mx);
      const y1 = Math.max(d.sy, my);
      const hits = store.project.layers
        .filter((l) => l.visible && !l.locked)
        .filter((l) => {
          const b = layerAabb(l);
          return b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0;
        })
        .map((l) => l.id);
      store.select([...new Set([...d.base, ...hits])]);
      this.invalidate();
      return;
    }

    if (d.kind === 'guide') {
      let pos = d.axis === 'x' ? mx : my;
      this.smart = [];
      if (snapOn) {
        // The nearest line is highlighted as the guide approaches it, and the guide snaps onto it
        // once within the snap distance.
        const t = d.axis === 'x' ? d.targets.x : d.targets.y;
        const near = t.filter((x) => x.kind !== 'guide' && Math.abs(x.pos - pos) < this.snapThreshold() * APPROACH).sort((a, b) => Math.abs(a.pos - pos) - Math.abs(b.pos - pos))[0];
        if (near) {
          const hits = t.filter((x) => x.kind !== 'guide' && Math.abs(x.pos - near.pos) < 1e-3);
          this.smart = [{ axis: d.axis, pos: near.pos, from: Math.min(...hits.map((h) => h.from)), to: Math.max(...hits.map((h) => h.to)), kind: near.kind, centre: hits.some((h) => h.centre) }];
          if (Math.abs(near.pos - pos) < this.snapThreshold()) pos = near.pos;
        }
      }
      this.invalidate();
      pos = Math.round(pos * 100) / 100;
      store.edit(
        (p) => {
          const g = p.guides.find((x) => x.id === d.id);
          if (g) g.pos = pos;
        },
        { history: false },
      );
      this.canvas.style.cursor = d.axis === 'x' ? 'col-resize' : 'row-resize';
      return;
    }

    if (d.kind === 'move') {
      let dx = mx - d.sx;
      let dy = my - d.sy;
      if (!d.moved && Math.hypot(dx, dy) * this.zoom < 2) return;
      d.moved = true;
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      const layers = store.project.layers.filter((l) => d.orig.has(l.id));
      const boxes = layers.map((l) => {
        const o = d.orig.get(l.id)!;
        const b = layerAabb(l);
        return { x: b.x - l.x + o.x + dx, y: b.y - l.y + o.y + dy, w: b.w, h: b.h };
      });
      const u = unionRect(boxes);
      this.smart = [];
      if (u && snapOn) {
        const snap = snapRect(u, d.targets, this.snapThreshold(), { x: !e.shiftKey || dx !== 0, y: !e.shiftKey || dy !== 0 });
        dx += snap.dx;
        dy += snap.dy;
        this.smart = snap.lines;
      }
      store.edit(
        (p) => {
          for (const l of p.layers) {
            const o = d.orig.get(l.id);
            if (o) {
              l.x = o.x + dx;
              l.y = o.y + dy;
            }
          }
        },
        { history: false },
      );
      return;
    }

    if (d.kind === 'rotate') {
      const l = store.project.layers.find((x) => x.id === d.id);
      if (!l) return;
      const a = Math.atan2(my - l.y, mx - l.x);
      let r = d.orig + ((a - d.start) * 180) / Math.PI;
      if (e.shiftKey) r = Math.round(r / 15) * 15;
      else if (snapOn) {
        const near = Math.round(r / 45) * 45;
        if (Math.abs(near - r) < 2.5) r = near;
      }
      r = ((((r + 180) % 360) + 360) % 360) - 180;
      store.edit(
        (p) => {
          const t = p.layers.find((x) => x.id === d.id);
          if (t) t.rotation = Math.round(r * 100) / 100;
        },
        { history: false },
      );
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (d.kind === 'resize') {
      const o = d.orig;
      const size = layerSize(o);
      let px = mx;
      let py = my;
      this.smart = [];
      const axisAligned = Math.abs(((o.rotation % 90) + 90) % 90) < 0.01;
      if (snapOn && axisAligned) {
        const s = snapEdges(d.hx ? [px] : [], d.hy ? [py] : [], d.targets, this.snapThreshold());
        if (s.dx != null) px += s.dx;
        if (s.dy != null) py += s.dy;
      }
      const [lx, ly] = toLocal(o, px, py);
      const ax = (-d.hx * size.w) / 2;
      const ay = (-d.hy * size.h) / 2;
      let nw = d.hx ? Math.max(0.5, d.hx * (lx - ax)) : size.w;
      let nh = d.hy ? Math.max(0.5, d.hy * (ly - ay)) : size.h;
      const corner = d.hx !== 0 && d.hy !== 0;
      // A text side handle sets the wrap width; the top edge stays put as the lines re-flow.
      const wrapping = o.type === 'text' && !corner;
      if (wrapping) {
        nw = Math.max(2, nw);
        nh = measureText({ ...o, wrap: nw }).h;
      }
      const keepAspect = !wrapping && (o.type === 'text' || (corner && (o.type === 'image' ? !e.shiftKey : e.shiftKey)));
      if (keepAspect) {
        const s = corner ? Math.max(nw / size.w, nh / size.h) : d.hx ? nw / size.w : nh / size.h;
        nw = size.w * s;
        nh = size.h * s;
      }
      const ncx = d.hx ? ax + (d.hx * nw) / 2 : 0;
      const ncy = d.hy ? ay + (d.hy * nh) / 2 : wrapping ? (nh - size.h) / 2 : 0;
      const c = Math.cos(rad(o.rotation));
      const s = Math.sin(rad(o.rotation));
      const cx = o.x + ncx * c - ncy * s;
      const cy = o.y + ncx * s + ncy * c;
      store.edit(
        (p) => {
          const t = p.layers.find((x) => x.id === d.id);
          if (!t) return;
          t.x = cx;
          t.y = cy;
          if (t.type === 'text' && o.type === 'text') {
            if (wrapping) t.wrap = Math.round(nw * 10) / 10;
            else {
              t.size = Math.max(1, Math.round(o.size * (nw / size.w) * 10) / 10);
              if (o.wrap != null) t.wrap = Math.round(o.wrap * (t.size / o.size) * 10) / 10;
            }
          }
          else if (t.type !== 'text') {
            t.w = nw;
            t.h = nh;
          }
        },
        { history: false },
      );
      if (axisAligned) {
        const l = useStore.getState().project.layers.find((x) => x.id === d.id);
        if (l) this.smart = matchingLines(layerAabb(l), d.targets).filter((x) => x.axis === 'x' ? d.hx !== 0 : d.hy !== 0);
      }
    }
  };

  private onUp = (e: PointerEvent) => {
    const d = this.drag;
    this.drag = null;
    this.smart = [];
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    if (d?.kind === 'guide') {
      const [sx, sy] = this.local(e);
      // Dropping a guide back on its ruler removes it
      if ((d.axis === 'x' && sx < RULER) || (d.axis === 'y' && sy < RULER)) {
        useStore.getState().edit((p) => {
          p.guides = p.guides.filter((g) => g.id !== d.id);
        }, { history: !d.isNew });
      }
    }
    if (d?.kind === 'pan') this.canvas.style.cursor = this.spaceDown ? 'grab' : 'default';
    this.invalidate();
  };

  private onLeave = () => {
    this.pointer = null;
    this.hover = null;
    this.invalidate();
  };

  private onDblClick = (e: MouseEvent) => {
    const [sx, sy] = this.local(e);
    const g = this.hitGuide(sx, sy);
    if (g) {
      // The net editor shows a box for typing the guide's exact position.
      window.dispatchEvent(new CustomEvent('boxart:edit-guide', { detail: { id: g.id, x: sx, y: sy } }));
      return;
    }
    const [mx, my] = this.toMm(sx, sy);
    const l = this.hitLayerAt(mx, my);
    if (l?.type === 'text') window.dispatchEvent(new CustomEvent('boxart:edit-text', { detail: l.id }));
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const [sx, sy] = this.local(e);
    if (e.ctrlKey || e.metaKey) {
      this.zoomBy(Math.exp(-e.deltaY * 0.01), sx, sy);
    } else {
      this.ox -= e.deltaX;
      this.oy -= e.deltaY;
      this.invalidate();
    }
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.code !== 'Space') return;
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const down = e.type === 'keydown';
    if (down) e.preventDefault();
    if (this.spaceDown !== down) {
      this.spaceDown = down;
      this.canvas.style.cursor = down ? 'grab' : 'default';
    }
  };

  private onDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };

  private onDrop = async (e: DragEvent) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    const [sx, sy] = this.local(e);
    const [mx, my] = this.toMm(sx, sy);
    for (const f of files) await addImageFile(f, mx, my);
  };
}

/**
 * Imports an image file as an asset and places it on the face under (x, y), fitted within it, at
 * the top of the layers. Resolves with the new layer's id.
 */
export async function addImageFile(file: File, x?: number, y?: number): Promise<string> {
  const store = useStore.getState();
  const dataUrl = await readFileAsDataUrl(file);
  const img = new Image();
  // The load event rather than img.decode(), which Chrome can hold back while the tab is hidden.
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error(`${file.name} could not be read as an image.`));
    img.src = dataUrl;
  });
  const asset: Asset = { id: uid('a'), name: file.name, kind: 'image', dataUrl };
  store.addAsset(asset);
  const L = netLayout(store.project.box);
  const face = x != null && y != null ? faceAt(L, x, y) : 'front';
  const r = L.panels[face ?? 'front'];
  const aspect = img.naturalWidth / img.naturalHeight;
  let w = r.w * 0.8;
  let h = w / aspect;
  if (h > r.h * 0.8) {
    h = r.h * 0.8;
    w = h * aspect;
  }
  const layer = newImage(asset.id, file.name.replace(/\.[^.]+$/, ''), x ?? r.x + r.w / 2, y ?? r.y + r.h / 2, w, h);
  store.edit((p) => {
    p.layers.push(layer);
  });
  store.select([layer.id]);
  return layer.id;
}

/**
 * Calls `tick` for each ruler mark between `from` and `to` (mm). Marks are spaced from the origin
 * each stretch of ruler belongs to, and labelled with the distance from it; a stretch runs from
 * one origin to the next, the first extending back before the net.
 */
function rulerTicks(origins: number[], from: number, to: number, minor: number, major: number, tick: (v: number, label: number, isMajor: boolean) => void) {
  origins.forEach((o, i) => {
    const start = i === 0 ? -Infinity : o;
    const end = i === origins.length - 1 ? Infinity : origins[i + 1];
    const a = Math.max(start, from);
    const b = Math.min(end, to);
    if (a > b) return;
    for (let k = Math.ceil((a - o) / minor - 1e-6); ; k++) {
      const v = o + k * minor;
      // The next stretch draws the mark at its own origin.
      if (v > b + 1e-6 || v >= end - 1e-6) break;
      const d = k * minor;
      tick(v, Math.round(d), Math.abs(d / major - Math.round(d / major)) < 1e-6);
    }
  });
}
