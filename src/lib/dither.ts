import type { Palette } from 'gifenc';

/**
 * Maps RGBA pixels to the nearest colours of a palette of at most 256, for GIF frames.
 *
 * - `none` picks the nearest colour for each pixel, which bands smooth gradients.
 * - `ordered` adds a fine 8 × 8 Bayer threshold pattern before matching, hiding most banding.
 * - `diffusion` spreads each pixel's error to its neighbours (Floyd–Steinberg, alternating row
 *   direction), which gives the smoothest gradients.
 */
export type DitherMode = 'none' | 'ordered' | 'diffusion';

const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];

/** Strength of the ordered pattern, in 8-bit levels from darkest to lightest offset. */
const ORDERED_SPREAD = 24;

export function ditherToPalette(data: Uint8Array | Uint8ClampedArray, width: number, height: number, palette: Palette, mode: DitherMode): Uint8Array {
  const out = new Uint8Array(width * height);
  // Nearest-colour lookups, cached by 5-6-5 bit colour so each is searched for once.
  const cache = new Int16Array(65536).fill(-1);
  const nearest = (r: number, g: number, b: number) => {
    const key = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    let i = cache[key];
    if (i < 0) {
      let best = Infinity;
      for (let p = 0; p < palette.length; p++) {
        const c = palette[p];
        const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
        if (d < best) {
          best = d;
          i = p;
        }
      }
      cache[key] = i;
    }
    return i;
  };
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

  if (mode !== 'diffusion') {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        const t = mode === 'ordered' ? ((BAYER[(y & 7) * 8 + (x & 7)] + 0.5) / 64 - 0.5) * ORDERED_SPREAD : 0;
        out[y * width + x] = nearest(clamp(data[o] + t), clamp(data[o + 1] + t), clamp(data[o + 2] + t));
      }
    }
    return out;
  }

  // Floyd–Steinberg: the error of each pixel goes 7/16 ahead, and 3/16, 5/16 and 1/16 to the row
  // below. Two rows of accumulated error are kept, with a pixel of padding at each end.
  let cur = new Float32Array((width + 2) * 3);
  let next = new Float32Array((width + 2) * 3);
  for (let y = 0; y < height; y++) {
    const ltr = (y & 1) === 0;
    for (let n = 0; n < width; n++) {
      const x = ltr ? n : width - 1 - n;
      const dir = ltr ? 1 : -1;
      const o = (y * width + x) * 4;
      const e = (x + 1) * 3;
      const r = clamp(data[o] + cur[e]);
      const g = clamp(data[o + 1] + cur[e + 1]);
      const b = clamp(data[o + 2] + cur[e + 2]);
      const i = nearest(r, g, b);
      out[y * width + x] = i;
      const c = palette[i];
      const err = [r - c[0], g - c[1], b - c[2]];
      for (let k = 0; k < 3; k++) {
        cur[e + dir * 3 + k] += (err[k] * 7) / 16;
        next[e - dir * 3 + k] += (err[k] * 3) / 16;
        next[e + k] += (err[k] * 5) / 16;
        next[e + dir * 3 + k] += err[k] / 16;
      }
    }
    [cur, next] = [next, cur];
    next.fill(0);
  }
  return out;
}
