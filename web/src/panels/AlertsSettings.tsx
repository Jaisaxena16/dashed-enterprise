// Settings, "Alerts": a short message to your phone (ntfy) or a team chat (Teams, Slack, or any webhook that takes JSON) when
// something needs you while you are away. Off until you switch it on. The rules for what is accepted come from shared/alerts.ts,
// the same code the server uses. A webhook address is only ever shown masked; the server never sends it back.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bell, Copy, Pencil, Plus, Send, Trash2, TriangleAlert } from 'lucide-react';
import { ROUTES } from '../../../shared/api.ts';
import {
  ALERT_EVENTS,
  CHANNEL_KINDS,
  DEFAULT_NTFY_SERVER,
  EVENT_LABELS,
  checkAddress,
  checkAlertUrl,
  checkChannelName,
  checkEnvName,
  checkNtfyServer,
  checkTopic,
  type AlertChannelView,
  type AlertEvent,
  type AlertsView,
  type ChannelKind,
} from '../../../shared/alerts.ts';
import { api, path } from '../api.ts';
import { errorText } from '../hooks.ts';
import { useDashed } from '../store.ts';
import { Button, IconButton, Modal, Segmented, Toggle } from '../ui/kit.tsx';
import { Badge, PanelHead } from './vwKit.tsx';

function Row({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="vw-set rs-row">
      <div className="vw-set__text">
        {htmlFor ? (
          <label className="vw-set__label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="vw-set__label">{label}</span>
        )}
        {hint ? <span className="vw-set__hint">{hint}</span> : null}
      </div>
      <div className="vw-set__control rs-control">{children}</div>
    </div>
  );
}

/** A long random topic. Anyone who knows a topic can read it, so it is the only thing keeping it private. */
export function newTopic(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `dashed-${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** "14:02" today, "Tue 14:02" within the week, else the date. */
export function whenText(iso: string | undefined, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })} ${time}`;
}

export function AlertsSettingsPanel() {
  const settings = useDashed((s) => s.settings);
  const publicUrl = settings?.requestDesk.publicUrl;
  const [view, setView] = useState<AlertsView | undefined>();
  const [loadError, setLoadError] = useState('');
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState<{ channel?: AlertChannelView } | undefined>();
  const [removing, setRemoving] = useState<AlertChannelView | undefined>();
  const [busy, setBusy] = useState('');
  const [testing, setTesting] = useState('');
  const [tested, setTested] = useState<Record<string, { ok: boolean; message: string }>>({});

  const load = useCallback(async () => {
    try {
      const v = await api.get<AlertsView>(path(ROUTES.alerts));
      setView(v);
      setAddress((cur) => (cur === '' || cur === v.address ? v.address : cur));
      setLoadError('');
    } catch (err) {
      setLoadError(errorText(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, publicUrl]);

  if (!view) {
    return (
      <section className="vw-panel" id="settings-alerts" aria-label="Alerts">
        <PanelHead title="Alerts" icon={Bell} />
        <p className="vw-panel__lead">{loadError || 'Loading your alert settings.'}</p>
      </section>
    );
  }

  const change = async (what: string, body: unknown) => {
    setBusy(what);
    try {
      const v = await api.put<AlertsView>(path(ROUTES.alertsUpdate), body);
      setView(v);
      return v;
    } catch (err) {
      useDashed.getState().toast('error', `The alert setting was not saved. ${errorText(err)}`);
      return undefined;
    } finally {
      setBusy('');
    }
  };

  const addressCheck = checkAddress(address);
  const addressDirty = address.trim() !== view.address;
  const saveAddress = async () => {
    if (!addressCheck.ok || !addressDirty) return;
    const v = await change('address', { address: addressCheck.value });
    if (v) setAddress(v.address);
  };

  const sendTest = async (c: AlertChannelView) => {
    setTesting(c.id);
    try {
      const r = await api.post<{ ok: boolean; message: string }>(path(ROUTES.alertChannelTest, { id: c.id }), {});
      setTested((t) => ({ ...t, [c.id]: r }));
    } catch (err) {
      setTested((t) => ({ ...t, [c.id]: { ok: false, message: errorText(err) } }));
    } finally {
      setTesting('');
      void load();
    }
  };

  const toggleChannel = async (c: AlertChannelView, enabled: boolean) => {
    try {
      setView(await api.patch<AlertsView>(path(ROUTES.alertChannelUpdate, { id: c.id }), { enabled }));
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy('remove');
    try {
      setView(await api.del<AlertsView>(path(ROUTES.alertChannelRemove, { id: removing.id })));
      setRemoving(undefined);
    } catch (err) {
      useDashed.getState().toast('error', errorText(err));
    } finally {
      setBusy('');
    }
  };

  const noChannel = !view.channels.some((c) => c.enabled);

  return (
    <section className="vw-panel" id="settings-alerts" aria-label="Alerts">
      <PanelHead title="Alerts" icon={Bell} />
      <p className="vw-panel__lead">
        Get a short message when something needs you while you are away. It says only what kind of thing happened and which agent. Approving or answering always happens in Dashed itself.
      </p>

      <Row label="Send alerts" hint={view.enabled && noChannel ? 'Add a channel below, so there is somewhere to send them.' : 'Off until you switch it on.'}>
        <Toggle checked={view.enabled} onChange={(v) => void change('enabled', { enabled: v })} label="Send alerts" />
      </Row>

      <div className="al-events" role="group" aria-label="Which events send an alert">
        <h3 className="al-h">Send an alert when</h3>
        <ul className="al-list">
          {ALERT_EVENTS.map((k: AlertEvent) => (
            <li key={k} className="al-event">
              <span className="al-event__text">
                <span className="vw-set__label">{EVENT_LABELS[k].label}</span>
                <span className="vw-set__hint">{EVENT_LABELS[k].hint}</span>
              </span>
              <Toggle checked={view.events[k]} onChange={(v) => void change(`event-${k}`, { events: { [k]: v } })} label={EVENT_LABELS[k].label} />
            </li>
          ))}
        </ul>
      </div>

      <Row label="Include details" hint="Adds a short line about what happened (the action being asked about, or the error), with keys and personal details removed, links and mentions removed, and cut to 200 characters. It is only added for work you started yourself. Nothing that came from a request, a tracker task or another outside source is ever included, and neither are file contents. Off by default.">
        <Toggle checked={view.details} onChange={(v) => void change('details', { details: v })} label="Include details" />
      </Row>

      <Row label="Always send failures" hint="A failed run is sent straight away, even during quiet hours. Everything else waits and arrives as one summary.">
        <Toggle checked={view.failuresAlways} onChange={(v) => void change('failuresAlways', { failuresAlways: v })} label="Always send failures" />
      </Row>

      <Row
        label="Address for alerts"
        htmlFor="al-address"
        hint={
          addressCheck.ok
            ? view.link
              ? `Alerts link to ${view.link}. You still approve inside Dashed.`
              : 'No link is included. Add an address that reaches Dashed from outside, or set the request desk Public address in Requests.'
            : undefined
        }
      >
        <span className="ls-stack">
          <span className="ls-inline">
            <input
              id="al-address"
              className="input rs-wide"
              value={address}
              placeholder="https://dashed.example.com"
              aria-invalid={!addressCheck.ok}
              aria-describedby={addressCheck.ok ? undefined : 'al-address-error'}
              onChange={(e) => setAddress(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveAddress();
              }}
            />
            <Button variant="secondary" disabled={!addressCheck.ok || !addressDirty} loading={busy === 'address'} onClick={() => void saveAddress()}>
              Save address
            </Button>
          </span>
          {!addressCheck.ok ? (
            <span id="al-address-error" className="vw-field__error" role="alert">
              {addressCheck.error}
            </span>
          ) : null}
        </span>
      </Row>

      <div className="al-channels">
        <div className="tl-group__head">
          <h3>Channels</h3>
          <span className="tl-group__count num">{view.channels.length}</span>
        </div>
        <p className="tl-group__lead">Where alerts go. You can add as many as you like.</p>
        {view.channels.length ? (
          <ul className="al-chlist">
            {view.channels.map((c) => (
              <li key={c.id} className="al-ch">
                <div className="al-ch__top">
                  <span className="al-ch__name">{c.name}</span>
                  <Badge>{CHANNEL_KINDS[c.kind].label}</Badge>
                  <span className="al-ch__spacer" />
                  <Toggle checked={c.enabled} onChange={(v) => void toggleChannel(c, v)} label={`Send to ${c.name}`} />
                </div>
                <p className="al-ch__where">
                  {c.kind === 'ntfy' ? (
                    <>
                      Topic <code className="al-code">{c.topic}</code> on {c.server}
                      {c.tokenEnv ? <> (token from {c.tokenEnv}{c.tokenSet ? '' : ', which is not set on this computer'})</> : null}
                    </>
                  ) : (
                    <>
                      Address <code className="al-code">{c.urlMasked}</code> (the rest is kept private)
                    </>
                  )}
                </p>
                <p className="al-ch__state" role="status">
                  {tested[c.id] ? (
                    <span className={tested[c.id].ok ? 'al-ok' : 'al-bad'}>{tested[c.id].message}</span>
                  ) : c.lastFail ? (
                    <span className="al-bad">
                      <TriangleAlert aria-hidden /> Last send failed at {whenText(c.lastFailAt)}: {c.lastFail}.
                    </span>
                  ) : c.lastOkAt ? (
                    <span className="al-ok">Last sent at {whenText(c.lastOkAt)}.</span>
                  ) : (
                    <span className="al-quiet">Nothing sent yet.</span>
                  )}
                </p>
                <div className="al-ch__actions">
                  <Button variant="secondary" icon={Send} loading={testing === c.id} onClick={() => void sendTest(c)}>
                    Send a test alert
                  </Button>
                  <Button variant="quiet" icon={Pencil} onClick={() => setEditing({ channel: c })}>
                    Edit
                  </Button>
                  <IconButton icon={Trash2} label={`Remove ${c.name}`} onClick={() => setRemoving(c)} />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pair-empty">No channel yet. Add one to get alerts on your phone or in a team chat.</p>
        )}
        <div className="al-add">
          <Button variant="primary" icon={Plus} onClick={() => setEditing({})}>
            Add a channel
          </Button>
        </div>
      </div>

      <ChannelDialog
        key={editing?.channel?.id ?? (editing ? 'new' : 'closed')}
        open={!!editing}
        channel={editing?.channel}
        loopback={view?.loopback === true}
        onClose={() => setEditing(undefined)}
        onSaved={(v) => {
          setView(v);
          setEditing(undefined);
        }}
      />

      <Modal open={!!removing} onClose={() => (busy === 'remove' ? undefined : setRemoving(undefined))} label="Remove this channel" title="Remove this channel?">
        <div className="vw-mbody">
          <p className="pair-dialog__lead">{removing ? `Alerts stop going to ${removing.name}. You can add it again later.` : ''}</p>
        </div>
        <div className="vw-mfoot pair-dialog__foot">
          <Button variant="quiet" onClick={() => setRemoving(undefined)} disabled={busy === 'remove'}>
            Cancel
          </Button>
          <Button variant="danger" icon={Trash2} loading={busy === 'remove'} onClick={() => void remove()}>
            Remove
          </Button>
        </div>
      </Modal>
    </section>
  );
}

// ---------------------------------------------------------------- add or change a channel

function ChannelDialog({ open, channel, loopback, onClose, onSaved }: { open: boolean; channel?: AlertChannelView; loopback: boolean; onClose: () => void; onSaved: (v: AlertsView) => void }) {
  const editing = !!channel;
  const [kind, setKind] = useState<ChannelKind>(channel?.kind ?? 'ntfy');
  const [name, setName] = useState(channel?.name ?? '');
  const [server, setServer] = useState(channel?.server ?? DEFAULT_NTFY_SERVER);
  const [topic, setTopic] = useState(channel?.topic ?? newTopic());
  const [tokenEnv, setTokenEnv] = useState(channel?.tokenEnv ?? '');
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState('');

  const nameCheck = checkChannelName(name);
  // An address on this computer passes only when the server allows it (DASHED_ALERTS_LOOPBACK=1), as the server checks.
  const serverCheck = checkNtfyServer(server, { loopback });
  const topicCheck = checkTopic(topic);
  const envCheck = checkEnvName(tokenEnv);
  const urlCheck = editing && !url.trim() ? ({ ok: true, value: '' } as const) : checkAlertUrl(url, 'webhook address', { loopback });
  const problems = kind === 'ntfy' ? [nameCheck, serverCheck, topicCheck, envCheck] : [nameCheck, urlCheck];
  const firstProblem = problems.find((c) => !c.ok);
  const show = (c: { ok: boolean; error?: string }) => (touched && !c.ok ? (c as { error: string }).error : undefined);

  const save = async () => {
    setTouched(true);
    if (firstProblem || saving) return;
    setSaving(true);
    setError('');
    const body =
      kind === 'ntfy'
        ? { kind, name: name.trim(), server: server.trim(), topic: topic.trim(), tokenEnv: tokenEnv.trim() }
        : { kind, name: name.trim(), ...(url.trim() ? { url: url.trim() } : {}) };
    try {
      const v = editing ? await api.patch<AlertsView>(path(ROUTES.alertChannelUpdate, { id: channel!.id }), body) : await api.post<AlertsView>(path(ROUTES.alertChannelAdd), body);
      onSaved(v);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={() => (saving ? undefined : onClose())} label={editing ? 'Change this channel' : 'Add a channel'} title={editing ? 'Change this channel' : 'Add a channel'}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="vw-mbody al-form">
          {!editing ? (
            <div className="al-field">
              <span className="vw-set__label" id="al-kind-label">
                Where to send alerts
              </span>
              <Segmented<ChannelKind>
                label="Where to send alerts"
                value={kind}
                onChange={setKind}
                options={(Object.keys(CHANNEL_KINDS) as ChannelKind[]).map((k) => ({ value: k, label: k === 'ntfy' ? 'ntfy' : k === 'teams' ? 'Teams' : k === 'slack' ? 'Slack' : 'Webhook' }))}
              />
              <span className="vw-set__hint">{CHANNEL_KINDS[kind].hint}</span>
            </div>
          ) : null}

          <label className="al-field">
            <span className="vw-set__label">Name</span>
            <input className="input" value={name} maxLength={80} placeholder={kind === 'ntfy' ? 'My phone' : 'Operations channel'} aria-invalid={!!show(nameCheck)} onChange={(e) => setName(e.target.value)} autoFocus />
            {show(nameCheck) ? <span className="vw-field__error" role="alert">{show(nameCheck)}</span> : null}
          </label>

          {kind === 'ntfy' ? (
            <>
              <label className="al-field">
                <span className="vw-set__label">Server</span>
                <input className="input" value={server} placeholder={DEFAULT_NTFY_SERVER} aria-invalid={!!show(serverCheck)} onChange={(e) => setServer(e.target.value)} />
                <span className="vw-set__hint">Leave it as it is to use ntfy.sh, or type your own ntfy server. An address on your own network, such as http://192.168.1.20:8080, works over plain http. A server on this computer is not allowed.</span>
                {show(serverCheck) ? <span className="vw-field__error" role="alert">{show(serverCheck)}</span> : null}
              </label>
              <label className="al-field">
                <span className="vw-set__label">Topic</span>
                <span className="ls-inline">
                  <input className="input al-topic" value={topic} aria-invalid={!!show(topicCheck)} onChange={(e) => setTopic(e.target.value)} spellCheck={false} />
                  <Button type="button" variant="quiet" onClick={() => setTopic(newTopic())}>
                    New topic
                  </Button>
                  <Button type="button" variant="quiet" icon={Copy} onClick={() => void navigator.clipboard?.writeText(topic).then(() => useDashed.getState().toast('success', 'Topic copied.'))}>
                    Copy
                  </Button>
                </span>
                <span className="al-warn">
                  <TriangleAlert aria-hidden /> Anyone who knows this topic can read your alerts. Dashed made a long random one for you. Keep it private, and subscribe to it in the ntfy app on your phone.
                </span>
                {show(topicCheck) ? <span className="vw-field__error" role="alert">{show(topicCheck)}</span> : null}
              </label>
              <label className="al-field">
                <span className="vw-set__label">Access token variable (optional)</span>
                <input className="input" value={tokenEnv} placeholder="NTFY_TOKEN" aria-invalid={!!show(envCheck)} onChange={(e) => setTokenEnv(e.target.value)} spellCheck={false} autoComplete="off" />
                <span className="vw-set__hint">Only for a private ntfy server. Type the NAME of an environment variable that holds your token, such as NTFY_TOKEN. The name must start with NTFY_, so a key for another service can never be sent to this server by mistake. Dashed reads it when it sends and never stores the token.</span>
                {show(envCheck) ? <span className="vw-field__error" role="alert">{show(envCheck)}</span> : null}
              </label>
            </>
          ) : (
            <label className="al-field">
              <span className="vw-set__label">Webhook address</span>
              <input
                className="input"
                value={url}
                placeholder={editing ? `Leave empty to keep ${channel?.urlMasked ?? 'the current address'}` : 'https://...'}
                aria-invalid={!!show(urlCheck)}
                onChange={(e) => setUrl(e.target.value)}
                spellCheck={false}
                autoComplete="off"
              />
              <span className="vw-set__hint">Paste the address from Teams, Slack or your own service. Dashed keeps it private and shows only the end of it.</span>
              {show(urlCheck) ? <span className="vw-field__error" role="alert">{show(urlCheck)}</span> : null}
            </label>
          )}
          {error ? (
            <p className="tl-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="vw-mfoot pair-dialog__foot">
          <Button type="button" variant="quiet" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            {editing ? 'Save channel' : 'Add channel'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
