// The keyboard map, written once. The "?" overlay (home/Shortcuts.tsx) and the footer
// hint line are both built from this list, and every entry is a key that hooks.ts useHotkeys or a panel really handles.
import { create } from 'zustand';
import { GO_KEYS_TEXT, VIEWS } from '../../../shared/views.ts';

const MAIN_DEFS = VIEWS.filter((v) => v.key !== null);

export interface KeyEntry {
  keys: string[][]; // alternatives, each a chord: [['Ctrl', 'K'], ['/']]
  what: string;
}

export interface KeySection {
  title: string;
  entries: KeyEntry[];
}

export const KEYMAP: KeySection[] = [
  {
    title: 'Anywhere',
    entries: [
      { keys: [['Ctrl', 'K'], ['/']], what: 'Ask or start: open the command bar' },
      { keys: [[MAIN_DEFS[0].key!], [MAIN_DEFS[MAIN_DEFS.length - 1].key!]], what: `Switch pages: ${MAIN_DEFS.map((v) => `${v.key} ${v.label}`).join(', ')}` },
      { keys: [['G', 'H']], what: `Go to a page by its letter: ${GO_KEYS_TEXT} after G` },
      { keys: [['?']], what: 'Show or hide these shortcuts' },
      { keys: [['Ctrl', 'Z']], what: 'Undo the last change that shows an Undo' },
      { keys: [['Esc']], what: 'Close the open bar, drawer or dialog' },
    ],
  },
  {
    title: 'Lists',
    entries: [
      { keys: [['J'], ['K']], what: 'Move down and up the rows of a list' },
      { keys: [['Enter']], what: 'Open the row you are on' },
      { keys: [['↑'], ['↓']], what: 'Move between Needs you items' },
    ],
  },
  {
    title: 'Needs you',
    entries: [
      { keys: [['N']], what: 'Jump to Next up, the most urgent item' },
      { keys: [['A']], what: 'Allow the focused item (tool and decision items)' },
      { keys: [['D']], what: 'Deny the focused item' },
      { keys: [['S']], what: 'Snooze the focused item for an hour' },
      { keys: [['Shift', 'S']], what: 'Snooze the focused item until 8:30 tomorrow' },
    ],
  },
];

/** The one footer line: the keys that matter most, short. */
export const FOOTER_KEYS: { keys: string[]; what: string }[] = [
  { keys: ['J', 'K'], what: 'move' },
  { keys: ['Enter'], what: 'select' },
  { keys: [MAIN_DEFS[0].key!, MAIN_DEFS[MAIN_DEFS.length - 1].key!], what: 'views' },
  { keys: ['N'], what: 'next up' },
  { keys: ['?'], what: 'shortcuts' },
];

/** The footer line as a sentence for a screen reader: the same keys, never a different count of pages. */
export const KEY_HINT_TEXT = `Press J and K to move, Enter to select, ${MAIN_DEFS[0].key} to ${MAIN_DEFS[MAIN_DEFS.length - 1].key} for the pages, N for Next up and ? for every shortcut.`;

/** Whether the "?" overlay is open. */
export const useShortcuts = create<{ open: boolean; set: (v: boolean) => void }>((set) => ({ open: false, set: (open) => set({ open }) }));
