// Entry point: tokens first, then the app. MotionConfig makes every animation honour the
// operating system's "reduce motion" setting.
import './theme.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App.tsx';
// The surface layer; it loads after App so it settles every component stylesheet.
import './ops.css';
import './ops-pages.css';
// Home, the top bar and the shortcut sheet: last, so they settle Mission control's older stylesheet too.
import './home/home.css';
// The card colour mix: last of all, so it settles the rest.
import './tone.css';
// The phone and tablet layout: every rule sits inside a width query below 1024 px, so desktop and
// ultrawide are untouched. Last, so it settles everything above on a small screen.
import './phone/phone.css';
import { useMotionMode } from './fx/prefs.ts';
// The motion pass (card light, lift, skeleton sweep, view exits): last of all.
import './fx/fx-motion.css';
import { installCardLight } from './fx/cardLight.ts';

installCardLight();

/** Reduced in Settings > Motion forces reduced motion everywhere; otherwise the system setting decides. */
function Root() {
  const mode = useMotionMode();
  return (
    <MotionConfig reducedMotion={mode === 'reduced' ? 'always' : 'user'}>
      <App />
    </MotionConfig>
  );
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
}
