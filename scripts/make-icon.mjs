// Packs PNG renders of the Dashed mark into a Windows .ico (PNG-compressed entries, Vista and later).
// Usage: node scripts/make-icon.mjs <out.ico> <png> [<png> ...]   (each PNG square, 256 px or less)
import fs from 'node:fs';

const [out, ...pngs] = process.argv.slice(2);
if (!out || pngs.length === 0) {
  console.error('Usage: node scripts/make-icon.mjs <out.ico> <png> [<png> ...]');
  process.exit(1);
}

const images = pngs.map((file) => {
  const data = fs.readFileSync(file);
  if (data.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file} is not a PNG`);
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (width !== height || width > 256) throw new Error(`${file} must be square and at most 256 px (got ${width}x${height})`);
  return { data, size: width };
});

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(images.length, 4);

let offset = 6 + 16 * images.length;
const entries = images.map(({ data, size }) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(size === 256 ? 0 : size, 0); // width (0 means 256)
  e.writeUInt8(size === 256 ? 0 : size, 1); // height
  e.writeUInt8(0, 2); // palette colours
  e.writeUInt8(0, 3); // reserved
  e.writeUInt16LE(1, 4); // colour planes
  e.writeUInt16LE(32, 6); // bits per pixel
  e.writeUInt32LE(data.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += data.length;
  return e;
});

fs.writeFileSync(out, Buffer.concat([header, ...entries, ...images.map((i) => i.data)]));
console.log(`Wrote ${out}: ${images.map((i) => i.size).join(', ')} px`);
