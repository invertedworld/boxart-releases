import { ACESFilmicToneMapping, AgXToneMapping, NeutralToneMapping, type WebGPURenderer } from 'three/webgpu';
import { acesFilmicToneMapping, agxToneMapping, Fn, neutralToneMapping, uniform, vec3 } from 'three/tsl';
import type { LookSpec } from '../types';
import { kelvinToRgb } from '../lib/util';

/**
 * Camera white balance, applied as per-channel gains to the linear image just before tone mapping,
 * as a camera applies them to the raw sensor data. Every view (the real-time view, the path-traced
 * preview and the final render) tone maps through the renderer, so the gains are added to the
 * renderer's tone mapping functions and apply everywhere.
 */
const gains = uniform(vec3(1, 1, 1));

/** The colour temperature at which the gains are neutral. */
export const NEUTRAL_KELVIN = 6500;

const installed = new WeakSet<WebGPURenderer>();

/** Adds the white balance gains to the renderer's tone mapping. Call before rendering anything. */
export function installWhiteBalance(renderer: WebGPURenderer) {
  if (installed.has(renderer)) return;
  installed.add(renderer);
  const nodes = (renderer.library as unknown as { toneMappingNodes: Map<number, unknown> }).toneMappingNodes;
  const wrap = (fn: typeof acesFilmicToneMapping) =>
    Fn(([color, exposure]: [ReturnType<typeof vec3>, ReturnType<typeof uniform>]) => fn(color.mul(gains), exposure));
  nodes.set(ACESFilmicToneMapping, wrap(acesFilmicToneMapping));
  nodes.set(AgXToneMapping, wrap(agxToneMapping));
  nodes.set(NeutralToneMapping, wrap(neutralToneMapping));
}

/**
 * Gains for a white balance setting. Temperature is the colour of the light that should appear
 * white, so a lower setting cools the image and a higher one warms it. Tint moves the balance
 * towards magenta (positive) or green (negative). The gains keep overall brightness unchanged.
 */
export function whiteBalanceGains(kelvin: number, tint: number): [number, number, number] {
  const ref = kelvinToRgb(NEUTRAL_KELVIN).map(srgbToLinear);
  const lit = kelvinToRgb(kelvin).map(srgbToLinear);
  const g = [ref[0] / lit[0], (ref[1] / lit[1]) * Math.pow(2, -tint / 100), ref[2] / lit[2]];
  const lum = 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2];
  return [g[0] / lum, g[1] / lum, g[2] / lum];
}

export function setWhiteBalance(look: LookSpec) {
  const [r, g, b] = whiteBalanceGains(look.whiteBalance, look.tint);
  (gains.value as { set(r: number, g: number, b: number): void }).set(r, g, b);
}

/**
 * The temperature and tint that make a linear colour neutral grey: what the dropper sets when
 * clicked on something that ought to be white or grey.
 */
export function whiteBalanceFor(rgb: [number, number, number]): { kelvin: number; tint: number } {
  const [r, g, b] = rgb.map((v) => Math.max(v, 1e-6));
  // Search the temperature whose red/blue gains cancel the sample's red/blue cast.
  let lo = 2000;
  let hi = 15000;
  const cast = (k: number) => {
    const [gr, , gb] = whiteBalanceGains(k, 0);
    return Math.log((r * gr) / (b * gb));
  };
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    // Higher temperatures warm the image, increasing red relative to blue.
    if (cast(mid) > 0) hi = mid;
    else lo = mid;
  }
  const kelvin = Math.round((lo + hi) / 2 / 50) * 50;
  // Then the tint that brings green level with the average of red and blue.
  const [gr, gg, gb] = whiteBalanceGains(kelvin, 0);
  const rb = Math.sqrt(r * gr * b * gb);
  const tint = Math.round(Math.max(-100, Math.min(100, 100 * Math.log2((g * gg) / rb))));
  return { kelvin, tint };
}

function srgbToLinear(c: number) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
