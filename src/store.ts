import { create } from 'zustand';
import { produce, type Draft } from 'immer';
import type { Asset, Layer, Project } from './types';
import { defaultProject } from './defaults';

export type Tab = 'box' | 'layers' | 'scene' | 'lighting' | 'camera' | 'animation';

interface HistoryEntry {
  project: Project;
  selection: string[];
}

export interface UiState {
  tab: Tab;
  snap: boolean;
  showGuides: boolean;
  showDimensions: boolean;
  showLabels: boolean;
  previewMode: 'raster' | 'path';
  showFrame: boolean;
  /** Hides everything outside the output frame in the 3D view. */
  cropOutside: boolean;
  renderOpen: boolean;
  alignTo: 'selection' | 'face' | 'net';
  /** True while the white balance dropper is waiting for a click in the 3D view. */
  dropper: boolean;
  /** The animation step selected in the Animation tab. */
  animStep: string | null;
}

interface State {
  project: Project;
  assets: Record<string, Asset>;
  selection: string[];
  ui: UiState;
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Key of the last coalescable edit; consecutive edits with the same key share one undo step. */
  lastKey: string | null;
  lastTime: number;

  /**
   * Applies a change to the project. `key` coalesces rapid edits (slider drags) into one undo step;
   * `history: false` applies without recording (used during canvas gestures after `checkpoint`).
   */
  edit: (recipe: (p: Draft<Project>) => void, opts?: { key?: string; history?: boolean }) => void;
  checkpoint: () => void;
  undo: () => void;
  redo: () => void;
  setProject: (p: Project, assets?: Record<string, Asset>) => void;
  addAsset: (a: Asset) => void;
  select: (ids: string[]) => void;
  setUi: (patch: Partial<UiState>) => void;
}

const MAX_HISTORY = 200;

export const useStore = create<State>()((set, get) => ({
  project: defaultProject(),
  assets: {},
  selection: [],
  ui: {
    tab: 'layers',
    snap: true,
    showGuides: true,
    showDimensions: true,
    showLabels: true,
    previewMode: 'raster',
    showFrame: true,
    cropOutside: false,
    renderOpen: false,
    alignTo: 'selection',
    dropper: false,
    animStep: null,
  },
  past: [],
  future: [],
  lastKey: null,
  lastTime: 0,

  edit(recipe, opts = {}) {
    const s = get();
    // Recipes only mutate the draft; ignoring any return value stops a stray expression result
    // from being taken as a replacement project (which makes the edit fail).
    const next = produce(s.project, (draft) => {
      recipe(draft);
    });
    if (next === s.project) return;
    const now = performance.now();
    const record = opts.history !== false;
    const coalesce = opts.key != null && opts.key === s.lastKey && now - s.lastTime < 1200;
    if (!record || coalesce) {
      set({ project: next, lastTime: now, future: record ? [] : s.future });
      return;
    }
    set({
      project: next,
      past: [...s.past.slice(-MAX_HISTORY + 1), { project: s.project, selection: s.selection }],
      future: [],
      lastKey: opts.key ?? null,
      lastTime: now,
    });
  },

  checkpoint() {
    const s = get();
    set({
      past: [...s.past.slice(-MAX_HISTORY + 1), { project: s.project, selection: s.selection }],
      future: [],
      lastKey: null,
    });
  },

  undo() {
    const s = get();
    const prev = s.past[s.past.length - 1];
    if (!prev) return;
    set({
      project: prev.project,
      selection: prev.selection.filter((id) => prev.project.layers.some((l) => l.id === id)),
      past: s.past.slice(0, -1),
      future: [{ project: s.project, selection: s.selection }, ...s.future],
      lastKey: null,
    });
  },

  redo() {
    const s = get();
    const next = s.future[0];
    if (!next) return;
    set({
      project: next.project,
      selection: next.selection.filter((id) => next.project.layers.some((l) => l.id === id)),
      past: [...s.past, { project: s.project, selection: s.selection }],
      future: s.future.slice(1),
      lastKey: null,
    });
  },

  setProject(p, assets) {
    set({ project: p, assets: assets ?? get().assets, selection: [], past: [], future: [], lastKey: null });
  },

  addAsset(a) {
    set({ assets: { ...get().assets, [a.id]: a } });
  },

  select(ids) {
    set({ selection: ids });
  },

  setUi(patch) {
    set({ ui: { ...get().ui, ...patch } });
  },
}));

export function selectedLayers(): Layer[] {
  const { project, selection } = useStore.getState();
  return project.layers.filter((l) => selection.includes(l.id));
}

/** Z-order operations. Layers are stored bottom-to-top. */
export type ZOp = 'front' | 'forward' | 'backward' | 'back';

export function reorderLayers(layers: Layer[], ids: string[], op: ZOp): Layer[] {
  const sel = new Set(ids);
  const arr = [...layers];
  if (op === 'front') return [...arr.filter((l) => !sel.has(l.id)), ...arr.filter((l) => sel.has(l.id))];
  if (op === 'back') return [...arr.filter((l) => sel.has(l.id)), ...arr.filter((l) => !sel.has(l.id))];
  if (op === 'forward') {
    for (let i = arr.length - 2; i >= 0; i--) {
      if (sel.has(arr[i].id) && !sel.has(arr[i + 1].id)) [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
    }
  } else {
    for (let i = 1; i < arr.length; i++) {
      if (sel.has(arr[i].id) && !sel.has(arr[i - 1].id)) [arr[i], arr[i - 1]] = [arr[i - 1], arr[i]];
    }
  }
  return arr;
}
