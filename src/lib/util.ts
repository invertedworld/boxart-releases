export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-3)}`;
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const deg = (r: number) => (r * 180) / Math.PI;
export const rad = (d: number) => (d * Math.PI) / 180;

/** Black-body colour approximation (Tanner Helland), returned as sRGB components 0..1. */
export function kelvinToRgb(kelvin: number): [number, number, number] {
  const t = clamp(kelvin, 1000, 40000) / 100;
  let r: number, g: number, b: number;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  return [clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255];
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function throttle<T extends unknown[]>(fn: (...args: T) => void, ms: number) {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: T | null = null;
  return (...args: T) => {
    const now = performance.now();
    pending = args;
    const run = () => {
      last = performance.now();
      timer = null;
      const a = pending!;
      pending = null;
      fn(...a);
    };
    if (now - last >= ms) run();
    else if (!timer) timer = setTimeout(run, ms - (now - last));
  };
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/**
 * An estimate of time still to run, rounded as a person would say it: "about 45 seconds",
 * "about 12 minutes", "about 1 hour 25 minutes".
 */
export function formatRemaining(seconds: number) {
  const s = Math.max(0, seconds);
  if (s < 10) return 'a few seconds remaining';
  if (s < 55) return `about ${Math.round(s / 5) * 5} seconds remaining`;
  if (s < 90) return 'about a minute remaining';
  if (s < 3570) return `about ${plural(Math.round(s / 60), 'minute')} remaining`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s - h * 3600) / 300) * 5;
  if (h >= 10 || (m === 0 && h > 0)) return `about ${plural(Math.round(s / 3600), 'hour')} remaining`;
  if (m === 60) return `about ${plural(h + 1, 'hour')} remaining`;
  return `about ${plural(Math.max(1, h), 'hour')}${m ? ` ${plural(m, 'minute')}` : ''} remaining`;
}

/** Time taken so far as a clock: 0:42, 12:05 or 1:02:05. */
export function formatElapsed(seconds: number) {
  const t = Math.max(0, Math.floor(seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
