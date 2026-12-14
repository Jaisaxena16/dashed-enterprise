// Catches a page or dialog that failed and says so calmly. A page that could not be fetched (its file is gone or the network
// dropped) gets one automatic reload and a Reload button, since a rejected React.lazy stays rejected. Any other error is a bug
// in the page: no reload (it would hide the cause and drop what is on screen), a plain message and Try again.
import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { classifyFailure, clearReloadGuard, type FailureKind } from './chunkReload.ts';

interface State {
  failed: FailureKind | null;
}

export class ChunkBoundary extends Component<{ children: ReactNode; inline?: boolean }, State> {
  state: State = { failed: null };

  static getDerivedStateFromError(err: unknown): State {
    return { failed: classifyFailure(err, undefined, 0).kind };
  }

  componentDidCatch(err: Error, info: ErrorInfo): void {
    // Logged for whoever looks at the console; the server has no client error route to report it to.
    console.error('A page of Dashed failed', err, info.componentStack);
    const store = typeof window === 'undefined' ? undefined : window.sessionStorage;
    if (classifyFailure(err, store, Date.now()).reload) window.location.reload();
  }

  render(): ReactNode {
    const { failed } = this.state;
    if (!failed) return this.props.children;
    const cls = this.props.inline ? 'chunk-fail chunk-fail--inline' : 'chunk-fail';
    if (failed === 'chunk') {
      return (
        <div className={cls} role="alert">
          <h2 className="chunk-fail__title">This page could not load.</h2>
          <p className="chunk-fail__text">Dashed may have been updated, or the connection dropped for a moment. Reloading usually fixes it, and nothing you saved is lost.</p>
          <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
            Reload Dashed
          </button>
        </div>
      );
    }
    return (
      <div className={cls} role="alert">
        <h2 className="chunk-fail__title">Something went wrong in this view.</h2>
        <p className="chunk-fail__text">Nothing you saved is lost. Try again, and if it keeps happening, open another page and come back.</p>
        <button type="button" className="btn btn--primary" onClick={() => this.setState({ failed: null })}>
          Try again
        </button>
      </div>
    );
  }
}

/** Placed inside the Suspense next to a lazy page: once it has mounted the page really rendered, so the reload guard is cleared. */
export function ChunkOk() {
  useEffect(() => {
    const t = window.setTimeout(() => clearReloadGuard(window.sessionStorage), 3000);
    return () => window.clearTimeout(t);
  }, []);
  return null;
}
