import { BoxGeometry, Mesh, MeshPhysicalMaterial, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture } from 'three/webgpu';
import type { Project, SurfaceSpec, SurfaceTexture } from '../types';
import { BUNDLED_TEXTURES } from '../defaults';
import { textureFiles } from '../lib/polyhaven';


const THICKNESS: Record<SurfaceSpec['type'], number> = { none: 0, texture: 0.03 };

/** Height of the top of the surface the box stands on, in metres. */
export function surfaceHeight(p: Project) {
  return THICKNESS[p.surface.type];
}

/** Footprint of the tabletop in metres; generous enough to fill the foreground of most framings. */
function surfaceSize(p: Project): [number, number] {
  const longest = Math.max(p.box.width, p.box.height, p.box.depth) / 1000;
  return [Math.max(1.2, longest * 7), Math.max(1.6, longest * 9)];
}

const textureCache = new Map<string, { map: Texture; normal: Texture; rough: Texture | null }>();
const loadListeners = new Set<() => void>();

/** Called when a surface texture finishes loading, so the path tracer can re-read materials. */
export function onSurfaceTextureLoaded(fn: () => void) {
  loadListeners.add(fn);
  return () => loadListeners.delete(fn);
}

function emptyTexture(srgb: boolean) {
  const tex = new Texture();
  tex.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

async function fill(tex: Texture, src: string | Blob) {
  const img = new Image();
  const url = typeof src === 'string' ? src : URL.createObjectURL(src);
  img.src = url;
  try {
    await img.decode();
  } finally {
    if (typeof src !== 'string') URL.revokeObjectURL(url);
  }
  tex.image = img;
  tex.needsUpdate = true;
}

/**
 * The maps for a texture. The bundled woods load from public/textures/wood at 2K; anything else
 * is downloaded from Poly Haven (and kept in IndexedDB). The textures are returned at once and
 * filled in when their images arrive.
 */
function surfaceTextures(t: SurfaceTexture) {
  const bundled = BUNDLED_TEXTURES[t.id] && t.resolution === '2k';
  const key = `${t.id}:${t.resolution}`;
  let out = textureCache.get(key);
  if (!out) {
    const entry = { map: emptyTexture(true), normal: emptyTexture(false), rough: emptyTexture(false) as Texture | null };
    out = entry;
    textureCache.set(key, entry);
    const done = () => loadListeners.forEach((fn) => fn());
    let job: Promise<unknown>;
    if (bundled) {
      const base = `${import.meta.env.BASE_URL}textures/wood/${t.id}/`;
      job = Promise.all([fill(entry.map, base + 'diff.jpg'), fill(entry.normal, base + 'nor.jpg'), fill(entry.rough!, base + 'rough.jpg')]);
    } else {
      job = textureFiles(t.id, t.resolution).then((f) => {
        if (!f.rough) entry.rough = null;
        return Promise.all([fill(entry.map, f.diffuse), f.normal && fill(entry.normal, f.normal), f.rough && entry.rough && fill(entry.rough, f.rough)]);
      });
    }
    job.then(done, (e) => {
      console.warn(`The ${t.name} texture could not be loaded`, e);
      textureCache.delete(key); // try again next time the surface is built
    });
  }
  return out;
}

function material(s: SurfaceSpec, w: number, d: number): MeshPhysicalMaterial {
  const t = surfaceTextures(s.texture);
  const [sw, sd] = s.texture.size.map((mm) => Math.max(50, mm) / 1000);
  for (const tex of [t.map, t.normal, t.rough]) tex?.repeat.set(w / sw, d / sd);
  // A thin satin varnish over the scanned surface
  return new MeshPhysicalMaterial({
    map: t.map,
    normalMap: t.normal,
    roughnessMap: t.rough,
    roughness: t.rough ? 1 : 0.6,
    metalness: 0,
    clearcoat: 0.25,
    clearcoatRoughness: 0.3,
  });
}

/** Builds the tabletop the box stands on, or null for none. Its top face sits at `surfaceHeight`. */
export function createSurface(p: Project): Mesh | null {
  const s = p.surface;
  if (s.type === 'none') return null;
  const t = THICKNESS[s.type];
  const [w, d] = surfaceSize(p);
  const mesh = new Mesh(new BoxGeometry(w, t, d), material(s, w, d));
  // The back edge sits a little behind the box; the rest runs forward under the camera.
  const behind = Math.max(0.25, (Math.max(p.box.width, p.box.depth) / 1000) * 1.5);
  mesh.position.set(0, t / 2, d / 2 - behind);
  mesh.updateMatrixWorld(true);
  return mesh;
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
