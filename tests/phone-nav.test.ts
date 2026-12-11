// The phone layout: which tab lights for each page, what the More sheet holds, the order of
// "Who is working" on a phone's Home, the elapsed words, the 3D studio switch kept per phone, the breakpoints, and the
// Add to Home Screen wiring (manifest, icons, meta tags, the server's MIME type). Pure logic and file checks only;
// the layout itself is checked in the browser with real taps (session scratchpad phone/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  COMPACT_QUERY,
  MORE_ITEMS,
  MORE_VIEWS,
  PHONE_QUERY,
  PHONE_TABS,
  crewGroups,
  elapsedWord,
  freeLabel,
  phoneTabFor,
  readStudio3D,
  tabTarget,
  writeStudio3D,
  type CrewMember,
  type PageView,
} from '../web/src/phone/nav.ts';

const ALL: PageView[] = ['home', 'tasks', 'agents', 'runs', 'requests', 'sessions', 'settings'];

test('the tab bar: Home, Tasks, Runs, Requests and More, in that order', () => {
  assert.deepEqual(
    PHONE_TABS.map((t) => t.id),
    ['home', 'tasks', 'runs', 'requests', 'more'],
  );
  assert.deepEqual(
    PHONE_TABS.map((t) => t.label),
    ['Home', 'Tasks', 'Runs', 'Requests', 'More'],
  );
});

test('every page lights exactly one tab: its own, or More for the pages listed in the More sheet', () => {
  assert.equal(phoneTabFor('home'), 'home');
  assert.equal(phoneTabFor('tasks'), 'tasks');
  assert.equal(phoneTabFor('runs'), 'runs');
  assert.equal(phoneTabFor('requests'), 'requests');
  for (const v of ['agents', 'sessions', 'settings'] as const) assert.equal(phoneTabFor(v), 'more', v);
  // Each page is reachable: straight from its tab, or from a More item.
  for (const v of ALL) {
    const tab = phoneTabFor(v);
    if (tab === 'more') assert.ok(MORE_VIEWS.includes(v), `${v} is in the More sheet`);
    else assert.equal(tabTarget(tab), v);
  }
});

test('More opens the sheet, not a page', () => {
  assert.equal(tabTarget('more'), undefined);
});

test('the More sheet: Agents, Sessions, Settings, New agent, New chain, Add a device; no keyboard shortcuts on a phone', () => {
  assert.deepEqual(
    MORE_ITEMS.map((i) => i.label),
    ['Agents', 'Sessions', 'Settings', 'New agent', 'New chain', 'Add a device'],
  );
  assert.ok(!MORE_ITEMS.some((i) => /shortcut|keyboard/i.test(`${i.label} ${i.hint}`)));
  assert.equal(new Set(MORE_ITEMS.map((i) => i.id)).size, MORE_ITEMS.length, 'ids are unique');
  for (const i of MORE_ITEMS) assert.ok(i.hint.length > 0 && !/—/.test(i.hint), `${i.label} has a plain hint`);
});

test('who is working: needs you, then working, stopped, queued; the longest running first; free agents folded', () => {
  const m = (agentId: string, state: CrewMember['state'], startedAt?: number): CrewMember => ({ agentId, state, startedAt });
  const { busy, free } = crewGroups([
    m('chief', 'idle'),
    m('fixer', 'working', 300),
    m('tester', 'queued'),
    m('builder', 'needs', 500),
    m('researcher', 'working', 100),
    m('auditor', 'stopped', 50),
    m('reviewer', 'idle'),
    m('marketer', 'needs', 200),
  ]);
  assert.deepEqual(
    busy.map((x) => x.agentId),
    ['marketer', 'builder', 'researcher', 'fixer', 'auditor', 'tester'],
  );
  assert.deepEqual(
    free.map((x) => x.agentId),
    ['chief', 'reviewer'],
  );
});

test('who is working: equal states with no start time keep the roster order, so rows never jump about', () => {
  const list = ['a', 'b', 'c', 'd'].map((id) => ({ agentId: id, state: 'queued' as const }));
  assert.deepEqual(
    crewGroups(list).busy.map((x) => x.agentId),
    ['a', 'b', 'c', 'd'],
  );
  assert.deepEqual(crewGroups([]), { busy: [], free: [] });
  assert.equal(freeLabel(9), 'Free (9)');
});

test('elapsed words: seconds for the first minute, then minutes, then hours and minutes', () => {
  const now = 10_000_000;
  assert.equal(elapsedWord(undefined, now), '');
  assert.equal(elapsedWord(Number.NaN, now), '');
  assert.equal(elapsedWord(now - 45_000, now), '45 s');
  assert.equal(elapsedWord(now - 12 * 60_000, now), '12 min');
  assert.equal(elapsedWord(now - (2 * 60 + 5) * 60_000, now), '2 h 05 min');
  assert.equal(elapsedWord(now + 5_000, now), '0 s', 'a clock a little ahead never shows a negative time');
});

test('the 3D studio on a phone is off unless turned on, and blocked storage never throws', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(readStudio3D(storage), false);
  writeStudio3D(storage, true);
  assert.equal(readStudio3D(storage), true);
  writeStudio3D(storage, false);
  assert.equal(readStudio3D(storage), false);
  const blocked = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(readStudio3D(blocked), false);
  assert.doesNotThrow(() => writeStudio3D(blocked, true));
  assert.equal(readStudio3D(undefined), false);
});

test('breakpoints: phones below 768 px, the touch shell below 1024 px; desktop and ultrawide are never matched', () => {
  const max = (q: string) => Number(/max-width:\s*([\d.]+)px/.exec(q)?.[1]);
  assert.equal(max(PHONE_QUERY), 767.98);
  assert.equal(max(COMPACT_QUERY), 1023.98);
  assert.ok(max(COMPACT_QUERY) < 1280, 'the owner\'s 1280 to 3840 px screens keep the desktop layout');
  // Every phone rule sits inside one of these two queries (phone.css), apart from the hidden-by-default Back button.
  const css = readFileSync(new URL('../web/src/phone/phone.css', import.meta.url), 'utf8');
  const outside = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@media \(max-width: (1023|767)\.98px\) \{[\s\S]*?\n\}/g, '')
    .replace(/\.drawer__back \{\s*display: none;\s*\}/, '')
    .trim();
  assert.equal(outside, '', 'no phone rule leaks to wider screens');
});

test('Add to Home Screen: the manifest, its icons, the iOS meta tags, viewport-fit and the manifest MIME type', () => {
  const manifest = JSON.parse(readFileSync(new URL('../web/public/manifest.webmanifest', import.meta.url), 'utf8')) as {
    display: string;
    start_url: string;
    background_color: string;
    icons: { src: string; sizes: string; purpose?: string }[];
  };
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/', 'never a launch link with its token');
  assert.equal(manifest.background_color, '#eceae6');
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  for (const i of manifest.icons) assert.ok(existsSync(new URL(`../web/public${i.src}`, import.meta.url)), i.src);
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png" \/>/);
  assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
  assert.match(html, /name="apple-mobile-web-app-status-bar-style"/);
  assert.match(html, /viewport-fit=cover/);
  const http = readFileSync(new URL('../server/http.ts', import.meta.url), 'utf8');
  assert.match(http, /'\.webmanifest': 'application\/manifest\+json'/);
  assert.match(http, /'\.png': 'image\/png'/);
});
