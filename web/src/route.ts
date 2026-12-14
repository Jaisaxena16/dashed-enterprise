// The page you are on lives in the address bar as #/tasks, #/runs and so on. That makes Back and Forward step through the
// pages you visited, a reload stay where you were, and a link open the page it names. No imports beyond the page list, so
// the tests load this file as it is.
import { isViewId, type ViewId } from '../../shared/views.ts';

/** The address-bar fragment for a page. */
export const hashForView = (view: ViewId): string => `#/${view}`;

/** The page a fragment names, or null when it names none (empty, unknown, or someone else's anchor). */
export function viewFromHash(hash: string): ViewId | null {
  const m = /^#\/?([a-z]+)\/?$/.exec(hash.trim());
  return m && isViewId(m[1]) ? m[1] : null;
}
