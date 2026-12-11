// Home: a compact "Requests" block in the right column, above "Waiting on others", only while a request is open.
// At most three rows (newest first); a row opens that request in the Requests view, "View all" opens the view.
import { useMemo } from 'react';
import { motion } from 'motion/react';
import { useDashed } from '../store.ts';
import { RISE, STAGGER } from '../hooks.ts';
import { firstName, isOpenRequest, openCount } from '../requests.ts';
import { StatusBadge } from './RequestsView.tsx';
import './requests.css';

export const HOME_REQUEST_ROWS = 3;

export default function RequestsHome() {
  const requests = useDashed((s) => s.requests);
  const setView = useDashed((s) => s.setView);
  const selectRequest = useDashed((s) => s.selectRequest);
  const open = useMemo(() => requests.filter(isOpenRequest), [requests]);
  if (open.length === 0) return null;
  const shown = open.slice(0, HOME_REQUEST_ROWS);
  return (
    <div className="rq-home" role="group" aria-labelledby="home-requests-head">
      <h3 className="rq-home__head" id="home-requests-head">
        Requests
        <span className="rq-home__count num">{openCount(requests)}</span>
        <button type="button" className="rq-home__all" onClick={() => setView('requests')}>
          View all
        </button>
      </h3>
      <motion.ul className="rq-home__list" variants={STAGGER} initial="hidden" animate="show">
        {shown.map((r) => (
          <motion.li key={r.id} variants={RISE}>
            <button
              type="button"
              className="rq-home__row"
              onClick={() => {
                selectRequest(r.id);
                setView('requests');
              }}
            >
              <span className="rq-home__ref num">{r.ref}</span>
              <span className="rq-home__main">
                <span className="rq-home__title">{r.title}</span>
                <span className="rq-home__who">From {firstName(r.name)}</span>
              </span>
              <StatusBadge status={r.status} />
            </button>
          </motion.li>
        ))}
      </motion.ul>
    </div>
  );
}
