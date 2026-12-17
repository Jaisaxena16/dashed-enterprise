// A Claude Code session's "waiting for you" item survives a Dashed restart in needs.json. After the restart, answering
// in that session clears it, and the next wait does not raise a second item for the same session.
// Run: npx tsx --test tests/session-needs-restart.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { NeedItem } from '../shared/types.ts';
import { fx, isolateAppData } from './helpers/paths.ts';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dashed-session-needs-')));
fs.mkdirSync(isolateAppData(tmp), { recursive: true });

const { Bus } = await import('../server/events.ts');
const { JsonStore } = await import('../server/store.ts');
const { DEFAULT_SETTINGS } = await import('../shared/types.ts');
const { createSessionsWith } = await import('../server/integrations/sessions.ts');

after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

const WORK = fx('work');
const SID = '11111111-2222-3333-4444-555555555555';
const settle = () => new Promise((r) => setTimeout(r, 50));

test('a session wait raised before a restart is cleared when the owner answers after it, and the next wait raises no duplicate', async () => {
  // The runner's saved needs: they outlive the sessions module, as needs.json outlives a restart.
  const needs = new Map<string, NeedItem>();
  const decided: string[] = [];
  let seq = 0;
  const make = () => {
    const bus = new Bus();
    return createSessionsWith(
      {
        store: new JsonStore(path.join(tmp, 'data')),
        bus,
        log: { info: () => undefined, warn: () => undefined, error: () => undefined },
        settings: () => DEFAULT_SETTINGS,
        hookToken: 'x'.repeat(40),
        raiseNeed: (n) => {
          const need: NeedItem = { ...n, id: `need-${++seq}`, createdAt: new Date().toISOString(), status: 'pending' };
          needs.set(need.id, need);
          bus.emit({ t: 'need', need });
          return need;
        },
        decideNeed: async (id) => {
          decided.push(id);
          const need = needs.get(id);
          if (need) {
            need.status = 'dismissed';
            bus.emit({ t: 'need', need });
          }
        },
        needs: () => [...needs.values()].map((n) => ({ ...n })),
      },
      {
        projectsDir: path.join(tmp, 'projects'),
        settingsFile: path.join(tmp, 'claude', 'settings.json'),
        hookTokenFile: path.join(tmp, 'tok'),
        listSessions: async () => [],
        refreshDelayMs: 60_000,
      },
    );
  };

  const before = make();
  before.onHook({ hook_event_name: 'Notification', session_id: SID, message: 'Claude needs your permission to use Bash', cwd: 'C:\\work' });
  await settle();
  before.stop();
  assert.deepEqual([...needs.keys()], ['need-1']);

  // Dashed restarts: the item is still pending in needs.json, and a new sessions module starts.
  const restarted = make();
  restarted.onHook({ hook_event_name: 'UserPromptSubmit', session_id: SID }); // the owner answered in the session
  await settle();
  assert.deepEqual(decided, ['need-1'], 'answering in the session clears the item raised before the restart');

  restarted.onHook({ hook_event_name: 'Notification', session_id: SID, message: 'again', cwd: 'C:\\work' });
  await settle();
  restarted.onHook({ hook_event_name: 'Notification', session_id: SID, message: 'and again', cwd: 'C:\\work' });
  await settle();
  const pending = [...needs.values()].filter((n) => n.status === 'pending').map((n) => n.id);
  assert.deepEqual(pending, ['need-2'], 'one waiting item for the session');
  restarted.stop();

  // A wait still pending at a restart is reused for a new wait after it, not raised twice.
  const again = make();
  again.onHook({ hook_event_name: 'Notification', session_id: SID, message: 'still waiting', cwd: 'C:\\work' });
  await settle();
  assert.deepEqual([...needs.values()].filter((n) => n.status === 'pending').map((n) => n.id), ['need-2']);
  again.stop();
});
