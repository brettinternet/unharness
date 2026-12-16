import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../lib/a11y";
import { createSwipeHandlers } from "../lib/gestures";
import { CloseIcon, DownloadIcon } from "./Icons";

export interface MediaLightboxProps {
  title: string;
  blobUrl: string;
  downloadFilename: string;
  isSvg?: boolean;
  onClose: () => void;
}

/**
 * Full-screen media lightbox rendered via a body portal.
 * Supports focus trapping, Esc dismissal without stopping runs, swipe-down when not zoomed,
 * zoom/fit toggle, and direct Blob URL download.
 */
export const MediaLightbox = memo(function MediaLightbox({
  title,
  blobUrl,
  downloadFilename,
  isSvg = false,
  onClose,
}: MediaLightboxProps) {
  const [zoomed, setZoomed] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap(containerRef, {
    active: true,
    focusKey: blobUrl,
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const swipeHandlers = useMemo(
    () =>
      createSwipeHandlers({
        minDistance: 64,
        canStart: () => !zoomed,
        onSwipeDown: onClose,
      }),
    [onClose, zoomed],
  );

  const toolbarButton =
    "touch-target state-transition flex items-center justify-center rounded-xl px-3 text-sm font-medium text-white/80 hover:bg-white/10 hover:text-white";

  const content = (
    <div
      ref={containerRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="mermaid-lightbox"
      {...swipeHandlers}
      className="fixed inset-0 z-50 flex flex-col bg-black/92 text-white"
    >
      <div
        aria-hidden="true"
        data-testid="lightbox-backdrop"
        onClick={onClose}
        className="absolute inset-0"
      />
      <header
        className="relative flex shrink-0 items-center justify-between gap-2 pb-2"
        style={{
          paddingTop: "max(0.5rem, env(safe-area-inset-top))",
          paddingLeft: "max(1rem, env(safe-area-inset-left))",
          paddingRight: "max(1rem, env(safe-area-inset-right))",
        }}
      >
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{title}</h2>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="lightbox-zoom-toggle"
            aria-pressed={zoomed}
            onClick={() => setZoomed((z) => !z)}
            className={toolbarButton}
          >
            {zoomed ? "Fit" : "Zoom"}
          </button>
          <a
            href={blobUrl}
            download={downloadFilename}
            aria-label="Download diagram"
            data-testid="lightbox-download"
            className={toolbarButton}
          >
            <DownloadIcon />
          </a>
          <button
            type="button"
            aria-label="Close lightbox"
            data-testid="lightbox-close"
            onClick={onClose}
            className={toolbarButton}
          >
            <CloseIcon />
          </button>
        </div>
      </header>
      <div
        data-testid="lightbox-stage"
        className={
          zoomed
            ? "relative flex min-h-0 flex-1 overflow-auto overscroll-contain p-4"
            : "pointer-events-none relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4"
        }
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        <img
          src={blobUrl}
          alt={title}
          data-lightbox-media="img"
          data-zoomed={zoomed ? "true" : "false"}
          className={
            zoomed
              ? "m-auto max-w-none shrink-0"
              : isSvg
                ? "pointer-events-auto h-full max-h-full w-full max-w-full object-contain"
                : "pointer-events-auto max-h-full max-w-full object-contain"
          }
        />
      </div>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(content, document.body);
  }
  return content;
});
