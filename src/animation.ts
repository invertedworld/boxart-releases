import type { CameraSpec, Easing, Keyframe } from './types';

/**
 * Camera animation: keyframes played in order. The camera moves to each keyframe over its duration
 * and with its easing (the first keyframe is where the animation starts), then holds there for the
 * keyframe's hold time before moving on.
 */

export const EASINGS: Record<Easing, { name: string; fn: (t: number) => number }> = {
  // Listed in menu order; ease in and out is the default for new keyframes.
  'ease-in-out': { name: 'Ease in-out', fn: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2) },
  'ease-in': { name: 'Ease in', fn: (t) => t * t * t },
  'ease-out': { name: 'Ease out', fn: (t) => 1 - Math.pow(1 - t, 3) },
  linear: { name: 'Linear', fn: (t) => t },
};

interface Segment {
  start: number;
  end: number;
  from: CameraSpec;
  to: CameraSpec;
  easing: Easing;
}

export interface Timeline {
  /** Length in seconds. */
  duration: number;
  segments: Segment[];
  /** The view at the start, or null when there is no keyframe. */
  first: CameraSpec | null;
  /** When the camera reaches each keyframe, and when it leaves it, in seconds, by id. */
  times: Map<string, { arrive: number; leave: number }>;
}

export function timeline(keyframes: Keyframe[]): Timeline {
  const segments: Segment[] = [];
  const times = new Map<string, { arrive: number; leave: number }>();
  let t = 0;
  keyframes.forEach((k, i) => {
    const prev = keyframes[i - 1];
    if (prev && k.duration > 0) {
      segments.push({ start: t, end: t + k.duration, from: prev.camera, to: k.camera, easing: k.easing });
      t += k.duration;
    }
    const arrive = t;
    if (k.hold > 0) {
      segments.push({ start: t, end: t + k.hold, from: k.camera, to: k.camera, easing: 'linear' });
      t += k.hold;
    }
    times.set(k.id, { arrive, leave: t });
  });
  return { duration: t, segments, first: keyframes[0]?.camera ?? null, times };
}

/** The camera at a time in seconds. */
export function cameraAt(tl: Timeline, time: number): CameraSpec | null {
  if (!tl.first) return null;
  let seg: Segment | undefined;
  for (const s of tl.segments) {
    seg = s;
    if (time < s.end) break;
  }
  if (!seg) return tl.first;
  const p = Math.max(0, Math.min(1, (time - seg.start) / (seg.end - seg.start || 1)));
  return interpolate(seg.from, seg.to, EASINGS[seg.easing].fn(p));
}

/**
 * Blends two views. The camera travels around its target (azimuth, elevation and distance) rather
 * than in a straight line, so turning around the box sweeps smoothly; azimuth takes the shorter way.
 */
export function interpolate(a: CameraSpec, b: CameraSpec, t: number): CameraSpec {
  if (a === b) return a;
  const mix = (x: number, y: number) => x + (y - x) * t;
  const target: [number, number, number] = [mix(a.target[0], b.target[0]), mix(a.target[1], b.target[1]), mix(a.target[2], b.target[2])];
  const sa = spherical(a);
  const sb = spherical(b);
  let dAz = sb.az - sa.az;
  if (dAz > Math.PI) dAz -= Math.PI * 2;
  if (dAz < -Math.PI) dAz += Math.PI * 2;
  const az = sa.az + dAz * t;
  const el = mix(sa.el, sb.el);
  const r = mix(sa.r, sb.r);
  return {
    position: [target[0] + r * Math.cos(el) * Math.sin(az), target[1] + r * Math.sin(el), target[2] + r * Math.cos(el) * Math.cos(az)],
    target,
    focal: mix(a.focal, b.focal),
    fStop: mix(a.fStop, b.fStop),
    blades: t < 0.5 ? a.blades : b.blades,
  };
}

function spherical(c: CameraSpec) {
  const x = c.position[0] - c.target[0];
  const y = c.position[1] - c.target[1];
  const z = c.position[2] - c.target[2];
  const r = Math.hypot(x, y, z) || 1e-6;
  return { r, az: Math.atan2(x, z), el: Math.asin(Math.max(-1, Math.min(1, y / r))) };
}

/** Whether two views are the same, to the precision the camera is stored at. */
export function sameCamera(a: CameraSpec, b: CameraSpec) {
  const close = (x: number, y: number) => Math.abs(x - y) < 1e-4;
  return (
    a.position.every((v, i) => close(v, b.position[i])) &&
    a.target.every((v, i) => close(v, b.target[i])) &&
    close(a.focal, b.focal) &&
    close(a.fStop, b.fStop) &&
    a.blades === b.blades
  );
}
