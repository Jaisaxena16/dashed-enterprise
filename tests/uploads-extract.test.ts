// Readable copies (server/uploads-extract.ts), through the real store so the metadata and the files on disk are checked.
// Fixtures are built at test time with yazl (a minimal docx, xlsx and zip); nothing binary is committed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import yazl from 'yazl';
import { createUploads } from '../server/uploads.ts';
import { capText, extractReadable, sizeLabel } from '../server/uploads-extract.ts';

function zipBytes(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const z = new yazl.ZipFile();
    for (const [name, content] of Object.entries(files)) z.addBuffer(Buffer.from(content, 'utf8'), name);
    z.end();
    const chunks: Buffer[] = [];
    z.outputStream.on('data', (c: Buffer) => chunks.push(c));
    z.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    z.outputStream.on('error', reject);
  });
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELS = (target: string) =>
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${target}"/></Relationships>`;

const docx = (text: string) =>
  zipBytes({
    '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': RELS('word/document.xml'),
    'word/document.xml': `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  });

const xlsx = (value: string) =>
  zipBytes({
    '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    '_rels/.rels': RELS('xl/workbook.xml'),
    'xl/workbook.xml': `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `${HEAD}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><t>${value}</t></si></sst>`,
    'xl/worksheets/sheet1.xml': `${HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>4242</v></c></row></sheetData></worksheet>`,
  });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-extract-'));
  const warnings: string[] = [];
  const log = { info() {}, warn: (m: string) => void warnings.push(m), error() {} };
  const uploads = createUploads({ dir: path.join(dir, 'uploads'), maxBytes: () => 50 * 1024 * 1024, log });
  return { dir, uploads, warnings, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const body = (bytes: Buffer) => Readable.from([bytes]) as unknown as IncomingMessage;

test('a docx gets a .txt copy holding its paragraph text', async () => {
  const s = setup();
  try {
    const up = await s.uploads.save(body(await docx('The offset account balance is high.')), 'plan.docx');
    assert.equal(up.kind, 'office');
    assert.equal(up.readable, 'plan.docx.txt');
    assert.equal(up.note, undefined);
    assert.match(fs.readFileSync(s.uploads.readablePath(up.id)!, 'utf8'), /The offset account balance is high\./);
    assert.equal(path.basename(s.uploads.filePath(up.id)), 'plan.docx');
    assert.equal(s.uploads.get(up.id)!.readable, 'plan.docx.txt');
  } finally {
    s.done();
  }
});

test('an xlsx gets a .txt copy holding a cell value', async () => {
  const s = setup();
  try {
    const up = await s.uploads.save(body(await xlsx('Rent and rates')), 'budget.xlsx');
    assert.equal(up.readable, 'budget.xlsx.txt');
    const text = fs.readFileSync(s.uploads.readablePath(up.id)!, 'utf8');
    assert.match(text, /Rent and rates/);
    assert.match(text, /4242/);
  } finally {
    s.done();
  }
});

test('a zip is listed, not unpacked', async () => {
  const s = setup();
  try {
    const up = await s.uploads.save(body(await zipBytes({ 'letters/offer.txt': 'hello', 'photos/house.jpg': 'x'.repeat(2048) })), 'bundle.zip');
    assert.equal(up.readable, 'bundle.zip.contents.txt');
    const text = fs.readFileSync(s.uploads.readablePath(up.id)!, 'utf8');
    assert.ok(text.startsWith('Files inside this zip (not unpacked):'));
    assert.match(text, /letters\/offer\.txt/);
    assert.match(text, /photos\/house\.jpg {2}\(2\.0 KB\)/);
    // Only the zip and its listing are in the upload's folder: nothing was extracted to disk.
    const folder = path.dirname(s.uploads.filePath(up.id));
    assert.deepEqual(fs.readdirSync(folder).sort(), ['bundle.zip', 'bundle.zip.contents.txt']);
  } finally {
    s.done();
  }
});

test('a corrupt docx still saves, with the could-not note and a logged warning', async () => {
  const s = setup();
  try {
    const up = await s.uploads.save(body(Buffer.from('this is not a zip at all')), 'broken.docx');
    assert.equal(up.readable, undefined);
    assert.equal(up.note, 'Dashed could not make a text copy of this file, so agents will read the original.');
    assert.ok(fs.existsSync(s.uploads.filePath(up.id)));
    assert.equal(s.uploads.get(up.id)!.note, up.note);
    assert.equal(s.warnings.length, 1);
  } finally {
    s.done();
  }
});

test('an mp3 gets the audio note with a one decimal size, and no copy', async () => {
  const s = setup();
  try {
    const up = await s.uploads.save(body(Buffer.alloc(Math.round(4.2 * 1024 * 1024))), 'call.mp3');
    assert.equal(up.kind, 'audio');
    assert.equal(up.readable, undefined);
    assert.equal(up.note, 'Audio file, 4.2 MB. Agents can see it but may need a tool to work with it.');
    assert.equal(s.uploads.readablePath(up.id), undefined);
  } finally {
    s.done();
  }
});

test('images, pdfs and text get neither a copy nor a note; other and rar get a note', async () => {
  const s = setup();
  try {
    for (const name of ['a.png', 'a.pdf', 'a.txt']) {
      const up = await s.uploads.save(body(Buffer.from('data')), name);
      assert.equal(up.readable, undefined, name);
      assert.equal(up.note, undefined, name);
    }
    assert.equal((await s.uploads.save(body(Buffer.alloc(300)), 'tool.exe')).note, 'Other file, 0.3 KB. Agents can see it but may need a tool to work with it.');
    assert.equal((await s.uploads.save(body(Buffer.alloc(2048)), 'old.rar')).note, 'Archive file, 2.0 KB. Agents can see it but may need a tool to work with it.');
  } finally {
    s.done();
  }
});

test('the readable copy survives a restart and is removed with the upload', async () => {
  const s = setup();
  try {
    const up = await s.uploads.save(body(await docx('Keep me')), 'keep.docx');
    const again = createUploads({ dir: path.join(s.dir, 'uploads'), maxBytes: () => 1e9, log: { info() {}, warn() {}, error() {} } });
    assert.equal(again.get(up.id)!.readable, 'keep.docx.txt');
    assert.ok(fs.existsSync(again.readablePath(up.id)!));
    const folder = path.dirname(again.filePath(up.id));
    await again.remove(up.id);
    assert.equal(fs.existsSync(folder), false);
  } finally {
    s.done();
  }
});

test('extractReadable never throws, even for a missing file', async () => {
  const r = await extractReadable(path.join(os.tmpdir(), 'dashed-nope', 'x.docx'), 'office', 'x.docx');
  assert.equal(r.readable, undefined);
  assert.equal(r.note, 'Dashed could not make a text copy of this file, so agents will read the original.');
});

test('text over 2 MB is cut and says so; sizes read as KB or MB', () => {
  const big = 'é'.repeat(1.5 * 1024 * 1024);
  const cut = capText(big);
  assert.ok(cut.endsWith('\nText cut off at 2 MB.\n'));
  assert.ok(Buffer.byteLength(cut) <= 2 * 1024 * 1024 + 30);
  assert.ok(!cut.includes('�'));
  assert.equal(capText('short'), 'short');
  assert.equal(sizeLabel(512), '0.5 KB');
  assert.equal(sizeLabel(1024 * 1024), '1.0 MB');
});

test('a docx whose uncompressed XML is over the limit gives the could-not note quickly, and the upload is saved', async () => {
  const s = setup();
  try {
    const big = await docx('a'.repeat(70 * 1024 * 1024));
    assert.ok(big.length < 5 * 1024 * 1024, 'the fixture is small compressed');
    const started = Date.now();
    const up = await s.uploads.save(body(big), 'bomb.docx');
    assert.ok(Date.now() - started < 20_000);
    assert.equal(up.readable, undefined);
    assert.equal(up.note, 'Dashed could not make a text copy of this file, so agents will read the original.');
    assert.ok(fs.existsSync(s.uploads.filePath(up.id)));
    assert.equal(s.warnings.length, 1);
  } finally {
    s.done();
  }
});

test('a parse that never finishes is terminated at the time limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-extract-'));
  try {
    const file = path.join(dir, 'slow.docx');
    fs.writeFileSync(file, await docx('hello'));
    const started = Date.now();
    const r = await extractReadable(file, 'office', 'slow.docx', undefined, { timeoutMs: 300, workerFile: new URL('./helpers/spin-worker.mjs', import.meta.url) });
    assert.ok(Date.now() - started < 5000, 'returned soon after the limit');
    assert.equal(r.readable, undefined);
    assert.equal(r.note, 'Dashed could not make a text copy of this file, so agents will read the original.');
    assert.match(String((r.error as Error).message), /too long/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('capText does not copy a huge string whole', () => {
  const cut = capText('x'.repeat(200 * 1024 * 1024));
  assert.ok(cut.length < 2 * 1024 * 1024 + 100);
  assert.ok(cut.endsWith('Text cut off at 2 MB.\n'));
});
