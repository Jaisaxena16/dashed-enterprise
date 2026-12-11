// Files attached to runs, tasks and follow-ups: the checks on upload ids, the name rules for the run's inputs folder
// and the block of text that tells the agent where its files are. The copying itself lives in the runner.
import path from 'node:path';
import type { RunAttachment, UploadKind } from '../shared/types.ts';
import { HttpError } from './http.ts';
import { UPLOAD_ID } from './uploads.ts';

export const MAX_ATTACHMENTS = 20;
export const INPUTS_DIR = 'inputs';
export const UNKNOWN_ATTACHMENT = 'One of the attached files is no longer in Dashed. Attach it again.';

const KIND_LABEL: Record<UploadKind, string> = {
  image: 'Image',
  pdf: 'PDF',
  office: 'Office document',
  text: 'Text file',
  archive: 'Archive',
  audio: 'Audio',
  video: 'Video',
  other: 'File',
};
export const kindLabel = (kind: UploadKind): string => KIND_LABEL[kind] ?? 'File';

/** "812 B", "4.2 KB", "4.2 MB". */
export function formatSize(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/**
 * Upload ids from a request body. undefined stays undefined (the caller did not mention attachments). Anything else must
 * be a list of at most 20 ids that `has` knows; a list with the same id twice counts it once.
 */
export function cleanAttachmentIds(raw: unknown, has: (id: string) => boolean): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new HttpError(400, 'The attached files must be a list.');
  const ids = [...new Set(raw)];
  if (ids.length > MAX_ATTACHMENTS) throw new HttpError(400, `You can attach at most ${MAX_ATTACHMENTS} files.`);
  for (const id of ids) {
    if (typeof id !== 'string' || !UPLOAD_ID.test(id) || !has(id)) throw new HttpError(400, UNKNOWN_ATTACHMENT);
  }
  return ids as string[];
}

/** `name (2).ext` style de-duplication: the first name `taken` does not report as in use. */
export function uniqueName(name: string, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

/** The block appended to the prompt (after a blank line). Empty when nothing was attached. */
export function attachmentBlock(inputsDir: string, items: RunAttachment[]): string {
  if (!items.length) return '';
  const lines = items.map((a) => {
    const file = a.path.replace(/^inputs\//, '');
    const copy = a.readablePath ? `; text copy: ${a.readablePath}` : '';
    return `- ${file} (${kindLabel(a.kind)}, ${formatSize(a.size)}): ${a.path}${copy}`;
  });
  return `\n\nFiles attached to this request, in the inputs folder of your output folder (${inputsDir}):\n${lines.join('\n')}`;
}
