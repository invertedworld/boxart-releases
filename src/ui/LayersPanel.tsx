import { useEffect, useRef, useState } from 'react';
import { plainText } from '../editor/markdown';
import { useStore } from '../store';
import type { FoilId, Layer, LayerFinish } from '../types';
import { FOILS } from '../materials';
import { FACE_NAMES } from '../types';
import { addShape, addText, deleteSelection, duplicateSelection, moveLayerTo, zOrder } from '../actions';
import { addImageFile } from '../editor/controller';
import { getImage } from '../editor/draw';
import { fitTextarea, IconButton } from './controls';
import { Icons } from './icons';

function Thumb({ l }: { l: Layer }) {
  const assets = useStore((s) => s.assets);
  if (l.type === 'image') {
    const img = getImage(assets[l.asset]);
    return <span className="thumb">{img ? <img src={img.src} alt="" /> : Icons.image}</span>;
  }
  if (l.type === 'text')
    return (
      <span className={`thumb text ${isLight(l.color) ? 'light' : ''}`} style={{ color: l.color, fontFamily: `"${l.font}"`, fontWeight: l.weight }}>
        Aa
      </span>
    );
  return (
    <span className="thumb">
      <span className={`shape ${l.type}`} style={{ background: l.fill2 ? `linear-gradient(${l.gradientAngle + 90}deg, ${l.fill}, ${l.fill2})` : l.fill }} />
    </span>
  );
}

export function LayersPanel() {
  const layers = useStore((s) => s.project.layers);
  const selection = useStore((s) => s.selection);
  const select = useStore((s) => s.select);
  const edit = useStore((s) => s.edit);
  const fileInput = useRef<HTMLInputElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    cancelled.current = false;
  }, [renaming]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const lastClicked = useRef<string | null>(null);

  // Display top-most first
  const ordered = [...layers].reverse();

  useEffect(() => {
    if (selection.length === 1) document.getElementById(`layer-${selection[0]}`)?.scrollIntoView({ block: 'nearest' });
  }, [selection]);

  const onClick = (e: React.MouseEvent, id: string) => {
    if (e.metaKey || e.ctrlKey) {
      select(selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id]);
    } else if (e.shiftKey && lastClicked.current) {
      const a = ordered.findIndex((l) => l.id === lastClicked.current);
      const b = ordered.findIndex((l) => l.id === id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      select(ordered.slice(lo, hi + 1).map((l) => l.id));
      return;
    } else select([id]);
    lastClicked.current = id;
  };

  /* ----- image files dropped on the list ----- */
  const [fileOver, setFileOver] = useState(false);
  const hasFiles = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  /**
   * Adds dropped image files at a place in the list (display order, top first), on the face of the
   * layer they were dropped beside, or the front face. Several files keep their order.
   */
  const dropFiles = async (e: React.DragEvent, at: number, beside?: Layer) => {
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    setFileOver(false);
    setDropIndex(null);
    for (const [k, f] of files.entries()) {
      const id = await addImageFile(f, beside?.x, beside?.y);
      const count = useStore.getState().project.layers.length;
      moveLayerTo(id, count - 1 - (at + k));
    }
  };

  const patch = (id: string, fn: (l: Layer) => void) =>
    edit((p) => {
      const l = p.layers.find((x) => x.id === id);
      if (l) fn(l as Layer);
    });

  return (
    <div className="layers-panel">
      <div className="add-row">
        <button className="btn" onClick={addText} title="Add text">
          {Icons.text} Text
        </button>
        <button className="btn" onClick={() => fileInput.current?.click()} title="Add an image (or drop files on the net)">
          {Icons.image} Image
        </button>
        <button className="btn" onClick={() => addShape('rect')} title="Add a rectangle">
          {Icons.rect}
        </button>
        <button className="btn" onClick={() => addShape('ellipse')} title="Add an ellipse">
          {Icons.ellipse}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={async (e) => {
            for (const f of [...(e.target.files ?? [])]) await addImageFile(f);
            e.target.value = '';
          }}
        />
      </div>

      <div
        className={`layer-list ${fileOver ? 'file-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (hasFiles(e)) {
            e.dataTransfer.dropEffect = 'copy';
            setFileOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setFileOver(false);
            if (!dragId) setDropIndex(null);
          }
        }}
        onDrop={(e) => {
          // Files dropped on the empty part of the list go on top.
          if (!hasFiles(e)) return;
          e.preventDefault();
          dropFiles(e, 0);
        }}
      >
        {ordered.length === 0 && <p className="empty">No layers yet. Add text, shapes or images, or drop image files here or on the net.</p>}
        {ordered.map((l, i) => (
          <div
            key={l.id}
            id={`layer-${l.id}`}
            className={`layer-item ${selection.includes(l.id) ? 'selected' : ''} ${!l.visible ? 'hidden' : ''} ${dragId === l.id ? 'dragging' : ''} ${dropIndex === i ? 'drop-before' : ''} ${dropIndex === i + 1 && i === ordered.length - 1 ? 'drop-after' : ''}`}
            draggable={renaming !== l.id}
            onDragStart={(e) => {
              setDragId(l.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setDropIndex(e.clientY < r.top + r.height / 2 ? i : i + 1);
            }}
            onDragEnd={() => {
              setDragId(null);
              setDropIndex(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (hasFiles(e)) {
                e.stopPropagation();
                dropFiles(e, dropIndex ?? i, l);
                return;
              }
              if (dragId && dropIndex != null) {
                // dropIndex counts in display order (top first); convert to bottom-to-top storage index
                moveLayerTo(dragId, ordered.length - dropIndex);
              }
              setDragId(null);
              setDropIndex(null);
            }}
            onClick={(e) => onClick(e, l.id)}
            onDoubleClick={() => setRenaming(l.id)}
          >
            <span className="grip">{Icons.grip}</span>
            <Thumb l={l} />
            {renaming === l.id && l.type === 'text' ? (
              // A text layer is listed by its text, so it is the text that is edited here, not a
              // hidden layer name. Enter commits; Shift+Enter starts a new line.
              <textarea
                className="rename rename-text"
                autoFocus
                defaultValue={l.text}
                rows={1}
                ref={fitTextarea}
                onFocus={(e) => e.target.select()}
                onInput={(e) => fitTextarea(e.currentTarget)}
                onBlur={(e) => {
                  const v = e.target.value;
                  if (!cancelled.current && v.trim() && v !== l.text) patch(l.id, (x) => x.type === 'text' && (x.text = v));
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    (e.target as HTMLTextAreaElement).blur();
                  }
                  if (e.key === 'Escape') {
                    cancelled.current = true;
                    setRenaming(null);
                  }
                }}
              />
            ) : renaming === l.id ? (
              <input
                className="rename"
                autoFocus
                defaultValue={l.name}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== l.name) patch(l.id, (x) => (x.name = v));
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <span className="layer-name">
                {l.type === 'text' ? plainText(l.text).split('\n')[0] || l.name : l.name}
                <small>
                  {[l.clip && `Cropped to ${FACE_NAMES[l.clip].toLowerCase()}`, l.relief !== 'none' && (l.relief === 'emboss' ? 'Embossed' : 'Debossed')]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
            )}
            <select
              className={`finish-select ${l.finish}`}
              title="Print finish: ink takes the box's coating; spot gloss and spot matte change the coating over this layer"
              value={l.finish === 'foil' ? `foil:${l.foil}` : l.finish}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const [finish, foil] = e.target.value.split(':') as [LayerFinish, FoilId | undefined];
                patch(l.id, (x) => {
                  x.finish = finish;
                  if (foil) x.foil = foil;
                });
              }}
            >
              <option value="ink">Ink</option>
              <option value="gloss">Gloss</option>
              <option value="matte">Matte</option>
              {/* Foil is stamped in a single colour, so pictures do not offer it. */}
              {l.type !== 'image' && <option value="foil:gold">Gold foil</option>}
              {l.type !== 'image' && <option value="foil:silver">Silver foil</option>}
              {/* Other foils are chosen in the inspector; list the one in use so the menu can show it. */}
              {l.finish === 'foil' && (l.type === 'image' || (l.foil !== 'gold' && l.foil !== 'silver')) && <option value={`foil:${l.foil}`}>{FOILS[l.foil].name} foil</option>}
            </select>
            <button
              className="mini"
              title={l.locked ? 'Unlock' : 'Lock'}
              onClick={(e) => {
                e.stopPropagation();
                patch(l.id, (x) => (x.locked = !x.locked));
              }}
            >
              {l.locked ? Icons.lock : Icons.unlock}
            </button>
            <button
              className="mini"
              title={l.visible ? 'Hide' : 'Show'}
              onClick={(e) => {
                e.stopPropagation();
                patch(l.id, (x) => (x.visible = !x.visible));
              }}
            >
              {l.visible ? Icons.eye : Icons.eyeOff}
            </button>
          </div>
        ))}
      </div>

      <div className="layer-actions">
        <IconButton icon={Icons.toFront} title="Bring to front (Shift+Cmd+])" onClick={() => zOrder('front')} disabled={!selection.length} />
        <IconButton icon={Icons.forward} title="Bring forward (Cmd+])" onClick={() => zOrder('forward')} disabled={!selection.length} />
        <IconButton icon={Icons.backward} title="Send backward (Cmd+[)" onClick={() => zOrder('backward')} disabled={!selection.length} />
        <IconButton icon={Icons.toBack} title="Send to back (Shift+Cmd+[)" onClick={() => zOrder('back')} disabled={!selection.length} />
        <div className="spacer" />
        <IconButton icon={Icons.duplicate} title="Duplicate (Cmd+D)" onClick={duplicateSelection} disabled={!selection.length} />
        <IconButton icon={Icons.trash} title="Delete (Backspace)" onClick={deleteSelection} disabled={!selection.length} />
      </div>
    </div>
  );
}

function isLight(hex: string) {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 200;
}
