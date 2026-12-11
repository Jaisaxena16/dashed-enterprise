// When may the Needs you list move keyboard focus by itself? Only when it cannot take focus away from
// something the person is using. Pure, so it is unit-tested without a DOM (tests/needs-focus.test.ts).

/** Where focus is right now: on the page body (or nowhere), inside the Needs you list, or somewhere else. */
export type FocusWhere = 'none' | 'list' | 'elsewhere';

export interface HandOffInput {
  where: FocusWhere;
  /** The need id of the row that holds focus, when focus is inside a row. */
  activeRowId?: string;
  /** A modal dialog (the run drawer, a form) is open and the list is not inside it. */
  foreignModalOpen: boolean;
}

/** After a keyboard decision (A or D), focus follows to the next row unless the person has moved on. */
export function mayFollowKeyboardDecision(i: HandOffInput): boolean {
  if (i.foreignModalOpen) return false;
  return i.where === 'none' || i.where === 'list';
}

/**
 * A row that held focus has left the list. Hand focus to the nearest remaining row only when focus was
 * inside the leaving row or has fallen to the body, never out of a field the person is typing in, and
 * never behind an open modal dialog.
 */
export function mayHandOffLostFocus(i: HandOffInput, lostRowId: string): boolean {
  if (i.foreignModalOpen) return false;
  if (i.where === 'none') return true;
  return i.where === 'list' && i.activeRowId === lostRowId;
}

/** Classify document.activeElement for the two helpers above. Works on plain DOM nodes. */
export function classifyFocus(active: Element | null, list: Element | null, body: Element | null): { where: FocusWhere; activeRowId?: string } {
  if (!active || active === body || active === active.ownerDocument?.documentElement) return { where: 'none' };
  if (list && list.contains(active)) {
    const row = active.closest<HTMLElement>('[data-need-row]');
    return { where: 'list', activeRowId: row?.dataset.needRow };
  }
  return { where: 'elsewhere' };
}
