// One tab stop per list of cards (PERF-01, A11Y-11). Tab lands on one card of a column or table, the arrow keys, J and K
// move between cards, Enter steps into a card and Tab then walks its own controls, and Escape steps back out to the card.
// A card's inner controls are parked (tabindex -1) while the card is not the one you are in, and put back when you enter it.
import { useEffect } from 'react';

const INNER = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
const CARD = '[data-kn-row="focus"]';

function park(n: HTMLElement): void {
  if (n.dataset.rv !== undefined) return;
  const was = n.getAttribute('tabindex');
  n.dataset.rv = was ?? '';
  n.setAttribute('tabindex', '-1');
}
function unpark(n: HTMLElement): void {
  if (n.dataset.rv === undefined) return;
  const was = n.dataset.rv;
  delete n.dataset.rv;
  if (was === '') n.removeAttribute('tabindex');
  else n.setAttribute('tabindex', was);
}

/** Applies the one-tab-stop rule to every card under `root`, and keeps it applied as cards come and go. */
export function useRovingCards(root: HTMLElement | null): void {
  useEffect(() => {
    if (!root) return;
    let current: string | null = null; // the data-win-key of the card that has the tab stop
    let entered: HTMLElement | null = null;
    let queued = false;

    const keyOf = (card: Element) => card.closest('[data-win-key]')?.getAttribute('data-win-key') ?? '';

    const apply = () => {
      queued = false;
      const cards = Array.from(root.querySelectorAll<HTMLElement>(CARD));
      if (!cards.length) return;
      let cur = current === null ? undefined : cards.find((c) => keyOf(c) === current);
      if (!cur) cur = cards[0];
      for (const card of cards) {
        card.tabIndex = card === cur ? 0 : -1;
        const open = card === entered && card.isConnected;
        for (const n of card.querySelectorAll<HTMLElement>(INNER)) (open ? unpark : park)(n);
        // Parked controls no longer match INNER (tabindex -1), so the ones put back must be found by their mark too.
        if (open) for (const n of card.querySelectorAll<HTMLElement>('[data-rv]')) unpark(n);
      }
    };
    const queue = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(apply);
    };

    const onIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement;
      const card = t.closest<HTMLElement>(CARD);
      if (!card || !root.contains(card)) return;
      current = keyOf(card);
      entered = card === t ? null : card;
      apply();
    };
    const onOut = (e: FocusEvent) => {
      if (root.contains(e.relatedTarget as Node | null)) return;
      entered = null;
      queue();
    };
    // Escape from a control inside a card goes back to the card (a menu or list box that is open takes the key first).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement;
      const card = t.closest<HTMLElement>(CARD);
      if (!card || card === t || !root.contains(card)) return;
      if (document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]') || t.closest('[aria-expanded="true"]')) return;
      e.preventDefault();
      card.focus({ preventScroll: true });
    };

    const mo = new MutationObserver(queue);
    mo.observe(root, { childList: true, subtree: true });
    root.addEventListener('focusin', onIn);
    root.addEventListener('focusout', onOut);
    root.addEventListener('keydown', onKey);
    apply();
    return () => {
      mo.disconnect();
      root.removeEventListener('focusin', onIn);
      root.removeEventListener('focusout', onOut);
      root.removeEventListener('keydown', onKey);
      for (const n of root.querySelectorAll<HTMLElement>('[data-rv]')) unpark(n);
    };
  }, [root]);
}
