import { useEffect, useRef, useState, type ReactNode } from 'react';

export function Section({ title, children, defaultOpen = true, actions }: { title: string; children: ReactNode; defaultOpen?: boolean; actions?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`section ${open ? 'open' : ''}`}>
      <header>
        <button type="button" className="section-toggle" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`} onClick={() => setOpen(!open)}>
          <svg width="10" height="10" viewBox="0 0 10 10" className="chev">
            <path d="M3 2l4 3-4 3" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
        <span className="section-title">{title}</span>
        {actions && <div className="section-actions">{actions}</div>}
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

/** Sets a text box's height to fit its contents, wrapped lines included, so it never scrolls. */
export function fitTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

export function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="row" title={hint}>
      <span className="row-label">{label}</span>
      <span className="row-control">{children}</span>
    </label>
  );
}

/**
 * Numeric input that commits on Enter or blur, and supports dragging the unit label to scrub
 * and arrow keys to step (Shift for ×10).
 */
export function NumberInput({
  value,
  onChange,
  step = 1,
  min = -Infinity,
  max = Infinity,
  unit,
  precision = 2,
  width,
}: {
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
  precision?: number;
  width?: number;
}) {
  const fmt = (v: number) => String(+v.toFixed(precision));
  const [text, setText] = useState(fmt(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(fmt(value));
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (s: string) => {
    let v: number;
    try {
      // allow simple arithmetic such as "120/2" or "40+3"
      v = /^[\d\s.+\-*/()]+$/.test(s) ? Number(Function(`"use strict";return (${s})`)()) : parseFloat(s);
    } catch {
      v = NaN;
    }
    if (Number.isFinite(v)) {
      const c = Math.min(max, Math.max(min, v));
      onChange(c);
      setText(fmt(c));
    } else setText(fmt(value));
  };

  const scrub = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const start = value;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const k = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
      const v = Math.min(max, Math.max(min, start + Math.round((ev.clientX - startX) / 2) * step * k));
      onChange(+v.toFixed(precision));
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  return (
    <span className="num" style={width ? { width } : undefined}>
      <input
        value={text}
        onFocus={(e) => {
          focused.current = true;
          e.currentTarget.select();
        }}
        onBlur={(e) => {
          focused.current = false;
          commit(e.currentTarget.value);
        }}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setText(fmt(value));
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const k = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
            const v = Math.min(max, Math.max(min, value + step * k));
            onChange(+v.toFixed(precision));
            setText(fmt(v));
          }
        }}
      />
      {unit && (
        <span className="unit" onPointerDown={scrub} title="Drag to adjust">
          {unit}
        </span>
      )}
    </span>
  );
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step = 0.01,
  unit,
  precision = 2,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  precision?: number;
}) {
  return (
    <span className="slider">
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(parseFloat(e.target.value))} />
      <NumberInput value={value} onChange={onChange} min={min} max={max} step={step} unit={unit} precision={precision} width={68} />
    </span>
  );
}

export function Select<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button type="button" className={`toggle ${value ? 'on' : ''}`} onClick={() => onChange(!value)} aria-pressed={value}>
      <span className="knob" />
      {label && <span className="toggle-label">{label}</span>}
    </button>
  );
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, ReactNode, string?][] }) {
  return (
    <span className="segmented">
      {options.map(([v, l, title]) => (
        <button type="button" key={v} className={v === value ? 'active' : ''} onClick={() => onChange(v)} title={title}>
          {l}
        </button>
      ))}
    </span>
  );
}

export function IconButton({ icon, title, onClick, disabled, active }: { icon: ReactNode; title: string; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return (
    <button type="button" className={`icon-btn ${active ? 'active' : ''}`} title={title} aria-label={title} onClick={onClick} disabled={disabled}>
      {icon}
    </button>
  );
}

export { ColorInput } from './ColorPicker';
