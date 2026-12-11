// "Add a device": the signed-in side. A dialog (a bottom sheet on a phone) lists the devices waiting
// to sign in, each with the label from its browser, when it asked and how long is left. To let one in, type the
// 6-digit code that device shows, then Approve; typing is required, so a stranger's request cannot be let in by a
// tap. Deny closes a request. The list updates live (the `pairing` event). Opened from More on a phone, from
// Settings > Signed-in devices, and from the row Needs you shows while a device waits.
import { useEffect, useId, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Laptop, MonitorSmartphone, Smartphone, Tablet, type LucideIcon } from 'lucide-react';
import { ROUTES, type PairingInfo } from '../../../shared/api.ts';
import { api, path } from '../api.ts';
import { clockTime, errorText, useNow } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { Button, Modal, cx } from '../ui/kit.tsx';
import './pair.css';

/** "4:05" left until an ISO time; "0:00" once it has passed. */
export function timeLeft(untilMs: number, now: number): string {
  const s = Math.max(0, Math.ceil((untilMs - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Digits only, at most six: what a person types or pastes ("482 913", "482-913"). */
export const codeDigits = (v: string): string => v.replace(/\D/g, '').slice(0, 6);

export function deviceIcon(label: string): LucideIcon {
  if (/^iPad/.test(label)) return Tablet;
  if (/^(iPhone|Android)/.test(label)) return Smartphone;
  if (/^(Windows|Mac|Linux|Chromebook)/.test(label)) return Laptop;
  return MonitorSmartphone;
}

function PairRow({ req, now }: { req: PairingInfo; now: number }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState('');
  const inputId = useId();
  const errId = useId();
  const Icon = deviceIcon(req.label);
  const ready = code.length === 6;

  const approve = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ready || busy) return;
    setBusy('approve');
    setError('');
    try {
      await api.post(path(ROUTES.pairApprove), { id: req.id, code });
      useDashed.getState().toast('success', `Approved. ${req.label} opens Dashed in a moment.`);
    } catch (err) {
      setError(errorText(err));
      setCode('');
    } finally {
      setBusy(null);
    }
  };
  const deny = async () => {
    if (busy) return;
    setBusy('deny');
    try {
      await api.post(path(ROUTES.pairDeny), { id: req.id });
      useDashed.getState().toast('info', `Denied. ${req.label} was not let in.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <motion.li
      className="pair-req"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0, marginBottom: 0, transition: { duration: 0.18 } }}
      data-pair-request={req.id}
    >
      <div className="pair-req__head">
        <span className="pair-req__icon" aria-hidden>
          <Icon />
        </span>
        <span className="pair-req__text">
          <span className="pair-req__label">{req.label}</span>
          <span className="pair-req__meta">
            Asked at {clockTime(req.createdAt)}. Expires in <span className="mono">{timeLeft(Date.parse(req.expiresAt), now)}</span>.
          </span>
        </span>
      </div>
      <form className="pair-req__form" onSubmit={(e) => void approve(e)}>
        <label className="pair-req__codelabel" htmlFor={inputId}>
          Type the code shown on your own device ({req.label})
        </label>
        <input
          id={inputId}
          className={cx('input pair-code-input', error && 'is-error')}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]*"
          maxLength={7}
          placeholder="000000"
          spellCheck={false}
          value={code}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errId : undefined}
          onChange={(e) => {
            setCode(codeDigits(e.target.value));
            if (error) setError('');
          }}
          data-pair-code
        />
        {error ? (
          <p className="pair-req__error" id={errId} role="alert">
            {error}
          </p>
        ) : null}
        <div className="pair-req__actions">
          <Button type="submit" variant="primary" disabled={!ready} loading={busy === 'approve'} data-pair-approve>
            Approve
          </Button>
          <Button type="button" variant="quiet" onClick={() => void deny()} loading={busy === 'deny'} data-pair-deny>
            Deny
          </Button>
        </div>
      </form>
    </motion.li>
  );
}

export function AddDeviceHost() {
  const open = useDashed((s) => s.addDeviceOpen);
  const setOpen = useDashed((s) => s.setAddDeviceOpen);
  const pairing = useDashed((s) => s.pairing);
  const now = useNow(1000, open);
  // A fresh list when the dialog opens, in case an event was missed while the stream reconnected.
  useEffect(() => {
    if (!open) return;
    api
      .get<{ items: PairingInfo[] }>(path(ROUTES.pairList))
      .then((r) => useDashed.setState({ pairing: r.items ?? [] }))
      .catch(() => undefined);
  }, [open]);
  const waiting = pairing.filter((p) => Date.parse(p.expiresAt) > now);
  return (
    <Modal open={open} onClose={() => setOpen(false)} label="Add a device" title="Add a device">
      <div className="vw-mbody pair-dialog" data-add-device>
        <p className="pair-dialog__lead">
          In another browser on this computer, open Dashed and choose <strong>Add this device</strong>. It shows a 6-digit code. Type that code here and
          choose Approve. Only approve a code you can see on this computer.
        </p>
        {waiting.length ? (
          <ul className="pair-list" aria-label="Devices waiting to sign in">
            <AnimatePresence initial={false}>
              {waiting.map((r) => (
                <PairRow key={r.id} req={r} now={now} />
              ))}
            </AnimatePresence>
          </ul>
        ) : (
          <p className="pair-empty" role="status">
            No device is waiting. This list updates by itself when one asks.
          </p>
        )}
      </div>
      <div className="vw-mfoot pair-dialog__foot">
        <Button variant="quiet" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </Modal>
  );
}

/** Needs you: one line per device waiting, with Review (it opens the dialog, where the code is typed). */
export function PairingNeeds() {
  const pairing = useDashed((s) => s.pairing);
  const now = useNow(1000, pairing.length > 0);
  const waiting = pairing.filter((p) => Date.parse(p.expiresAt) > now);
  if (!waiting.length) return null;
  return (
    <ul className="pair-needs" aria-label="Devices waiting to sign in">
      {waiting.map((r) => {
        const Icon = deviceIcon(r.label);
        return (
          <li key={r.id} className="pair-needs__row">
            <span className="pair-req__icon" aria-hidden>
              <Icon />
            </span>
            <span className="pair-req__text">
              <span className="pair-req__label">A device wants to sign in: {r.label}</span>
              <span className="pair-req__meta">
                Asked at {clockTime(r.createdAt)}. Expires in <span className="mono">{timeLeft(Date.parse(r.expiresAt), now)}</span>.
              </span>
            </span>
            <Button variant="accent" size="sm" onClick={() => useDashed.getState().setAddDeviceOpen(true)} data-pair-review>
              Review
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/** Pending sign-in requests that are still live: they count in the bell with Needs you. */
export function usePairingCount(): number {
  const pairing = useDashed((s) => s.pairing);
  const now = useNow(5000, pairing.length > 0);
  return pairing.filter((p) => Date.parse(p.expiresAt) > now).length;
}
