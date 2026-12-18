import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DrawerDragHandle } from "../components/SessionDrawer";
import { useAppStore } from "../state/store";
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

export interface UseShellEnvironmentOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  canRead: boolean;
  canSend: boolean;
  maxAttachmentBytes: number | null;
  acceptedAttachmentTypes: readonly string[] | null;
  settingsOpen: boolean;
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

  // Sync app badge with Needs You count (`docs/design.md` §4).
  useEffect(() => {
    try {
      const nav = navigator as Navigator & {
        setAppBadge?: (count?: number) => Promise<void>;
        clearAppBadge?: () => Promise<void>;
      };
      if (totalNeedsYouCount > 0) {
        void nav.setAppBadge?.(totalNeedsYouCount)?.catch(() => {});
      } else {
        void nav.clearAppBadge?.()?.catch(() => {});
      }
    } catch {
      // App Badging API unsupported.
    }
  }, [totalNeedsYouCount]);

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
      const activeTag = document.activeElement?.tagName;
      const inputFocused = activeTag === "TEXTAREA" || activeTag === "INPUT";
      const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
      const viewportShrank =
        !isZoomed && (window.innerHeight - vv.height > 120 || maxHeight - vv.height > 120);
      const isKeyboardOpen = viewportShrank || (coarsePointer && inputFocused);
      const layoutHeight = isKeyboardOpen
        ? Math.max(window.innerHeight, maxHeight)
        : Math.max(window.innerHeight, vv.height);
      document.documentElement.style.setProperty("--app-viewport-height", `${vv.height}px`);
      document.documentElement.style.setProperty("--app-layout-height", `${layoutHeight}px`);
      document.documentElement.style.setProperty(
        "--app-viewport-offset-top",
        `${isZoomed ? 0 : Math.max(0, vv.offsetTop)}px`,
      );
      document.documentElement.dataset.keyboardOpen = isKeyboardOpen ? "true" : "false";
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
      document.documentElement.style.removeProperty("--app-viewport-height");
      document.documentElement.style.removeProperty("--app-layout-height");
      document.documentElement.style.removeProperty("--app-viewport-offset-top");
      delete document.documentElement.dataset.keyboardOpen;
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

    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) {
        dragDepthRef.current = 0;
        setDropActive(false);
        return;
      }
      if (!hasFilesInDataTransfer(event.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDropActive(false);
      }
    };

    const onDrop = (event: DragEvent) => {
      dragDepthRef.current = 0;
      setDropActive(false);
      const files = extractFilesFromDataTransfer(event.dataTransfer);
      if (files.length === 0) return;
      event.preventDefault();
      void handleAttachDroppedFiles(files);
    };

    const resetDrop = () => {
      dragDepthRef.current = 0;
      setDropActive(false);
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", resetDrop);
    window.addEventListener("blur", resetDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", resetDrop);
      window.removeEventListener("blur", resetDrop);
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
  onStartLiveVoice?: () => void;
}

/**
 * Registers Shell-level keyboard shortcuts (`docs/design.md` §11):
 * - `Cmd/Ctrl+K`: toggle command palette
 * - `Cmd/Ctrl+F`: open/focus in-thread search
 * - `Cmd/Ctrl+Shift+L`: start or focus Live Voice when advertised
 * - `Cmd/Ctrl+Shift+Y`: focus Needs You dock
 * - `/`: focus composer and seed `/` when empty
 */
export function useShellKeyboardShortcuts({
  backendId,
  sessionId,
  overlayOpen,
  searchOpen,
  canLiveVoice = false,
  onTogglePalette,
  onOpenSearch,
  onStartLiveVoice,
}: UseShellKeyboardShortcutsOptions): void {
  useEffect(() => {
    const isEditableElement = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onTogglePalette();
        return;
      }
      if (overlayOpen) return;
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        onOpenSearch();
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "l"
      ) {
        if (canLiveVoice && onStartLiveVoice) {
          event.preventDefault();
          onStartLiveVoice();
        }
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "y"
      ) {
        const target = document.querySelector<HTMLElement>(
          '[data-region="dock"] [data-dock-nav-item="true"]',
        );
        if (target) {
          target.focus();
          target.scrollIntoView?.({ block: "nearest" });
          event.preventDefault();
        }
        return;
      }
      if (
        event.key === "/" &&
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
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    backendId,
    canLiveVoice,
    onOpenSearch,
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
