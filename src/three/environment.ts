import {
  DataTexture,
  EquirectangularReflectionMapping,
  FloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  RGBAFormat,
  type Texture,
} from 'three/webgpu';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import type { Asset } from '../types';
import { dataUrlToArrayBuffer } from '../lib/util';
import { hdriFile, type PhResolution } from '../lib/polyhaven';
import { BUNDLED_HDRIS } from '../defaults';

/**
 * A neutral photographic studio: a soft grey cyclorama with a broad overhead diffuser and two
 * dim side flats. It supplies ambient fill and gentle reflections; the area lights do the shaping.
 */
export function createStudioEnvironment(): DataTexture {
  const W = 1024;
  const H = 512;
  const data = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const el = ((y + 0.5) / H) * Math.PI - Math.PI / 2; // row 0 looks straight down
    for (let x = 0; x < W; x++) {
      const az = ((x + 0.5) / W) * Math.PI * 2 - Math.PI;
      let r: number, g: number, b: number;
      if (el > 0) {
        const k = Math.pow(Math.sin(el), 0.7);
        r = 0.55 + (0.85 - 0.55) * k;
        g = 0.56 + (0.86 - 0.56) * k;
        b = 0.58 + (0.88 - 0.58) * k;
      } else {
        const k = Math.pow(-Math.sin(el), 0.5);
        r = 0.42 - 0.22 * k;
        g = 0.41 - 0.22 * k;
        b = 0.4 - 0.22 * k;
      }
      // overhead diffuser
      const top = smooth(0.95, 1.2, el);
      // side flats
      const side = smooth(-0.15, 0.1, el) * (1 - smooth(0.6, 0.9, el));
      const flats = side * (bump(az, Math.PI / 2, 0.45) + bump(az, -Math.PI / 2, 0.45)) * 0.9;
      const add = top * 2.2 + flats;
      const i = (y * W + x) * 4;
      data[i] = r + add;
      data[i + 1] = g + add;
      data[i + 2] = b + add;
      data[i + 3] = 1;
    }
  }
  const tex = new DataTexture(data, W, H, RGBAFormat, FloatType);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = LinearSRGBColorSpace;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function smooth(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function bump(a: number, centre: number, width: number) {
  let d = Math.abs(a - centre);
  d = Math.min(d, Math.PI * 2 - d);
  return 1 - smooth(width * 0.6, width, d);
}

function parseHdr(buffer: ArrayBuffer, exr: boolean): Texture {
  const loader = exr ? new EXRLoader() : new HDRLoader();
  loader.setDataType(FloatType);
  const parsed = loader.parse(buffer);
  const tex = new DataTexture(parsed.data as Float32Array, parsed.width, parsed.height, RGBAFormat, FloatType);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = LinearSRGBColorSpace;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

const hdriCache = new Map<string, Promise<Texture>>();

/** Loads an HDRI the user supplied. */
export function loadHdri(asset: Asset): Promise<Texture> {
  let p = hdriCache.get(asset.id);
  if (!p) {
    p = Promise.resolve().then(() => parseHdr(dataUrlToArrayBuffer(asset.dataUrl), asset.name.toLowerCase().endsWith('.exr')));
    hdriCache.set(asset.id, p);
  }
  return p;
}

/**
 * Loads an HDRI from Poly Haven. The bundled studios load from public/hdri at 2K; anything else is
 * downloaded, or read from IndexedDB if it has been downloaded before.
 */
export function loadPolyHavenHdri(id: string, res: PhResolution): Promise<Texture> {
  const key = `polyhaven:${id}:${res}`;
  let p = hdriCache.get(key);
  if (!p) {
    const file = BUNDLED_HDRIS[id] && res === '2k' ? bundledFile(id) : hdriFile(id, res);
    p = file.then((b) => parseHdr(b, false));
    p.catch(() => hdriCache.delete(key));
    hdriCache.set(key, p);
  }
  return p;
}

/**
 * Disposes every loaded HDRI texture. three.js keeps one global cube-map conversion per
 * equirectangular texture, drawn by whichever renderer used it first; a renderer created later
 * would reuse that cube without its pixels and show a black background. Disposing the textures
 * when the 3D view's renderer goes away clears those conversions, and the next renderer loads
 * and converts the HDRIs afresh.
 */
export function clearHdriCache() {
  for (const p of hdriCache.values()) p.then((t) => t.dispose(), () => undefined);
  hdriCache.clear();
}

async function bundledFile(id: string) {
  const r = await fetch(`${import.meta.env.BASE_URL}hdri/${id}.hdr`);
  if (!r.ok) throw new Error(`Could not load the ${id} HDRI.`);
  return r.arrayBuffer();
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
