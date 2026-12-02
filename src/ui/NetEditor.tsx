import { useEffect, useRef, useState } from 'react';
import { EditorController } from '../editor/controller';
import { useStore } from '../store';
import { netLayout, spanFor } from '../net';
import { alignSelection, distributeSelection } from '../actions';
import { IconButton } from './controls';
import { Icons } from './icons';

export let editorController: EditorController | null = null;

export function NetEditor() {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1);
  const ui = useStore((s) => s.ui);
  const setUi = useStore((s) => s.setUi);
  const count = useStore((s) => s.selection.length);
  const [editing, setEditing] = useState<{ id: string; x: number; y: number } | null>(null);

  useEffect(() => {
    const open = (e: Event) => setEditing((e as CustomEvent).detail);
    window.addEventListener('boxart:edit-guide', open);
    return () => window.removeEventListener('boxart:edit-guide', open);
  }, []);

  useEffect(() => {
    const c = new EditorController(canvas.current!);
    editorController = c;
    c.onViewChange = () => setZoom(c.zoom);
    const ro = new ResizeObserver(([e]) => c.resize(e.contentRect.width, e.contentRect.height));
    ro.observe(wrap.current!);
    return () => {
      ro.disconnect();
      c.dispose();
      editorController = null;
    };
  }, []);

  // Zoom is shown as a percentage of real size on a 96 dpi screen.
  const pct = Math.round((zoom / (96 / 25.4)) * 100);

  return (
    <div className="net-editor">
      <div className="toolbar">
        <div className="tool-group" aria-label="Align">
          <IconButton icon={Icons.alignLeft} title="Align left edges" onClick={() => alignSelection('left')} disabled={!count} />
          <IconButton icon={Icons.alignHCenter} title="Align horizontal centres" onClick={() => alignSelection('hcenter')} disabled={!count} />
          <IconButton icon={Icons.alignRight} title="Align right edges" onClick={() => alignSelection('right')} disabled={!count} />
          <IconButton icon={Icons.alignTop} title="Align top edges" onClick={() => alignSelection('top')} disabled={!count} />
          <IconButton icon={Icons.alignVCenter} title="Align vertical centres" onClick={() => alignSelection('vcenter')} disabled={!count} />
          <IconButton icon={Icons.alignBottom} title="Align bottom edges" onClick={() => alignSelection('bottom')} disabled={!count} />
        </div>
        <div className="tool-group" aria-label="Distribute">
          <IconButton icon={Icons.distHCenters} title="Distribute horizontal centres" onClick={() => distributeSelection('hcenters')} disabled={count < (ui.alignTo === 'selection' ? 3 : 2)} />
          <IconButton icon={Icons.distH} title="Distribute horizontal spacing" onClick={() => distributeSelection('hspace')} disabled={count < (ui.alignTo === 'selection' ? 3 : 2)} />
          <IconButton icon={Icons.distVCenters} title="Distribute vertical centres" onClick={() => distributeSelection('vcenters')} disabled={count < (ui.alignTo === 'selection' ? 3 : 2)} />
          <IconButton icon={Icons.distV} title="Distribute vertical spacing" onClick={() => distributeSelection('vspace')} disabled={count < (ui.alignTo === 'selection' ? 3 : 2)} />
        </div>
        <select className="select compact" value={ui.alignTo} onChange={(e) => setUi({ alignTo: e.target.value as typeof ui.alignTo })} title="What the alignment and distribution tools refer to">
          <option value="selection">Align to selection</option>
          <option value="face">Align to face</option>
          <option value="net">Align to net</option>
        </select>
        <div className="spacer" />
        <div className="tool-group">
          <IconButton icon={Icons.magnet} title="Snapping (hold Cmd to invert while dragging)" active={ui.snap} onClick={() => setUi({ snap: !ui.snap })} />
          <IconButton icon={Icons.guides} title="Show guides (drag from a ruler to add one; double-click a guide to type its position)" active={ui.showGuides} onClick={() => setUi({ showGuides: !ui.showGuides })} />
          <IconButton icon={Icons.dimensions} title="Show dimensions" active={ui.showDimensions} onClick={() => setUi({ showDimensions: !ui.showDimensions })} />
          <IconButton icon={Icons.label} title="Show face names" active={ui.showLabels} onClick={() => setUi({ showLabels: !ui.showLabels })} />
        </div>
        <div className="tool-group">
          <IconButton icon={Icons.zoomOut} title="Zoom out" onClick={() => editorController?.zoomBy(1 / 1.25)} />
          <span className="zoom-readout">{pct}%</span>
          <IconButton icon={Icons.zoomIn} title="Zoom in" onClick={() => editorController?.zoomBy(1.25)} />
          <IconButton icon={Icons.fit} title="Fit net to view (Cmd+0)" onClick={() => editorController?.fit()} />
        </div>
      </div>
      <div className="editor-canvas" ref={wrap}>
        <canvas ref={canvas} />
        {editing && <GuideEditor {...editing} onClose={() => setEditing(null)} />}
      </div>
    </div>
  );
}

/**
 * A small box at a guide for typing its exact position, measured from the top-left corner of the
 * face it is on, as the rulers are. Enter applies, Escape closes; Remove deletes the guide.
 */
function GuideEditor({ id, x, y, onClose }: { id: string; x: number; y: number; onClose: () => void }) {
  const guide = useStore((s) => s.project.guides.find((g) => g.id === id));
  const box = useStore((s) => s.project.box);
  const edit = useStore((s) => s.edit);
  const span = guide ? spanFor(netLayout(box), guide.axis, guide.pos) : { start: 0, end: 0 };
  const length = span.end - span.start;
  const fmt = (v: number) => String(+v.toFixed(2));
  // The distance from either end of the face; typing in one updates the other.
  const [near, setNear] = useState(guide ? fmt(guide.pos - span.start) : '');
  const [far, setFar] = useState(guide ? fmt(span.end - guide.pos) : '');
  if (!guide) return null;

  const parse = (t: string) => Number(t.replace(',', '.'));
  const typeNear = (t: string) => {
    setNear(t);
    const v = parse(t);
    if (t.trim() && Number.isFinite(v)) setFar(fmt(length - v));
  };
  const typeFar = (t: string) => {
    setFar(t);
    const v = parse(t);
    if (t.trim() && Number.isFinite(v)) setNear(fmt(length - v));
  };
  const apply = () => {
    const v = parse(near);
    if (Number.isFinite(v)) edit((p) => void p.guides.forEach((g) => g.id === id && (g.pos = span.start + v)));
    onClose();
  };
  const remove = () => {
    edit((p) => void (p.guides = p.guides.filter((g) => g.id !== id)));
    onClose();
  };
  const keys = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter') apply();
    if (e.key === 'Escape') onClose();
  };
  const vertical = guide.axis === 'x';
  return (
    <div className="guide-editor" style={{ left: x + 10, top: y + 10 }} onMouseDown={(e) => e.stopPropagation()}>
      <div className="guide-fields">
        <label>
          {vertical ? 'From left edge' : 'From top edge'}
          <span className="num">
            <input autoFocus value={near} onFocus={(e) => e.currentTarget.select()} onChange={(e) => typeNear(e.target.value)} onKeyDown={keys} />
            <span className="unit">mm</span>
          </span>
        </label>
        <label>
          {vertical ? 'From right edge' : 'From bottom edge'}
          <span className="num">
            <input value={far} onFocus={(e) => e.currentTarget.select()} onChange={(e) => typeFar(e.target.value)} onKeyDown={keys} />
            <span className="unit">mm</span>
          </span>
        </label>
      </div>
      <p className="hint">
        The face is {fmt(length)} mm {vertical ? 'wide' : 'high'}.
      </p>
      <div className="button-row">
        <button className="btn small primary" onClick={apply}>
          Apply
        </button>
        <button className="btn small" onClick={remove}>
          Remove guide
        </button>
        <button className="btn small" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
