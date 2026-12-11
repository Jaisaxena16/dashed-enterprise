import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyFocus, mayFollowKeyboardDecision, mayHandOffLostFocus } from '../web/src/panels/needsFocus.ts';

const open = { foreignModalOpen: false };

test('a lost row hands focus on when focus fell to the body or sat inside that row', () => {
  assert.equal(mayHandOffLostFocus({ where: 'none', ...open }, 'n1'), true);
  assert.equal(mayHandOffLostFocus({ where: 'list', activeRowId: 'n1', ...open }, 'n1'), true);
});

test('a lost row never takes focus from a field, the command bar or another row', () => {
  assert.equal(mayHandOffLostFocus({ where: 'elsewhere', ...open }, 'n1'), false);
  assert.equal(mayHandOffLostFocus({ where: 'list', activeRowId: 'n2', ...open }, 'n1'), false);
});

test('nothing moves focus behind an open modal dialog', () => {
  assert.equal(mayHandOffLostFocus({ where: 'none', foreignModalOpen: true }, 'n1'), false);
  assert.equal(mayFollowKeyboardDecision({ where: 'list', foreignModalOpen: true }), false);
});

test('a keyboard decision follows to the next row only while focus is in the list or on the body', () => {
  assert.equal(mayFollowKeyboardDecision({ where: 'list', ...open }), true);
  assert.equal(mayFollowKeyboardDecision({ where: 'none', ...open }), true);
  assert.equal(mayFollowKeyboardDecision({ where: 'elsewhere', ...open }), false);
});

test('classifyFocus reads the active element against the list', () => {
  const doc = { documentElement: {} as unknown } as { documentElement: unknown };
  const body = { ownerDocument: doc } as unknown as Element;
  const row = { dataset: { needRow: 'n7' } } as unknown as HTMLElement;
  const inner = { ownerDocument: doc, closest: () => row } as unknown as Element;
  const field = { ownerDocument: doc, closest: () => null } as unknown as Element;
  const list = { contains: (n: unknown) => n === inner } as unknown as Element;
  assert.deepEqual(classifyFocus(null, list, body), { where: 'none' });
  assert.deepEqual(classifyFocus(body, list, body), { where: 'none' });
  assert.deepEqual(classifyFocus(inner, list, body), { where: 'list', activeRowId: 'n7' });
  assert.deepEqual(classifyFocus(field, list, body), { where: 'elsewhere' });
});
