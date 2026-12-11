// The request form link: a card at the top of Requests and a row in Settings share this. The link holds the secret part
// of the address, so it is only ever shown to a signed-in browser, and nothing here logs or sends it anywhere.
import { useRef, useState } from 'react';
import { Copy, ExternalLink, Link2, Power } from 'lucide-react';
import type { RequestDeskInfo } from '../../../shared/types.ts';
import { Button } from '../ui/kit.tsx';
import { saveSettings } from '../hooks.ts';
import { useDashed } from '../store.ts';

/** What the desk is doing, from the live status. Undefined until the first snapshot arrives. */
export function useDeskInfo(): RequestDeskInfo | undefined {
  return useDashed((s) => s.status?.requests?.desk);
}

/** Copies with the Clipboard API. When the browser refuses, the text is selected so Ctrl+C or Cmd+C finishes the job. */
export async function copyFromField(field: HTMLInputElement | null, text: string): Promise<void> {
  const toast = useDashed.getState().toast;
  try {
    await navigator.clipboard.writeText(text);
    toast('success', 'The request form link is copied.');
  } catch {
    field?.focus();
    field?.select();
    toast('info', 'Your browser would not copy it, so the link is selected. Press Ctrl+C (Cmd+C on a Mac) to copy it.');
  }
}

/** One plain sentence about who can open the link right now. */
export function reachWords(d: RequestDeskInfo): string {
  if (d.error) return d.error;
  if (!d.enabled) return 'The request form is turned off. Turn it on in Settings, under Requests.';
  if (!d.running) return 'The request form is starting.';
  return d.bind === 'network'
    ? 'People on your network can open this link. Anyone who has it can send you a request, so share it with care.'
    : 'Only this computer can open this link. To share it with other people, choose People on my network in Settings.';
}

/**
 * The welcome's request form card. The form is off until you turn it on, so while it is off this says so and offers
 * "Turn on", which saves the setting. Once it is on, the usual link card takes its place.
 */
export function RequestFormChoice() {
  const desk = useDeskInfo();
  const current = useDashed((s) => s.settings?.requestDesk);
  const [busy, setBusy] = useState(false);
  if (!desk || !current) return null;
  if (desk.enabled) return <RequestLinkCard />;
  return (
    <section className="rq-link" aria-label="Your request form">
      <div className="rq-link__text">
        <span className="rq-link__label">
          <Link2 width={15} height={15} aria-hidden /> The request form is off
        </span>
        <span className="rq-link__note">Nobody can send you requests until you turn it on. It starts on this computer only, and you can change who can open it in Settings, under Requests.</span>
      </div>
      <div className="rq-link__buttons">
        <Button
          variant="primary"
          icon={Power}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const next = await saveSettings({ requestDesk: { ...current, enabled: true } });
              if (next) useDashed.getState().toast('success', 'The request form is on.');
            } finally {
              setBusy(false);
            }
          }}
        >
          Turn on
        </Button>
      </div>
    </section>
  );
}

export function RequestLinkCard() {
  const desk = useDeskInfo();
  const field = useRef<HTMLInputElement>(null);
  const [copying, setCopying] = useState(false);
  if (!desk) return null;
  const usable = desk.enabled && !!desk.link;
  return (
    <section className="rq-link" aria-label="Your request form link">
      <div className="rq-link__text">
        <span className="rq-link__label">
          <Link2 width={15} height={15} aria-hidden /> Your request form link
        </span>
        <input ref={field} className="input rq-link__field" readOnly value={usable ? desk.link : ''} placeholder="The request form is off" aria-label="Request form link" onFocus={(e) => e.currentTarget.select()} />
        <span className={desk.error ? 'rq-link__note is-error' : 'rq-link__note'}>{reachWords(desk)}</span>
      </div>
      <div className="rq-link__buttons">
        <Button
          variant="primary"
          icon={Copy}
          loading={copying}
          disabled={!usable}
          onClick={async () => {
            setCopying(true);
            try {
              await copyFromField(field.current, desk.link);
            } finally {
              setCopying(false);
            }
          }}
        >
          Copy
        </Button>
        <a className={usable ? 'btn btn--secondary' : 'btn btn--secondary is-disabled'} href={usable ? desk.link : undefined} target="_blank" rel="noopener noreferrer" aria-disabled={!usable}>
          <ExternalLink aria-hidden />
          Open
        </a>
      </div>
    </section>
  );
}
