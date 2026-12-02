import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  CanvasTexture,
  Color,
  Group,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  MeshBasicMaterial,
  PlaneGeometry,
  NeutralToneMapping,
  NoColorSpace,
  OrthographicCamera,
  RectAreaLight,
  SpotLight,
  HemisphereLight,
  PCFShadowMap,
  RectAreaLightNode,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGPURenderer,
  type Texture,
} from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import { WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import { RenderToScreenNodeMaterial } from 'three-gpu-pathtracer/src/webgpu/materials/RenderToScreenMaterial.js';
import { PhysicalCamera } from 'three-gpu-pathtracer/src/objects/PhysicalCamera.js';
import type { Asset, CameraSpec, Light, LookSpec, Project } from '../types';
import type { ComposedMaps } from '../compose';
import { coatedIor, FINISHES } from '../materials';
import { kelvinToRgb, rad } from '../lib/util';
import { createBoxGeometry } from './boxGeometry';
import { createFloorGeometry, createSweepGeometry } from './backdrop';
import { clearHdriCache, createStudioEnvironment, loadHdri, loadPolyHavenHdri } from './environment';
import { createSurface, onSurfaceTextureLoaded, surfaceHeight } from './surface';
import { halton, HiFiRaster } from './hifi';
import { installWhiteBalance, setWhiteBalance } from './whiteBalance';

let ltcReady = false;

/** Strength of the real-time ground bounce, calibrated against the path tracer. */
const BOUNCE_SCALE = 0.5;

/** Approximate colour of the surface the box stands on, for bounce light. */
function floorColour(p: Project): string {
  const s = p.surface;
  if (s.type === 'texture') return s.texture.tint;
  return p.backdrop.type === 'none' ? '#000000' : p.backdrop.color;
}

/**
 * Maps the Background blur slider (0 to 1) to three.js background blurriness. Blurriness acts as a
 * roughness: below about 0.03 it has no visible effect, by 0.1 the background is strongly blurred,
 * and by 0.4 it is a uniform wash. The slider therefore covers 0.03 to 0.18 on a gentle curve.
 */
function envBlurriness(v: number) {
  return v <= 0 ? 0 : ENV_BLUR_MIN + (ENV_BLUR_MAX - ENV_BLUR_MIN) * Math.pow(v, 1.6);
}
const ENV_BLUR_MIN = 0.03;
const ENV_BLUR_MAX = 0.18;

const SHADOW_SPREAD = 1.7;

/** A soft, blurred footprint used to ground the box in the real-time view. */
function createContactShadowTexture() {
  const N = 256;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const x = c.getContext('2d')!;
  const inner = N / SHADOW_SPREAD;
  const o = (N - inner) / 2;
  x.filter = `blur(${N * 0.07}px)`;
  x.fillStyle = 'rgba(0,0,0,0.55)';
  x.fillRect(o - N * 0.03, o - N * 0.03, inner + N * 0.06, inner + N * 0.06);
  x.filter = `blur(${N * 0.018}px)`;
  x.fillStyle = 'rgba(0,0,0,0.7)';
  x.fillRect(o, o, inner, inner);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

export const TONE_MAPPINGS = { agx: AgXToneMapping, aces: ACESFilmicToneMapping, neutral: NeutralToneMapping };

/** Vertical field of view (degrees) for a full-frame focal length, on a 24 mm high sensor. */
export function focalToFov(focal: number) {
  return (2 * Math.atan(12 / focal) * 180) / Math.PI;
}

/** The output frame drawn inside the viewport: the render aspect, fitted with a margin. */
export function frameRect(viewW: number, viewH: number, aspect: number, margin = 0.9) {
  let fw: number, fh: number;
  if (viewW / viewH > aspect) {
    fh = viewH * margin;
    fw = fh * aspect;
  } else {
    fw = viewW * margin;
    fh = fw / aspect;
  }
  return { x: (viewW - fw) / 2, y: (viewH - fh) / 2, w: fw, h: fh };
}

export function boxCentreHeight(p: Project) {
  return surfaceHeight(p) + (p.pose.orientation === 'upright' ? p.box.height : p.box.depth) / 2000;
}

/** Scene content shared by the interactive viewport and the final renderer. */
export class BoxScene {
  scene = new Scene();
  boxGroup = new Group();
  material = new MeshPhysicalMaterial();
  boxMesh: Mesh;
  backdropMaterial = new MeshStandardMaterial({ color: '#d9d6d0', roughness: 0.75 });
  backdrop: Mesh | null = null;
  surface: Mesh | null = null;
  lights = new Group();
  /** Objects used only by the real-time view; the path tracer works from the area lights. */
  rasterExtras = new Group();
  /** Shadow-casting spot lights standing in for the area lights in the real-time view. */
  rasterLights = new Group();
  bounce = new HemisphereLight(0x000000, 0xffffff, 0);
  private proxies: { light: SpotLight; centre: Vector3; right: Vector3; up: Vector3 }[] = [];
  contactShadow: Mesh;
  studioEnv = createStudioEnvironment();
  textures: Record<'color' | 'orm' | 'coat' | 'irid' | 'normal', CanvasTexture> | null = null;
  private envToken = 0;

  constructor() {
    this.boxMesh = new Mesh(createBoxGeometry({ width: 100, height: 100, depth: 100, bevel: 1 } as never), this.material);
    this.boxGroup.add(this.boxMesh);
    this.contactShadow = new Mesh(
      new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({ map: createContactShadowTexture(), transparent: true, depthWrite: false, color: '#000000', opacity: 0.85 }),
    );
    this.contactShadow.renderOrder = 1;
    this.contactShadow.visible = false;
    this.boxMesh.castShadow = true;
    this.boxMesh.receiveShadow = true;
    this.rasterExtras.add(this.contactShadow, this.rasterLights, this.bounce);
    this.scene.add(this.boxGroup, this.lights, this.rasterExtras);
  }

  /** Adds or removes the real-time-only helpers. */
  setRasterExtras(on: boolean) {
    if (on) this.scene.add(this.rasterExtras);
    else this.scene.remove(this.rasterExtras);
  }

  setGeometry(p: Project) {
    this.boxMesh.geometry.dispose();
    this.boxMesh.geometry = createBoxGeometry(p.box);
  }

  setPose(p: Project) {
    const g = this.boxGroup;
    g.rotation.order = 'YXZ';
    g.rotation.set(p.pose.orientation === 'lying' ? -Math.PI / 2 : 0, rad(p.pose.yaw), 0);
    g.position.set(0, boxCentreHeight(p), 0);
    g.updateMatrixWorld(true);
    const fw = p.box.width / 1000;
    const fd = (p.pose.orientation === 'upright' ? p.box.depth : p.box.height) / 1000;
    const s = this.contactShadow;
    s.scale.set(fw * SHADOW_SPREAD, 1, fd * SHADOW_SPREAD);
    s.rotation.set(0, rad(p.pose.yaw), 0);
    s.position.set(0, surfaceHeight(p) + 0.0004, 0);
    s.updateMatrixWorld(true);
  }

  /** Points the textures at freshly composited maps; recreates them when the size changes. */
  setMaps(maps: ComposedMaps) {
    const make = (c: HTMLCanvasElement, srgb: boolean) => {
      const t = new CanvasTexture(c);
      t.flipY = false;
      t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
      t.anisotropy = 8;
      return t;
    };
    const t = this.textures;
    if (!t || t.color.image !== maps.color || this.texSize !== `${maps.color.width}x${maps.color.height}`) {
      if (t) Object.values(t).forEach((x) => x.dispose());
      this.textures = {
        color: make(maps.color, true),
        orm: make(maps.orm, false),
        coat: make(maps.coat, false),
        irid: make(maps.irid, false),
        normal: make(maps.normal, false),
      };
      this.texSize = `${maps.color.width}x${maps.color.height}`;
    } else {
      t.color.needsUpdate = true;
      t.orm.needsUpdate = true;
      t.coat.needsUpdate = true;
      t.irid.needsUpdate = true;
      if (this.normalVersion !== maps.normalVersion) t.normal.needsUpdate = true;
    }
    this.normalVersion = maps.normalVersion;
    const m = this.material;
    const tx = this.textures!;
    m.map = tx.color;
    m.roughnessMap = tx.orm;
    m.metalnessMap = tx.orm;
    m.normalMap = tx.normal;
    m.clearcoatMap = tx.coat;
    m.clearcoatRoughnessMap = tx.coat;
    m.iridescenceMap = maps.hasIridescence ? tx.irid : null;
    m.iridescence = maps.hasIridescence ? 1 : 0;
    m.needsUpdate = true;
  }
  texSize = '';
  private normalVersion = -1;

  setFinish(p: Project) {
    const f = FINISHES[p.box.finish];
    const m = this.material;
    m.roughness = 1;
    m.metalness = 1;
    m.clearcoat = 1;
    m.clearcoatRoughness = 1;
    // Soft-touch film gives a faint, neutral velvet sheen at grazing angles.
    m.ior = coatedIor(p.box.shine);
    m.sheen = f.sheen;
    m.sheenRoughness = 0.8;
    m.sheenColor = new Color(0.22, 0.22, 0.22);
    m.iridescenceIOR = 1.8;
    m.iridescenceThicknessRange = [250, 900];
    m.normalScale = new Vector2(1, 1);
    m.needsUpdate = true;
  }

  setBackdrop(p: Project) {
    const type = p.backdrop.type;
    if (this.backdrop && this.backdrop.userData.type !== type) {
      this.scene.remove(this.backdrop);
      this.backdrop.geometry.dispose();
      this.backdrop = null;
    }
    if (!this.backdrop && type !== 'none') {
      this.backdrop = new Mesh(type === 'sweep' ? createSweepGeometry() : createFloorGeometry(), this.backdropMaterial);
      this.backdrop.userData.type = type;
      this.backdrop.receiveShadow = true;
      this.scene.add(this.backdrop);
    }
    this.backdropMaterial.color.set(p.backdrop.color);
    this.backdropMaterial.roughness = p.backdrop.roughness;
    this.backdropMaterial.needsUpdate = true;
  }

  setSurface(p: Project) {
    if (this.surface) {
      this.scene.remove(this.surface);
      this.surface.geometry.dispose();
      (this.surface.material as MeshPhysicalMaterial).dispose();
    }
    this.surface = createSurface(p);
    if (this.surface) {
      this.surface.castShadow = true;
      this.surface.receiveShadow = true;
      this.scene.add(this.surface);
    }
  }

  setLights(lights: Light[], target: Vector3) {
    this.lights.clear();
    this.rasterLights.clear();
    this.proxies = [];
    for (const l of lights) {
      if (!l.enabled || l.intensity <= 0) continue;
      const [r, g, b] = kelvinToRgb(l.kelvin);
      const light = new RectAreaLight(new Color().setRGB(r, g, b, SRGBColorSpace), l.intensity, l.width, l.height);
      const az = rad(l.azimuth);
      const el = rad(l.elevation);
      light.position.set(
        target.x + l.distance * Math.cos(el) * Math.sin(az),
        target.y + l.distance * Math.sin(el),
        target.z + l.distance * Math.cos(el) * Math.cos(az),
      );
      light.lookAt(target);
      this.lights.add(light);

      // Shadow-casting stand-in for the real-time view: a spot light of the same on-axis
      // intensity (radiance times area), moved across the softbox from frame to frame.
      light.updateMatrixWorld(true);
      // A wide, soft-edged cone approximates the cosine spread of a diffuse softbox.
      const spot = new SpotLight(light.color, l.intensity * l.width * l.height, 0, rad(72), 0.85, 2);
      spot.castShadow = true;
      spot.shadow.mapSize.set(2048, 2048);
      // A small positive bias: a negative one pulled the shadow away from where the box meets
      // the floor, leaving a bright wedge of light in the darkest part of the shadow.
      spot.shadow.bias = 0.0002;
      spot.shadow.normalBias = 0.0015;
      spot.shadow.radius = 2;
      spot.shadow.camera.near = 0.05;
      spot.shadow.camera.far = 8;
      spot.target.position.copy(target);
      this.rasterLights.add(spot, spot.target);
      const m = light.matrixWorld.elements;
      this.proxies.push({
        light: spot,
        centre: light.position.clone(),
        right: new Vector3(m[0], m[1], m[2]).normalize().multiplyScalar(l.width),
        up: new Vector3(m[4], m[5], m[6]).normalize().multiplyScalar(l.height),
      });
    }
    this.lights.updateMatrixWorld(true);
    this.placeProxies(-1);
  }

  /**
   * Light reflected from the floor onto the sides of the box. Screen-space bounce light
   * underestimates it because the floor is seen at a grazing angle, so the real-time view adds a
   * fill from below, coloured like the floor and scaled by the light actually reaching the floor.
   */
  setBounce(p: Project) {
    let illuminance = 0;
    for (const l of p.lights) {
      if (!l.enabled || l.intensity <= 0) continue;
      illuminance += (l.intensity * l.width * l.height * Math.max(0, Math.sin(rad(l.elevation)))) / (l.distance * l.distance);
    }
    illuminance += (p.environment.mode === 'none' ? 0 : p.environment.intensity) * Math.PI;
    const floor = new Color(floorColour(p));
    this.bounce.color.setRGB(0, 0, 0);
    this.bounce.groundColor.copy(floor);
    this.bounce.intensity = BOUNCE_SCALE * illuminance;
  }

  /**
   * Positions the light stand-ins: at each softbox centre for `sample < 0`, otherwise at a
   * well-spread point across its surface, so that averaged frames give area-light shadows.
   */
  placeProxies(sample: number) {
    this.proxies.forEach((p, i) => {
      p.light.position.copy(p.centre);
      if (sample >= 0) {
        const n = sample + 1 + i * 17;
        p.light.position.addScaledVector(p.right, halton(n, 2) - 0.5).addScaledVector(p.up, halton(n, 3) - 0.5);
      }
      p.light.updateMatrixWorld();
      p.light.target.updateMatrixWorld();
    });
  }

  /** Applies environment and background; resolves once any HDRI has loaded. */
  async setEnvironment(p: Project, assets: Record<string, Asset>) {
    const token = ++this.envToken;
    const env = p.environment;
    let tex: Texture | null = null;
    if (env.mode === 'polyhaven') {
      // Fall back to the generated gradient if Poly Haven cannot be reached.
      tex = await loadPolyHavenHdri(env.polyhaven.id, env.polyhaven.resolution).catch((e) => {
        console.warn(`The ${env.polyhaven.name} HDRI could not be loaded`, e);
        return this.studioEnv;
      });
    } else if (env.mode === 'studio') tex = this.studioEnv;
    else if (env.mode === 'hdri' && env.hdri && assets[env.hdri]) tex = await loadHdri(assets[env.hdri]);
    if (token !== this.envToken) return false;
    const s = this.scene;
    s.environment = tex;
    s.environmentIntensity = env.mode === 'none' ? 0 : env.intensity;
    s.environmentRotation.set(0, rad(env.rotation), 0);
    if (p.background.mode === 'color') s.background = new Color(p.background.color);
    else if (p.background.mode === 'environment' && tex) s.background = tex;
    else s.background = null;
    s.backgroundIntensity = env.intensity;
    s.backgroundBlurriness = envBlurriness(p.background.envBlur);
    s.backgroundRotation.set(0, rad(env.rotation), 0);
    return true;
  }
}

export function applyCamera(camera: PhysicalCamera, spec: CameraSpec, fovScale = 1) {
  camera.position.set(...spec.position);
  camera.lookAt(new Vector3(...spec.target));
  const half = Math.atan(12 / spec.focal);
  camera.fov = (2 * Math.atan(Math.tan(half) * fovScale) * 180) / Math.PI;
  camera.focusDistance = camera.position.distanceTo(new Vector3(...spec.target));
  camera.bokehSize = spec.fStop > 0 ? spec.focal / spec.fStop : 0;
  camera.apertureBlades = spec.blades;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

export function applyLook(renderer: WebGPURenderer, look: LookSpec) {
  installWhiteBalance(renderer);
  setWhiteBalance(look);
  renderer.toneMapping = TONE_MAPPINGS[look.toneMapping];
  renderer.toneMappingExposure = Math.pow(2, look.exposure);
}

export type PreviewMode = 'auto' | 'raster' | 'path';

export interface ViewportStats {
  samples: number;
  /** Samples at which the path-traced preview stops. */
  target: number;
  /** What is on screen now: the rasterised model or path-traced samples. */
  showing: 'path' | 'raster';
  mode: PreviewMode;
  webgpu: boolean;
}

/** Idle time after the last change before the real-time view starts path tracing. */
const REFINE_DELAY = 400;

/** Pixel budget for the path-traced preview; the result is scaled up to fill the view. */
const PREVIEW_PIXELS = 1.0e6;
/**
 * The path-traced preview is meant to be quick, so it has its own settings rather than the Render
 * dialog's: it stops refining at this many samples and traces this many bounces.
 */
const PREVIEW_SAMPLES = 128;
const PREVIEW_BOUNCES = 4;

export interface ViewportCallbacks {
  onCamera: (spec: CameraSpec) => void;
  onStats: (stats: ViewportStats) => void;
}

/**
 * The interactive 3D preview. In 'auto' mode the model is rasterised while the camera or scene
 * is changing and cross-fades to a progressive path trace once everything is still.
 */
export class Viewport {
  renderer!: WebGPURenderer;
  pathTracer: WebGPUPathTracer | null = null;
  content = new BoxScene();
  camera = new PhysicalCamera(35, 1, 0.01, 100);
  controls!: OrbitControls;
  mode: PreviewMode = 'raster';
  webgpu = false;
  renderAspect = 4 / 5;
  paused = false;

  private prev: Partial<Project> = {};
  private prevAssets: Record<string, Asset> | null = null;
  private prevMaps = -1;
  private needs = { scene: true, materials: false, lights: false, env: false, transforms: false, camera: false };
  private disposed = false;
  private cameraSpec: CameraSpec | null = null;
  private frames = 0;
  private interacting = false;
  private lastChange = 0;
  private hifi: HiFiRaster | null = null;
  private hifiFailed = false;
  private accumulationKey = -1;
  /** Camera for the trace: the output framing rather than the wider viewport. */
  private traceCamera = new PhysicalCamera(35, 1, 0.01, 100);
  private overlayScene = new Scene();
  private overlayCamera = new OrthographicCamera(0, 1, 1, 0, -1, 1);
  private overlay = new Mesh(new PlaneGeometry(1, 1), new RenderToScreenNodeMaterial());
  private refining = false;
  private unsubSurface: (() => void) | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private cb: ViewportCallbacks,
  ) {}

  async init() {
    this.webgpu = !!(navigator as Navigator & { gpu?: unknown }).gpu;
    this.renderer = new WebGPURenderer({ canvas: this.canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    await this.renderer.init();
    installWhiteBalance(this.renderer);
    this.webgpu = this.webgpu && (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
    if (!ltcReady) {
      RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());
      ltcReady = true;
    }
    // Transparent where nothing is drawn, so a background photo behind the canvas shows through.
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    try {
      this.hifi = new HiFiRaster(this.renderer, this.content.scene, this.camera);
    } catch (e) {
      console.warn('High-fidelity rasteriser unavailable; using the basic one.', e);
    }
    if (this.webgpu) {
      const pt = new WebGPUPathTracer(this.renderer);
      pt.maxBounces = PREVIEW_BOUNCES;
      pt.filterGlossyFactor = 0.4;
      pt.frameBudget = 500_000;
      pt.lowResScale = 0.25;
      this.pathTracer = pt;
      this.configureTracer();
      // Drawn over the finished raster image regardless of its depth.
      const om = this.overlay.material as RenderToScreenNodeMaterial;
      om.depthTest = false;
      om.depthWrite = false;
      this.overlayScene.add(this.overlay);
    } else {
      this.mode = 'raster';
    }

    this.unsubSurface = onSurfaceTextureLoaded(() => {
      this.needs.materials = true;
      this.restartRefinement();
    });
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.minDistance = 0.08;
    this.controls.maxDistance = 6;
    // The camera may go anywhere from directly above the box to directly below it.
    this.controls.minPolarAngle = 0;
    this.controls.maxPolarAngle = Math.PI;
    this.controls.addEventListener('change', () => {
      this.needs.camera = true;
      this.lastChange = performance.now();
    });
    this.controls.addEventListener('start', () => (this.interacting = true));
    this.controls.addEventListener('end', () => {
      this.interacting = false;
      const spec = this.readCamera();
      this.cameraSpec = spec;
      this.cb.onCamera(spec);
    });
    this.renderer.setAnimationLoop(this.loop);
  }

  readCamera(): CameraSpec {
    const base = this.cameraSpec!;
    const p = this.camera.position;
    const t = this.controls.target;
    const r = (v: number) => Math.round(v * 10000) / 10000;
    return { ...base, position: [r(p.x), r(p.y), r(p.z)], target: [r(t.x), r(t.y), r(t.z)] };
  }

  setMode(mode: PreviewMode) {
    const m = this.pathTracer ? mode : 'raster';
    if (m === this.mode) return;
    this.mode = m;
    this.refining = false;
    this.configureTracer();
    this.needs.scene = true;
  }

  /**
   * The trace covers only the output frame and is composited over the rasterised view by this
   * class. The explicit path-traced mode shows it at once; the real-time mode fades it in once
   * the image is reasonably clean.
   */
  private sampleTarget = PREVIEW_SAMPLES;

  private configureTracer() {
    const pt = this.pathTracer;
    if (!pt) return;
    pt.dynamicLowRes = false;
    pt.renderDelay = 0;
    pt.synchronizeRenderSize = false;
    // The preview stops refining at the sample count the final render would use.
    pt.maxSamples = this.sampleTarget;
    if (this.mode === 'path') {
      pt.fadeDuration = 0;
      pt.minSamples = 0;
    } else {
      pt.fadeDuration = 400;
      pt.minSamples = 24;
    }
  }

  /** Sizes the trace to the output frame, within the preview pixel budget, and places its quad. */
  private layoutTrace() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h || !this.pathTracer) return;
    const f = frameRect(w, h, this.renderAspect);
    const dpr = this.renderer.getPixelRatio();
    const scale = Math.min(1, Math.sqrt(PREVIEW_PIXELS / (f.w * f.h * dpr * dpr)));
    this.pathTracer.setSize(Math.max(1, Math.round(f.w * dpr * scale)), Math.max(1, Math.round(f.h * dpr * scale)));
    const cam = this.overlayCamera;
    cam.left = 0;
    cam.right = w;
    cam.top = h;
    cam.bottom = 0;
    cam.updateProjectionMatrix();
    this.overlay.scale.set(f.w, f.h, 1);
    this.overlay.position.set(f.x + f.w / 2, h - (f.y + f.h / 2), 0);
    this.overlay.updateMatrixWorld();
    this.needs.camera = true;
  }

  /** The trace camera sees exactly what the output frame shows: the render camera's framing. */
  private syncTraceCamera() {
    const t = this.traceCamera;
    const c = this.camera;
    t.position.copy(c.position);
    t.quaternion.copy(c.quaternion);
    t.fov = this.cameraSpec ? focalToFov(this.cameraSpec.focal) : c.fov;
    t.aspect = this.renderAspect;
    // Focus on the orbit target as it is now: zooming with the controls moves the camera without
    // going through applyCamera, so the camera's own focus distance would be out of date.
    t.focusDistance = c.position.distanceTo(this.controls.target);
    t.updateProjectionMatrix();
    // Aperture diameter in mm, from the lens settings (set after the field of view, which it depends on).
    const spec = this.cameraSpec;
    t.bokehSize = spec && spec.fStop > 0 ? spec.focal / spec.fStop : 0;
    t.apertureBlades = spec?.blades ?? 0;
    t.updateMatrixWorld();
  }

  private savedCamera: CameraSpec | null = null;

  /**
   * Shows the view from a camera other than the project's, for animation playback, without
   * recording anything in the project. The orbit controls are off and the real-time view is used,
   * as during a drag. Passing null restores the project's camera.
   */
  setCameraOverride(spec: CameraSpec | null) {
    if (spec) {
      if (!this.savedCamera) this.savedCamera = this.cameraSpec;
      this.controls.enabled = false;
      this.interacting = true;
    } else {
      if (!this.savedCamera) return;
      spec = this.savedCamera;
      this.savedCamera = null;
      this.controls.enabled = true;
      this.interacting = false;
    }
    this.cameraSpec = spec;
    applyCamera(this.camera, spec, this.fovScale());
    this.controls.target.set(...spec.target);
    this.needs.camera = true;
    this.lastChange = performance.now();
  }

  setRenderAspect(aspect: number) {
    if (aspect === this.renderAspect) return;
    this.renderAspect = aspect;
    this.updateCameraProjection();
    this.layoutTrace();
  }

  private fovScale() {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    const f = frameRect(w, h, this.renderAspect);
    return h / f.h;
  }

  private updateCameraProjection() {
    if (!this.cameraSpec) return;
    const half = Math.atan(12 / this.cameraSpec.focal);
    this.camera.fov = (2 * Math.atan(Math.tan(half) * this.fovScale()) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
    this.needs.camera = true;
  }

  resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h || !this.renderer) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.updateCameraProjection();
    this.layoutTrace();
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    this.hifi?.setSize(size.x, size.y);
  }

  /** Synchronises the scene with the project, doing only the work each change needs. */
  update(p: Project, assets: Record<string, Asset>, maps: ComposedMaps | null, mapsVersion: number) {
    const prev = this.prev;
    this.lastChange = performance.now();
    const c = this.content;
    if (prev.box !== p.box) {
      if (!prev.box || prev.box.width !== p.box.width || prev.box.height !== p.box.height || prev.box.depth !== p.box.depth || prev.box.bevel !== p.box.bevel || prev.box.bulge !== p.box.bulge) {
        c.setGeometry(p);
        this.needs.scene = true;
      }
      c.setFinish(p);
      this.needs.materials = true;
    }
    if (prev.surface !== p.surface || (prev.box !== p.box && p.surface.type !== 'none')) {
      const sizeChanged = !prev.box || prev.box.width !== p.box.width || prev.box.height !== p.box.height || prev.box.depth !== p.box.depth;
      if (prev.surface !== p.surface || sizeChanged) {
        c.setSurface(p);
        this.needs.scene = true;
      }
    }
    if (prev.pose !== p.pose || prev.box !== p.box || prev.surface?.type !== p.surface.type) {
      c.setPose(p);
      this.needs.transforms = true;
      this.needs.lights = true;
    }
    if (maps && mapsVersion !== this.prevMaps) {
      const sizeChanged = !c.textures || c.texSize !== `${maps.color.width}x${maps.color.height}`;
      c.setMaps(maps);
      this.prevMaps = mapsVersion;
      if (sizeChanged) this.needs.scene = true;
      else this.needs.materials = true;
    }
    if (prev.backdrop !== p.backdrop) {
      const typeChanged = prev.backdrop?.type !== p.backdrop.type;
      c.setBackdrop(p);
      if (typeChanged) this.needs.scene = true;
      else this.needs.materials = true;
    }
    if (prev.lights !== p.lights || prev.backdrop !== p.backdrop || prev.surface !== p.surface || prev.environment !== p.environment) c.setBounce(p);
    if (prev.lights !== p.lights || prev.pose !== p.pose || prev.box !== p.box || prev.surface?.type !== p.surface.type) {
      c.setLights(p.lights, new Vector3(0, boxCentreHeight(p), 0));
      this.needs.lights = true;
    }
    if (prev.environment !== p.environment || prev.background !== p.background || this.prevAssets !== assets) {
      c.setEnvironment(p, assets).then((ok) => {
        if (ok) {
          this.needs.env = true;
          this.restartRefinement();
        }
      });
    }
    if (prev.camera !== p.camera) {
      const echo = this.cameraSpec && JSON.stringify(this.cameraSpec) === JSON.stringify(p.camera);
      this.cameraSpec = p.camera;
      if (!echo) {
        applyCamera(this.camera, p.camera, this.fovScale());
        this.controls.target.set(...p.camera.target);
        this.controls.update();
      } else {
        this.updateCameraProjection();
      }
      this.needs.camera = true;
    }
    if (prev.look !== p.look) applyLook(this.renderer, p.look);
    if (prev.render !== p.render) this.setRenderAspect(p.render.width / p.render.height);
    this.prev = { box: p.box, pose: p.pose, backdrop: p.backdrop, surface: p.surface, lights: p.lights, environment: p.environment, background: p.background, camera: p.camera, look: p.look, render: p.render };
    this.prevAssets = assets;
  }

  /** Moves the camera back along its current direction so the box fills the output frame. */
  /**
   * The linear scene colour under a point on the canvas (in client coordinates), before white
   * balance and tone mapping, or null where nothing is drawn there.
   */
  async sampleColour(clientX: number, clientY: number): Promise<[number, number, number] | null> {
    if (!this.hifi || this.hifiFailed) return null;
    const rect = this.canvas.getBoundingClientRect();
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    const x = ((clientX - rect.left) / rect.width) * size.x;
    const y = ((clientY - rect.top) / rect.height) * size.y;
    const [r, g, b, a] = await this.hifi.sample(x, y);
    return a < 0.5 ? null : [r, g, b];
  }

  frameBox(p: Project): CameraSpec {
    // Keep the direction of the camera given in the project (a preset passes its own).
    const spec = p.camera;
    const target = new Vector3(0, boxCentreHeight(p), 0);
    const dir = new Vector3(...spec.position).sub(new Vector3(...spec.target)).normalize();
    const radius = Math.hypot(p.box.width, p.box.height, p.box.depth) / 2000;
    const half = Math.atan(12 / spec.focal);
    const halfH = Math.min(half, Math.atan(Math.tan(half) * this.renderAspect));
    const dist = (radius / Math.sin(halfH)) * 1.08;
    const pos = target.clone().addScaledVector(dir, dist);
    const r = (v: number) => Math.round(v * 10000) / 10000;
    return { ...spec, position: [r(pos.x), r(pos.y), r(pos.z)], target: [r(target.x), r(target.y), r(target.z)] };
  }

  /** Applies pending scene changes to the path tracer. Changes accumulate while rasterising. */
  private flush() {
    const pt = this.pathTracer;
    const n = this.needs;
    if (!pt || !Object.values(n).some(Boolean)) return;
    // The real-time stand-in lights stay out of the traced scene.
    const extras = this.content.rasterExtras.parent === this.content.scene;
    this.content.setRasterExtras(false);
    if (n.scene) {
      this.content.scene.updateMatrixWorld(true);
      this.syncTraceCamera();
      pt.setScene(this.content.scene, this.traceCamera);
    } else {
      if (n.transforms) pt.updateTransforms();
      if (n.materials) pt.updateMaterials();
      if (n.lights) pt.updateLights();
      if (n.env) pt.updateEnvironment();
      if (n.camera) {
        this.syncTraceCamera();
        pt.updateCamera();
      }
    }
    this.content.setRasterExtras(extras);
    Object.keys(n).forEach((k) => (n[k as keyof typeof n] = false));
  }

  /**
   * Rasterises the view. With the high-fidelity pipeline, frames accumulate while the view is
   * still; any change restarts the average. The area lights are hidden for this pass because the
   * shadow-casting stand-ins replace them.
   */
  private renderRaster(idle: boolean) {
    const c = this.content;
    const hifi = this.hifi;
    if (hifi && !this.hifiFailed) {
      try {
        if (!idle || this.accumulationKey !== this.lastChange) {
          hifi.reset();
          this.accumulationKey = this.lastChange;
        }
        c.setRasterExtras(true);
        c.placeProxies(idle && hifi.samples > 0 ? hifi.samples : -1);
        hifi.render(idle);
        return;
      } catch (e) {
        console.error('High-fidelity rasteriser failed; falling back to the basic one.', e);
        this.hifiFailed = true;
      }
    }
    // Basic rasteriser: area lights without shadows, grounded by a soft contact shadow.
    c.contactShadow.visible = true;
    c.rasterLights.visible = false;
    this.renderer.render(c.scene, this.camera);
    c.rasterLights.visible = true;
    c.contactShadow.visible = false;
  }

  /** Pending scene changes are applied before the next path-traced frame. */
  invalidate() {
    this.needs.scene = true;
    this.restartRefinement();
  }

  /**
   * Starts the real-time view's frame averaging (and the path-traced preview) again. Anything that
   * changes the picture must call this, including loads that finish later, such as an HDRI or a
   * surface texture; otherwise new frames are blended into old ones and the change fades in slowly.
   */
  private restartRefinement() {
    this.lastChange = performance.now();
  }

  /** Runs from the renderer's animation loop, which also advances the effects' frame counter. */
  private loop = () => {
    if (this.disposed || this.paused) return;
    this.controls.update();
    // The camera stays in sync with the controls; record that so damping updates the tracer.
    if (this.needs.camera) this.camera.updateMatrixWorld();
    if (!this.content.textures) return;
    try {
      const pt = this.pathTracer;
      // Path tracing runs constantly in 'path' mode, and in 'auto' mode once the view is still.
      const idle = !this.interacting && performance.now() - this.lastChange > REFINE_DELAY;
      // While the view is being dragged, path mode shows the raster view, which keeps up with the
      // movement; tracing starts again from the new viewpoint once the drag ends.
      const tracing = !!pt && ((this.mode === 'path' && !this.interacting) || (this.mode === 'auto' && idle));
      if (tracing && pt) {
        if (!this.refining) {
          this.refining = true;
          this.flush();
          pt.reset();
        } else this.flush();
        // Accumulates samples; its own full-canvas presentation is drawn over below.
        pt.renderSample();
      } else this.refining = false;

      // The whole view is rasterised; the trace then replaces the area inside the crop marks.
      this.renderRaster(idle);
      if (tracing && pt?.target) {
        const m = this.overlay.material as RenderToScreenNodeMaterial;
        m.texture = pt.target;
        m.fromTexture = pt.target;
        m.transition = 1;
        m.opacity = this.mode === 'path' ? 1 : pt.fadeState;
        if (m.opacity > 0) {
          const auto = this.renderer.autoClear;
          this.renderer.autoClear = false;
          this.renderer.render(this.overlayScene, this.overlayCamera);
          this.renderer.autoClear = auto;
        }
      }
    } catch (e) {
      console.error(e);
    }
    if (++this.frames % 15 === 0) this.reportStats();
  };

  private async reportStats() {
    const tracing = this.pathTracer && ((this.mode === 'path' && !this.interacting) || (this.mode === 'auto' && this.refining));
    if (tracing) {
      try {
        const counts = await this.pathTracer!.getSampleCountsAsync();
        this.cb.onStats({ samples: Math.floor(counts.avg), target: this.sampleTarget, showing: 'path', mode: this.mode, webgpu: this.webgpu });
      } catch {
        /* readback can fail during a reset */
      }
    } else {
      this.cb.onStats({ samples: 0, target: this.sampleTarget, showing: 'raster', mode: this.mode, webgpu: this.webgpu });
    }
  }

  get isInteracting() {
    return this.interacting;
  }

  dispose() {
    this.disposed = true;
    this.unsubSurface?.();
    this.renderer?.setAnimationLoop(null);
    this.controls?.dispose();
    this.pathTracer?.dispose();
    this.renderer?.dispose();
    clearHdriCache();
  }
}

export { PhysicalCamera };

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
