// VS Code: recent folders and the validation in front of "Open folder in VS Code".
// spawn is injected, so no test ever starts VS Code.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { DEFAULT_SETTINGS } from '../shared/types.ts';
import { HttpError } from '../server/http.ts';
import { createVsCodeWith, folderFromUri, vscodeEnv } from '../server/integrations/vscode.ts';
import type { SpawnFn, VsCodeOptions } from '../server/integrations/vscode.ts';

class FakeChild extends EventEmitter {
  unrefs = 0;
  unref(): void {
    this.unrefs += 1;
  }
}

let tmp: string;
let root: string;
let outside: string;
let storage: string;
let codeExe: string;
let spawned: { command: string; args: readonly string[]; options: SpawnOptions; child: FakeChild }[];
let warnings: string[];

// VS Code writes a Windows drive as c%3A; elsewhere a folder URI is the plain file URL.
const fileUri = (p: string) =>
  process.platform === 'win32' ? `file:///${p.charAt(0).toLowerCase()}%3A${p.slice(2).replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/')}` : pathToFileURL(p).href;

function workspace(name: string, json: unknown, mtime: number): void {
  const dir = path.join(storage, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'workspace.json');
  fs.writeFileSync(file, typeof json === 'string' ? json : JSON.stringify(json));
  fs.utimesSync(file, mtime / 1000, mtime / 1000);
}

function make(opts: VsCodeOptions = {}, roots: string[] = [root]) {
  const spawnFn: SpawnFn = (command, args, options) => {
    const child = new FakeChild();
    spawned.push({ command, args, options, child });
    process.nextTick(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  };
  return createVsCodeWith(
    { log: { info: () => undefined, warn: (m) => void warnings.push(m), error: () => undefined }, settings: () => ({ ...DEFAULT_SETTINGS, roots }) },
    { workspaceStorage: storage, codeExeCandidates: [path.join(tmp, 'missing', 'Code.exe'), codeExe], spawn: spawnFn, ...opts },
  );
}

const status = (code: number) => (err: unknown) => err instanceof HttpError && err.status === code;

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-vscode-')));
  root = path.join(tmp, 'my projects');
  outside = path.join(tmp, 'elsewhere');
  storage = path.join(tmp, 'workspaceStorage');
  fs.mkdirSync(path.join(root, 'widgets'), { recursive: true });
  fs.mkdirSync(path.join(root, 'whiteboard'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(storage, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'VS Code'), { recursive: true });
  codeExe = path.join(tmp, 'VS Code', 'Code.exe');
  fs.writeFileSync(codeExe, '');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'x');
  spawned = [];
  warnings = [];
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('recent folders', () => {
  test('decodes folder URIs, keeps existing folders only, newest first', async () => {
    const t = Date.parse('2026-11-16T00:00:00.000Z');
    workspace('a1', { folder: fileUri(path.join(root, 'widgets')) }, t - 3_000);
    workspace('a2', { folder: fileUri(path.join(root, 'whiteboard')) }, t - 1_000);
    workspace('a3', { folder: fileUri(path.join(root, 'widgets')) }, t - 2_000); // same folder, newer entry wins
    workspace('b1', { folder: fileUri(path.join(root, 'deleted')) }, t);
    workspace('b2', { workspace: fileUri(path.join(root, 'x.code-workspace')) }, t);
    workspace('b3', { folder: 'vscode-remote://ssh-remote%2Bmy-ec2/home/ec2-user' }, t);
    workspace('b4', { folder: 'file://server/share/project' }, t);
    workspace('b5', 'not json', t);
    fs.mkdirSync(path.join(storage, 'b6'));
    const folders = await make().folders();
    assert.deepEqual(
      folders.map((f) => [f.path, f.name]),
      [
        [path.join(root, 'whiteboard'), 'whiteboard'],
        [path.join(root, 'widgets'), 'widgets'],
      ],
    );
    assert.equal(folders[0].lastOpened, new Date(t - 1_000).toISOString());
    assert.equal(folders[1].lastOpened, new Date(t - 2_000).toISOString());
  });

  test('keeps the newest 30', async () => {
    const t = Date.parse('2026-11-16T00:00:00.000Z');
    for (let i = 0; i < 35; i++) {
      fs.mkdirSync(path.join(root, `p${i}`));
      workspace(`w${i}`, { folder: fileUri(path.join(root, `p${i}`)) }, t - i * 1000);
    }
    const folders = await make().folders();
    assert.equal(folders.length, 30);
    assert.equal(folders[0].name, 'p0');
    assert.equal(folders[29].name, 'p29');
  });

  test('a missing storage folder gives an empty list', async () => {
    assert.deepEqual(await make({ workspaceStorage: path.join(tmp, 'nope') }).folders(), []);
  });

  test('folderFromUri on Windows', () => {
    assert.equal(folderFromUri('file:///c%3A/Users/Alex%20Doe/Documents/my%20projects/widgets', 'win32'), 'C:\\Users\\Alex Doe\\Documents\\my projects\\widgets');
    assert.equal(folderFromUri('file:///d%3A/Azure%20Apps/Merge/', 'win32'), 'D:\\Azure Apps\\Merge');
    assert.equal(folderFromUri('file:///c%3A/', 'win32'), 'C:\\');
    assert.equal(folderFromUri('file://server/share/x', 'win32'), undefined);
    assert.equal(folderFromUri('vscode-remote://ssh-remote%2Bbox/home', 'win32'), undefined);
    assert.equal(folderFromUri(42, 'win32'), undefined);
  });

  test('folderFromUri on Mac and Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      assert.equal(folderFromUri('file:///Users/Alex%20Doe/my%20projects/widgets', platform), '/Users/Alex Doe/my projects/widgets');
      assert.equal(folderFromUri('file:///home/a/work/', platform), '/home/a/work');
      assert.equal(folderFromUri('file:///a/b', platform), '/a/b', 'a one-letter first folder is a real folder');
      assert.equal(folderFromUri('file:///', platform), '/');
      assert.equal(folderFromUri('file://server/share/x', platform), undefined, 'a host means a network share');
      assert.equal(folderFromUri('file:///c%3A/Users/x', platform), '/c:/Users/x', 'a drive form is just a folder name on a posix machine');
      assert.equal(folderFromUri('vscode-remote://ssh-remote%2Bbox/home', platform), undefined);
      assert.equal(folderFromUri(42, platform), undefined);
    }
  });
});

describe('opening a folder', () => {
  test('spawns Code.exe directly with an argument list and a clean environment', async () => {
    const env = {
      Path: 'C:\\Windows',
      OTHER_SETTING: 'kept',
      ELECTRON_RUN_AS_NODE: '1',
      VSCODE_PID: '123',
      vscode_cwd: 'x',
      ANTHROPIC_API_KEY: 'not-real',
      CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
      Claude_Config_Dir: 'x',
    };
    await make({ env }).open(path.join(root, 'widgets'));
    assert.equal(spawned.length, 1);
    const s = spawned[0];
    assert.equal(s.command, codeExe);
    assert.deepEqual(s.args, ['--new-window', '--', path.join(root, 'widgets')]);
    assert.equal(s.options.cwd, path.dirname(codeExe));
    assert.equal(s.options.detached, true);
    assert.equal(s.options.stdio, 'ignore');
    assert.ok(!s.options.shell, 'no shell');
    assert.ok(!('windowsHide' in s.options), 'windowsHide is not set');
    assert.deepEqual(s.options.env, { Path: 'C:\\Windows', OTHER_SETTING: 'kept', ELECTRON_NO_ATTACH_CONSOLE: '1' });
    assert.equal(s.child.unrefs, 1);
  });

  test('accepts forward slashes and resolves the real path', async () => {
    await make().open(path.join(root, 'whiteboard').replace(/\\/g, '/'));
    assert.deepEqual(spawned[0].args, ['--new-window', '--', path.join(root, 'whiteboard')]);
  });

  test('refuses anything that is not an existing local folder inside an allowed root', async () => {
    const vs = make();
    await assert.rejects(vs.open(''), status(400));
    await assert.rejects(vs.open('\\\\server\\share\\project'), status(400));
    if (process.platform === 'win32') await assert.rejects(vs.open('//server/share/project'), status(400)); // on Mac and Linux a leading // is an ordinary path
    await assert.rejects(vs.open('\\\\?\\C:\\Windows'), status(400));
    await assert.rejects(vs.open('widgets'), status(400));
    await assert.rejects(vs.open('C:widgets'), status(400));
    await assert.rejects(vs.open(`${root}\0x`), status(400));
    await assert.rejects(vs.open(path.join(root, 'missing')), status(404));
    await assert.rejects(vs.open(path.join(root, 'notes.txt')), status(400));
    await assert.rejects(vs.open(outside), status(403));
    await assert.rejects(vs.open(path.join(root, '..', 'elsewhere')), status(403));
    await assert.rejects(vs.open(42 as unknown as string), status(400));
    assert.equal(spawned.length, 0);
  });

  test('a junction inside a root that points outside it is refused', async () => {
    const link = path.join(root, 'sneaky');
    fs.symlinkSync(outside, link, 'junction');
    await assert.rejects(make().open(link), status(403));
    assert.equal(spawned.length, 0);
  });

  test('no roots means nothing opens', async () => {
    await assert.rejects(make({}, []).open(path.join(root, 'widgets')), status(403));
  });

  test('reports a missing VS Code and a failed start', async () => {
    await assert.rejects(make({ codeExeCandidates: [path.join(tmp, 'missing', 'Code.exe')] }).open(root), status(503));

    const throws: SpawnFn = () => {
      const err = new Error('spawn EINVAL') as NodeJS.ErrnoException;
      err.code = 'EINVAL';
      throw err;
    };
    await assert.rejects(make({ spawn: throws }).open(root), status(500));

    const fails: SpawnFn = () => {
      const child = new FakeChild();
      process.nextTick(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })));
      return child as unknown as ChildProcess;
    };
    await assert.rejects(make({ spawn: fails }).open(root), status(500));
    assert.equal(warnings.length, 2);
  });

  test('vscodeEnv never mutates its source', () => {
    const source = { ELECTRON_RUN_AS_NODE: '1', KEEP: 'y' };
    const out = vscodeEnv(source);
    assert.deepEqual(source, { ELECTRON_RUN_AS_NODE: '1', KEEP: 'y' });
    assert.deepEqual(out, { KEEP: 'y', ELECTRON_NO_ATTACH_CONSOLE: '1' });
  });
});
