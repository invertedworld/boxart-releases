import type { PhResolution } from './lib/polyhaven';
export type FaceId = 'front' | 'right' | 'back' | 'left' | 'top' | 'bottom';
export const FACE_IDS: FaceId[] = ['front', 'right', 'back', 'left', 'top', 'bottom'];
export const FACE_NAMES: Record<FaceId, string> = {
  front: 'Front',
  right: 'Right side',
  back: 'Back',
  left: 'Left side',
  top: 'Top',
  bottom: 'Bottom',
};

export type StockId = 'sbs' | 'kraft' | 'black' | 'corrugated-white' | 'corrugated-kraft';
export type FinishId = 'matte-varnish' | 'gloss-varnish' | 'gloss-lam' | 'matte-lam' | 'soft-touch' | 'uncoated';

export interface BoxSpec {
  width: number; // mm, X
  height: number; // mm, Y
  depth: number; // mm, Z
  bevel: number; // mm, edge radius
  stock: StockId;
  finish: FinishId;
  grain: number; // 0..1 paper texture strength
  shine: number; // 0..1 gloss of the clear coat over the print
  wear: number; // 0..1 edge wear
  bulge: number; // mm, outward bowing of each face at its centre
}

export interface FaceStyle {
  bg: string;
}

export type LayerFinish = 'ink' | 'gloss' | 'matte' | 'foil';
export type FoilId = 'gold' | 'silver' | 'copper' | 'rose' | 'holo';
export type Relief = 'none' | 'emboss' | 'deboss';

interface LayerBase {
  id: string;
  name: string;
  x: number; // centre, mm in net space
  y: number;
  rotation: number; // degrees, clockwise on the net
  opacity: number;
  visible: boolean;
  locked: boolean;
  clip: FaceId | null;
  finish: LayerFinish;
  foil: FoilId;
  foilRoughness: number;
  relief: Relief;
  reliefDepth: number; // 0..1
}

export interface ImageLayer extends LayerBase {
  type: 'image';
  asset: string;
  w: number;
  h: number;
}

export interface TextLayer extends LayerBase {
  type: 'text';
  text: string;
  font: string;
  weight: number;
  italic: boolean;
  size: number; // pt
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  tracking: number; // 1/1000 em
  /** Width in mm at which lines wrap onto the next line; null or absent for no wrapping. */
  wrap?: number | null;
}

export interface ShapeLayer extends LayerBase {
  type: 'rect' | 'ellipse';
  w: number;
  h: number;
  fill: string;
  fill2: string | null; // gradient end colour
  gradientAngle: number;
  stroke: string;
  strokeWidth: number; // mm, 0 = none
  radius: number; // mm (rect only)
}

export type Layer = ImageLayer | TextLayer | ShapeLayer;

export interface Guide {
  id: string;
  axis: 'x' | 'y'; // x: vertical line at x=pos
  pos: number;
}

export interface Light {
  id: string;
  name: string;
  enabled: boolean;
  azimuth: number; // deg, 0 = in front of the box, positive towards the right
  elevation: number; // deg
  distance: number; // m
  width: number; // m
  height: number; // m
  intensity: number;
  kelvin: number;
}

export interface EnvironmentSpec {
  /** polyhaven: an HDRI from Poly Haven; studio: the simple generated gradient; hdri: a file the user loaded. */
  mode: 'polyhaven' | 'studio' | 'hdri' | 'none';
  /** The Poly Haven HDRI, by id; only the reference is saved, not the file. */
  polyhaven: { id: string; name: string; resolution: PhResolution };
  intensity: number;
  rotation: number; // deg
  hdri: string | null; // asset id
}

export interface BackdropSpec {
  type: 'sweep' | 'floor' | 'none';
  color: string;
  roughness: number;
}

/** A scanned Poly Haven texture for the tabletop; only the reference is saved, not the files. */
export interface SurfaceTexture {
  id: string;
  name: string;
  /** Real-world width and height of the scan in millimetres, so it tiles at its true scale. */
  size: [number, number];
  resolution: PhResolution;
  /** Average colour, used for the light the surface bounces onto the box. */
  tint: string;
}

export interface SurfaceSpec {
  type: 'none' | 'texture';
  texture: SurfaceTexture;
}

export interface BackgroundSpec {
  mode: 'color' | 'environment' | 'transparent' | 'photo';
  color: string;
  /** Background photograph (asset id), cropped to fill the output frame. */
  photo: string | null;
  /** Lens blur of the photo, as a fraction of the frame width. */
  blur: number;
  /** 0..1 strength of bokeh highlights in the blurred photo. */
  bokeh: number;
  /** Aperture blades shaping the bokeh; 0 for round. */
  blades: number;
  /** Blur of the Environment background, from 0 (sharp) to 1 (fully diffuse). */
  envBlur: number;
}

export interface CameraSpec {
  position: [number, number, number];
  target: [number, number, number];
  focal: number; // mm, full-frame equivalent
  fStop: number; // 0 = depth of field off
  blades: number;
}

export interface PoseSpec {
  orientation: 'upright' | 'lying';
  yaw: number; // deg
}

export interface LookSpec {
  exposure: number; // EV
  toneMapping: 'agx' | 'aces' | 'neutral';
  vignette: number; // 0..1 darkening towards the corners of the final render
  /** White balance: the colour temperature (K) that appears white, and green–magenta tint (−100..100). */
  whiteBalance: number;
  tint: number;
}

export interface RenderSpec {
  width: number;
  height: number;
  samples: number;
  bounces: number;
  format: 'png' | 'jpeg';
  denoise: number; // 0..1 strength of the edge-preserving noise filter
  /** path: the GPU path tracer; raster: the real-time renderer, accumulated at the output size. */
  engine: 'path' | 'raster';
}

/** A Poly Haven texture laid over the whole net as one continuous sheet. */
export interface BoxTexture {
  id: string;
  name: string;
  /** Real-world width and height of the scan in mm. */
  size: [number, number];
  resolution: PhResolution;
  /** 1 shows the scan at its real size. */
  scale: number;
  /** Shift of the texture in mm, and its rotation in degrees. */
  offsetX: number;
  offsetY: number;
  rotation: number;
}

export type Easing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

/**
 * A view in the animation. The camera moves to it over `duration` seconds with the given easing
 * (the first keyframe is where the animation starts), then holds it for `hold` seconds.
 */
export interface Keyframe {
  id: string;
  camera: CameraSpec;
  duration: number;
  easing: Easing;
  hold: number;
}

export interface AnimationSpec {
  keyframes: Keyframe[];
  fps: number;
  /** raster: the real-time renderer; path: the path tracer, which is far slower. */
  engine: 'raster' | 'path';
  /** Raster: frames averaged into each video frame, for smooth edges and soft shadows. */
  quality: number;
  /** Path traced: samples per pixel in each video frame. */
  samples: number;
  /** video: MP4 (or WebM); gif: an animated GIF. */
  format: 'video' | 'gif';
  /** Whether a GIF plays on repeat. */
  loop: boolean;
}

export interface Project {
  version: 1;
  name: string;
  box: BoxSpec;
  faces: Record<FaceId, FaceStyle>;
  layers: Layer[];
  guides: Guide[];
  lights: Light[];
  environment: EnvironmentSpec;
  backdrop: BackdropSpec;
  surface: SurfaceSpec;
  background: BackgroundSpec;
  camera: CameraSpec;
  pose: PoseSpec;
  look: LookSpec;
  render: RenderSpec;
  animation: AnimationSpec;
  /** A Poly Haven texture covering the whole box, under the layers; null for plain face colours. */
  boxTexture: BoxTexture | null;
}

export interface Asset {
  id: string;
  name: string;
  kind: 'image' | 'hdri' | 'font';
  dataUrl: string;
  family?: string; // fonts
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
