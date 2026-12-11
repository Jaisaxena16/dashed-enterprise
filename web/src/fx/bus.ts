// The FX bus: semantic events for every live change worth animating.
// detect.ts turns store changes into these events; FxLayer (2D), FloorFx (3D) and components
// listen and decide how to show them. Nothing here touches the DOM, so it is unit-testable.
import type { NeedKind, RunOrigin } from '../../../shared/types.ts';

export type FxTone = 'accent' | 'mint' | 'amber' | 'coral' | 'iris';

export type FxEvent =
  | { type: 'task.created'; taskId: string }
  | { type: 'task.moved'; taskId: string; from: string; to: string }
  | { type: 'task.assigned'; taskId: string; agentId: string }
  | { type: 'run.started'; runId: string; agentId: string; taskId?: string; origin?: RunOrigin }
  | { type: 'run.step'; runId: string; agentId: string; label: string }
  | { type: 'run.done'; runId: string; agentId: string; taskId?: string }
  | { type: 'run.failed'; runId: string; agentId: string; stopped: boolean }
  | { type: 'need.raised'; needId: string; agentId?: string; needKind: NeedKind }
  | { type: 'need.decided'; needId: string; agentId?: string; outcome: 'allowed' | 'denied' | 'expired' | 'dismissed' }
  | { type: 'needs.cleared' }
  | { type: 'triage.started' }
  | { type: 'triage.done' }
  /** Triage ended without a new briefing (an error): end the scan, but never deal the Today cards. */
  | { type: 'triage.failed' }
  | { type: 'agent.added'; agentId: string }
  /** A new employee request landed live (store.requestArrival, never a snapshot or a replay): a relay packet enters the floor and lands on the Service Desk. */
  | { type: 'request.arrived'; requestId: number; ref: string; agentId: string }
  /** Sent by FxLayer when a relay orb reaches a figure on the floor, so the floor can ripple there. */
  | { type: 'relay.landed'; agentId: string; tone: FxTone; color: string };

export type FxType = FxEvent['type'];

export interface FxEnvelope {
  event: FxEvent;
  /** performance.now() when emitted. */
  at: number;
  /** True for the Preview showcase: nothing real happened. */
  preview: boolean;
}

export type FxListener = (env: FxEnvelope) => void;

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

const listeners = new Set<FxListener>();
const warned = new Set<FxListener>();
const sources = new Map<string, { rect: RectLike; until: number }>();

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export const fx = {
  /**
   * Publish an event. Dropped while the tab is hidden, so nothing piles up for later.
   * Listener errors are isolated: one broken effect never stops the others or the app.
   */
  emit(event: FxEvent, opts: { preview?: boolean } = {}): void {
    if (pageHidden()) return;
    const env: FxEnvelope = { event, at: now(), preview: Boolean(opts.preview) };
    for (const l of [...listeners]) {
      try {
        l(env);
      } catch (err) {
        if (!warned.has(l)) {
          warned.add(l);
          console.warn('Dashed: an animation listener failed and was skipped.', err);
        }
      }
    }
  },

  on(listener: FxListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      warned.delete(listener);
    };
  },

  /**
   * Record where the user acted (a card, a row, the command bar) BEFORE sending the request, so
   * the effect for the resulting event starts there. Keys: `agent:<id>`, `run:<id>`, `need:<id>`,
   * `task:<id>`, `cmd`. A mark expires after `ttlMs`.
   */
  markSource(key: string, rect: RectLike, ttlMs = 6000): void {
    sources.set(key, { rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, until: now() + ttlMs });
    if (sources.size > 64) {
      const t = now();
      for (const [k, v] of sources) if (v.until < t) sources.delete(k);
    }
  },

  /** Drop a mark without using it (the request failed, so no effect should leave from there). */
  clearSource(key: string): void {
    sources.delete(key);
  },

  /** Take (and clear) a fresh source mark; null when missing or expired. */
  takeSource(key: string): RectLike | null {
    const s = sources.get(key);
    if (!s) return null;
    sources.delete(key);
    return s.until >= now() ? s.rect : null;
  },

  /** For tests. */
  _reset(): void {
    listeners.clear();
    warned.clear();
    sources.clear();
  },
};

/** Status colours used by every effect (match theme.css). */
export const TONE_HEX: Record<FxTone, string> = {
  accent: '#FD6029',
  mint: '#1D1D1F',
  amber: '#FD6029',
  coral: '#C33402',
  iris: '#6B6964',
};
