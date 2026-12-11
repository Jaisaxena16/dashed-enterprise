// Leak check: fails when any file in the project carries text that belongs to the
// original owner's business. Run with `npm run leak-check`.
// It reads tracked files and untracked ones that Git would not ignore. With no .git folder (a downloaded copy) it walks the
// folder instead and honours .gitignore. Text is read as UTF-8, as Latin-1, and as UTF-16 (with or without a byte order mark).
//
// The words it looks for are never written here: only SHA-256 hashes of their normalised form are kept (lower case, every
// run of characters other than a to z and 0 to 9 read as one space). Each line is cut into such words, and the hashes of
// the words, of runs of 1 to 3 words and of pieces of id-shaped words (hex, uuid, letters and digits 10 or more long) are
// compared with the stored ones.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** CHANGELOG.md may name what was removed. Nothing else is exempt: this script and its test hold hashes and made-up words only. */
export const EXEMPT = new Set(['CHANGELOG.md']);

/**
 * What to look for, as hashes. Kinds:
 * - word: exactly these words in a row (`words` of them), each a whole word.
 * - phrase: these words in a row, where the first may be the end of a longer word (its last `first` letters) and the last
 *   may be the start of one (its first `last` letters), so the phrase is found inside other text too.
 * - prefix: a word that starts with these `length` letters.
 * - part: these `length` characters anywhere inside one id-shaped word.
 */
export const PATTERNS = [
  { kind: 'word', words: 1, sha256: '98bc9630de1058119449d33c20dcc4b9c919357f974d2d9b18cfd73e5b7b254d' },
  { kind: 'word', words: 1, sha256: 'bd3f131a260c9e6a5089eb46ca7ea1711102540805bf9b6ccdcc6f8c0995af38' },
  { kind: 'phrase', words: 2, first: 3, last: 6, sha256: 'aeb6a1dee3d1ccc7233c6f70c9203611e72aed43d077d4ca45f5b7c5e6f22945' },
  { kind: 'part', length: 10, sha256: 'c31560fe50818558e1ae14b114695a6c7c53de0269a5a841c13e7e87b5812184' },
  { kind: 'word', words: 1, sha256: '636396f02b6571e40d8fe91cba550515c0cdc0e7d314c210e00b02256375a796' },
  { kind: 'phrase', words: 2, first: 8, last: 6, sha256: '76aa6fa3201a9c203987e536c30bb5c6eb610b8c7a2683184e695d44ba656026' },
  { kind: 'phrase', words: 2, first: 6, last: 8, sha256: '6c80dd8b34bb422da39b99c98116ebb239d6f8e016705215972eb1ffe991b7e9' },
  { kind: 'prefix', length: 8, sha256: 'adf27cc54e26ca64846f6b05e1b81338e2b1a14fb01b91e7589c73f4da87e3b7' },
  { kind: 'word', words: 1, sha256: '6bd7925611506b4330654acc8c0a94c33c01407407fe148fc016b67856573247' },
  { kind: 'word', words: 1, sha256: 'cb2317426a5c336d2b0a044101bb5f53bcc1b5ca1630f486fb707b9b1f549cbe' },
  { kind: 'phrase', words: 2, first: 5, last: 5, sha256: '287250d9ef050be6a7663668ba3f013d07fcb4337d3b8072c475d46133260d5a' },
  { kind: 'word', words: 1, sha256: 'e8032604447171cc6e65cfb98ff38ccbf9f5f9113e0cb63060533ed86ad0032e' },
  { kind: 'part', length: 13, sha256: 'd0715322452baa1b53a82a5e8fbd1550e132cd298b3fd65511225b8da3588a2f' },
  { kind: 'part', length: 16, sha256: 'f2beb7ef998b7d65a456fb446c0078ea058af916225cf724181ce0516555c8f9' },
  { kind: 'part', length: 32, sha256: 'f3b58e206a7cd5389b99a1f6c00f01a75de015fbca72ab38a1e6a87eeda2d6b1' },
  { kind: 'part', length: 8, sha256: '2566d546a4135c635ddbcb3f203a94b74dbab7711ef32d3add20cdc694fb09ef' },
];

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** The words of a text, normalised the way the patterns were before hashing. */
export const wordsOf = (text) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** The hash a pattern is stored as: its normalised words joined by one space. Tests use this to plant made-up words. */
export const hashPattern = (text) => sha256(wordsOf(text).join(' '));

/** Ids: a long run of letters and digits, or any word that holds a digit (hex, a uuid part). */
const idShaped = (w) => w.length >= 10 || /\d/.test(w);

/** A matcher for a pattern list. It remembers the hash of every piece of text it has seen, so repeated words cost nothing. */
export function makeMatcher(patterns = PATTERNS) {
  const byHash = new Map();
  patterns.forEach((p, i) => byHash.set(`${p.kind}|${p.sha256}`, i));
  const wordRuns = [...new Set(patterns.filter((p) => p.kind === 'word').map((p) => p.words))].filter((n) => n >= 1 && n <= 3);
  const phrases = patterns.map((p, i) => ({ ...p, i })).filter((p) => p.kind === 'phrase' && p.words >= 2 && p.words <= 3);
  const prefixes = [...new Set(patterns.filter((p) => p.kind === 'prefix').map((p) => p.length))];
  const parts = [...new Set(patterns.filter((p) => p.kind === 'part').map((p) => p.length))];
  let cache = new Map();
  const hashOf = (piece) => {
    let h = cache.get(piece);
    if (h === undefined) {
      if (cache.size > 500_000) cache = new Map();
      h = sha256(piece);
      cache.set(piece, h);
    }
    return h;
  };
  const look = (kind, piece) => byHash.get(`${kind}|${hashOf(piece)}`);
  /** The indexes of the patterns found in one line. */
  return (line) => {
    const found = new Set();
    const add = (i) => {
      if (i !== undefined) found.add(i);
    };
    const words = wordsOf(line);
    for (const n of wordRuns) for (let i = 0; i + n <= words.length; i++) add(look('word', words.slice(i, i + n).join(' ')));
    for (const p of phrases) {
      for (let i = 0; i + p.words <= words.length; i++) {
        const run = words.slice(i, i + p.words);
        const first = run[0];
        const last = run[run.length - 1];
        if (first.length < p.first || last.length < p.last) continue;
        if (hashOf([first.slice(-p.first), ...run.slice(1, -1), last.slice(0, p.last)].join(' ')) === p.sha256) found.add(p.i);
      }
    }
    for (const len of prefixes) for (const w of words) if (w.length >= len) add(look('prefix', w.slice(0, len)));
    if (parts.length) {
      // A uuid is also read without its dashes, so an id is found either way.
      const uuids = (line.toLowerCase().match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) ?? []).map((u) => u.replace(/-/g, ''));
      for (const w of [...words.filter(idShaped), ...uuids]) {
        for (const len of parts) for (let i = 0; i + len <= w.length; i++) add(look('part', w.slice(i, i + len)));
      }
    }
    return found;
  };
}

const defaultMatcher = makeMatcher();

export function scanText(text, name, match = defaultMatcher) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    // Escape sequences in source text hide a word boundary: a backslash-n before a name reads as "nName".
    const flat = line.replace(/\\[nrt\\]/g, ' ');
    const found = new Set([...match(line), ...(flat === line ? [] : match(flat))]);
    for (const p of [...found].sort((a, b) => a - b)) hits.push({ file: name, line: i + 1, pattern: `pattern ${p + 1}`, text: line.trim().slice(0, 120) });
  });
  return hits;
}

function swapBytes(buf) {
  const out = Buffer.from(buf);
  out.swap16();
  return out;
}

/** An even number of bytes, so a UTF-16 reading never ends on half a character. */
const evenLength = (buf) => buf.subarray(0, buf.length - (buf.length % 2));

/**
 * Every reading of a file worth scanning. A byte order mark settles UTF-16. A file that is mostly zero bytes is UTF-16 without
 * one; which end of each pair holds the zeros says which way round it is. Anything else is read as Latin-1 (every byte becomes
 * one character, so plain text is never missed) and as UTF-8.
 */
export function decodeVariants(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return [evenLength(buf.subarray(2)).toString('utf16le')];
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return [swapBytes(evenLength(buf.subarray(2))).toString('utf16le')];
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  let even = 0;
  let odd = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) (i % 2 === 0 ? even++ : odd++);
  const zeros = even + odd;
  if (sample.length >= 4 && zeros / sample.length > 0.25 && Math.abs(even - odd) > zeros / 2) {
    const body = evenLength(buf);
    return [(odd > even ? body : swapBytes(body)).toString('utf16le')];
  }
  const latin1 = buf.toString('latin1');
  const utf8 = buf.toString('utf8');
  return utf8 === latin1 ? [latin1] : [latin1, utf8];
}

/** Scan raw bytes under every reading, reporting each place once. */
export function scanBuffer(buf, name, match = defaultMatcher) {
  const seen = new Set();
  const hits = [];
  for (const text of decodeVariants(buf)) {
    for (const h of scanText(text, name, match)) {
      const key = `${h.line}|${h.pattern}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(h);
    }
  }
  return hits;
}

// ---------------------------------------------------------------- the file list

function gitFiles(cwd) {
  const run = (args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
      .split('\0')
      .filter(Boolean);
  return [...new Set([...run(['ls-files', '-z']), ...run(['ls-files', '-z', '--others', '--exclude-standard'])])];
}

/** One .gitignore line as a matcher, or undefined for a blank or comment line. Covers *, ?, **, a leading /, a trailing / and !. */
export function gitignoreRule(line) {
  let pat = line.replace(/\r$/, '').replace(/(?<!\\)\s+$/, '');
  if (!pat || pat.startsWith('#')) return undefined;
  const negate = pat.startsWith('!');
  if (negate) pat = pat.slice(1);
  if (pat.startsWith('\\#') || pat.startsWith('\\!')) pat = pat.slice(1);
  const dirOnly = pat.endsWith('/');
  if (dirOnly) pat = pat.slice(0, -1);
  if (!pat) return undefined;
  const anchored = pat.includes('/');
  pat = pat.replace(/^\//, '');
  let re = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') {
      if (pat[i + 1] === '*') {
        i++;
        if (pat[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return { negate, dirOnly, regex: new RegExp(`^${re}$`), anchored };
}

/** What a rule list says about a path relative to its .gitignore's folder: true (ignored), false (kept by a "!" rule) or undefined. The last matching rule wins. */
function ruleSays(rules, rel, isDir) {
  let verdict;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    const target = r.anchored ? rel : rel.split('/').pop();
    if (r.regex.test(target)) verdict = !r.negate;
  }
  return verdict;
}

function walkFiles(cwd) {
  const out = [];
  const visit = (dir, inherited) => {
    const rel = path.relative(cwd, dir).split(path.sep).join('/');
    let rules = [];
    try {
      rules = readFileSync(path.join(dir, '.gitignore'), 'utf8').split('\n').map(gitignoreRule).filter(Boolean);
    } catch {
      /* no .gitignore here */
    }
    const chain = rules.length ? [...inherited, { base: rel, rules }] : inherited;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const isDir = entry.isDirectory();
      if (!isDir && !entry.isFile()) continue; // links and devices are never followed
      let ignored = false;
      for (const level of chain) {
        const inside = level.base ? (relPath.startsWith(`${level.base}/`) ? relPath.slice(level.base.length + 1) : undefined) : relPath;
        if (inside === undefined) continue;
        const v = ruleSays(level.rules, inside, isDir);
        if (v !== undefined) ignored = v;
      }
      if (ignored) continue;
      if (isDir) visit(full, chain);
      else out.push(relPath);
    }
  };
  visit(cwd, []);
  return out;
}

/** The files to scan: Git's list (tracked, plus untracked and not ignored) when this is a repository, otherwise a walk. */
export function listFiles(cwd = root) {
  if (existsSync(path.join(cwd, '.git'))) {
    try {
      return gitFiles(cwd);
    } catch {
      /* Git is missing or the folder is damaged: walk instead */
    }
  }
  return walkFiles(cwd);
}

export function scanRepo(cwd = root, match = defaultMatcher) {
  const hits = [];
  for (const f of listFiles(cwd)) {
    if (EXEMPT.has(f)) continue;
    // File names count too.
    hits.push(...scanText(f, `${f} (file name)`, match).map((h) => ({ ...h, line: 0 })));
    let buf;
    try {
      const full = path.join(cwd, f);
      if (!statSync(full).isFile()) continue;
      buf = readFileSync(full);
    } catch {
      continue; // deleted in the working tree
    }
    hits.push(...scanBuffer(buf, f, match));
  }
  return hits;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hits = scanRepo();
  if (hits.length) {
    for (const h of hits) console.error(`${h.file}:${h.line}  ${h.pattern}  ${h.text}`);
    console.error(`\nleak-check: ${hits.length} hit(s).`);
    process.exit(1);
  }
  console.log('leak-check: clean.');
}
