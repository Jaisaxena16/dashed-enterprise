// Watches the store (and the triage store) and publishes FxEvents for live changes through the bus.
// Mounted once, in the app shell.
// - Subscribes to useDashed and useTriage outside React render and keeps the previous FxState.
// - On every change it builds the next FxState, calls detect(prev, next, Date.now(), quietUntil) and
//   emits each event.
// - connected false -> true opens a 2.5 s quiet window, so events replayed after a reconnect are history.
// - Toasts for live run endings only (the Preview never goes through here): "<Agent> finished: <title>."
//   and "<Agent> stopped with an error: <title>.", and none for a run the owner stopped.
// - A request that arrives live (store.requestArrival, set only by a 'request' event with arrived:true) emits one
//   request.arrived and raises the toast "New request REQ-0002 from Alex." (the toast shows even with reduced motion;
//   the FX layers decide what moves). The quiet window after a reconnect and a repeated id stay silent.
// - Never throws: the diff is wrapped in try/catch and a failure is logged once.
import { useEffect } from 'react';
import { useTriage } from '../hooks.ts';
import { useDashed, type DashedState } from '../store.ts';
import { SERVICE_DESK_ID, arrivalToast, shouldCelebrate } from '../requests.ts';
import { fx } from './bus.ts';
import { detect, runToasts, type FxState } from './detect.ts';

/** Replayed events after a reconnect arrive within this window and are not celebrated. */
export const QUIET_AFTER_CONNECT_MS = 2500;

function buildState(s: DashedState, triage: { running: boolean; lastOk: boolean }): FxState {
  return {
    ready: s.ready,
    connected: s.connected,
    bootId: s.bootId,
    snapshotSeq: s.snapshotSeq,
    agents: s.agents,
    runs: s.runs,
    needs: s.needs,
    tasks: s.tasks,
    triageRunning: triage.running,
    triageOk: triage.lastOk,
  };
}

function same(a: FxState, b: FxState): boolean {
  return (
    a.ready === b.ready &&
    a.connected === b.connected &&
    a.bootId === b.bootId &&
    a.snapshotSeq === b.snapshotSeq &&
    a.agents === b.agents &&
    a.runs === b.runs &&
    a.needs === b.needs &&
    a.tasks === b.tasks &&
    a.triageRunning === b.triageRunning &&
    a.triageOk === b.triageOk
  );
}

export function useFxDriver(): void {
  useEffect(() => {
    let prev = buildState(useDashed.getState(), useTriage.getState());
    let quietUntil = 0;
    let warned = false;

    const step = () => {
      try {
        const next = buildState(useDashed.getState(), useTriage.getState());
        if (same(prev, next)) return;
        const before = prev;
        // Move on first, so a toast (which changes the store again) sees an unchanged state.
        prev = next;
        const now = Date.now();
        if (!before.connected && next.connected) quietUntil = now + QUIET_AFTER_CONNECT_MS;
        const events = detect(before, next, now, quietUntil);
        for (const e of events) fx.emit(e);
        for (const t of runToasts(events, next)) useDashed.getState().toast(t.level, t.text);
      } catch (err) {
        if (!warned) {
          warned = true;
          console.warn('Dashed: the animation trigger failed and was skipped.', err);
        }
      }
    };

    // Request arrivals: one effect and one toast per live request, never for history.
    let lastArrival = useDashed.getState().requestArrival;
    const celebrated = new Set<number>();
    const arrivals = () => {
      try {
        const a = useDashed.getState().requestArrival;
        if (a === lastArrival) return;
        lastArrival = a;
        if (!a || !useDashed.getState().ready) return;
        if (!shouldCelebrate(Date.now(), quietUntil, celebrated, a.id)) return;
        celebrated.add(a.id);
        if (celebrated.size > 200) celebrated.delete(celebrated.values().next().value as number);
        fx.emit({ type: 'request.arrived', requestId: a.id, ref: a.ref, agentId: a.agentId || SERVICE_DESK_ID });
        useDashed.getState().toast('info', arrivalToast(a));
      } catch (err) {
        if (!warned) {
          warned = true;
          console.warn('Dashed: the request arrival effect failed and was skipped.', err);
        }
      }
    };

    const offStore = useDashed.subscribe(step);
    const offArrivals = useDashed.subscribe(arrivals);
    const offTriage = useTriage.subscribe(step);
    return () => {
      offStore();
      offArrivals();
      offTriage();
    };
  }, []);
}
