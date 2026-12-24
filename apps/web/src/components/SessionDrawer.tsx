import {
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  createInteractiveDragHandlers,
  dismissSoftKeyboard,
  readElementTransformOffset,
} from "../lib/gestures";
import { useAnimatedPresence } from "../lib/motion";
import { NavContent, type NavContentProps } from "./SessionSwitcher";

export interface DrawerDragHandle {
  beginOpenDrag: (initialOffsetPx?: number, initialProgress?: number) => void;
  updateOpenDrag: (offsetPx: number, progress: number) => void;
  endOpenDrag: (committed: boolean) => void;
  getDrawerWidth: () => number;
  getLiveOpenOffset: () => number;
}

const DEFAULT_DRAWER_WIDTH_PX = 288;

export interface SessionDrawerProps extends Omit<NavContentProps, "onClose" | "onCollapseSidebar"> {
  open: boolean;
  onClose: () => void;
  dragHandleRef?: RefObject<DrawerDragHandle | null>;
}

export function SessionDrawer({
  open,
  onClose,
  onSelect,
  onCreateSession,
  onOpenPalette,
  onOpenSettings,
  onOpenArtifactIndex,
  dragHandleRef,
  ...rest
}: SessionDrawerProps) {
  const [openDragging, setOpenDragging] = useState(false);
  const { mounted, visible } = useAnimatedPresence(open || openDragging);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLButtonElement | null>(null);
  const pendingOpenDragRef = useRef<{ offsetPx: number; progress: number } | null>(null);

  const getDrawerWidth = useCallback(() => {
    const measured = panelRef.current?.getBoundingClientRect().width;
    if (measured && measured > 0) return measured;
    if (typeof window !== "undefined") {
      return Math.min(DEFAULT_DRAWER_WIDTH_PX, Math.round(window.innerWidth * 0.85));
    }
    return DEFAULT_DRAWER_WIDTH_PX;
  }, []);

  const applyDragStyles = useCallback((translateX: number, backdropOpacity: number) => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (panel) {
      panel.dataset.dragging = "true";
      panel.style.transform = `translate3d(${translateX}px, 0, 0)`;
    }
    if (backdrop) {
      backdrop.dataset.dragging = "true";
      backdrop.style.opacity = String(backdropOpacity);
    }
  }, []);

  const clearDragStyles = useCallback(() => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (panel) {
      delete panel.dataset.dragging;
      panel.style.transform = "";
    }
    if (backdrop) {
      delete backdrop.dataset.dragging;
      backdrop.style.opacity = "";
    }
  }, []);

  useLayoutEffect(() => {
    if (!mounted || !pendingOpenDragRef.current) return;
    const { offsetPx, progress } = pendingOpenDragRef.current;
    const width = getDrawerWidth();
    applyDragStyles(Math.min(0, -width + offsetPx), progress);
  }, [applyDragStyles, getDrawerWidth, mounted]);

  const getLiveOpenOffset = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return 0;
    const width = getDrawerWidth();
    const tx = readElementTransformOffset(panel, "x");
    return Math.max(0, Math.min(width, width + tx));
  }, [getDrawerWidth]);

  useImperativeHandle(
    dragHandleRef,
    () => ({
      beginOpenDrag(initialOffsetPx = 0, initialProgress = 0) {
        dismissSoftKeyboard(panelRef.current);
        pendingOpenDragRef.current = { offsetPx: initialOffsetPx, progress: initialProgress };
        flushSync(() => {
          setOpenDragging(true);
        });
        if (panelRef.current) {
          const width = getDrawerWidth();
          applyDragStyles(Math.min(0, -width + initialOffsetPx), initialProgress);
        }
      },
      updateOpenDrag(offsetPx: number, progress: number) {
        pendingOpenDragRef.current = { offsetPx, progress };
        const width = getDrawerWidth();
        applyDragStyles(Math.min(0, -width + offsetPx), progress);
      },
      endOpenDrag() {
        pendingOpenDragRef.current = null;
        clearDragStyles();
        setOpenDragging(false);
      },
      getDrawerWidth,
      getLiveOpenOffset,
    }),
    [applyDragStyles, clearDragStyles, getDrawerWidth, getLiveOpenOffset],
  );

  const swipeHandlers = useMemo(
    () =>
      createInteractiveDragHandlers({
        axis: "x",
        direction: "negative",
        getMaxDistance: getDrawerWidth,
        getInitialOffset: () => -readElementTransformOffset(panelRef.current, "x"),
        minFlickDistance: 56,
        onDragStart: (offsetPx, progress) => {
          applyDragStyles(-offsetPx, 1 - progress);
        },
        onDragMove: (offsetPx, progress) => {
          applyDragStyles(-offsetPx, 1 - progress);
        },
        onDragEnd: (committed) => {
          clearDragStyles();
          if (committed) {
            onClose();
          }
        },
      }),
    [applyDragStyles, clearDragStyles, getDrawerWidth, onClose],
  );

  useEffect(() => {
    if (!open) return;
    dismissSoftKeyboard(panelRef.current);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!mounted) return null;

  const visualState = open && visible ? "open" : "closed";

  return (
    <div
      data-region="nav-drawer"
      data-state={visualState}
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      {...swipeHandlers}
      className="fixed inset-0 z-40 flex md:hidden"
    >
      <button
        ref={backdropRef}
        type="button"
        aria-label="Close menu"
        data-state={visualState}
        onClick={onClose}
        className="drawer-backdrop fixed inset-0 bg-black/40"
      />
      <div
        ref={panelRef}
        data-state={visualState}
        className="drawer-panel relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-canvas)] shadow-xl"
        style={{
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "env(safe-area-inset-bottom)",
          paddingLeft: "env(safe-area-inset-left)",
        }}
      >
        <NavContent
          {...rest}
          onClose={onClose}
          onSelect={(id, backendId) => {
            onSelect(id, backendId);
            onClose();
          }}
          onCreateSession={
            onCreateSession
              ? () => {
                  onClose();
                  onCreateSession();
                }
              : undefined
          }
          onOpenPalette={() => {
            onClose();
            onOpenPalette();
          }}
          onOpenSettings={() => {
            onOpenSettings();
            onClose();
          }}
          onOpenArtifactIndex={
            onOpenArtifactIndex
              ? () => {
                  onOpenArtifactIndex();
                  onClose();
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}
