/// <reference lib="dom" />
// The schedule edit form as it renders. The built-in briefing's form shows its time and days and no empty "When" row
// (QA saw a bare label there with nothing under it). Stylesheets are stubbed so the .tsx module loads.
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { blankForm } from '../web/src/panels/scheduleForm.ts';

// The test runner compiles JSX the classic way (the root tsconfig sets no jsx), so React must be in scope.
(globalThis as { React?: unknown }).React = React;
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
// A variable on purpose: the server type-check includes this file and must not follow it into JSX.
const dialogPath = '../web/src/panels/SchedulesDialog.tsx';
const { ScheduleFields } = (await import(dialogPath)) as { ScheduleFields: (p: Record<string, unknown>) => unknown };

const render = (builtin: boolean): string => renderToStaticMarkup(createElement(ScheduleFields as never, { form: blankForm(), set: () => undefined, errors: {}, builtin }));

test('the built-in briefing form has no empty "When" field, only its time and days', () => {
  const html = render(true);
  assert.doesNotMatch(html, />When</, 'no bare When label');
  assert.match(html, /id="sch-time"/, 'the time is there');
  assert.match(html, />Days</, 'and the days');
});

test('a schedule of your own still chooses its kind under "When"', () => {
  const html = render(false);
  assert.match(html, /for="sch-kind"[^>]*>When</);
});
