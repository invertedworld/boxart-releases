import type { Asset, Project } from '../types';
import { getImage } from '../editor/draw';
import { denoise, vignette } from './denoise';
import { lensBlur } from './lensBlur';

/**
 * Finishes a raw render as the Render dialog shows it: the noise filter (path traced renders
 * only), the lens-blurred background photograph, if one is set, and the vignette.
 */
export function finishRender(raw: HTMLCanvasElement, project: Project, assets: Record<string, Asset>, strength = project.render.denoise): HTMLCanvasElement {
  // The raster render has no sampling noise to filter.
  let img = project.render.engine === 'raster' ? raw : denoise(raw, strength);
  const bg = project.background;
  const photo = bg.mode === 'photo' ? getImage(bg.photo ? assets[bg.photo] : undefined) : null;
  if (photo) {
    const under = lensBlur(photo, raw.width, raw.height, { amount: bg.blur, highlights: bg.bokeh, blades: bg.blades });
    under.getContext('2d')!.drawImage(img, 0, 0);
    img = under;
  }
  return vignette(img, project.look.vignette);
}

/** JPEG has no alpha, so the image is flattened onto white first. */
export function flattenOnWhite(c: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = c.width;
  out.height = c.height;
  const x = out.getContext('2d')!;
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(c, 0, 0);
  return out;
}
