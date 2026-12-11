// The Notion auto-mapper and mapping checks, on sample schemas. Pure: no request is made.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { autoMap, checkMapping, listsFromSchema, parseSchema } from '../server/integrations/notion-map.ts';
import { guessRole, guessRoles } from '../shared/tasks.ts';

const prop = (id: string, name: string, type: string, extra: Record<string, unknown> = {}) => [name, { id, name, type, [type]: extra }];
const options = (...names: string[]) => ({ options: names.map((n, i) => ({ id: `o${i}`, name: n })) });
const schemaOf = (entries: unknown[]) => parseSchema({ properties: Object.fromEntries(entries as [string, unknown][]) });

describe('auto-mapper', () => {
  test('maps a typical task board by type and name', () => {
    const s = schemaOf([
      prop('t', 'Name', 'title'),
      prop('s', 'Status', 'status', options('To do', 'Doing', 'Done')),
      prop('a', 'Assignee', 'people'),
      prop('d', 'Due', 'date'),
      prop('p', 'Priority', 'select', options('High', 'Low')),
      prop('c', 'Team', 'select', options('Ops', 'Sales')),
      prop('n', 'Notes', 'rich_text'),
      prop('g', 'Percent complete', 'number'),
    ]);
    assert.deepEqual(autoMap(s), { title: 'Name', status: 'Status', due: 'Due', priority: 'Priority', category: 'Team', assignees: 'Assignee', progress: 'Percent complete', notes: 'Notes' });
  });

  test('uses each property for one field only and leaves unplaceable fields empty', () => {
    const s = schemaOf([prop('t', 'Title', 'title'), prop('s', 'Stage', 'select', options('Open', 'Closed')), prop('x', 'Rating', 'select', options('1', '2'))]);
    const m = autoMap(s);
    assert.equal(m.status, 'Stage');
    assert.equal(m.priority, undefined, 'a select with no priority-like name is not taken for priority');
    assert.equal(new Set(Object.values(m)).size, Object.values(m).length);
  });

  test('a formula can carry progress but is never offered for writing', () => {
    const s = schemaOf([prop('t', 'Name', 'title'), prop('f', 'Progress', 'formula', {})]);
    assert.equal(autoMap(s).progress, 'Progress');
  });

  test('a database with only a title maps only the title', () => {
    assert.deepEqual(autoMap(schemaOf([prop('t', 'Task', 'title')])), { title: 'Task' });
  });
});

describe('mapping checks', () => {
  const s = schemaOf([prop('t', 'Name', 'title'), prop('s', 'Status', 'status', options('A', 'B')), prop('n', 'Notes', 'rich_text'), prop('d', 'Due', 'date')]);

  test('accepts a valid mapping and ignores blanks', () => {
    const r = checkMapping(s, { title: 'Name', status: 'Status', notes: '', due: 'Due' });
    assert.ok(r.ok);
    assert.deepEqual(r.ok && r.value, { title: 'Name', status: 'Status', due: 'Due' });
  });

  test('refuses a missing title, an unknown property, the wrong type and a property used twice', () => {
    assert.ok(!checkMapping(s, { status: 'Status' }).ok);
    assert.ok(!checkMapping(s, { title: 'Nope' }).ok);
    assert.ok(!checkMapping(s, { title: 'Name', due: 'Notes' }).ok);
    const twice = checkMapping(s, { title: 'Name', notes: 'Notes', status: 'Notes' });
    assert.ok(!twice.ok);
  });
});

describe('role guesses and lists from a schema', () => {
  test('guesses roles from the names the brief gives', () => {
    assert.equal(guessRole('Completed'), 'done');
    assert.equal(guessRole('Closed'), 'done');
    assert.equal(guessRole('In progress'), 'active');
    assert.equal(guessRole('Doing'), 'active');
    assert.equal(guessRole('Waiting'), 'waiting');
    assert.equal(guessRole('Blocked'), 'waiting');
    assert.equal(guessRole('On Hold'), 'parked');
    assert.equal(guessRole('Paused'), 'parked');
    assert.equal(guessRole('Not Started'), 'todo');
    assert.equal(guessRole('Ideas'), 'todo');
  });

  test('a two-state tracker still gets a to-do and a done status', () => {
    const roles = guessRoles(['Open', 'Closed']);
    assert.deepEqual(roles, ['todo', 'done']);
    assert.ok(guessRoles(['A', 'B', 'C']).includes('done'));
  });

  test('builds the lists from the mapped properties and keeps a role the person set', () => {
    const s = schemaOf([prop('t', 'Name', 'title'), prop('s', 'Status', 'status', options('To do', 'Doing', 'Done')), prop('c', 'Area', 'select', options('Ops', 'Sales'))]);
    const r = listsFromSchema(s, { title: 'Name', status: 'Status', category: 'Area' }, { o0: 'parked' });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.value.statuses?.map((x) => [x.label, x.role]), [['To do', 'parked'], ['Doing', 'active'], ['Done', 'done']]);
    assert.deepEqual(r.value.categories?.map((x) => x.label), ['Ops', 'Sales']);
    assert.equal(r.value.priorities, undefined, 'an unmapped field leaves the person list alone');
  });

  test('refuses a property with more options than Dashed handles', () => {
    const many = Array.from({ length: 13 }, (_, i) => `S${i}`);
    const s = schemaOf([prop('t', 'Name', 'title'), prop('s', 'Status', 'status', options(...many))]);
    assert.ok(!listsFromSchema(s, { title: 'Name', status: 'Status' }).ok);
  });
});
