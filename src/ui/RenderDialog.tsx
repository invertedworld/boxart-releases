import { useEffect, useRef, useState } from 'react';
import { formatElapsed, formatRemaining } from '../lib/util';
import { useStore } from '../store';
import { renderFinal, renderRaster } from '../three/finalRender';
import { viewport } from './Viewport3D';
import { saveAs, PNG_TYPE, JPEG_TYPE } from '../lib/files';
import { canvasBlob, slug } from '../io';
import { NumberInput, Row, Segmented, Select, Slider } from './controls';
import { finishRender, flattenOnWhite } from '../three/postProcess';
import { lensBlur } from '../three/lensBlur';
import { loadImage } from '../editor/draw';

const SIZES: [string, string, number, number][] = [
  ['square', 'Square 2400 × 2400', 2400, 2400],
  ['portrait', 'Portrait 2400 × 3000 (4:5)', 2400, 3000],
  ['landscape', 'Landscape 3840 × 2160 (16:9)', 3840, 2160],
  ['photo', 'Photo 3600 × 2400 (3:2)', 3600, 2400],
  ['square4k', 'Square 4096 × 4096', 4096, 4096],
  ['web', 'Web 1200 × 1200', 1200, 1200],
];

const QUALITY: [string, string, number][] = [
  ['draft', 'Draft (128 samples)', 128],
  ['good', 'Good (512 samples)', 512],
  ['high', 'High (1024 samples)', 1024],
  ['max', 'Final (2048 samples)', 2048],
];

export function RenderDialog() {
  const open = useStore((s) => s.ui.renderOpen);
  const setUi = useStore((s) => s.setUi);
  const render = useStore((s) => s.project.render);
  const edit = useStore((s) => s.edit);
  const [state, setState] = useState<'idle' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState({ samples: 0, target: 1, elapsed: 0 });
  const [message, setMessage] = useState('');
  const previewRef = useRef<HTMLCanvasElement>(null);
  const resultRef = useRef<HTMLCanvasElement | null>(null);
  const rawRef = useRef<HTMLCanvasElement | null>(null);

  /** Filters the raw render at the current strength and shows it in the preview. */
  const applyDenoise = (strength: number) => {
    const raw = rawRef.current;
    if (!raw) return;
    try {
      const { project, assets } = useStore.getState();
      resultRef.current = finishRender(raw, project, assets, strength);
    } catch (e) {
      console.error(e);
      resultRef.current = raw;
    }
    const c = previewRef.current;
    if (c && resultRef.current) {
      const w = Math.min(960, raw.width);
      c.width = w;
      c.height = Math.round((w * raw.height) / raw.width);
      const x = c.getContext('2d')!;
      x.imageSmoothingQuality = 'high';
      x.clearRect(0, 0, c.width, c.height);
      x.drawImage(resultRef.current, 0, 0, c.width, c.height);
    }
  };

  useEffect(() => {
    if (state !== 'done') return;
    const t = setTimeout(() => applyDenoise(render.denoise), 120);
    return () => clearTimeout(t);
  }, [render.denoise, state]); // eslint-disable-line react-hooks/exhaustive-deps
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      setState('idle');
    }
  }, [open]);

  if (!open) return null;

  const sizeKey = SIZES.find((s) => s[2] === render.width && s[3] === render.height)?.[0] ?? 'custom';
  const qualityKey = QUALITY.find((q) => q[2] === render.samples)?.[0] ?? 'custom';

  const start = async () => {
    const raster = render.engine === 'raster';
    if (!viewport || (!raster && !viewport.pathTracer)) {
      setState('error');
      setMessage('Final rendering needs WebGPU. Use a current version of Chrome, Edge or Safari.');
      return;
    }
    const ac = new AbortController();
    abortRef.current = ac;
    setState('rendering');
    setMessage('');
    setProgress({ samples: 0, target: 1, elapsed: 0 });
    resultRef.current = null;
    rawRef.current = null;
    viewport.paused = true;
    try {
      const project = useStore.getState().project;
      // Make sure a background photo has decoded before it is composited.
      const bg = project.background;
      const photo = bg.mode === 'photo' && bg.photo ? await loadImage(useStore.getState().assets[bg.photo]) : null;
      // The photo is shown behind the progress preview too, blurred at the preview's size.
      let under: HTMLCanvasElement | null = null;
      const out = await (raster ? renderRaster : renderFinal)(
        viewport.content,
        project,
        (p) => {
          setProgress({ samples: p.samples, target: p.target, elapsed: p.elapsed });
          const c = previewRef.current;
          if (c) {
            c.width = p.preview.width;
            c.height = p.preview.height;
            const x = c.getContext('2d')!;
            if (photo) {
              if (!under || under.width !== c.width || under.height !== c.height)
                under = lensBlur(photo, c.width, c.height, { amount: bg.blur, highlights: bg.bokeh, blades: bg.blades });
              x.drawImage(under, 0, 0);
            }
            x.drawImage(p.preview, 0, 0);
          }
        },
        ac.signal,
      );
      rawRef.current = out;
      applyDenoise(useStore.getState().project.render.denoise);
      setState('done');
    } catch (e) {
      if ((e as Error).name === 'AbortError') setState('idle');
      else {
        console.error(e);
        setState('error');
        setMessage(String((e as Error).message ?? e));
      }
    } finally {
      viewport.paused = false;
      viewport.invalidate();
    }
  };

  const save = () => {
    const c = resultRef.current;
    if (!c) return;
    const { name } = useStore.getState().project;
    const src = render.format === 'jpeg' ? flattenOnWhite(c) : c;
    const png = render.format === 'png';
    saveAs(
      () => canvasBlob(src, png ? 'image/png' : 'image/jpeg', 0.95),
      `${slug(name)}-${render.width}x${render.height}.${png ? 'png' : 'jpg'}`,
      [png ? PNG_TYPE : JPEG_TYPE],
    ).catch((e) => window.alert(`The image could not be saved. ${(e as Error).message ?? e}`));
  };

  const secs = progress.elapsed / 1000;
  const pct = Math.min(100, (progress.samples / progress.target) * 100);
  const eta = pct > 2 ? (secs / pct) * (100 - pct) : null;
  const busy = state === 'rendering';

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && setUi({ renderOpen: false })}>
      <div className="modal render-modal" role="dialog" aria-label="Render">
        <header>
          <h2>Render</h2>
          <button className="mini" onClick={() => setUi({ renderOpen: false })} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="render-body">
          <div className="render-settings">
            <Row label="Size">
              <Select
                value={sizeKey}
                onChange={(k) => {
                  const s = SIZES.find((x) => x[0] === k);
                  if (s) edit((p) => void (p.render = { ...p.render, width: s[2], height: s[3] }));
                }}
                options={[...SIZES.map(([k, l]) => [k, l] as [string, string]), ['custom', 'Custom']]}
              />
            </Row>
            <div className="grid2">
              <Row label="Width">
                <NumberInput value={render.width} min={64} max={8192} step={10} precision={0} unit="px" onChange={(v) => edit((p) => void (p.render.width = Math.round(v)))} />
              </Row>
              <Row label="Height">
                <NumberInput value={render.height} min={64} max={8192} step={10} precision={0} unit="px" onChange={(v) => edit((p) => void (p.render.height = Math.round(v)))} />
              </Row>
            </div>
            <Row label="Renderer" hint="Path traced gives physically accurate light; raster renders what the real-time 3D view shows, in seconds">
              <Segmented
                value={render.engine}
                onChange={(v) => edit((p) => void (p.render.engine = v))}
                options={[
                  ['raster', 'Raster'],
                  ['path', 'Path traced'],
                ]}
              />
            </Row>
            {render.engine === 'path' && (
              <>
            <Row label="Quality">
              <Select
                value={qualityKey}
                onChange={(k) => {
                  const q = QUALITY.find((x) => x[0] === k);
                  if (q) edit((p) => void (p.render.samples = q[2]));
                }}
                options={[...QUALITY.map(([k, l]) => [k, l] as [string, string]), ['custom', 'Custom']]}
              />
            </Row>
            <div className="grid2">
              <Row label="Samples">
                <NumberInput value={render.samples} min={1} max={16384} step={64} precision={0} onChange={(v) => edit((p) => void (p.render.samples = Math.round(v)))} />
              </Row>
              <Row label="Bounces">
                <NumberInput value={render.bounces} min={1} max={32} step={1} precision={0} onChange={(v) => edit((p) => void (p.render.bounces = Math.round(v)))} />
              </Row>
            </div>
            <Row label="Noise reduction" hint="Edge-preserving smoothing applied after rendering; adjust it without rendering again">
              <Slider value={render.denoise} min={0} max={1} onChange={(v) => edit((p) => void (p.render.denoise = v), { key: 'denoise' })} />
            </Row>
              </>
            )}
            <Row label="Format">
              <Segmented
                value={render.format}
                onChange={(v) => edit((p) => void (p.render.format = v))}
                options={[
                  ['png', 'PNG'],
                  ['jpeg', 'JPEG'],
                ]}
              />
            </Row>
            <p className="hint">
              The corner marks in the 3D view show the output framing.{' '}
              {render.engine === 'path'
                ? 'The path tracer stops once every pixel has the requested number of samples.'
                : 'The raster render matches the real-time 3D view, averaged over many frames for smooth edges and soft shadows.'}
            </p>
          </div>
          <div className="render-preview">
            <div className="preview-frame" style={{ aspectRatio: `${render.width} / ${render.height}` }}>
              <canvas ref={previewRef} />
              {state === 'idle' && <span className="placeholder">The preview appears here while rendering.</span>}
            </div>
            {busy && (
              <div className="progress">
                <div className="bar">
                  <span style={{ width: `${pct}%` }} />
                </div>
                <span>
                  {progress.samples} / {progress.target} {render.engine === 'raster' ? 'frames' : 'samples'} · {formatElapsed(secs)}{eta != null && busy ? ` · ${formatRemaining(eta)}` : ''}
                </span>
              </div>
            )}
            {state === 'error' && <p className="error">{message}</p>}
          </div>
        </div>
        <footer>
          {busy ? (
            <button className="btn" onClick={() => abortRef.current?.abort()}>
              Cancel
            </button>
          ) : (
            <button className="btn" onClick={() => setUi({ renderOpen: false })}>
              Close
            </button>
          )}
          {state === 'done' && (
            <button className="btn" onClick={save}>
              Save image
            </button>
          )}
          <button className="btn primary" onClick={start} disabled={busy}>
            {state === 'done' ? 'Render again' : 'Start render'}
          </button>
        </footer>
      </div>
    </div>
  );
}
