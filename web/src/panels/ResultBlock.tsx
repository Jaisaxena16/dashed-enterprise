// The Result of a task's run: the agent's answer, the files it wrote, and what the person can do next (Accept, Send back, Try again).
// Shown in the task form and as a small mark on the task card. Server side: server/results.ts.
import { useId, useState } from 'react';
import { CheckCircle2, CircleAlert, FileText, Send } from 'lucide-react';
import { ROUTES, type SendBackRequest } from '../../../shared/api.ts';
import type { Task } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { Button, TimeAgo } from '../ui/kit.tsx';
import { Markdown } from '../ui/Markdown.tsx';

/** True when the task did not move to a review status, so the result block says "Ready for review" itself. */
export function readyWords(task: Task): string {
  return task.statusRole === 'waiting' && /review/i.test(task.status) ? 'Result ready' : 'Ready for review';
}

const SHORT = 600;

export function ResultMark({ task }: { task: Task }) {
  const r = task.result;
  if (!r || r.state === 'accepted') return null;
  return (
    <span className={`rs-mark rs-mark--${r.state}`} title={r.state === 'ready' ? 'An agent finished. Open the task to accept it or send it back.' : undefined}>
      {r.state === 'failed' ? <CircleAlert aria-hidden /> : <CheckCircle2 aria-hidden />}
      {r.state === 'ready' ? 'Result ready' : r.state === 'sent-back' ? 'Sent back' : 'Run failed'}
    </span>
  );
}

export function ResultBlock({ task }: { task: Task }) {
  const r = task.result;
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<'accept' | 'back' | 'retry' | null>(null);
  const [backing, setBacking] = useState(false);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const noteId = useId();
  const st = useDashed.getState();
  if (!r) return null;

  const post = async (kind: 'accept' | 'back' | 'retry', route: string, body?: SendBackRequest) => {
    setBusy(kind);
    setProblem('');
    try {
      const updated = await api.post<Task>(path(route, { id: task.id }), body);
      if (updated && typeof updated === 'object' && 'id' in updated) st.apply({ t: 'task', task: updated });
      st.toast('success', kind === 'accept' ? 'Accepted. The task is finished.' : kind === 'back' ? 'Sent back. The agent is working on your note.' : 'Trying again.');
      setBacking(false);
      setNote('');
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const long = r.summary.length > SHORT;
  const shown = all || !long ? r.summary : `${r.summary.slice(0, SHORT).trimEnd()}…`;
  const title = r.state === 'failed' ? 'The last run failed' : r.state === 'accepted' ? 'Result accepted' : r.state === 'sent-back' ? 'Sent back to the agent' : readyWords(task);

  return (
    <section className={`rs-block rs-block--${r.state}`} aria-labelledby={`${noteId}-h`} data-testid="task-result">
      <h3 id={`${noteId}-h`} className="rs-block__title">
        {title}
      </h3>
      {r.state === 'failed' ? (
        <p className="rs-block__error" role="status">
          {r.error ?? 'The run did not finish.'}
        </p>
      ) : r.summary ? (
        <>
          <div className="rs-block__summary">
            <Markdown text={shown} />
          </div>
          {long ? (
            <button type="button" className="rs-block__more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? 'Show less' : 'Show all'}
            </button>
          ) : null}
          {r.summary.length > 7000 && r.summary.endsWith('…') ? <p className="rs-block__note vw-muted">This is the start of a long answer. Open the run for the full answer.</p> : null}
        </>
      ) : (
        <p className="rs-block__summary vw-muted">The agent finished without a written answer.</p>
      )}
      {r.state === 'sent-back' && r.note ? (
        <p className="rs-block__note">
          <span className="vw-muted">Your note: </span>
          {r.note}
        </p>
      ) : null}
      {r.files.length ? (
        <ul className="rs-block__files" aria-label="Files the run produced">
          {r.files.map((f) => (
            <li key={f}>
              <button type="button" className="rs-file" onClick={() => st.selectRun(r.runId)} title="Open the run to read this file">
                <FileText aria-hidden />
                {f}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="rs-block__meta vw-muted">
        <button type="button" className="rs-block__run" onClick={() => st.selectRun(r.runId)}>
          Run {r.runId.slice(0, 8)}
        </button>
        {' · '}
        {r.runStatus === 'failed' ? 'Failed' : 'Finished'} <TimeAgo iso={r.at} />
      </p>
      {problem ? (
        <p className="rs-block__problem" role="alert">
          {problem}
        </p>
      ) : null}
      {r.state === 'ready' ? (
        backing ? (
          // Not a <form>: this block sits inside the task form, and a form inside a form would save the task instead.
          <div className="rs-block__back" role="group" aria-label="Send back with a note">
            <label htmlFor={noteId} className="rs-block__label">
              What should the agent change?
            </label>
            <textarea
              id={noteId}
              className="textarea"
              rows={3}
              maxLength={2000}
              autoFocus
              aria-required="true"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                // Ctrl or Cmd and Enter sends the note here, not the whole task form.
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (note.trim() && !busy) void post('back', ROUTES.resultSendBack, { note: note.trim() });
                }
              }}
              placeholder="For example: Check the footer links as well."
            />
            <div className="rs-block__acts">
              <Button variant="primary" type="button" icon={Send} loading={busy === 'back'} disabled={!note.trim() || (!!busy && busy !== 'back')} onClick={() => void post('back', ROUTES.resultSendBack, { note: note.trim() })}>
                Send back with note
              </Button>
              <Button variant="ghost" type="button" disabled={!!busy} onClick={() => setBacking(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="rs-block__acts">
            <Button variant="primary" type="button" loading={busy === 'accept'} disabled={!!busy && busy !== 'accept'} onClick={() => void post('accept', ROUTES.resultAccept)}>
              Accept
            </Button>
            <Button type="button" disabled={!!busy} onClick={() => setBacking(true)}>
              Send back
            </Button>
          </div>
        )
      ) : null}
      {r.state === 'failed' ? (
        <div className="rs-block__acts">
          <Button variant="primary" type="button" loading={busy === 'retry'} onClick={() => void post('retry', ROUTES.resultRetry)}>
            Try again
          </Button>
        </div>
      ) : null}
    </section>
  );
}
