import { WebGPURenderer } from 'three/webgpu';
import { PhysicalCamera } from 'three-gpu-pathtracer/src/objects/PhysicalCamera.js';
import type { Asset, CameraSpec, Project } from '../types';
import { loadImage } from '../editor/draw';
import { lensBlur } from './lensBlur';
import { applyCamera, applyLook, type BoxScene } from './viewport';
import { HiFiRaster } from './hifi';
import { withOwnTextures } from './finalRender';

/** Real-time passes averaged for each thumbnail, enough to smooth its edges. */
const PASSES = 6;

/**
 * Small pictures of the scene from a list of cameras, for the keyframe list. One offscreen
 * renderer draws them all with the real-time renderer, and each comes back as a PNG data URL.
 * As in a video, the background photograph shows behind the box and a transparent background is white.
 */
export function renderThumbnails(content: BoxScene, project: Project, assets: Record<string, Asset>, cameras: CameraSpec[], width: number, height: number): Promise<string[]> {
  return withOwnTextures(content.scene, async () => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const renderer = new WebGPURenderer({ canvas, antialias: false, alpha: true });
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    await renderer.init();
    applyLook(renderer, project.look);
    renderer.setClearColor(0x000000, 0);
    const camera = new PhysicalCamera(35, width / height, 0.01, 100);
    const hifi = new HiFiRaster(renderer, content.scene, camera);
    hifi.setSize(width, height);
    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    const octx = out.getContext('2d')!;
    const bg = project.background;
    const photo = bg.mode === 'photo' && bg.photo && assets[bg.photo] ? await loadImage(assets[bg.photo]) : null;
    const under = photo ? lensBlur(photo, width, height, { amount: bg.blur, highlights: bg.bokeh, blades: bg.blades }) : null;
    const extras = content.rasterExtras.parent === content.scene;
    content.setRasterExtras(true);
    const urls: string[] = [];
    try {
      for (const spec of cameras) {
        applyCamera(camera, spec);
        hifi.reset();
        for (let i = 0; i < PASSES; i++) {
          content.placeProxies(i > 0 ? i : -1);
          hifi.advanceFrame();
          hifi.render(true);
        }
        // Copied while the presented frame is still current.
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, width, height);
        if (under) octx.drawImage(under, 0, 0);
        octx.drawImage(canvas, 0, 0);
        urls.push(out.toDataURL('image/png'));
      }
      return urls;
    } finally {
      content.placeProxies(-1);
      content.setRasterExtras(extras);
      hifi.dispose();
      renderer.dispose();
    }
  });
}
