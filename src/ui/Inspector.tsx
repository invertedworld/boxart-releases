import { useEffect, useLayoutEffect, useRef } from 'react';
import { useStore } from '../store';
import type { FaceId, Layer, LayerFinish, FoilId, Project, Relief, TextLayer } from '../types';
import { netLayout, originFor, rulerOrigins } from '../net';
import { FACE_IDS, FACE_NAMES } from '../types';
import { FOILS } from '../materials';
import { fitToFace, resetAspect, selectionBounds } from '../actions';
import { layerSize } from '../editor/draw';
import { readFileAsDataUrl, uid } from '../lib/util';
import { registerFontAsset } from '../editor/draw';
import { ColorInput, fitTextarea, NumberInput, Row, Section, Segmented, Select, Slider, Toggle } from './controls';
import { Icons } from './icons';
import { formatKeyDown, TextFormat, type Edit } from './TextFormat';

export const FONTS = [
  'Inter',
  'Montserrat',
  'Poppins',
  'Space Grotesk',
  'Archivo Black',
  'Bebas Neue',
  'Oswald',
  'Playfair Display',
  'DM Serif Display',
  'Cormorant Garamond',
  'Lora',
  'Roboto Slab',
  'Helvetica Neue',
  'Georgia',
  'Times New Roman',
  'Courier New',
];

const WEIGHTS: [string, string][] = [
  ['300', 'Light'],
  ['400', 'Regular'],
  ['500', 'Medium'],
  ['600', 'Semibold'],
  ['700', 'Bold'],
  ['800', 'Extra bold'],
  ['900', 'Black'],
];

export function Inspector() {
  const selection = useStore((s) => s.selection);
  const layers = useStore((s) => s.project.layers);
  const sel = layers.filter((l) => selection.includes(l.id));

  // With nothing selected there is nothing to inspect, so the 3D view takes the full width.
  if (!sel.length) return null;
  if (sel.length > 1) return <MultiInspector layers={sel} />;
  return <LayerInspector key={sel[0].id} layer={sel[0]} />;
}

function MultiInspector({ layers }: { layers: Layer[] }) {
  const edit = useStore((s) => s.edit);
  const b = selectionBounds()!;
  const box = useStore((s) => s.project.box);
  const [ox, oy] = faceOrigin(box, b.x, b.y);
  const move = (dx: number, dy: number) =>
    edit((p) => {
      for (const l of p.layers) if (layers.some((x) => x.id === l.id)) {
        l.x += dx;
        l.y += dy;
      }
    }, { key: 'multi-move' });
  return (
    <div className="inspector">
      <Section title={`${layers.length} objects`}>
        <div className="grid2">
          <Row label="X">
            <NumberInput value={b.x - ox} onChange={(v) => move(v + ox - b.x, 0)} unit="mm" step={0.5} />
          </Row>
          <Row label="Y">
            <NumberInput value={b.y - oy} onChange={(v) => move(0, v + oy - b.y)} unit="mm" step={0.5} />
          </Row>
        </div>
        <Row label="Opacity">
          <Slider
            value={layers[0].opacity}
            min={0}
            max={1}
            onChange={(v) => edit((p) => p.layers.forEach((l) => layers.some((x) => x.id === l.id) && (l.opacity = v)), { key: 'multi-opacity' })}
          />
        </Row>
        <p className="hint">Use the alignment tools above the net to line up or space out the selection.</p>
      </Section>
    </div>
  );
}

function LayerInspector({ layer: l }: { layer: Layer }) {
  const edit = useStore((s) => s.edit);
  const addAsset = useStore((s) => s.addAsset);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const set = <K extends keyof Layer>(key: string, fn: (t: Layer) => void) =>
    edit((p) => {
      const t = p.layers.find((x) => x.id === l.id);
      if (t) fn(t as Layer);
    }, { key: `${l.id}:${String(key)}` });

  useEffect(() => {
    const h = (e: Event) => {
      if ((e as CustomEvent).detail === l.id) {
        textRef.current?.focus();
        textRef.current?.select();
      }
    };
    window.addEventListener('boxart:edit-text', h);
    return () => window.removeEventListener('boxart:edit-text', h);
  }, [l.id]);

  const size = layerSize(l);
  const box = useStore((s) => s.project.box);
  const left = l.x - size.w / 2;
  const top = l.y - size.h / 2;
  const [ox, oy] = faceOrigin(box, left, top);

  return (
    <div className="inspector">
      <Section title={l.type === 'text' ? 'Text' : l.type === 'image' ? 'Image' : l.type === 'rect' ? 'Rectangle' : 'Ellipse'}>
        {l.type === 'text' && <TextFields l={l} set={set} textRef={textRef} onFont={async (f) => {
          const dataUrl = await readFileAsDataUrl(f);
          const family = f.name.replace(/\.[^.]+$/, '');
          const asset = { id: uid('font'), name: f.name, kind: 'font' as const, dataUrl, family };
          await registerFontAsset(asset);
          addAsset(asset);
          set('font', (t) => ((t as TextLayer).font = family));
        }} />}
        {(l.type === 'rect' || l.type === 'ellipse') && (
          <>
            <Row label="Fill">
              <ColorInput value={l.fill} onChange={(v) => set('fill', (t) => t.type !== 'image' && t.type !== 'text' && (t.fill = v))} />
            </Row>
            <Row label="Gradient">
              <Toggle
                value={!!l.fill2}
                onChange={(v) => set('fill2', (t) => t.type !== 'image' && t.type !== 'text' && (t.fill2 = v ? '#ffffff' : null))}
              />
            </Row>
            {l.fill2 && (
              <>
                <Row label="End colour">
                  <ColorInput value={l.fill2} onChange={(v) => set('fill2', (t) => t.type !== 'image' && t.type !== 'text' && (t.fill2 = v))} />
                </Row>
                <Row label="Angle">
                  <Slider value={l.gradientAngle} min={0} max={360} step={1} unit="°" precision={0} onChange={(v) => set('ga', (t) => t.type !== 'image' && t.type !== 'text' && (t.gradientAngle = v))} />
                </Row>
              </>
            )}
            <Row label="Stroke">
              <ColorInput value={l.stroke} onChange={(v) => set('stroke', (t) => t.type !== 'image' && t.type !== 'text' && (t.stroke = v))} />
            </Row>
            <Row label="Stroke width">
              <NumberInput value={l.strokeWidth} min={0} step={0.1} unit="mm" onChange={(v) => set('sw', (t) => t.type !== 'image' && t.type !== 'text' && (t.strokeWidth = v))} />
            </Row>
            {l.type === 'rect' && (
              <Row label="Corner radius">
                <NumberInput value={l.radius} min={0} step={0.5} unit="mm" onChange={(v) => set('radius', (t) => t.type === 'rect' && (t.radius = v))} />
              </Row>
            )}
          </>
        )}
        {l.type === 'image' && (
          <div className="button-row">
            <button className="btn" onClick={() => fitToFace('cover')} title="Scale to cover the whole face and clip to it">
              {Icons.fill} Fill face
            </button>
            <button className="btn" onClick={() => fitToFace('contain')} title="Scale to fit inside the face">
              {Icons.contain} Fit face
            </button>
            <button className="btn" onClick={resetAspect} title="Restore the image's original proportions">
              Reset ratio
            </button>
          </div>
        )}
        {(l.type === 'rect' || l.type === 'ellipse') && (
          <div className="button-row">
            <button className="btn" onClick={() => fitToFace('stretch')} title="Size to the face exactly">
              {Icons.fill} Fill face
            </button>
          </div>
        )}
      </Section>

      <Section title="Position and size">
        <div className="grid2">
          <Row label="X">
            <NumberInput value={left - ox} unit="mm" step={0.5} onChange={(v) => set('x', (t) => (t.x = v + ox + size.w / 2))} />
          </Row>
          <Row label="Y">
            <NumberInput value={top - oy} unit="mm" step={0.5} onChange={(v) => set('y', (t) => (t.y = v + oy + size.h / 2))} />
          </Row>
          {l.type !== 'text' ? (
            <>
              <Row label="W">
                <NumberInput value={l.w} min={0.5} unit="mm" step={0.5} onChange={(v) => set('w', (t) => t.type !== 'text' && (t.w = v))} />
              </Row>
              <Row label="H">
                <NumberInput value={l.h} min={0.5} unit="mm" step={0.5} onChange={(v) => set('h', (t) => t.type !== 'text' && (t.h = v))} />
              </Row>
            </>
          ) : (
            <>
              <Row label="W">
                <span className="readonly">{size.w.toFixed(1)} mm</span>
              </Row>
              <Row label="H">
                <span className="readonly">{size.h.toFixed(1)} mm</span>
              </Row>
            </>
          )}
          <Row label="Rotation">
            <NumberInput value={l.rotation} unit="°" step={1} min={-180} max={180} onChange={(v) => set('rot', (t) => (t.rotation = v))} />
          </Row>
          <Row label="Opacity">
            <NumberInput value={Math.round(l.opacity * 100)} unit="%" min={0} max={100} step={1} precision={0} onChange={(v) => set('op', (t) => (t.opacity = v / 100))} />
          </Row>
        </div>
        <p className="hint">X and Y give the top-left corner of the object, measured from the top-left corner of the face it is on, as the rulers are.</p>
        <Row label="Crop to face" hint="Hides any part of the object that extends beyond the chosen face">
          <Select<FaceId | 'none'>
            value={l.clip ?? 'none'}
            onChange={(v) => set('clip', (t) => (t.clip = v === 'none' ? null : v))}
            options={[['none', 'No clipping'], ...FACE_IDS.map((f) => [f, FACE_NAMES[f]] as [FaceId, string])]}
          />
        </Row>
      </Section>

      <Section title="Print finish">
        <Row label="Finish">
          <Segmented<LayerFinish>
            value={l.finish}
            onChange={(v) => set('finish', (t) => (t.finish = v))}
            // Foil is stamped in a single colour, so it is offered for text and shapes, not pictures.
            options={[
              ['ink', 'Ink'],
              ...(l.type === 'image' && l.finish !== 'foil' ? [] : [['foil', 'Foil'] as [LayerFinish, string]]),
              ['gloss', 'Spot gloss'],
              ['matte', 'Spot matte'],
            ]}
          />
        </Row>
        {l.finish === 'foil' && (
          <>
            <Row label="Foil">
              <Select<FoilId> value={l.foil} onChange={(v) => set('foil', (t) => (t.foil = v))} options={Object.entries(FOILS).map(([k, f]) => [k as FoilId, f.name])} />
            </Row>
            <Row label="Polish" hint="Low values give a mirror foil; higher values a brushed, satin foil">
              <Slider value={l.foilRoughness} min={0.02} max={0.6} onChange={(v) => set('fr', (t) => (t.foilRoughness = v))} />
            </Row>
          </>
        )}
        <Row label="Relief">
          <Segmented<Relief>
            value={l.relief}
            onChange={(v) => set('relief', (t) => (t.relief = v))}
            options={[
              ['none', 'Flat'],
              ['emboss', 'Emboss'],
              ['deboss', 'Deboss'],
            ]}
          />
        </Row>
        {l.relief !== 'none' && (
          <Row label="Depth">
            <Slider value={l.reliefDepth} min={0.05} max={1} onChange={(v) => set('rd', (t) => (t.reliefDepth = v))} />
          </Row>
        )}
      </Section>
    </div>
  );
}

function TextFields({
  l,
  set,
  textRef,
  onFont,
}: {
  l: TextLayer;
  set: (key: string, fn: (t: Layer) => void) => void;
  textRef: React.RefObject<HTMLTextAreaElement | null>;
  onFont: (f: File) => void;
}) {
  const fontInput = useRef<HTMLInputElement>(null);
  const assets = useStore((s) => s.assets);
  const custom = Object.values(assets).filter((a) => a.kind === 'font').map((a) => a.family!);
  const fonts = [...new Set([...FONTS, ...custom, l.font])];
  const t = (fn: (x: TextLayer) => void) => (x: Layer) => x.type === 'text' && fn(x);
  // The text box grows and shrinks with the text, until its height is dragged; a dragged height
  // stays until another layer is selected.
  const sized = useRef<string | null>(null);
  if (sized.current && sized.current !== l.id) sized.current = null;
  useLayoutEffect(() => {
    if (sized.current !== l.id) fitTextarea(textRef.current);
  }, [l.text, l.id, textRef]);
  // A formatting edit replaces the text, then puts the selection back once the new text is in the box.
  const pendingSel = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || !pendingSel.current) return;
    el.setSelectionRange(...pendingSel.current);
    pendingSel.current = null;
  }, [l.text, textRef]);
  const apply = (e: Edit) => {
    pendingSel.current = [e.start, e.end];
    set('text', t((x) => (x.text = e.text)));
  };
  return (
    <>
      <TextFormat box={textRef} text={l.text} apply={apply} />
      <textarea
        ref={textRef}
        className="text-input"
        value={l.text}
        rows={1}
        onPointerDown={(e) => {
          // The resize corner may be let go of outside the box, so the release is caught on the window.
          const box = e.currentTarget;
          const from = { id: l.id, height: box.offsetHeight };
          window.addEventListener('pointerup', () => box.offsetHeight !== from.height && (sized.current = from.id), { once: true });
        }}
        title={'Markdown: **bold**, *italic*, # heading, ## subheading, - list item, [text]{#e4572e} for a colour. \\ before a character prints it as typed.'}
        onKeyDown={(e) => formatKeyDown(e, apply)}
        onChange={(e) => set('text', t((x) => (x.text = e.target.value)))} />
      <Row label="Font">
        <span className="font-row">
          <Select value={l.font} onChange={(v) => set('font', t((x) => (x.font = v)))} options={fonts.map((f) => [f, f])} />
          <button className="btn small" title="Load a font file (OTF, TTF, WOFF)" onClick={() => fontInput.current?.click()}>
            {Icons.upload}
          </button>
          <input ref={fontInput} type="file" accept=".otf,.ttf,.woff,.woff2" hidden onChange={(e) => e.target.files?.[0] && onFont(e.target.files[0])} />
        </span>
      </Row>
      <div className="grid2">
        <Row label="Weight">
          <Select value={String(l.weight)} onChange={(v) => set('weight', t((x) => (x.weight = Number(v))))} options={WEIGHTS} />
        </Row>
        <Row label="Size">
          <NumberInput value={l.size} min={1} step={0.5} unit="pt" onChange={(v) => set('size', t((x) => (x.size = v)))} />
        </Row>
        <Row label="Leading">
          <NumberInput value={l.lineHeight} min={0.6} max={3} step={0.05} unit="×" onChange={(v) => set('lh', t((x) => (x.lineHeight = v)))} />
        </Row>
        <Row label="Tracking">
          <NumberInput value={l.tracking} step={5} precision={0} unit="‰" onChange={(v) => set('tr', t((x) => (x.tracking = v)))} />
        </Row>
      </div>
      <Row label="Colour">
        <ColorInput value={l.color} onChange={(v) => set('color', t((x) => (x.color = v)))} />
      </Row>
      <Row label="Alignment">
        <Segmented
          value={l.align}
          onChange={(v) => set('align', t((x) => (x.align = v)))}
          options={[
            ['left', 'Left'],
            ['center', 'Centre'],
            ['right', 'Right'],
          ]}
        />
      </Row>
      <Row label="Italic">
        <Toggle value={l.italic} onChange={(v) => set('italic', t((x) => (x.italic = v)))} />
      </Row>
      <Row label="Wrap" hint="Wraps lines onto the next line at this width. The side handles on the canvas also set it.">
        <span className="font-row">
          {/* Wrapping starts at the text's present width, so nothing moves until the width is changed. */}
          <Toggle value={l.wrap != null} onChange={(v) => set('wrap', t((x) => (x.wrap = v ? Math.round(layerSize(x).w * 10) / 10 : null)))} />
          {l.wrap != null && <NumberInput value={l.wrap} min={2} step={1} unit="mm" onChange={(v) => set('wrap', t((x) => (x.wrap = Math.max(2, v))))} />}
        </span>
      </Row>
    </>
  );
}

/** The top-left corner of the face a point is on, which X and Y are measured from, as on the rulers. */
function faceOrigin(box: Project['box'], x: number, y: number): [number, number] {
  const o = rulerOrigins(netLayout(box));
  return [originFor(o.x, x), originFor(o.y, y)];
}
