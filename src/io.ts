import { get, set } from 'idb-keyval';
import { create } from 'zustand';
import type { AnimationSpec, Asset, CameraSpec, Easing, EnvironmentSpec, Project, SurfaceSpec } from './types';
import { useStore } from './store';
import { composePrint } from './compose';
import { pickFile, saveAs, writable, writeHandle, PNG_TYPE, type FileHandle, type FilePickerType } from './lib/files';
import { registerFontAsset } from './editor/draw';
import { blankProject, BUNDLED_HDRIS, BUNDLED_TEXTURES, bundledHdri, defaultProject } from './defaults';
import { FINISHES } from './materials';

const KEY = 'boxart:autosave';

/** Procedural woods from earlier versions, mapped to the nearest scanned wood. */
const LEGACY_WOOD: Record<string, string> = { oak: 'oak_veneer_01', walnut: 'dark_wood', ash: 'wood_table_001' };

export interface Saved {
  project: Project;
  assets: Record<string, Asset>;
}

/** The autosave also remembers which file the project belongs to, so Save keeps writing to it after a reload. */
interface Autosaved extends Saved {
  file?: { name: string; handle: FileHandle | null; dirty: boolean };
}

/**
 * The file the project was last opened from or saved to. `handle` exists only where the browser
 * has the File System Access API; elsewhere `name` is the name of the last download, which Save
 * offers again. `saved` is the project as last written, so the project is unsaved whenever it
 * differs (an undo back to that point counts as saved again).
 */
interface FileState {
  name: string;
  handle: FileHandle | null;
  saved: Project | null;
}

export const useFile = create<FileState>()(() => ({ name: '', handle: null, saved: null }));

export const useDirty = () => useStore((s) => s.project) !== useFile((f) => f.saved);

function setFile(handle: FileHandle | null, name: string, saved: Project | null) {
  useFile.setState({ handle, name, saved });
}

const PROJECT_TYPES: FilePickerType[] = [{ description: 'Box Art project', accept: { 'application/json': ['.json'] } }];

/**
 * Projects from before Poly Haven textures stored a bundled wood by id, as type 'wood'. Glass and
 * metal tabletops are no longer offered; such projects get the default texture instead.
 */
function migrateSurface(s: { type?: string; wood?: string; texture?: SurfaceSpec['texture'] } | undefined, d: SurfaceSpec): SurfaceSpec {
  const wood = s?.wood && BUNDLED_TEXTURES[LEGACY_WOOD[s.wood] ?? s.wood];
  return {
    type: s?.type && s.type !== 'none' ? 'texture' : 'none',
    texture: s?.texture ?? (wood ? { ...wood, resolution: '2k' } : d.texture),
  };
}

/** Projects from before Poly Haven HDRIs chose a bundled studio as mode 'preset', by id. */
function migrateEnvironment(e: (Partial<EnvironmentSpec> & { mode?: string; preset?: string }) | undefined, d: EnvironmentSpec): EnvironmentSpec {
  const { preset, ...rest } = e ?? {};
  const out = { ...d, ...rest } as EnvironmentSpec;
  if (!e?.polyhaven) out.polyhaven = bundledHdri(preset && BUNDLED_HDRIS[preset] ? preset : d.polyhaven.id);
  if ((e?.mode as string) === 'preset') out.mode = 'polyhaven';
  return out;
}

type OldStep = { id: string; type: 'keyframe' | 'pause'; camera?: CameraSpec; duration: number; easing?: Easing };

/** Animations were once a list of keyframes and pauses; each pause becomes the preceding keyframe's hold. */
function migrateAnimation(a: (Partial<AnimationSpec> & { steps?: OldStep[] }) | undefined, d: AnimationSpec): AnimationSpec {
  const { steps, ...rest } = a ?? {};
  const out = { ...d, ...rest } as AnimationSpec;
  if (!a?.keyframes && steps) {
    out.keyframes = [];
    for (const s of steps) {
      const last = out.keyframes[out.keyframes.length - 1];
      if (s.type === 'pause') {
        if (last) last.hold += s.duration;
      } else if (s.camera) out.keyframes.push({ id: s.id, camera: s.camera, duration: s.duration, easing: s.easing ?? 'ease-in-out', hold: 0 });
    }
  }
  return out;
}

/** Fills in fields added after a project was saved. */
function migrate(p: Partial<Project>): Project {
  const d = defaultProject();
  return {
    ...d,
    ...p,
    box: { ...d.box, ...p.box, shine: p.box?.shine ?? FINISHES[p.box?.finish ?? d.box.finish]?.shine ?? d.box.shine },
    environment: migrateEnvironment(p.environment, d.environment),
    backdrop: { ...d.backdrop, ...p.backdrop },
    surface: migrateSurface(p.surface, d.surface),
    background: { ...d.background, ...p.background },
    camera: { ...d.camera, ...p.camera },
    pose: { ...d.pose, ...p.pose },
    look: { ...d.look, ...p.look },
    render: { ...d.render, ...p.render },
    boxTexture: p.boxTexture ?? null,
    animation: migrateAnimation(p.animation as Partial<AnimationSpec> & { steps?: OldStep[] }, d.animation),
    guides: p.guides ?? [],
    layers: p.layers ?? [],
    lights: p.lights ?? d.lights,
    faces: { ...d.faces, ...p.faces },
  } as Project;
}

export async function applySaved(s: Saved) {
  for (const a of Object.values(s.assets)) if (a.kind === 'font') await registerFontAsset(a).catch(() => undefined);
  useStore.getState().setProject(migrate(s.project), s.assets);
}

export async function restoreAutosave() {
  try {
    const s = (await get(KEY)) as Autosaved | undefined;
    if (!s?.project) return;
    await applySaved(s);
    if (s.file) setFile(s.file.handle, s.file.name, s.file.dirty ? null : useStore.getState().project);
  } catch (e) {
    console.warn('Autosave could not be restored', e);
  }
}

/** Saves the project to IndexedDB shortly after each change; only referenced assets are kept. */
export function startAutosave() {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const { project, assets } = useStore.getState();
      const { name, handle, saved } = useFile.getState();
      const data: Autosaved = { project, assets: usedAssets(project, assets), file: { name, handle, dirty: project !== saved } };
      set(KEY, data).catch((e) => console.warn('Autosave failed', e));
    }, 600);
  };
  const stopProject = useStore.subscribe((s, prev) => {
    if (s.project !== prev.project || s.assets !== prev.assets) schedule();
  });
  const stopFile = useFile.subscribe(schedule);
  return () => {
    stopProject();
    stopFile();
  };
}

export function usedAssets(project: Project, assets: Record<string, Asset>) {
  const used = new Set<string>();
  for (const l of project.layers) if (l.type === 'image') used.add(l.asset);
  if (project.environment.hdri) used.add(project.environment.hdri);
  if (project.background.photo) used.add(project.background.photo);
  const out: Record<string, Asset> = {};
  for (const a of Object.values(assets)) if (used.has(a.id) || a.kind === 'font') out[a.id] = a;
  return out;
}

function projectBlob(project: Project, assets: Record<string, Asset>) {
  const data: Saved = { project, assets: usedAssets(project, assets) };
  return new Blob([JSON.stringify(data)], { type: 'application/json' });
}

/**
 * Saves the project to its file. With a file handle, Save writes back to that file without asking;
 * Save As, or a project with no file yet, asks where. Without the File System Access API the
 * project is downloaded, under the name last used unless Save As was chosen.
 * Resolves true once the project is written, false if the person cancelled or the write failed.
 */
export async function saveProject(asNew = false) {
  const { project, assets } = useStore.getState();
  const file = useFile.getState();
  const suggested = file.handle?.name || (!asNew && file.name) || `${slug(project.name)}.boxart.json`;
  try {
    const handle = asNew ? null : file.handle;
    if (handle && (await writable(handle))) {
      try {
        await writeHandle(handle, projectBlob(project, assets));
        setFile(handle, handle.name, project);
        return true;
      } catch (e) {
        // The file has been moved or deleted since; ask where to save instead.
        if ((e as Error)?.name !== 'NotFoundError') throw e;
      }
    }
    const written = await saveAs(() => projectBlob(project, assets), suggested, PROJECT_TYPES);
    if (written === undefined) return false;
    setFile(written, written?.name ?? suggested, project);
    return true;
  } catch (e) {
    window.alert(`The project could not be saved. ${(e as Error).message ?? e}`);
    return false;
  }
}

/** Asks for a project file and opens it. Where the open picker exists, Save then writes back to that file. */
export async function openProject() {
  try {
    const picked = await pickFile(PROJECT_TYPES);
    if (!picked) return false;
    const data = JSON.parse(await picked.file.text()) as Saved;
    if (!data?.project) throw new Error('This file is not a box art project.');
    await applySaved({ project: data.project, assets: data.assets ?? {} });
    setFile(picked.handle, picked.file.name, useStore.getState().project);
    return true;
  } catch (e) {
    window.alert(e instanceof SyntaxError ? 'This file is not a box art project.' : String((e as Error).message ?? e));
    return false;
  }
}

/** Starts a new project: a blank white box, or the coffee box example. */
export function newProject(example = false) {
  useStore.getState().setProject(example ? defaultProject() : blankProject(), {});
  setFile(null, '', useStore.getState().project);
}

/** True if starting another project would lose work that is not in any file. */
export function hasUnsavedWork() {
  const { project } = useStore.getState();
  const { saved } = useFile.getState();
  return project !== saved && project.layers.length > 0;
}

export async function exportPrintFile(dpi = 300) {
  const { project, assets } = useStore.getState();
  try {
    await saveAs(() => canvasBlob(composePrint(project, assets, dpi), 'image/png'), `${slug(project.name)}-print-${dpi}dpi.png`, [PNG_TYPE]);
  } catch (e) {
    window.alert(`The artwork could not be exported. ${(e as Error).message ?? e}`);
  }
}

export function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The image could not be encoded.'))), type, quality),
  );
}

export function slug(s: string) {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'box';
}
