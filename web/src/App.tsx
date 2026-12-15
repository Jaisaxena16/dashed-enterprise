// Dashed app shell: the live connection, the top bar with the view
// tabs, the views and every overlay. Home is the operations room (web/src/home/OpsHome.tsx): the hero figure for today,
// Mission control as the one view of the agents, Needs you with Next up, the
// briefing, the live feed and the week by agent. The 3D floor (web/src/floor) is not mounted; its code stays, unused.
import { ChunkBoundary, ChunkOk } from './ui/ChunkBoundary.tsx';
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, animate, motion, useIsPresent, type Variants } from 'motion/react';
import { ROUTES, type Snapshot } from '../../shared/api.ts';
import { Toaster, cx } from './ui/kit.tsx';
import { KeyHint } from './ui/insightKit.tsx';
import { api, connectEvents, path, setLockedHandler } from './api.ts';
import { useDashed, type View } from './store.ts';
import { useHotkeys, useMediaQuery, useNotifications, useTabTitleCount, VIEWS } from './hooks.ts';
import AgentDrawer from './panels/AgentDrawer.tsx';
import CommandBar from './panels/CommandBar.tsx';
import { StartAnywayHost } from './ui/StartAnyway.tsx';
import Locked from './panels/Locked.tsx';
import { BootScreen, setBootProgress } from './ui/Boot.tsx';
import RunComposer from './panels/RunComposer.tsx';
import RunDrawer from './panels/RunDrawer.tsx';
import TopBar from './panels/TopBar.tsx';
import NoticeBanner from './panels/NoticeBanner.tsx';
import OpsHome from './home/OpsHome.tsx';
import Shortcuts from './home/Shortcuts.tsx';
import { PhoneTabs, PhoneTop } from './phone/PhoneShell.tsx';
import { COMPACT_QUERY } from './phone/nav.ts';
//
import { AddDeviceHost, AgentEditorHost, AgentsView, RequestsView, RunsView, SessionsView, SettingsView, TaskFormHost, TasksView, preloadViews } from './lazyViews.ts';
import ViewFallback from './ui/ViewFallback.tsx';
import { FxLayer } from './fx/FxLayer.tsx';
import { hashForView, viewFromHash } from './route.ts';
import { PreviewBar } from './fx/PreviewBar.tsx';
import { useFxDriver } from './fx/useFxDriver.ts';
import { staggerDelay } from './fx/motion.ts';
import { motionReduced } from './fx/prefs.ts';
import WelcomeHost from './welcome/Welcome.tsx';
import { useWelcomeOpen, markBootGone } from './welcome/welcomeOpen.ts';
// The suite layer comes last so it settles the pages' own styles.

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
// Views already shown in this session: the first visit rises, a repeat visit only fades.
const visitedViews = new Set<View>();

/** The page spring: stiffness about 420, damping about 36 (about 300 ms to settle, no visible overshoot). */
const VIEW_SPRING = { type: 'spring', stiffness: 420, damping: 36 } as const;
const VIEW_FADE = { duration: 0.22, ease: [0.22, 1, 0.36, 1] } as const;
const VIEW_BLUR = { duration: 0.26, ease: [0.22, 1, 0.36, 1] } as const;
/** How far a view travels in, in px, and the blur it clears. */
const VIEW_TRAVEL = 16;
const VIEW_BLUR_PX = 6;

/**
 * When a view mounts, its top stat cards and then its main sections rise 10 px with a 40 ms stagger (under 320 ms in
 * all), once per mount. On a repeat visit to a view the sections only fade in. It animates the existing elements
 * (transform and opacity), so every view gets it without changing its own markup. Home has its own staged entrance,
 * and reduced motion skips this.
 */
function ViewStage({ view, children }: { view: View; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const initial = useRef<boolean | undefined>(undefined);
  useLayoutEffect(() => {
    if (initial.current === undefined) {
      initial.current = !firstViewMounted;
      firstViewMounted = true;
    }
    const repeat = visitedViews.has(view);
    visitedViews.add(view);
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
        return repeat
          ? animate(el, { opacity: [0, 1] }, { duration: 0.2, ease: [0.22, 1, 0.36, 1], delay: staggerDelay(i) / 2 })
          : animate(el, { opacity: [0, 1], y: [10, 0] }, { y: { ...VIEW_SPRING, delay: staggerDelay(i) }, opacity: { duration: 0.24, ease: [0.22, 1, 0.36, 1], delay: staggerDelay(i) } });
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

interface PageCustom {
  dir: number;
  reduced: boolean;
}
/** The incoming page enters from x +-16 px with a 6 px blur that clears; the outgoing one leaves faster (100 ms, no blur). */
const pageVariants: Variants = {
  enter: ({ dir, reduced }: PageCustom) => ({ opacity: 0, x: reduced ? 0 : dir * VIEW_TRAVEL, filter: reduced ? 'none' : `blur(${VIEW_BLUR_PX}px)` }),
  center: ({ reduced }: PageCustom) => ({
    opacity: 1,
    x: 0,
    filter: reduced ? 'none' : 'blur(0px)',
    // blur(0px) would keep a compositing layer for good; 'none' frees it.
    transitionEnd: { filter: 'none' },
    transition: { x: VIEW_SPRING, opacity: VIEW_FADE, filter: VIEW_BLUR },
  }),
  exit: ({ dir, reduced }: PageCustom) => ({ opacity: 0, x: reduced ? 0 : -dir * 6, transition: { duration: 0.1, ease: [0.4, 0, 1, 1] } }),
};

/** While a page is leaving it is inert and hidden from assistive tech, so J and K, Tab and clicks only ever reach the new one. */
function PresenceGuard() {
  const present = useIsPresent();
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (present) return;
    const page = ref.current?.parentElement;
    page?.setAttribute('inert', '');
    page?.setAttribute('aria-hidden', 'true');
  }, [present]);
  return <span ref={ref} hidden />;
}

/** Where a view sits in the rail, so a view can come out of the icon that opened it. Settings sits last. */
const railIndex = (v: View): number => Math.max(0, VIEWS.indexOf(v));

/** Mounts an editor's host the first time it is wanted and keeps it mounted after (it plays its own exit). The chunk loads then. */
function OnDemand({ when, children }: { when: boolean; children: ReactNode }) {
  const [seen, setSeen] = useState(when);
  if (when && !seen) setSeen(true);
  return seen ? (
    <ChunkBoundary inline>
      <Suspense fallback={null}>
        {children}
        <ChunkOk />
      </Suspense>
    </ChunkBoundary>
  ) : null;
}

function Shell() {
  useFxDriver();
  const editorOpen = useDashed((s) => !!s.agentEditor);
  const taskFormOpen = useDashed((s) => !!s.taskForm);
  const addDeviceOpen = useDashed((s) => s.addDeviceOpen);
  const view = useDashed((s) => s.view);
  const toasts = useDashed((s) => s.toasts);
  const dismissToast = useDashed((s) => s.dismissToast);
  // Phones and portrait tablets get the touch shell: a compact top bar and a bottom tab bar.
  const compact = useMediaQuery(COMPACT_QUERY);
  // While the first-run welcome is up, the app behind it stands down: nothing in it can take focus or a click.
  const welcomeOpen = useWelcomeOpen();
  // The view before this one decides the direction: a view to the right of the last one comes in from the right.
  const lastView = useRef<View>(view);
  const dirRef = useRef(1);
  const from = lastView.current;
  const dir = from !== view ? (railIndex(view) >= railIndex(from) ? 1 : -1) : dirRef.current;
  const custom: PageCustom = { dir, reduced: motionReduced() };
  const homeRef = useRef<HTMLDivElement>(null);
  const resetHomeScroll = useRef(false);
  // Home stays mounted behind the other pages: 'on' shows it, 'leaving' is its short exit (pinned, inert), 'off' hides it.
  const [homeMode, setHomeMode] = useState<'on' | 'leaving' | 'off'>(view === 'home' ? 'on' : 'off');
  useLayoutEffect(() => {
    const was = lastView.current;
    lastView.current = view;
    if (was === view) return;
    const d = railIndex(view) >= railIndex(was) ? 1 : -1;
    dirRef.current = d;
    const el = homeRef.current;
    if (!el) return;
    const reduced = motionReduced();
    if (view === 'home') {
      setHomeMode('on');
      resetHomeScroll.current = true;
      const c = animate(
        el,
        reduced ? { opacity: [0, 1] } : { opacity: [0, 1], x: [d * VIEW_TRAVEL, 0], filter: [`blur(${VIEW_BLUR_PX}px)`, 'blur(0px)'] },
        reduced ? { duration: 0.18 } : { x: VIEW_SPRING, opacity: VIEW_FADE, filter: VIEW_BLUR },
      );
      c.then(() => {
        // Motion commits its last frame just after this resolves; blur(0px) would keep a compositing layer for good.
        setTimeout(() => {
          el.style.filter = 'none';
        }, 0);
      });
      return () => c.stop();
    }
    if (was === 'home') {
      if (reduced) {
        setHomeMode('off');
        return;
      }
      setHomeMode('leaving');
      let live = true;
      const c = animate(el, { opacity: 0, x: -d * 6 }, { duration: 0.1, ease: [0.4, 0, 1, 1] });
      c.then(() => {
        if (live) setHomeMode('off');
      });
      return () => {
        live = false;
        c.stop();
      };
    }
    setHomeMode('off');
  }, [view]);
  // Home is display: none until its mode flips, so its scroll can only be reset once it is showing again.
  useLayoutEffect(() => {
    if (homeMode === 'on' && resetHomeScroll.current && homeRef.current) {
      resetHomeScroll.current = false;
      homeRef.current.scrollTop = 0;
    }
  }, [homeMode]);
  // Focus: when a view changes and nothing in the new one has focus (a "g t" press leaves it on the page body, or on a row
  // of the view that just left), it lands on the main region so the next Tab starts inside the new view.
  const focusSeen = useRef(view);
  useEffect(() => {
    if (focusSeen.current === view) return;
    focusSeen.current = view;
    const id = requestAnimationFrame(() => {
      const ae = document.activeElement;
      if (!ae || ae === document.body || ae.closest('[inert]')) document.getElementById('main')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [view]);
  return (
    <>
    <div className={cx('shell', compact && 'shell--compact')} inert={welcomeOpen || undefined}>
      <a className="skip-link" href="#main">
        Skip to the main content
      </a>
      {compact ? <PhoneTop /> : <TopBar />}
      <NoticeBanner />
      <main id="main" className="shell__main" tabIndex={-1}>
        {/* Home stays mounted while another view shows, so the wall keeps its state (and returns without a rebuild).
            Hidden with display: none, it takes no focus and no paint, and the wall treats its next board as a baseline. */}
        <div
          ref={homeRef}
          className={cx('view', 'view--home', homeMode === 'off' && 'view--off', homeMode === 'leaving' && 'view--leaving')}
          aria-hidden={homeMode === 'on' ? undefined : true}
          inert={homeMode === 'on' ? undefined : true}
        >
          <ViewStage view="home">
            <OpsHome active={view === 'home'} />
          </ViewStage>
          <KeyHint />
        </div>
        <AnimatePresence mode="popLayout" initial={false} custom={custom}>
        {view !== 'home' ? (
          <motion.div
            key={view}
            className={cx('view', 'view--page', `view--${view}`)}
            variants={pageVariants}
            custom={custom}
            initial="enter"
            animate="center"
            exit="exit"
          >
            <PresenceGuard />
            {/* Suspense sits outside ViewStage, so the page's rise plays on the real page, not on the placeholder. */}
            <ChunkBoundary key={view}>
              <Suspense fallback={<ViewFallback view={view} />}>
                <ViewStage view={view}>
                  <ViewContent view={view} />
                </ViewStage>
                <ChunkOk />
              </Suspense>
            </ChunkBoundary>
            <KeyHint />
          </motion.div>
        ) : null}
        </AnimatePresence>
      </main>
      {compact ? <PhoneTabs /> : null}
      <RunDrawer />
      <AgentDrawer />
      <RunComposer />
      <CommandBar />
      <StartAnywayHost />
      <OnDemand when={editorOpen}>
        <AgentEditorHost />
      </OnDemand>
      <OnDemand when={taskFormOpen}>
        <TaskFormHost />
      </OnDemand>
      <OnDemand when={addDeviceOpen}>
        <AddDeviceHost />
      </OnDemand>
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

/**
 * Keeps the page and the address bar in step (#/tasks). Opening a link, reloading, and Back and Forward all land on the page
 * the address names; moving to another page adds one history entry. The first page you land on replaces the entry rather
 * than adding one, so Back never needs two presses to leave.
 */
function useHashRoute(): void {
  useEffect(() => {
    const fromBar = () => {
      const named = viewFromHash(window.location.hash);
      if (named && named !== useDashed.getState().view) useDashed.getState().setView(named);
    };
    const start = viewFromHash(window.location.hash);
    if (start) useDashed.getState().setView(start);
    else window.history.replaceState(null, '', hashForView(useDashed.getState().view));
    const unsub = useDashed.subscribe((st, prev) => {
      if (st.view === prev.view) return;
      if (viewFromHash(window.location.hash) !== st.view) window.history.pushState(null, '', hashForView(st.view));
    });
    window.addEventListener('hashchange', fromBar);
    window.addEventListener('popstate', fromBar);
    return () => {
      unsub();
      window.removeEventListener('hashchange', fromBar);
      window.removeEventListener('popstate', fromBar);
    };
  }, []);
}

export default function App() {
  const ready = useDashed((s) => s.ready);
  const locked = useDashed((s) => s.locked);
  const [checking, setChecking] = useState(false);
  const [slow, setSlow] = useState(false);
  const [boot, setBoot] = useState(true);

  useEffect(() => {
    if (ready) preloadViews();
  }, [ready]);
  useHashRoute();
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
