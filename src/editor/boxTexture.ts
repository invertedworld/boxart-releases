import type { BoxTexture } from '../types';
import { textureFiles } from '../lib/polyhaven';
import { resourceLoaded } from './draw';

/**
 * The images for the texture covering the box: the colour map, and the roughness map recoloured
 * into the green channel, where the roughness canvas keeps roughness. Composing is synchronous, so
 * the images are loaded on first request and the views redraw once they arrive.
 */
interface Images {
  color: HTMLImageElement;
  rough: HTMLCanvasElement | null;
}

const cache = new Map<string, Images | 'loading' | 'failed'>();

export function boxTextureImages(t: BoxTexture): Images | null {
  const key = `${t.id}:${t.resolution}`;
  const hit = cache.get(key);
  if (hit && hit !== 'loading' && hit !== 'failed') return hit;
  if (!hit) {
    cache.set(key, 'loading');
    load(t)
      .then((imgs) => {
        cache.set(key, imgs);
        resourceLoaded();
      })
      .catch((e) => {
        console.warn(`The ${t.name} texture could not be loaded`, e);
        cache.set(key, 'failed');
      });
  }
  return null;
}

async function load(t: BoxTexture): Promise<Images> {
  const files = await textureFiles(t.id, t.resolution);
  const color = await image(files.diffuse);
  let rough: HTMLCanvasElement | null = null;
  if (files.rough) {
    const r = await image(files.rough);
    rough = document.createElement('canvas');
    rough.width = r.naturalWidth;
    rough.height = r.naturalHeight;
    const x = rough.getContext('2d')!;
    x.drawImage(r, 0, 0);
    // Grey roughness becomes (0, roughness, 0).
    x.globalCompositeOperation = 'multiply';
    x.fillStyle = '#00ff00';
    x.fillRect(0, 0, rough.width, rough.height);
  }
  return { color, rough };
}

function image(blob: Blob) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The texture image could not be read.'));
    };
    img.src = url;
  });
}

/** Fills a rectangle (mm) with the texture repeated at its size, shifted and turned as set. */
export function fillWithTexture(ctx: CanvasRenderingContext2D, img: CanvasImageSource & { width: number; height: number }, t: BoxTexture, x: number, y: number, w: number, h: number) {
  const pattern = ctx.createPattern(img, 'repeat');
  if (!pattern) return;
  const sx = (Math.max(1, t.size[0]) * t.scale) / img.width;
  const sy = (Math.max(1, t.size[1]) * t.scale) / img.height;
  pattern.setTransform(new DOMMatrix().translateSelf(t.offsetX, t.offsetY).rotateSelf(t.rotation).scaleSelf(sx, sy));
  ctx.save();
  ctx.fillStyle = pattern;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}
