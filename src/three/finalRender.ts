import { WebGPURenderer, type Texture } from 'three/webgpu';
import { WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import { PhysicalCamera } from 'three-gpu-pathtracer/src/objects/PhysicalCamera.js';
import type { Project } from '../types';
import { applyCamera, applyLook, type BoxScene } from './viewport';
import { installWhiteBalance } from './whiteBalance';
import { HiFiRaster, MAX_ACCUMULATION } from './hifi';

/**
 * Yields to the browser between render passes. Background tabs stop animation frames and throttle
 * timers, but still deliver messages, so the render keeps going when the tab is hidden.
 */
export function nextFrame(): Promise<void> {
  if (!document.hidden) return new Promise((r) => requestAnimationFrame(() => r()));
  return new Promise((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => r();
    ch.port2.postMessage(0);
  });
}

/**
 * Runs an offscreen render with its own copies of the scene's background and environment
 * textures. Each renderer converts these into its own GPU resources, and disposing the offscreen
 * renderer would otherwise also free the resources the 3D view is still using, leaving its
 * background black.
 */
export async function withOwnTextures<T>(scene: BoxScene['scene'], run: () => Promise<T>): Promise<T> {
  const { background, environment } = scene;
  const bg = background && (background as Texture).isTexture ? (background as Texture).clone() : null;
  const env = environment ? environment.clone() : null;
  if (bg) scene.background = bg;
  if (env) scene.environment = env;
  try {
    return await run();
  } finally {
    scene.background = background;
    scene.environment = environment;
    bg?.dispose();
    env?.dispose();
  }
}

/** A path tracer set up for offscreen rendering: full resolution, no fades, no frame budget. */
export function createTracer(renderer: WebGPURenderer, samples: number, bounces: number) {
  const pt = new WebGPUPathTracer(renderer);
  pt.maxBounces = bounces;
  pt.maxSamples = samples;
  pt.renderDelay = 0;
  pt.fadeDuration = 0;
  pt.minSamples = 0;
  pt.dynamicLowRes = false;
  pt.filterGlossyFactor = 0.25;
  pt.frameBudget = 1_000_000;
  pt.clampIndirect = 8;
  return pt;
}

/**
 * Renders path-traced samples until every pixel has `samples` of them, or the tracer stops adding
 * any (it can leave a few pixels a sample short), then presents the result once more. The caller
 * copies the canvas immediately afterwards, while the presented frame is current.
 */
export async function traceUntil(pt: WebGPUPathTracer, samples: number, signal: AbortSignal, onCounts?: (avg: number) => void) {
  let lastTotal = -1;
  let stalls = 0;
  for (let frame = 0; ; frame++) {
    if (signal.aborted) throw new DOMException('Render cancelled', 'AbortError');
    pt.renderSample();
    if (frame % 10 === 0) {
      const counts = await pt.getSampleCountsAsync();
      stalls = counts.max >= samples && counts.avg === lastTotal ? stalls + 1 : 0;
      lastTotal = counts.avg;
      onCounts?.(counts.avg);
      if (counts.min >= samples || stalls >= 3) break;
    } else {
      await nextFrame();
    }
  }
  pt.renderSample();
}

export interface RenderProgress {
  samples: number;
  target: number;
  elapsed: number;
  preview: HTMLCanvasElement;
}

/**
 * Path traces the scene at the output resolution on its own WebGPU canvas until every pixel
 * has the requested number of samples, then returns the image as a 2D canvas.
 */
async function renderFinalWith(
  content: BoxScene,
  project: Project,
  onProgress: (p: RenderProgress) => void,
  signal: AbortSignal,
): Promise<HTMLCanvasElement> {
  const { width, height, samples, bounces } = project.render;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const renderer = new WebGPURenderer({ canvas, antialias: false, alpha: true });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  await renderer.init();
  installWhiteBalance(renderer);
  applyLook(renderer, project.look);

  const camera = new PhysicalCamera(35, width / height, 0.01, 100);
  applyCamera(camera, project.camera);

  const pt = createTracer(renderer, samples, bounces);
  // Real-time helpers such as the contact shadow must not appear in the path-traced image.
  const extras = content.rasterExtras.parent === content.scene;
  content.setRasterExtras(false);
  content.scene.updateMatrixWorld(true);
  pt.setScene(content.scene, camera);

  const preview = document.createElement('canvas');
  const pw = Math.min(480, width);
  preview.width = pw;
  preview.height = Math.round((pw * height) / width);
  const pctx = preview.getContext('2d')!;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;

  const start = performance.now();
  try {
    let finished = false;
    let frame = 0;
    let lastTotal = -1;
    let stalls = 0;
    while (!finished) {
      if (signal.aborted) throw new DOMException('Render cancelled', 'AbortError');
      pt.renderSample();
      // Copy while the presented frame is still current.
      if (frame % 10 === 0) {
        pctx.clearRect(0, 0, preview.width, preview.height);
        pctx.drawImage(canvas, 0, 0, preview.width, preview.height);
      }
      if (frame % 10 === 0) {
        const counts = await pt.getSampleCountsAsync();
        // Done when every pixel has its samples, or when the tracer has stopped adding any (it can
        // leave a few pixels a sample short of the target, which would otherwise never finish).
        const total = counts.avg;
        stalls = counts.max >= samples && total === lastTotal ? stalls + 1 : 0;
        lastTotal = total;
        finished = counts.min >= samples || stalls >= 3;
        onProgress({ samples: Math.min(samples, Math.floor(counts.avg)), target: samples, elapsed: performance.now() - start, preview });
      } else {
        await nextFrame();
      }
      frame++;
    }
    // Present the converged image once more and copy it out in the same task.
    pt.renderSample();
    out.getContext('2d')!.drawImage(canvas, 0, 0);
    pctx.drawImage(out, 0, 0, preview.width, preview.height);
    onProgress({ samples, target: samples, elapsed: performance.now() - start, preview });
    return out;
  } finally {
    content.setRasterExtras(extras);
    pt.dispose();
    renderer.dispose();
  }
}

/**
 * Renders the output image with the real-time renderer instead of the path tracer: the same
 * pipeline as the 3D view, at the output resolution, averaging jittered frames (and jittered
 * shadow-casting light positions) until the soft shadows have settled.
 */
async function renderRasterWith(
  content: BoxScene,
  project: Project,
  onProgress: (p: RenderProgress) => void,
  signal: AbortSignal,
): Promise<HTMLCanvasElement> {
  const { width, height } = project.render;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const renderer = new WebGPURenderer({ canvas, antialias: false, alpha: true });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  await renderer.init();
  installWhiteBalance(renderer);
  applyLook(renderer, project.look);

  const camera = new PhysicalCamera(35, width / height, 0.01, 100);
  applyCamera(camera, project.camera);

  const hifi = new HiFiRaster(renderer, content.scene, camera);
  hifi.setSize(width, height);
  const preview = document.createElement('canvas');
  const pw = Math.min(480, width);
  preview.width = pw;
  preview.height = Math.round((pw * height) / width);
  const pctx = preview.getContext('2d')!;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;

  const extras = content.rasterExtras.parent === content.scene;
  const start = performance.now();
  content.setRasterExtras(true);
  try {
    while (!hifi.converged) {
      if (signal.aborted) throw new DOMException('Render cancelled', 'AbortError');
      content.placeProxies(hifi.samples > 0 ? hifi.samples : -1);
      hifi.advanceFrame();
      hifi.render(true);
      // Copy while the presented frame is still current.
      if (hifi.samples % 8 === 0 || hifi.converged) {
        pctx.clearRect(0, 0, preview.width, preview.height);
        pctx.drawImage(canvas, 0, 0, preview.width, preview.height);
        onProgress({ samples: hifi.samples, target: MAX_ACCUMULATION, elapsed: performance.now() - start, preview });
      }
      if (hifi.converged) out.getContext('2d')!.drawImage(canvas, 0, 0);
      else await nextFrame();
    }
    return out;
  } finally {
    content.placeProxies(-1);
    content.setRasterExtras(extras);
    hifi.dispose();
    renderer.dispose();
  }
}

export const renderFinal: typeof renderFinalWith = (content, ...rest) => withOwnTextures(content.scene, () => renderFinalWith(content, ...rest));
export const renderRaster: typeof renderRasterWith = (content, ...rest) => withOwnTextures(content.scene, () => renderRasterWith(content, ...rest));

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
