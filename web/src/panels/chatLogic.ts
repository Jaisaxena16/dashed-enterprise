// The run drawer as a conversation (RunDrawer.tsx): the owner's messages on the right, the agent's replies on the
// left, and the tool work in between folded into quiet activity rows. Pure, so it is tested without a browser
// (tests/chat-logic.test.ts).
import type { Run, RunOrigin, RunStep } from '../../../shared/types.ts';

export type ChatEntry =
  /** The request that started the run (run.prompt), shown as the first message. */
  | { t: 'opening'; key: string; who: string; mine: boolean; text: string; at: string }
  /** "You: ..." at the start of a later turn. */
  | { t: 'owner'; key: string; seq: number; text: string; at: string }
  /** "Dashed: carry on toward the goal" and similar: a small centred note. */
  | { t: 'dashed'; key: string; seq: number; text: string; at: string }
  /** Something the agent said (a 'say' step). */
  | { t: 'agent'; key: string; seq: number; text: string; at: string }
  /** Tool calls, results, skills, approvals and notes between two messages. */
  | { t: 'work'; key: string; seq: number; steps: RunStep[] };

/** Who the opening message is from, by where the run started. */
export const OPENER: Record<RunOrigin, { who: string; mine: boolean }> = {
  manual: { who: 'You', mine: true },
  command: { who: 'You', mine: true },
  drag: { who: 'You, from a task', mine: true },
  session: { who: 'You', mine: true },
  chief: { who: 'Chief of Staff', mine: false },
  autopilot: { who: 'Autopilot, for the Chief of Staff', mine: false },
  chain: { who: 'Chain step', mine: false },
};

function norm(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** True when a step's text is the same answer as the run's summary (steps are cut at 4,000 characters). */
export function sameAnswer(stepText: string, summary: string): boolean {
  const a = norm(stepText);
  const b = norm(summary);
  if (!a || !b) return false;
  if (a === b) return true;
  const head = a.slice(0, 280);
  return head.length >= 60 && b.startsWith(head);
}

/** The conversation, in order. `hidden` is the number of older steps not loaded (the opening is shown only when none are). */
export function chatEntries(run: Pick<Run, 'id' | 'prompt' | 'origin' | 'createdAt' | 'startedAt' | 'summary' | 'status'>, steps: readonly RunStep[], hidden = 0): ChatEntry[] {
  const out: ChatEntry[] = [];
  if (hidden <= 0 && run.prompt?.trim()) {
    const o = OPENER[run.origin] ?? { who: 'You', mine: true };
    out.push({ t: 'opening', key: `open:${run.id}`, who: o.who, mine: o.mine, text: run.prompt.trim(), at: run.startedAt ?? run.createdAt });
  }
  let work: Extract<ChatEntry, { t: 'work' }> | null = null;
  for (const s of steps) {
    if (s.kind === 'say') {
      work = null;
      out.push({ t: 'agent', key: `s:${s.seq}`, seq: s.seq, text: (s.detail && s.detail.trim()) || s.label, at: s.at });
      continue;
    }
    if (s.kind === 'user') {
      work = null;
      if (/^Dashed:/i.test(s.label)) {
        out.push({ t: 'dashed', key: `s:${s.seq}`, seq: s.seq, text: s.label, at: s.at });
      } else {
        const own = s.label.replace(/^You:\s*/i, '');
        const text = s.detail && s.detail.length > own.length ? s.detail.replace(/^You:\s*/i, '') : own;
        out.push({ t: 'owner', key: `s:${s.seq}`, seq: s.seq, text, at: s.at });
      }
      continue;
    }
    if (!work) {
      work = { t: 'work', key: `w:${s.seq}`, seq: s.seq, steps: [] };
      out.push(work);
    }
    work.steps.push(s);
  }
  // The final answer is shown once, as the answer card: drop the agent message that repeats it.
  const ended = !['queued', 'starting', 'working'].includes(run.status);
  if (ended && run.summary) {
    for (let i = out.length - 1; i >= 0; i--) {
      const e = out[i];
      if (e.t === 'owner' || e.t === 'opening') break;
      if (e.t === 'agent') {
        if (sameAnswer(e.text, run.summary)) out.splice(i, 1);
        break;
      }
    }
  }
  return out;
}

/** "4 steps", and how many went wrong. */
export function workSummary(steps: readonly RunStep[]): { text: string; problems: number } {
  const problems = steps.filter((s) => s.kind === 'error' || s.ok === false).length;
  const n = steps.length;
  return { text: `${n} ${n === 1 ? 'step' : 'steps'}`, problems };
}

/** Files Dashed shows inline as readable text, rendered like a message. */
export function isReadableFile(name: string): boolean {
  return /\.(md|markdown|mdx|txt|text)$/i.test(name);
}
