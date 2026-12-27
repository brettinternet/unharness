import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { SCRIPT_START_MARK } from "./components/ThreadView";
import { installChunkErrorRecovery } from "./lib/recovery";
import { preloadColdStartSnapshot } from "./lib/storage";
import { registerAppShellServiceWorker } from "./lib/sw";
import { applyAppearancePreferences } from "./lib/theme";
import "./styles/tokens.css";

// Apply stored appearance overrides before first render (no inline script: strict CSP).
applyAppearancePreferences();
// Press feedback is an enhancement; load it beside first render instead of in the initial chunk.
void import("./lib/touch-feedback").then(({ installTouchFeedback }) => installTouchFeedback());
installChunkErrorRecovery();

try {
  performance.mark(SCRIPT_START_MARK);
} catch {
  // Ignore if Performance API is unavailable.
}

if (typeof window !== "undefined") {
  preloadColdStartSnapshot(window.location.origin);
}

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root mount element");
}

createRoot(rootEl).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);

void registerAppShellServiceWorker();
