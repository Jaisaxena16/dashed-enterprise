// Optional bloom. Dashed Studio is a white product render with no neon, so bloom is off
// unless asked for with localStorage "dashed.floor.bloom" = "on"; even then nothing on the studio set is
// pushed past 1.0, so it only softens the brightest specular highlights. If the effect stack fails on
// this machine, the boundary drops it and the scene renders as usual.
import { Component, memo, type ReactNode } from 'react';
import { Bloom, EffectComposer } from '@react-three/postprocessing';

class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(): void {
    // The floor still renders without bloom; nothing to report to the person.
  }
  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/** Bloom is off by default; localStorage "dashed.floor.bloom" = "on" turns it on for a session. */
export function bloomWanted(): boolean {
  try {
    return window.localStorage.getItem('dashed.floor.bloom') === 'on';
  } catch {
    return false;
  }
}

export const Effects = memo(function Effects() {
  return (
    <Quiet>
      <EffectComposer multisampling={4}>
        <Bloom mipmapBlur luminanceThreshold={1} luminanceSmoothing={0.2} intensity={0.25} radius={0.6} levels={5} />
      </EffectComposer>
    </Quiet>
  );
});
