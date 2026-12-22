import { Component, type ErrorInfo, type ReactNode } from "react";
import { isChunkLoadError, performAppReload, recoverFromChunkError } from "../lib/recovery";

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  reconnecting: boolean;
  reloadExhausted: boolean;
}

/**
 * Root boundary so transient redeploy chunk errors or unexpected render faults never unmount
 * the app into a blank screen. Chunk load errors automatically wait for the origin to finish
 * restarting and reload cleanly once it is back.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  private cancelRecovery: (() => void) | null = null;

  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      isChunkError: false,
      reconnecting: false,
      reloadExhausted: false,
    };
  }

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    const chunkError = isChunkLoadError(error);
    return {
      hasError: true,
      isChunkError: chunkError,
      reconnecting: chunkError,
      reloadExhausted: false,
    };
  }

  override componentDidCatch(error: unknown, _info: ErrorInfo): void {
    if (!isChunkLoadError(error)) {
      return;
    }
    this.cancelRecovery?.();
    this.cancelRecovery = recoverFromChunkError({
      onWaiting: () => {
        this.setState({ reconnecting: true, reloadExhausted: false });
      },
      onExhausted: () => {
        this.setState({ reconnecting: false, reloadExhausted: true });
      },
    });
  }

  override componentWillUnmount(): void {
    this.cancelRecovery?.();
    this.cancelRecovery = null;
  }

  private handleReload = (): void => {
    this.cancelRecovery?.();
    this.cancelRecovery = null;
    performAppReload({ force: true });
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const heading =
      this.state.isChunkError && this.state.reconnecting && !this.state.reloadExhausted
        ? "Reconnecting…"
        : this.state.isChunkError
          ? "Update required"
          : "Something went wrong";

    return (
      <div
        role="alert"
        data-region="app-recovery"
        className="app-shell flex items-center justify-center bg-[var(--surface-canvas)] px-6 text-[var(--text-primary)]"
      >
        <div className="flex w-full max-w-xs flex-col items-center gap-4 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-6 text-center [box-shadow:var(--shadow-float)]">
          <p className="text-base font-semibold text-[var(--text-primary)]">{heading}</p>
          <button
            type="button"
            onClick={this.handleReload}
            className="touch-target state-transition inline-flex items-center justify-center rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-white hover:opacity-90"
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}
