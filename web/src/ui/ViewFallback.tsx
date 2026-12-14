// What shows for the moment a page that loads on demand is still arriving: the same quiet skeleton blocks the Tasks page
// uses while Notion answers (.vw-skel in panels/views.css), shaped like a page header and either a board or a list of cards.
import type { ViewId } from '../../../shared/views.ts';

export function BoardSkeleton() {
  return (
    <div className="vw-board" aria-busy="true" aria-label="Loading tasks">
      {[0, 1, 2, 3].map((c) => (
        <div key={c} className="vw-col">
          <div className="vw-col__head">
            <span className="vw-skel" style={{ width: 120, height: 14 }} />
          </div>
          <div className="vw-col__body">
            {[0, 1, 2].slice(0, 3 - (c % 2)).map((i) => (
              <span key={i} className="vw-skel vw-skel--card" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** A page-shaped placeholder. Announced once as a status, so a screen reader hears that the page is loading. */
export default function ViewFallback({ view }: { view: ViewId }) {
  return (
    <div className="vw vw-tasks" role="status" aria-live="polite" aria-label="Loading the page">
      <header className="vw-head">
        <div className="vw-head__text">
          <span className="vw-skel" style={{ width: 160, height: 28, display: 'block' }} />
          <span className="vw-skel" style={{ width: 240, height: 14, display: 'block', marginTop: 10 }} />
        </div>
      </header>
      {view === 'tasks' ? (
        <BoardSkeleton />
      ) : (
        <div className="vw-skel-stack" style={{ display: 'grid', gap: 12, padding: '4px 0' }}>
          {[0, 1, 2].map((i) => (
            <span key={i} className="vw-skel vw-skel--card" />
          ))}
        </div>
      )}
    </div>
  );
}
