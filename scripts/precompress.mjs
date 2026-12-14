// Pre-compresses the built text assets so the server can send them without compressing on every request.
// Run after `vite build` (the build script does). For each .html .js .css .svg .json and .webmanifest file in dist/ it writes
// name.br (brotli, quality 11) and name.gz (gzip, level 9) beside it, and skips a copy that would not be smaller.
// Nothing here is a dependency: it is node:zlib only. server/http.ts serves these with Content-Encoding and Vary.
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const COMPRESS_EXTS = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);
const MIN_BYTES = 1024;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

/** Writes the .br and .gz copies under `dir`. Returns what it wrote, for the build log and the tests. */
export function precompress(dir) {
  const out = [];
  for (const file of [...walk(dir)]) {
    if (/\.(br|gz)$/.test(file)) {
      // A leftover copy of a file that is gone (or changed type) would be served stale: drop it.
      if (!existsSync(file.replace(/\.(br|gz)$/, ''))) unlinkSync(file);
      continue;
    }
    if (!COMPRESS_EXTS.has(path.extname(file).toLowerCase())) continue;
    const raw = readFileSync(file);
    for (const [ext, pack] of [
      ['.br', () => brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })],
      ['.gz', () => gzipSync(raw, { level: 9 })],
    ]) {
      const target = file + ext;
      if (raw.length < MIN_BYTES) {
        if (existsSync(target)) unlinkSync(target);
        continue;
      }
      const packed = pack();
      if (packed.length >= raw.length) {
        if (existsSync(target)) unlinkSync(target);
        continue;
      }
      writeFileSync(target, packed);
      out.push({ file: path.relative(dir, target), from: raw.length, to: packed.length });
    }
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
  if (!existsSync(dist)) {
    console.error('dist/ is missing: run vite build first.');
    process.exit(1);
  }
  const written = precompress(dist);
  const total = (k) => written.reduce((n, w) => n + w[k], 0);
  console.log(`precompress: ${written.length} files, ${(total('from') / 1024).toFixed(0)} KB raw to ${(total('to') / 1024).toFixed(0)} KB`);
}
