import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { Compositor } from '../compose';
import { frameRect, Viewport, type ViewportStats } from '../three/viewport';
import { getImage, onResourceLoaded } from '../editor/draw';
import { lensBlur } from '../three/lensBlur';
import { throttle } from '../lib/util';
import { Segmented, IconButton } from './controls';
import { Icons } from './icons';
import { whiteBalanceFor } from '../three/whiteBalance';

export let viewport: Viewport | null = null;

export function Viewport3D() {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [stats, setStats] = useState<ViewportStats | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [error, setError] = useState<string | null>(null);
  const previewMode = useStore((s) => s.ui.previewMode);
  const render = useStore((s) => s.project.render);
  const setUi = useStore((s) => s.setUi);
  const showFrame = useStore((s) => s.ui.showFrame);
  const cropOutside = useStore((s) => s.ui.cropOutside);
  const background = useStore((s) => s.project.background);
  const vignette = useStore((s) => s.project.look.vignette);
  const dropper = useStore((s) => s.ui.dropper);
  const [dropperNote, setDropperNote] = useState<string | null>(null);

  useEffect(() => {
    setDropperNote(null);
    if (!dropper) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setUi({ dropper: false });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dropper, setUi]);

  const pickNeutral = async (e: React.MouseEvent) => {
    const rgb = await viewport?.sampleColour(e.clientX, e.clientY);
    if (!rgb) {
      setDropperNote('Nothing is drawn there. Click on the box, the backdrop or the surface.');
      return;
    }
    const { kelvin, tint } = whiteBalanceFor(rgb);
    useStore.getState().edit((p) => {
      p.look.whiteBalance = Math.max(2000, Math.min(12000, kelvin));
      p.look.tint = tint;
    });
    setUi({ dropper: false });
  };

  useEffect(() => {
    let disposed = false;
    const v = new Viewport(canvas.current!, {
      onCamera: (spec) => useStore.getState().edit((p) => void (p.camera = spec), { key: 'camera' }),
      onStats: (s) => setStats(s),
    });
    const compositor = new Compositor();
    let mapsVersion = 0;
    let unsub: (() => void) | null = null;
    let unres: (() => void) | null = null;
    let ro: ResizeObserver | null = null;

    v.init()
      .then(() => {
        if (disposed) return v.dispose();
        viewport = v;
        if (import.meta.env.DEV) (window as unknown as { boxartViewport: Viewport }).boxartViewport = v;
        v.setMode(useStore.getState().ui.previewMode);
        const recompose = throttle(() => {
          const { project, assets } = useStore.getState();
          const maps = compositor.compose(project, assets);
          mapsVersion++;
          v.update(project, assets, maps, mapsVersion);
        }, 140);
        const sync = () => {
          const { project, assets } = useStore.getState();
          v.update(project, assets, compositor.maps, mapsVersion);
        };
        // initial
        recompose();
        sync();
        unsub = useStore.subscribe((s, prev) => {
          const p = s.project;
          const q = prev.project;
          if (p.layers !== q.layers || p.faces !== q.faces || p.box !== q.box || p.boxTexture !== q.boxTexture || s.assets !== prev.assets) recompose();
          if (p !== q || s.assets !== prev.assets) sync();
          if (s.ui.previewMode !== prev.ui.previewMode) v.setMode(s.ui.previewMode);
        });
        unres = onResourceLoaded(recompose);
        ro = new ResizeObserver(([e]) => {
          v.resize();
          setSize({ w: e.contentRect.width, h: e.contentRect.height });
        });
        ro.observe(wrap.current!);
      })
      .catch((e) => {
        console.error(e);
        setError(String(e?.message ?? e));
      });
    return () => {
      disposed = true;
      unsub?.();
      unres?.();
      ro?.disconnect();
      if (viewport === v) viewport = null;
      v.dispose();
    };
  }, []);

  const f = size.w ? frameRect(size.w, size.h, render.width / render.height) : null;

  return (
    <div className="viewport">
      <div className="toolbar">
        <div className="mode-switch">
          <Segmented
            value={previewMode}
            onChange={(m) => setUi({ previewMode: m })}
            options={[
              ['raster', 'Raster', 'High-fidelity rasterised view; refines soft shadows while the view is still'],
              ['path', 'Path traced', 'Path traces the area inside the crop marks; the rest stays rasterised. Use Render for the final image'],
            ]}
          />
          {/* Progress of the path-traced preview towards the Render dialog's sample count. */}
          {stats?.showing === 'path' && stats.samples < stats.target && (
            <span className="trace-progress" title={`${stats.samples} of ${stats.target} samples`}>
              <span style={{ width: `${(100 * stats.samples) / stats.target}%` }} />
            </span>
          )}
        </div>
        <div className="spacer" />
        {stats && (stats.showing === 'path' || !stats.webgpu) && (
          <span className="stat">
            {[stats.showing === 'path' && `Path traced · ${stats.samples} samples`, !stats.webgpu && 'WebGPU unavailable, so path tracing is disabled'].filter(Boolean).join(' · ')}
          </span>
        )}
        <IconButton icon={Icons.camera} title="Show the output frame (corner marks)" active={showFrame} onClick={() => setUi({ showFrame: !showFrame })} />
        <IconButton icon={Icons.crop} title="Hide the area outside the output frame" active={cropOutside} onClick={() => setUi({ cropOutside: !cropOutside })} />
        <IconButton
          icon={Icons.fit}
          title="Frame the box"
          onClick={() => {
            if (!viewport) return;
            const spec = viewport.frameBox(useStore.getState().project);
            useStore.getState().edit((p) => void (p.camera = spec));
          }}
        />
      </div>
      <div className="viewport-canvas" ref={wrap}>
        {f && background.mode === 'photo' && <PhotoLayer frame={f} />}
        {/* A transparent background shows as a checkerboard inside the frame, as in image editors. */}
        {f && background.mode === 'transparent' && <div className="checker-layer" style={{ left: f.x, top: f.y, width: f.w, height: f.h }} />}
        <canvas ref={canvas} />
        {f && vignette > 0 && <div className="vignette-preview" style={{ left: f.x, top: f.y, width: f.w, height: f.h, background: vignetteGradient(vignette) }} />}
        {dropper && (
          <div className="dropper-layer" onClick={pickNeutral}>
            <span className="dropper-note">{dropperNote ?? 'Click a point that should be neutral white or grey. Press Esc to cancel.'}</span>
          </div>
        )}
        {f && cropOutside && <div className="frame-mask" style={{ left: f.x, top: f.y, width: f.w, height: f.h }} />}
        {f && showFrame && !cropOutside && (
          <div className="frame" style={{ left: f.x, top: f.y, width: f.w, height: f.h }}>
            <i />
            <i />
            <i />
            <i />
          </div>
        )}
        {error && <div className="viewport-error">The 3D preview could not start: {error}</div>}
      </div>
    </div>
  );
}

/**
 * The background photograph, lens-blurred and cropped to the output frame, shown behind the
 * transparent 3D canvas.
 */
function PhotoLayer({ frame }: { frame: { x: number; y: number; w: number; h: number } }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const bg = useStore((s) => s.project.background);
  const asset = useStore((s) => (bg.photo ? s.assets[bg.photo] : undefined));
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const off = onResourceLoaded(() => setVersion((v) => v + 1));
    return () => void off();
  }, []);
  useEffect(() => {
    const t = setTimeout(() => {
      const c = ref.current;
      const img = getImage(asset);
      if (!c) return;
      const scale = Math.min(window.devicePixelRatio || 1, 1600 / frame.w);
      const w = Math.max(1, Math.round(frame.w * scale));
      const h = Math.max(1, Math.round(frame.h * scale));
      c.width = w;
      c.height = h;
      const x = c.getContext('2d')!;
      if (!img) {
        x.fillStyle = '#3a3c40';
        x.fillRect(0, 0, w, h);
        return;
      }
      x.drawImage(lensBlur(img, w, h, { amount: bg.blur, highlights: bg.bokeh, blades: bg.blades }), 0, 0);
    }, 120);
    return () => clearTimeout(t);
  }, [asset, bg.blur, bg.bokeh, bg.blades, frame.w, frame.h, version]);
  return <canvas ref={ref} className="photo-layer" style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }} />;
}

/**
 * A preview of the render's vignette, multiplied over the output frame. It follows the same
 * fall-off as the vignette applied to the final image in three/denoise.ts.
 */
function vignetteGradient(amount: number) {
  const k = 0.55 * amount;
  const stops: string[] = [];
  for (let i = 0; i <= 10; i++) {
    const r = 0.35 + 0.065 * i;
    const f = 1 - k * Math.pow((r - 0.35) / 0.65, 2);
    const c = Math.round(f * 255);
    stops.push(`rgb(${c},${c},${c}) ${(r * 100).toFixed(1)}%`);
  }
  return `radial-gradient(circle farthest-corner at center, rgb(255,255,255) 35%, ${stops.join(', ')})`;
}
