import {
  DataUtils,
  HalfFloatType,
  LinearFilter,
  MeshBasicNodeMaterial,
  NodeMaterial,
  QuadMesh,
  RenderPipeline,
  RenderTarget,
  UnsignedByteType,
  type PerspectiveCamera,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  clearcoat,
  clearcoatRoughness,
  positionView,
  convertToTexture,
  diffuseColor,
  float,
  metalness,
  mix,
  mrt,
  normalView,
  output,
  packNormalToRGB,
  pass,
  roughness,
  sample,
  smoothstep,
  texture,
  uniform,
  unpackRGBToNormal,
  vec2,
  vec4,
} from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { installSplitLighting, splitLights } from './splitLighting';

installSplitLighting();
import { ssr } from 'three/addons/tsl/display/SSRNode.js';

/** Number of frames averaged once the view is still. */
export const MAX_ACCUMULATION = 96;

/**
 * High-fidelity rasteriser for the real-time view.
 *
 * Each frame renders the scene with shadow-casting proxies for the area lights, then adds
 * screen-space global illumination (bounce light and ambient occlusion) and screen-space
 * reflections. While the view is still, frames are averaged in linear light: the light proxies
 * move to random points across each softbox and the camera jitters by a fraction of a pixel, so
 * the average converges to true area-light soft shadows, clean bounce light and anti-aliased edges.
 */
export class HiFiRaster {
  /** Bounce light and reflection effects, kept for tuning. */
  gi: ReturnType<typeof ssgi>;
  reflections: ReturnType<typeof ssr>;
  /** Frames averaged so far; 0 means the next frame starts a new accumulation. */
  samples = 0;

  private pipeline: RenderPipeline;
  private frame: RenderTarget;
  private acc: [RenderTarget, RenderTarget];
  private accIndex = 0;
  private weight = uniform(1);
  private prevNode: ReturnType<typeof texture>;
  private frameNode: ReturnType<typeof texture>;
  private accumulate: QuadMesh;
  private displayNode: ReturnType<typeof texture>;
  private display: QuadMesh;
  private width = 1;
  private height = 1;

  constructor(
    private renderer: WebGPURenderer,
    scene: Scene,
    private camera: PerspectiveCamera,
  ) {
    const scenePass = pass(scene, camera);
    // The reflection effect weights each reflection by the value in the first channel. three.js
    // passes metalness there, which leaves glass, varnish and laminate (non-metals) unreflective,
    // so store the surface's actual reflectance instead: Schlick Fresnel for the base layer plus
    // the clear coat, or full reflectance for metals. Glossy coats also reflect with the coat's
    // roughness rather than the board's.
    const nDotV = normalView.dot(positionView.negate().normalize()).clamp(0, 1);
    const fresnel = float(0.04).add(float(0.96).mul(float(1).sub(nDotV).pow(5)));
    const coat = clearcoat.clamp(0, 1);
    const glossRoughness = mix(roughness, clearcoatRoughness, coat);
    // Rough surfaces scatter reflections too widely to show a distinct image of anything; their
    // broad sheen already comes from the environment lighting.
    const distinct = float(1).sub(smoothstep(0.2, 0.55, glossRoughness));
    const reflectance = metalness.max(fresnel.mul(coat.add(1)).min(1)).mul(distinct);
    scenePass.setMRT(
      mrt({
        output,
        diffuseColor,
        normal: packNormalToRGB(normalView),
        metalrough: vec2(reflectance, glossRoughness),
      }),
    );
    scenePass.getTexture('normal').type = UnsignedByteType;
    scenePass.getTexture('metalrough').type = UnsignedByteType;
    scenePass.getTexture('diffuseColor').type = UnsignedByteType;

    const color = scenePass.getTextureNode('output');
    const diffuse = scenePass.getTextureNode('diffuseColor');
    const depth = scenePass.getTextureNode('depth');
    const normalTex = scenePass.getTextureNode('normal');
    const metalRough = scenePass.getTextureNode('metalrough');
    const normal = sample((uv) => unpackRGBToNormal(normalTex.sample(uv)));

    // Bounce light and ambient occlusion
    const gi = ssgi(color, depth, normal, camera);
    this.gi = gi;
    gi.sliceCount.value = 2;
    gi.stepCount.value = 10;
    // Calibrated against the path tracer on the default studio scene.
    gi.radius.value = 6;
    gi.giIntensity.value = 8;
    gi.aoIntensity.value = 0.6;
    const ao = gi.getAONode();
    const bounce = gi.getGINode();
    const lit = vec4(color.rgb.mul(ao).add(diffuse.rgb.mul(bounce.rgb)), color.a);

    // Reflections of the scene in glossy surfaces: varnished tabletops, laminated board
    const litTexture = convertToTexture(lit);
    const reflections = ssr(litTexture, depth, normal, {
      // Holds reflectance rather than metalness; see above.
      metalnessNode: metalRough.r,
      roughnessNode: metalRough.g,
      reflectNonMetals: true,
      camera,
    });
    reflections.maxDistance.value = 0.6;
    reflections.thickness.value = 0.015;
    reflections.quality.value = 0.6;
    reflections.intensity.value = 1;
    this.reflections = reflections;

    this.pipeline = new RenderPipeline(renderer, vec4(lit.rgb.add(reflections.rgb), lit.a));
    // Keep the result in linear light so frames can be averaged before tone mapping.
    this.pipeline.outputColorTransform = false;

    const rt = () =>
      new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
    this.frame = rt();
    this.acc = [rt(), rt()];
    this.prevNode = texture(this.acc[0].texture);
    this.frameNode = texture(this.frame.texture);
    this.displayNode = texture(this.acc[0].texture);

    const accMat = new NodeMaterial();
    // The texture nodes are vec4 at runtime; the type definitions do not express that.
    accMat.fragmentNode = mix(this.prevNode as never, this.frameNode as never, this.weight);
    this.accumulate = new QuadMesh(accMat);

    const displayMat = new MeshBasicNodeMaterial();
    displayMat.colorNode = this.displayNode as never;
    displayMat.opacityNode = float((this.displayNode as unknown as { a: never }).a);
    displayMat.transparent = true;
    this.display = new QuadMesh(displayMat);
  }

  setSize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.frame.setSize(width, height);
    this.acc[0].setSize(width, height);
    this.acc[1].setSize(width, height);
    this.samples = 0;
  }

  reset() {
    this.samples = 0;
  }

  get converged() {
    return this.samples >= MAX_ACCUMULATION;
  }

  /**
   * Renders one frame into the accumulation (unless converged) and presents the average to the
   * canvas. `jitter` enables the sub-pixel camera offsets used while the view is still.
   */
  render(jitter: boolean) {
    const r = this.renderer;
    if (!this.converged) {
      const cam = this.camera;
      if (jitter && this.samples > 0) {
        const jx = halton(this.samples, 2) - 0.5;
        const jy = halton(this.samples, 3) - 0.5;
        cam.setViewOffset(this.width, this.height, jx, jy, this.width, this.height);
      }
      r.setRenderTarget(this.frame);
      // Spot stand-ins light the diffuse and shadows; the area lights give the highlights.
      splitLights.value = 1;
      this.pipeline.render();
      splitLights.value = 0;
      if (cam.view) cam.clearViewOffset();

      const prev = this.acc[this.accIndex];
      const next = this.acc[1 - this.accIndex];
      this.prevNode.value = prev.texture;
      this.frameNode.value = this.frame.texture;
      this.weight.value = 1 / (this.samples + 1);
      r.setRenderTarget(next);
      this.accumulate.render(r);
      this.accIndex = 1 - this.accIndex;
      this.samples++;
    }
    r.setRenderTarget(null);
    this.displayNode.value = this.acc[this.accIndex].texture;
    this.display.render(r);
  }

  /**
   * Starts a new frame for effects that update once per frame, such as the scene pass. The 3D view's
   * animation loop does this itself; offscreen renders, which have no loop, call it before each pass,
   * or every pass would show the first one again.
   */
  advanceFrame() {
    (this.renderer as unknown as { _nodes: { nodeFrame: { update(): void } } })._nodes.nodeFrame.update();
  }

  /**
   * Average linear colour (before white balance and tone mapping) of a small square of the
   * accumulated image, centred on a pixel. Alpha is low where nothing was drawn.
   */
  async sample(x: number, y: number, radius = 2): Promise<[number, number, number, number]> {
    const size = radius * 2 + 1;
    const x0 = Math.max(0, Math.min(this.width - size, Math.round(x) - radius));
    const y0 = Math.max(0, Math.min(this.height - size, Math.round(y) - radius));
    const data = await this.renderer.readRenderTargetPixelsAsync(this.acc[this.accIndex], x0, y0, size, size);
    const half = data instanceof Uint16Array;
    // WebGPU pads each row of a texture readback to a multiple of 256 bytes.
    const stride = Math.ceil((size * 4 * data.BYTES_PER_ELEMENT) / 256) * (256 / data.BYTES_PER_ELEMENT);
    const sum = [0, 0, 0, 0];
    for (let row = 0; row < size; row++) {
      for (let i = 0; i < size * 4; i++) {
        const v = data[row * stride + i];
        sum[i % 4] += half ? DataUtils.fromHalfFloat(v) : Number(v);
      }
    }
    const n = size * size;
    return [sum[0] / n, sum[1] / n, sum[2] / n, sum[3] / n];
  }

  dispose() {
    this.pipeline.dispose();
    this.frame.dispose();
    this.acc.forEach((t) => t.dispose());
  }
}

/** Low-discrepancy sequence for even sub-pixel and light-position sampling. */
export function halton(index: number, base: number) {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
