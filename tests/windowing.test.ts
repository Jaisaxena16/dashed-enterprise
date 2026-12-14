// PERF-01: the windowing maths. The spacers must add up to the same height as the full list, whatever is drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeWindow, scrollTopFor } from '../web/src/ui/windowing.ts';

const heights = (n: number, h = 100) => (i: number) => (i < n ? h : 0);

/** The height the drawn rows and the spacers take, with `gap` between every two children: must equal the whole list. */
function laidOut(r: ReturnType<typeof computeWindow>, h: (i: number) => number, gap: number): number {
  const kids: number[] = [];
  for (const s of r.segments) {
    if (s.pad) kids.push(s.pad);
    for (let i = s.start; i < s.end; i++) kids.push(h(i));
  }
  if (r.tail) kids.push(r.tail);
  return kids.reduce((a, b) => a + b, 0) + Math.max(0, kids.length - 1) * gap;
}

test('draws the rows near the viewport and stands spacers in for the rest, at the exact full height', () => {
  const h = heights(500, 120);
  for (const gap of [0, 12]) {
    for (const scrollTop of [0, 3000, 31000, 60000]) {
      const r = computeWindow({ count: 500, heightOf: h, gap, scrollTop, viewport: 800, overscan: 400 });
      assert.equal(laidOut(r, h, gap), r.total, `gap ${gap}, scrollTop ${scrollTop}`);
      assert.ok(r.drawn < 30, `only a few rows drawn, got ${r.drawn}`);
      const first = r.segments[0].start;
      const lastRow = r.segments[r.segments.length - 1].end - 1;
      assert.ok(r.offsets[first] <= scrollTop + 1 || first === 0, 'the first drawn row reaches the top of the view');
      assert.ok(r.offsets[lastRow + 1] >= Math.min(scrollTop + 800, r.total) - gap, 'the drawn rows reach the bottom of the view');
    }
  }
});

test('a short list is drawn whole, an empty one draws nothing', () => {
  const r = computeWindow({ count: 5, heightOf: heights(5), gap: 12, scrollTop: 0, viewport: 800, overscan: 300 });
  assert.equal(r.drawn, 5);
  assert.equal(r.tail, 0);
  assert.equal(r.segments[0].pad, 0);
  const none = computeWindow({ count: 0, heightOf: heights(0), gap: 12, scrollTop: 0, viewport: 800, overscan: 300 });
  assert.deepEqual(none.segments, []);
  assert.equal(none.total, 0);
});

test('pinned rows stay drawn wherever they are, in their own run, and the height still adds up', () => {
  const h = (i: number) => 80 + (i % 7) * 10;
  const r = computeWindow({ count: 300, heightOf: h, gap: 12, scrollTop: 10000, viewport: 700, overscan: 300, pinned: [3, 299, 150] });
  const drawn = new Set<number>();
  for (const s of r.segments) for (let i = s.start; i < s.end; i++) drawn.add(i);
  for (const p of [3, 299, 150]) assert.ok(drawn.has(p), `row ${p} is drawn`);
  assert.equal(laidOut(r, h, 12), r.total);
  assert.equal(r.tail, 0, 'the last row is drawn, so nothing follows it');
  for (let i = 1; i < r.segments.length; i++) assert.ok(r.segments[i].start > r.segments[i - 1].end, 'runs do not touch');
});

test('a pinned row inside the window changes nothing, and bad pins are ignored', () => {
  const base = computeWindow({ count: 100, heightOf: heights(100), gap: 12, scrollTop: 2000, viewport: 700, overscan: 300 });
  const pinned = computeWindow({ count: 100, heightOf: heights(100), gap: 12, scrollTop: 2000, viewport: 700, overscan: 300, pinned: [base.segments[0].start + 1, -1, 1000, 2.5] });
  assert.deepEqual(pinned.segments, base.segments);
});

test('rows of different heights: the window follows the real offsets', () => {
  const h = (i: number) => (i % 2 ? 300 : 60);
  const r = computeWindow({ count: 200, heightOf: h, gap: 12, scrollTop: 5000, viewport: 600, overscan: 0 });
  const s = r.segments[0];
  assert.ok(r.offsets[s.start] <= 5000 && r.offsets[s.start + 1] - 12 > 5000, 'the first drawn row is the one under the top edge');
  assert.equal(laidOut(r, h, 12), r.total);
});

test('scrollTopFor moves the least that shows the whole row', () => {
  const offsets = [0, 112, 224, 336, 448]; // 4 rows of 100 with a gap of 12
  assert.equal(scrollTopFor(offsets, 12, 1, 0, 300), 0, 'already in view');
  assert.equal(scrollTopFor(offsets, 12, 3, 0, 300), 336 + 100 + 8 - 300, 'scrolls down just enough');
  assert.equal(scrollTopFor(offsets, 12, 0, 150, 300), 0, 'scrolls up to the top');
});
