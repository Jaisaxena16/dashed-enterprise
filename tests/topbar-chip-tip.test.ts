// A top-bar chip that is squeezed ends in an ellipsis, and its full words show in its tooltip on hover and to screen
// readers. The tooltip is the chip's own ::after, so the chip itself must not clip its overflow; the word inside it does.
// Run: npx tsx --test tests/topbar-chip-tip.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const css = readFileSync(path.join(root, 'web/src/home/home.css'), 'utf8');
const topBar = readFileSync(path.join(root, 'web/src/panels/TopBar.tsx'), 'utf8');

/** Every declaration block whose selector list is exactly this selector, outside media queries or inside them. */
const blocks = (selector: string): string[] => {
  const out: string[] = [];
  const re = new RegExp(`(^|[}\\s])${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g');
  for (const m of css.matchAll(re)) out.push(m[2]);
  return out;
};

test('the chip does not clip its own tooltip', () => {
  const chip = blocks('.tb-chip');
  assert.ok(chip.length >= 1);
  for (const b of chip) assert.doesNotMatch(b, /overflow\s*:\s*hidden/, 'overflow: hidden on the chip cuts off its ::after tooltip');
});

test('the word inside the chip still ends in an ellipsis when squeezed', () => {
  const word = blocks('.tb-chip__word').join('\n');
  assert.match(word, /min-width\s*:\s*0/);
  assert.match(word, /overflow\s*:\s*hidden/);
  assert.match(word, /text-overflow\s*:\s*ellipsis/);
  assert.match(word, /white-space\s*:\s*nowrap/);
});

test('the tooltip and the screen reader label both carry the chip words and the detail', () => {
  const chips = [...topBar.matchAll(/<button[^>]*className=\{cx\('tb-chip tip'[^>]*>/g)].map((m) => m[0]);
  assert.equal(chips.length, 2, 'the Claude chip and the trouble chips');
  for (const c of chips) {
    const tip = /data-tip=\{([^}]+)\}/.exec(c)?.[1] ?? '';
    const label = /aria-label=\{([^}]+)\}/.exec(c)?.[1] ?? '';
    assert.match(tip, /chipText\(/, `tooltip: ${tip}`);
    assert.match(label, /chipText\(/, `label: ${label}`);
  }
});
