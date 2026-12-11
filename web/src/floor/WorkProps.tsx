// Job holograms: a different animated hologram over each agent's desk while it works (
// "Job holograms"). The pure choice of who shows one lives in props/select.ts, the shapes in
// props/holos.ts and the pooling in props/director.ts. At most four are visible at once.
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { Group } from 'three';
import { colorForIndex } from '../../../shared/palette.ts';
import { useDashed } from '../store.ts';
import { safeHex } from './assets.ts';
import { HoloDirector, lookups, type AgentLook } from './props/director.ts';
import type { FloorRuntime } from './runtime.ts';

declare global {
  interface Window {
    /** Agent ids with a job hologram showing right now, for verification. */
    __dashedHolograms?: string[];
  }
}

export const WorkProps = memo(function WorkProps({ runtime }: { runtime: FloorRuntime }) {
  const agents = useDashed((s) => s.agents);
  const rosterKey = agents.map((a) => `${a.id}\u0001${a.icon}\u0001${a.color}`).join('\u0002');
  const looks = useMemo(
    () => lookups(agents.map((a, i) => ({ id: a.id, icon: a.icon, color: safeHex(a.color, colorForIndex(i)) })), colorForIndex),
    // The roster key captures every field used here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rosterKey],
  );
  const looksRef = useRef<ReadonlyMap<string, AgentLook>>(looks);
  const hostRef = useRef<Group>(null);
  const directorRef = useRef<HoloDirector | null>(null);
  const seen = useRef(-1);

  useLayoutEffect(() => {
    looksRef.current = looks;
  }, [looks]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const director = new HoloDirector();
    host.add(director.group);
    directorRef.current = director;
    return () => {
      directorRef.current = null;
      director.dispose();
      window.__dashedHolograms = [];
    };
  }, []);

  useFrame((_, delta) => {
    const d = directorRef.current;
    if (!d) return;
    try {
      d.update(runtime, looksRef.current, Math.min(0.1, delta), runtime.reducedMotion);
      if (d.version !== seen.current) {
        seen.current = d.version;
        const ids = d.activeIds();
        window.__dashedHolograms = ids;
        runtime.holoIds.clear();
        for (const id of ids) runtime.holoIds.add(id);
      }
    } catch (err) {
      // A hologram must never break the floor: skip this frame and say so once.
      if (!warned) {
        warned = true;
        console.warn('Dashed: a job hologram failed and was skipped.', err);
      }
    }
  }, -2);

  return <group ref={hostRef} />;
});

let warned = false;
