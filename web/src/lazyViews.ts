// The pages and editors that load on demand. The first screen (Home, the shell, the welcome) ships in the entry chunk;
// each of these is its own chunk, fetched the first time it is opened. After the first paint settles they are fetched in
// the background (preloadViews), so a click on a page still finds it ready.
import { lazy } from 'react';

const load = {
  tasks: () => import('./panels/TasksView.tsx'),
  agents: () => import('./panels/AgentsView.tsx'),
  runs: () => import('./panels/RunsView.tsx'),
  requests: () => import('./panels/RequestsView.tsx'),
  sessions: () => import('./panels/SessionsView.tsx'),
  settings: () => import('./panels/SettingsView.tsx'),
  agentEditor: () => import('./panels/AgentEditor.tsx'),
  taskForm: () => import('./panels/TaskForm.tsx'),
  addDevice: () => import('./panels/AddDevice.tsx'),
};

export const TasksView = lazy(load.tasks);
export const AgentsView = lazy(load.agents);
export const RunsView = lazy(load.runs);
export const RequestsView = lazy(load.requests);
export const SessionsView = lazy(load.sessions);
export const SettingsView = lazy(load.settings);
export const AgentEditorHost = lazy(() => load.agentEditor().then((m) => ({ default: m.AgentEditorHost })));
export const TaskFormHost = lazy(() => load.taskForm().then((m) => ({ default: m.TaskFormHost })));
export const AddDeviceHost = lazy(() => load.addDevice().then((m) => ({ default: m.AddDeviceHost })));

let preloaded = false;
/** Fetches every lazy chunk once, one at a time, when the browser is idle. Failures are ignored: the page loads on demand. */
export function preloadViews(): void {
  if (preloaded) return;
  preloaded = true;
  const queue = Object.values(load);
  const next = () => {
    const fn = queue.shift();
    if (!fn) return;
    fn()
      .catch(() => undefined)
      .finally(() => idle(next));
  };
  idle(next);
}

function idle(fn: () => void): void {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(fn, { timeout: 4000 });
  else setTimeout(fn, 600);
}
