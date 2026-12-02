import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import type { Easing, Keyframe, Project } from '../types';
import { cameraAt, EASINGS, sameCamera, timeline } from '../animation';
import { formatElapsed, formatRemaining, uid } from '../lib/util';
import { saveAs, type FilePickerType } from '../lib/files';
import { slug } from '../io';
import { QUALITY_LEVELS, renderAnimation, type VideoFile } from '../three/animationRender';
import { renderThumbnails } from '../three/thumbnails';
import { NumberInput, Row, Section, Segmented, Select, Toggle } from './controls';
import { Icons } from './icons';
import { viewport } from './Viewport3D';

const FRAME_RATES: [string, string][] = [
  ['24', '24 fps'],
  ['25', '25 fps'],
  ['30', '30 fps'],
  ['60', '60 fps'],
];

const LEVEL_NAMES = ['Draft', 'Good', 'High'];
/** For a GIF, the quality also sets the dithering that hides colour banding. */
const GIF_DITHER = ['no dithering', 'ordered dithering', 'smooth dithering'];

function qualityOptions(engine: 'raster' | 'path', gif: boolean, current: number): [string, string][] {
  const levels = QUALITY_LEVELS[engine];
  const unit = engine === 'path' ? 'samples' : 'passes';
  const options = levels.map((v, i): [string, string] => [String(v), `${LEVEL_NAMES[i]} (${v} ${unit} per frame${gif ? `, ${GIF_DITHER[i]}` : ''})`]);
  return (levels as readonly number[]).includes(current) ? options : [...options, [String(current), `${current} ${unit} per frame`]];
}

/* ----- keyframe thumbnails ----- */

/** Thumbnail height in CSS pixels; they are drawn at twice this for sharp screens. */
const THUMB_H = 34;

/** Counts changes to anything the thumbnails show, which is everything but the camera and the animation. */
let sceneParts: unknown[] = [];
let sceneStamp = 0;
function sceneVersion(p: Project) {
  const parts = [p.box, p.faces, p.layers, p.lights, p.environment, p.backdrop, p.surface, p.background, p.pose, p.look, p.render, p.boxTexture];
  if (parts.some((x, i) => x !== sceneParts[i])) {
    sceneParts = parts;
    sceneStamp++;
  }
  return sceneStamp;
}

/** Thumbnails by scene version and camera, and the last one shown for each keyframe while its next is drawn. */
const thumbCache = new Map<string, string>();
const lastThumb = new Map<string, string>();
let thumbsBusy = false;

/**
 * A picture of each keyframe's view. Missing ones are drawn together, a moment after the last
 * change, so editing the artwork does not redraw them on every keystroke.
 */
function useThumbnails(keyframes: Keyframe[]) {
  const project = useStore((s) => s.project);
  const [, redraw] = useState(0);
  const version = sceneVersion(project);
  const { width, height } = project.render;
  const h = THUMB_H * 2;
  const w = Math.max(8, Math.round((h * width) / height));
  const keyOf = (k: Keyframe) => `${version}|${w}x${h}|${JSON.stringify(k.camera)}`;
  const missing = keyframes.filter((k) => !thumbCache.has(keyOf(k)));
  const want = missing.map(keyOf).join(' ');
  useEffect(() => {
    if (!missing.length) return;
    const timer = window.setTimeout(async () => {
      const v = viewport;
      if (!v || v.paused || !v.content.textures || thumbsBusy) return void redrawLater();
      thumbsBusy = true;
      try {
        const urls = await renderThumbnails(v.content, useStore.getState().project, useStore.getState().assets, missing.map((k) => k.camera), w, h);
        missing.forEach((k, i) => thumbCache.set(keyOf(k), urls[i]));
        // The cache is small, but would grow without limit over a long session of edits.
        while (thumbCache.size > 200) thumbCache.delete(thumbCache.keys().next().value!);
      } catch (e) {
        console.warn('Keyframe thumbnails could not be drawn.', e);
      } finally {
        thumbsBusy = false;
        redraw((n) => n + 1);
      }
    }, 600);
    const redrawLater = () => (retry = window.setTimeout(() => redraw((n) => n + 1), 1000));
    let retry = 0;
    return () => {
      clearTimeout(timer);
      clearTimeout(retry);
    };
  }, [want]); // eslint-disable-line react-hooks/exhaustive-deps
  const out: Record<string, string | undefined> = {};
  for (const k of keyframes) {
    const url = thumbCache.get(keyOf(k));
    if (url) lastThumb.set(k.id, url);
    out[k.id] = url ?? lastThumb.get(k.id);
  }
  return { thumbs: out, width: (w / 2) | 0 };
}

/**
 * The camera animation: keyframes played in order. Selecting a keyframe moves the 3D view to it;
 * after changing the view, Update keyframe stores the new view in it. Each keyframe can hold its
 * view for a while before the camera moves on.
 */
export function AnimationPanel() {
  const animation = useStore((s) => s.project.animation);
  const camera = useStore((s) => s.project.camera);
  const selected = useStore((s) => s.ui.animStep);
  const setUi = useStore((s) => s.setUi);
  const edit = useStore((s) => s.edit);
  const { keyframes } = animation;
  const tl = timeline(keyframes);
  const sel = keyframes.find((k) => k.id === selected) ?? null;

  const setKeyframes = (fn: (list: Keyframe[]) => Keyframe[]) => edit((p) => void (p.animation.keyframes = fn(p.animation.keyframes)));
  const patch = (id: string, fn: (k: Keyframe) => void, key: string) =>
    edit((p) => {
      const k = p.animation.keyframes.find((x) => x.id === id);
      if (k) fn(k);
    }, { key: `${id}:${key}` });

  /** Adds the current view after the selected keyframe, or at the end. */
  const add = () => {
    const k: Keyframe = { id: uid('key'), camera, duration: 2, easing: 'ease-in-out', hold: 0 };
    setKeyframes((list) => {
      const i = list.findIndex((x) => x.id === selected);
      return i < 0 ? [...list, k] : [...list.slice(0, i + 1), k, ...list.slice(i + 1)];
    });
    setUi({ animStep: k.id });
  };

  const select = (k: Keyframe) => {
    stop();
    setUi({ animStep: k.id });
    if (!sameCamera(k.camera, useStore.getState().project.camera)) edit((p) => void (p.camera = k.camera), { key: 'camera' });
  };

  /* ----- preview playback ----- */
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const raf = useRef(0);
  const hold = useRef(0);
  const stop = () => {
    cancelAnimationFrame(raf.current);
    clearTimeout(hold.current);
    viewport?.setCameraOverride(null);
    setPlaying(false);
  };
  const play = () => {
    if (!tl.first || !viewport) return;
    const start = performance.now();
    setPlaying(true);
    const tick = () => {
      const t = Math.min(tl.duration, (performance.now() - start) / 1000);
      viewport?.setCameraOverride(cameraAt(tl, t));
      setTime(t);
      if (t < tl.duration) raf.current = requestAnimationFrame(tick);
      // Hold the last view briefly so the end of the move is visible, then restore the view.
      else hold.current = window.setTimeout(stop, 600);
    };
    tick();
  };
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** The keyframe the camera last reached: it stays current while the camera pauses there and moves on. */
  const playingKey = playing ? keyframes.filter((k) => (tl.times.get(k.id)?.arrive ?? 0) <= time + 1e-6).pop()?.id : null;
  useEffect(() => {
    if (playingKey) document.getElementById(`anim-${playingKey}`)?.scrollIntoView({ block: 'nearest' });
  }, [playingKey]);

  /* ----- drag to reorder ----- */
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const moved = useRef<string | null>(null);
  const move = (id: string, to: number) => {
    moved.current = id;
    setKeyframes((list) => {
      const from = list.findIndex((k) => k.id === id);
      const out = list.filter((k) => k.id !== id);
      out.splice(to > from ? to - 1 : to, 0, list[from]);
      return out;
    });
  };

  // When the rows change order, each one slides from where it was to where it now is, the moved
  // keyframe lifted above the others, so a drop can be seen taking effect.
  const list = useRef<HTMLOListElement>(null);
  const tops = useRef(new Map<string, number>());
  const order = keyframes.map((k) => k.id).join(' ');
  useLayoutEffect(() => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [])];
    const before = tops.current;
    const now = new Map(rows.map((r) => [r.dataset.key!, r.offsetTop]));
    tops.current = now;
    if (!before.size) return;
    for (const r of rows) {
      const from = before.get(r.dataset.key!);
      const dy = from == null ? 0 : from - now.get(r.dataset.key!)!;
      if (!dy) continue;
      const lifted = r.dataset.key === moved.current;
      r.animate(
        lifted
          ? [
              { transform: `translateY(${dy}px) scale(1.02)`, boxShadow: '0 8px 20px rgba(0,0,0,0.18)', zIndex: 2 },
              { transform: 'translateY(0) scale(1)', boxShadow: '0 0 0 rgba(0,0,0,0)', zIndex: 2 },
            ]
          : [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: lifted ? 320 : 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      );
    }
    moved.current = null;
  }, [order]);

  const { thumbs, width: thumbW } = useThumbnails(keyframes);

  const changed = !!sel && !sameCamera(sel.camera, camera);

  return (
    <div className="panel">
      <Section title="Keyframes">
        <div className="button-row">
          <button className="btn" onClick={add}>
            {Icons.plus} Keyframe
          </button>
          <button
            className={`btn ${changed ? 'primary' : ''}`}
            disabled={!changed}
            title="Stores the current 3D view in the selected keyframe"
            onClick={() => sel && patch(sel.id, (k) => (k.camera = camera), 'camera')}
          >
            Update keyframe
          </button>
        </div>
        {!keyframes.length && <p className="hint">Set up the view in the 3D window, then add a keyframe. Change the view and add another; the camera moves between them in order.</p>}
        {keyframes.length > 0 && (
          <div className="anim-step anim-head" aria-hidden style={{ gridTemplateColumns: `12px ${thumbW}px 32px 54px minmax(0, 1fr) 54px 44px` }}>
            <span />
            <span />
            <span>At</span>
            <span>Move</span>
            <span>Easing</span>
            <span>Pause</span>
            <span />
          </div>
        )}
        <ol
          ref={list}
          className="anim-steps"
          onDragOver={(e) => {
            if (!dragId) return;
            e.preventDefault();
            const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.anim-step')];
            const i = rows.findIndex((r) => {
              const b = r.getBoundingClientRect();
              return e.clientY < b.top + b.height / 2;
            });
            setDropIndex(i < 0 ? rows.length : i);
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (dragId && dropIndex != null) move(dragId, dropIndex);
            setDragId(null);
            setDropIndex(null);
          }}
        >
          {keyframes.map((k, i) => (
            <li
              key={k.id}
              id={`anim-${k.id}`}
              data-key={k.id}
              style={{ gridTemplateColumns: `12px ${thumbW}px 32px 54px minmax(0, 1fr) 54px 44px` }}
              className={`anim-step ${k.id === selected && !playing ? 'selected' : ''} ${k.id === playingKey ? 'playing' : ''} ${dropIndex === i ? 'drop-before' : ''} ${
                dropIndex === keyframes.length && i === keyframes.length - 1 ? 'drop-after' : ''
              }`}
              draggable
              onDragStart={(e) => {
                setDragId(k.id);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => {
                setDragId(null);
                setDropIndex(null);
              }}
              onClick={() => select(k)}
            >
              <span className="grip">{Icons.grip}</span>
              <span className="anim-thumb" style={{ width: thumbW, height: THUMB_H }}>
                {thumbs[k.id] && <img src={thumbs[k.id]} alt="" draggable={false} />}
              </span>
              <span className="anim-step-time" title="When the camera reaches this view">
                {(tl.times.get(k.id)?.arrive ?? 0).toFixed(1)} s
              </span>
              <span onClick={(e) => e.stopPropagation()} title="How long the camera takes to reach this view">
                {i > 0 && <NumberInput value={k.duration} min={0} max={60} step={0.5} unit="s" precision={1} onChange={(v) => patch(k.id, (x) => (x.duration = v), 'd')} />}
              </span>
              <span onClick={(e) => e.stopPropagation()}>
                {i > 0 && <Select<Easing> value={k.easing} onChange={(v) => patch(k.id, (x) => (x.easing = v), 'e')} options={Object.entries(EASINGS).map(([e, d]) => [e as Easing, d.name])} />}
              </span>
              <span onClick={(e) => e.stopPropagation()} title="How long the camera holds this view before moving to the next keyframe">
                <NumberInput value={k.hold} min={0} max={60} step={0.5} unit="s" precision={1} onChange={(v) => patch(k.id, (x) => (x.hold = v), 'h')} />
              </span>
              <span className="anim-step-actions">
                <button
                  className="mini"
                  title="Duplicate"
                  onClick={(e) => {
                    e.stopPropagation();
                    setKeyframes((list) => {
                      const at = list.findIndex((x) => x.id === k.id);
                      return [...list.slice(0, at + 1), { ...structuredClone(k), id: uid('key') }, ...list.slice(at + 1)];
                    });
                  }}
                >
                  {Icons.duplicate}
                </button>
                <button
                  className="mini"
                  title="Delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    setKeyframes((list) => list.filter((x) => x.id !== k.id));
                    if (selected === k.id) setUi({ animStep: null });
                  }}
                >
                  {Icons.trash}
                </button>
              </span>
            </li>
          ))}
        </ol>
        <div className="button-row">
          <button className={`btn ${playing ? '' : 'primary'}`} disabled={!tl.first || tl.duration <= 0} onClick={playing ? stop : play}>
            {playing ? 'Stop' : 'Preview'}
          </button>
          <span className="hint inline">
            {playing ? `${time.toFixed(1)} of ${tl.duration.toFixed(1)} s` : `${tl.duration.toFixed(1)} s in total`}
          </span>
        </div>
      </Section>
      <RenderSection disabled={!tl.first || tl.duration <= 0} onStart={stop} />
    </div>
  );
}

function RenderSection({ disabled, onStart }: { disabled: boolean; onStart: () => void }) {
  const animation = useStore((s) => s.project.animation);
  const render = useStore((s) => s.project.render);
  const transparent = useStore((s) => s.project.background.mode === 'transparent');
  const edit = useStore((s) => s.edit);
  const [state, setState] = useState<'idle' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState({ frame: 0, frames: 1, elapsed: 0 });
  const [message, setMessage] = useState('');
  const previewRef = useRef<HTMLCanvasElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const videoRef = useRef<VideoFile | null>(null);
  /** Plays the finished render in place of the still preview. */
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  useEffect(() => () => void (resultUrl && URL.revokeObjectURL(resultUrl)), [resultUrl]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const start = async () => {
    if (!viewport) return;
    onStart();
    const ac = new AbortController();
    abortRef.current = ac;
    setState('rendering');
    setMessage('');
    // Start the bar from empty rather than where the last render left it.
    setProgress({ frame: 0, frames: 1, elapsed: 0 });
    videoRef.current = null;
    setResultUrl(null);
    viewport.paused = true;
    try {
      const { project, assets } = useStore.getState();
      videoRef.current = await renderAnimation(
        viewport.content,
        project,
        assets,
        (p) => {
          setProgress({ frame: p.frame, frames: p.frames, elapsed: p.elapsed });
          const c = previewRef.current;
          if (c) {
            c.width = p.preview.width;
            c.height = p.preview.height;
            c.getContext('2d')!.drawImage(p.preview, 0, 0);
          }
        },
        ac.signal,
      );
      setResultUrl(URL.createObjectURL(videoRef.current.blob));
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
    const v = videoRef.current;
    if (!v) return;
    const { name } = useStore.getState().project;
    const type: FilePickerType =
      v.extension === 'mp4'
        ? { description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }
        : v.extension === 'gif'
          ? { description: 'GIF animation', accept: { 'image/gif': ['.gif'] } }
          : { description: 'WebM video', accept: { 'video/webm': ['.webm'] } };
    saveAs(() => v.blob, `${slug(name)}-animation.${v.extension}`, [type]).catch((e) => window.alert(`The video could not be saved. ${(e as Error).message ?? e}`));
  };

  // The player takes the shape of the still preview, so the frame does not change size.
  const frameShape = { aspectRatio: `${render.width} / ${render.height}` };
  const busy = state === 'rendering';
  const secs = progress.elapsed / 1000;
  const eta = progress.frame > 2 ? (secs / progress.frame) * (progress.frames - progress.frame) : null;
  return (
    <Section title="Video">
      <Row label="Format" hint="An MP4 video, or an animated GIF for web pages and messages">
        <Segmented
          value={animation.format}
          onChange={(v) => edit((p) => void (p.animation.format = v))}
          options={[
            ['video', 'Video'],
            ['gif', 'GIF'],
          ]}
        />
        {animation.format === 'gif' && (
          // The row is a <label>; without preventDefault, clicking the word Loop would press the
          // row's first control, the Video button.
          <span className="inline-toggle" title="Plays the GIF on repeat. For a seamless loop, end the animation on the view it starts from" onClick={(e) => e.preventDefault()}>
            Loop
            <Toggle value={animation.loop} onChange={(v) => edit((p) => void (p.animation.loop = v))} />
          </span>
        )}
      </Row>
      {transparent && <p className="hint error">Note: This format does not support transparent backgrounds so white will be used.</p>}
      <Row label="Frame rate">
        <Select value={String(animation.fps)} onChange={(v) => edit((p) => void (p.animation.fps = Number(v)))} options={FRAME_RATES} />
      </Row>
      <Row label="Renderer" hint="Raster draws each frame in well under a second; path tracing gives physically accurate light but takes far longer">
        <Segmented
          value={animation.engine}
          onChange={(v) => edit((p) => void (p.animation.engine = v))}
          options={[
            ['raster', 'Raster'],
            ['path', 'Path traced'],
          ]}
        />
      </Row>
      <Row
        label="Quality"
        hint={`${animation.engine === 'path' ? 'Samples per pixel' : 'Frames averaged'} in each frame${animation.format === 'gif' ? ', and how the GIF hides colour banding' : ''}`}
      >
        <Select
          value={String(animation.engine === 'path' ? animation.samples : animation.quality)}
          onChange={(v) => edit((p) => void (animation.engine === 'path' ? (p.animation.samples = Number(v)) : (p.animation.quality = Number(v))))}
          options={qualityOptions(animation.engine, animation.format === 'gif', animation.engine === 'path' ? animation.samples : animation.quality)}
        />
      </Row>
      {(busy || state === 'done') && (
        <div className="anim-render">
          {state === 'done' && resultUrl && videoRef.current ? (
            // Once finished, the frame shows the result itself, with a slider to scrub through it.
            <ResultPlayer key={resultUrl} file={videoRef.current} url={resultUrl} frames={progress.frames} fps={animation.fps} aspect={frameShape?.aspectRatio} />
          ) : (
            <>
              <canvas ref={previewRef} />
              <div className="progress">
                <div className="bar">
                  <span style={{ width: `${(100 * progress.frame) / progress.frames}%` }} />
                </div>
                <span>
                  Frame {progress.frame} of {progress.frames} · {formatElapsed(secs)}{eta != null && busy ? ` · ${formatRemaining(eta)}` : ''}
                </span>
              </div>
            </>
          )}
        </div>
      )}
      {state === 'error' && <p className="error">{message}</p>}
      <div className="button-row">
        {busy ? (
          <button className="btn" onClick={() => abortRef.current?.abort()}>
            Cancel
          </button>
        ) : (
          <button className="btn primary" disabled={disabled} onClick={start}>
            {state === 'done' ? 'Render again' : 'Render animation'}
          </button>
        )}
        {state === 'done' && (
          <button className="btn" onClick={save}>
            {videoRef.current?.extension === 'gif' ? 'Save GIF' : 'Save video'}
          </button>
        )}
      </div>
    </Section>
  );
}

/**
 * Shows a finished render with a play/pause button and a slider to scrub through its frames. Video uses
 * the browser's player; a GIF is decoded frame by frame with ImageDecoder where the browser has it,
 * and otherwise simply plays as an image without the slider.
 */
function ResultPlayer({ file, url, frames, fps, aspect }: { file: VideoFile; url: string; frames: number; fps: number; aspect?: string }) {
  const gif = file.extension === 'gif';
  const [frame, setFrame] = useState(0);
  const [count, setCount] = useState(frames);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const decoder = useRef<ImageDecoder | null>(null);
  const timer = useRef(0);
  const canDecode = typeof ImageDecoder !== 'undefined';

  /* GIF: decode frames on demand. */
  useEffect(() => {
    if (!gif || !canDecode) return;
    let alive = true;
    (async () => {
      const d = new ImageDecoder({ data: await file.blob.arrayBuffer(), type: 'image/gif' });
      await d.tracks.ready;
      if (!alive) return d.close();
      decoder.current = d;
      setCount(d.tracks.selectedTrack?.frameCount ?? frames);
      drawGif(0);
    })();
    return () => {
      alive = false;
      decoder.current?.close();
      decoder.current = null;
    };
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps

  const drawGif = async (i: number) => {
    const d = decoder.current;
    const c = canvasRef.current;
    if (!d || !c) return;
    const { image } = await d.decode({ frameIndex: i });
    c.width = image.displayWidth;
    c.height = image.displayHeight;
    c.getContext('2d')!.drawImage(image, 0, 0);
    image.close();
  };

  const show = (i: number) => {
    const f = Math.max(0, Math.min(count - 1, i));
    setFrame(f);
    if (gif) drawGif(f);
    else if (videoRef.current) videoRef.current.currentTime = (f + 0.5) / fps;
  };

  const stopTimers = () => {
    cancelAnimationFrame(timer.current);
    clearTimeout(timer.current);
  };
  useEffect(() => stopTimers, []);

  const play = () => {
    const from = frame >= count - 1 ? 0 : frame;
    setPlaying(true);
    if (!gif) {
      const v = videoRef.current;
      if (!v) return;
      v.currentTime = from / fps;
      v.play().catch(() => setPlaying(false));
      const follow = () => {
        setFrame(Math.min(count - 1, Math.floor(v.currentTime * fps)));
        if (!v.paused && !v.ended) timer.current = requestAnimationFrame(follow);
      };
      follow();
      return;
    }
    let start = performance.now() - (from / fps) * 1000;
    const step = () => {
      let f = Math.floor(((performance.now() - start) / 1000) * fps);
      if (f >= count) {
        // A looping GIF plays round again, as it will wherever it is shown; otherwise it stops.
        if (!file.loop) {
          show(count - 1);
          setPlaying(false);
          return;
        }
        start = performance.now();
        f = 0;
      }
      show(f);
      timer.current = window.setTimeout(step, 1000 / fps);
    };
    step();
  };

  /** Pauses where it is; the slider keeps the position. */
  const stop = () => {
    stopTimers();
    videoRef.current?.pause();
    setPlaying(false);
  };

  const scrubbable = !gif || canDecode;
  return (
    <div className="result-player">
      {!gif ? (
        <video ref={videoRef} src={url} muted playsInline preload="auto" style={{ aspectRatio: aspect }} onEnded={() => setPlaying(false)} />
      ) : canDecode ? (
        <canvas ref={canvasRef} style={{ aspectRatio: aspect }} />
      ) : (
        <img src={url} alt="Rendered animation" style={{ aspectRatio: aspect }} />
      )}
      {scrubbable && (
        <div className="scrub">
          <div className="scrub-bar">
            <button className="mini play-toggle" title={playing ? 'Pause' : 'Play'} aria-label={playing ? 'Pause' : 'Play'} onClick={playing ? stop : play}>
              {playing ? Icons.pause : Icons.play}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0, count - 1)}
              step={1}
              value={frame}
              aria-label="Frame"
              onChange={(e) => {
                if (playing) stop();
                show(Number(e.target.value));
              }}
            />
          </div>
          <span className="scrub-time">
            {(frame / fps).toFixed(2)} s · frame {frame + 1} of {count}
          </span>
        </div>
      )}
    </div>
  );
}
