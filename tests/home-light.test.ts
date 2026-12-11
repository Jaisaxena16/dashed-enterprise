/// <reference lib="dom" />
// Home after the light redesign: the Today strip's numbers
// (agent time counting up live, tokens, the Claude plan limits shown honestly), the chain builder's step checks, the
// chain line through the studio, the 2D figure placed on the 3D figure's geometry, the canvas ignoring its own context
// loss, and the palette itself (no yellow, no dark tokens, contrast). Pure logic; stylesheets are stubbed.
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import type { JobChain, Run, Task } from '../shared/types.ts';
import { contrast } from '../shared/palette.ts';
import { fmtTokens, limitBars, tokensToday, workToday } from '../web/src/home/ops.ts';
import { fx } from './helpers/paths.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
// Variables on purpose: the server type-check includes this file and must not follow these into JSX.
const builderPath = '../web/src/home/ChainBuilder.tsx';
const studioPath = '../web/src/mission/Studio.tsx';
const figPath = '../web/src/mission/Figures3D.tsx';

const NOW = new Date(2026, 11, 2, 15, 0, 0).getTime(); // 3 pm local
const AGO = (min: number) => new Date(NOW - min * 60_000).toISOString();
const MIDNIGHT = new Date(2026, 11, 2, 0, 0, 0).getTime();

function run(over: Partial<Run>): Run {
  return {
    id: over.id ?? `r-${Math.random()}`,
    agentId: 'researcher',
    title: 't',
    prompt: 'p',
    origin: 'manual',
    status: 'done',
    folder: fx('w'),
    outputDir: fx('o'),
    createdAt: AGO(60),
    pick: { skills: [], mcpServers: [], reasons: {}, method: 'core' },
    skillsUsed: [],
    stepCount: 0,
    files: [],
    ...over,
  };
}

test('agent time today: reported turns, the turn running now (live), by agent; yesterday does not count', () => {
  const runs = [
    run({ agentId: 'researcher', startedAt: AGO(50), endedAt: AGO(20), durationMs: 25 * 60_000 }),
    run({ agentId: 'fixer', status: 'working', startedAt: AGO(30), durationMs: 10 * 60_000, turnStartedAt: AGO(5), keepWorking: true }),
    run({ agentId: 'tester', status: 'working', startedAt: AGO(3) }), // an older run with no turn clock
    run({ agentId: 'old', createdAt: new Date(MIDNIGHT - 5 * 3_600_000).toISOString(), startedAt: new Date(MIDNIGHT - 5 * 3_600_000).toISOString(), endedAt: new Date(MIDNIGHT - 4 * 3_600_000).toISOString(), durationMs: 3_600_000 }),
  ];
  const w = workToday(runs, NOW);
  assert.equal(w.live, 2);
  assert.equal(w.ms, (25 + 10 + 5 + 3) * 60_000);
  assert.deepEqual(
    w.byAgent.map((a) => [a.agentId, a.ms / 60_000]),
    [
      ['researcher', 25],
      ['fixer', 15],
      ['tester', 3],
    ],
  );
  // It counts up: a second later, the two live turns add two seconds.
  assert.equal(workToday(runs, NOW + 1000).ms - w.ms, 2000);
});

test('agent time today: a run that began before midnight keeps only the part after it', () => {
  const start = new Date(MIDNIGHT - 2 * 3_600_000).toISOString();
  const end = new Date(MIDNIGHT + 30 * 60_000).toISOString();
  const w = workToday([run({ startedAt: start, createdAt: start, endedAt: end, durationMs: 150 * 60_000 })], NOW);
  assert.equal(w.ms, 30 * 60_000);
});

test('tokens today: summed from runs that worked today, with the cost estimate; none reported is null', () => {
  const t = tokensToday(
    [
      run({ startedAt: AGO(30), endedAt: AGO(10), tokens: { input: 1000, output: 200, cacheRead: 5000, cacheWrite: 300 }, costUsd: 0.12 }),
      run({ status: 'working', startedAt: AGO(5), turnStartedAt: AGO(2), tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } }),
      run({ createdAt: new Date(MIDNIGHT - 3_600_000).toISOString(), startedAt: new Date(MIDNIGHT - 3_600_000).toISOString(), endedAt: new Date(MIDNIGHT - 1_800_000).toISOString(), tokens: { input: 9e6, output: 0, cacheRead: 0, cacheWrite: 0 } }),
    ],
    NOW,
  );
  assert.equal(t.input, 1010);
  assert.equal(t.output, 205);
  assert.equal(t.total, 1010 + 205 + 5000 + 300);
  assert.equal(t.runs, 2);
  assert.equal(t.cost, 0.12);
  assert.deepEqual(t.byAgent, [{ agentId: t.byAgent[0].agentId, total: 6515 }], 'tokens per agent, yesterday left out');
  assert.equal(t.byAgent.reduce((s, a) => s + a.total, 0), t.total, 'the agents add up to the total');
  assert.equal(tokensToday([run({ startedAt: AGO(3) })], NOW).cost, null);
  assert.deepEqual(fmtTokens(950), { value: 950, text: '950', unit: '' });
  assert.equal(fmtTokens(45_200).text + fmtTokens(45_200).unit, '45.2k');
  assert.equal(fmtTokens(3_456_000).text + fmtTokens(3_456_000).unit, '3.46M');
});

test('limits: a percent only when Claude Code sent one; amber near, red at; "not reported" until then; a passed reset is not shown as used', () => {
  const clock = (iso: string) => new Date(iso).toISOString().slice(11, 16);
  const none = limitBars(undefined, NOW, clock);
  assert.deepEqual(
    none.map((b) => [b.key, b.tone]),
    [
      ['five_hour', 'unknown'],
      ['seven_day', 'unknown'],
    ],
  );
  assert.match(none[0].text, /Not reported yet/);
  const at = AGO(1);
  const soon = new Date(NOW + 2 * 3_600_000).toISOString();
  const bars = limitBars(
    {
      limits: {
        five_hour: { status: 'allowed', utilization: 42, resetsAt: soon, at },
        seven_day: { status: 'allowed_warning', resetsAt: soon, at },
        seven_day_opus: { status: 'rejected', utilization: 100, resetsAt: soon, at },
      },
    },
    NOW,
    clock,
  );
  assert.deepEqual(
    bars.map((b) => [b.key, b.tone, b.pct]),
    [
      ['five_hour', 'ok', 42],
      ['seven_day', 'near', undefined],
      ['seven_day_opus', 'at', 100],
    ],
  );
  assert.match(bars[0].text, /^42% used\. Resets /);
  assert.match(bars[1].text, /^Close to the limit/);
  const near = limitBars({ limits: { five_hour: { status: 'allowed', utilization: 80, at } } }, NOW, clock);
  assert.equal(near[0].tone, 'near', '75 percent or more is amber even without a warning');
  const passed = limitBars({ limits: { five_hour: { status: 'rejected', utilization: 100, resetsAt: AGO(10), at: AGO(30) } } }, NOW, clock);
  assert.equal(passed[0].tone, 'ok');
  assert.equal(passed[0].pct, 0, 'a window that has reset shows 0%, never a blank bar');
  assert.match(passed[0].text, /^0% used. Reset at .+. Updates on the next reading$/);
  const old = limitBars({ rateLimit: { status: 'rejected', resetsAt: soon } }, NOW, clock);
  assert.equal(old[0].tone, 'at', 'older state: only the overall status is known');
});

test('the chain builder: each step needs an agent and something to do; "wait for my OK" never applies to step 1', async () => {
  const { builtSteps } = (await import(builderPath)) as {
    builtSteps: (d: unknown[], t: Task[]) => { steps?: { agentId: string; prompt: string; taskId?: string; title?: string; confirm?: boolean }[]; why?: string };
  };
  const tasks = [{ id: 'task-1', source: 'notion', title: 'Fix the booking flow', description: 'It double books.', status: 'In Progress' }] as Task[];
  const d = (over: object) => ({ key: 1, agentId: 'fixer', mode: 'words', prompt: 'Do it', taskId: '', confirm: false, ...over });
  assert.match(builtSteps([], tasks).why ?? '', /at least one step/);
  assert.match(builtSteps([d({ agentId: '' })], tasks).why ?? '', /Pick an agent for step 1/);
  assert.match(builtSteps([d({}), d({ prompt: '  ' })], tasks).why ?? '', /Say what step 2/);
  assert.match(builtSteps([d({ mode: 'task', taskId: 'nope' })], tasks).why ?? '', /Pick a task for step 1/);
  const ok = builtSteps([d({ confirm: true }), d({ agentId: 'tester', mode: 'task', taskId: 'task-1', confirm: true })], tasks);
  assert.deepEqual(ok.steps, [
    { agentId: 'fixer', prompt: 'Do it' },
    { agentId: 'tester', prompt: 'Fix the booking flow\n\nIt double books.', title: 'Fix the booking flow', taskId: 'task-1', confirm: true },
  ]);
});

test('the chain line: one point per hop under the figures, in step order; a repeat agent adds no hop; unknown agents are skipped', async () => {
  const { chainPoints } = (await import(studioPath)) as { chainPoints: (c: Pick<JobChain, 'steps'>, cellOf: (id: string) => { x: number; y: number } | undefined) => { x: number; y: number; steps: number[] }[] };
  const at: Record<string, { x: number; y: number }> = { a: { x: 100, y: 300 }, b: { x: 400, y: 300 }, c: { x: 250, y: 600 } };
  const steps = ['a', 'b', 'b', 'gone', 'c', 'a'].map((agentId) => ({ agentId, prompt: 'x' }));
  const pts = chainPoints({ steps }, (id) => at[id]);
  assert.deepEqual(
    pts.map((p) => [p.x, p.y, p.steps]),
    [
      [100, 300, [0]],
      [400, 300, [1, 2]],
      [250, 600, [4]],
      [100, 300, [5]],
    ],
  );
});

test('the 2D figure sits exactly where the 3D figure stands: body centre on baseX, feet on baseY', async () => {
  const { flatBox } = (await import(studioPath)) as { flatBox: (cell: { x: number; y: number; baseX: number; baseY: number; scale: number }, stageTop: number, inset?: number) => { left: number; top: number; width: number; height: number } };
  const cell = { x: 200, y: 50, baseX: 330, baseY: 260, scale: 120 };
  const stageTop = 10;
  const b = flatBox(cell, stageTop);
  // In cell coordinates: the button starts 8 px in and stageTop down. x 11 of 21 and y 13 of 15 are the body centre and the feet.
  assert.ok(Math.abs(8 + b.left + (11 / 21) * b.width - (cell.baseX - cell.x)) < 1e-9);
  assert.ok(Math.abs(stageTop + b.top + (13 / 15) * b.height - (cell.baseY - cell.y)) < 1e-9);
  assert.equal(b.width, 21 * 12);
  assert.equal(b.height, 15 * 12);
});

test('the canvas ignores the context loss of its own unmount (the figures-break bug), and still reports a real one', async () => {
  const { isRealContextLoss } = (await import(figPath)) as { isRealContextLoss: (c: { isConnected: boolean }, disposed: boolean) => boolean };
  assert.equal(isRealContextLoss({ isConnected: false }, false), false, 'react-three-fiber removed the canvas, then forced the loss');
  assert.equal(isRealContextLoss({ isConnected: true }, true), false, 'unmounting');
  assert.equal(isRealContextLoss({ isConnected: true }, false), true, 'a GPU reset while showing');
  // And a hidden Home keeps its last real size, so the canvas is not torn down when another page shows.
  const src = readFileSync(new URL('../web/src/mission/Studio.tsx', import.meta.url), 'utf8');
  assert.match(src, /if \(w === 0 \|\| h === 0\) return;/);
});

// ---------------------------------------------------------------- the palette

const WEB = new URL('../web/src/', import.meta.url);
function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'floor') out.push(...files(p, ext)); // the 3D floor is not mounted
    } else if (ext.test(name)) out.push(p);
  }
  return out;
}

test('no yellow and no dark theme left: the old signal yellow, graphite page and dark switches are gone', () => {
  const root = fileURLToPath(WEB);
  const all = files(root, /\.(css|tsx?|html)$/);
  const bad: string[] = [];
  for (const f of all) {
    const src = readFileSync(f, 'utf8');
    for (const re of [/#f5c518/i, /245[ ,]+197[ ,]+24/, /#ffd43b/i, /#ffd23d/i, /#e3b50f/i, /#0b0d11/i, /#13161b/i, /#181c22/i, /data-theme/, /color-scheme:\s*dark/]) {
      if (re.test(src)) bad.push(`${path.basename(f)} ${re}`);
    }
  }
  assert.deepEqual(bad, []);
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(html, /<meta name="color-scheme" content="light" \/>/);
  assert.match(html, /<meta name="theme-color" content="#eceae6" \/>/);
});

/** An rgba colour laid over an opaque one, as the browser paints it. */
function over(fg: string, alpha: number, bg: string): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [a, b] = [p(fg), p(bg)];
  return '#' + a.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}

test('the palette passes: ink and captions on the page and on white, orange text, and every text on the orange and black cards', () => {
  const pairs: [string, string, number][] = [
    ['#0d0c0a', '#eceae6', 4.5],
    ['#6b6964', '#eceae6', 4.5],
    ['#65635f', '#ffffff', 4.5],
    ['#c33402', '#ffffff', 4.5],
    ['#c33402', '#eceae6', 4.5],
    ['#c33402', '#f5f3ef', 4.5], // failed: the deep orange on the grey well
    ['#fd6029', '#ffffff', 3],
    // The orange card: ink words, ink captions at 80 percent, white only for the big figure and graphics (3:1).
    ['#0d0c0a', '#fd6029', 4.5],
    [over('#0d0c0a', 0.8, '#fd6029'), '#fd6029', 4.5],
    ['#ffffff', '#fd6029', 3],
    [over('#0d0c0a', 0.55, '#fd6029'), '#fd6029', 3], // the dimmed decimals of the big figure
    // The black card: white words, captions at 66 percent, the orange as text and graphics.
    ['#ffffff', '#1d1d1f', 4.5],
    [over('#ffffff', 0.66, '#1d1d1f'), '#1d1d1f', 4.5],
    [over('#ffffff', 0.84, '#1d1d1f'), '#1d1d1f', 4.5],
    ['#fd6029', '#1d1d1f', 4.5],
    // White buttons with ink text inside both cards; the black chip (done badge, chosen day) with white text.
    ['#0d0c0a', '#ffffff', 4.5],
  ];
  for (const [fg, bg, min] of pairs) assert.ok(contrast(fg, bg) >= min, `${fg} on ${bg}: ${contrast(fg, bg).toFixed(2)}`);
  const theme = readFileSync(new URL('../web/src/theme.css', import.meta.url), 'utf8');
  assert.match(theme, /--sl-accent: #fd6029;/);
  assert.match(theme, /--sl-page: #eceae6;/);
  assert.match(theme, /color-scheme: light;/);
});

// ---------------------------------------------------------------- the card colour mix (orange and black, no other hue)

/** True when a colour is a warm grey (low chroma) or in the orange family; false for any other hue. */
function onPalette(r: number, g: number, b: number): boolean {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const c = (mx - mn) / 255;
  if (c < 0.05) return true;
  let h = 0;
  if (mx === r) h = (((g - b) / (mx - mn)) % 6) * 60;
  else if (mx === g) h = ((b - r) / (mx - mn) + 2) * 60;
  else h = ((r - g) / (mx - mn) + 4) * 60;
  if (h < 0) h += 360;
  return h >= 8 && h <= 26;
}

function offPalette(src: string): string[] {
  const out: string[] = [];
  const re = /#([0-9a-f]{6}|[0-9a-f]{3})\b|rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/gi;
  for (const m of src.matchAll(re)) {
    let r: number, g: number, b: number;
    if (m[1]) {
      const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1];
      [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    } else [r, g, b] = [Number(m[2]), Number(m[3]), Number(m[4])];
    if (!onPalette(r, g, b)) out.push(m[0]);
  }
  return out;
}

test('the palette check itself: it passes the orange, the black, white and the greys, and catches lavender, blue, green, yellow and red', () => {
  assert.deepEqual(offPalette('#fd6029 #c33402 #f05b26 #ff8656 #fde4dc #1d1d1f #0d0c0a #ffffff #eceae6 #6b6964 #d97757 rgb(253 96 41 / 0.2)'), []);
  assert.deepEqual(offPalette('#beb8f8 #e8e9fd #2f6bff #4f7863 #b7791f #c8283d #f2c64e rgb(79 120 99 / 0.3)'), ['#beb8f8', '#e8e9fd', '#2f6bff', '#4f7863', '#b7791f', '#c8283d', '#f2c64e', 'rgb(79 120 99']);
});

test('no other hue in the tokens or anywhere in the live interface: only orange, black, white and warm greys', () => {
  const theme = readFileSync(new URL('../web/src/theme.css', import.meta.url), 'utf8');
  const tone = readFileSync(new URL('../web/src/tone.css', import.meta.url), 'utf8');
  assert.deepEqual(offPalette(theme), [], 'theme.css tokens');
  assert.deepEqual(offPalette(tone), [], 'tone.css');
  const root = fileURLToPath(WEB);
  const bad: string[] = [];
  for (const f of files(root, /\.(css|tsx?|html)$/)) {
    if (/[\\/]portraits[\\/]/.test(f)) continue; // not mounted, like the floor
    let src = readFileSync(f, 'utf8').replace(/React #185/g, '');
    // The one sanctioned exception (owner, 2026-12-03): each 3D figure's accessory has its own colour so agents are
    // told apart. Only the `color:` entries of FIGURE_LOOKS in mission/figure.ts are exempt; nothing else in that file is.
    if (/[\\/]mission[\\/]figure\.ts$/.test(f)) src = src.replace(/, color: '#[0-9A-Fa-f]{6}' \}/g, ' }');
    // The same exception for the accessory colours the agent editor offers: only the block between the two markers.
    if (/[\\/]mission[\\/]figure\.ts$/.test(f)) src = src.replace(/\/\/ accessory-palette:start[\s\S]*?\/\/ accessory-palette:end/, '');
    for (const c of offPalette(src)) bad.push(`${path.relative(root, f)} ${c}`);
  }
  assert.deepEqual(bad, []);
});

test('every page has its one orange card and its one black card', () => {
  const read = (p: string) => readFileSync(new URL(`../web/src/${p}`, import.meta.url), 'utf8');
  // The page hero (Tasks, Agents, Runs, Requests, Sessions) is the orange card.
  assert.match(read('panels/vwKit.tsx'), /cx\('vw-hero', 'tone-orange', className\)/);
  const black: [string, RegExp][] = [
    ['home/TodayStrip.tsx', /td-tile td-tile--tokens tone-black/],
    ['panels/TasksView.tsx', /label="Waiting"[^\n]*card="black"/],
    ['panels/AgentsView.tsx', /label="Waiting for you"[^\n]*card="black"/],
    ['panels/RunsView.tsx', /rn-card tone-black/],
    ['panels/RequestsView.tsx', /rq-card rq-card--wide tone-black/],
    ['panels/SessionsView.tsx', /label="Working now"[^\n]*card="black"/],
    ['panels/SettingsView.tsx', /vw-panel tone-black/],
  ];
  for (const [f, re] of black) {
    const src = read(f);
    assert.match(src, re, f);
    assert.equal((src.match(/tone-black|card="black"/g) ?? []).length, 1, `${f}: exactly one black card`);
  }
  assert.match(read('home/TodayStrip.tsx'), /td-tile td-tile--work tone-orange/);
  for (const f of ['panels/TasksView.tsx', 'panels/AgentsView.tsx', 'panels/RunsView.tsx', 'panels/RequestsView.tsx', 'panels/SessionsView.tsx']) {
    assert.doesNotMatch(read(f), /tone-orange/, `${f}: the page hero is the only orange card`);
  }
});
