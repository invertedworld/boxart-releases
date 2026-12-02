import type { Layer, Light, Project, ShapeLayer, TextLayer, ImageLayer, FaceId, SurfaceTexture } from './types';
import { uid } from './lib/util';
import { netLayout } from './net';

/**
 * Poly Haven wood scans (CC0) bundled at 2K in public/textures/wood, so the common choices load
 * without a download. Any other Poly Haven texture is fetched on demand.
 */
/**
 * Poly Haven studio HDRIs (CC0) bundled at 2K in public/hdri, so the lighting presets load without
 * a download. Any other Poly Haven HDRI is fetched on demand.
 */
export const BUNDLED_HDRIS: Record<string, string> = {
  studio_small_09: 'Studio Small 09',
  studio_small_08: 'Studio Small 08',
  studio_small_03: 'Studio Small 03',
  photo_studio_01: 'Photo Studio 01',
  brown_photostudio_02: 'Brown Photostudio 02',
  photo_studio_loft_hall: 'Photo Studio Loft Hall',
  cyclorama_hard_light: 'Cyclorama Hard Light',
};

/** A bundled HDRI as the environment's Poly Haven reference. */
export const bundledHdri = (id: string) => ({ id, name: BUNDLED_HDRIS[id] ?? id, resolution: '2k' as const });

export const BUNDLED_TEXTURES: Record<string, Omit<SurfaceTexture, 'resolution'>> = {
  oak_veneer_01: { id: 'oak_veneer_01', name: 'Oak Veneer 01', size: [1830, 1830], tint: '#a07a52' },
  wood_table_001: { id: 'wood_table_001', name: 'Wood Table 001', size: [1500, 1500], tint: '#b08c64' },
  dark_wood: { id: 'dark_wood', name: 'Dark Wood', size: [2000, 2000], tint: '#4a3020' },
  rosewood_veneer1: { id: 'rosewood_veneer1', name: 'Rosewood Veneer 1', size: [2430, 2430], tint: '#6a3a26' },
  fine_grained_wood: { id: 'fine_grained_wood', name: 'Fine Grained Wood', size: [600, 600], tint: '#9a7454' },
  kitchen_wood: { id: 'kitchen_wood', name: 'Kitchen Wood', size: [600, 600], tint: '#8a6444' },
  wood_table_worn: { id: 'wood_table_worn', name: 'Wood Table Worn', size: [550, 550], tint: '#7a5a40' },
};

const layerBase = {
  rotation: 0,
  opacity: 1,
  visible: true,
  locked: false,
  clip: null,
  finish: 'ink' as const,
  foil: 'gold' as const,
  foilRoughness: 0.18,
  relief: 'none' as const,
  reliefDepth: 0.5,
};

export function newText(x: number, y: number, over: Partial<TextLayer> = {}): TextLayer {
  return {
    ...layerBase,
    id: uid('l'),
    name: 'Text',
    type: 'text',
    x,
    y,
    text: 'Your text here',
    font: 'Inter',
    weight: 700,
    italic: false,
    size: 28,
    color: '#1d1d1f',
    align: 'center',
    lineHeight: 1.15,
    tracking: 0,
    wrap: null,
    ...over,
  };
}

export function newShape(type: 'rect' | 'ellipse', x: number, y: number, over: Partial<ShapeLayer> = {}): ShapeLayer {
  return {
    ...layerBase,
    id: uid('l'),
    name: type === 'rect' ? 'Rectangle' : 'Ellipse',
    type,
    x,
    y,
    w: 40,
    h: 40,
    fill: '#3b7be0',
    fill2: null,
    gradientAngle: 90,
    stroke: '#1d1d1f',
    strokeWidth: 0,
    radius: 0,
    ...over,
  };
}

export function newImage(asset: string, name: string, x: number, y: number, w: number, h: number): ImageLayer {
  return { ...layerBase, id: uid('l'), name, type: 'image', asset, x, y, w, h };
}

export interface LightingPreset {
  name: string;
  /** The area lights; a preset leaves the environment as it is. */
  lights: Omit<Light, 'id'>[];
}

const light = (name: string, azimuth: number, elevation: number, distance: number, width: number, height: number, intensity: number, kelvin = 5600) => ({
  name,
  enabled: true,
  azimuth,
  elevation,
  distance,
  width,
  height,
  intensity,
  kelvin,
});

/*
 * Area lights that shape the box. They were balanced against a dim studio environment, which
 * supplies reflections and gentle fill; fill ratios of roughly 3:1 between the lit and shaded
 * faces are what make the box read as a solid object rather than a flat cut-out.
 */
export const LIGHTING_PRESETS: Record<string, LightingPreset> = {
  softbox: {
    name: 'Studio softbox',
    lights: [light('Key', -45, 35, 0.9, 0.6, 0.8, 10)],
  },
  catalogue: {
    name: 'Bright catalogue',
    lights: [light('Key', -35, 40, 1.0, 1.0, 1.0, 6)],
  },
  contrast: {
    name: 'High contrast',
    lights: [light('Key', -55, 28, 0.8, 0.35, 0.7, 16), light('Rim', -150, 55, 0.9, 0.2, 0.6, 6, 6500)],
  },
  overhead: {
    name: 'Overhead panel',
    lights: [light('Top', -35, 68, 0.8, 0.7, 0.7, 13)],
  },
  daylight: {
    name: 'Warm daylight',
    lights: [light('Sun through window', -50, 24, 1.6, 1.2, 1.6, 8, 5000)],
  },
  window: {
    name: 'Window light',
    lights: [light('Window', -80, 20, 1.5, 1.0, 1.4, 6, 6500)],
  },
  hard: {
    name: 'Hard light',
    lights: [light('Spot', -40, 35, 1.4, 0.12, 0.12, 900)],
  },
  lowkey: {
    name: 'Low key with strip lights',
    lights: [light('Strip', -55, 18, 0.9, 0.25, 1.2, 14, 4800), light('Kicker', 150, 35, 1.0, 0.15, 0.9, 5, 7000)],
  },
};

export function presetLights(key: string): Light[] {
  return LIGHTING_PRESETS[key].lights.map((l) => ({ ...l, id: uid('light') }));
}

export function defaultProject(): Project {
  const box = { width: 120, height: 160, depth: 60, bevel: 0.8, stock: 'sbs' as const, finish: 'matte-lam' as const, grain: 0.5, shine: 0.5, wear: 0, bulge: 0.6 };
  const net = netLayout(box);
  const f = net.panels.front;
  const layers: Layer[] = [
    newShape('rect', f.x + f.w / 2, f.y + f.h * 0.7, { name: 'Band', w: f.w, h: f.h * 0.22, fill: '#e4572e', clip: 'front' }),
    newText(f.x + f.w / 2, f.y + f.h * 0.3, { text: 'NORTHERN\nROAST', size: 30, weight: 800, font: 'Montserrat', tracking: 40, color: '#1d1d1f' }),
    newText(f.x + f.w / 2, f.y + f.h * 0.7, { name: 'Strapline', text: 'Single origin coffee', size: 11, weight: 500, font: 'Inter', color: '#ffffff' }),
  ];
  const faces = Object.fromEntries(
    (['front', 'right', 'back', 'left', 'top', 'bottom'] as FaceId[]).map((id) => [id, { bg: '#f6f1e7' }]),
  ) as Project['faces'];
  return {
    version: 1,
    name: 'Untitled box',
    box,
    faces,
    layers,
    guides: [],
    lights: presetLights('softbox'),
    environment: { mode: 'polyhaven', polyhaven: bundledHdri('studio_small_09'), intensity: 0.12, rotation: 40, hdri: null },
    backdrop: { type: 'sweep', color: '#b9b4ac', roughness: 0.75 },
    surface: { type: 'none', texture: { ...BUNDLED_TEXTURES.oak_veneer_01, resolution: '2k' } },
    background: { mode: 'color', color: '#b9b4ac', photo: null, blur: 0.012, bokeh: 0.5, blades: 0, envBlur: 0 },
    camera: { position: [0.4, 0.26, 0.55], target: [0, 0.08, 0], focal: 70, fStop: 8, blades: 0 },
    pose: { orientation: 'upright', yaw: 0 },
    look: { exposure: -0.2, toneMapping: 'aces', vignette: 0.25, whiteBalance: 6500, tint: 0 },
    render: { width: 2400, height: 3000, samples: 1024, bounces: 8, format: 'png', denoise: 0.4, engine: 'path' },
    boxTexture: null,
    animation: { keyframes: [], fps: 30, engine: 'raster', quality: 16, samples: 128, format: 'video', loop: true },
  };
}

/** A new project with nothing printed on it: plain white faces and no layers. */
export function blankProject(): Project {
  const p = defaultProject();
  return {
    ...p,
    layers: [],
    faces: Object.fromEntries(Object.keys(p.faces).map((id) => [id, { ...p.faces[id as FaceId], bg: '#ffffff' }])) as Project['faces'],
  };
}
