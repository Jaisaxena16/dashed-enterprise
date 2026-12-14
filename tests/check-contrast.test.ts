// Checked checkboxes and range tracks must reach 3:1 against every background they sit on (WCAG 1.4.11).
// The orange #fd6029 is 3.05:1 on white and 2.54:1 on the #eceae6 page, so checked fills use a deeper orange token.
// Run: npx tsx --test tests/check-contrast.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(import.meta.dirname, '..', 'web', 'src');
const read = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf8');

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const token = (css: string, name: string, scope = ':root') => {
  const m = new RegExp(`(?:^|
)${scope.replace(/[.]/g, '\\.')}[^{}]*\\{[^}]*?${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  return m?.[1];
};

test('the checked fill token is at least 3:1 on white and on the page, and the track token too', () => {
  const theme = read('theme.css');
  const fill = token(theme, '--check-fill');
  assert.ok(fill, 'theme.css defines --check-fill');
  for (const bg of ['#ffffff', '#eceae6']) assert.ok(ratio(fill, bg) >= 3, `${fill} on ${bg} is ${ratio(fill, bg).toFixed(2)}`);
  const edge = token(theme, '--control-edge');
  assert.ok(edge);
  for (const bg of ['#ffffff', '#eceae6']) assert.ok(ratio(edge, bg) >= 3, `${edge} on ${bg}`);
});

test('no checkbox, range or progress rule still uses the plain orange accent for its fill', () => {
  for (const file of ['panels/chief.css', 'panels/views.css', 'panels/tasks-edit.css', 'phone/phone.css']) {
    const css = read(file);
    assert.ok(!/accent-color:\s*var\(--accent\)/.test(css), `${file} has accent-color: var(--accent)`);
  }
  const edit = read('panels/tasks-edit.css');
  assert.ok(!/var\(--accent\) var\(--p\)/.test(edit), 'the range fill');
  assert.ok(!/border: 2px solid var\(--accent\)/.test(edit), 'the range thumb');
  assert.match(edit, /var\(--check-fill\) var\(--p\)/);
  assert.match(edit, /var\(--control-edge\) var\(--p\)/, 'the unfilled track is the 3:1 edge colour');
  assert.match(read('panels/views.css'), /\.vw-progress__track \{[^}]*var\(--control-edge\)/s);
  assert.match(read('phone/phone.css'), /\.cp-check:checked::before \{[^}]*var\(--check-fill\)/s);
});

test('on the orange card the check fill is ink, and on the black card it is the orange', () => {
  const tone = read('tone.css');
  assert.equal(token(tone, '--check-fill', '.tone-orange'), '#0d0c0a');
  assert.equal(token(tone, '--check-fill', '.tone-black')?.toLowerCase(), '#fd6029');
  assert.equal(token(tone, '--control-edge', '.tone-orange'), '#793217', 'a track inside the orange card is a deep brown, not the grey (1.3:1 there)');
  assert.ok(ratio('#793217', '#fd6029') >= 3);
  assert.ok(ratio('#0d0c0a', '#fd6029') >= 3);
  assert.ok(ratio('#fd6029', '#1d1d1f') >= 3);
});
