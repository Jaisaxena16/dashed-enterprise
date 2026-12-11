// The rules behind the file-attach control (web/src/ui/Attach.tsx): one chip per file, the state each chip moves through,
// the icon and size label it shows, and which upload ids go with a request. Pure functions, so tests/attach-logic.test.ts
// can check them without a browser.
import type { Upload, UploadKind } from '../../../shared/types.ts';

/** The server accepts at most this many upload ids on one request. */
export const MAX_ATTACHMENTS = 20;
export const BUSY_TITLE = 'Waiting for files to finish uploading';

export type ChipStatus = 'uploading' | 'ready' | 'error';
export type ChipOrigin = 'pick' | 'drop' | 'paste' | 'load';

export interface Chip {
  /** Local key. Stays the same when the upload is retried. */
  key: string;
  name: string;
  size: number;
  kind: UploadKind;
  status: ChipStatus;
  /** 0 to 1 while uploading. */
  progress: number;
  /** The upload id once the file is ready. */
  id?: string;
  /** The server's sentence when the upload failed. */
  error?: string;
  origin: ChipOrigin;
}

export type ChipAction =
  | { type: 'add'; chips: Chip[] }
  | { type: 'progress'; key: string; progress: number }
  | { type: 'done'; key: string; upload: Upload }
  | { type: 'fail'; key: string; error: string }
  | { type: 'retry'; key: string }
  | { type: 'remove'; key: string }
  | { type: 'merge'; chips: Chip[] }
  | { type: 'reset'; chips?: Chip[] };

export function chipsReducer(state: Chip[], a: ChipAction): Chip[] {
  switch (a.type) {
    case 'add': {
      const room = Math.max(0, MAX_ATTACHMENTS - state.length);
      return [...state, ...a.chips.slice(0, room)];
    }
    case 'progress':
      return state.map((c) => (c.key === a.key && c.status === 'uploading' ? { ...c, progress: Math.max(c.progress, a.progress) } : c));
    case 'done':
      return state.map((c) =>
        c.key === a.key ? { ...c, status: 'ready', progress: 1, id: a.upload.id, name: a.upload.name, size: a.upload.size, kind: a.upload.kind, error: undefined } : c,
      );
    case 'fail':
      return state.map((c) => (c.key === a.key ? { ...c, status: 'error', error: a.error } : c));
    case 'retry':
      return state.map((c) => (c.key === a.key && c.status === 'error' ? { ...c, status: 'uploading', progress: 0, error: undefined } : c));
    case 'remove':
      return state.filter((c) => c.key !== a.key);
    case 'merge': {
      // Loaded chips go first; anything the person added meanwhile stays, and an id already loaded is not doubled.
      const have = new Set(a.chips.flatMap((c) => (c.id ? [c.id] : [])));
      return [...a.chips, ...state.filter((c) => !(c.id && have.has(c.id)))].slice(0, MAX_ATTACHMENTS);
    }
    case 'reset':
      return a.chips ?? [];
  }
}

/** The upload ids that are ready, in the order they were added. Only these go into a request. */
export function readyIds(chips: readonly Chip[]): string[] {
  return chips.flatMap((c) => (c.status === 'ready' && c.id ? [c.id] : []));
}

/** True while any chip is still sending, so the submit button waits. */
export function isUploading(chips: readonly Chip[]): boolean {
  return chips.some((c) => c.status === 'uploading');
}

/** The request field: the ready ids, or undefined when nothing is attached so the field is left out. */
export function attachmentsField(chips: readonly Chip[]): string[] | undefined {
  const ids = readyIds(chips);
  return ids.length ? ids : undefined;
}

/** True when the ready ids differ from the ones a task started with (order does not matter). */
export function idsChanged(before: readonly string[], after: readonly string[]): boolean {
  if (before.length !== after.length) return true;
  const set = new Set(before);
  return after.some((id) => !set.has(id));
}

/** Ids from a task that have a matching upload, as ready chips. An id with no upload is dropped quietly. */
export function chipsFromIds(ids: readonly string[], uploads: readonly Upload[]): Chip[] {
  const byId = new Map(uploads.map((u) => [u.id, u]));
  return ids.flatMap((id) => {
    const u = byId.get(id);
    return u ? [{ key: u.id, name: u.name, size: u.size, kind: u.kind, status: 'ready' as const, progress: 1, id: u.id, origin: 'load' as const }] : [];
  });
}

export type KindIcon = 'FileText' | 'Image' | 'FileSpreadsheet' | 'FileArchive' | 'FileAudio' | 'FileVideo' | 'File';

const SHEET = /\.(xlsx?|xlsm|csv|tsv|ods|numbers)$/i;

/** Which icon a file gets. Spreadsheets are told apart from other office files by name. */
export function kindIcon(kind: UploadKind, name = ''): KindIcon {
  switch (kind) {
    case 'image':
      return 'Image';
    case 'archive':
      return 'FileArchive';
    case 'audio':
      return 'FileAudio';
    case 'video':
      return 'FileVideo';
    case 'pdf':
    case 'text':
      return 'FileText';
    case 'office':
      return SHEET.test(name) ? 'FileSpreadsheet' : 'FileText';
    default:
      return SHEET.test(name) ? 'FileSpreadsheet' : 'File';
  }
}

/** A guess at the kind from the browser's own MIME type and the name, for the chip shown before the server answers. */
export function guessKind(name: string, type = ''): UploadKind {
  const t = type.toLowerCase();
  const n = name.toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('video/')) return 'video';
  if (t === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (/\.(zip|7z|rar|tar|gz|tgz)$/.test(n)) return 'archive';
  if (/\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/.test(n)) return 'office';
  if (t.startsWith('text/') || /\.(txt|md|json|csv|tsv|log|ya?ml|xml|html?|css|[cm]?[jt]sx?|py|sql)$/.test(n)) return 'text';
  return 'other';
}

/** "820 B", "4.2 KB", "12 MB", "1.3 GB". Counts in 1024s like the server, so a file at the limit reads "500 MB". One decimal under 10, none above. */
export function sizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)} ${units[i]}`;
}

/** The count text on a task card: "1 file" or "3 files". */
export function fileCountLabel(n: number): string {
  return `${n} ${n === 1 ? 'file' : 'files'}`;
}

/** A name for a pasted file that has none, so the chip and the upload both read sensibly. */
export function pastedName(file: { name?: string; type?: string }, n: number): string {
  if (file.name && file.name !== 'image.png') return file.name;
  const ext = (file.type ?? '').split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
  return `pasted-${n}.${ext}`;
}

export type LoadState = 'loading' | 'ready' | 'error';

/**
 * What a task's "Task files" Save sends. Nothing until the upload list has loaded, so a failed or slow load can never
 * replace the task's real files with a shorter list. Also nothing while a file is uploading or when the list is unchanged.
 * The ids are the ready chips: the task's own ids that have an upload, plus what the person added.
 */
export function taskFilesPatch(startIds: readonly string[], load: LoadState, chips: readonly Chip[]): string[] | undefined {
  if (load !== 'ready' || isUploading(chips)) return undefined;
  const ids = readyIds(chips);
  return idsChanged(startIds, ids) ? ids : undefined;
}

/** The server's limit as the web knows it: settings.uploadMaxMb clamped to 1 to 4096, default 500. */
export function uploadLimitMb(value: unknown): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(4096, n) : 500;
}

/** The server's own 413 sentence when a file is over the limit, else undefined. The server stays the authority. */
export function tooLargeMessage(size: number, limitMb: number): string | undefined {
  const max = uploadLimitMb(limitMb) * 1024 * 1024;
  return size > max ? `That file is larger than the ${Math.max(1, Math.round(max / (1024 * 1024)))} MB limit.` : undefined;
}

/**
 * Whether a paste should become attachments. Only when the clipboard holds files and no text/plain: copying cells from
 * Excel or text from Word or Outlook on Windows puts a picture on the clipboard next to the text, and that paste must
 * stay a text paste. text/html is ignored: "Copy image" in a browser puts an <img> tag there with no text/plain, and that picture should attach.
 */
export function pasteAttachesFiles(clip: { files?: ArrayLike<unknown>; text?: string } | null | undefined): boolean {
  if (!clip?.files?.length) return false;
  return !(clip.text ?? '').trim();
}
