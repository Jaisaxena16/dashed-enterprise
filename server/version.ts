// The version of this copy of Dashed, from package.json (the same text `node scripts/dashed.mjs --version` prints).
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_DIR } from './paths.ts';

export const VERSION: string = (() => {
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(PROJECT_DIR, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && v ? v : 'unknown';
  } catch {
    return 'unknown';
  }
})();
