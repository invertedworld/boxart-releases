import { useEffect, useState } from 'react';

/**
 * Formatting buttons for a text layer's text box. Each writes the Markdown that text layers
 * understand, so the text stays plain and editable: ** and * around the selection for bold and
 * italic, and # , ## or - at the start of each selected line for headings and list items.
 */

export interface Edit {
  text: string;
  start: number;
  end: number;
}

const BULLET = /^[-*]\s+/;
const HEADING = /^(#{1,2})\s+/;

/** The start and end of the whole lines the selection touches. */
function lineSpan(text: string, a: number, b: number) {
  const start = text.lastIndexOf('\n', a - 1) + 1;
  // A selection that ends just after a line break does not take in the next line.
  const to = b > a && text[b - 1] === '\n' ? b - 1 : b;
  const nl = text.indexOf('\n', to);
  return { start, end: nl < 0 ? text.length : nl };
}

function selectedLines(text: string, a: number, b: number) {
  const { start, end } = lineSpan(text, a, b);
  return { start, end, lines: text.slice(start, end).split('\n') };
}

/** Replaces the selected lines with new ones, selecting the result when several lines changed. */
function replaceLines(text: string, a: number, b: number, fn: (line: string) => string): Edit {
  const { start, end, lines } = selectedLines(text, a, b);
  const next = lines.map(fn);
  const body = next.join('\n');
  const out = text.slice(0, start) + body + text.slice(end);
  if (lines.length > 1 || a !== b) return { text: out, start, end: start + body.length };
  // A single line keeps the caret where it was within the line's text.
  const caret = Math.max(start, a + next[0].length - lines[0].length);
  return { text: out, start: caret, end: caret };
}

const strip = (line: string) => line.replace(BULLET, '').replace(HEADING, '');

export function isList(text: string, a: number, b: number) {
  const { lines } = selectedLines(text, a, b);
  const used = lines.filter((l) => l.trim());
  return used.length > 0 && used.every((l) => BULLET.test(l));
}

export function toggleList(text: string, a: number, b: number): Edit {
  const on = isList(text, a, b);
  const { lines } = selectedLines(text, a, b);
  return replaceLines(text, a, b, (l) => {
    if (on) return l.replace(BULLET, '');
    if (!l.trim() && lines.length > 1) return l;
    return '- ' + strip(l);
  });
}

export function headingLevel(text: string, a: number, b: number) {
  const { lines } = selectedLines(text, a, b);
  const levels = lines.filter((l) => l.trim()).map((l) => HEADING.exec(l)?.[1].length ?? 0);
  return levels.length && levels.every((v) => v === levels[0]) ? levels[0] : 0;
}

export function toggleHeading(text: string, a: number, b: number, level: 1 | 2): Edit {
  const on = headingLevel(text, a, b) === level;
  return replaceLines(text, a, b, (l) => (on ? l.replace(HEADING, '') : !l.trim() ? l : '#'.repeat(level) + ' ' + strip(l)));
}

/** Whether the selection sits inside a pair of markers, such as **bold**. */
export function isWrapped(text: string, a: number, b: number, mark: string) {
  const before = text.slice(0, a);
  const after = text.slice(b);
  if (mark === '*') {
    // Italic: a single asterisk, or the outer one of three.
    const lead = /(^|[^*])(\*|\*\*\*)$/.test(before);
    const trail = /^(\*|\*\*\*)([^*]|$)/.test(after);
    return lead && trail;
  }
  return /\*\*\*?$/.test(before) && /^\*\*\*?/.test(after) && !/(^|[^*])\*$/.test(before);
}

export function toggleWrap(text: string, a: number, b: number, mark: string): Edit {
  if (isWrapped(text, a, b, mark)) {
    const n = mark.length;
    return { text: text.slice(0, a - n) + text.slice(a, b) + text.slice(b + n), start: a - n, end: b - n };
  }
  const sel = text.slice(a, b);
  if (sel.length > 2 * mark.length && sel.startsWith(mark) && sel.endsWith(mark)) {
    const inner = sel.slice(mark.length, -mark.length);
    return { text: text.slice(0, a) + inner + text.slice(b), start: a, end: a + inner.length };
  }
  // Spaces at the edges of the selection stay outside the markers, which must touch the text.
  const lead = sel.length - sel.trimStart().length;
  const trail = sel.length - sel.trimEnd().length;
  const s = a + lead;
  const e = b - trail;
  if (s >= e) return { text: text.slice(0, a) + mark + mark + text.slice(a), start: a + mark.length, end: a + mark.length };
  return { text: text.slice(0, s) + mark + text.slice(s, e) + mark + text.slice(e), start: s + mark.length, end: e + mark.length };
}

/**
 * Enter in a list item starts the next item; Enter in an empty item ends the list. Returns null
 * when Enter should insert a plain line break.
 */
export function listEnter(text: string, a: number, b: number): Edit | null {
  if (a !== b) return null;
  const { start, end } = lineSpan(text, a, a);
  const line = text.slice(start, end);
  const m = BULLET.exec(line);
  if (!m || a < start + m[0].length) return null;
  if (!line.slice(m[0].length).trim()) {
    const out = text.slice(0, start) + text.slice(end);
    return { text: out, start, end: start };
  }
  const out = text.slice(0, a) + '\n- ' + text.slice(a);
  return { text: out, start: a + 3, end: a + 3 };
}

/** The textarea's selection, followed while it has focus. */
function useSelection(box: React.RefObject<HTMLTextAreaElement | null>) {
  const [sel, setSel] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    const read = () => {
      const el = box.current;
      if (el && document.activeElement === el) setSel([el.selectionStart, el.selectionEnd]);
    };
    document.addEventListener('selectionchange', read);
    return () => document.removeEventListener('selectionchange', read);
  }, [box]);
  return sel;
}

export function TextFormat({ box, text, apply }: { box: React.RefObject<HTMLTextAreaElement | null>; text: string; apply: (e: Edit) => void }) {
  const [a, b] = useSelection(box);
  const sa = Math.min(a, text.length);
  const sb = Math.min(b, text.length);
  const level = headingLevel(text, sa, sb);
  const button = (label: string, active: boolean, run: () => Edit, icon: React.ReactNode) => (
    <button
      type="button"
      className={`mini ${active ? 'active' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={active}
      // Keeps the focus, and so the selection, in the text box.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => apply(run())}
    >
      {icon}
    </button>
  );
  return (
    <div className="text-format" role="toolbar" aria-label="Text format">
      {button('Bold (⌘B)', isWrapped(text, sa, sb, '**'), () => toggleWrap(text, sa, sb, '**'), <b>B</b>)}
      {button('Italic (⌘I)', isWrapped(text, sa, sb, '*'), () => toggleWrap(text, sa, sb, '*'), <i className="serif">I</i>)}
      <span className="sep" />
      {button('Heading', level === 1, () => toggleHeading(text, sa, sb, 1), <b>H1</b>)}
      {button('Subheading', level === 2, () => toggleHeading(text, sa, sb, 2), <b>H2</b>)}
      <span className="sep" />
      {button(
        'Bulleted list',
        isList(text, sa, sb),
        () => toggleList(text, sa, sb),
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden fill="currentColor">
          <circle cx="2.5" cy="3.5" r="1.4" />
          <circle cx="2.5" cy="8" r="1.4" />
          <circle cx="2.5" cy="12.5" r="1.4" />
          <rect x="6" y="2.75" width="9" height="1.5" rx="0.75" />
          <rect x="6" y="7.25" width="9" height="1.5" rx="0.75" />
          <rect x="6" y="11.75" width="9" height="1.5" rx="0.75" />
        </svg>,
      )}
    </div>
  );
}

/** Keyboard handling for the text box: list continuation and the bold and italic shortcuts. */
export function formatKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>, apply: (edit: Edit) => void) {
  const el = e.currentTarget;
  const { value, selectionStart: a, selectionEnd: b } = el;
  let edit: Edit | null = null;
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) edit = listEnter(value, a, b);
  else if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'b' || e.key === 'i')) edit = toggleWrap(value, a, b, e.key === 'b' ? '**' : '*');
  if (!edit) return;
  e.preventDefault();
  apply(edit);
}
