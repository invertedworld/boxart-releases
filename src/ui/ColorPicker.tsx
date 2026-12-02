import { useEffect, useId, useRef, useState } from 'react';
import { ColourPanel, coloursOwner, setColoursOwner, useColoursOwner } from './ColourPanel';

/**
 * A colour control: a swatch, a hex field and, where the browser provides one (Chrome and Edge),
 * an eyedropper that takes a colour from anywhere on screen. The swatch opens the Colours window,
 * the same in every browser, which stays open while this control is on screen.
 */

const HEX = /^#[0-9a-f]{6}$/i;

interface EyeDropperResult {
  sRGBHex: string;
}
declare global {
  interface Window {
    EyeDropper?: new () => { open(): Promise<EyeDropperResult> };
  }
}

export function ColorInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = useColoursOwner() === id;
  useEffect(() => () => void (coloursOwner() === id && setColoursOwner(null)), [id]);
  useEffect(() => setText(value), [value]);
  const eyedrop = async () => {
    try {
      const r = await new window.EyeDropper!().open();
      onChange(r.sRGBHex.toLowerCase());
    } catch {
      /* cancelled */
    }
  };
  return (
    <span className="color">
      <button
        ref={anchor}
        type="button"
        className={`swatch ${open ? 'open' : ''}`}
        style={{ background: value }}
        title="Choose a colour"
        aria-expanded={open}
        onClick={() => setColoursOwner(open ? null : id)}
      />
      <input
        className="hex"
        value={text}
        aria-label="Hex colour"
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const t = text.trim().replace(/^#?([0-9a-f]{6})$/i, '#$1');
          if (HEX.test(t)) onChange(t.toLowerCase());
          else setText(value);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      {window.EyeDropper && (
        <button
          type="button"
          className="mini eyedropper"
          title="Eyedropper: take a colour from anywhere on the screen"
          aria-label="Eyedropper"
          onClick={eyedrop}
        >
          {dropperIcon}
        </button>
      )}
      {open && <ColourPanel anchor={anchor.current} value={value} onChange={onChange} onEyedropper={window.EyeDropper ? eyedrop : undefined} onClose={() => setColoursOwner(null)} dropperIcon={dropperIcon} />}
    </span>
  );
}

const dropperIcon = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="currentColor">
    <path d="M13.354.646a1.207 1.207 0 0 0-1.708 0L8.5 3.793l-.646-.647a.5.5 0 1 0-.708.708L8.293 5l-7.147 7.146A.5.5 0 0 0 1 12.5v1.793l-.854.853a.5.5 0 1 0 .708.707L1.707 15H3.5a.5.5 0 0 0 .354-.146L11 7.707l1.146 1.147a.5.5 0 0 0 .708-.708l-.647-.646 3.147-3.146a1.207 1.207 0 0 0 0-1.708zM2 12.707l7-7L10.293 7l-7 7H2z" />
  </svg>
);
