// The pure rules behind the custom dropdowns (ui/Select.tsx): which row the keys move to, typeahead, search, and
// where the menu goes (below the field, flipped above when there is no room, never off screen). Tested in
// tests/select.test.ts without a browser.

export interface PickOption {
  value: string;
  label: string;
  hint?: string;
  disabled?: boolean;
  /** A tooltip for the row and, when chosen, the field. */
  title?: string;
  /** Shown quietly: a value that is no longer in the person's list. */
  muted?: boolean;
  /** Extra words the search also matches (an agent's role, a skill's description). */
  keywords?: string;
}

/** Options with more than this many rows get a search field at the top. */
export const SEARCH_FROM = 8;

/** Keys that move the active row. */
export type MoveKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End' | 'PageDown' | 'PageUp';

const PAGE = 8;

/** The first enabled row at or after `i` going in `dir`, or -1. */
function enabledFrom(options: readonly PickOption[], i: number, dir: 1 | -1): number {
  for (let j = i; j >= 0 && j < options.length; j += dir) if (!options[j].disabled) return j;
  return -1;
}

/**
 * The row a key moves to from `from` (-1: none yet). Arrows stop at the ends (no wrap, as the ARIA listbox pattern
 * suggests for select-only comboboxes); Home and End go to the first and last enabled row; Page keys move 8 rows.
 * Disabled rows are skipped. Returns `from` when nothing is enabled.
 */
export function moveActive(options: readonly PickOption[], from: number, key: MoveKey): number {
  if (!options.length) return -1;
  let out = -1;
  switch (key) {
    case 'Home':
      out = enabledFrom(options, 0, 1);
      break;
    case 'End':
      out = enabledFrom(options, options.length - 1, -1);
      break;
    case 'ArrowDown':
      out = from < 0 ? enabledFrom(options, 0, 1) : enabledFrom(options, from + 1, 1);
      if (out < 0) out = from;
      break;
    case 'ArrowUp':
      out = from < 0 ? enabledFrom(options, options.length - 1, -1) : enabledFrom(options, from - 1, -1);
      if (out < 0) out = from;
      break;
    case 'PageDown': {
      const target = Math.min(options.length - 1, Math.max(0, from) + PAGE);
      out = enabledFrom(options, target, -1);
      if (out <= from) out = enabledFrom(options, target, 1);
      if (out < 0) out = from;
      break;
    }
    case 'PageUp': {
      const target = Math.max(0, (from < 0 ? options.length - 1 : from) - PAGE);
      out = enabledFrom(options, target, 1);
      if (out < 0 || (from >= 0 && out >= from)) out = enabledFrom(options, target, -1);
      if (out < 0) out = from;
      break;
    }
  }
  return out;
}

/**
 * Typeahead: the next enabled row whose label starts with `typed` (case and accents ignored), searching after `from`
 * and wrapping round. Typing the same letter again cycles through the rows that start with it. -1 when none match.
 */
export function typeahead(options: readonly PickOption[], typed: string, from: number): number {
  const q = fold(typed);
  if (!q || !options.length) return -1;
  const same = q.split('').every((c) => c === q[0]);
  const needle = same ? q[0] : q;
  // A longer buffer keeps the current row if it still matches; a single letter (or a repeat) moves on.
  const start = same || from < 0 ? from + 1 : from;
  for (let k = 0; k < options.length; k++) {
    const i = (Math.max(0, start) + k) % options.length;
    const o = options[i];
    if (!o.disabled && fold(o.label).startsWith(needle)) return i;
  }
  return -1;
}

/** Search: every word typed must appear in the label, hint or keywords (any order, case and accents ignored). */
export function filterOptions<T extends PickOption>(options: readonly T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...options];
  return options.filter((o) => {
    const hay = fold(`${o.label} ${o.hint ?? ''} ${o.keywords ?? ''} ${o.value}`);
    return words.every((w) => hay.includes(w));
  });
}

export function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface MenuPlace {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  /** The menu opens above the field (no room below). */
  above: boolean;
  /** Above the field: the menu's foot, measured from the bottom of the window, so a taller menu grows upwards. */
  bottom: number;
}

/**
 * Where the menu goes: under the field with a 6 px gap, at least as wide as the field (and `minWidth`), never wider than
 * the viewport less an 8 px margin, shifted left if it would run off the right edge. It flips above the field when the
 * room below is less than the menu needs (or 240 px) and there is more room above. maxHeight fits what is left.
 */
export function placeMenu(field: Box, wanted: number, viewport: { width: number; height: number }, opts: { minWidth?: number; maxWidth?: number; maxHeight?: number } = {}): MenuPlace {
  const margin = 8;
  const gap = 6;
  const cap = opts.maxHeight ?? 380;
  const width = Math.min(viewport.width - margin * 2, Math.max(field.width, opts.minWidth ?? 220, 0), opts.maxWidth ?? Infinity);
  const left = Math.max(margin, Math.min(field.left, viewport.width - margin - width));
  const below = viewport.height - (field.top + field.height) - gap - margin;
  const aboveRoom = field.top - gap - margin;
  const need = Math.min(wanted, cap);
  const above = below < Math.min(need, 240) && aboveRoom > below;
  const room = Math.max(120, above ? aboveRoom : below);
  const maxHeight = Math.min(cap, room);
  const height = Math.min(need, maxHeight);
  const top = above ? Math.max(margin, field.top - gap - height) : Math.min(field.top + field.height + gap, viewport.height - margin - height);
  return { top, left, width, maxHeight, above, bottom: viewport.height - (field.top - gap) };
}
