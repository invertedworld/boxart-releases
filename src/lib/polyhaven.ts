/**
 * Poly Haven HDRIs and textures, fetched from the public API (https://api.polyhaven.com) and its
 * file server, both of which allow cross-origin requests. The API terms require content shown
 * from the live API to be credited to Poly Haven, and each request to identify the software; a
 * browser cannot set its user-agent, but it sends the page address as the Referer. The assets
 * themselves are CC0.
 *
 * Downloaded files are kept in IndexedDB, so each file is fetched once. A project stores only an
 * asset's id and resolution, not its files.
 */
import { createStore, get, set } from 'idb-keyval';

const API = 'https://api.polyhaven.com';

export type PhKind = 'hdris' | 'textures';
export type PhResolution = '1k' | '2k' | '4k';
export const PH_RESOLUTIONS: [PhResolution, string][] = [
  ['1k', '1K'],
  ['2k', '2K'],
  ['4k', '4K'],
];

export interface PhAsset {
  id: string;
  name: string;
  categories: string[];
  tags: string[];
  thumbnail: string;
  downloads: number;
  /** Real-world width and height in millimetres (textures only). */
  dimensions?: [number, number];
}

/** Category filters offered in the browser, in the order shown. */
export const PH_CATEGORIES: Record<PhKind, [string, string][]> = {
  hdris: [
    ['all', 'All'],
    ['studio', 'Studio'],
    ['indoor', 'Indoor'],
    ['outdoor', 'Outdoor'],
    ['urban', 'Urban'],
    ['nature', 'Nature'],
    ['skies', 'Skies'],
    ['night', 'Night'],
  ],
  textures: [
    ['all', 'All'],
    ['wood', 'Wood'],
    ['floor', 'Floor'],
    ['plaster-concrete', 'Plaster and concrete'],
    ['rock', 'Stone'],
    ['tiles', 'Tiles'],
    ['metal', 'Metal'],
    ['fabric', 'Fabric'],
    ['leather', 'Leather'],
  ],
};

async function json(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Poly Haven returned ${r.status}.`);
  return r.json();
}

const lists = new Map<PhKind, Promise<PhAsset[]>>();

/** Every asset of a kind, most downloaded first. Each list is fetched once per session. */
export function listAssets(kind: PhKind): Promise<PhAsset[]> {
  let p = lists.get(kind);
  if (!p) {
    p = json(`${API}/assets?t=${kind}`).then((data: Record<string, Record<string, unknown>>) =>
      Object.entries(data)
        .map(([id, a]) => ({
          id,
          name: String(a.name ?? id),
          categories: (a.categories as string[]) ?? [],
          tags: (a.tags as string[]) ?? [],
          thumbnail: String(a.thumbnail_url ?? `https://cdn.polyhaven.com/asset_img/thumbs/${id}.png?width=256&height=256`),
          downloads: Number(a.download_count ?? 0),
          dimensions: Array.isArray(a.dimensions) ? (a.dimensions as [number, number]) : undefined,
        }))
        .sort((a, b) => b.downloads - a.downloads),
    );
    p.catch(() => lists.delete(kind)); // let a later attempt try again
    lists.set(kind, p);
  }
  return p;
}

const fileStore = createStore('boxart-polyhaven', 'files');
const inFlight = new Map<string, Promise<ArrayBuffer>>();

/** Downloads a file once and keeps it in IndexedDB; `onProgress` receives the fraction received. */
function cachedFile(url: string, onProgress?: (f: number) => void): Promise<ArrayBuffer> {
  let p = inFlight.get(url);
  if (!p) {
    p = (async () => {
      const cached = (await get(url, fileStore).catch(() => undefined)) as ArrayBuffer | undefined;
      if (cached) {
        onProgress?.(1);
        return cached;
      }
      const buf = await download(url, onProgress);
      await set(url, buf, fileStore).catch((e) => console.warn('A Poly Haven file could not be cached', e));
      return buf;
    })().finally(() => inFlight.delete(url));
    inFlight.set(url, p);
  }
  return p;
}

async function download(url: string, onProgress?: (f: number) => void) {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`A download from Poly Haven failed (${r.status}).`);
  const total = Number(r.headers.get('content-length')) || 0;
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (total) onProgress?.(Math.min(1, got / total));
  }
  return new Blob(parts as BlobPart[]).arrayBuffer();
}

/** File listings are small, but are asked for on every load, so they are cached as well. */
const listingCache = new Map<string, Promise<Record<string, any>>>();
function listing(id: string) {
  let p = listingCache.get(id);
  if (!p) {
    p = json(`${API}/files/${encodeURIComponent(id)}`);
    p.catch(() => listingCache.delete(id));
    listingCache.set(id, p);
  }
  return p;
}

const ORDER = ['1k', '2k', '4k', '8k', '16k'];

/**
 * The URL of a map at the requested resolution, or at the nearest one it is published at,
 * preferring smaller sizes over larger ones.
 */
function pick(map: Record<string, Record<string, { url: string }>> | undefined, res: PhResolution, format: string): string | undefined {
  if (!map) return undefined;
  const want = ORDER.indexOf(res);
  const have = Object.keys(map)
    .filter((k) => map[k]?.[format]?.url)
    .sort((a, b) => {
      const da = ORDER.indexOf(a) - want;
      const db = ORDER.indexOf(b) - want;
      // Exact first, then smaller (nearest first), then larger (nearest first).
      const rank = (d: number) => (d === 0 ? 0 : d < 0 ? 1 - d / 100 : 2 + d / 100);
      return rank(da) - rank(db);
    });
  return have.length ? map[have[0]][format].url : undefined;
}

/** The .hdr file for an HDRI at the given resolution, or the nearest one published. */
export async function hdriFile(id: string, res: PhResolution, onProgress?: (f: number) => void) {
  const url = pick((await listing(id))?.hdri, res, 'hdr');
  if (!url) throw new Error(`No ${res.toUpperCase()} file is available for this HDRI.`);
  return cachedFile(url, onProgress);
}

export interface TextureFiles {
  diffuse: Blob;
  normal: Blob | null;
  /** Roughness in all channels, or null where the texture has no roughness map. */
  rough: Blob | null;
}

/** The colour, normal (OpenGL convention) and roughness maps of a texture, as JPEGs. */
export async function textureFiles(id: string, res: PhResolution, onProgress?: (f: number) => void): Promise<TextureFiles> {
  const files = await listing(id);
  // Most textures have a Diffuse map; a few come in colourways instead (col_1, col_2, …), of
  // which the first is used.
  const keys = Object.keys(files ?? {});
  const colourKey = keys.includes('Diffuse')
    ? 'Diffuse'
    : (keys.filter((k) => /^col/i.test(k)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0] ?? keys.find((k) => /diff/i.test(k)));
  const url = (map: string | undefined) => (map ? pick(files?.[map], res, 'jpg') : undefined);
  const want = [url(colourKey), url('nor_gl'), url('Rough')];
  if (!want[0]) throw new Error('No colour map is available for this texture.');
  const progress = want.map(() => 0);
  const bufs = await Promise.all(
    want.map((u, i) =>
      u
        ? cachedFile(u, (f) => {
            progress[i] = f;
            onProgress?.(progress.reduce((a, b) => a + b, 0) / want.filter(Boolean).length);
          })
        : null,
    ),
  );
  const blob = (b: ArrayBuffer | null) => (b ? new Blob([b], { type: 'image/jpeg' }) : null);
  return { diffuse: blob(bufs[0])!, normal: blob(bufs[1]), rough: blob(bufs[2]) };
}

/** The average colour of a texture's colour map, as a hex string. */
export async function textureTint(diffuse: Blob) {
  const bmp = await createImageBitmap(diffuse, { resizeWidth: 16, resizeHeight: 16, resizeQuality: 'medium' });
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const x = c.getContext('2d')!;
  x.drawImage(bmp, 0, 0);
  bmp.close();
  const d = x.getImageData(0, 0, 16, 16).data;
  const sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k];
  return '#' + sum.map((v) => Math.round(v / 256).toString(16).padStart(2, '0')).join('');
}
