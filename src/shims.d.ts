declare module 'three-gpu-pathtracer/src/objects/PhysicalCamera.js' {
  import { PerspectiveCamera } from 'three';
  export class PhysicalCamera extends PerspectiveCamera {
    fStop: number;
    bokehSize: number;
    apertureBlades: number;
    apertureRotation: number;
    focusDistance: number;
    anamorphicRatio: number;
  }
}

declare module 'three-gpu-pathtracer/src/webgpu/materials/RenderToScreenMaterial.js' {
  import { MeshBasicNodeMaterial, Texture } from 'three/webgpu';
  /** Presents a path-traced storage texture, applying tone mapping before alpha. */
  export class RenderToScreenNodeMaterial extends MeshBasicNodeMaterial {
    texture: Texture;
    fromTexture: Texture;
    transition: number;
  }
}

declare module 'gifenc' {
  export type Palette = number[][];
  export interface GifEncoder {
    writeFrame(index: Uint8Array, width: number, height: number, opts?: { palette?: Palette; delay?: number; repeat?: number; first?: boolean }): void;
    finish(): void;
    bytes(): Uint8Array;
  }
  export function GIFEncoder(opts?: { auto?: boolean; initialCapacity?: number }): GifEncoder;
  export function quantize(rgba: Uint8Array | Uint8ClampedArray, maxColors: number, opts?: { format?: 'rgb565' | 'rgb444' | 'rgba4444' }): Palette;
  export function applyPalette(rgba: Uint8Array | Uint8ClampedArray, palette: Palette, format?: 'rgb565' | 'rgb444' | 'rgba4444'): Uint8Array;
}
