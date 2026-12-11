// Which hologram an agent gets, and which agents get one right now. Pure (no three.js, no DOM) so it is
// unit-tested alone (tests/floor-props.test.ts)

export type HoloKind =
  | 'chief'
  | 'researcher'
  | 'reviewer'
  | 'tester'
  | 'auditor'
  | 'fixer'
  | 'approvals'
  | 'governance'
  | 'robustness'
  | 'designer'
  | 'marketer'
  | 'cube';

export const HOLO_KINDS: readonly HoloKind[] = [
  'chief',
  'researcher',
  'reviewer',
  'tester',
  'auditor',
  'fixer',
  'approvals',
  'governance',
  'robustness',
  'designer',
  'marketer',
  'cube',
];

/** At most this many holograms are visible at once; the agents that started working most recently win. */
export const MAX_HOLOGRAMS = 4;

// The agent id decides first (the built-in ids, and ids that clearly contain the role word).
const BY_ID: readonly (readonly [RegExp, HoloKind])[] = [
  [/(^|[-_ ])chief($|[-_ ])|chief[-_ ]?of[-_ ]?staff/, 'chief'],
  [/research/, 'researcher'],
  [/review/, 'reviewer'],
  [/test|\bqa\b/, 'tester'],
  [/audit/, 'auditor'],
  [/fix/, 'fixer'],
  [/approv/, 'approvals'],
  [/govern/, 'governance'],
  [/robust/, 'robustness'],
  [/design/, 'designer'],
  [/market/, 'marketer'],
];

// The icon decides second (lucide names, as stored on the agent).
const BY_ICON: Readonly<Record<string, HoloKind>> = {
  compass: 'chief',
  crown: 'chief',
  telescope: 'researcher',
  search: 'researcher',
  globe: 'researcher',
  'scan-search': 'reviewer',
  'file-search': 'reviewer',
  eye: 'reviewer',
  'flask-conical': 'tester',
  'check-square': 'tester',
  'list-checks': 'tester',
  'shield-check': 'auditor',
  shield: 'auditor',
  'shield-alert': 'auditor',
  wrench: 'fixer',
  puzzle: 'fixer',
  stamp: 'approvals',
  files: 'approvals',
  'file-check': 'approvals',
  scale: 'governance',
  gavel: 'governance',
  activity: 'robustness',
  gauge: 'robustness',
  'heart-pulse': 'robustness',
  palette: 'designer',
  layout: 'designer',
  'layout-dashboard': 'designer',
  'pen-tool': 'designer',
  megaphone: 'marketer',
  radio: 'marketer',
  rss: 'marketer',
};

/** The hologram kind for an agent: by id first, by icon second, otherwise a turning cube. */
export function holoKindFor(agent: { id: string; icon?: string }): HoloKind {
  const id = String(agent.id ?? '').toLowerCase();
  for (const [re, kind] of BY_ID) if (re.test(id)) return kind;
  const icon = String(agent.icon ?? '').toLowerCase().trim();
  return BY_ICON[icon] ?? 'cube';
}

/** True while a figure stands at its desk working: the only time its hologram shows. */
export function isWorkingAtDesk(f: { state: string; arrived: boolean; goal: string }): boolean {
  return f.state === 'working' && f.arrived && f.goal === 'desk';
}

interface Cand {
  id: string;
  since: number;
}

/**
 * Decides which agents show a hologram. Call begin(), offer() for every figure, then commit(): the
 * visible ids come back most recent worker first, capped. Reuses its arrays, so it is safe per frame.
 */
export class HoloSchedule {
  private readonly since = new Map<string, number>();
  private readonly cand: Cand[] = [];
  private n = 0;
  /** Ids chosen by the last commit(), most recent worker first. */
  readonly visible: string[] = [];

  begin(): void {
    this.n = 0;
  }

  /** `working` false forgets the agent, so its next work session counts as new. */
  offer(id: string, working: boolean, t: number): void {
    if (!working) {
      if (this.since.size > 0) this.since.delete(id);
      return;
    }
    let s = this.since.get(id);
    if (s === undefined) {
      s = t;
      this.since.set(id, s);
    }
    const c = this.cand[this.n];
    if (c) {
      c.id = id;
      c.since = s;
    } else {
      this.cand[this.n] = { id, since: s };
    }
    this.n++;
  }

  commit(max: number = MAX_HOLOGRAMS): readonly string[] {
    const list = this.cand;
    const n = this.n;
    // Insertion sort: newest first, then by id so equal times stay stable. n is at most a few dozen.
    for (let i = 1; i < n; i++) {
      const x = list[i];
      let j = i - 1;
      while (j >= 0 && (list[j].since < x.since || (list[j].since === x.since && list[j].id > x.id))) {
        list[j + 1] = list[j];
        j--;
      }
      list[j + 1] = x;
    }
    this.visible.length = 0;
    for (let i = 0; i < n && i < max; i++) this.visible.push(list[i].id);
    return this.visible;
  }

  forget(id: string): void {
    this.since.delete(id);
  }
}
