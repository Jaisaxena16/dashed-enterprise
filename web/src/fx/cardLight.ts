// Card light: a soft radial highlight that follows the pointer over a card, plus a 2 px lift (CSS in fx-motion.css).
// One delegated pointermove listener for the whole app. The pointer position is written as two CSS variables on the one
// card under the pointer, once per animation frame, so React never re-renders.
// It stands down on touch, on a device with no hover, and whenever motion is reduced (checked on every move, so the
// Settings switch takes effect at once).
import { motionReduced } from './prefs.ts';

/** The cards that carry the light: the white cards, the stat tiles and the orange and black tone cards. */
export const CARD_SELECTOR = ['.td-tile', '.vw-card', '.vw-panel', '.vw-hero', '.vw-acard', '.vw-connect', '.rq-card', '.rn-card', '.mc-card', '.ops-card', '.tone-orange', '.tone-black'].join(',');

/** A card this tall is a page section (a table, a board), not a card: it gets the light but never the lift. */
const LIFT_MAX_W = 1500;
const LIFT_MAX_H = 420;

let installed = false;

export function installCardLight(): () => void {
  if (installed || typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  installed = true;
  const hoverable = window.matchMedia('(hover: hover) and (pointer: fine)');
  let lit: HTMLElement | null = null;
  let pending: { card: HTMLElement; x: number; y: number } | null = null;
  let raf = 0;

  const unlight = () => {
    if (lit) {
      lit.removeAttribute('data-lit');
      lit = null;
    }
    pending = null;
  };

  const flush = () => {
    raf = 0;
    const p = pending;
    pending = null;
    if (!p || !p.card.isConnected) return;
    // One box read, then the writes.
    const r = p.card.getBoundingClientRect();
    if (lit !== p.card) {
      if (lit) lit.removeAttribute('data-lit');
      lit = p.card;
      if (r.width > LIFT_MAX_W || r.height > LIFT_MAX_H) p.card.setAttribute('data-nolift', '');
      p.card.setAttribute('data-lit', '');
    }
    p.card.style.setProperty('--lx', `${Math.round(p.x - r.left)}px`);
    p.card.style.setProperty('--ly', `${Math.round(p.y - r.top)}px`);
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || !hoverable.matches || motionReduced()) {
      if (lit) unlight();
      return;
    }
    const target = e.target instanceof Element ? e.target : null;
    let card = target ? (target.closest(CARD_SELECTOR) as HTMLElement | null) : null;
    // Never a card inside a card: the outermost card owns the light.
    while (card?.parentElement?.closest(CARD_SELECTOR)) card = card.parentElement.closest(CARD_SELECTOR) as HTMLElement;
    if (!card) {
      if (lit) unlight();
      return;
    }
    pending = { card, x: e.clientX, y: e.clientY };
    if (!raf) raf = requestAnimationFrame(flush);
  };
  const onLeave = () => unlight();

  document.addEventListener('pointermove', onMove, { passive: true });
  document.documentElement.addEventListener('pointerleave', onLeave);
  window.addEventListener('blur', onLeave);
  return () => {
    document.removeEventListener('pointermove', onMove);
    document.documentElement.removeEventListener('pointerleave', onLeave);
    window.removeEventListener('blur', onLeave);
    if (raf) cancelAnimationFrame(raf);
    unlight();
    installed = false;
  };
}
