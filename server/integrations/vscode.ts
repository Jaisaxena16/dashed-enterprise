// VS Code: recent folders from VS Code's own workspace storage, and "Open folder in VS Code".
// Opening is deliberately narrow: an existing local folder (a full path, no network paths) inside one of the folders
// the owner allows in Settings, launched by spawning the VS Code launcher directly with an argument list. No shell,
// no .cmd files, and a clean environment so VS Code never inherits ELECTRON_RUN_AS_NODE or Claude settings from the
// Dashed process. Where VS Code is installed and keeps its data on each OS lives in server/platform.ts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Settings, VsFolder } from '../../shared/types.ts';
import type { CreateVsCode, Logger, VsCode } from '../contracts.ts';
import { HttpError } from '../http.ts';
import { sameOrInside } from '../paths.ts';
import { EditorError, isAbsolutePath, openFolderInEditor, pathExample, pathsAreCaseInsensitive, vscodeEnv, vscodeStoragePath } from '../platform.ts';
import type { SpawnFn } from '../platform.ts';

export { vscodeEnv };
export type { SpawnFn };

const MAX_FOLDERS = 30;

export interface VsCodeOptions {
  workspaceStorage?: string;
  codeExeCandidates?: string[];
  /** Injectable so tests never start VS Code. */
  spawn?: SpawnFn;
  env?: NodeJS.ProcessEnv;
  /** The OS to behave as. Default: the one running. */
  platform?: NodeJS.Platform;
}

/**
 * "file:///c%3A/Users/x" to "C:\Users\x" (Windows), "file:///Users/x" to "/Users/x" (Mac and Linux).
 * Anything that is not a local folder gives undefined.
 */
export function folderFromUri(uri: unknown, platform: NodeJS.Platform = process.platform): string | undefined {
  if (typeof uri !== 'string' || !/^file:\/\//i.test(uri)) return undefined;
  const win = platform === 'win32';
  let p: string;
  try {
    p = fileURLToPath(uri, { windows: win });
  } catch {
    return undefined;
  }
  if (!isAbsolutePath(p, platform) || p.includes('\0')) return undefined;
  if (win) {
    p = path.win32.normalize(`${p.charAt(0).toUpperCase()}${p.slice(1)}`);
    return /^[A-Z]:\\$/.test(p) ? p : p.replace(/[\\/]+$/, '');
  }
  p = path.posix.normalize(p);
  return p === '/' ? p : p.replace(/\/+$/, '');
}

export function createVsCodeWith(deps: { log: Logger; settings: () => Settings }, opts: VsCodeOptions = {}): VsCode {
  const platform = opts.platform ?? process.platform;
  const storage = opts.workspaceStorage ?? vscodeStoragePath(platform);
  const pathLib = platform === 'win32' ? path.win32 : path.posix;
  const foldKey = (s: string) => (pathsAreCaseInsensitive(platform) ? s.toLowerCase() : s);

  return {
    async folders(): Promise<VsFolder[]> {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(storage, { withFileTypes: true });
      } catch {
        return [];
      }
      const found = new Map<string, { path: string; mtime: number }>();
      await Promise.all(
        entries
          .filter((e) => e.isDirectory())
          .map(async (e) => {
            const file = path.join(storage, e.name, 'workspace.json');
            try {
              const st = await fs.promises.stat(file);
              if (!st.isFile() || st.size > 64 * 1024) return;
              const parsed = JSON.parse((await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, '')) as Record<string, unknown>;
              const folder = folderFromUri(parsed?.folder, platform);
              if (!folder) return;
              const dir = await fs.promises.stat(folder).catch(() => undefined);
              if (!dir?.isDirectory()) return;
              const key = foldKey(folder);
              const prev = found.get(key);
              if (!prev || st.mtimeMs > prev.mtime) found.set(key, { path: folder, mtime: st.mtimeMs });
            } catch {
              /* unreadable or not a folder workspace: skip */
            }
          }),
      );
      return [...found.values()]
        .sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))
        .slice(0, MAX_FOLDERS)
        .map((f) => ({ path: f.path, name: pathLib.basename(f.path) || f.path, lastOpened: new Date(f.mtime).toISOString() }));
    },

    async open(folder: string): Promise<void> {
      const raw = typeof folder === 'string' ? folder.trim() : '';
      if (!raw || raw.includes('\0') || raw.length > 1024) throw new HttpError(400, 'Choose a folder to open.');
      if (!isAbsolutePath(raw, platform)) {
        throw new HttpError(400, `Dashed opens only folders with a full path, such as ${pathExample(platform)}.${platform === 'win32' ? ' Network paths are not opened.' : ''}`);
      }
      let real: string;
      try {
        real = fs.realpathSync.native(raw);
      } catch {
        throw new HttpError(404, 'That folder does not exist on this computer.');
      }
      if (!isAbsolutePath(real, platform)) throw new HttpError(400, 'That folder lives on a network share, so Dashed will not open it.');
      let isDir = false;
      try {
        isDir = fs.statSync(real).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) throw new HttpError(400, 'That path is a file, not a folder.');
      const roots = deps.settings().roots ?? [];
      if (!roots.some((root) => typeof root === 'string' && root && sameOrInside(real, root))) {
        throw new HttpError(403, 'That folder is outside the folders Dashed may open. Add it to the agent folders in Settings first.');
      }
      try {
        await openFolderInEditor(real, { platform, spawn: opts.spawn, env: opts.env, candidates: opts.codeExeCandidates });
      } catch (err) {
        if (err instanceof EditorError && err.kind === 'not-found') {
          throw new HttpError(503, 'Dashed could not find VS Code. Install it for this user, then try again.');
        }
        deps.log.warn('VS Code did not start', (err as EditorError)?.code ?? String(err));
        throw new HttpError(500, 'VS Code did not start. Try opening the folder from VS Code itself.');
      }
    },
  };
}

export const createVsCode: CreateVsCode = (deps) => createVsCodeWith(deps);
