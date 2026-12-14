// Catches a page or dialog that failed to load (its file is gone or the network dropped) and says so calmly, with a button.
// A rejected React.lazy stays rejected, so the way back is a reload, not a retry in place.
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { claimAutoReload } from './chunkReload.ts';

interface State {
  failed: boolean;
}

export class ChunkBoundary extends Component<{ children: ReactNode; inline?: boolean }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(err: Error, info: ErrorInfo): void {
    console.error('A page of Dashed failed to load', err, info.componentStack);
    // Once, automatically; if that fails the same way the message and button stay.
    if (claimAutoReload(window.sessionStorage, Date.now())) window.location.reload();
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={this.props.inline ? 'chunk-fail chunk-fail--inline' : 'chunk-fail'} role="alert">
        <h2 className="chunk-fail__title">This page could not load.</h2>
        <p className="chunk-fail__text">Dashed may have been updated, or the connection dropped for a moment. Reloading usually fixes it, and nothing you saved is lost.</p>
        <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
          Reload Dashed
        </button>
      </div>
    );
  }
}
