import type { MouseEvent as ReactMouseEvent } from "react";

export type ExternalLinkClickEvent = Pick<
  MouseEvent | ReactMouseEvent<HTMLAnchorElement>,
  "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented" | "preventDefault"
>;

/**
 * Opens an external `http(s)` link via `window.open(..., "_blank", "noopener,noreferrer")`
 * on unmodified primary clicks so the opened tab is script-closable (allowing protocol
 * handoff pages to call `window.close()` in Chromium and Safari) while preserving native
 * browser behavior for modified, middle, and right clicks.
 */
export function openExternalLinkInNewTab(event: ExternalLinkClickEvent, href: string): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  if (typeof window === "undefined" || typeof window.open !== "function") {
    return false;
  }
  event.preventDefault();
  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}
