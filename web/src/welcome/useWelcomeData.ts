// What the welcome asks the server for: the Connection card's answer (B4) and the skill and MCP catalogue. Both read only.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ROUTES } from '../../../shared/api.ts';
import type { ConnectionInfo, McpServerInfo, SkillInfo } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText, loadMcp, loadSkills } from '../hooks.ts';
import { bootGoneTime, whenBootGone } from './welcomeOpen.ts';

/** The first look at a connection is held this long, so the line has time to draw before the answer lands on it. */
const MIN_CHECKING_MS = 1100;

export interface ConnectionState {
  info?: ConnectionInfo;
  loading: boolean;
  failed?: string;
  /** Asks again, past the cache. The server holds a good answer for 30 seconds, so a second press inside that returns it. */
  check: () => void;
}

export function useConnection(reduced: boolean): ConnectionState {
  const [info, setInfo] = useState<ConnectionInfo | undefined>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | undefined>();
  const seq = useRef(0);

  const run = useCallback(
    async (refresh: boolean) => {
      const mine = ++seq.current;
      setLoading(true);
      const started = Date.now();
      let next: ConnectionInfo | undefined;
      let err: string | undefined;
      try {
        next = await (refresh ? api.post<ConnectionInfo>(path(ROUTES.connectionRefresh)) : api.get<ConnectionInfo>(path(ROUTES.connection)));
      } catch (e) {
        err = errorText(e);
      }
      // The hold counts from the moment the boot screen is gone, so the person sees the line being drawn.
      if (!reduced) await whenBootGone();
      const wait = reduced ? 0 : MIN_CHECKING_MS - (Date.now() - Math.max(started, bootGoneTime()));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (mine !== seq.current) return;
      setInfo(next);
      setFailed(err);
      setLoading(false);
    },
    [reduced],
  );

  useEffect(() => {
    void run(false);
    return () => {
      seq.current += 1; // a late answer after the welcome closed is dropped
    };
  }, [run]);

  return { info, loading, failed, check: () => void run(true) };
}

export interface Catalogue {
  skills?: SkillInfo[];
  mcp?: McpServerInfo[];
  /** The catalogue could not be read (both lists, or either). */
  failed?: boolean;
}

export function useCatalogue(): Catalogue {
  const [skills, setSkills] = useState<SkillInfo[] | undefined>();
  const [mcp, setMcp] = useState<McpServerInfo[] | undefined>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadSkills()
      .then((s) => live && setSkills(s))
      .catch(() => {
        if (!live) return;
        setSkills([]);
        setFailed(true);
      });
    loadMcp()
      .then((m) => live && setMcp(m))
      .catch(() => {
        if (!live) return;
        setMcp([]);
        setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);
  return { skills, mcp, failed };
}
