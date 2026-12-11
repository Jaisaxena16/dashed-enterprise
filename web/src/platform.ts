// The computer Dashed runs on, as the page can tell: only for the words and examples shown to the person
// ("Show in Finder", "Show in File Explorer", an example folder). The server decides what is allowed; this never does.
// It reads the browser's own platform, which is the same computer when you use Dashed on the machine that runs it.

export type OsKind = 'windows' | 'mac' | 'linux' | 'other';

interface NavigatorLike {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string };
}

/** Which OS a navigator belongs to. iPhones, iPads and Android phones count as 'other': they are not where Dashed runs. */
export function detectOs(nav: NavigatorLike | undefined = typeof navigator === 'undefined' ? undefined : (navigator as NavigatorLike)): OsKind {
  if (!nav) return 'other';
  const text = `${nav.userAgentData?.platform ?? ''} ${nav.platform ?? ''}`.toLowerCase();
  const ua = (nav.userAgent ?? '').toLowerCase();
  if (/iphone|ipad|ipod|android/.test(ua)) return 'other';
  const known = text.trim() ? text : ua;
  // Mac first: "darwin" contains the letters "win".
  if (/mac|darwin/.test(known)) return 'mac';
  if (/win(32|64|dows)?/.test(known)) return 'windows';
  if (/linux|cros|x11/.test(known)) return 'linux';
  return 'other';
}

const OS = detectOs();
export const isWindows = OS === 'windows';
export const isMac = OS === 'mac';
export const isLinux = OS === 'linux';

/** "this computer": the machine Dashed runs on. */
export const THIS_COMPUTER = 'this computer';

/** The name of the file manager, for button hints and toasts. */
export function fileManagerName(os: OsKind = OS): string {
  return os === 'windows' ? 'File Explorer' : os === 'mac' ? 'Finder' : 'your file manager';
}

/** "Show in Finder" or "Show in File Explorer". */
export function showInFileManager(os: OsKind = OS): string {
  return `Show in ${fileManagerName(os)}`;
}

/** An example of a full folder path on this OS. */
export function examplePath(os: OsKind = OS): string {
  return os === 'windows' ? 'C:\\Users\\you\\projects' : os === 'mac' ? '/Users/you/projects' : '/home/you/projects';
}

/** An example of where a folder sits, for a placeholder. */
export function exampleFolder(name: string, os: OsKind = OS): string {
  return os === 'windows' ? `C:\\Users\\you\\${name}` : os === 'mac' ? `/Users/you/${name}` : `/home/you/${name}`;
}

/**
 * A full local path as far as the page can tell: a Windows drive path (C:\x or C:/x) or a path from the root (/x).
 * Network paths (\\server\share, //server/share) are not accepted. The server checks again for the OS it runs on.
 */
export function isAbsolutePath(p: string): boolean {
  const t = p.trim();
  if (!t || t.includes('\0')) return false;
  if (/^[A-Za-z]:[\\/]/.test(t)) return true;
  return t.startsWith('/') && !t.startsWith('//');
}

/** Where Dashed keeps its data on this OS, as a text to show (the folder names are fixed; the base is per OS). */
export function dataFolderText(os: OsKind = OS): string {
  if (os === 'windows') return '%LOCALAPPDATA%\\dashed-app';
  if (os === 'mac') return '~/Library/Application Support/dashed-app';
  return '~/.local/share/dashed-app';
}

/** The logs folder inside the data folder, as text. */
export function logsFolderText(os: OsKind = OS): string {
  return os === 'windows' ? `${dataFolderText(os)}\\logs` : `${dataFolderText(os)}/logs`;
}

/** The launch link file inside the data folder, as text. */
export function launchFileText(os: OsKind = OS): string {
  return os === 'windows' ? `${dataFolderText(os)}\\launch.url` : `${dataFolderText(os)}/launch.url`;
}

/** What the person pastes the folder text into to open it, for the copy toast. */
export function pasteIntoHint(os: OsKind = OS): string {
  if (os === 'windows') return 'Paste it into the File Explorer address bar to open it.';
  if (os === 'mac') return 'In Finder, choose Go, then Go to Folder, and paste it to open it.';
  return 'Paste it into your file manager or a terminal to open it.';
}

/** The terminal a resume command is meant for. */
export function terminalName(os: OsKind = OS): string {
  return os === 'windows' ? 'PowerShell' : 'a terminal';
}

/** A command that pastes safely into the terminal: the path is single-quoted, so nothing in it expands. */
export function resumeCommandText(folder: string | undefined, id: string, os: OsKind = OS): string {
  const clean = id.replace(/[^A-Za-z0-9-]/g, '');
  if (!folder) return `claude --resume ${clean}`;
  if (os === 'windows') return `Set-Location -LiteralPath '${folder.replace(/'/g, "''")}'; claude --resume ${clean}`;
  return `cd '${folder.replace(/'/g, `'\\''`)}' && claude --resume ${clean}`;
}
