// Settings, "Requests": who can open your request form, where it is shared from, which email domains may send, what
// the areas are called and what the form says at the top. Every rule comes from shared/request-desk.ts, the same code the
// server uses, so a problem is shown here before it is saved and never differs from what the server would say.
// The panel keeps its own draft and saves with its own button, because a change here restarts the form listener.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDown, ArrowUp, Copy, Inbox, KeyRound, Plus, Trash2, X } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import { AI_NOTICE, areaId, checkDomain, checkPort, checkPrivacyNotice, checkPrivacyUrl, checkPublicUrl, checkTitle, LIMITS, type RequestArea } from '../../../shared/request-desk.ts';
import type { RequestDeskInfo, RequestDeskSettings } from '../../../shared/types.ts';
import { api, path } from '../api.ts';
import { errorText, saveSettings } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { Skel } from '../ui/Boot.tsx';
import { Button, IconButton, Modal, Segmented, Toggle, cx } from '../ui/kit.tsx';
import { PanelHead } from './vwKit.tsx';
import { copyFromField, reachWords, useDeskInfo } from './RequestLink.tsx';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function Row({ label, hint, htmlFor, error, children }: { label: string; hint?: ReactNode; htmlFor?: string; error?: string; children: ReactNode }) {
  return (
    <div className={cx('vw-set', 'rs-row', error && 'vw-set--error')}>
      <div className="vw-set__text">
        {htmlFor ? (
          <label className="vw-set__label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="vw-set__label">{label}</span>
        )}
        {hint ? <span className="vw-set__hint">{hint}</span> : null}
        {error ? (
          <span className="vw-field__error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
      <div className="vw-set__control rs-control">{children}</div>
    </div>
  );
}

export function RequestsSettingsPanel() {
  const settings = useDashed((s) => s.settings);
  const desk = useDeskInfo();
  const saved = settings?.requestDesk;
  const [draft, setDraft] = useState<RequestDeskSettings | undefined>(saved);
  const [portText, setPortText] = useState(String(saved?.port ?? ''));
  const [saving, setSaving] = useState(false);
  const dirty = !!draft && !!saved && !same(draft, saved);

  // A change that arrives from somewhere else (another window) replaces the draft only when you have nothing unsaved.
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    if (saved && !dirty) {
      setDraft(saved);
      setPortText(String(saved.port));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  if (!settings || !draft || !saved) return null;
  const set = <K extends keyof RequestDeskSettings>(key: K, value: RequestDeskSettings[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d));

  // Problems, in the order they appear on the page.
  const portCheck = checkPort(portText);
  const urlCheck = checkPublicUrl(draft.publicUrl);
  const titleCheck = checkTitle(draft.title);
  const noticeCheck = checkPrivacyNotice(draft.privacyNotice);
  const policyCheck = checkPrivacyUrl(draft.privacyUrl);
  const labels = draft.areas.map((a) => a.label.trim().toLowerCase());
  const areaError = !draft.areas.length
    ? 'Keep at least one area, so people have something to choose.'
    : draft.areas.some((a) => !a.label.trim())
      ? 'Give every area a name.'
      : labels.some((l, i) => labels.indexOf(l) !== i)
        ? 'Two areas have the same name.'
        : '';
  const problems = [!portCheck.ok, !urlCheck.ok, !titleCheck.ok, !noticeCheck.ok, !policyCheck.ok, !!areaError].some(Boolean);

  const save = async () => {
    if (!dirty || problems || saving) return;
    setSaving(true);
    const next = await saveSettings({
      requestDesk: {
        ...draft,
        port: portCheck.ok ? portCheck.value : draft.port,
        publicUrl: urlCheck.ok ? urlCheck.value : draft.publicUrl,
        title: titleCheck.ok ? titleCheck.value : draft.title,
        privacyNotice: noticeCheck.ok ? noticeCheck.value : draft.privacyNotice,
        privacyUrl: policyCheck.ok ? policyCheck.value : draft.privacyUrl,
        areas: draft.areas.map((a) => ({ ...a, label: a.label.trim() })),
      },
    });
    setSaving(false);
    if (next) {
      setDraft(next.requestDesk);
      setPortText(String(next.requestDesk.port));
      useDashed.getState().toast('success', 'Request settings saved.');
    }
  };

  return (
    <section className="vw-panel" aria-label="Requests">
      <PanelHead title="Requests" icon={Inbox} />
      <p className="vw-panel__lead">
        The request form lets other people send you a request. It runs on this computer, and its link is made for this copy of Dashed alone. Nobody else&apos;s link works here.
      </p>

      <Row label="Request form" hint="When this is off, the form is not served at all and the link stops answering.">
        <Toggle checked={draft.enabled} onChange={(v) => set('enabled', v)} label="Request form" />
      </Row>

      <Row label="Who can open the form" hint={draft.bind === 'network' ? 'Your computer may ask whether Dashed can accept connections. Allow it on private networks only.' : 'Only a browser on this computer can open it.'}>
        <Segmented<'local' | 'network'>
          label="Who can open the form"
          value={draft.bind}
          onChange={(v) => set('bind', v)}
          options={[
            { value: 'local', label: 'This computer only' },
            { value: 'network', label: 'People on my network' },
          ]}
        />
      </Row>

      <Row label="Port" htmlFor="rs-port" hint="The form listens here. Dashed restarts it when you save a new one." error={portCheck.ok ? undefined : portCheck.error}>
        <input id="rs-port" className="input rs-narrow" inputMode="numeric" value={portText} aria-invalid={!portCheck.ok} onChange={(e) => setPortText(e.target.value)} />
      </Row>

      <Row
        label="Public address"
        htmlFor="rs-url"
        hint="Only if you put the form behind your own domain. Start it with https://. Leave it empty to share a link to this computer."
        error={urlCheck.ok ? undefined : urlCheck.error}
      >
        <input
          id="rs-url"
          className="input rs-wide"
          value={draft.publicUrl}
          placeholder="https://requests.example.com"
          maxLength={LIMITS.url + 20}
          aria-invalid={!urlCheck.ok}
          onChange={(e) => set('publicUrl', e.target.value)}
        />
      </Row>

      <LinkRow desk={desk} />

      <Row label="Form title" htmlFor="rs-title" hint="The big line at the top of the form." error={titleCheck.ok ? undefined : titleCheck.error}>
        <input id="rs-title" className="input rs-wide" value={draft.title} maxLength={LIMITS.title + 20} aria-invalid={!titleCheck.ok} onChange={(e) => set('title', e.target.value)} />
      </Row>

      <Row
        label="Privacy notice"
        htmlFor="rs-privacy"
        hint={`People who send a request give you their name and email, so you may need to tell them what you do with it. Each line shows as its own paragraph, under this line, which is always there: "${AI_NOTICE}"`}
        error={noticeCheck.ok ? undefined : noticeCheck.error}
      >
        <textarea
          id="rs-privacy"
          className="textarea rs-wide"
          rows={3}
          value={draft.privacyNotice}
          maxLength={LIMITS.notice + 40}
          placeholder="For example: We use your name and email to reply to this request, and nothing else."
          aria-invalid={!noticeCheck.ok}
          onChange={(e) => set('privacyNotice', e.target.value)}
        />
      </Row>

      <Row label="Privacy policy link" htmlFor="rs-policy" hint={'Optional. Shown under your notice as "Read the privacy policy".'} error={policyCheck.ok ? undefined : policyCheck.error}>
        <input
          id="rs-policy"
          className="input rs-wide"
          type="url"
          inputMode="url"
          value={draft.privacyUrl}
          maxLength={LIMITS.url + 20}
          placeholder="https://"
          aria-invalid={!policyCheck.ok}
          onChange={(e) => set('privacyUrl', e.target.value)}
        />
      </Row>

      <DomainsRow domains={draft.domains} onChange={(d) => set('domains', d)} />

      <AreasRow areas={draft.areas} error={areaError} onChange={(a) => set('areas', a)} />

      {desk?.error && !dirty ? (
        <p className="tl-warn" role="status">
          {desk.error}
        </p>
      ) : null}

      <div className="rs-save">
        <span className="rs-save__text" aria-live="polite">
          {dirty ? (problems ? 'Fix the highlighted field to save.' : 'You have changes that are not saved yet.') : 'Everything here is saved.'}
        </span>
        <Button variant="ghost" disabled={!dirty || saving} onClick={() => (setDraft(saved), setPortText(String(saved.port)))}>
          Discard
        </Button>
        <Button variant="primary" loading={saving} disabled={!dirty || problems} onClick={() => void save()}>
          Save request settings
        </Button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the link

function LinkRow({ desk }: { desk: RequestDeskInfo | undefined }) {
  const field = useRef<HTMLInputElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const usable = !!desk?.enabled && !!desk.link;
  const renew = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.post(path(ROUTES.requestDeskLink), {});
      setConfirming(false);
      useDashed.getState().toast('success', 'You have a new link. The old one no longer opens the form.');
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Row label="Your link" hint={desk ? reachWords(desk) : <Skel w={160} h={10} />}>
        <input ref={field} className="input rs-wide" readOnly value={usable ? desk?.link : ''} placeholder="The request form is off" aria-label="Request form link" onFocus={(e) => e.currentTarget.select()} />
        <Button variant="secondary" icon={Copy} disabled={!usable} onClick={() => void copyFromField(field.current, desk?.link ?? '')}>
          Copy
        </Button>
        <Button variant="quiet" icon={KeyRound} disabled={!desk?.enabled} onClick={() => setConfirming(true)}>
          New link
        </Button>
      </Row>
      <Modal open={confirming} onClose={() => (busy ? undefined : setConfirming(false))} label="Make a new link" title="Make a new link?">
        <div className="vw-mbody">
          <p className="pair-dialog__lead">
            The old link stops opening the form at once, and nobody can send a request through it. Status pages you have already given out keep working, so people can still check on what they sent. You will need to share the new link.
          </p>
        </div>
        <div className="vw-mfoot pair-dialog__foot">
          <Button variant="quiet" onClick={() => setConfirming(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" icon={KeyRound} loading={busy} onClick={() => void renew()}>
            Make a new link
          </Button>
        </div>
      </Modal>
    </>
  );
}

// ---------------------------------------------------------------- allowed domains

function DomainsRow({ domains, onChange }: { domains: string[]; onChange: (d: string[]) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    if (!text.trim()) return;
    const d = checkDomain(text);
    if (!d.ok) return setError(d.error);
    if (domains.includes(d.value)) return setError(`${d.value} is already on the list.`);
    if (domains.length >= LIMITS.domains) return setError(`You can allow up to ${LIMITS.domains} domains.`);
    onChange([...domains, d.value]);
    setText('');
    setError('');
  };
  return (
    <Row
      label="Allowed email domains"
      hint="Optional. When you add any, a request is only accepted from an email address at one of them. Leave it empty to accept any valid email address."
      error={error || undefined}
    >
      <div className="rs-domains">
        {domains.length ? (
          <ul className="rs-chips" aria-label="Allowed email domains">
            {domains.map((d) => (
              <li key={d} className="rs-chip">
                <span>{d}</span>
                <IconButton icon={X} label={`Remove ${d}`} size="sm" onClick={() => onChange(domains.filter((x) => x !== d))} />
              </li>
            ))}
          </ul>
        ) : (
          <span className="vw-set__state">Any valid email address</span>
        )}
        <form
          className="rs-add"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input
            className="input"
            value={text}
            placeholder="example.com"
            aria-label="Add an allowed email domain"
            disabled={domains.length >= LIMITS.domains}
            onChange={(e) => {
              setText(e.target.value);
              setError('');
            }}
          />
          <Button type="submit" variant="quiet" icon={Plus} disabled={!text.trim() || domains.length >= LIMITS.domains}>
            Add
          </Button>
        </form>
      </div>
    </Row>
  );
}

// ---------------------------------------------------------------- areas

/** The same row style as Task lists: a name that edits in place, with order and remove buttons. */
function AreasRow({ areas, error, onChange }: { areas: RequestArea[]; error: string; onChange: (a: RequestArea[]) => void }) {
  const [text, setText] = useState('');
  const [addError, setAddError] = useState('');
  const full = areas.length >= LIMITS.areas;
  const add = () => {
    const label = text.trim().replace(/\s+/g, ' ');
    if (!label) return;
    if (areas.some((a) => a.label.toLowerCase() === label.toLowerCase())) return setAddError(`You already have an area called "${label}".`);
    if (label.length > LIMITS.label) return setAddError(`Keep area names under ${LIMITS.label} characters.`);
    if (full) return setAddError(`You can have up to ${LIMITS.areas} areas.`);
    onChange([...areas, { id: areaId(label, new Set(areas.map((a) => a.id))), label }]);
    setText('');
    setAddError('');
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...areas];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item);
    onChange(next);
  };
  return (
    <div className="rs-areas">
      <div className="tl-group__head">
        <h3>Areas</h3>
        <span className="tl-group__count num">
          {areas.length} of {LIMITS.areas}
        </span>
      </div>
      <p className="tl-group__lead">What the form asks the person to choose from. Renaming an area keeps the requests already sent under it.</p>
      <ul className="tl-list">
        <AnimatePresence initial={false}>
          {areas.map((a, i) => (
            <motion.li
              key={a.id}
              layout="position"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ type: 'spring', stiffness: 380, damping: 34 }}
              className="tl-row"
            >
              <div className="tl-row__line">
                <input
                  className="tl-row__name"
                  value={a.label}
                  maxLength={LIMITS.label + 20}
                  aria-label={`Name of the area ${a.label}`}
                  onChange={(e) => onChange(areas.map((x) => (x.id === a.id ? { ...x, label: e.target.value } : x)))}
                />
                <span className="tl-row__order">
                  <IconButton icon={ArrowUp} label={`Move ${a.label} up`} size="sm" disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton icon={ArrowDown} label={`Move ${a.label} down`} size="sm" disabled={i === areas.length - 1} onClick={() => move(i, 1)} />
                </span>
                <IconButton icon={Trash2} label={`Remove ${a.label}`} size="sm" disabled={areas.length <= 1} onClick={() => onChange(areas.filter((x) => x.id !== a.id))} />
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      {error || addError ? (
        <p className="tl-error" role="alert">
          {error || addError}
        </p>
      ) : null}
      <form
        className="tl-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          className="input"
          value={text}
          placeholder="Add an area"
          aria-label="New area name"
          disabled={full}
          maxLength={LIMITS.label + 20}
          onChange={(e) => {
            setText(e.target.value);
            setAddError('');
          }}
        />
        <Button type="submit" variant="quiet" icon={Plus} disabled={!text.trim() || full}>
          Add
        </Button>
      </form>
    </div>
  );
}
