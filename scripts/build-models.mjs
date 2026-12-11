// Builds the floor's worker figure (web/public/models/worker.glb) from Quaternius's CC0 "Universal Animation
// Library [Standard]" mannequin, keeping only the clips the floor plays.
//
// Usage:
//   node scripts/build-models.mjs "<path to UAL1_Standard.glb>" [--out web/public/models/worker.glb]
//
// Use the non-root-motion file (UAL1_Standard.glb, not UAL1_Standard_RM.glb): the floor moves the figures itself.
// Steps: drop every animation the floor does not use (a JSON edit of the GLB, no geometry touched), then run
// gltf-transform (through npx) to resample the clips, prune what the dropped clips leave behind (and the unused
// second UV set), dedup and quantize the vertex data. No meshopt or Draco: Dashed's Content-Security-Policy has no
// 'wasm-unsafe-eval', so the page could not run their WebAssembly decoders, while KHR_mesh_quantization needs none.
// Writes LICENSE.txt next to the model crediting Quaternius (CC0 1.0).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The clips the floor plays (web/src/floor/figureAnim.ts maps figure states onto these). */
export const KEEP_CLIPS = [
  'Idle_Loop',
  'Idle_Talking_Loop',
  'Walk_Loop',
  'Walk_Formal_Loop',
  'Sitting_Enter',
  'Sitting_Idle_Loop',
  'Sitting_Talking_Loop',
  'Sitting_Exit',
  'Interact',
  'PickUp_Table',
];

const GLTF_TRANSFORM = '@gltf-transform/cli@4.5.1';
const here = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const out = path.resolve(outIdx >= 0 ? args.splice(outIdx, 2)[1] : path.join(here, '..', 'web', 'public', 'models', 'worker.glb'));
const src = args[0];
if (!src || !fs.existsSync(src)) {
  console.error('Give the path to UAL1_Standard.glb (Universal Animation Library [Standard], the non-root-motion file).');
  process.exit(1);
}

// ---------------------------------------------------------------- GLB in and out

function readGlb(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file} is not a binary glTF (GLB) file.`);
  let off = 12;
  let json = null;
  let bin = null;
  while (off < buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(body.toString('utf8'));
    else if (type === 0x004e4942) bin = body;
    off += 8 + len;
  }
  if (!json) throw new Error('The GLB has no JSON chunk.');
  return { json, bin };
}

function pad(b, fill) {
  const extra = (4 - (b.length % 4)) % 4;
  return extra ? Buffer.concat([b, Buffer.alloc(extra, fill)]) : b;
}

function writeGlb(file, json, bin) {
  const j = pad(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const chunks = [Buffer.alloc(8), j];
  chunks[0].writeUInt32LE(j.length, 0);
  chunks[0].writeUInt32LE(0x4e4f534a, 4);
  if (bin) {
    const b = pad(bin, 0);
    const h = Buffer.alloc(8);
    h.writeUInt32LE(b.length, 0);
    h.writeUInt32LE(0x004e4942, 4);
    chunks.push(h, b);
  }
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + body.length, 8);
  fs.writeFileSync(file, Buffer.concat([head, body]));
}

// ---------------------------------------------------------------- 1. keep only the floor's clips

const { json, bin } = readGlb(src);
const all = (json.animations ?? []).map((a) => a.name);
const missing = KEEP_CLIPS.filter((n) => !all.includes(n));
if (missing.length) {
  console.error(`These clips are missing from the source: ${missing.join(', ')}. Is this the Universal Animation Library [Standard] file?`);
  process.exit(1);
}
json.animations = json.animations.filter((a) => KEEP_CLIPS.includes(a.name));
// Name the model plainly; the materials are replaced in the browser anyway.
json.asset = { ...json.asset, copyright: 'Universal Animation Library by Quaternius (quaternius.com), CC0 1.0' };

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-models-'));
const step = (n) => path.join(work, `step${n}.glb`);
writeGlb(step(0), json, bin);
console.log(`Kept ${json.animations.length} of ${all.length} clips: ${KEEP_CLIPS.join(', ')}.`);

// ---------------------------------------------------------------- 2. gltf-transform

function run(cmd, input, output, extra = []) {
  const quoted = [GLTF_TRANSFORM, cmd, input, output, ...extra].map((a) => (/[\s[\]]/.test(a) ? `"${a}"` : a));
  const r = spawnSync('npx', ['--yes', ...quoted], { stdio: ['ignore', 'pipe', 'pipe'], shell: true, encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(r.stdout, r.stderr);
    throw new Error(`gltf-transform ${cmd} failed.`);
  }
}

run('resample', step(0), step(1), ['--tolerance', '0.0002']);
run('prune', step(1), step(2));
run('dedup', step(2), step(3));
run('quantize', step(3), step(4), ['--quantize-position', '14', '--quantize-normal', '10', '--quantize-weight', '8']);

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.copyFileSync(step(4), out);
fs.rmSync(work, { recursive: true, force: true });

const license = `worker.glb
==========

The worker figure on the Dashed floor is the mannequin and a selection of its animations from the
"Universal Animation Library [Standard]" by Quaternius (https://quaternius.com).

License: CC0 1.0 Universal (Public Domain Dedication)
https://creativecommons.org/publicdomain/zero/1.0/

Clips kept: ${KEEP_CLIPS.join(', ')}.
Built by scripts/build-models.mjs (resampled, pruned, deduplicated and quantized with gltf-transform).
Thank you, Quaternius.
`;
fs.writeFileSync(path.join(path.dirname(out), 'LICENSE.txt'), license);

const size = fs.statSync(out).size;
console.log(`Wrote ${path.relative(process.cwd(), out)} (${(size / 1024 / 1024).toFixed(2)} MB) and LICENSE.txt.`);
if (size > 2.5 * 1024 * 1024) console.warn('The model is over the 2.5 MB target.');
