import { WebGPURenderer } from 'three/webgpu';
import { BufferTarget, CanvasSource, canEncodeVideo, Mp4OutputFormat, Output, QUALITY_HIGH, WebMOutputFormat } from 'mediabunny';
import { PhysicalCamera } from 'three-gpu-pathtracer/src/objects/PhysicalCamera.js';
import type { AnimationSpec, Asset, Project } from '../types';
import { cameraAt, timeline } from '../animation';
import { loadImage } from '../editor/draw';
import { applyCamera, applyLook, type BoxScene } from './viewport';
import { HiFiRaster } from './hifi';
import { installWhiteBalance } from './whiteBalance';
import { createTracer, nextFrame, traceUntil, withOwnTextures } from './finalRender';
import { lensBlur } from './lensBlur';
import { denoise, vignette } from './denoise';
import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import { ditherToPalette, type DitherMode } from '../lib/dither';

/** Raster passes and path-traced samples per frame at the Draft, Good and High quality settings. */
export const QUALITY_LEVELS = { raster: [4, 16, 48], path: [32, 128, 512] } as const;
const DITHER_BY_LEVEL: DitherMode[] = ['none', 'ordered', 'diffusion'];

/** The quality setting (0 Draft, 1 Good, 2 High), which also sets how a GIF is dithered. */
export function qualityLevel(a: AnimationSpec) {
  const levels = QUALITY_LEVELS[a.engine];
  const v = a.engine === 'path' ? a.samples : a.quality;
  return v <= levels[0] ? 0 : v <= levels[1] ? 1 : 2;
}

function gifDither(a: AnimationSpec): DitherMode {
  return DITHER_BY_LEVEL[qualityLevel(a)];
}

export interface AnimationProgress {
  frame: number;
  frames: number;
  elapsed: number;
  preview: HTMLCanvasElement;
}

export interface VideoFile {
  blob: Blob;
  extension: 'mp4' | 'webm' | 'gif';
  /** Whether the file plays on repeat (GIFs rendered with Loop on). */
  loop: boolean;
}

/**
 * Renders the camera animation to a video. Each frame is either path traced to `animation.samples`
 * samples and filtered with the render's noise reduction, or drawn with the real-time renderer,
 * averaging `animation.quality` jittered frames (with jittered shadow-casting lights) for smooth
 * edges and soft shadows. Frames are then composited over any background photograph, given the
 * vignette, and encoded with WebCodecs: H.264 in MP4 where the browser can encode it, otherwise
 * VP9 in WebM.
 */
export function renderAnimation(
  content: BoxScene,
  project: Project,
  assets: Record<string, Asset>,
  onProgress: (p: AnimationProgress) => void,
  signal: AbortSignal,
): Promise<VideoFile> {
  return withOwnTextures(content.scene, () => render(content, project, assets, onProgress, signal));
}

async function render(
  content: BoxScene,
  project: Project,
  assets: Record<string, Asset>,
  onProgress: (p: AnimationProgress) => void,
  signal: AbortSignal,
): Promise<VideoFile> {
  const { fps, quality, keyframes, engine, samples } = project.animation;
  const traced = engine === 'path';
  const gif = project.animation.format === 'gif';
  const dither = gifDither(project.animation);
  const tl = timeline(keyframes);
  if (!tl.first) throw new Error('The animation needs at least one keyframe.');
  // Video encoders need even dimensions.
  const width = Math.max(2, Math.floor(project.render.width / 2) * 2);
  const height = Math.max(2, Math.floor(project.render.height / 2) * 2);
  const frames = Math.max(1, Math.round(tl.duration * fps) + 1);

  const mp4 = !gif && (await canEncodeVideo('avc', { width, height, bitrate: QUALITY_HIGH }));
  if (!gif && !mp4 && !(await canEncodeVideo('vp9', { width, height, bitrate: QUALITY_HIGH }))) {
    throw new Error(`This browser cannot encode video at ${width} × ${height}. Try a smaller size in the Frame section of the Camera tab.`);
  }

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
  applyCamera(camera, tl.first);
  const hifi = traced ? null : new HiFiRaster(renderer, content.scene, camera);
  hifi?.setSize(width, height);
  const extras = content.rasterExtras.parent === content.scene;
  // The path tracer works from the area lights; the raster helpers must not appear in its image.
  content.setRasterExtras(!traced);
  content.scene.updateMatrixWorld(true);
  const pt = traced ? createTracer(renderer, samples, project.render.bounces) : null;
  pt?.setScene(content.scene, camera);

  // Each finished frame: background, the render, then the vignette.
  const frame = document.createElement('canvas');
  frame.width = width;
  frame.height = height;
  const fctx = frame.getContext('2d', { willReadFrequently: project.look.vignette > 0 || gif })!;
  const bg = project.background;
  const photo = bg.mode === 'photo' && bg.photo ? await loadImage(assets[bg.photo]) : null;
  const under = photo ? lensBlur(photo, width, height, { amount: bg.blur, highlights: bg.bokeh, blades: bg.blades }) : null;

  // A GIF is built frame by frame, each with its own 256-colour palette; video goes to the encoder.
  const gifEncoder = gif ? GIFEncoder() : null;
  const output = gif ? null : new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target: new BufferTarget() });
  const source = output ? new CanvasSource(frame, { codec: mp4 ? 'avc' : 'vp9', bitrate: QUALITY_HIGH }) : null;
  if (output && source) {
    output.addVideoTrack(source, { frameRate: fps });
    await output.start();
  }

  const raw = document.createElement('canvas');
  raw.width = width;
  raw.height = height;
  const rawCtx = raw.getContext('2d')!;
  const preview = document.createElement('canvas');
  preview.width = Math.min(480, width);
  preview.height = Math.round((preview.width * height) / width);
  const pctx = preview.getContext('2d')!;
  const start = performance.now();
  try {
    for (let f = 0; f < frames; f++) {
      if (signal.aborted) throw new DOMException('Render cancelled', 'AbortError');
      applyCamera(camera, cameraAt(tl, f / fps)!);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      let image: HTMLCanvasElement = canvas;
      if (pt) {
        pt.updateCamera();
        await traceUntil(pt, samples, signal);
        // Copy while the presented frame is still current, then filter the sampling noise.
        rawCtx.clearRect(0, 0, width, height);
        rawCtx.drawImage(canvas, 0, 0);
        image = denoise(raw, project.render.denoise);
      } else if (hifi) {
        hifi.reset();
        for (let s = 0; s < quality; s++) {
          content.placeProxies(s > 0 ? s : -1);
          hifi.advanceFrame();
          hifi.render(true);
        }
      }
      // Copy the raster frame while it is still current. Video has no transparency, so a
      // transparent background becomes white.
      fctx.fillStyle = '#ffffff';
      fctx.fillRect(0, 0, width, height);
      if (under) fctx.drawImage(under, 0, 0);
      fctx.drawImage(image, 0, 0);
      if (project.look.vignette > 0) vignette(frame, project.look.vignette);
      if (gifEncoder) {
        const { data } = fctx.getImageData(0, 0, width, height);
        const palette = quantize(data, 256);
        const index = dither === 'none' ? applyPalette(data, palette) : ditherToPalette(data, width, height, palette, dither);
        // GIF delays are in hundredths of a second; repeat 0 loops forever and -1 plays once.
        gifEncoder.writeFrame(index, width, height, { palette, delay: 1000 / fps, repeat: project.animation.loop ? 0 : -1 });
      } else await source!.add(f / fps, 1 / fps);
      if (f % 4 === 0 || f === frames - 1) {
        pctx.drawImage(frame, 0, 0, preview.width, preview.height);
        onProgress({ frame: f + 1, frames, elapsed: performance.now() - start, preview });
        await nextFrame();
      }
    }
    if (gifEncoder) {
      gifEncoder.finish();
      return { blob: new Blob([gifEncoder.bytes() as BlobPart], { type: 'image/gif' }), extension: 'gif', loop: project.animation.loop };
    }
    await output!.finalize();
    const buffer = (output!.target as BufferTarget).buffer!;
    return { blob: new Blob([buffer], { type: mp4 ? 'video/mp4' : 'video/webm' }), extension: mp4 ? 'mp4' : 'webm', loop: false };
  } catch (e) {
    await output?.cancel().catch(() => undefined);
    throw e;
  } finally {
    content.placeProxies(-1);
    content.setRasterExtras(extras);
    hifi?.dispose();
    pt?.dispose();
    renderer.dispose();
  }
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
