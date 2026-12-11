// web/src/platform.ts: the words and examples the page shows per OS. Display only; the server decides what is allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dataFolderText,
  detectOs,
  examplePath,
  exampleFolder,
  fileManagerName,
  isAbsolutePath,
  launchFileText,
  logsFolderText,
  pasteIntoHint,
  resumeCommandText,
  showInFileManager,
  terminalName,
} from '../web/src/platform.ts';

test('detectOs reads the browser platform, with Mac tested before Windows', () => {
  assert.equal(detectOs({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), 'windows');
  assert.equal(detectOs({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }), 'mac');
  assert.equal(detectOs({ platform: 'darwin' }), 'mac', 'darwin contains the letters win');
  assert.equal(detectOs({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }), 'linux');
  assert.equal(detectOs({ userAgentData: { platform: 'macOS' }, platform: '' }), 'mac');
  assert.equal(detectOs({ userAgentData: { platform: 'Windows' } }), 'windows');
  assert.equal(detectOs({ platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }), 'other');
  assert.equal(detectOs({ platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Linux; Android 14)' }), 'other');
  assert.equal(detectOs({ platform: '', userAgent: '' }), 'other');
  assert.equal(detectOs({}), 'other');
});

test('words per OS', () => {
  assert.equal(fileManagerName('windows'), 'File Explorer');
  assert.equal(fileManagerName('mac'), 'Finder');
  assert.equal(fileManagerName('linux'), 'your file manager');
  assert.equal(showInFileManager('mac'), 'Show in Finder');
  assert.equal(showInFileManager('windows'), 'Show in File Explorer');
  assert.equal(terminalName('windows'), 'PowerShell');
  assert.equal(terminalName('mac'), 'a terminal');
  assert.match(pasteIntoHint('mac'), /Go to Folder/);
  assert.match(pasteIntoHint('windows'), /address bar/);
});

test('example paths and data folders per OS', () => {
  assert.equal(examplePath('windows'), 'C:\\Users\\you\\projects');
  assert.equal(examplePath('mac'), '/Users/you/projects');
  assert.equal(examplePath('linux'), '/home/you/projects');
  assert.equal(exampleFolder('widgets', 'mac'), '/Users/you/widgets');
  assert.equal(dataFolderText('windows'), '%LOCALAPPDATA%\\dashed-app');
  assert.equal(dataFolderText('mac'), '~/Library/Application Support/dashed-app');
  assert.equal(dataFolderText('linux'), '~/.local/share/dashed-app');
  assert.equal(logsFolderText('windows'), '%LOCALAPPDATA%\\dashed-app\\logs');
  assert.equal(logsFolderText('mac'), '~/Library/Application Support/dashed-app/logs');
  assert.equal(launchFileText('linux'), '~/.local/share/dashed-app/launch.url');
  for (const os of ['windows', 'mac', 'linux'] as const) assert.ok(isAbsolutePath(examplePath(os)), os);
});

test('isAbsolutePath on the page is lenient about the OS but refuses network paths and relative ones', () => {
  for (const ok of ['C:\\x', 'd:/x', '/a/b', '/']) assert.equal(isAbsolutePath(ok), true, ok);
  for (const bad of ['', 'work', './x', '//server/share', '\\\\server\\share', 'C:x', '~/x']) assert.equal(isAbsolutePath(bad), false, bad);
});

test('the resume command quotes the folder for the shell that will run it', () => {
  assert.equal(resumeCommandText("C:\\Users\\O'Neil\\work", 'abc-123', 'windows'), "Set-Location -LiteralPath 'C:\\Users\\O''Neil\\work'; claude --resume abc-123");
  assert.equal(resumeCommandText("/Users/o'neil/my work", 'abc-123', 'mac'), "cd '/Users/o'\\''neil/my work' && claude --resume abc-123");
  assert.equal(resumeCommandText('/home/a/$(rm -rf x)', 'abc-123', 'linux'), "cd '/home/a/$(rm -rf x)' && claude --resume abc-123");
  assert.equal(resumeCommandText(undefined, 'abc;rm', 'linux'), 'claude --resume abcrm');
});
