// The leak check keeps only hashes of the words it looks for. These tests never use those words: they plant made-up words
// and hand the scanner a matcher built from the made-up words' hashes, so detection is proven without naming anything real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain .mjs script without types
import { EXEMPT, PATTERNS, decodeVariants, gitignoreRule, hashPattern, makeMatcher, scanBuffer, scanRepo, scanText } from '../scripts/leak-check.mjs';

type Pattern = { kind: string; sha256: string; words?: number; first?: number; last?: number; length?: number };
type Hit = { file: string; line: number; pattern: string };

// Made-up words, one per kind. None of them means anything.
const WORD = 'zorblax';
const TWO_WORDS = 'quindle mavrot';
const PHRASE = 'plimsy torvek'; // found inside longer words too
const PREFIX = 'snarfle'; // snarfled, snarfles
const ID = 'k7q2x9w4v1'; // an id, found inside a longer token
const HEX = '9f3e1d7c'; // a hex id, found inside a uuid with or without dashes

const SYNTHETIC: Pattern[] = [
  { kind: 'word', words: 1, sha256: hashPattern(WORD) },
  { kind: 'word', words: 2, sha256: hashPattern(TWO_WORDS) },
  { kind: 'phrase', words: 2, first: 6, last: 6, sha256: hashPattern(PHRASE) },
  { kind: 'prefix', length: PREFIX.length, sha256: hashPattern(PREFIX) },
  { kind: 'part', length: ID.length, sha256: hashPattern(ID) },
  { kind: 'part', length: HEX.length, sha256: hashPattern(HEX) },
];
const match = makeMatcher(SYNTHETIC);
const scan = (text: string) => scanText(text, 'x.md', match) as Hit[];
const caught = (text: string) => scan(text).map((h) => h.pattern);

test('the stored list keeps all sixteen patterns, as hashes only', () => {
  const patterns = PATTERNS as Pattern[];
  assert.equal(patterns.length, 16, 'no pattern was dropped');
  for (const p of patterns) {
    assert.match(p.sha256, /^[0-9a-f]{64}$/);
    assert.ok(['word', 'phrase', 'prefix', 'part'].includes(p.kind));
  }
  assert.equal(new Set(patterns.map((p) => p.sha256)).size, 16, 'every hash is different');
  assert.deepEqual([...(EXEMPT as Set<string>)], ['CHANGELOG.md'], 'the script and this test are scanned too');
  // The stored list catches nothing in plain text.
  assert.equal(scanText('A neutral line about customers and their requests.', 'x.md').length, 0);
});

test('hashes are taken of normalised words: case, punctuation and spacing do not matter', () => {
  assert.equal(hashPattern('Quindle   MAVROT'), hashPattern('quindle-mavrot'));
  assert.equal(hashPattern('quindle mavrot'), hashPattern('  quindle,mavrot. '));
  assert.notEqual(hashPattern('quindle mavrot'), hashPattern('quindlemavrot'));
});

test('a planted word, word pair, phrase, prefix and id are each caught', () => {
  assert.deepEqual(caught(`ask ${WORD.toUpperCase()} first`), ['pattern 1']);
  assert.deepEqual(caught(`see ${WORD}.`), ['pattern 1']);
  assert.deepEqual(caught(`${WORD}s`), [], 'a whole word only');
  assert.deepEqual(caught('booked for Quindle  Mavrot today'), ['pattern 2']);
  assert.deepEqual(caught('booked for quindle-mavrot today'), ['pattern 2']);
  assert.deepEqual(caught('Quindle on its own, then mavrot'), []);
  assert.deepEqual(caught('the Plimsy Torvek folder'), ['pattern 3']);
  assert.deepEqual(caught('the XPlimsy - Torveks folder'), ['pattern 3'], 'inside longer words, as the old substring rule did');
  assert.deepEqual(caught(`a ${PREFIX}d plan`), ['pattern 4']);
  assert.deepEqual(caught(`${PREFIX.toUpperCase()}S`), ['pattern 4']);
  assert.deepEqual(caught(`the un${PREFIX}d one`), [], 'a prefix must start the word');
  assert.deepEqual(caught(`host abc${ID}def.example.net`), ['pattern 5']);
  assert.deepEqual(caught(`id ${HEX}-2a8f-4b1c-9d0e-123456789abc`), ['pattern 6']);
  assert.deepEqual(caught(`id 00${HEX}2a8f4b1c9d0e1234567890`), ['pattern 6']);
  assert.deepEqual(caught('id 12345678-9f3e-1d7c-0000-000000000000'), ['pattern 6'], 'a uuid is read without its dashes too');
  assert.equal(scan('A neutral line about customers.').length, 0);
});

test('a name after an escape sequence is still caught', () => {
  const bs = String.fromCharCode(92);
  assert.equal(scan('`x' + bs + 'n' + bs + 'n' + WORD + ' adds`').length, 1);
  assert.equal(scan('a' + bs + 't' + WORD + ' b').length, 1);
  assert.equal(scan('x' + bs + bs + WORD).length, 1);
});

test('a tracked file name that contains a pattern is flagged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-leak-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    fs.writeFileSync(path.join(dir, `notes-${WORD}-plan.txt`), 'a harmless body');
    fs.writeFileSync(path.join(dir, 'fine.txt'), 'a harmless body');
    git('add', '-A');
    const hits = scanRepo(dir, match) as Hit[];
    assert.deepEqual(hits.map((h) => h.file), [`notes-${WORD}-plan.txt (file name)`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-leak-'));
}
const files = (hits: { file: string }[]) => hits.map((h) => h.file).sort();
const LEAK = `the ${WORD} office`;

test('UTF-16 text is caught with a byte order mark, either way round', () => {
  const text = `the plan for ${WORD} clients\n`;
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
  for (const buf of [le, be]) assert.equal(scanBuffer(buf, 'x.txt', match).length, 1);
  assert.equal(decodeVariants(le)[0].includes(WORD), true);
});

test('UTF-16 text with no byte order mark is caught too', () => {
  const text = `the plan for ${WORD} clients\nsecond line\n`;
  const le = Buffer.from(text, 'utf16le');
  const be = Buffer.from(text, 'utf16le').swap16();
  for (const buf of [le, be]) {
    const hits = scanBuffer(buf, 'x.txt', match) as Hit[];
    assert.equal(hits.length, 1);
    assert.equal(hits[0].line, 1);
  }
});

test('a Latin-1 file is caught, and each place is reported once', () => {
  const latin1 = Buffer.concat([Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20]), Buffer.from(`${WORD} office`, 'latin1')]);
  assert.equal(scanBuffer(latin1, 'x.txt', match).length, 1);
  const plain = Buffer.from(`a ${WORD} office with a café`, 'utf8');
  assert.equal(scanBuffer(plain, 'x.txt', match).length, 1);
});

test('clean UTF-16 and clean binary-looking bytes stay clean', () => {
  assert.equal(scanBuffer(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('nothing to see\n', 'utf16le')]), 'x.txt', match).length, 0);
  assert.equal(scanBuffer(Buffer.from([0, 1, 2, 3, 0, 0, 5, 6, 0, 8]), 'x.bin', match).length, 0);
});

test('an untracked file is scanned, an ignored one is not', () => {
  const dir = scratch();
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.txt\nbuild/\n');
    fs.writeFileSync(path.join(dir, 'tracked.txt'), 'fine');
    git('add', '.gitignore', 'tracked.txt');
    fs.writeFileSync(path.join(dir, 'new-note.txt'), LEAK);
    fs.writeFileSync(path.join(dir, 'ignored.txt'), LEAK);
    fs.mkdirSync(path.join(dir, 'build'));
    fs.writeFileSync(path.join(dir, 'build', 'out.txt'), LEAK);
    assert.deepEqual(files(scanRepo(dir, match) as Hit[]), ['new-note.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a tracked UTF-16 file is caught through scanRepo', () => {
  const dir = scratch();
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'pipe' });
    fs.writeFileSync(path.join(dir, 'notes.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${WORD}\n`, 'utf16le')]));
    assert.deepEqual(files(scanRepo(dir, match) as Hit[]), ['notes.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without a .git folder it walks the folder and honours .gitignore', () => {
  const dir = scratch();
  try {
    const put = (rel: string, body: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), body);
    };
    put('.gitignore', 'node_modules/\n*.log\n/dist\nsecret-*.txt\n!secret-keep.txt\n# a comment\n');
    put('src/app.ts', LEAK);
    put('node_modules/pkg/index.js', LEAK);
    put('run.log', LEAK);
    put('src/debug.log', LEAK);
    put('dist/bundle.js', LEAK);
    put('src/dist/bundle.js', LEAK);
    put('secret-a.txt', LEAK);
    put('secret-keep.txt', LEAK);
    put('clean.txt', 'nothing here');
    put('sub/.gitignore', 'local.txt\n');
    put('sub/local.txt', LEAK);
    put('sub/other.txt', LEAK);
    put('.git-notes/readme.txt', 'fine');
    assert.deepEqual(files(scanRepo(dir, match) as Hit[]), ['secret-keep.txt', 'src/app.ts', 'src/dist/bundle.js', 'sub/other.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the walk reads UTF-16 files and checks file names too', () => {
  const dir = scratch();
  try {
    fs.writeFileSync(path.join(dir, 'wide.txt'), Buffer.from(`${LEAK}\n`, 'utf16le'));
    fs.writeFileSync(path.join(dir, `${PREFIX}-plan.txt`), 'harmless');
    assert.deepEqual(files(scanRepo(dir, match) as Hit[]), [`${PREFIX}-plan.txt (file name)`, 'wide.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gitignore lines: blanks and comments are skipped, the rest become matchers', () => {
  assert.equal(gitignoreRule(''), undefined);
  assert.equal(gitignoreRule('# note'), undefined);
  const dirRule = gitignoreRule('build/');
  assert.equal(dirRule?.dirOnly, true);
  assert.equal(gitignoreRule('!keep.txt')?.negate, true);
  assert.equal(gitignoreRule('docs/**/*.tmp')?.regex.test('docs/a/b/c.tmp'), true);
  assert.equal(gitignoreRule('docs/**/*.tmp')?.regex.test('docs/c.tmp'), true);
  assert.equal(gitignoreRule('a?.txt')?.regex.test('ab.txt'), true);
});

test('no tracked file carries owner-specific text', () => {
  const hits = scanRepo();
  assert.deepEqual(hits.map((h: { file: string; line: number }) => `${h.file}:${h.line}`), []);
});
