/**
 * File System Access API helpers, with a download/file-input fallback for browsers that lack
 * the pickers (Safari and Firefox). The API is not in TypeScript's DOM library yet, so the few
 * members used here are declared locally.
 */
import { downloadBlob } from './util';

export interface FilePickerType {
  description: string;
  accept: Record<string, string[]>;
}

export interface FileHandle {
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: Blob | string): Promise<void>; close(): Promise<void> }>;
  queryPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
}

interface PickerWindow {
  showSaveFilePicker?(o: { suggestedName?: string; types?: FilePickerType[] }): Promise<FileHandle>;
  showOpenFilePicker?(o: { types?: FilePickerType[]; multiple?: boolean }): Promise<FileHandle[]>;
}

const w = window as unknown as PickerWindow;

/** True where files can be written in place; elsewhere saving downloads a copy. */
export const canPickFiles = typeof w.showSaveFilePicker === 'function' && typeof w.showOpenFilePicker === 'function';

export const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError';

/** Whether the handle may still be written. Chrome drops the grant on reload and asks again once. */
export async function writable(handle: FileHandle) {
  if (!handle.queryPermission) return true;
  if ((await handle.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
  return (await handle.requestPermission?.({ mode: 'readwrite' })) === 'granted';
}

export async function writeHandle(handle: FileHandle, data: Blob | string) {
  const out = await handle.createWritable();
  await out.write(data);
  await out.close();
}

/**
 * Saves through the save picker where there is one, otherwise as a download. The picker is shown
 * before `make` runs, since it needs the click that started the save and a slow encode would use
 * that up. Resolves with the handle written (null for a download), or undefined if cancelled.
 */
export async function saveAs(make: () => Blob | Promise<Blob>, suggestedName: string, types: FilePickerType[]) {
  if (!canPickFiles) {
    downloadBlob(await make(), suggestedName);
    return null;
  }
  let handle: FileHandle;
  try {
    handle = await w.showSaveFilePicker!({ suggestedName, types });
  } catch (e) {
    if (isAbort(e)) return undefined;
    throw e;
  }
  await writeHandle(handle, await make());
  return handle;
}

/**
 * Asks for one file. Resolves with the file and, where the open picker exists, its handle;
 * undefined if the person cancelled.
 */
export async function pickFile(types: FilePickerType[]): Promise<{ file: File; handle: FileHandle | null } | undefined> {
  if (canPickFiles) {
    try {
      const [handle] = await w.showOpenFilePicker!({ types });
      return { file: await handle.getFile(), handle };
    } catch (e) {
      if (isAbort(e)) return undefined;
      throw e;
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = types.flatMap((t) => [...Object.keys(t.accept), ...Object.values(t.accept).flat()]).join(',');
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      resolve(file ? { file, handle: null } : undefined);
    });
    input.addEventListener('cancel', () => resolve(undefined));
    input.click();
  });
}

export const PNG_TYPE: FilePickerType = { description: 'PNG image', accept: { 'image/png': ['.png'] } };
export const JPEG_TYPE: FilePickerType = { description: 'JPEG image', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } };
