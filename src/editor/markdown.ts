/**
 * A small subset of Markdown for text layers:
 *
 * - `**bold**`, `*italic*` or `_italic_`, and `***bold italic***` within a line;
 * - `# ` and `## ` at the start of a line for a heading (larger and bold);
 * - `- ` or `* ` at the start of a line for a bulleted line;
 * - `[text]{#e4572e}` to print text in another colour (a 3- or 6-digit hex code), which may
 *   contain the markers above: `[**ROAST**]{#c00}`.
 *
 * A backslash before a marker (`\*`, `\_`, `\#`, `\[`) prints it literally. Markers without a partner
 * are printed as typed, so ordinary text with a stray asterisk is unaffected.
 */

export interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
  /** Colour from a `[text]{#hex}` span; otherwise the layer's colour. */
  color?: string;
}

export interface MdLine {
  runs: Run[];
  /** Size relative to the layer's type size. */
  scale: number;
  /** Whether the line is a list item, drawn with a bullet before it and its text indented. */
  bullet?: boolean;
}

const HEADING_SCALE = [1, 1.6, 1.3];

/** Private-use stand-ins for escaped characters while the markers are matched. */
const ESC: Record<string, string> = { '*': '', _: '', '#': '', '-': '', '\\': '', '[': '' };
const UNESC = Object.fromEntries(Object.entries(ESC).map(([k, v]) => [v, k]));

export function parseMarkdown(text: string): MdLine[] {
  return text.split('\n').map((raw) => {
    let line = raw.replace(/\\([*_#\-\\[])/g, (_, c: string) => ESC[c]);
    let scale = 1;
    let heading = false;
    let bullet = false;
    const h = /^(#{1,2})\s+/.exec(line);
    if (h) {
      scale = HEADING_SCALE[h[1].length];
      heading = true;
      line = line.slice(h[0].length);
    } else if (/^[-*]\s+/.test(line)) {
      line = line.replace(/^[-*]\s+/, '');
      bullet = true;
    }
    const runs = parseInline(line).map((r) => ({ ...r, bold: r.bold || heading, text: unescape(r.text) }));
    return { runs, scale, bullet };
  });
}

function unescape(s: string) {
  return s.replace(/[-]/g, (c) => UNESC[c]);
}

/** Splits a line into styled runs: colour spans first, then emphasis within and between them. */
function parseInline(s: string): Run[] {
  const runs: Run[] = [];
  const re = /\[([^\]]+)\]\{(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\}/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    runs.push(...parseEmphasis(s.slice(last, m.index)));
    for (const r of parseEmphasis(m[1])) runs.push({ ...r, color: m[2] });
    last = m.index + m[0].length;
  }
  runs.push(...parseEmphasis(s.slice(last)));
  return runs;
}

/** Splits text into bold and italic runs. Each marker must have a closing partner to take effect. */
function parseEmphasis(s: string): Run[] {
  const runs: Run[] = [];
  // Content groups: 1–2 bold italic, 3–4 bold, 5–6 italic. Underscores only count at word
  // boundaries, so snake_case is left alone; a closing marker may not be followed by another.
  const re =
    /\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*(?!\*)|(?<!\w)___(?=\S)(.+?)(?<=\S)___(?!\w)|\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)|(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)|\*(?=\S)(.+?)(?<=\S)\*(?!\*)|(?<!\w)_(?=\S)(.+?)(?<=\S)_(?!\w)/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) runs.push({ text: s.slice(last, m.index), bold: false, italic: false });
    const both = m[1] ?? m[2];
    const bold = m[3] ?? m[4];
    const italic = m[5] ?? m[6];
    if (both !== undefined) runs.push({ text: both, bold: true, italic: true });
    else if (bold !== undefined) {
      // Italic may sit inside bold: **bold *and italic***
      for (const r of parseEmphasis(bold)) runs.push({ ...r, bold: true });
    } else if (italic !== undefined) {
      for (const r of parseEmphasis(italic)) runs.push({ ...r, italic: true });
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) runs.push({ text: s.slice(last), bold: false, italic: false });
  return runs.filter((r) => r.text.length);
}

/** The text without its markers, as shown in the Layers list. */
export function plainText(text: string) {
  return parseMarkdown(text)
    .map((l) => (l.bullet ? '• ' : '') + l.runs.map((r) => r.text).join(''))
    .join('\n');
}
