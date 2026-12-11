// Dashed app shell: the live connection, the top bar with the view
// tabs, the views and every overlay. Home is the operations room (web/src/home/OpsHome.tsx): the hero figure for today,
// Mission control as the one view of the agents, Needs you with Next up, the
// briefing, the live feed and the week by agent. The 3D floor (web/src/floor) is not mounted; its code stays, unused.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { animate, motion } from 'motion/react';
import { ROUTES, type Snapshot } from '../../shared/api.ts';
import { Toaster, cx } from './ui/kit.tsx';
import { KeyHint } from './ui/insightKit.tsx';
import { viewSlide } from './ui/insight.ts';
import { api, connectEvents, path, setLockedHandler } from './api.ts';
import { useDashed, type View } from './store.ts';
import { useHotkeys, useMediaQuery, useNotifications, useTabTitleCount, VIEWS } from './hooks.ts';
import './app.css';
import './panels/home.css';
import './panels/fx-home.css';
import AgentDrawer from './panels/AgentDrawer.tsx';
import CommandBar from './panels/CommandBar.tsx';
import Locked from './panels/Locked.tsx';
import { BootScreen, setBootProgress } from './ui/Boot.tsx';
import RunComposer from './panels/RunComposer.tsx';
import RunDrawer from './panels/RunDrawer.tsx';
import TopBar from './panels/TopBar.tsx';
import OpsHome from './home/OpsHome.tsx';
import Shortcuts from './home/Shortcuts.tsx';
import { PhoneTabs, PhoneTop } from './phone/PhoneShell.tsx';
import { COMPACT_QUERY } from './phone/nav.ts';
// Views and editors from the views builder.
import TasksView from './panels/TasksView.tsx';
import AgentsView from './panels/AgentsView.tsx';
import RequestsView from './panels/RequestsView.tsx';
import RunsView from './panels/RunsView.tsx';
import SessionsView from './panels/SessionsView.tsx';
import SettingsView from './panels/SettingsView.tsx';
import { AgentEditorHost } from './panels/AgentEditor.tsx';
import { TaskFormHost } from './panels/TaskForm.tsx';
import { AddDeviceHost } from './panels/AddDevice.tsx';
import { FxLayer } from './fx/FxLayer.tsx';
import { PreviewBar } from './fx/PreviewBar.tsx';
import { useFxDriver } from './fx/useFxDriver.ts';
import { GLIDE, staggerDelay } from './fx/motion.ts';
import { motionReduced } from './fx/prefs.ts';
import WelcomeHost from './welcome/Welcome.tsx';
import { useWelcomeOpen, markBootGone } from './welcome/welcomeOpen.ts';
// The suite layer comes last so it settles the pages' own styles.
import './suite.css';

// ---------------------------------------------------------------- shell

function ViewContent({ view }: { view: View }) {
  switch (view) {
    case 'tasks':
      return <TasksView />;
    case 'agents':
      return <AgentsView />;
    case 'runs':
      return <RunsView />;
    case 'requests':
      return <RequestsView />;
    case 'sessions':
      return <SessionsView />;
    case 'settings':
      return <SettingsView />;
    default:
      return <OpsHome />;
  }
}

// Becomes false once the first view has mounted, so the first paint never animates (only live changes do).
let firstViewMounted = false;

/**
 * When the view changes, the sections of the new view rise 10 px with a 40 ms stagger (under 320 ms in
 * all). It animates the existing elements (transform and opacity), so every view gets it without
 * changing its own markup. Home has its own staged entrance, and reduced motion skips this.
 */
function ViewStage({ view, children }: { view: View; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const initial = useRef<boolean | undefined>(undefined);
  useLayoutEffect(() => {
    if (initial.current === undefined) {
      initial.current = !firstViewMounted;
      firstViewMounted = true;
    }
    if (initial.current || view === 'home' || motionReduced()) return;
    let sections: HTMLElement[] = [];
    try {
      let level: Element | null = ref.current?.firstElementChild ?? null;
      for (let depth = 0; depth < 2 && level; depth++) {
        const kids = Array.from(level.children).filter(
          (el): el is HTMLElement => el instanceof HTMLElement && el.offsetHeight > 0 && getComputedStyle(el).position !== 'fixed',
        );
        if (kids.length !== 1) {
          sections = kids;
          break;
        }
        level = kids[0];
        sections = kids;
      }
    } catch {
      sections = [];
    }
    const controls = sections.slice(0, 10).map((el, i) => {
      try {
        return animate(el, { opacity: [0, 1], y: [10, 0] }, { ...GLIDE, delay: staggerDelay(i) });
      } catch {
        return null;
      }
    });
    return () => {
      for (const c of controls) c?.stop();
    };
  }, [view]);
  // display: contents keeps the layout exactly as it was, with no extra box around the view.
  return (
    <div ref={ref} style={{ display: 'contents' }}>
      {children}
    </div>
  );
}

/** Where a view sits in the rail, so a view can come out of the icon that opened it. Settings sits last. */
const railIndex = (v: View): number => Math.max(0, VIEWS.indexOf(v));

function Shell() {
  useFxDriver();
  const view = useDashed((s) => s.view);
  const toasts = useDashed((s) => s.toasts);
  const dismissToast = useDashed((s) => s.dismissToast);
  // Phones and portrait tablets get the touch shell: a compact top bar and a bottom tab bar.
  const compact = useMediaQuery(COMPACT_QUERY);
  // While the first-run welcome is up, the app behind it stands down: nothing in it can take focus or a click.
  const welcomeOpen = useWelcomeOpen();
  // The view before this one, so the new view slides out of the rail icon that was clicked (ui/insight.ts viewSlide).
  const lastView = useRef<View>(view);
  const from = lastView.current;
  const slide = viewSlide(railIndex(from), railIndex(view), motionReduced());
  const homeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const was = lastView.current;
    lastView.current = view;
    const el = homeRef.current;
    if (view !== 'home' || was === 'home' || !el || motionReduced()) return;
    const s = viewSlide(railIndex(was), railIndex('home'), false);
    const c = animate(el, { x: [s.x, 0], y: [s.y, 0] }, GLIDE);
    return () => c.stop();
  }, [view]);
  return (
    <>
    <div className={cx('shell', compact && 'shell--compact')} inert={welcomeOpen || undefined}>
      <a className="skip-link" href="#main">
        Skip to the main content
      </a>
      {compact ? <PhoneTop /> : <TopBar />}
      <main id="main" className="shell__main" tabIndex={-1}>
        {/* Home stays mounted while another view shows, so the wall keeps its state (and returns without a rebuild).
            Hidden with display: none, it takes no focus and no paint, and the wall treats its next board as a baseline. */}
        <motion.div
          ref={homeRef}
          className="view view--home"
          aria-hidden={view === 'home' ? undefined : true}
          style={{ display: view === 'home' ? undefined : 'none' }}
          initial={false}
          animate={{ opacity: view === 'home' ? 1 : 0, transition: { duration: 0.14, ease: [0.22, 1, 0.36, 1] } }}
        >
          <ViewStage view="home">
            <OpsHome active={view === 'home'} />
          </ViewStage>
          <KeyHint />
        </motion.div>
        {view !== 'home' ? (
          <motion.div
            key={view}
            className={cx('view', 'view--page', `view--${view}`)}
            initial={{ opacity: 0, x: slide.x, y: slide.y }}
            animate={{ opacity: 1, x: 0, y: 0, transition: { opacity: { duration: 0.16, ease: [0.22, 1, 0.36, 1] }, x: GLIDE, y: GLIDE } }}
          >
            <ViewStage view={view}>
              <ViewContent view={view} />
            </ViewStage>
            <KeyHint />
          </motion.div>
        ) : null}
      </main>
      {compact ? <PhoneTabs /> : null}
      <RunDrawer />
      <AgentDrawer />
      <RunComposer />
      <CommandBar />
      <AgentEditorHost />
      <TaskFormHost />
      <AddDeviceHost />
      <Shortcuts />
      {welcomeOpen ? null : <Toaster toasts={toasts} onDismiss={dismissToast} />}
      <PreviewBar />
      <FxLayer />
    </div>
    <WelcomeHost />
    {/* While the welcome is up the toaster sits above its layer and outside the inert shell, so a failure is never hidden. */}
    {welcomeOpen ? <Toaster toasts={toasts} onDismiss={dismissToast} className="toaster--over-welcome" /> : null}
    </>
  );
}

// ---------------------------------------------------------------- app

export default function App() {
  const ready = useDashed((s) => s.ready);
  const locked = useDashed((s) => s.locked);
  const [checking, setChecking] = useState(false);
  const [slow, setSlow] = useState(false);
  const [boot, setBoot] = useState(true);

  useTabTitleCount();
  useNotifications();
  useHotkeys();

  // The first snapshot over plain HTTP: fast first paint, and a 401 here is how a locked browser is found.
  const loadSnapshot = useCallback(async (): Promise<boolean> => {
    try {
      setBootProgress(0.2);
      const snapshot = await api.get<Snapshot>(path(ROUTES.snapshot));
      setBootProgress(0.82);
      const st = useDashed.getState();
      // The event stream sends its own snapshot; never let this older copy overwrite live data.
      if (snapshot && (!st.ready || st.locked)) st.apply({ t: 'snapshot', snapshot });
      return true;
    } catch {
      return false; // a 401 has already switched to the locked screen through the handler
    }
  }, []);

  useEffect(() => {
    setLockedHandler(() => useDashed.getState().setLocked(true));
    // A refused stream may mean this browser was signed out ("Sign out every other device" on another one): a cheap
    // signed-in request finds out, and its 401 switches to the locked screen. At most once every 10 seconds.
    let probed = 0;
    const stop = connectEvents({
      onEvent: (e) => useDashed.getState().apply(e),
      onOpen: () => useDashed.getState().setConnected(true),
      onDrop: () => useDashed.getState().setConnected(false),
      onClosed: () => {
        if (Date.now() - probed < 10_000) return;
        probed = Date.now();
        api.get(path(ROUTES.settingsGet)).catch(() => undefined);
      },
    });
    void loadSnapshot();
    return stop;
  }, [loadSnapshot]);

  useEffect(() => {
    if (ready) return;
    const t = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(t);
  }, [ready]);

  const retry = useCallback(async () => {
    setChecking(true);
    await loadSnapshot();
    setChecking(false);
  }, [loadSnapshot]);

  if (locked) return <Locked onRetry={() => void retry()} checking={checking} />;
  // The shell mounts the moment the snapshot lands; the boot screen (its skeleton) fades over it and then goes.
  return (
    <>
      {ready ? <Shell /> : null}
      {boot ? <BootScreen slow={slow} ready={ready} onDone={() => {
          setBoot(false);
          markBootGone();
        }} /> : null}
    </>
  );
}
