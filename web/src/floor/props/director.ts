// Runs the job holograms: picks who shows one (HoloSchedule), borrows a pooled Holo of the right kind,
// rises it over the agent's desk and fades it out when the work stops. Holds no React state; the
// WorkProps component calls update() once per frame. Nothing here allocates per frame once the pools
// are warm (a pool grows only when an agent of a kind that has none free starts working).
import { Group } from 'three';
import type { FloorRuntime } from '../runtime.ts';
import { Holo } from './holos.ts';
import { HoloSchedule, MAX_HOLOGRAMS, holoKindFor, isWorkingAtDesk, type HoloKind } from './select.ts';

export interface AgentLook {
  kind: HoloKind;
  color: string;
}

/** Kind and colour per agent id, from the agent list (id first, icon second). */
export function lookups(agents: readonly { id: string; icon?: string; color?: string }[], fallback: (i: number) => string): Map<string, AgentLook> {
  const map = new Map<string, AgentLook>();
  agents.forEach((a, i) => map.set(a.id, { kind: holoKindFor(a), color: a.color || fallback(i) }));
  return map;
}

interface Active {
  id: string;
  holo: Holo;
  want: boolean;
  /** Offsets the animation so holograms are not in lockstep. */
  phase: number;
}

const RISE_PER_S = 3.2;
const FADE_PER_S = 4.6;
const CALM_PER_S = 6;

export class HoloDirector {
  /** Add this to the scene; holograms are children of it while they show. */
  readonly group = new Group();
  private readonly schedule = new HoloSchedule();
  private readonly active: Active[] = [];
  private readonly pools = new Map<HoloKind, Holo[]>();
  private readonly all: Holo[] = [];
  private readonly spare: Active[] = [];
  private disposed = false;
  /** Bumps whenever a hologram starts or finishes, so callers can mirror the list only when it changes. */
  version = 0;

  /** Holograms currently visible or fading (never more than MAX_HOLOGRAMS). */
  get count(): number {
    return this.active.length;
  }

  /** Ids with a hologram right now, most recently acquired last. For tests and the verification hook. */
  activeIds(): string[] {
    return this.active.map((a) => a.id);
  }

  update(runtime: FloorRuntime, looks: ReadonlyMap<string, AgentLook>, dt: number, calm: boolean): void {
    if (this.disposed) return;
    const sim = runtime.sim;
    const layout = runtime.layout;
    const schedule = this.schedule;
    schedule.begin();
    if (sim && layout) {
      const figs = sim.figures;
      for (let i = 0; i < figs.length; i++) {
        const f = figs[i];
        const desk = layout.deskByAgent.get(f.id);
        schedule.offer(f.id, !!desk && desk.furnished && isWorkingAtDesk(f), sim.t);
      }
    }
    const wanted = schedule.commit(MAX_HOLOGRAMS);
    const active = this.active;

    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      a.want = false;
      for (let k = 0; k < wanted.length; k++) {
        if (wanted[k] === a.id) {
          a.want = true;
          break;
        }
      }
    }
    // Newcomers wait for a free slot, so a bumped hologram finishes fading before the fifth appears.
    for (let k = 0; k < wanted.length && active.length < MAX_HOLOGRAMS; k++) {
      let has = false;
      for (let i = 0; i < active.length; i++) {
        if (active[i].id === wanted[k]) {
          has = true;
          break;
        }
      }
      if (!has) this.acquire(wanted[k], looks);
    }

    const t = sim ? sim.t : 0;
    const rate = calm ? CALM_PER_S : RISE_PER_S;
    for (let i = active.length - 1; i >= 0; i--) {
      const a = active[i];
      const h = a.holo;
      const f = sim?.byId.get(a.id);
      const desk = layout?.deskByAgent.get(a.id);
      // The agent or its desk is gone: leave rather than float over nothing.
      if (!desk || !f) a.want = false;
      let level = h.level + (a.want ? rate : -(calm ? CALM_PER_S : FADE_PER_S)) * dt;
      if (level > 1) level = 1;
      if (level <= 0 && !a.want) {
        this.release(i);
        continue;
      }
      if (desk) h.root.position.set(desk.top.x, desk.top.y, desk.top.z);
      // Turned to the viewer, whichever way the camera looks.
      h.root.rotation.y = Number.isFinite(runtime.cameraAz) ? runtime.cameraAz : Math.PI / 4;
      h.place(level < 0 ? 0 : level, t + a.phase, calm);
    }
  }

  private acquire(id: string, looks: ReadonlyMap<string, AgentLook>): void {
    const look = looks.get(id) ?? { kind: 'cube' as HoloKind, color: '#EF6099' };
    let pool = this.pools.get(look.kind);
    if (!pool) {
      pool = [];
      this.pools.set(look.kind, pool);
    }
    const holo = pool.pop() ?? this.make(look.kind);
    holo.setColor(look.color);
    holo.level = 0;
    this.group.add(holo.root);
    this.version++;
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    const phase = ((h >>> 0) % 1000) / 100;
    const a = this.spare.pop();
    if (a) {
      a.id = id;
      a.holo = holo;
      a.want = true;
      a.phase = phase;
      this.active.push(a);
    } else {
      this.active.push({ id, holo, want: true, phase });
    }
  }

  private make(kind: HoloKind): Holo {
    const holo = new Holo(kind);
    this.all.push(holo);
    return holo;
  }

  private release(index: number): void {
    const a = this.active[index];
    const last = this.active.length - 1;
    if (index !== last) this.active[index] = this.active[last];
    this.active.length = last;
    this.version++;
    a.holo.place(0, 0, true);
    a.holo.root.removeFromParent();
    this.pools.get(a.holo.kind)?.push(a.holo);
    this.spare.push(a);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const h of this.all) h.dispose();
    this.all.length = 0;
    this.active.length = 0;
    this.pools.clear();
    this.group.removeFromParent();
  }
}
