// Readable copies of uploaded files, so an agent can read an office file or see what a zip holds without a tool.
// Nothing here executes or unpacks anything: office text comes from the `officeparser` parser (OCR stays off, so it
// never needs the network) and a zip is only listed (entry names and sizes) with `yauzl`, never extracted.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import yauzl from 'yauzl';
import type { UploadKind } from '../shared/types.ts';

const MB = 1024 * 1024;
const TEXT_CAP = 2 * MB;
const PARSE_TIMEOUT_MS = 30_000;
const WORKER_FILE = new URL('./uploads-extract-worker.ts', import.meta.url);
// Tight limits for an untrusted office file: the parse is cut off rather than allowed to balloon.
const DECOMPRESSION_LIMITS = { maxUncompressedBytes: 64 * MB, maxZipEntries: 2000, maxRawContentLength: 4 * MB };
const ZIP_LIST_MAX = 5000;

export const COULD_NOT_NOTE = 'Dashed could not make a text copy of this file, so agents will read the original.';

export interface Readable {
  /** File name (inside the upload's folder) of the readable text copy. */
  readable?: string;
  note?: string;
  /** Set when a copy could not be made, so the caller can log why. */
  error?: unknown;
}

/** KB or MB with one decimal, e.g. "4.2 MB". */
export function sizeLabel(bytes: number): string {
  return bytes >= MB ? `${(bytes / MB).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
}

const kindLabel = (kind: UploadKind) => kind.charAt(0).toUpperCase() + kind.slice(1);

/** Text to store: capped at 2 MB, with a closing line when it was cut. */
export function capText(text: string): string {
  // Cut by length first so a huge string is never copied whole into a Buffer (a char is at least one byte).
  const buf = Buffer.from(text.length > TEXT_CAP + 4 ? text.slice(0, TEXT_CAP + 4) : text, 'utf8');
  if (buf.length <= TEXT_CAP && text.length <= TEXT_CAP) return text;
  const cut = buf.subarray(0, TEXT_CAP).toString('utf8').replace(/\uFFFD+$/, '');
  return `${cut}\nText cut off at 2 MB.\n`;
}

async function writeCopy(dir: string, file: string, text: string): Promise<void> {
  const dest = path.join(dir, file);
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, capText(text), 'utf8');
    await fs.promises.rename(tmp, dest);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true });
    throw err;
  }
}

export interface ExtractOptions {
  /** Hard stop for the office parse, in ms. Tests shrink it. */
  timeoutMs?: number;
  /** The worker script. Tests point it at one that never finishes. */
  workerFile?: URL;
}

/**
 * Parse an office file in a worker thread with a memory ceiling, killed hard at the timeout, so a crafted file can
 * neither stall the server nor use up its memory. Rejects on any failure, kill or limit.
 */
function officeText(filePath: string, opts: ExtractOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(opts.workerFile ?? WORKER_FILE, {
      workerData: { filePath, limits: DECOMPRESSION_LIMITS },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    });
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('The parse took too long and was stopped.'))), opts.timeoutMs ?? PARSE_TIMEOUT_MS);
    worker.on('message', (m: { text?: string; error?: string }) => finish(() => (typeof m.text === 'string' ? resolve(m.text) : reject(new Error(m.error ?? 'parse failed')))));
    worker.on('error', (err) => finish(() => reject(err)));
    worker.on('exit', (code) => finish(() => reject(new Error(`The parser stopped (exit ${code}).`))));
  });
}

/** Entry names and sizes of a zip, read from its directory only. Nothing is decompressed or written. */
function zipEntries(filePath: string): Promise<{ lines: string[]; total: number }> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: true, decodeStrings: false }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('not a zip'));
      const lines: string[] = [];
      let total = 0;
      zip.on('error', reject);
      zip.on('end', () => resolve({ lines, total }));
      zip.on('entry', (entry: yauzl.Entry) => {
        total++;
        if (lines.length < ZIP_LIST_MAX) {
          // decodeStrings is off so odd names are listed rather than refused; control characters are dropped.
          const name = Buffer.from(entry.fileName as unknown as Buffer).toString('utf8').replace(/[\u0000-\u001f\u007f]/g, '');
          lines.push(`${name}  (${sizeLabel(entry.uncompressedSize)})`);
        }
        zip.readEntry();
      });
      zip.readEntry();
    });
  });
}

/**
 * Make the readable copy for one stored upload, next to the file. Never throws: a failure comes back as the plain
 * "could not make a text copy" note plus `error` for the caller to log.
 */
export async function extractReadable(filePath: string, kind: UploadKind, name: string, size?: number, opts: ExtractOptions = {}): Promise<Readable> {
  const dir = path.dirname(filePath);
  const ext = path.extname(name).slice(1).toLowerCase();
  try {
    if (kind === 'image' || kind === 'pdf' || kind === 'text') return {};
    if (kind === 'office') {
      const text = await officeText(filePath, opts);
      const file = `${name}.txt`;
      await writeCopy(dir, file, text);
      return { readable: file };
    }
    if (kind === 'archive' && ext === 'zip') {
      const { lines, total } = await zipEntries(filePath);
      const more = total > lines.length ? [`...and ${total - lines.length} more files.`] : [];
      const file = `${name}.contents.txt`;
      await writeCopy(dir, file, ['Files inside this zip (not unpacked):', ...lines, ...more].join('\n') + '\n');
      return { readable: file };
    }
    const bytes = size ?? (await fs.promises.stat(filePath)).size;
    return { note: `${kindLabel(kind)} file, ${sizeLabel(bytes)}. Agents can see it but may need a tool to work with it.` };
  } catch (error) {
    return { note: COULD_NOT_NOTE, error };
  }
}
