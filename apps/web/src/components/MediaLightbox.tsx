import { memo, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../lib/focus-trap";
import { useLightboxGestures } from "../lib/useLightboxGestures";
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
 * Supports focus trapping, Esc dismissal without stopping runs, pinch-zoom and pan,
 * double-tap/wheel/button zoom toggle, swipe-down when unzoomed, and direct Blob URL download.
 */
export const MediaLightbox = memo(function MediaLightbox({
  title,
  blobUrl,
  downloadFilename,
  isSvg = false,
  onClose,
}: MediaLightboxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { stageRef, transform, zoomed, toggleZoom, resetTransform, stageHandlers } =
    useLightboxGestures({
      active: true,
      onClose,
    });

  useEffect(() => {
    resetTransform();
  }, [blobUrl, resetTransform]);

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
      className="fixed inset-0 z-50 flex flex-col bg-black/92 text-white"
    >
      <div
        aria-hidden="true"
        data-testid="lightbox-backdrop"
        onClick={onClose}
        className="absolute inset-0"
      />
      <header
        className="relative z-10 flex shrink-0 items-center justify-between gap-2 pb-2"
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
            onClick={toggleZoom}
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
        ref={stageRef}
        data-testid="lightbox-stage"
        {...stageHandlers}
        className={`relative flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden p-4 ${
          zoomed ? "cursor-grab active:cursor-grabbing" : ""
        }`}
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        <img
          src={blobUrl}
          alt={title}
          draggable={false}
          data-lightbox-media="img"
          data-zoomed={zoomed ? "true" : "false"}
          data-zoom-scale={transform.scale.toFixed(2)}
          data-pan-x={Math.round(transform.tx)}
          data-pan-y={Math.round(transform.ty)}
          onDoubleClick={toggleZoom}
          style={{
            transform: `translate3d(${transform.tx}px, ${transform.ty}px, 0) scale(${transform.scale})`,
            transformOrigin: "center center",
          }}
          className={
            isSvg
              ? "h-full max-h-full w-full max-w-full object-contain"
              : "max-h-full max-w-full object-contain"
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
