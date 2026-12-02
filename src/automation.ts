/**
 * The interface the Box Art MCP server drives in headless Chrome. It is installed only when the
 * page is opened with `?automation`, and exposed as `window.boxartAutomation`. Positions are in
 * millimetres from the top-left corner of a face, as the rulers measure them, and refer to the
 * centre of a layer.
 */
import type { Asset, FaceId, Layer, Project } from './types';
import { FACE_IDS, FACE_NAMES } from './types';
import { useStore } from './store';
import { applySaved, usedAssets, type Saved } from './io';
import { blankProject, BUNDLED_HDRIS, BUNDLED_TEXTURES, bundledHdri, defaultProject, LIGHTING_PRESETS, newImage, newShape, newText, presetLights } from './defaults';
import { faceAt, netLayout } from './net';
import { setBoxDimension } from './actions';
import { FINISHES, FOILS, STOCKS } from './materials';
import { FONTS } from './ui/Inspector';
import { getImage, layerAabb, layerSize, loadImage, registerFontAsset } from './editor/draw';
import { composePrint } from './compose';
import { viewport } from './ui/Viewport3D';
import { renderFinal, renderRaster } from './three/finalRender';
import { finishRender, flattenOnWhite } from './three/postProcess';
import { boxCentreHeight } from './three/viewport';
import { uid } from './lib/util';

const st = () => useStore.getState();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

type Patch = Record<string, unknown>;

function isObject(v: unknown): v is Patch {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Merges `patch` into `target`; arrays and plain values replace what is there. */
function merge(target: Patch, patch: Patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (isObject(v) && isObject(target[k])) merge(target[k] as Patch, v);
    else target[k] = v;
  }
}

function panel(face: FaceId) {
  const r = netLayout(st().project.box).panels[face];
  if (!r) throw new Error(`Unknown face "${face}". Faces are ${FACE_IDS.join(', ')}.`);
  return r;
}

function faceOf(l: Layer): FaceId | null {
  return l.clip ?? faceAt(netLayout(st().project.box), l.x, l.y);
}

function findLayer(p: Project, id: string) {
  const l = p.layers.find((x) => x.id === id || x.name === id);
  if (!l) throw new Error(`No layer has the id or name "${id}".`);
  return l;
}

/** A layer as the MCP server reports it: face-relative position and its size, without asset data. */
function describeLayer(l: Layer) {
  const face = faceOf(l);
  const r = face ? panel(face) : { x: 0, y: 0 };
  const size = layerSize(l);
  const b = layerAabb(l);
  return {
    ...l,
    face,
    x: round(l.x - r.x),
    y: round(l.y - r.y),
    size: { w: round(size.w), h: round(size.h) },
    bounds: { x: round(b.x - r.x), y: round(b.y - r.y), w: round(b.w), h: round(b.h) },
  };
}

const round = (v: number) => Math.round(v * 100) / 100;

/** Places a layer: `face` and face-relative `x`/`y` become net coordinates. */
function place(l: Layer, face: FaceId | undefined, x: number | undefined, y: number | undefined) {
  const f = face ?? faceOf(l) ?? 'front';
  const r = panel(f);
  if (face || x !== undefined) l.x = r.x + (x ?? r.w / 2);
  if (face || y !== undefined) l.y = r.y + (y ?? r.h / 2);
}

async function waitForViewport() {
  for (let i = 0; i < 600 && !viewport; i++) await sleep(50);
  if (!viewport) throw new Error('The 3D view did not start; WebGPU may be unavailable in this browser.');
  return viewport;
}

/** Waits until fonts, images and the environment have loaded and the textures are recomposed. */
async function settle() {
  const v = await waitForViewport();
  const { project, assets } = st();
  await sleep(200);
  await document.fonts.ready;
  await Promise.all(Object.values(assets).filter((a) => a.kind === 'image').map((a) => loadImage(a)));
  await v.content.setEnvironment(project, assets);
  await sleep(400);
  for (let i = 0; i < 3; i++) await frame();
}

function toDataUrl(c: HTMLCanvasElement, format: 'png' | 'jpeg', quality = 0.92) {
  return format === 'jpeg' ? flattenOnWhite(c).toDataURL('image/jpeg', quality) : c.toDataURL('image/png');
}

function scaled(c: HTMLCanvasElement, maxSide: number) {
  const k = Math.min(1, maxSide / Math.max(c.width, c.height));
  if (k === 1) return c;
  const out = document.createElement('canvas');
  out.width = Math.round(c.width * k);
  out.height = Math.round(c.height * k);
  const x = out.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(c, 0, 0, out.width, out.height);
  return out;
}

const api = {
  async ready() {
    await waitForViewport();
    return true;
  },

  /** The values each setting accepts, for the server's tool descriptions and for discovery. */
  options() {
    return {
      faces: FACE_IDS.map((id) => ({ id, name: FACE_NAMES[id] })),
      fonts: FONTS,
      stocks: Object.fromEntries(Object.entries(STOCKS).map(([k, v]) => [k, v.name])),
      finishes: Object.fromEntries(Object.entries(FINISHES).map(([k, v]) => [k, v.name])),
      foils: Object.fromEntries(Object.entries(FOILS).map(([k, v]) => [k, v.name])),
      lightingPresets: Object.fromEntries(Object.entries(LIGHTING_PRESETS).map(([k, v]) => [k, v.name])),
      hdris: BUNDLED_HDRIS,
      surfaceTextures: Object.fromEntries(Object.entries(BUNDLED_TEXTURES).map(([k, v]) => [k, v.name])),
    };
  },

  newProject(example = false, name?: string) {
    const p = example ? defaultProject() : blankProject();
    if (name) p.name = name;
    st().setProject(p, {});
    return api.summary();
  },

  async open(saved: Saved) {
    if (!saved?.project) throw new Error('This file is not a box art project.');
    await applySaved({ project: saved.project, assets: saved.assets ?? {} });
    return api.summary();
  },

  save(): Saved {
    const { project, assets } = st();
    return { project, assets: usedAssets(project, assets) };
  },

  /** The project without embedded asset data, with each face's size and each layer's face. */
  summary() {
    const { project, assets } = st();
    const L = netLayout(project.box);
    return {
      name: project.name,
      box: project.box,
      faces: Object.fromEntries(FACE_IDS.map((id) => [id, { w: L.panels[id].w, h: L.panels[id].h, bg: project.faces[id].bg }])),
      layers: project.layers.map(describeLayer),
      boxTexture: project.boxTexture,
      lights: project.lights,
      environment: project.environment,
      backdrop: project.backdrop,
      surface: project.surface,
      background: project.background,
      camera: project.camera,
      pose: project.pose,
      look: project.look,
      render: project.render,
      assets: Object.values(assets).map((a) => ({ id: a.id, name: a.name, kind: a.kind, family: a.family })),
    };
  },

  setName(name: string) {
    st().edit((p) => void (p.name = name));
  },

  /** Width, height and depth go through the editor's own resize, so artwork stays on its faces. */
  setBox(patch: Partial<Project['box']>) {
    for (const k of ['width', 'height', 'depth'] as const) if (patch[k] !== undefined) setBoxDimension(k, patch[k]!);
    const { width: _w, height: _h, depth: _d, ...rest } = patch;
    if (rest.finish && rest.shine === undefined) rest.shine = FINISHES[rest.finish]?.shine;
    st().edit((p) => merge(p.box as unknown as Patch, rest as Patch));
    return st().project.box;
  },

  setFaceColours(colours: Partial<Record<FaceId | 'all', string>>) {
    st().edit((p) => {
      for (const id of FACE_IDS) {
        const c = colours[id] ?? colours.all;
        if (c) p.faces[id].bg = c;
      }
    });
  },

  async addLayer(spec: Patch & { type: Layer['type']; face?: FaceId; x?: number; y?: number; dataUrl?: string; fileName?: string }) {
    const { type, face, x, y, dataUrl, fileName, ...props } = spec;
    let layer: Layer;
    if (type === 'text') layer = newText(0, 0);
    else if (type === 'rect' || type === 'ellipse') layer = newShape(type, 0, 0);
    else if (type === 'image') {
      if (!dataUrl) throw new Error('An image layer needs image data.');
      const asset: Asset = { id: uid('a'), name: fileName ?? 'Image', kind: 'image', dataUrl };
      st().addAsset(asset);
      const img = await loadImage(asset);
      if (!img) throw new Error('The image could not be decoded.');
      const r = panel(face ?? 'front');
      const aspect = img.naturalWidth / img.naturalHeight;
      let w = typeof props.w === 'number' ? props.w : undefined;
      let h = typeof props.h === 'number' ? props.h : undefined;
      if (w === undefined && h === undefined) w = Math.min(r.w * 0.6, r.h * 0.6 * aspect);
      if (w === undefined) w = h! * aspect;
      if (h === undefined) h = w / aspect;
      layer = newImage(asset.id, fileName ?? 'Image', 0, 0, w, h);
      delete props.w;
      delete props.h;
    } else throw new Error(`Unknown layer type "${type}".`);
    merge(layer as unknown as Patch, props);
    place(layer, face ?? 'front', x, y);
    st().edit((p) => void p.layers.push(layer));
    return describeLayer(layer);
  },

  updateLayer(id: string, spec: Patch & { face?: FaceId; x?: number; y?: number }) {
    const { face, x, y, id: _id, type: _type, ...props } = spec;
    let out: Layer | null = null;
    st().edit((p) => {
      const l = findLayer(p as Project, id);
      merge(l as unknown as Patch, props);
      place(l, face, x, y);
      out = { ...l };
    });
    return describeLayer(out!);
  },

  removeLayer(id: string) {
    st().edit((p) => {
      const l = findLayer(p as Project, id);
      p.layers = p.layers.filter((x) => x !== l);
    });
  },

  /** Moves a layer to the front (drawn last) or the back of the stack. */
  arrangeLayer(id: string, to: 'front' | 'back' | 'forward' | 'backward') {
    st().edit((p) => {
      const l = findLayer(p as Project, id);
      const i = p.layers.indexOf(l);
      p.layers.splice(i, 1);
      const j = to === 'front' ? p.layers.length : to === 'back' ? 0 : to === 'forward' ? Math.min(p.layers.length, i + 1) : Math.max(0, i - 1);
      p.layers.splice(j, 0, l);
    });
  },

  async addFont(dataUrl: string, family: string, fileName?: string) {
    const asset: Asset = { id: uid('a'), name: fileName ?? family, kind: 'font', dataUrl, family };
    await registerFontAsset(asset);
    st().addAsset(asset);
    return family;
  },

  /**
   * Merges settings into the scene: camera, pose, look, environment, backdrop, surface,
   * background, render, boxTexture and lights. `lightingPreset` replaces the lights with a
   * preset; `hdri` and `surfaceTexture` choose a bundled HDRI or tabletop texture by id;
   * `backgroundPhoto` (a data URL) sets a background photograph.
   */
  async setScene(patch: Patch & { lightingPreset?: string; hdri?: string; surfaceTexture?: string; backgroundPhoto?: string }) {
    const { lightingPreset, hdri, surfaceTexture, backgroundPhoto, ...rest } = patch;
    if (lightingPreset && !LIGHTING_PRESETS[lightingPreset]) throw new Error(`Unknown lighting preset "${lightingPreset}".`);
    let photoId: string | null = null;
    if (backgroundPhoto) {
      const asset: Asset = { id: uid('a'), name: 'Background photo', kind: 'image', dataUrl: backgroundPhoto };
      st().addAsset(asset);
      await loadImage(asset);
      photoId = asset.id;
    }
    st().edit((p) => {
      const allowed = ['camera', 'pose', 'look', 'environment', 'backdrop', 'surface', 'background', 'render', 'boxTexture', 'lights', 'animation'];
      for (const [k, v] of Object.entries(rest)) {
        if (!allowed.includes(k)) throw new Error(`"${k}" is not a scene setting. Use one of ${allowed.join(', ')}.`);
        const t = (p as unknown as Patch)[k];
        if (isObject(v) && isObject(t)) merge(t, v);
        else (p as unknown as Patch)[k] = v;
      }
      if (lightingPreset) p.lights = presetLights(lightingPreset);
      if (hdri) p.environment = { ...p.environment, mode: 'polyhaven', polyhaven: bundledHdri(hdri) };
      if (surfaceTexture) {
        const t = BUNDLED_TEXTURES[surfaceTexture];
        if (!t) throw new Error(`Unknown surface texture "${surfaceTexture}".`);
        p.surface = { type: 'texture', texture: { ...t, resolution: '2k' } };
      }
      if (photoId) p.background = { ...p.background, mode: 'photo', photo: photoId };
    });
    return api.summary();
  },

  /**
   * Points the camera at the middle of the box from a direction: azimuth 0 looks at the front,
   * positive azimuths move round to the right; elevation is in degrees above the box's centre,
   * distance in metres.
   */
  setCameraView(o: { azimuth?: number; elevation?: number; distance?: number; focal?: number; fStop?: number }) {
    const p = st().project;
    const target: [number, number, number] = [0, boxCentreHeight(p), 0];
    const [px, py, pz] = p.camera.position;
    const dx = px - target[0];
    const dy = py - target[1];
    const dz = pz - target[2];
    const dist0 = Math.hypot(dx, dy, dz);
    const az = ((o.azimuth ?? (Math.atan2(dx, dz) * 180) / Math.PI) * Math.PI) / 180;
    const el = ((o.elevation ?? (Math.asin(dy / dist0) * 180) / Math.PI) * Math.PI) / 180;
    const d = o.distance ?? dist0;
    const position: [number, number, number] = [target[0] + d * Math.sin(az) * Math.cos(el), target[1] + d * Math.sin(el), target[2] + d * Math.cos(az) * Math.cos(el)];
    st().edit((q) => {
      q.camera = { ...q.camera, position, target, ...(o.focal !== undefined && { focal: o.focal }), ...(o.fStop !== undefined && { fStop: o.fStop }) };
    });
    return st().project.camera;
  },

  /**
   * Renders the folded box. Settings not given come from the project's render settings.
   * Returns the full image and a preview no larger than `previewSize` pixels, as data URLs.
   */
  async render(o: { engine?: 'path' | 'raster'; width?: number; height?: number; samples?: number; bounces?: number; denoise?: number; format?: 'png' | 'jpeg'; previewSize?: number } = {}) {
    const v = await waitForViewport();
    const { previewSize = 1024, ...settings } = o;
    const clean = Object.fromEntries(Object.entries(settings).filter(([, x]) => x !== undefined));
    st().edit((p) => void (p.render = { ...p.render, ...clean }));
    await settle();
    const { project, assets } = st();
    if (project.render.engine === 'path' && !v.pathTracer) throw new Error('Path tracing needs WebGPU, which this browser does not provide. Use the raster engine.');
    const ac = new AbortController();
    const started = performance.now();
    v.paused = true;
    try {
      const raw = await (project.render.engine === 'raster' ? renderRaster : renderFinal)(v.content, project, () => undefined, ac.signal);
      const out = finishRender(raw, project, assets);
      return {
        width: out.width,
        height: out.height,
        engine: project.render.engine,
        seconds: Math.round((performance.now() - started) / 100) / 10,
        image: toDataUrl(out, project.render.format),
        preview: toDataUrl(scaled(out, previewSize), 'jpeg', 0.85),
      };
    } finally {
      v.paused = false;
      v.invalidate();
    }
  },

  /** The flat print file (the net with bleed) at `dpi`, and a smaller preview. */
  async print(dpi = 300, previewSize = 1600) {
    await settle();
    const { project, assets } = st();
    for (const l of project.layers) if (l.type === 'image') getImage(assets[l.asset]);
    const c = composePrint(project, assets, dpi);
    return { width: c.width, height: c.height, image: c.toDataURL('image/png'), preview: toDataUrl(scaled(c, previewSize), 'jpeg', 0.85) };
  },
};

export type Automation = typeof api;

export function installAutomation() {
  (window as unknown as { boxartAutomation: Automation }).boxartAutomation = api;
}
