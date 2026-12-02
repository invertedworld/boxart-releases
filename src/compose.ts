import type { Asset, Layer, Project } from './types';
import { FACE_IDS } from './types';
import { BLEED, netLayout, type NetLayout } from './net';
import { drawLayer, layerAabb } from './editor/draw';
import { boxTextureImages, fillWithTexture } from './editor/boxTexture';
import { coatFromShine, FINISHES, FOILS, inkRoughness, STOCKS } from './materials';

/**
 * Composites the net artwork into the set of physically based texture maps used by the 3D box.
 * All maps share one layout: the net plus a bleed margin, at `ppm` pixels per millimetre.
 */
/** Height of a spot gloss film, as a fraction of the full emboss depth (about 0.04 mm). */
const SPOT_GLOSS_RELIEF = 0.1;

export interface ComposedMaps {
  ppm: number;
  layout: NetLayout;
  /** Width and height of the textured area in mm (net plus bleed on all sides). */
  widthMm: number;
  heightMm: number;
  color: HTMLCanvasElement; // sRGB albedo
  orm: HTMLCanvasElement; // G = roughness, B = metalness
  coat: HTMLCanvasElement; // R = clear coat, G = clear coat roughness
  irid: HTMLCanvasElement; // R = iridescence
  normal: HTMLCanvasElement; // tangent-space normal map
  hasIridescence: boolean;
  /** Increments whenever the normal map is regenerated. */
  normalVersion: number;
}

const MAX_TEXTURE = 4096;

export function texturePpm(project: Project, max = MAX_TEXTURE, cap = 12): number {
  const L = netLayout(project.box);
  const maxMm = Math.max(L.width, L.height) + BLEED * 2;
  return Math.min(cap, max / maxMm);
}

function canvas(w: number, h: number, existing?: HTMLCanvasElement) {
  const c = existing ?? document.createElement('canvas');
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

let noiseTile: HTMLCanvasElement | null = null;
let noiseField: Float32Array | null = null;
const NOISE = 256;

/** Tileable fibre noise: a few octaves of smoothed random values. */
function getNoise() {
  if (noiseField && noiseTile) return { tile: noiseTile, field: noiseField };
  const N = NOISE;
  const field = new Float32Array(N * N);
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const octave = (cells: number, amp: number) => {
    const g = new Float32Array(cells * cells).map(() => rnd() * 2 - 1);
    const at = (x: number, y: number) => g[((y + cells) % cells) * cells + ((x + cells) % cells)];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const fx = (x / N) * cells;
        const fy = (y / N) * cells;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        let tx = fx - x0;
        let ty = fy - y0;
        tx = tx * tx * (3 - 2 * tx);
        ty = ty * ty * (3 - 2 * ty);
        const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
        const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
        field[y * N + x] += (a + (b - a) * ty) * amp;
      }
    }
  };
  octave(128, 0.5);
  octave(64, 0.3);
  octave(32, 0.15);
  octave(8, 0.1);
  // Elongated fibres: a little directional streaking
  const streak = new Float32Array(N * N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      let s = 0;
      for (let k = -3; k <= 3; k++) s += field[y * N + ((x + k + N) % N)];
      streak[y * N + x] = s / 7;
    }
  for (let i = 0; i < field.length; i++) field[i] = field[i] * 0.6 + streak[i] * 0.4;

  const tile = document.createElement('canvas');
  tile.width = tile.height = N;
  const ctx = tile.getContext('2d')!;
  const img = ctx.createImageData(N, N);
  for (let i = 0; i < field.length; i++) {
    const v = Math.max(0, Math.min(255, 128 + field[i] * 200));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  noiseTile = tile;
  noiseField = field;
  return { tile, field };
}

function gray(v: number) {
  const n = Math.round(Math.max(0, Math.min(1, v)) * 255);
  return `rgb(${n},${n},${n})`;
}
function rgb(r: number, g: number, b: number) {
  const f = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}

export class Compositor {
  maps: ComposedMaps | null = null;
  private normalKey = '';
  private normalVersion = 0;
  private scratch = document.createElement('canvas');

  compose(project: Project, assets: Record<string, Asset>, ppm = texturePpm(project), print = false): ComposedMaps {
    const layout = netLayout(project.box);
    const widthMm = layout.width + BLEED * 2;
    const heightMm = layout.height + BLEED * 2;
    const W = Math.max(1, Math.round(widthMm * ppm));
    const H = Math.max(1, Math.round(heightMm * ppm));
    const prev = this.maps;
    const color = canvas(W, H, prev?.color);
    const [mw, mh] = print ? [1, 1] : [W, H];
    const orm = canvas(mw, mh, prev?.orm);
    const coat = canvas(mw, mh, prev?.coat);
    const irid = canvas(mw, mh, prev?.irid);
    const normal = canvas(mw, mh, prev?.normal);

    const stock = STOCKS[project.box.stock];
    const finish = FINISHES[project.box.finish];
    const baseRough = project.box.finish === 'uncoated' ? stock.roughness : inkRoughness(finish.roughness, project.box.shine);
    const layers = project.layers.filter((l) => l.visible);

    const setup = (c: HTMLCanvasElement) => {
      const ctx = c.getContext('2d', { willReadFrequently: c === normal })!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.filter = 'none';
      ctx.setTransform(ppm, 0, 0, ppm, BLEED * ppm, BLEED * ppm);
      return ctx;
    };

    const withClip = (ctx: CanvasRenderingContext2D, l: Layer, fn: () => void) => {
      if (l.clip) {
        const r = layout.panels[l.clip];
        ctx.save();
        ctx.beginPath();
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.clip();
        fn();
        ctx.restore();
      } else fn();
    };

    /* ----- colour ----- */
    const cc = setup(color);
    cc.fillStyle = stock.board;
    cc.fillRect(-BLEED, -BLEED, widthMm, heightMm);
    for (const id of FACE_IDS) {
      const r = layout.panels[id];
      cc.fillStyle = project.faces[id].bg;
      cc.fillRect(r.x - BLEED, r.y - BLEED, r.w + BLEED * 2, r.h + BLEED * 2);
    }
    for (const id of FACE_IDS) {
      const r = layout.panels[id];
      cc.fillStyle = project.faces[id].bg;
      cc.fillRect(r.x, r.y, r.w, r.h);
    }
    // A texture covering the box replaces the face colours, as one sheet across the whole net.
    const tex = project.boxTexture;
    const texImages = tex ? boxTextureImages(tex) : null;
    if (tex && texImages) fillWithTexture(cc, texImages.color, tex, -BLEED, -BLEED, widthMm, heightMm);
    const foilLayers: Layer[] = [];
    for (const l of layers) {
      if (l.finish === 'foil') {
        foilLayers.push(l);
        withClip(cc, l, () => drawLayer(cc, l, assets, ppm, { solid: FOILS[l.foil].color }));
      } else {
        withClip(cc, l, () => drawLayer(cc, l, assets, ppm));
      }
    }
    // Ink printed on a coloured substrate takes on its colour; foil sits on top and does not.
    if (print) return { ...(this.maps = { ppm, layout, widthMm, heightMm, color, orm, coat, irid, normal, hasIridescence: false, normalVersion: 0 }) };
    if (stock.tint.toLowerCase() !== '#ffffff') {
      cc.globalCompositeOperation = 'multiply';
      cc.fillStyle = stock.tint;
      cc.fillRect(-BLEED, -BLEED, widthMm, heightMm);
      cc.globalCompositeOperation = 'source-over';
      for (const l of foilLayers) withClip(cc, l, () => drawLayer(cc, l, assets, ppm, { solid: FOILS[l.foil].color }));
    }
    // Fibre mottling
    const fibre = project.box.grain * stock.fibre;
    if (fibre > 0) {
      const { tile } = getNoise();
      cc.save();
      cc.setTransform(1, 0, 0, 1, 0, 0);
      cc.globalCompositeOperation = 'overlay';
      cc.globalAlpha = Math.min(0.5, 0.12 * fibre);
      cc.fillStyle = cc.createPattern(tile, 'repeat')!;
      cc.fillRect(0, 0, W, H);
      cc.restore();
    }
    // Edge wear: board shows through where the print cracks along the folds and edges.
    if (project.box.wear > 0) this.drawWear(cc, layout, project.box.wear, stock.board, ppm);

    /* ----- roughness / metalness ----- */
    const oc = setup(orm);
    oc.fillStyle = rgb(0, baseRough, 0);
    oc.fillRect(-BLEED, -BLEED, widthMm, heightMm);
    // The texture's own roughness, where the box is not coated with a finish that levels it.
    if (tex && texImages?.rough && project.box.finish === 'uncoated') fillWithTexture(oc, texImages.rough, tex, -BLEED, -BLEED, widthMm, heightMm);
    for (const l of layers) {
      // Spot gloss levels the ink beneath it; spot matte roughens it.
      const col =
        l.finish === 'foil' ? rgb(0, l.foilRoughness, 1) : l.finish === 'gloss' ? rgb(0, 0.1, 0) : l.finish === 'matte' ? rgb(0, 0.78, 0) : rgb(0, baseRough, 0);
      withClip(oc, l, () => drawLayer(oc, l, assets, ppm, { solid: col }));
    }

    /* ----- clear coat ----- */
    const kc = setup(coat);
    const coatSpec = coatFromShine(project.box.shine);
    kc.fillStyle = rgb(coatSpec.clearcoat, coatSpec.roughness, 0);
    kc.fillRect(-BLEED, -BLEED, widthMm, heightMm);
    for (const l of layers) {
      if (l.finish === 'gloss') withClip(kc, l, () => drawLayer(kc, l, assets, ppm, { solid: rgb(1, 0.04, 0) }));
      else if (l.finish === 'foil' || l.finish === 'matte') withClip(kc, l, () => drawLayer(kc, l, assets, ppm, { solid: rgb(0, 0.5, 0) }));
    }

    /* ----- iridescence ----- */
    const ic = setup(irid);
    ic.fillStyle = '#000';
    ic.fillRect(-BLEED, -BLEED, widthMm, heightMm);
    let hasIridescence = false;
    for (const l of layers) {
      if (l.finish === 'foil' && l.foil === 'holo') {
        hasIridescence = true;
        withClip(ic, l, () => drawLayer(ic, l, assets, ppm, { solid: '#fff' }));
      } else if (hasIridescence) {
        withClip(ic, l, () => drawLayer(ic, l, assets, ppm, { solid: '#000' }));
      }
    }

    /* ----- normal map (cached; depends only on relief layers and surface settings) ----- */
    // Spot gloss is a raised film of varnish, so it joins the relief as a very slight emboss.
    const reliefLayers = layers.filter((l) => l.relief !== 'none' || l.finish === 'gloss');
    const key = JSON.stringify([
      W,
      H,
      ppm,
      project.box.stock,
      project.box.grain,
      project.box.width,
      project.box.height,
      project.box.depth,
      reliefLayers.map((l) => [l, layerAabb(l), l.type === 'image' ? !!assets[l.asset] : 0]),
    ]);
    if (key !== this.normalKey || !prev) {
      this.buildNormal(project, assets, normal, reliefLayers, layout, ppm, W, H);
      this.normalKey = key;
      this.normalVersion++;
    }

    this.maps = { ppm, layout, widthMm, heightMm, color, orm, coat, irid, normal, hasIridescence, normalVersion: this.normalVersion };
    return this.maps;
  }

  private drawWear(ctx: CanvasRenderingContext2D, layout: NetLayout, wear: number, board: string, ppm: number) {
    const { tile } = getNoise();
    // Threshold the noise into ragged specks of board colour.
    const N = NOISE;
    const s = this.scratch;
    s.width = s.height = N;
    const sx = s.getContext('2d')!;
    sx.clearRect(0, 0, N, N);
    sx.drawImage(tile, 0, 0);
    const img = sx.getImageData(0, 0, N, N);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(board.slice(i, i + 2), 16));
    for (let i = 0; i < N * N; i++) {
      const v = img.data[i * 4];
      const a = Math.max(0, Math.min(1, (v - 150 + wear * 60) / 30));
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = a * 255;
    }
    sx.putImageData(img, 0, 0);
    const pattern = ctx.createPattern(s, 'repeat')!;
    pattern.setTransform(new DOMMatrix().scale(0.25 / ppm * 4));
    ctx.save();
    ctx.strokeStyle = pattern;
    ctx.lineWidth = 0.5 + wear * 1.6;
    for (const id of FACE_IDS) {
      const p = layout.panels[id];
      ctx.strokeRect(p.x, p.y, p.w, p.h);
    }
    ctx.restore();
  }

  private buildNormal(
    project: Project,
    assets: Record<string, Asset>,
    out: HTMLCanvasElement,
    reliefLayers: Layer[],
    layout: NetLayout,
    ppm: number,
    W: number,
    H: number,
  ) {
    const stock = STOCKS[project.box.stock];
    // Height in mm, accumulated as float
    const height = new Float32Array(W * H);

    if (reliefLayers.length) {
      const hc = canvas(W, H, this.scratch);
      const ctx = hc.getContext('2d', { willReadFrequently: true })!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.filter = 'none';
      ctx.fillStyle = gray(0.5);
      ctx.fillRect(0, 0, W, H);
      ctx.setTransform(ppm, 0, 0, ppm, BLEED * ppm, BLEED * ppm);
      ctx.filter = `blur(${Math.max(0.5, 0.25 * ppm)}px)`;
      for (const l of reliefLayers) {
        const v = l.relief === 'none' ? 0.5 + 0.5 * SPOT_GLOSS_RELIEF : 0.5 + (l.relief === 'emboss' ? 0.5 : -0.5) * l.reliefDepth;
        const draw = () => drawLayer(ctx, l, assets, ppm, { solid: gray(v) });
        if (l.clip) {
          const r = layout.panels[l.clip];
          ctx.save();
          ctx.beginPath();
          ctx.rect(r.x, r.y, r.w, r.h);
          ctx.clip();
          draw();
          ctx.restore();
        } else draw();
      }
      ctx.filter = 'none';
      const data = ctx.getImageData(0, 0, W, H).data;
      const RELIEF_MM = 0.45; // full-depth emboss height
      for (let i = 0; i < W * H; i++) height[i] = ((data[i * 4] - 127.5) / 127.5) * RELIEF_MM;
    }

    // Fibre texture and corrugation
    const { field } = getNoise();
    const grainAmp = 0.012 * project.box.grain * stock.fibre;
    const flute = stock.flute;
    const fluteAmp = flute > 0 ? 0.05 : 0;
    for (let y = 0; y < H; y++) {
      const ny = (y % NOISE) * NOISE;
      for (let x = 0; x < W; x++) {
        let h = height[y * W + x] + field[ny + (x % NOISE)] * grainAmp;
        if (fluteAmp) h += Math.sin(((x / ppm) * Math.PI * 2) / flute) * fluteAmp;
        height[y * W + x] = h;
      }
    }

    const ctx = out.getContext('2d')!;
    const img = ctx.createImageData(W, H);
    const d = img.data;
    const scale = ppm / 2; // central difference over two pixels, mm -> slope
    for (let y = 0; y < H; y++) {
      const y0 = y > 0 ? y - 1 : y;
      const y1 = y < H - 1 ? y + 1 : y;
      for (let x = 0; x < W; x++) {
        const x0 = x > 0 ? x - 1 : x;
        const x1 = x < W - 1 ? x + 1 : x;
        const dx = (height[y * W + x1] - height[y * W + x0]) * scale;
        const dy = (height[y1 * W + x] - height[y0 * W + x]) * scale;
        // Textures are uploaded without flipY, so texture v runs down the canvas like the rows.
        let nx = -dx;
        let ny = -dy;
        const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        nx *= inv;
        ny *= inv;
        const i = (y * W + x) * 4;
        d[i] = (nx * 0.5 + 0.5) * 255;
        d[i + 1] = (ny * 0.5 + 0.5) * 255;
        d[i + 2] = (inv * 0.5 + 0.5) * 255;
        d[i + 3] = 255;
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.putImageData(img, 0, 0);
  }
}

/** Renders the flat print file (artwork with bleed) at the requested resolution. */
export function composePrint(project: Project, assets: Record<string, Asset>, dpi: number): HTMLCanvasElement {
  const ppm = dpi / 25.4;
  const comp = new Compositor();
  const maps = comp.compose({ ...project, box: { ...project.box, grain: 0, wear: 0 } }, assets, ppm);
  return maps.color;
}
