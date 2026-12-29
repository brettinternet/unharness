import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DrawerDragHandle } from "../components/SessionDrawer";
import { useAppStore } from "../state/store";
import { focusNeedsYouDock, isFnModifierActive, isPrimaryShortcutModifier } from "./a11y";
import {
  enqueueAttachmentWork,
  extractFilesFromDataTransfer,
  hasFilesInDataTransfer,
} from "./attachment-helpers";
import type { DesktopAttentionBadgeManager } from "./attention";
import {
  attachStandaloneEdgeSwipeGuard,
  createInteractiveDragHandlers,
  createSwipeHandlers,
  getDrawerOpenMaxStartX,
  getEdgeSwipeGuardPx,
  isStandalonePwa,
} from "./gestures";
import type { DevicePresenceReporter } from "./presence";
import { savePersistedDraft } from "./storage";
import { focusComposerAtEnd } from "./useArtifactCardActions";

export function isDesktopAttentionViewport(): boolean {
  if (typeof window === "undefined") return false;
  const coarse =
    typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  return !coarse && window.innerWidth > 768;
}

export interface AppBadgeNavigator {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

/**
 * Sync the OS/Home Screen app badge with the Needs You count (`docs/design.md` §4).
 * Never calls `clearAppBadge()` before initial backend attention state has hydrated,
 * so cold launch does not wipe a badge that a push doorbell just set.
 */
export function syncAppBadge(
  count: number,
  ready: boolean,
  nav: AppBadgeNavigator = navigator as Navigator & AppBadgeNavigator,
): void {
  try {
    void (count > 0 ? nav.setAppBadge?.(count) : ready ? nav.clearAppBadge?.() : undefined)?.catch(
      () => {},
    );
  } catch {
    // App Badging API unsupported.
  }
}

export interface UseShellEnvironmentOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  canRead: boolean;
  canSend: boolean;
  maxAttachmentBytes: number | null;
  acceptedAttachmentTypes: readonly string[] | null;
  settingsOpen: boolean;
  hydrated: boolean;
  totalNeedsYouCount: number;
  totalUnreadCount: number;
}

export interface UseShellEnvironmentResult {
  desktopViewport: boolean;
  dropActive: boolean;
}

/**
 * Manages browser/OS environment integrations for Shell:
 * - App badge sync (`navigator.setAppBadge` / `clearAppBadge`)
 * - Device presence reporting (lazy-loaded)
 * - Document visibility, desktop viewport tracking, and background tab attention badge (lazy-loaded)
 * - Virtual keyboard / `visualViewport` CSS variables
 * - Full-window file drag-and-drop and PWA Web Share Target ingestion (lazy-loaded)
 */
export function useShellEnvironment({
  backendId,
  origin,
  sessionId,
  canRead,
  canSend,
  maxAttachmentBytes,
  acceptedAttachmentTypes,
  settingsOpen,
  hydrated,
  totalNeedsYouCount,
  totalUnreadCount,
}: UseShellEnvironmentOptions): UseShellEnvironmentResult {
  const pendingSharePayload = useAppStore((state) => state.pendingSharePayload);

  const [documentHidden, setDocumentHidden] = useState<boolean>(
    () => typeof document !== "undefined" && document.visibilityState === "hidden",
  );
  const [desktopViewport, setDesktopViewport] = useState<boolean>(() =>
    isDesktopAttentionViewport(),
  );
  const [dropActive, setDropActive] = useState(false);

  const dragDepthRef = useRef(0);
  const attentionManagerRef = useRef<DesktopAttentionBadgeManager | null>(null);
  const presenceReporterRef = useRef<DevicePresenceReporter | null>(null);
  const presenceSessionIdRef = useRef<string | null>(sessionId || null);
  presenceSessionIdRef.current = sessionId || null;

  // Sync app badge with Needs You count (`docs/design.md` §4), re-syncing on
  // visibility and Settings transitions so newly granted permission applies.
  useEffect(() => {
    syncAppBadge(totalNeedsYouCount, hydrated);
  }, [documentHidden, hydrated, settingsOpen, totalNeedsYouCount]);

  // Report ephemeral device focus/visibility to backend for server-side cross-device push suppression.
  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    let reporter: DevicePresenceReporter | null = null;
    void import("./presence").then(({ DevicePresenceReporter: Reporter }) => {
      if (cancelled) return;
      reporter = new Reporter({
        origin,
        sessionId: presenceSessionIdRef.current,
      });
      presenceReporterRef.current = reporter;
      reporter.start();
    });
    return () => {
      cancelled = true;
      reporter?.stop(true);
      if (reporter && presenceReporterRef.current === reporter) {
        presenceReporterRef.current = null;
      }
    };
  }, [canRead, origin]);

  useEffect(() => {
    presenceReporterRef.current?.setSessionId(sessionId || null);
  }, [sessionId]);

  // Track document visibility and desktop viewport for background tab attention badges.
  useEffect(() => {
    const syncVisibility = () => {
      setDocumentHidden(document.visibilityState === "hidden");
    };
    const syncViewport = () => {
      setDesktopViewport(isDesktopAttentionViewport());
    };
    syncVisibility();
    syncViewport();
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("resize", syncViewport);
    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("resize", syncViewport);
    };
  }, []);

  useEffect(() => {
    const input = {
      needsYou: totalNeedsYouCount,
      unread: totalUnreadCount,
      hidden: documentHidden,
      desktop: desktopViewport,
    };
    if (attentionManagerRef.current) {
      attentionManagerRef.current.update(input);
      return;
    }
    if (
      !desktopViewport ||
      !documentHidden ||
      (totalNeedsYouCount === 0 && totalUnreadCount === 0)
    ) {
      return;
    }
    let cancelled = false;
    void import("./attention").then(({ DesktopAttentionBadgeManager: Manager }) => {
      if (cancelled) return;
      if (!attentionManagerRef.current) {
        attentionManagerRef.current = new Manager();
      }
      attentionManagerRef.current.update(input);
    });
    return () => {
      cancelled = true;
    };
  }, [desktopViewport, documentHidden, totalNeedsYouCount, totalUnreadCount]);

  useEffect(
    () => () => {
      attentionManagerRef.current?.reset();
      attentionManagerRef.current = null;
    },
    [],
  );

  // Keep layout pinned cleanly above the virtual keyboard on iOS Safari & standalone PWAs (`docs/architecture.md` §5.3).
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    let lastWidth = vv.width;
    let maxHeight = Math.max(window.innerHeight, vv.height);
    const syncViewport = () => {
      if (Math.abs(vv.width - lastWidth) > 20) {
        lastWidth = vv.width;
        maxHeight = Math.max(window.innerHeight, vv.height);
      } else {
        maxHeight = Math.max(maxHeight, window.innerHeight, vv.height);
      }
      const isZoomed = vv.scale > 1.01;
      if (!isZoomed && (window.scrollX !== 0 || window.scrollY !== 0)) {
        window.scrollTo(0, 0);
      }
      const isKeyboardOpen =
        !isZoomed && (window.innerHeight - vv.height > 120 || maxHeight - vv.height > 120);
      const layoutHeight = isKeyboardOpen
        ? Math.max(window.innerHeight, maxHeight)
        : Math.max(window.innerHeight, vv.height);
      root.style.setProperty("--app-viewport-height", `${vv.height}px`);
      root.style.setProperty("--app-layout-height", `${layoutHeight}px`);
      root.style.setProperty(
        "--app-viewport-offset-top",
        `${isZoomed ? 0 : Math.max(0, vv.offsetTop)}px`,
      );
      root.dataset.keyboardOpen = String(isKeyboardOpen);
    };
    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    window.addEventListener("scroll", syncViewport, { passive: true });
    document.addEventListener("focusin", syncViewport);
    document.addEventListener("focusout", syncViewport);
    return () => {
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
      window.removeEventListener("scroll", syncViewport);
      document.removeEventListener("focusin", syncViewport);
      document.removeEventListener("focusout", syncViewport);
      root.style.removeProperty("--app-viewport-height");
      root.style.removeProperty("--app-layout-height");
      root.style.removeProperty("--app-viewport-offset-top");
      delete root.dataset.keyboardOpen;
    };
  }, []);

  const handleAttachDroppedFiles = useCallback(
    (files: File[]) => {
      if (!canSend || files.length === 0) return;
      return enqueueAttachmentWork(backendId, sessionId, async () => {
        const store = useAppStore.getState();
        const { processAttachmentFiles } = await import("./attachments");
        const result = await processAttachmentFiles(
          files,
          maxAttachmentBytes,
          acceptedAttachmentTypes,
        );
        if (result.accepted.length > 0) {
          store.addComposerAttachments(backendId, sessionId, result.accepted);
        }
        if (result.rejected.length > 0) {
          store.setComposerError(
            backendId,
            sessionId,
            result.rejected.map((r) => r.reason).join("; "),
          );
        } else if (result.accepted.length > 0) {
          store.setComposerError(backendId, sessionId, null);
        }
      });
    },
    [acceptedAttachmentTypes, backendId, canSend, maxAttachmentBytes, sessionId],
  );

  // Full-window file drag-and-drop attaches files to the active session composer.
  useEffect(() => {
    if (!canSend || settingsOpen) {
      dragDepthRef.current = 0;
      setDropActive(false);
      return;
    }

    const onDragEnter = (event: DragEvent) => {
      if (!hasFilesInDataTransfer(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDropActive(true);
    };

    const onDragOver = (event: DragEvent) => {
      if (!hasFilesInDataTransfer(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    };

    const resetDrop = () => {
      dragDepthRef.current = 0;
      setDropActive(false);
    };

    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) {
        resetDrop();
        return;
      }
      if (!hasFilesInDataTransfer(event.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDropActive(false);
      }
    };

    const onDrop = (event: DragEvent) => {
      resetDrop();
      const files = extractFilesFromDataTransfer(event.dataTransfer);
      if (files.length === 0) return;
      event.preventDefault();
      void handleAttachDroppedFiles(files);
    };

    const listeners: Array<[keyof WindowEventMap, EventListener]> = [
      ["dragenter", onDragEnter as EventListener],
      ["dragover", onDragOver as EventListener],
      ["dragleave", onDragLeave as EventListener],
      ["drop", onDrop as EventListener],
      ["dragend", resetDrop],
      ["blur", resetDrop],
    ];
    for (const [type, handler] of listeners) {
      window.addEventListener(type, handler);
    }
    return () => {
      for (const [type, handler] of listeners) {
        window.removeEventListener(type, handler);
      }
    };
  }, [canSend, handleAttachDroppedFiles, settingsOpen]);

  // Route PWA Web Share Target payloads (text, URL, files) into the active session composer.
  useEffect(() => {
    if (!pendingSharePayload || !canSend) return;
    const payload = pendingSharePayload;
    useAppStore.getState().setPendingSharePayload(null);

    void import("./share-target").then(({ formatSharedText, mergeSharedTextIntoDraft }) => {
      const sharedText = formatSharedText(payload);
      if (sharedText.length > 0) {
        const store = useAppStore.getState();
        const existing = store.backends[backendId]?.composerDrafts[sessionId] ?? "";
        const nextDraft = mergeSharedTextIntoDraft(existing, sharedText);
        store.setComposerDraft(backendId, sessionId, nextDraft);
        void savePersistedDraft(backendId, sessionId, nextDraft);
      }

      if (payload.files.length > 0) {
        void handleAttachDroppedFiles(payload.files);
      }

      requestAnimationFrame(() => {
        const input = document.getElementById("composer-input");
        if (input instanceof HTMLTextAreaElement) {
          input.focus({ preventScroll: true });
        }
      });
    });
  }, [backendId, canSend, handleAttachDroppedFiles, pendingSharePayload, sessionId]);

  return { desktopViewport, dropActive };
}

export interface UseShellKeyboardShortcutsOptions {
  backendId: string;
  sessionId: string;
  overlayOpen: boolean;
  searchOpen: boolean;
  canLiveVoice?: boolean;
  onTogglePalette: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onStartLiveVoice?: () => void;
  onDismissUnread?: () => boolean;
}

interface EditableTargetLike {
  id?: string;
  tagName?: string;
  isContentEditable?: boolean;
}

function isNonComposerEditable(el: EventTarget | EditableTargetLike | null | undefined): boolean {
  if (!el || typeof el !== "object") return false;
  const candidate = el as EditableTargetLike;
  if (candidate.id === "composer-input") return false;
  const tag = candidate.tagName?.toUpperCase();
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    candidate.isContentEditable === true
  );
}

function hasVisibleEscapeLayer(doc: Document): boolean {
  const layers = doc.querySelectorAll('[aria-modal="true"], [role="menu"], [role="listbox"]');
  for (const el of layers) {
    if (el.closest('[aria-hidden="true"]') === null) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` when an unhandled bare `Escape` keydown should mark the active thread read
 * and clear its inline `Unread` divider.
 */
export function canEscapeDismissUnread(
  event: Pick<
    KeyboardEvent,
    "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented" | "isComposing"
  > & {
    target?: EventTarget | EditableTargetLike | null;
  },
  options: {
    overlayOpen: boolean;
    searchOpen: boolean;
    activeElement?: EventTarget | EditableTargetLike | null;
    hasActiveLayer?: boolean;
  },
): boolean {
  if (event.key !== "Escape") return false;
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  if (options.overlayOpen || options.searchOpen || options.hasActiveLayer) return false;
  if (isNonComposerEditable(event.target) || isNonComposerEditable(options.activeElement)) {
    return false;
  }
  return true;
}

/**
 * Matches the open-Settings shortcut:
 * - macOS: `Cmd+Shift+,` (avoids the browser/system `Cmd+,` binding)
 * - Windows / Linux: `Ctrl+,` (standard desktop Settings shortcut) and `Ctrl+Shift+,`
 */
export function isSettingsShortcut(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "key" | "code"> & {
    getModifierState?: (keyArg: "Fn") => boolean;
  },
): boolean {
  const { altKey, ctrlKey, metaKey, shiftKey, key, code } = event;
  if (altKey || isFnModifierActive(event)) return false;
  if (ctrlKey && !metaKey && !shiftKey) return key === ",";
  return (
    (metaKey || ctrlKey) &&
    shiftKey &&
    (key === "," || key === "<" || (code === "Comma" && key.toLowerCase() === key.toUpperCase()))
  );
}

/**
 * Registers Shell-level keyboard shortcuts (`docs/design.md` §11):
 * - `Cmd/Ctrl+K`: toggle command palette
 * - `Cmd+Shift+,` / `Ctrl+,` (and `Ctrl+Shift+,`): open Settings
 * - `Cmd/Ctrl+F`: open/focus in-thread search
 * - `Cmd/Ctrl+Shift+L`: start or focus Live Voice when advertised
 * - `Cmd/Ctrl+Shift+Y`: focus Needs You dock
 * - `/`: focus composer and seed `/` when empty
 * - `Esc`: mark active thread read and clear inline Unread divider when no layer handled it
 */
export function useShellKeyboardShortcuts({
  backendId,
  sessionId,
  overlayOpen,
  searchOpen,
  canLiveVoice = false,
  onTogglePalette,
  onOpenSearch,
  onOpenSettings,
  onStartLiveVoice,
  onDismissUnread,
}: UseShellKeyboardShortcutsOptions): void {
  useEffect(() => {
    const isEditableElement = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isFnModifierActive(event)) return;
      const mod = isPrimaryShortcutModifier(event);
      const key = event.key.toLowerCase();
      if (mod && !event.altKey && !event.shiftKey && key === "k") {
        event.preventDefault();
        onTogglePalette();
        return;
      }
      if (overlayOpen) return;
      if (isSettingsShortcut(event)) {
        event.preventDefault();
        onOpenSettings();
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && key === "f") {
        event.preventDefault();
        onOpenSearch();
        return;
      }
      if (mod && event.shiftKey && !event.altKey && key === "l") {
        if (canLiveVoice && onStartLiveVoice) {
          event.preventDefault();
          onStartLiveVoice();
        }
        return;
      }
      if (mod && event.shiftKey && !event.altKey && key === "y") {
        if (focusNeedsYouDock()) event.preventDefault();
        return;
      }
      if (
        key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !searchOpen &&
        !isEditableElement(event.target) &&
        !isEditableElement(document.activeElement)
      ) {
        const input = document.getElementById("composer-input");
        if (!(input instanceof HTMLTextAreaElement) || input.disabled) return;
        event.preventDefault();
        const existing =
          useAppStore.getState().backends[backendId]?.composerDrafts[sessionId] ?? "";
        if (existing.length === 0) {
          useAppStore.getState().setComposerDraft(backendId, sessionId, "/");
          void savePersistedDraft(backendId, sessionId, "/");
        }
        focusComposerAtEnd();
        return;
      }
      if (
        onDismissUnread &&
        canEscapeDismissUnread(event, {
          overlayOpen,
          searchOpen,
          activeElement: document.activeElement,
          hasActiveLayer: hasVisibleEscapeLayer(document),
        }) &&
        onDismissUnread()
      ) {
        event.preventDefault();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    backendId,
    canLiveVoice,
    onDismissUnread,
    onOpenSearch,
    onOpenSettings,
    onStartLiveVoice,
    onTogglePalette,
    overlayOpen,
    searchOpen,
    sessionId,
  ]);
}

export function useShellGestures(
  mainColumnRef: RefObject<HTMLDivElement | null>,
  drawerDragHandleRef: RefObject<DrawerDragHandle | null>,
  overlayBlocked: boolean,
  onOpenDrawer: () => void,
) {
  const blockedRef = useRef(false);
  blockedRef.current = overlayBlocked;
  const onOpenDrawerRef = useRef(onOpenDrawer);
  onOpenDrawerRef.current = onOpenDrawer;

  // In iOS standalone PWAs, tapping a Declarative Web Push notification navigates the WKWebView
  // and pushes a history entry; intercept left-edge touchstart so WKWebView does not hijack the
  // sidebar swipe gesture as a native back-navigation swipe.
  useEffect(() => {
    const node = mainColumnRef.current;
    if (!node) return;
    return attachStandaloneEdgeSwipeGuard(node, {
      isEnabled: () =>
        isStandalonePwa() &&
        !blockedRef.current &&
        !window.matchMedia("(min-width: 768px)").matches,
    });
  }, [mainColumnRef]);

  const drawerOpenDragHandlers = useMemo(
    () =>
      createInteractiveDragHandlers({
        axis: "x",
        direction: "positive",
        minStartX: getEdgeSwipeGuardPx,
        maxStartX: getDrawerOpenMaxStartX,
        minFlickDistance: 56,
        ignoreHorizontalTargets: true,
        canStart: () => !blockedRef.current && !window.matchMedia("(min-width: 768px)").matches,
        getMaxDistance: () => drawerDragHandleRef.current?.getDrawerWidth() ?? 288,
        getInitialOffset: () => drawerDragHandleRef.current?.getLiveOpenOffset() ?? 0,
        onDragStart: (offsetPx, progress) => {
          drawerDragHandleRef.current?.beginOpenDrag(offsetPx, progress);
        },
        onDragMove: (offsetPx, progress) => {
          drawerDragHandleRef.current?.updateOpenDrag(offsetPx, progress);
        },
        onDragEnd: (committed) => {
          drawerDragHandleRef.current?.endOpenDrag(committed);
          if (committed) {
            onOpenDrawerRef.current();
          }
        },
      }),
    [drawerDragHandleRef],
  );

  const threadSwipeHandlers = useMemo(
    () =>
      createSwipeHandlers({
        minDistance: 64,
        onSwipeDown: () => {
          const input = document.getElementById("composer-input");
          if (input instanceof HTMLTextAreaElement && document.activeElement === input) {
            input.blur();
          }
        },
      }),
    [],
  );

  return { drawerOpenDragHandlers, threadSwipeHandlers };
}
