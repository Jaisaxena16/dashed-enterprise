// Entry point: the stylesheets (styles.css lists them all, in cascade order: tokens first, the settling layers last), then the
// app. MotionConfig makes every animation honour the operating system's "reduce motion" setting.
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App.tsx';
import { useMotionMode } from './fx/prefs.ts';
import { installCardLight } from './fx/cardLight.ts';

import { installPreloadReload } from './ui/chunkReload.ts';

installCardLight();
installPreloadReload();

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
