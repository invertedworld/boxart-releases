import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

/**
 * The Colours window opened from a colour swatch, after the macOS colour panel: a colour wheel,
 * RGB sliders, a grid of colours and the box of coloured pencils, with the current colour, an eyedropper and a row
 * of wells for colours kept between sessions. One window serves whichever colour control opened
 * it last, and it stays open while that control is on screen.
 */

const HEX = /^#[0-9a-f]{6}$/i;

/* ----- which control the window serves ----- */

let owner: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export function setColoursOwner(id: string | null) {
  owner = id;
  listeners.forEach((f) => f());
}
export const coloursOwner = () => owner;
export const useColoursOwner = () => useSyncExternalStore(subscribe, () => owner);

/* ----- colour arithmetic ----- */

type RGB = [number, number, number];
type HSV = [number, number, number];

const toRgb = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const toHex = (c: RGB) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

function rgbToHsv([r, g, b]: RGB): HSV {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, max ? d / max : 0, max];
}

function hsvToRgb([h, s, v]: HSV): RGB {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return [f(5), f(3), f(1)];
}

/* ----- the grid ----- */

function hsl(h: number, s: number, l: number) {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))) * 255;
  return toHex([f(0), f(8), f(4)]);
}

/** The top row: the standard colours, then white, grey and black. */
const PRIMARY = ['#ff2d1a', '#ff8a00', '#ffe600', '#4be040', '#2ee6e6', '#1a3dff', '#d61aff', '#8a2be2', '#996633', '#ffffff', '#808080', '#000000'];
/** A grey scale from white to black. */
const GREYS = Array.from({ length: 12 }, (_, i) => hsl(0, 0, 1 - i / 11));
/** Twelve hues across, from dark at the top to light at the bottom. */
const HUES = [200, 220, 245, 270, 300, 340, 10, 30, 45, 58, 75, 100];
const GRID = Array.from({ length: 10 }, (_, row) => HUES.map((h) => hsl(h, row < 2 ? 0.75 : 0.85, 0.12 + row * 0.085)));

function Grid({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const cell = (c: string) => (
    <button key={c} type="button" className={`cg-cell ${c === value ? 'active' : ''}`} style={{ background: c }} title={c} aria-label={c} onClick={() => onChange(c)} />
  );
  return (
    <div className="cp-grid">
      <div className="cg-row">{PRIMARY.map(cell)}</div>
      <div className="cg-row">{GREYS.map(cell)}</div>
      <div className="cg-grid">{GRID.flat().map(cell)}</div>
    </div>
  );
}

/* ----- the pencils ----- */

/** The forty-eight pencils of the macOS panel, by row, with their names. */
const PENCILS: [string, string][][] = [
  [['Liquorice', '#000000'], ['Lead', '#191919'], ['Tungsten', '#333333'], ['Iron', '#4c4c4c'], ['Steel', '#666666'], ['Tin', '#7f7f7f'], ['Nickel', '#808080'], ['Aluminium', '#999999'], ['Magnesium', '#b3b3b3'], ['Silver', '#cccccc'], ['Mercury', '#e6e6e6'], ['Snow', '#ffffff']],
  [['Cayenne', '#941100'], ['Mocha', '#945200'], ['Asparagus', '#929000'], ['Fern', '#4f8f00'], ['Clover', '#008f00'], ['Moss', '#009051'], ['Teal', '#009193'], ['Ocean', '#005493'], ['Midnight', '#011993'], ['Eggplant', '#531b93'], ['Plum', '#942193'], ['Maroon', '#941751']],
  [['Maraschino', '#ff2600'], ['Tangerine', '#ff9300'], ['Lemon', '#fffb00'], ['Lime', '#8efa00'], ['Spring', '#00f900'], ['Sea Foam', '#00fa92'], ['Turquoise', '#00fdff'], ['Aqua', '#0096ff'], ['Blueberry', '#0433ff'], ['Grape', '#9437ff'], ['Magenta', '#ff40ff'], ['Strawberry', '#ff2f92']],
  [['Salmon', '#ff7e79'], ['Cantaloupe', '#ffd479'], ['Banana', '#fffc79'], ['Honeydew', '#d4fb79'], ['Flora', '#73fa79'], ['Spindrift', '#73fcd6'], ['Ice', '#73fdff'], ['Sky', '#76d6ff'], ['Orchid', '#7a81ff'], ['Lavender', '#d783ff'], ['Bubblegum', '#ff85ff'], ['Carnation', '#ff8ad8']],
];

/** Pencil geometry: the pencils stand side by side, each row overlapping the bodies of the row behind. */
const W = 20;
const CONE = 27;
const LEAD = 11;
const LEN = 140;
const ROW = 47;
const TOP = 18;
const BOX_H = TOP + 3 * ROW + CONE + 45;

function Pencil({ colour, x, y, selected, onPick, onHover }: { colour: string; x: number; y: number; selected: boolean; onPick: () => void; onHover: (on: boolean) => void }) {
  const m = W / 2;
  const lead = (LEAD / CONE) * m;
  const cone = `${m - 1},0.6 ${m + 1},0.6 ${W},${CONE} 0,${CONE}`;
  return (
    <g
      className={`pencil ${selected ? 'selected' : ''}`}
      transform={`translate(${x},${y})`}
      onClick={onPick}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      <g className="pencil-body">
        <polygon points={`${m},-1 ${W + 1.5},${CONE + 3} ${-1.5},${CONE + 3}`} fill="#000" opacity="0.28" filter="url(#pencil-blur)" />
        <rect y={CONE} width={W} height={LEN - CONE} fill={colour} />
        <rect y={CONE} width={W} height={LEN - CONE} fill="url(#pencil-facets)" />
        <polygon points={cone} fill="#ead3ad" />
        <polygon points={cone} fill="#fff" filter="url(#pencil-grain)" />
        <polygon points={cone} fill="url(#pencil-wood)" />
        <path d={`M ${m - 1},0.6 Q ${m},0 ${m + 1},0.6 L ${m + lead},${LEAD} Q ${m},${LEAD + 1} ${m - lead},${LEAD} Z`} fill={colour} />
        <path d={`M ${m - 1},0.6 Q ${m},0 ${m + 1},0.6 L ${m + lead},${LEAD} Q ${m},${LEAD + 1} ${m - lead},${LEAD} Z`} fill="url(#pencil-facets)" />
      </g>
    </g>
  );
}

function Pencils({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const current = PENCILS.flat().find(([, c]) => c === value.toLowerCase());
  return (
    <div className="cp-pencils">
      <div className="cp-name">{hover ?? current?.[0] ?? ' '}</div>
      <svg viewBox={`0 0 ${12 * W} ${BOX_H}`} width={12 * W} height={BOX_H} role="listbox" aria-label="Pencils">
        <defs>
          <linearGradient id="pencil-facets" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#000" stopOpacity="0.6" />
            <stop offset="0.12" stopColor="#000" stopOpacity="0.36" />
            <stop offset="0.22" stopColor="#000" stopOpacity="0.08" />
            <stop offset="0.32" stopColor="#fff" stopOpacity="0.2" />
            <stop offset="0.42" stopColor="#000" stopOpacity="0.04" />
            <stop offset="0.56" stopColor="#000" stopOpacity="0.16" />
            <stop offset="0.68" stopColor="#000" stopOpacity="0.26" />
            <stop offset="0.8" stopColor="#000" stopOpacity="0.12" />
            <stop offset="0.9" stopColor="#000" stopOpacity="0.34" />
            <stop offset="1" stopColor="#000" stopOpacity="0.6" />
          </linearGradient>
          <linearGradient id="pencil-wood" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#8a5a2a" stopOpacity="0.3" />
            <stop offset="0.35" stopColor="#fff" stopOpacity="0.3" />
            <stop offset="0.6" stopColor="#fff" stopOpacity="0" />
            <stop offset="1" stopColor="#8a5a2a" stopOpacity="0.35" />
          </linearGradient>
          <filter id="pencil-grain" x="0" y="0" width="1" height="1">
            <feTurbulence type="fractalNoise" baseFrequency="1.4" numOctaves="2" seed="4" />
            <feColorMatrix values="0 0 0 0 0.5  0 0 0 0 0.34  0 0 0 0 0.18  0 0 0 2.6 -1.3" />
            <feComposite in2="SourceGraphic" operator="in" />
          </filter>
          <filter id="pencil-blur" x="-0.5" y="-0.5" width="2" height="2">
            <feGaussianBlur stdDeviation="1.4" />
          </filter>
        </defs>
        {PENCILS.map((row, r) =>
          row.map(([name, colour], c) => (
            <Pencil
              key={name}
              colour={colour}
              x={c * W}
              y={TOP + r * ROW}
              selected={current?.[0] === name}
              onPick={() => onChange(colour)}
              onHover={(on) => setHover(on ? name : null)}
            />
          )),
        )}
      </svg>
    </div>
  );
}

/* ----- the wheel ----- */

const WHEEL = 196;

function Wheel({ hsv, onHsv }: { hsv: HSV; onHsv: (c: HSV) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [h, s, v] = hsv;
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const n = WHEEL * devicePixelRatio;
    const img = ctx.createImageData(n, n);
    const r0 = n / 2;
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const dx = x - r0 + 0.5;
        const dy = r0 - y - 0.5;
        const d = Math.hypot(dx, dy) / r0;
        if (d > 1) continue;
        const [r, g, b] = hsvToRgb([((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360, d, v]);
        const i = (y * n + x) * 4;
        img.data[i] = r;
        img.data[i + 1] = g;
        img.data[i + 2] = b;
        img.data[i + 3] = Math.min(1, (1 - d) * r0) * 255;
      }
    ctx.putImageData(img, 0, 0);
  }, [v]);
  const at = (e: React.PointerEvent) => {
    const b = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - b.left - b.width / 2;
    const dy = b.top + b.height / 2 - e.clientY;
    onHsv([((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360, Math.min(1, Math.hypot(dx, dy) / (b.width / 2)), v]);
  };
  const a = (h * Math.PI) / 180;
  return (
    <div className="cp-wheel">
      <div
        className="cp-wheel-disc"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          at(e);
        }}
        onPointerMove={(e) => e.buttons && at(e)}
      >
        <canvas ref={canvas} width={WHEEL * devicePixelRatio} height={WHEEL * devicePixelRatio} style={{ width: WHEEL, height: WHEEL }} />
        <span className="cp-wheel-mark" style={{ left: WHEEL / 2 + Math.cos(a) * s * (WHEEL / 2), top: WHEEL / 2 - Math.sin(a) * s * (WHEEL / 2) }} />
      </div>
      <input
        type="range"
        className="cp-brightness"
        min={0}
        max={100}
        value={Math.round(v * 100)}
        aria-label="Brightness"
        style={{ background: `linear-gradient(to right, #000, ${toHex(hsvToRgb([h, s, 1]))})` }}
        onChange={(e) => onHsv([h, s, +e.target.value / 100])}
      />
    </div>
  );
}

/* ----- the sliders ----- */

function Sliders({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const rgb = toRgb(value);
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const set = (i: number, n: number) => {
    const c = [...rgb] as RGB;
    c[i] = Math.max(0, Math.min(255, Math.round(n) || 0));
    onChange(toHex(c));
  };
  return (
    <div className="cp-sliders">
      {(['Red', 'Green', 'Blue'] as const).map((label, i) => {
        const lo = [...rgb] as RGB;
        const hi = [...rgb] as RGB;
        lo[i] = 0;
        hi[i] = 255;
        return (
          <label key={label} className="cp-slider">
            <span>{label}</span>
            <input type="range" min={0} max={255} value={rgb[i]} style={{ background: `linear-gradient(to right, ${toHex(lo)}, ${toHex(hi)})` }} onChange={(e) => set(i, +e.target.value)} />
            <input type="number" className="hex" min={0} max={255} value={rgb[i]} onChange={(e) => set(i, +e.target.value)} />
          </label>
        );
      })}
      <label className="cp-slider">
        <span>Hex</span>
        <input
          className="hex"
          value={text}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const t = text.trim().replace(/^#?([0-9a-f]{6})$/i, '#$1');
            if (HEX.test(t)) onChange(t.toLowerCase());
            else setText(value);
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </label>
    </div>
  );
}

/* ----- the window ----- */

type Tab = 'wheel' | 'sliders' | 'grid' | 'pencils';
const TABS: [Tab, string, React.ReactNode][] = [
  [
    'wheel',
    'Colour wheel',
    <span key="w" className="cp-tab-wheel" />,
  ],
  [
    'sliders',
    'Colour sliders',
    <svg key="s" viewBox="0 0 20 20" width="20" height="20" aria-hidden>
      <rect x="2" y="4" width="16" height="3" rx="1.5" fill="#e04040" />
      <rect x="2" y="9" width="16" height="3" rx="1.5" fill="#3cb043" />
      <rect x="2" y="14" width="16" height="3" rx="1.5" fill="#3b6fe0" />
      <circle cx="12" cy="5.5" r="2.2" fill="#fff" stroke="#888" strokeWidth="0.6" />
      <circle cx="7" cy="10.5" r="2.2" fill="#fff" stroke="#888" strokeWidth="0.6" />
      <circle cx="14" cy="15.5" r="2.2" fill="#fff" stroke="#888" strokeWidth="0.6" />
    </svg>,
  ],
  [
    'grid',
    'Colour grid',
    <svg key="g" viewBox="0 0 20 20" width="20" height="20" aria-hidden>
      {['#e04040', '#f0a020', '#e8d820', '#3cb043', '#3b6fe0', '#9040d0', '#ffffff', '#999999', '#333333'].map((c, i) => (
        <rect key={c} x={2 + (i % 3) * 5.6} y={2 + Math.floor(i / 3) * 5.6} width="4.8" height="4.8" fill={c} stroke="#0003" strokeWidth="0.5" />
      ))}
    </svg>,
  ],
  [
    'pencils',
    'Pencils',
    <svg key="p" viewBox="0 0 20 20" width="20" height="20" aria-hidden>
      {['#e04040', '#f0a020', '#e8d820', '#3cb043', '#3b6fe0', '#9040d0'].map((c, i) => (
        <g key={c} transform={`translate(${2 + i * 2.7},${i % 2 ? 3 : 2})`}>
          <polygon points="1.2,0 0,3 2.4,3" fill="#ecc896" />
          <rect y="3" width="2.4" height="13" fill={c} />
        </g>
      ))}
    </svg>,
  ],
];

const WELLS = 20;
const WELLS_KEY = 'boxart.colourWells';
const TAB_KEY = 'boxart.colourTab';

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}

/** Where the window was last dragged to, kept for the session so it reopens there. */
let lastPos: { left: number; top: number } | null = null;

export function ColourPanel({
  anchor,
  value,
  onChange,
  onEyedropper,
  onClose,
  dropperIcon,
}: {
  anchor: HTMLElement | null;
  value: string;
  onChange: (v: string) => void;
  onEyedropper?: () => void;
  onClose: () => void;
  dropperIcon: React.ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(lastPos);
  const [tab, setTab] = useState<Tab>(() => load(TAB_KEY, 'pencils'));
  const [wells, setWells] = useState<(string | null)[]>(() => {
    const w = load<(string | null)[]>(WELLS_KEY, []);
    return Array.from({ length: WELLS }, (_, i) => (typeof w[i] === 'string' && HEX.test(w[i]!) ? w[i] : null));
  });
  const colour = HEX.test(value) ? value.toLowerCase() : '#000000';

  // The wheel keeps its own hue and saturation, which black and the greys do not carry.
  const [hsv, setHsv] = useState<HSV>(() => rgbToHsv(toRgb(colour)));
  useEffect(() => {
    if (toHex(hsvToRgb(hsv)) !== colour) setHsv(rgbToHsv(toRgb(colour)));
  }, [colour]);

  useLayoutEffect(() => {
    if (pos || !panel.current) return;
    // Beside the side panel holding the control that opened it, so the window covers neither.
    const r = panel.current.getBoundingClientRect();
    const a = anchor?.getBoundingClientRect();
    const side = (anchor?.closest('aside, .inspector') ?? anchor)?.getBoundingClientRect();
    let left = window.innerWidth - r.width - 8;
    if (side) left = side.left + side.width / 2 > window.innerWidth / 2 ? side.left - r.width - 12 : side.right + 12;
    setPos({
      left: Math.max(8, Math.min(window.innerWidth - r.width - 8, left)),
      top: Math.max(8, Math.min(window.innerHeight - r.height - 8, (a?.top ?? 80) - 60)),
    });
  }, [pos, anchor]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const drag = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button') || !pos) return;
    const start = { x: e.clientX, y: e.clientY, ...pos };
    const r = panel.current!.getBoundingClientRect();
    const move = (m: PointerEvent) => {
      lastPos = {
        left: Math.max(0, Math.min(window.innerWidth - r.width, start.left + m.clientX - start.x)),
        top: Math.max(0, Math.min(window.innerHeight - 30, start.top + m.clientY - start.y)),
      };
      setPos(lastPos);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const keep = (i: number, c: string | null) => {
    const next = wells.slice();
    next[i] = c;
    setWells(next);
    save(WELLS_KEY, next);
  };

  return createPortal(
    <div ref={panel} className="colour-panel" style={pos ?? { visibility: 'hidden', left: 0, top: 0 }} role="dialog" aria-label="Colours">
      <div className="cp-title" onPointerDown={drag}>
        <button type="button" className="cp-close" aria-label="Close" title="Close" onClick={onClose} />
        <span>Colours</span>
      </div>
      <div className="cp-tabs" role="tablist">
        {TABS.map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? 'active' : ''}
            title={label}
            aria-label={label}
            onClick={() => {
              setTab(id);
              save(TAB_KEY, id);
            }}
          >
            {icon}
          </button>
        ))}
      </div>
      <div className="cp-body">
        {tab === 'wheel' && (
          <Wheel
            hsv={hsv}
            onHsv={(c) => {
              setHsv(c);
              onChange(toHex(hsvToRgb(c)));
            }}
          />
        )}
        {tab === 'sliders' && <Sliders value={colour} onChange={onChange} />}
        {tab === 'grid' && <Grid value={colour} onChange={onChange} />}
        {tab === 'pencils' && <Pencils value={colour} onChange={onChange} />}
      </div>
      <div className="cp-foot">
        <div
          className="cp-current"
          style={{ background: colour }}
          title={colour}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData('text/plain', colour);
            e.dataTransfer.effectAllowed = 'copy';
          }}
        />
        {onEyedropper && (
          <button type="button" className="mini cp-dropper" title="Eyedropper" aria-label="Eyedropper" onClick={onEyedropper}>
            {dropperIcon}
          </button>
        )}
        <div className="cp-wells">
          {wells.map((c, i) => (
            <button
              key={i}
              type="button"
              className="cp-well"
              style={c ? { background: c } : undefined}
              title={c ?? 'Keep the current colour'}
              aria-label={c ?? 'Empty well'}
              draggable={!!c}
              onDragStart={(e) => c && e.dataTransfer.setData('text/plain', c)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const t = e.dataTransfer.getData('text/plain').trim().toLowerCase();
                if (HEX.test(t)) keep(i, t);
              }}
              onClick={() => (c ? onChange(c) : keep(i, colour))}
              onContextMenu={(e) => {
                if (!c) return;
                e.preventDefault();
                keep(i, null);
              }}
            />
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
