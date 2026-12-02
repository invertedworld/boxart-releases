import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { clearcoatRoughness, roughness, smoothstep, uniform, vec3 } from 'three/tsl';

/**
 * In the real-time view the area lights are drawn twice over: as shadow-casting spot lights that
 * move across each softbox from frame to frame (averaged frames give soft shadows), and as the
 * rectangular area lights themselves, which cast no shadows. Each kind supplies only the part of
 * the light it renders well:
 *
 * - the spot lights give the diffuse light and shadows, and the highlights on rough surfaces,
 *   where each spot's highlight is broad enough to blend with the others and is shadowed;
 * - the area lights give the highlights on glossy surfaces, as one smooth highlight in the shape
 *   of the softbox. A spot's highlight there is a sharp point, one per position across the
 *   softbox, and the averaged frames show a scatter of blobs. The area lights cast no shadows,
 *   which is why they do not take the highlights on rough surfaces too: a broad sheen would
 *   show through the shadows.
 *
 * The hand-over runs smoothly with roughness, between GLOSSY and ROUGH.
 *
 * `splitLights` switches this on; with it off, both kinds light fully, as the basic renderer and
 * any other use of the materials expect. The path tracer does its own shading and is unaffected.
 */
export const splitLights = uniform(0);

/** The few node operations used here; the node classes' own types are too narrow to mix. */
interface Vec {
  addAssign(v: unknown): unknown;
  mul(v: unknown): Vec;
}
interface Reflected {
  directDiffuse: Vec;
  directSpecular: Vec;
}
interface LightingModel {
  clearcoat: boolean;
  clearcoatSpecularDirect: Vec;
  direct(input: { reflectedLight: Reflected }, builder: unknown): void;
  directRectArea(input: { reflectedLight: Reflected }, builder: unknown): void;
}

const GLOSSY = 0.2;
const ROUGH = 0.45;

function split(model: LightingModel) {
  const direct = model.direct.bind(model);
  const directRectArea = model.directRectArea.bind(model);
  const scratch = () => vec3(0).toVar() as unknown as Vec;
  // How much of a surface's highlight the area lights take: all of it when glossy, none when rough.
  const gloss = (r: unknown) => splitLights.mul(smoothstep(ROUGH, GLOSSY, r as never)) as unknown as Vec & { oneMinus(): Vec };
  const g = gloss(roughness);
  const gc = gloss(clearcoatRoughness);
  const keep = splitLights.oneMinus() as unknown as Vec;
  const one = vec3(1) as unknown as Vec;

  /** Runs one light's contribution into scratch values, then adds each part with its weight. */
  const route = (run: typeof direct, input: { reflectedLight: Reflected }, builder: unknown, diffuseWeight: Vec, specularWeight: Vec, coatWeight: Vec) => {
    const diffuse = scratch();
    const specular = scratch();
    const coat = scratch();
    const realCoat = model.clearcoatSpecularDirect;
    if (model.clearcoat) model.clearcoatSpecularDirect = coat;
    run({ ...input, reflectedLight: { directDiffuse: diffuse, directSpecular: specular } }, builder);
    if (model.clearcoat) {
      model.clearcoatSpecularDirect = realCoat;
      realCoat.addAssign(coat.mul(coatWeight));
    }
    input.reflectedLight.directDiffuse.addAssign(diffuse.mul(diffuseWeight));
    input.reflectedLight.directSpecular.addAssign(specular.mul(specularWeight));
  };

  // Spot (and other punctual) lights: diffuse always; highlights except on glossy surfaces.
  model.direct = (input, builder) => route(direct, input, builder, one, g.oneMinus(), gc.oneMinus());
  // Area lights: highlights on glossy surfaces only, unless the lighting is not split.
  const rect = (w: Vec) => (keep as unknown as { add(v: unknown): Vec }).add(w);
  model.directRectArea = (input, builder) => route(directRectArea, input, builder, keep, rect(g), rect(gc));
  return model;
}

let installed = false;

/** Applies the split to every standard and physical material. Call once, before rendering. */
export function installSplitLighting() {
  if (installed) return;
  installed = true;
  for (const M of [MeshStandardNodeMaterial, MeshPhysicalNodeMaterial]) {
    const proto = M.prototype as unknown as { setupLightingModel(builder: unknown): LightingModel };
    const original = proto.setupLightingModel;
    proto.setupLightingModel = function (this: unknown, builder: unknown) {
      return split(original.call(this, builder));
    };
  }
}
