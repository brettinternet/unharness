import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SCRIPT_START_MARK } from "./components/ThreadView";
import { preloadColdStartSnapshot } from "./lib/storage";
import { registerAppShellServiceWorker } from "./lib/sw";
import { applyAppearancePreferences } from "./lib/theme";
import { installTouchFeedback } from "./lib/touch-feedback";
import "./styles/tokens.css";

// Apply stored appearance overrides before first render (no inline script: strict CSP).
applyAppearancePreferences();
installTouchFeedback();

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
    <App />
  </StrictMode>,
);

void registerAppShellServiceWorker();
