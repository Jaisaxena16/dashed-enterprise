// Per-browser conveniences for the mission control wall. Every read and write is wrapped, because private windows and blocked
// site data make localStorage throw; the board works the same without it.
import { useSyncExternalStore } from 'react';

const SOUND_KEY = 'dashed.switchboard.sound';
const EOD_KEY = 'dashed.switchboard.eod';

function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function write(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // the choice still holds for this tab
  }
}

const listeners = new Set<() => void>();
let sound = read(SOUND_KEY) === '1';
const notify = (): void => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The soft click when a capsule snaps onto a track. Off by default. */
export const getSoundOn = (): boolean => sound;
export function setSoundOn(next: boolean): void {
  sound = next;
  write(SOUND_KEY, next ? '1' : '0');
  notify();
}
export const useSoundOn = (): boolean => useSyncExternalStore(subscribe, getSoundOn, getSoundOn);

/** The day the end-of-day moment last showed (local date, yyyy-mm-dd). */
export const lastEndOfDay = (): string | undefined => read(EOD_KEY) ?? undefined;
export const markEndOfDay = (day: string): void => write(EOD_KEY, day);
export function localDay(now = Date.now()): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

let ctx: AudioContext | undefined;
/** A very quiet 25 ms tick, only when the person switched sound on. */
export function clickSound(): void {
  if (!sound) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1180, t);
    osc.frequency.exponentialRampToValueAtTime(760, t + 0.03);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.045, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.06);
  } catch {
    // no audio here: the visual click is enough
  }
}

// ---------------------------------------------------------------- today's goal for the flow strip's ring

const GOAL_KEY = 'dashed.flow.goal';
let goal: number | undefined = (() => {
  const n = Number(read(GOAL_KEY));
  return Number.isFinite(n) && n >= 1 ? Math.round(n) : undefined;
})();

/** The person's own daily goal, when set (Settings can set it; undefined means yesterday's count or 10). */
export const getFlowGoal = (): number | undefined => goal;
export function setFlowGoal(next: number | undefined): void {
  goal = next && Number.isFinite(next) && next >= 1 ? Math.round(next) : undefined;
  write(GOAL_KEY, goal ? String(goal) : '');
  notify();
}
export const useFlowGoal = (): number | undefined => useSyncExternalStore(subscribe, getFlowGoal, getFlowGoal);
