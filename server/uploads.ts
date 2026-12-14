// Uploaded files. Any type is accepted; nothing here is ever executed, and the raw route (server/index.ts) never lets a
// browser run what was uploaded. Layout under `dir` (DATA_DIR/uploads):
//   <id>/<name>      the file as uploaded (the cleaned name)
//   <id>/<readable>  the readable text copy, when one was made
//   <id>.json        the metadata (the Upload record)
// The body is streamed to `.<id>.part` and counted as it arrives, so a file over the cap is cut off and removed at once.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Upload, UploadKind } from '../shared/types.ts';
import type { Logger } from './contracts.ts';
import { HttpError, RAW } from './http.ts';
import { ensureDir } from './paths.ts';
import { extractReadable } from './uploads-extract.ts';

export const UPLOAD_ID = /^up_[0-9a-f]{16}$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const NAME_MAX = 120;
const MB = 1024 * 1024;

const KINDS: Record<UploadKind, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'tif', 'tiff'],
  pdf: ['pdf'],
  office: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf'],
  text: ['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'html', 'htm', 'css', 'js', 'ts', 'tsx', 'py', 'sql', 'log', 'ini', 'toml'],
  archive: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'],
  video: ['mp4', 'mov', 'm4v', 'webm', 'avi', 'mkv'],
  other: [],
};
const KIND_BY_EXT = new Map<string, UploadKind>();
for (const [kind, exts] of Object.entries(KINDS) as [UploadKind, string[]][]) for (const e of exts) KIND_BY_EXT.set(e, kind);

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  svg: 'image/svg+xml', heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff',
  pdf: 'application/pdf',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation', rtf: 'application/rtf',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
  xml: 'application/xml', yaml: 'application/yaml', yml: 'application/yaml', html: 'text/html', htm: 'text/html',
  css: 'text/css', js: 'text/javascript', ts: 'text/typescript', tsx: 'text/typescript', py: 'text/x-python',
  sql: 'application/sql', log: 'text/plain', ini: 'text/plain', toml: 'application/toml',
  zip: 'application/zip', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar', tar: 'application/x-tar',
  gz: 'application/gzip', tgz: 'application/gzip',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', flac: 'audio/flac',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
};

const extOf = (name: string) => path.extname(name).slice(1).toLowerCase();

/** The file kind (for the icon and for what an agent can do with it), from the lowercase extension. */
export function kindOf(name: string): UploadKind {
  return KIND_BY_EXT.get(extOf(name)) ?? 'other';
}

/** The MIME type guessed from the extension; application/octet-stream when unknown. */
export function typeOf(name: string): string {
  return MIME_BY_EXT[extOf(name)] ?? 'application/octet-stream';
}

/**
 * A file name that is safe to store on Windows and to show: the last path segment only (split on / and \), no control
 * characters or <>:"|?*, no trailing dots or spaces, no device names, at most 120 characters with the extension kept.
 * The name arrives already URI-decoded (server/http.ts), so it is not decoded again here.
 */
export function cleanName(original: unknown): string {
  let name = String(original ?? '');
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '');
  name = name.replace(/[. ]+$/, '');
  if (!name) return 'file';
  if (WINDOWS_DEVICE.test(name)) name = `_${name}`;
  if (name.length > NAME_MAX) {
    const ext = path.extname(name);
    const keep = ext && ext.length < NAME_MAX / 2 ? ext : '';
    name = name.slice(0, NAME_MAX - keep.length) + keep;
    name = name.replace(/[. ]+$/, '');
    if (!name) return 'file';
  }
  return name;
}

export interface UploadsDeps {
  dir: string;
  maxBytes: () => number;
  log: Logger;
}

export interface Uploads {
  save(req: IncomingMessage, originalName: string): Promise<Upload>;
  list(): Upload[];
  get(id: string): Upload | undefined;
  /** The stored file's path. Throws 404 for an unknown or malformed id. */
  filePath(id: string): string;
  remove(id: string): Promise<void>;
  /** The readable text copy's path, when one was made. */
  readablePath(id: string): string | undefined;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** rename with a short retry: on Windows a virus scanner or indexer can hold a new file for a moment. */
async function renameRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 7 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw err;
      await sleep(25 * 2 ** attempt);
    }
  }
}

const CUT_OFF = 'The upload was cut off before it finished.';

/** Stream the request body into an open file, counting bytes. Resolves with over:true (and stops storing) past `max`. */
function receive(req: IncomingMessage, fh: fs.promises.FileHandle, max: number): Promise<{ size: number; over: boolean }> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    let writing: Promise<unknown> = Promise.resolve();
    const detach = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
      req.on('error', () => {}); // a late socket error after we stopped listening must not crash the server
    };
    const settle = (fn: () => void) => {
      if (done) return;
      done = true;
      detach();
      fn();
    };
    const onData = (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > max) {
        // Stop storing now. The rest is thrown away so the 413 can still reach the client, and a sender that keeps going is cut off.
        settle(() => {
          req.resume();
          setTimeout(() => req.destroy(), 2000).unref();
          writing.then(() => resolve({ size, over: true }), reject);
        });
        return;
      }
      req.pause();
      writing = writing.then(() => fh.write(chunk)).then(
        () => void (!done && req.resume()),
        (err) => settle(() => reject(err)),
      );
    };
    const onEnd = () => settle(() => void writing.then(() => resolve({ size, over: false }), reject));
    // A browser that closes the connection mid-upload raises "aborted" (or a reset): that is the same as the cut-off below.
    const onError = (err: Error) => settle(() => reject(err.message === 'aborted' || (err as NodeJS.ErrnoException).code === 'ECONNRESET' ? new HttpError(400, CUT_OFF) : err));
    const onClose = () => settle(() => reject(new HttpError(400, CUT_OFF)));
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('close', onClose);
  });
}

/** Raster image types a browser may show inline from the raw route. SVG is deliberately not here. */
const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']);

/** RFC 5987 value for filename*=: encodeURIComponent plus the few characters it leaves alone that are not allowed. */
const encodeRfc5987 = (s: string) => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Send one stored file. Nothing uploaded is served so a browser runs it: only raster images show inline, everything
 * else (SVG and HTML included) downloads as opaque bytes, and the CSP sandbox blocks scripts even if one were opened
 * directly. Returns the RAW sentinel for the router.
 */
export function serveUploadRaw(uploads: Uploads, id: string, res: ServerResponse): symbol {
  const up = uploads.get(id);
  if (!up) throw new HttpError(404, 'No such file.');
  const file = uploads.filePath(up.id);
  let size: number;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) throw new Error('not a file');
    size = st.size;
  } catch {
    throw new HttpError(404, 'No such file.');
  }
  const inline = INLINE_IMAGE_TYPES.has(up.type);
  res.writeHead(200, {
    'Content-Type': inline ? up.type : 'application/octet-stream',
    'Content-Disposition': inline ? 'inline' : `attachment; filename*=UTF-8''${encodeRfc5987(up.name)}`,
    'Content-Length': String(size),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=0',
  });
  const stream = fs.createReadStream(file);
  // pipeline destroys the file stream when the browser closes the connection mid-download, so no handle stays open
  // (an open handle can stop a later remove from deleting the folder on Windows).
  pipeline(stream, res, () => {});
  return RAW;
}

export function createUploads(deps: UploadsDeps): Uploads {
  const { dir, log } = deps;
  ensureDir(dir);
  const items = new Map<string, Upload>();

  // Read the metadata once. A leftover .part file is an upload that never finished, so it is removed.
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    try {
      if (entry.endsWith('.part')) fs.rmSync(full, { force: true });
      else if (entry.endsWith('.json') && UPLOAD_ID.test(entry.slice(0, -5))) {
        const meta = JSON.parse(fs.readFileSync(full, 'utf8')) as Upload;
        if (meta && meta.id === entry.slice(0, -5) && typeof meta.name === 'string') items.set(meta.id, meta);
      }
    } catch (err) {
      log.warn(`Skipped an unreadable upload record (${entry})`, err);
    }
  }

  const sorted = () => [...items.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const folder = (id: string) => path.join(dir, id);
  const noFile = () => new HttpError(404, 'No such file.');

  async function writeMeta(upload: Upload): Promise<void> {
    const file = path.join(dir, `${upload.id}.json`);
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const fh = await fs.promises.open(tmp, 'w');
    try {
      await fh.writeFile(JSON.stringify(upload, null, 2), 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    try {
      await renameRetry(tmp, file);
    } catch (err) {
      await fs.promises.rm(tmp, { force: true });
      throw err;
    }
  }

  return {
    async save(req, originalName) {
      const max = deps.maxBytes();
      const id = `up_${randomBytes(8).toString('hex')}`;
      const name = cleanName(originalName);
      const part = path.join(dir, `.${id}.part`);
      const fh = await fs.promises.open(part, 'w');
      let result: { size: number; over: boolean };
      try {
        result = await receive(req, fh, max);
      } catch (err) {
        await fh.close().catch(() => {});
        await fs.promises.rm(part, { force: true });
        if (err instanceof HttpError && err.message === CUT_OFF) log.info(`An upload was cut off by the browser (${name}), so the unfinished file was removed.`);
        throw err;
      }
      await fh.close();
      if (result.over) {
        await fs.promises.rm(part, { force: true });
        throw new HttpError(413, `That file is larger than the ${Math.max(1, Math.round(max / MB))} MB limit.`);
      }
      const dest = path.join(folder(id), name);
      try {
        ensureDir(folder(id));
        await renameRetry(part, dest);
        const upload: Upload = { id, name, size: result.size, type: typeOf(name), kind: kindOf(name), createdAt: new Date().toISOString() };
        // The readable text copy (or a note) is made after the file is in place and before the metadata is written, so
        // the record already says what was made. A failure here never fails the upload.
        const made = await extractReadable(dest, upload.kind, name, result.size);
        if (made.error) log.warn(`Could not make a text copy of an upload (${name})`, made.error);
        if (made.readable) upload.readable = made.readable;
        if (made.note) upload.note = made.note;
        await writeMeta(upload);
        items.set(id, upload);
        return upload;
      } catch (err) {
        await fs.promises.rm(part, { force: true });
        await fs.promises.rm(folder(id), { recursive: true, force: true });
        throw err;
      }
    },

    list: () => sorted(),

    get: (id) => (UPLOAD_ID.test(String(id)) ? items.get(id) : undefined),

    filePath(id) {
      const up = UPLOAD_ID.test(String(id)) ? items.get(id) : undefined;
      if (!up) throw noFile();
      return path.join(folder(up.id), up.name);
    },

    async remove(id) {
      const up = UPLOAD_ID.test(String(id)) ? items.get(id) : undefined;
      if (!up) throw noFile();
      items.delete(up.id);
      await fs.promises.rm(path.join(dir, `${up.id}.json`), { force: true });
      await fs.promises.rm(folder(up.id), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },

    readablePath(id) {
      const up = UPLOAD_ID.test(String(id)) ? items.get(id) : undefined;
      return up?.readable ? path.join(folder(up.id), up.readable) : undefined;
    },
  };
}
