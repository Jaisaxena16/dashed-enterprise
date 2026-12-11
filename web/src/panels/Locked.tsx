// The screen before the shell when this browser has no session: "Dashed is locked". The short wait while Dashed
// first connects is the boot screen (ui/Boot.tsx).
//
// "Add this device" signs another browser on this computer in without the launch link: Dashed shows a 6-digit
// code here, the owner types it in a browser that is already signed in (Settings, Add a device), and this page then claims
// its sign-in with a secret it holds only in memory (never shown, never stored, never in a URL). The page asks every
// 2 seconds whether it has been approved, and reloads into Dashed once it is.
import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { LockKeyhole } from 'lucide-react';
import { ROUTES, type PairStartResponse, type PairStatusResponse } from '../../../shared/api.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { Button, SPRING_SOFT } from '../ui/kit.tsx';
import { DashedMark } from './TopBar.tsx';
import { timeLeft } from './AddDevice.tsx';
import { launchFileText } from '../platform.ts';
import './pair.css';

const LAUNCH_FILE = launchFileText();
const POLL_MS = 2000;

type Phase = 'idle' | 'asking' | 'waiting' | 'claiming' | 'done' | 'denied' | 'expired';

interface Ask {
  id: string;
  code: string;
  deadline: number;
}

const onThisComputer = () => ['127.0.0.1', 'localhost'].includes(window.location.hostname);

export default function Locked({ onRetry, checking }: { onRetry: () => void; checking?: boolean }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  // The claim secret lives here only: not in state that renders, not in storage, not in a URL.
  const secret = useRef('');
  const claimed = useRef(false);

  const start = async () => {
    setPhase('asking');
    setError('');
    try {
      const r = await api.post<PairStartResponse>(path(ROUTES.pairStart), {});
      secret.current = r.secret;
      claimed.current = false;
      setAsk({ id: r.id, code: r.code, deadline: Date.now() + r.expiresIn });
      setPhase('waiting');
    } catch (err) {
      setError(errorText(err));
      setPhase('idle');
    }
  };

  const cancel = () => {
    secret.current = '';
    setAsk(null);
    setPhase('idle');
  };

  const claim = useCallback(async (id: string) => {
    if (claimed.current) return;
    claimed.current = true;
    setPhase('claiming');
    try {
      await api.post(path(ROUTES.pairClaim), { id, secret: secret.current });
      secret.current = '';
      setPhase('done');
      setTimeout(() => window.location.replace('/'), 700);
    } catch (err) {
      secret.current = '';
      setError(errorText(err));
      setPhase('expired');
    }
  }, []);

  // While waiting: ask every 2 seconds, and tick the countdown every second.
  useEffect(() => {
    if (phase !== 'waiting' || !ask) return;
    let stop = false;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = async () => {
      try {
        const s = await api.post<PairStatusResponse>(path(ROUTES.pairStatus), { id: ask.id });
        if (stop) return;
        if (s.state === 'approved') void claim(ask.id);
        else if (s.state === 'denied' || s.state === 'expired') {
          secret.current = '';
          setPhase(s.state);
        } else if (typeof s.expiresIn === 'number') {
          const deadline = Date.now() + s.expiresIn;
          setAsk((a) => (a && Math.abs(a.deadline - deadline) > 1500 ? { ...a, deadline } : a));
        }
      } catch {
        /* a dropped check: the next one tries again */
      }
    };
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      stop = true;
      clearInterval(tick);
      clearInterval(timer);
    };
  }, [phase, ask, claim]);

  const spaced = ask ? `${ask.code.slice(0, 3)} ${ask.code.slice(3)}` : '';

  return (
    <main className="gate">
      <motion.section
        className="gate__card glass pair-gate"
        aria-labelledby="gate-title"
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SOFT}
        data-pair-phase={phase}
      >
        <div className="gate__marks">
          <DashedMark size={44} />
          <span className="gate__lock" aria-hidden>
            <LockKeyhole />
          </span>
        </div>
        <h1 id="gate-title" className="gate__title">
          {phase === 'done' ? 'Signed in' : 'Dashed is locked'}
        </h1>

        <div aria-live="polite">
          {phase === 'waiting' || phase === 'claiming' ? (
            <>
              <p className="gate__lead">Your code</p>
              <p className="pair-code" aria-label={`Your code is ${ask?.code.split('').join(' ')}`} data-pair-shown-code>
                {spaced}
              </p>
              <p className="pair-gate__line">Approve this in a browser on this computer that is already signed in to Dashed.</p>
              <p className="pair-gate__sub">There, open Settings, then Signed-in devices, then Add a device.</p>
              <p className="pair-gate__timer">
                {phase === 'claiming' ? (
                  'Approved. Signing in.'
                ) : (
                  <>
                    Waiting for approval. The code expires in <span className="mono">{timeLeft(ask?.deadline ?? 0, now)}</span>.
                  </>
                )}
              </p>
            </>
          ) : phase === 'done' ? (
            <p className="gate__lead">This device is signed in. Opening Dashed.</p>
          ) : phase === 'denied' ? (
            <p className="gate__lead">That request was turned down, so this device is still locked. Start again if it was a mistake.</p>
          ) : phase === 'expired' ? (
            <p className="gate__lead">The code ran out before it was approved. Start again for a new one.</p>
          ) : (
            <p className="gate__lead">Sign this device in by approving it from a phone or computer that is already signed in.</p>
          )}
          {error ? (
            <p className="pair-gate__error" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <div className="gate__actions pair-gate__actions">
          {phase === 'waiting' || phase === 'claiming' ? (
            <Button variant="quiet" onClick={cancel} disabled={phase === 'claiming'}>
              Cancel
            </Button>
          ) : phase === 'done' ? null : (
            <>
              <Button variant="primary" loading={phase === 'asking'} onClick={() => void start()} data-pair-start>
                {phase === 'denied' || phase === 'expired' ? 'Start again' : 'Add this device'}
              </Button>
              <Button variant="quiet" loading={checking} onClick={onRetry}>
                Try again
              </Button>
            </>
          )}
        </div>

        {phase === 'idle' && onThisComputer() ? (
          <p className="gate__hint">
            On the computer that runs Dashed you can also open Dashed from its desktop shortcut. If the shortcut is missing, the launch link is saved at{' '}
            <code className="mono">{LAUNCH_FILE}</code>. Open that link in this browser.
          </p>
        ) : null}
      </motion.section>
    </main>
  );
}
