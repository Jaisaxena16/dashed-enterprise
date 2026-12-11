// The file-attach control's rules (web/src/ui/attachLogic.ts): chip states, which ids go with a request, icons, sizes.
// The paperclip, drop and paste on the real page are checked in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Upload } from '../shared/types.ts';
import {
  MAX_ATTACHMENTS,
  attachmentsField,
  chipsFromIds,
  chipsReducer,
  fileCountLabel,
  guessKind,
  idsChanged,
  isUploading,
  kindIcon,
  pastedName,
  pasteAttachesFiles,
  readyIds,
  sizeLabel,
  taskFilesPatch,
  tooLargeMessage,
  uploadLimitMb,
  type Chip,
} from '../web/src/ui/attachLogic.ts';

const chip = (key: string, over: Partial<Chip> = {}): Chip => ({ key, name: `${key}.txt`, size: 10, kind: 'text', status: 'uploading', progress: 0, origin: 'pick', ...over });
const upload = (id: string, name = 'plan.docx', kind: Upload['kind'] = 'office'): Upload => ({ id, name, size: 2048, type: 'application/octet-stream', kind, createdAt: '2026-12-09T00:00:00.000Z' });

test('a chip goes uploading, then ready with the server name, size and id', () => {
  let s = chipsReducer([], { type: 'add', chips: [chip('a')] });
  assert.equal(isUploading(s), true);
  s = chipsReducer(s, { type: 'progress', key: 'a', progress: 0.4 });
  assert.equal(s[0].progress, 0.4);
  s = chipsReducer(s, { type: 'progress', key: 'a', progress: 0.2 });
  assert.equal(s[0].progress, 0.4, 'progress never moves backwards');
  s = chipsReducer(s, { type: 'done', key: 'a', upload: upload('up_1', 'cleaned.docx') });
  assert.deepEqual([s[0].status, s[0].id, s[0].name, s[0].progress], ['ready', 'up_1', 'cleaned.docx', 1]);
  assert.equal(isUploading(s), false);
});

test('a failed chip keeps the server sentence, is not uploading, and goes back to uploading on retry', () => {
  let s = chipsReducer([], { type: 'add', chips: [chip('a')] });
  s = chipsReducer(s, { type: 'fail', key: 'a', error: 'That file is larger than the 500 MB limit.' });
  assert.equal(s[0].status, 'error');
  assert.equal(s[0].error, 'That file is larger than the 500 MB limit.');
  assert.equal(isUploading(s), false, 'an error does not hold the submit button');
  s = chipsReducer(s, { type: 'retry', key: 'a' });
  assert.deepEqual([s[0].status, s[0].progress, s[0].error], ['uploading', 0, undefined]);
  // retry only applies to an error chip
  const ready = chipsReducer(s, { type: 'done', key: 'a', upload: upload('up_2') });
  assert.equal(chipsReducer(ready, { type: 'retry', key: 'a' })[0].status, 'ready');
});

test('only ready ids go into the request, in order, and the field is left out when there are none', () => {
  let s = chipsReducer([], { type: 'add', chips: [chip('a'), chip('b'), chip('c')] });
  assert.equal(attachmentsField(s), undefined);
  s = chipsReducer(s, { type: 'done', key: 'c', upload: upload('up_c') });
  s = chipsReducer(s, { type: 'done', key: 'a', upload: upload('up_a') });
  s = chipsReducer(s, { type: 'fail', key: 'b', error: 'x' });
  assert.deepEqual(readyIds(s), ['up_a', 'up_c']);
  assert.deepEqual(attachmentsField(s), ['up_a', 'up_c']);
});

test('removing a chip drops only that chip; reset empties or replaces the list', () => {
  let s = chipsReducer([], { type: 'add', chips: [chip('a'), chip('b')] });
  s = chipsReducer(s, { type: 'remove', key: 'a' });
  assert.deepEqual(s.map((c) => c.key), ['b']);
  assert.deepEqual(chipsReducer(s, { type: 'reset' }), []);
  assert.deepEqual(chipsReducer(s, { type: 'reset', chips: [chip('z')] }).map((c) => c.key), ['z']);
});

test('the list never grows past 20 files', () => {
  const many = Array.from({ length: 25 }, (_, i) => chip(`k${i}`));
  assert.equal(chipsReducer([], { type: 'add', chips: many }).length, MAX_ATTACHMENTS);
  const full = chipsReducer([], { type: 'add', chips: many.slice(0, 20) });
  assert.equal(chipsReducer(full, { type: 'add', chips: [chip('extra')] }).length, 20);
});

test('a task starts with ready chips for the uploads that exist; an id with no upload is dropped quietly', () => {
  const chips = chipsFromIds(['up_1', 'up_gone', 'up_2'], [upload('up_2', 'b.pdf', 'pdf'), upload('up_1', 'a.png', 'image')]);
  assert.deepEqual(
    chips.map((c) => [c.id, c.name, c.status]),
    [
      ['up_1', 'a.png', 'ready'],
      ['up_2', 'b.pdf', 'ready'],
    ],
  );
});

test('idsChanged ignores order and notices an added, removed or swapped id', () => {
  assert.equal(idsChanged(['a', 'b'], ['b', 'a']), false);
  assert.equal(idsChanged(['a'], []), true);
  assert.equal(idsChanged([], ['a']), true);
  assert.equal(idsChanged(['a', 'b'], ['a', 'c']), true);
});

test('each kind gets its icon, and spreadsheets are told apart by name', () => {
  assert.equal(kindIcon('image'), 'Image');
  assert.equal(kindIcon('pdf'), 'FileText');
  assert.equal(kindIcon('text'), 'FileText');
  assert.equal(kindIcon('archive'), 'FileArchive');
  assert.equal(kindIcon('audio'), 'FileAudio');
  assert.equal(kindIcon('video'), 'FileVideo');
  assert.equal(kindIcon('other'), 'File');
  assert.equal(kindIcon('office', 'plan.docx'), 'FileText');
  assert.equal(kindIcon('office', 'budget.XLSX'), 'FileSpreadsheet');
  assert.equal(kindIcon('text', 'leads.csv'), 'FileText');
  assert.equal(kindIcon('other', 'leads.csv'), 'FileSpreadsheet');
});

test('a kind is guessed from the type or the name before the server answers', () => {
  assert.equal(guessKind('shot.png', 'image/png'), 'image');
  assert.equal(guessKind('a.pdf'), 'pdf');
  assert.equal(guessKind('a.zip'), 'archive');
  assert.equal(guessKind('a.docx'), 'office');
  assert.equal(guessKind('a.md'), 'text');
  assert.equal(guessKind('a.mp3', 'audio/mpeg'), 'audio');
  assert.equal(guessKind('a.bin'), 'other');
});

test('sizes read plainly', () => {
  assert.equal(sizeLabel(0), '0 B');
  assert.equal(sizeLabel(820), '820 B');
  assert.equal(sizeLabel(4200), '4.1 KB');
  assert.equal(sizeLabel(12 * 1024 * 1024), '12 MB');
  assert.equal(sizeLabel(1.3 * 1024 ** 3), '1.3 GB');
  assert.equal(sizeLabel(1024), '1 KB');
  assert.equal(sizeLabel(-1), '');
  assert.equal(sizeLabel(500 * 1024 * 1024), '500 MB');
  assert.equal(sizeLabel(1000), '1000 B');
});

test('file counts and pasted names', () => {
  assert.equal(fileCountLabel(1), '1 file');
  assert.equal(fileCountLabel(3), '3 files');
  assert.equal(pastedName({ name: 'image.png', type: 'image/png' }, 2), 'pasted-2.png');
  assert.equal(pastedName({ name: '', type: 'image/jpeg' }, 1), 'pasted-1.jpeg');
  assert.equal(pastedName({ name: 'notes.pdf', type: 'application/pdf' }, 1), 'notes.pdf');
});

const ready = (id: string): Chip => chip(id, { status: 'ready', progress: 1, id });

test('Task files: a failed or unfinished load can never send a shorter list', () => {
  const start = ['up_1', 'up_2'];
  // the load failed: no chips came back, the person adds one file, Save has nothing to send
  assert.equal(taskFilesPatch(start, 'error', [ready('up_3')]), undefined);
  assert.equal(taskFilesPatch(start, 'loading', [ready('up_3')]), undefined);
  // loaded: the task's own files plus the new one go together
  assert.deepEqual(taskFilesPatch(start, 'ready', [ready('up_1'), ready('up_2'), ready('up_3')]), ['up_1', 'up_2', 'up_3']);
  // unchanged, or a file still uploading: nothing to send
  assert.equal(taskFilesPatch(start, 'ready', [ready('up_2'), ready('up_1')]), undefined);
  assert.equal(taskFilesPatch(start, 'ready', [ready('up_1'), ready('up_2'), chip('x')]), undefined);
  // removing every file on purpose is allowed once loaded (an empty list clears them)
  assert.deepEqual(taskFilesPatch(start, 'ready', []), []);
});

test('merging loaded chips keeps files the person added while the list loaded', () => {
  const added = chip('new', { status: 'uploading' });
  const merged = chipsReducer([ready('up_9'), added], { type: 'merge', chips: [ready('up_1'), ready('up_9')] });
  assert.deepEqual(merged.map((c) => c.key), ['up_1', 'up_9', 'new']);
});

test('a file over the limit gets the server 413 sentence before it is sent', () => {
  assert.equal(tooLargeMessage(500 * 1024 * 1024 + 1, 500), 'That file is larger than the 500 MB limit.');
  assert.equal(tooLargeMessage(500 * 1024 * 1024, 500), undefined);
  assert.equal(tooLargeMessage(3 * 1024 * 1024, 2), 'That file is larger than the 2 MB limit.');
  assert.equal(uploadLimitMb(undefined), 500);
  assert.equal(uploadLimitMb(99999), 4096);
});

test('a task files list response produces ready chips for the task ids', () => {
  const res = { items: [upload('u1', 'a.docx'), upload('u2', 'b.pdf', 'pdf')] };
  const chips = chipsFromIds(['u2', 'gone', 'u1'], res?.items ?? []);
  assert.deepEqual(chips.map((c) => [c.id, c.status, c.name]), [['u2', 'ready', 'b.pdf'], ['u1', 'ready', 'a.docx']]);
});

test('a paste attaches files only when the clipboard has no text', () => {
  const f = [{}];
  assert.equal(pasteAttachesFiles({ files: f, text: '' }), true);
  assert.equal(pasteAttachesFiles({ files: f }), true);
  assert.equal(pasteAttachesFiles({ files: f, text: 'A1	B1' }), false);
  assert.equal(pasteAttachesFiles({ files: f, text: '', html: '<img src=x>' } as never), true, 'html only, as Copy image gives');
  assert.equal(pasteAttachesFiles({ files: f, text: '  ' }), true, 'whitespace-only plain text');
  assert.equal(pasteAttachesFiles({ files: [], text: 'hi' }), false);
  assert.equal(pasteAttachesFiles(null), false);
});
