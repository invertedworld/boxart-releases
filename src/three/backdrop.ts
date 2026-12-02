import { BufferGeometry, Float32BufferAttribute, PlaneGeometry } from 'three/webgpu';

/**
 * A photographic sweep: a floor that curves up into a back wall, so the horizon disappears.
 * The box stands at the origin; the curve starts `gap` metres behind it.
 */
export function createSweepGeometry(gap = 0.45, radius = 0.6, front = 3, wall = 3, width = 8): BufferGeometry {
  const profile: [number, number][] = []; // (z, y)
  profile.push([front, 0]);
  profile.push([0, 0]);
  profile.push([-gap, 0]);
  const steps = 24;
  for (let i = 1; i <= steps; i++) {
    const a = (i / steps) * (Math.PI / 2);
    profile.push([-gap - Math.sin(a) * radius, radius - Math.cos(a) * radius]);
  }
  profile.push([-gap - radius, wall]);

  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const xs = [-width / 2, width / 2];
  let along = 0;
  profile.forEach(([z, y], i) => {
    if (i > 0) along += Math.hypot(z - profile[i - 1][0], y - profile[i - 1][1]);
    // normal: perpendicular to the profile tangent, facing the box
    const [z0, y0] = profile[Math.max(0, i - 1)];
    const [z1, y1] = profile[Math.min(profile.length - 1, i + 1)];
    let tz = z1 - z0;
    let ty = y1 - y0;
    const l = Math.hypot(tz, ty) || 1;
    tz /= l;
    ty /= l;
    // tangent runs from the front (z+) towards the wall (z-); rotate it to face the box
    const nz = ty;
    const ny = -tz;
    for (const x of xs) {
      pos.push(x, y, z);
      nor.push(0, ny, nz);
      uv.push((x + width / 2) / width, along);
    }
  });
  for (let i = 0; i < profile.length - 1; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
  const g = new BufferGeometry();
  g.setIndex(idx);
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  return g;
}

export function createFloorGeometry(size = 30): BufferGeometry {
  const g = new PlaneGeometry(size, size);
  g.rotateX(-Math.PI / 2);
  return g;
}

// Holds GPU state that cannot be swapped in place, so a change to this module reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
