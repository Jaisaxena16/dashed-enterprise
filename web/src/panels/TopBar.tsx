// Top bar, the operations room: the Dashed mark and name, the views as tabs (1 to 6),
// a Live chip with the clock, the Claude limit state, any connection that needs attention, Autopilot, Ask or start
// (Ctrl K), the Needs you bell with its count, shortcuts (?) and Settings. The rail is retired; these tabs replace it.
import { useRef, useState } from 'react';
import { LayoutGroup, motion } from 'motion/react';
import { BellRing, Keyboard, Settings as SettingsIcon } from 'lucide-react';
import type { IntegrationStatus } from '../../../shared/types.ts';
import { AUTOPILOT_PAUSED, hasDoneRole } from '../../../shared/tasks.ts';
import { nextTriage, nextTriageText } from '../../../shared/schedule.ts';
import { Kbd, NumberTicker, Toggle, cx } from '../ui/kit.tsx';
import { useDashed, type View } from '../store.ts';
import { useFxAnchor } from '../fx/anchors.ts';
import { MAIN_VIEWS, VIEW_LABEL, clockTime, requestNotificationPermission, saveSettings, useActiveNeeds, useNotificationPermission, useNow } from '../hooks.ts';
import { useShortcuts } from '../home/keymap.ts';
import { VIEW_ICONS } from './Rail.tsx';
import { usePairingCount } from './AddDevice.tsx';


/** The Dashed mark (same drawing as web/public/favicon.svg and dashed.ico), in Studio ink. */
export function DashedMark({ size = 30 }: { size?: number }) {
  return (
    <svg className="dashed-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden focusable="false">
      <rect x="4" y="4" width="56" height="56" rx="15" style={{ fill: 'var(--ink)' }} />
      <path d="M18 20h14a12 12 0 0 1 0 24H18z" fill="none" style={{ stroke: '#ffffff' }} strokeWidth="6" strokeLinejoin="round" />
      <circle cx="44" cy="20" r="4" style={{ fill: 'var(--accent)' }} />
    </svg>
  );
}

// ---------------------------------------------------------------- the system state, as plain words

type StateTone = 'ok' | 'warn' | 'error' | 'idle';
export interface StateLink {
  key: string;
  word: string;
  tone: StateTone;
  detail: string;
  view: View;
}

/** A chip's full words, for its tooltip and its screen reader label: a squeezed chip shows only the start of its word. */
export const chipText = (l: Pick<StateLink, 'word' | 'detail'>): string => `${l.word}. ${l.detail}`;

/** What the top line says about each connection, and which page fixes it. Pure, so it can be tested. */
export function stateLinks(
  status: IntegrationStatus | undefined,
  taskCount: number,
  live: 'connected' | 'connecting' | 'reconnecting',
): StateLink[] {
  const out: StateLink[] = [];
  if (live === 'reconnecting') {
    out.push({ key: 'live', word: 'Reconnecting', tone: 'warn', detail: 'The live connection to Dashed dropped. It reconnects by itself.', view: 'home' });
  } else if (live === 'connecting') {
    out.push({ key: 'live', word: 'Connecting', tone: 'idle', detail: 'Opening the live connection to Dashed. The page updates by itself once it is open.', view: 'home' });
  }

  const notion = status?.notion;
  switch (notion?.state) {
    case 'ok':
      out.push({
        key: 'notion',
        word: 'Notion ready',
        tone: 'ok',
        detail: `Connected${notion.integrationName ? ` as ${notion.integrationName}` : ''}. ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'} loaded from ${notion.sourceTitle || 'Notion'}.`,
        view: 'tasks',
      });
      break;
    case 'not_shared':
      out.push({ key: 'notion', word: 'Notion not shared', tone: 'warn', detail: notion.detail ?? 'The Notion source is not shared with the Dashed integration yet. The Tasks page shows the one-step fix.', view: 'tasks' });
      break;
    case 'no_token':
    case 'not_configured':
    case undefined:
      // Notion is optional: with no token or no source chosen there is nothing to report.
      break;
    case 'error':
      out.push({ key: 'notion', word: 'Notion error', tone: 'error', detail: notion.detail ?? 'Dashed could not reach Notion.', view: 'settings' });
      break;
    default:
      out.push({ key: 'notion', word: 'Checking Notion', tone: 'idle', detail: 'Checking the connection to Notion.', view: 'settings' });
  }

  const c = status?.claude;
  const limit = c?.rateLimit;
  if (limit?.status === 'rejected') {
    const until = clockTime(limit.resetsAt);
    out.push({
      key: 'claude',
      word: until ? `Claude limit until ${until}` : 'Claude limit reached',
      tone: 'error',
      detail: `Your Claude subscription limit was reached. Queued runs wait${until ? ` until ${until}` : ' until it resets'}, and parked sessions resume by themselves.`,
      view: 'runs',
    });
  } else if (c?.state === 'error') {
    out.push({ key: 'claude', word: 'Claude error', tone: 'error', detail: c.detail ?? 'The last run could not sign in through Claude Code.', view: 'settings' });
  } else if (limit?.status === 'allowed_warning') {
    out.push({
      key: 'claude',
      word: 'Claude near its limit',
      tone: 'warn',
      detail: 'Your Claude subscription is close to its limit, so Autopilot will not start anything new until it resets.',
      view: 'runs',
    });
  } else {
    out.push({
      key: 'claude',
      word: 'Claude ready',
      tone: c?.state === 'ok' ? 'ok' : 'idle',
      detail:
        c?.state === 'ok'
          ? `Signed in through Claude Code${c.version ? ` ${c.version}` : ''}. Runs use your subscription, so costs are API-equivalent estimates.`
          : 'The sign-in is checked when the first run starts.',
      view: 'runs',
    });
  }
  return out;
}


const CLOCK_FMT = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  } catch {
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  }
})();
const DAY_FMT = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  } catch {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }
})();

/** The Dashed mark and name: an off-white tile with the D, the signal dot in the corner. */
function Brand({ onHome }: { onHome: () => void }) {
  return (
    <button type="button" className="tb-brand" onClick={onHome} aria-label="Dashed Operations room, go to Home">
      <svg className="tb-brand__mark" width="28" height="28" viewBox="0 0 64 64" aria-hidden focusable="false">
        <rect x="4" y="4" width="56" height="56" rx="15" style={{ fill: 'var(--ink)' }} />
        <path d="M18 20h14a12 12 0 0 1 0 24H18z" fill="none" style={{ stroke: 'var(--sl-page)' }} strokeWidth="6" strokeLinejoin="round" />
        <circle cx="44" cy="20" r="4.5" style={{ fill: 'var(--accent)' }} />
      </svg>
      <span className="tb-brand__text">
        <span className="tb-brand__name">Dashed</span>{' '}
        <span className="tb-brand__sub">Operations room</span>
      </span>
    </button>
  );
}

/** The views as tabs; the active one is the signal pill, gliding between them. Number keys 1 to 6 pick them. */
function Tabs({ view, onPick, needs }: { view: View; onPick: (v: View) => void; needs: number }) {
  return (
    <LayoutGroup id="tb-tabs">
      <nav className="tb-tabs" aria-label="Pages">
        {MAIN_VIEWS.map((v, i) => {
          const Icon = VIEW_ICONS[v];
          const on = view === v;
          return (
            <button
              key={v}
              type="button"
              className={cx('tb-tab', on && 'is-on')}
              aria-current={on ? 'page' : undefined}
              data-view-tab={v}
              onClick={() => onPick(v)}
              title={`${VIEW_LABEL[v]} (${i + 1})`}
            >
              {on ? <motion.span layoutId="tb-tab-pill" className="tb-tab__pill" transition={{ type: 'spring', stiffness: 420, damping: 40 }} /> : null}
              <Icon aria-hidden className="tb-tab__icon" />
              <span className="tb-tab__label">{VIEW_LABEL[v]}</span>
              {v === 'home' && needs > 0 && !on ? <span className="tb-tab__dot" aria-hidden /> : null}
            </button>
          );
        })}
      </nav>
    </LayoutGroup>
  );
}

/** Live and the local clock, ticking each second; "Reconnecting" in orange when the stream drops. */
function LiveChip({ state }: { state: 'connected' | 'connecting' | 'reconnecting' }) {
  const now = useNow(1000);
  const word = state === 'connected' ? 'Live' : state === 'connecting' ? 'Connecting' : 'Reconnecting';
  return (
    <span className={`tb-live is-${state}`} role="status" aria-label={`${word}. ${DAY_FMT.format(now)}, ${CLOCK_FMT.format(now)}.`}>
      <span className="tb-live__dot" aria-hidden />
      <span className="tb-live__word" aria-hidden>
        {word}
      </span>
      <span className="tb-live__clock mono" aria-hidden>
        {CLOCK_FMT.format(now)}
      </span>
      <span className="tb-live__day" aria-hidden>
        {DAY_FMT.format(now)}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------- top bar

export default function TopBar() {
  const status = useDashed((s) => s.status);
  const view = useDashed((s) => s.view);
  const taskCount = useDashed((s) => s.tasks.length);
  const connected = useDashed((s) => s.connected);
  const autopilot = useDashed((s) => s.settings?.autopilot ?? false);
  const noDone = useDashed((s) => !hasDoneRole(s.settings?.taskStatuses));
  const paused = autopilot && noDone;
  const notificationsOn = useDashed((s) => s.settings?.notifications ?? false);
  const setView = useDashed((s) => s.setView);
  const setCommandOpen = useDashed((s) => s.setCommandOpen);
  const needs = useActiveNeeds().length + usePairingCount();
  const askAnchor = useFxAnchor<HTMLButtonElement>('ask');
  const bellAnchor = useFxAnchor<HTMLButtonElement>('rail:home');
  const permission = useNotificationPermission();
  const [saving, setSaving] = useState(false);
  const everConnected = useRef(false);
  if (connected) everConnected.current = true;
  const live = connected ? 'connected' : everConnected.current ? 'reconnecting' : 'connecting';
  const links = stateLinks(status, taskCount, live);
  const claude = links.find((l) => l.key === 'claude');
  // Only connections that need attention are shown; when everything is fine the Live chip says enough.
  const trouble = links.filter((l) => l.key !== 'claude' && l.key !== 'live' && (l.tone === 'warn' || l.tone === 'error'));

  const toggleAutopilot = async (on: boolean) => {
    if (saving) return;
    setSaving(true);
    const next = await saveSettings({ autopilot: on });
    setSaving(false);
    if (next) {
      useDashed
        .getState()
        .toast(
          'success',
          on && noDone
            ? `Autopilot is on. ${AUTOPILOT_PAUSED}`
            : on
            ? `Autopilot is on. ${nextTriageText(nextTriage(new Date(), next, useDashed.getState().brief?.at), new Date(), next)} Read-only agents marked Auto may start by themselves.`
            : 'Autopilot is off. Nothing starts without you.',
        );
    }
  };

  const openNeeds = async () => {
    if (notificationsOn && permission === 'default') {
      const result = await requestNotificationPermission();
      useDashed
        .getState()
        .toast(
          result === 'granted' ? 'success' : 'info',
          result === 'granted' ? 'Desktop alerts are on for new Needs you items.' : 'Desktop alerts stay off. The tab title still shows how many items need you.',
        );
    }
    if (view !== 'home') setView('home');
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-next-up]')?.focus()));
  };

  return (
    <header className="topbar tb">
      <Brand onHome={() => setView('home')} />
      <Tabs view={view} onPick={setView} needs={needs} />

      <div className="tb-state" aria-label="System state">
        <LiveChip state={live} />
        {claude ? (
          <button type="button" className={cx('tb-chip tip', `is-${claude.tone}`)} data-tip={chipText(claude)} aria-label={chipText(claude)} onClick={() => setView(claude.view)}>
            <span className="tb-chip__dot" aria-hidden />
            <span className="tb-chip__word">{claude.word}</span>
          </button>
        ) : null}
        {trouble.map((l) => (
          <button key={l.key} type="button" className={cx('tb-chip tip', `is-${l.tone}`)} data-tip={chipText(l)} aria-label={chipText(l)} onClick={() => setView(l.view)}>
            <span className="tb-chip__dot" aria-hidden />
            <span className="tb-chip__word">{l.word}</span>
          </button>
        ))}
      </div>

      <div className="topbar__actions tb-actions">
        <label
          className={cx('autopilot tip tip--end', autopilot && 'is-on', paused && 'is-paused', saving && 'is-saving')}
          data-tip={paused ? AUTOPILOT_PAUSED : 'When Autopilot is on, Dashed runs the daily briefing on work days and may start read-only agents that are marked Auto start.'}
        >
          <span className="autopilot__word">Autopilot</span>
          {paused ? (
            <span className="autopilot__paused">
              <span className="autopilot__dot" aria-hidden />
              Paused
            </span>
          ) : null}
          <Toggle checked={autopilot} onChange={(v) => void toggleAutopilot(v)} label="Autopilot" />
        </label>
        <button ref={askAnchor} type="button" className="ask-pill" onClick={() => setCommandOpen(true)} aria-haspopup="dialog" aria-keyshortcuts="Control+K /">
          <span>Ask or start</span>
          <span className="ask-pill__keys" aria-hidden>
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
        <button
          ref={bellAnchor}
          type="button"
          className={cx('tb-icon tb-bell', needs > 0 && 'is-live')}
          onClick={() => void openNeeds()}
          aria-label={needs ? `${needs} ${needs === 1 ? 'item needs' : 'items need'} you. Go to Next up.` : 'Nothing needs you. Go to Needs you.'}
          aria-keyshortcuts="N"
          title="Needs you (N)"
        >
          <BellRing aria-hidden />
          {needs > 0 ? <NumberTicker value={needs} format={(n) => String(Math.round(n))} className="tb-bell__count" /> : null}
        </button>
        <button type="button" className="tb-icon" onClick={() => useShortcuts.getState().set(true)} aria-label="Keyboard shortcuts" aria-keyshortcuts="Shift+?" title="Keyboard shortcuts (?)">
          <Keyboard aria-hidden />
        </button>
        <button
          type="button"
          className={cx('tb-icon', view === 'settings' && 'is-on')}
          data-view-tab="settings"
          onClick={() => setView('settings')}
          aria-label="Settings"
          aria-current={view === 'settings' ? 'page' : undefined}
          title="Settings"
        >
          <SettingsIcon aria-hidden />
        </button>
      </div>
    </header>
  );
}
