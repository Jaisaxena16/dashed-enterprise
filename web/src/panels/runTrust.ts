// Whether a run started from the composer carries text Dashed did not get from you. Such a run gets only the MCP
// servers set on its agent, never "Use all my MCP servers" (server/agents/runner.ts useAllFor).

/** How the composer was opened: `fromText` when its prompt was filled in from a task or an earlier run. */
export interface ComposerOrigin {
  fromText?: boolean;
  taskId?: string;
}

/**
 * True when the composer was opened with a prompt from a task or an earlier run, or a task is linked when you press
 * Start. It stays true even when you edit the text, because the task or run text may still be in it.
 */
export function composerUntrusted(init: ComposerOrigin, linkedTaskId?: string): boolean {
  return init.fromText === true || !!init.taskId || !!linkedTaskId;
}
