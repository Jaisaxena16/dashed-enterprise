// Skill picker: the whole skill catalogue (about 870 skills), searchable, grouped by category and
// rendered a page at a time so it stays fast. This file also holds the catalogue hooks, the small
// GET hook and the dialog focus scope that the other views and dialogs share.
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Lock, Search, X } from 'lucide-react';
import type { McpServerInfo, SkillCategory, SkillInfo } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { errorText, loadMcp, loadSkills, trapTab } from '../hooks.ts';
import { Button, Spinner, cx } from '../ui/kit.tsx';
import { Badge } from './vwKit.tsx';
import { Select } from '../ui/Select.tsx';
import './views.css';

// ---------------------------------------------------------------- dialog focus

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * For content inside the kit Modal: moves focus into the dialog when it opens (an element marked
 * data-autofocus first), keeps Tab and Shift+Tab inside it, and gives focus back to whatever had it
 * when the dialog closes. Lays out as if it were not there (display: contents).
 */
export function FocusScope({ active, children }: { active: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const id = requestAnimationFrame(() => {
      const root = ref.current;
      if (!root || root.contains(document.activeElement)) return;
      const target = root.querySelector<HTMLElement>('[data-autofocus]') ?? root.querySelector<HTMLElement>(FOCUSABLE);
      target?.focus();
    });
    return () => {
      cancelAnimationFrame(id);
      const now = document.activeElement;
      const lost = !now || now === document.body || !!ref.current?.contains(now);
      if (before?.isConnected && lost) before.focus();
    };
  }, [active]);
  return (
    <div ref={ref} className="vw-scope" onKeyDown={trapTab}>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- data hooks

export interface Loaded<T> {
  data?: T;
  error?: string;
  loading: boolean;
  reload: () => void;
}

/** GET a JSON endpoint. Pass null to wait (nothing is fetched). Keeps the last data while reloading. */
export function useApiGet<T>(url: string | null): Loaded<T> {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: url !== null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (url === null) return;
    let live = true;
    setState((s) => ({ data: s.data, loading: true }));
    api.get<T>(url).then(
      (data) => {
        if (live) setState({ data, loading: false });
      },
      (err: unknown) => {
        if (live) setState((s) => ({ data: s.data, error: errorText(err), loading: false }));
      },
    );
    return () => {
      live = false;
    };
  }, [url, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

// The last list each loader returned, so a picker that opens again renders at once.
const lastLists = new Map<() => Promise<unknown[]>, unknown[]>();

/** A catalogue from one of the shared loaders in hooks.ts (fetched once per page load, retried on error). */
function useCatalogue<T>(load: () => Promise<T[]>): { items: T[]; loading: boolean; error?: string; reload: () => void } {
  const [state, setState] = useState<{ items: T[]; loading: boolean; error?: string }>(() => {
    const last = lastLists.get(load) as T[] | undefined;
    return { items: last ?? [], loading: !last };
  });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    load().then(
      (items) => {
        const list = Array.isArray(items) ? items : [];
        lastLists.set(load, list);
        if (live) setState({ items: list, loading: false });
      },
      (err: unknown) => {
        if (live) setState((s) => ({ items: s.items, loading: false, error: errorText(err) }));
      },
    );
    return () => {
      live = false;
    };
  }, [load, nonce]);
  const reload = useCallback(() => {
    setState((s) => ({ items: s.items, loading: true }));
    setNonce((n) => n + 1);
  }, []);
  return { ...state, reload };
}

export const useSkillCatalogue = () => useCatalogue<SkillInfo>(loadSkills);
export const useMcpCatalogue = () => useCatalogue<McpServerInfo>(loadMcp);

// ---------------------------------------------------------------- vocabulary

export const CATEGORY_ORDER: SkillCategory[] = [
  'planning',
  'research',
  'review',
  'testing',
  'fixing',
  'security',
  'robustness',
  'design',
  'motion',
  'marketing',
  'business',
  'finance',
  'legal',
  'writing',
  'data',
  'media',
  'meta',
  'other',
];

export const CATEGORY_LABEL: Record<SkillCategory, string> = {
  planning: 'Planning',
  research: 'Research',
  review: 'Review',
  testing: 'Testing',
  fixing: 'Fixing',
  security: 'Security',
  robustness: 'Robustness',
  design: 'Design',
  motion: 'Motion',
  marketing: 'Marketing',
  business: 'Business',
  finance: 'Finance',
  legal: 'Legal',
  writing: 'Writing',
  data: 'Data',
  media: 'Media',
  meta: 'Claude Code and skills',
  other: 'Other',
};

/** Where a skill comes from, in plain words: your own, Claude Code's, or the plugin's name. */
export function skillSource(source: string): string {
  if (source === 'user') return 'Yours';
  if (source === 'bundled') return 'Claude Code';
  return source || 'Unknown';
}

const categoryRank = (c: SkillCategory) => {
  const i = CATEGORY_ORDER.indexOf(c);
  return i === -1 ? CATEGORY_ORDER.length : i;
};

// ---------------------------------------------------------------- the picker

const PAGE = 60;

export function SkillPicker({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const { items, loading, error, reload } = useSkillCatalogue();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<SkillCategory | 'all'>('all');
  const [chosenOnly, setChosenOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const q = useDeferredValue(query.trim().toLowerCase());
  const listRef = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  const chosen = useMemo(() => new Set(value), [value]);
  const byId = useMemo(() => new Map(items.map((s) => [s.id, s])), [items]);
  const hay = useMemo(
    () => new Map(items.map((s) => [s.id, `${s.id} ${s.name} ${s.description} ${s.source} ${CATEGORY_LABEL[s.category] ?? ''}`.toLowerCase()])),
    [items],
  );
  const counts = useMemo(() => {
    const m = new Map<SkillCategory, number>();
    for (const s of items) m.set(s.category, (m.get(s.category) ?? 0) + 1);
    return m;
  }, [items]);

  const filtered = useMemo(() => {
    const terms = q.split(/\s+/).filter(Boolean);
    return items
      .filter(
        (s) =>
          (category === 'all' || s.category === category) &&
          (!chosenOnly || chosen.has(s.id)) &&
          (!terms.length || terms.every((t) => (hay.get(s.id) ?? '').includes(t))),
      )
      .sort((a, b) => categoryRank(a.category) - categoryRank(b.category) || a.name.localeCompare(b.name));
  }, [items, q, category, chosenOnly, chosen, hay]);

  const filteredCounts = useMemo(() => {
    const m = new Map<SkillCategory, number>();
    for (const s of filtered) m.set(s.category, (m.get(s.category) ?? 0) + 1);
    return m;
  }, [filtered]);

  // A new search or filter starts at the top again. Done in the change handlers, in the same event as the
  // change, never in an effect keyed on the typed text (that left a pending update after every keystroke).
  const backToTop = () => {
    setLimit(PAGE);
    listRef.current?.scrollTo({ top: 0 });
  };

  const hasMore = filtered.length > limit;
  // Load the next page when the end of the list scrolls into view.
  useEffect(() => {
    const el = sentinel.current;
    const root = listRef.current;
    if (!hasMore || !el || !root || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setLimit((l) => l + PAGE);
      },
      { root, rootMargin: '240px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, limit]);

  // Stable identity (reads the latest value from a ref) so memoised rows do not re-render on every change.
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const toggle = useCallback((id: string) => {
    const { value: v, onChange: change } = latest.current;
    change(v.includes(id) ? v.filter((x) => x !== id) : [...v, id]);
  }, []);

  const groups = useMemo(() => {
    const out: { cat: SkillCategory; skills: SkillInfo[] }[] = [];
    for (const s of filtered.slice(0, limit)) {
      const last = out[out.length - 1];
      if (last && last.cat === s.category) last.skills.push(s);
      else out.push({ cat: s.category, skills: [s] });
    }
    return out;
  }, [filtered, limit]);

  return (
    <div className="vw-skills">
      <div className="vw-chips" aria-label="Chosen core skills">
        {value.length ? (
          value.map((id) => {
            const s = byId.get(id);
            const missing = !s && !loading && items.length > 0;
            return (
              <span
                key={id}
                className={cx('vw-chip', missing && 'vw-chip--missing')}
                title={missing ? 'This skill is not on this computer any more.' : s?.description}
              >
                {s?.name ?? id}
                <button type="button" className="vw-chip__x" aria-label={`Remove ${s?.name ?? id}`} onClick={() => toggle(id)}>
                  <X aria-hidden />
                </button>
              </span>
            );
          })
        ) : (
          <span className="vw-muted">No core skills chosen yet.</span>
        )}
      </div>

      <div className="vw-skills__bar">
        <label className="vw-search vw-search--grow">
          <Search aria-hidden />
          <input
            className="input"
            type="search"
            placeholder="Search skills by name or purpose"
            aria-label="Search skills"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              backToTop();
            }}
          />
        </label>
        <Select<SkillCategory | 'all'>
          wrapClassName="sel--auto"
          aria-label="Skill category"
          value={category}
          onChange={(v) => {
            setCategory(v);
            backToTop();
          }}
          searchable={false}
          menuMinWidth={240}
          options={[
            { value: 'all' as const, label: `All categories (${items.length})` },
            ...CATEGORY_ORDER.filter((c) => counts.get(c)).map((c) => ({ value: c, label: `${CATEGORY_LABEL[c]} (${counts.get(c)})` })),
          ]}
        />
        <Button variant="quiet" className={cx('vw-press', chosenOnly && 'vw-press--on')} aria-pressed={chosenOnly} onClick={() => {
            setChosenOnly((v) => !v);
            backToTop();
          }}>
          Chosen only ({value.length})
        </Button>
      </div>

      <div ref={listRef} className="vw-skills__list" aria-busy={loading} aria-label="Skill catalogue" role="group">
        {loading && !items.length ? (
          <div className="vw-skills__state">
            <Spinner />
            <span>Loading the skill catalogue.</span>
          </div>
        ) : error && !items.length ? (
          <div className="vw-skills__state">
            <span>The skill catalogue did not load. {error}</span>
            <Button size="sm" onClick={reload}>
              Try again
            </Button>
          </div>
        ) : !filtered.length ? (
          <div className="vw-skills__state">
            <span>{chosenOnly && !value.length ? 'No core skills chosen yet.' : 'No skills match. Try fewer or different words.'}</span>
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.cat} role="group" aria-label={CATEGORY_LABEL[g.cat]}>
              <div className="vw-skills__group">
                <span>{CATEGORY_LABEL[g.cat] ?? g.cat}</span>
                <span className="num">{filteredCounts.get(g.cat) ?? g.skills.length}</span>
              </div>
              {g.skills.map((s) => (
                <SkillRow key={s.id} skill={s} checked={chosen.has(s.id)} onToggle={toggle} />
              ))}
            </div>
          ))
        )}
        {hasMore ? (
          <div ref={sentinel} className="vw-more">
            <Button variant="ghost" size="sm" onClick={() => setLimit((l) => l + PAGE)}>
              Show more ({filtered.length - limit} left)
            </Button>
          </div>
        ) : null}
      </div>
      <p className="vw-skills__count" aria-live="polite">
        {items.length ? `Showing ${Math.min(limit, filtered.length)} of ${filtered.length} skills.` : ''}
      </p>
    </div>
  );
}

const SkillRow = memo(function SkillRow({ skill, checked, onToggle }: { skill: SkillInfo; checked: boolean; onToggle: (id: string) => void }) {
  return (
    <label className={cx('vw-skill', checked && 'vw-skill--on')}>
      <input type="checkbox" checked={checked} onChange={() => onToggle(skill.id)} />
      <span className="vw-skill__main">
        <span className="vw-skill__name">
          {skill.name}
          {skill.id !== skill.name ? <span className="vw-skill__id">{skill.id}</span> : null}
        </span>
        {skill.description ? <span className="vw-skill__desc">{skill.description}</span> : null}
        {!skill.autoPick ? (
          <span className="vw-skill__lock">
            <Lock aria-hidden />
            <span>
              Never picked automatically{skill.blockReason ? `: ${skill.blockReason.replace(/[.\s]+$/, '')}.` : '.'} Add it here only if this agent should
              always have it.
            </span>
          </span>
        ) : null}
      </span>
      <span className="vw-skill__badges">
        <Badge>{skillSource(skill.source)}</Badge>
        {skill.autoPick ? (
          <Badge tone="mint">Auto-pick</Badge>
        ) : (
          <Badge tone="amber" icon={Lock}>
            Manual only
          </Badge>
        )}
      </span>
    </label>
  );
});
