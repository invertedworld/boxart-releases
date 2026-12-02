import { useEffect, useRef, useState } from 'react';
import { useStore } from './store';
import { NetEditor, editorController } from './ui/NetEditor';
import { Viewport3D } from './ui/Viewport3D';
import { Sidebar } from './ui/Sidebar';
import { Inspector } from './ui/Inspector';
import { RenderDialog } from './ui/RenderDialog';
import { Icons } from './ui/icons';
import { IconButton } from './ui/controls';
import {
  copySelection,
  cutSelection,
  deleteSelection,
  duplicateSelection,
  nudge,
  paste,
  selectAll,
  zOrder,
} from './actions';
import { exportPrintFile, hasUnsavedWork, newProject, openProject, restoreAutosave, saveProject, startAutosave, useDirty, useFile } from './io';
import { canPickFiles } from './lib/files';

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const s = useStore.getState();
      if (s.ui.renderOpen) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        s.redo();
      } else if (mod && k === 'd') {
        e.preventDefault();
        duplicateSelection();
      } else if (mod && k === 'c') {
        copySelection();
      } else if (mod && k === 'x') {
        cutSelection();
      } else if (mod && k === 'v') {
        e.preventDefault();
        paste();
      } else if (mod && k === 'a') {
        e.preventDefault();
        selectAll();
      } else if (mod && k === 's') {
        e.preventDefault();
        saveProject(e.shiftKey && canPickFiles);
      } else if (mod && k === 'o') {
        e.preventDefault();
        if (confirmNew()) openProject();
      } else if (mod && k === '0') {
        e.preventDefault();
        editorController?.fit();
      } else if (mod && (k === '=' || k === '+')) {
        e.preventDefault();
        editorController?.zoomBy(1.25);
      } else if (mod && k === '-') {
        e.preventDefault();
        editorController?.zoomBy(0.8);
      } else if (mod && e.code === 'BracketRight') {
        e.preventDefault();
        zOrder(e.shiftKey ? 'front' : 'forward');
      } else if (mod && e.code === 'BracketLeft') {
        e.preventDefault();
        zOrder(e.shiftKey ? 'back' : 'backward');
      } else if (mod && k === ';') {
        e.preventDefault();
        s.setUi({ showGuides: !s.ui.showGuides });
      } else if (k === 'backspace' || k === 'delete') {
        e.preventDefault();
        deleteSelection();
      } else if (k === 'escape') {
        s.select([]);
      } else if (k.startsWith('arrow')) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 0.5;
        nudge(k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0, k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function TopBar() {
  const name = useStore((s) => s.project.name);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const setUi = useStore((s) => s.setUi);
  const fileName = useFile((f) => f.name);
  const dirty = useDirty();
  const [menu, setMenu] = useState(false);

  return (
    <header className="topbar">
      <div className="brand">
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
          <path d="M10 1.5l7.5 4.2v8.6L10 18.5l-7.5-4.2V5.7z" fill="#3b7be0" />
          <path d="M10 1.5l7.5 4.2L10 10 2.5 5.7z" fill="#7aa7ee" />
          <path d="M10 10v8.5l7.5-4.2V5.7z" fill="#2a5fb8" />
        </svg>
        <span>Box Art Studio</span>
        <span className="project-name">{name}</span>
        {fileName && (
          <span className={`file-name${dirty ? ' dirty' : ''}`} title={dirty ? `${fileName} (unsaved changes)` : fileName}>
            {fileName}
          </span>
        )}
      </div>
      <div className="menu-wrap">
        <button className="btn" onClick={() => setMenu(!menu)}>
          File
        </button>
        {menu && (
          <div className="menu" onMouseLeave={() => setMenu(false)}>
            <button
              onClick={() => {
                setMenu(false);
                if (confirmNew()) newProject();
              }}
            >
              New
            </button>
            <button
              onClick={() => {
                setMenu(false);
                if (confirmNew()) newProject(true);
              }}
            >
              New from example
            </button>
            <button
              onClick={() => {
                setMenu(false);
                if (confirmNew()) openProject();
              }}
            >
              Open project… <kbd>Cmd O</kbd>
            </button>
            {canPickFiles ? (
              <>
                <button
                  onClick={() => {
                    setMenu(false);
                    saveProject();
                  }}
                >
                  Save project <kbd>Cmd S</kbd>
                </button>
                <button
                  onClick={() => {
                    setMenu(false);
                    saveProject(true);
                  }}
                >
                  Save project as… <kbd>Shift Cmd S</kbd>
                </button>
              </>
            ) : (
              // Without the File System Access API (Safari, Firefox) a save is a download, and every
              // download is already a new file, so there is no separate Save As.
              <button
                title="This browser cannot write to a chosen file, so the project is saved to the downloads folder."
                onClick={() => {
                  setMenu(false);
                  saveProject();
                }}
              >
                Download project <kbd>Cmd S</kbd>
              </button>
            )}
            <hr />
            <button
              onClick={() => {
                setMenu(false);
                exportPrintFile(300);
              }}
            >
              Export print artwork (300 dpi PNG)
            </button>
          </div>
        )}
      </div>
      <div className="tool-group">
        <IconButton icon={Icons.undo} title="Undo (Cmd+Z)" onClick={undo} disabled={!canUndo} />
        <IconButton icon={Icons.redo} title="Redo (Shift+Cmd+Z)" onClick={redo} disabled={!canRedo} />
      </div>
      <div className="spacer" />
      {/* The user guide is a static page in public/help/, served beside the app. */}
      <a className="btn" href="help/index.html" target="_blank" rel="noopener">
        {Icons.help} Help
      </a>
      <button className="btn primary" onClick={() => setUi({ renderOpen: true })}>
        {Icons.render} Render
      </button>
    </header>
  );
}

function confirmNew() {
  if (!hasUnsavedWork()) return true;
  return window.confirm('The current project has unsaved changes, which will be lost. Continue?');
}

function Splitter({ onDrag }: { onDrag: (dx: number) => void }) {
  return (
    <div
      className="splitter"
      onPointerDown={(e) => {
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        let last = e.clientX;
        const move = (ev: PointerEvent) => {
          onDrag(ev.clientX - last);
          last = ev.clientX;
        };
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
      }}
    />
  );
}

export function App() {
  const [ready, setReady] = useState(false);
  const [split, setSplit] = useState(() => {
    const v = Number(localStorageGet('boxart:split'));
    return v > 0.15 && v < 0.85 ? v : 0.52;
  });
  const centre = useRef<HTMLDivElement>(null);
  useShortcuts();

  useEffect(() => {
    let stop: (() => void) | undefined;
    // Under automation the project comes from the MCP server, so the autosave is left alone.
    if (new URLSearchParams(location.search).has('automation')) setReady(true);
    else
      restoreAutosave().finally(() => {
        setReady(true);
        stop = startAutosave();
      });
    return () => stop?.();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('boxart:split', String(split));
    } catch {
      /* storage unavailable */
    }
  }, [split]);

  if (!ready) return <div className="loading">Loading…</div>;

  return (
    <div className="app">
      <TopBar />
      <div className="main">
        <Sidebar />
        <div className="centre" ref={centre}>
          <div className="pane" style={{ flexBasis: `${split * 100}%` }}>
            <NetEditor />
          </div>
          <Splitter
            onDrag={(dx) => {
              const w = centre.current?.clientWidth ?? 1;
              setSplit((s) => Math.min(0.8, Math.max(0.2, s + dx / w)));
            }}
          />
          <div className="pane" style={{ flexBasis: `${(1 - split) * 100}%` }}>
            <Viewport3D />
          </div>
        </div>
        <Inspector />
      </div>
      <RenderDialog />
    </div>
  );
}

function localStorageGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
