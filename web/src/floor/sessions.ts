// Sessions on the floor: an agent with more than one open session
// shows each extra session as a small glossy orb circling its figure, and the count on its name pill.
// Pure (no three.js, no DOM) so it is unit-tested alone (tests/floor-studio.test.ts).
import type { FigureSession, FigureView } from '../../../shared/figure.ts';

/** At most this many orbs circle one figure; more sessions still count on the label. */
export const MAX_SATELLITES = 5;

/** Studio colours for orbs whose colour is not the agent's own. */
export const SATELLITE_RED = '#FF3B30';
export const SATELLITE_GREY = '#A3A39E';

export type SatelliteTone = 'agent' | 'soft' | 'needs' | 'parked';

export interface SatelliteSpec {
  /** agent: the agent colour; soft: the agent colour lifted toward white (queued); needs: red; parked: grey. */
  tone: SatelliteTone;
  /** Still orbs (resting or parked sessions) hold their place instead of circling. */
  still: boolean;
}

/** The open sessions of a view (older servers and previews may leave the list out). */
export function sessionsOf(view: Pick<FigureView, 'sessions'> | undefined): readonly FigureSession[] {
  return view?.sessions ?? [];
}

/** How many sessions the label counts: the open sessions, or 1 when the figure is busy with no list. */
export function sessionCount(view: Pick<FigureView, 'sessions'> | undefined): number {
  return sessionsOf(view).length;
}

/**
 * One orb per extra session (the first, loudest session is the figure itself), at most MAX_SATELLITES,
 * in the same loudest-first order.
 */
export function satellitesFor(sessions: readonly FigureSession[]): SatelliteSpec[] {
  const out: SatelliteSpec[] = [];
  for (let i = 1; i < sessions.length && out.length < MAX_SATELLITES; i++) {
    const s = sessions[i];
    switch (s.state) {
      case 'needs_you':
        out.push({ tone: 'needs', still: false });
        break;
      case 'parked':
        out.push({ tone: 'parked', still: true });
        break;
      case 'resting':
        out.push({ tone: 'agent', still: true });
        break;
      case 'queued':
        out.push({ tone: 'soft', still: false });
        break;
      default:
        out.push({ tone: 'agent', still: false });
    }
  }
  return out;
}

/** The name pill: "Researcher" or, with more than one open session, "Researcher · 3". */
export function pillText(name: string, count: number): string {
  return count > 1 ? `${name} · ${count}` : name;
}

/** Screen-reader words for one agent's sessions: "Researcher, 3 sessions", or undefined below two. */
export function sessionWords(name: string, count: number): string | undefined {
  return count > 1 ? `${name}, ${count} sessions` : undefined;
}

/** True when two session lists would draw the same orbs and labels. */
export function sameSessions(a: readonly FigureSession[] | undefined, b: readonly FigureSession[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  if (x === y) return true;
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    const p = x[i];
    const q = y[i];
    if (p.runId !== q.runId || p.state !== q.state || p.keepWorking !== q.keepWorking || p.label !== q.label) return false;
  }
  return true;
}
