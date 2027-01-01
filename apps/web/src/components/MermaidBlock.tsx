import { memo, useEffect, useState } from "react";
import type { MermaidTheme } from "../lib/mermaid";
import { loadWhenConnected } from "../lib/on-demand";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import { CheckIcon, CopyIcon, ExpandIcon } from "./Icons";
import { MediaLightbox } from "./MediaLightbox";

function detectTheme(): MermaidTheme {
  if (typeof document === "undefined") {
    return "light";
  }
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "dark") return "dark";
  if (explicit === "light") return "light";
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

function useEffectiveTheme(): MermaidTheme {
  const [theme, setTheme] = useState<MermaidTheme>(detectTheme);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setTheme(detectTheme());

    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const media =
      typeof window !== "undefined"
        ? window.matchMedia?.("(prefers-color-scheme: dark)")
        : undefined;
    media?.addEventListener?.("change", sync);

    return () => {
      observer.disconnect();
      media?.removeEventListener?.("change", sync);
    };
  }, []);

  return theme;
}

const FAILURE_LABEL = {
  offline: "needs a connection",
  missing: "didn't load",
  error: "syntax error",
} as const;

export interface MermaidBlockProps {
  code: string;
  closed: boolean;
}

/**
 * Lazy-loaded Mermaid diagram renderer.
 *
 * Security invariants (`docs/security.md` §5):
 * - Dynamically imports `../lib/mermaid` only when a closed `mermaid` code fence is present.
 * - Renders offscreen, sanitizes the SVG, converts to a `blob:` URL, and displays strictly
 *   through `<img src="blob:...">` (never inline `<svg>`).
 * - Tap opens a full-screen lightbox with zoom and download.
 * - A syntax error, or a renderer that cannot be fetched, falls back to escaped source with Copy.
 */
export const MermaidBlock = memo(function MermaidBlock({ code, closed }: MermaidBlockProps) {
  const theme = useEffectiveTheme();
  const { copied, copy } = useCopyFeedback(code);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<keyof typeof FAILURE_LABEL | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    const trimmed = code.trim();
    setError(null);
    if (!closed || trimmed.length === 0) {
      setBlobUrl(null);
      return;
    }

    let createdUrl: string | null = null;
    const cancel = loadWhenConnected(
      async () => {
        const mod = await import("../lib/mermaid");
        return { mod, svg: await mod.renderMermaidToSvg(trimmed, theme) };
      },
      // The URL is made here so a cancelled render never leaves one behind.
      ({ mod, svg }) => {
        createdUrl = mod.createSvgBlobUrl(svg);
        setBlobUrl(createdUrl);
        setError(null);
      },
      (reason) => {
        setBlobUrl(null);
        setError(reason);
      },
    );

    return () => {
      cancel();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
      setBlobUrl(null);
    };
  }, [closed, code, theme]);

  // Mid-stream or syntax-error fallback: show escaped source with Copy button.
  if (!closed || error) {
    return (
      <div
        data-code-lang="mermaid"
        data-mermaid-fallback={error ? "true" : undefined}
        data-mermaid-streaming={!closed ? "true" : undefined}
        className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)]"
      >
        <div className="flex items-center justify-between gap-2 bg-[var(--surface-code-header)] py-1 pr-1.5 pl-3 text-xs text-[var(--text-muted)]">
          <span className="truncate font-mono">
            {error ? `mermaid · ${FAILURE_LABEL[error]}` : "mermaid"}
          </span>
          <button
            type="button"
            data-testid="copy-code-button"
            aria-label="Copy code"
            onClick={copy}
            className="state-transition flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <pre className="overflow-x-auto p-3 text-sm leading-[1.5] text-[var(--text-primary)]">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  return (
    <div
      data-mermaid-block="true"
      className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-code-header)] py-1 pr-1.5 pl-3 text-xs text-[var(--text-muted)]">
        <span className="truncate font-mono">mermaid</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="copy-code-button"
            aria-label="Copy mermaid source"
            onClick={copy}
            className="state-transition flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            {copied ? "Copied" : "Copy"}
          </button>
          {blobUrl ? (
            <button
              type="button"
              data-testid="mermaid-expand-button"
              aria-label="View Mermaid diagram full screen"
              onClick={() => setLightboxOpen(true)}
              className="state-transition flex items-center justify-center rounded-lg p-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <ExpandIcon size={14} />
            </button>
          ) : null}
        </div>
      </div>
      {blobUrl ? (
        <div className="relative p-3">
          <button
            type="button"
            data-testid="mermaid-diagram-trigger"
            aria-label="View Mermaid diagram full screen"
            onClick={() => setLightboxOpen(true)}
            className="block w-full cursor-zoom-in"
          >
            <img
              src={blobUrl}
              alt="Mermaid diagram"
              data-mermaid-diagram="img"
              className="mx-auto block max-h-96 max-w-full object-contain"
            />
          </button>
        </div>
      ) : (
        <div
          role="status"
          aria-label="Rendering diagram"
          data-mermaid-loading="true"
          className="h-32 w-full animate-pulse bg-[var(--surface-subtle)]"
        />
      )}
      {lightboxOpen && blobUrl ? (
        <MediaLightbox
          title="Mermaid diagram"
          blobUrl={blobUrl}
          downloadFilename="mermaid-diagram.svg"
          isSvg
          onClose={() => setLightboxOpen(false)}
        />
      ) : null}
    </div>
  );
});
