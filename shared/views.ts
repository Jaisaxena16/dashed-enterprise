// The one list of pages. The server (command router), the web (store, rail, top bar, command bar, hotkeys) and the phone
// layout all read it, so a page is added or removed in exactly one place. No imports: the web maps `icon` to its own
// icon component, and the tests load this file as it is.

export interface ViewDef {
  /** The page name, as the store and the API have it. */
  id: string;
  /** What the rail, the top bar and the command bar call it. */
  label: string;
  /** The number key that opens it, or null for a page that has no number key (Settings). */
  key: string | null;
  /** The letter that opens it after G, or null. */
  goKey: string | null;
  /** The icon's name in the lucide set. */
  icon: string;
}

/** Main pages first, in rail order: their number keys follow the order. Settings comes after them and has no number key. */
export const VIEWS = [
  { id: 'home', label: 'Home', key: '1', goKey: 'h', icon: 'House' },
  { id: 'tasks', label: 'Tasks', key: '2', goKey: 't', icon: 'SquareKanban' },
  { id: 'agents', label: 'Agents', key: '3', goKey: 'a', icon: 'Bot' },
  { id: 'runs', label: 'Runs', key: '4', goKey: 'r', icon: 'Activity' },
  { id: 'requests', label: 'Requests', key: '5', goKey: 'q', icon: 'Inbox' },
  { id: 'sessions', label: 'Sessions', key: '6', goKey: 's', icon: 'SquareTerminal' },
  { id: 'settings', label: 'Settings', key: null, goKey: null, icon: 'Settings' },
] as const satisfies readonly ViewDef[];

export type ViewId = (typeof VIEWS)[number]['id'];

export const VIEW_IDS: readonly ViewId[] = VIEWS.map((v) => v.id);
export const VIEW_LABELS: Record<ViewId, string> = Object.fromEntries(VIEWS.map((v) => [v.id, v.label])) as Record<ViewId, string>;
export const VIEW_ICON_NAMES: Record<ViewId, string> = Object.fromEntries(VIEWS.map((v) => [v.id, v.icon])) as Record<ViewId, string>;

/** The pages that have a number key, in order: the number keys 1 to N open these. */
export const MAIN_VIEW_IDS: readonly ViewId[] = VIEWS.filter((v) => v.key !== null).map((v) => v.id);

/** G then a letter jumps to a page. */
export const VIEW_GO_KEYS: Record<string, ViewId> = Object.fromEntries(
  VIEWS.flatMap((v) => (v.goKey ? [[v.goKey, v.id]] : [])),
) as Record<string, ViewId>;

export const isViewId = (v: unknown): v is ViewId => typeof v === 'string' && (VIEW_IDS as readonly string[]).includes(v);

/** "H, T, A, R, Q or S": the letters that work after G, in rail order. The one source for every hint that names them. */
export const GO_KEYS_TEXT: string = (() => {
  const letters = VIEWS.flatMap((v) => (v.goKey ? [v.goKey.toUpperCase()] : []));
  return letters.length < 2 ? letters.join('') : `${letters.slice(0, -1).join(', ')} or ${letters[letters.length - 1]}`;
})();
