import { afterEach, describe, expect, it } from "bun:test";
import type { TouchEvent as ReactTouchEvent } from "react";
import { SessionPalette, shouldAutofocusPaletteInput } from "../components/SessionPalette";
import { resolveInitialFocusTarget } from "../lib/focus-trap";
import {
  attachStandaloneEdgeSwipeGuard,
  createInteractiveDragHandlers,
  dismissSoftKeyboard,
  getDrawerOpenMaxStartX,
  getEdgeSwipeGuardPx,
  readElementTransformOffset,
} from "../lib/gestures";
import {
  attachNonPassiveTouchMoveGuard,
  attachScrollableSheetDragGuard,
  computeSheetDetentDragFrame,
  computeSheetDetentPanelTranslateY,
  createIsolatedSheetDragHandlers,
  readSheetTransformOffset,
  resolveSheetDetentOutcome,
} from "../lib/sheet-touch";
import { installTouchFeedback, TOUCH_PRESS_SLOP_PX } from "../lib/touch-feedback";

function touchEvent(x: number, y: number, target?: unknown): ReactTouchEvent<HTMLElement> {
  const point = { clientX: x, clientY: y };
  return {
    touches: [point],
    changedTouches: [point],
    target: target ?? null,
    currentTarget: { scrollTop: 0 },
  } as unknown as ReactTouchEvent<HTMLElement>;
}

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalDOMMatrixReadOnly = globalThis.DOMMatrixReadOnly;

afterEach(() => {
  if (originalWindow === undefined) {
    // @ts-expect-error test cleanup
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
  }
  if (originalDocument === undefined) {
    // @ts-expect-error test cleanup
    delete globalThis.document;
  } else {
    globalThis.document = originalDocument;
  }
  if (originalDOMMatrixReadOnly === undefined) {
    // @ts-expect-error test cleanup
    delete globalThis.DOMMatrixReadOnly;
  } else {
    globalThis.DOMMatrixReadOnly = originalDOMMatrixReadOnly;
  }
});

describe("getEdgeSwipeGuardPx", () => {
  it("returns 0 in standalone PWA mode and 16 in browser tabs", () => {
    globalThis.window = {
      matchMedia: (query: string) => ({ matches: query === "(display-mode: standalone)" }),
      navigator: {},
    } as unknown as Window & typeof globalThis;
    expect(getEdgeSwipeGuardPx()).toBe(0);

    globalThis.window = {
      matchMedia: () => ({ matches: false }),
      navigator: { standalone: true },
    } as unknown as Window & typeof globalThis;
    expect(getEdgeSwipeGuardPx()).toBe(0);

    globalThis.window = {
      matchMedia: () => ({ matches: false }),
      navigator: { standalone: false },
    } as unknown as Window & typeof globalThis;
    expect(getEdgeSwipeGuardPx()).toBe(16);
    expect(getDrawerOpenMaxStartX()).toBe(48);

    globalThis.window = {
      matchMedia: (query: string) => ({ matches: query === "(display-mode: standalone)" }),
      navigator: {},
    } as unknown as Window & typeof globalThis;
    expect(getDrawerOpenMaxStartX()).toBe(36);
  });
});

describe("createInteractiveDragHandlers", () => {
  it("tracks horizontal swipe-right 1:1 and commits past threshold", () => {
    let started = 0;
    const moves: Array<[number, number]> = [];
    const ends: Array<[boolean, number]> = [];

    const handlers = createInteractiveDragHandlers({
      axis: "x",
      direction: "positive",
      minStartX: () => 16,
      getMaxDistance: () => 280,
      onDragStart: () => {
        started += 1;
      },
      onDragMove: (offset, progress) => {
        moves.push([offset, progress]);
      },
      onDragEnd: (committed, offset) => {
        ends.push([committed, offset]);
      },
    });

    // Edge-guarded start (< 16px) is ignored in browser mode.
    handlers.onTouchStart(touchEvent(8, 200));
    handlers.onTouchMove(touchEvent(140, 200));
    handlers.onTouchEnd(touchEvent(140, 200));
    expect(started).toBe(0);
    expect(ends).toEqual([]);

    // Valid start tracks 1:1 and commits at >= 30% of maxDistance (84px).
    handlers.onTouchStart(touchEvent(20, 200));
    handlers.onTouchMove(touchEvent(38, 204));
    handlers.onTouchMove(touchEvent(140, 210));
    handlers.onTouchEnd(touchEvent(140, 210));

    expect(started).toBe(1);
    expect(moves.at(-1)?.[0]).toBe(120);
    expect(ends).toEqual([[true, 120]]);
  });

  it("rejects vertical scroll gestures without triggering horizontal drag", () => {
    let started = 0;
    let ended = 0;
    const handlers = createInteractiveDragHandlers({
      axis: "x",
      direction: "positive",
      getMaxDistance: () => 280,
      onDragStart: () => {
        started += 1;
      },
      onDragMove: () => {},
      onDragEnd: () => {
        ended += 1;
      },
    });

    handlers.onTouchStart(touchEvent(60, 200));
    handlers.onTouchMove(touchEvent(65, 240));
    handlers.onTouchMove(touchEvent(180, 245));
    handlers.onTouchEnd(touchEvent(180, 245));

    expect(started).toBe(0);
    expect(ended).toBe(0);
  });

  it("cancels short drags and still commits zero-touchmove quick flicks", () => {
    const ends: boolean[] = [];
    const handlers = createInteractiveDragHandlers({
      axis: "x",
      direction: "positive",
      getMaxDistance: () => 300,
      minFlickDistance: 56,
      velocityThreshold: 10, // disable velocity commit for deterministic distance check
      onDragMove: () => {},
      onDragEnd: (committed) => {
        ends.push(committed);
      },
    });

    // Short drag (40px < 90px) snaps back.
    handlers.onTouchStart(touchEvent(30, 200));
    handlers.onTouchMove(touchEvent(70, 200));
    handlers.onTouchEnd(touchEvent(70, 200));

    // Quick flick without touchmove commits.
    handlers.onTouchStart(touchEvent(30, 200));
    handlers.onTouchEnd(touchEvent(130, 205));

    expect(ends).toEqual([false, true]);
  });

  it("stops touch propagation via createIsolatedSheetDragHandlers", () => {
    let stopped = 0;
    const handlers = createIsolatedSheetDragHandlers({
      axis: "y",
      direction: "positive",
      getMaxDistance: () => 300,
      onDragMove: () => {},
      onDragEnd: () => {},
    });
    const mk = (x: number, y: number) => ({
      ...touchEvent(x, y),
      stopPropagation: () => {
        stopped += 1;
      },
    });

    handlers.onTouchStart(mk(40, 100));
    handlers.onTouchMove(mk(40, 140));
    handlers.onTouchEnd(mk(40, 140));
    expect(stopped).toBe(3);
  });

  it("enforces maxStartX when closed so mid-screen horizontal swipes do not open the drawer", () => {
    let initialOffset = 0;
    const ends: boolean[] = [];
    const handlers = createInteractiveDragHandlers({
      axis: "x",
      direction: "positive",
      minStartX: () => 16,
      maxStartX: () => 48,
      getMaxDistance: () => 280,
      getInitialOffset: () => initialOffset,
      onDragMove: () => {},
      onDragEnd: (committed) => {
        ends.push(committed);
      },
    });

    // Mid-screen swipe (e.g. scrolling a table) is ignored.
    handlers.onTouchStart(touchEvent(120, 200));
    handlers.onTouchMove(touchEvent(240, 202));
    handlers.onTouchEnd(touchEvent(240, 202));
    expect(ends).toEqual([]);

    // Far-left edge swipe within [16, 48] opens the drawer.
    handlers.onTouchStart(touchEvent(30, 200));
    handlers.onTouchMove(touchEvent(150, 202));
    handlers.onTouchEnd(touchEvent(150, 202));
    expect(ends).toEqual([true]);

    // Catching an already-animating drawer (initialOffset > 0) works past maxStartX.
    initialOffset = 100;
    handlers.onTouchStart(touchEvent(120, 200));
    handlers.onTouchMove(touchEvent(220, 202));
    handlers.onTouchEnd(touchEvent(220, 202));
    expect(ends).toEqual([true, true]);
  });

  it("skips swipe-right inside a horizontally scrolled ancestor even near the left edge", () => {
    const ends: boolean[] = [];
    const tableScrollContainer = {
      scrollWidth: 640,
      clientWidth: 320,
      scrollLeft: 80,
      parentElement: null,
      closest: () => null,
    };
    const cellTarget = {
      scrollWidth: 100,
      clientWidth: 100,
      scrollLeft: 0,
      parentElement: tableScrollContainer,
      closest: () => null,
    };

    globalThis.window = {
      getComputedStyle: (el: unknown) => ({
        overflowX: el === tableScrollContainer ? "auto" : "visible",
      }),
    } as unknown as Window & typeof globalThis;

    const handlers = createInteractiveDragHandlers({
      axis: "x",
      direction: "positive",
      maxStartX: () => 48,
      ignoreHorizontalTargets: true,
      getMaxDistance: () => 280,
      onDragMove: () => {},
      onDragEnd: (committed) => {
        ends.push(committed);
      },
    });

    // Scrolled table (scrollLeft > 0): swipe-right near edge scrolls table back instead of opening drawer.
    handlers.onTouchStart(touchEvent(24, 200, cellTarget));
    handlers.onTouchMove(touchEvent(150, 200, cellTarget));
    handlers.onTouchEnd(touchEvent(150, 200, cellTarget));
    expect(ends).toEqual([]);

    // Once scrolled all the way back to left edge (scrollLeft === 0), edge swipe opens drawer.
    tableScrollContainer.scrollLeft = 0;
    handlers.onTouchStart(touchEvent(24, 200, cellTarget));
    handlers.onTouchMove(touchEvent(150, 200, cellTarget));
    handlers.onTouchEnd(touchEvent(150, 200, cellTarget));
    expect(ends).toEqual([true]);
  });
});

describe("dismissSoftKeyboard", () => {
  it("blurs focused text-entry elements outside excludeRoot and ignores buttons or internal inputs", () => {
    let blurCount = 0;
    const composerTextarea = {
      tagName: "TEXTAREA",
      blur: () => {
        blurCount += 1;
      },
    };
    const drawerPanel = {
      contains: (node: unknown) => node === renameInput,
    };
    const renameInput = {
      tagName: "INPUT",
      blur: () => {
        blurCount += 1;
      },
    };
    const navButton = {
      tagName: "BUTTON",
      blur: () => {
        blurCount += 1;
      },
    };

    globalThis.document = {
      activeElement: composerTextarea,
    } as unknown as Document;
    expect(dismissSoftKeyboard(drawerPanel as unknown as Element)).toBe(true);
    expect(blurCount).toBe(1);

    globalThis.document = {
      activeElement: renameInput,
    } as unknown as Document;
    expect(dismissSoftKeyboard(drawerPanel as unknown as Element)).toBe(false);
    expect(blurCount).toBe(1);

    globalThis.document = {
      activeElement: navButton,
    } as unknown as Document;
    expect(dismissSoftKeyboard(drawerPanel as unknown as Element)).toBe(false);
    expect(blurCount).toBe(1);
  });
});

describe("mobile sheet non-passive touchmove guards", () => {
  type ListenerRecord = {
    listener: (event: TouchEvent) => void;
    options?: AddEventListenerOptions;
  };

  function createFakeElement(scrollTop = 0) {
    const listeners = new Map<string, ListenerRecord[]>();
    const el = {
      scrollTop,
      dataset: {} as Record<string, string>,
      addEventListener(
        type: string,
        listener: (event: TouchEvent) => void,
        options?: AddEventListenerOptions,
      ) {
        const list = listeners.get(type) ?? [];
        list.push({ listener, options });
        listeners.set(type, list);
      },
      removeEventListener(type: string, listener: (event: TouchEvent) => void) {
        const list = listeners.get(type) ?? [];
        listeners.set(
          type,
          list.filter((entry) => entry.listener !== listener),
        );
      },
      dispatch(type: string, x: number, y: number) {
        let defaultPrevented = false;
        const event = {
          cancelable: true,
          touches: [{ clientX: x, clientY: y }],
          preventDefault() {
            defaultPrevented = true;
          },
        } as unknown as TouchEvent;
        for (const entry of listeners.get(type) ?? []) {
          entry.listener(event);
        }
        return defaultPrevented;
      },
      getListeners(type: string) {
        return listeners.get(type) ?? [];
      },
    };
    return el;
  }

  it("attachNonPassiveTouchMoveGuard registers passive:false and cancels matching moves", () => {
    const el = createFakeElement();
    let allow = true;
    const detach = attachNonPassiveTouchMoveGuard(el as unknown as HTMLElement, () => allow);

    const registered = el.getListeners("touchmove");
    expect(registered).toHaveLength(1);
    expect(registered[0]?.options?.passive).toBe(false);

    expect(el.dispatch("touchmove", 50, 120)).toBe(true);
    allow = false;
    expect(el.dispatch("touchmove", 50, 140)).toBe(false);

    detach();
    expect(el.getListeners("touchmove")).toHaveLength(0);
  });

  it("attachScrollableSheetDragGuard blocks downward bleed at scrollTop 0 without blocking inner scroll", () => {
    const el = createFakeElement(0);
    const detach = attachScrollableSheetDragGuard(el as unknown as HTMLElement);

    expect(el.getListeners("touchmove")[0]?.options?.passive).toBe(false);

    // Downward pull at scrollTop === 0 prevents native scroll bleed.
    el.dispatch("touchstart", 100, 200);
    expect(el.dispatch("touchmove", 102, 224)).toBe(true);
    el.dispatch("touchend", 102, 224);

    // Upward swipe (scrolling sheet content down) is not prevented.
    el.dispatch("touchstart", 100, 200);
    expect(el.dispatch("touchmove", 100, 170)).toBe(false);
    el.dispatch("touchend", 100, 170);

    // Downward pull when sheet is scrolled down (scrollTop > 0) scrolls sheet back up.
    el.scrollTop = 80;
    el.dispatch("touchstart", 100, 200);
    expect(el.dispatch("touchmove", 100, 230)).toBe(false);

    // Active drag always prevents default even if scrollTop changes.
    el.dataset.dragging = "true";
    expect(el.dispatch("touchmove", 100, 250)).toBe(true);

    detach();
    expect(el.getListeners("touchmove")).toHaveLength(0);
  });

  it("attachStandaloneEdgeSwipeGuard prevents native back-swipe on left-edge touches only when enabled", () => {
    const el = createFakeElement();
    let enabled = true;
    const detach = attachStandaloneEdgeSwipeGuard(el as unknown as HTMLElement, {
      isEnabled: () => enabled,
    });

    const registered = el.getListeners("touchstart");
    expect(registered).toHaveLength(1);
    expect(registered[0]?.options?.passive).toBe(false);

    // Left-edge touch prevents default (blocks iOS WKWebView edge back-swipe).
    expect(el.dispatch("touchstart", 12, 200)).toBe(true);
    // Mid-screen touch is never prevented.
    expect(el.dispatch("touchstart", 80, 200)).toBe(false);
    // Disabled guard does not prevent default.
    enabled = false;
    expect(el.dispatch("touchstart", 12, 200)).toBe(false);

    detach();
    expect(el.getListeners("touchstart")).toHaveLength(0);
  });

  it("computeSheetDetentDragFrame and resolveSheetDetentOutcome handle expand, collapse, and dismiss detents", () => {
    const metrics = { defaultPx: 490, expandedPx: 760 };

    // Dragging up resizes height linearly between default and expanded, clamping overshoot above expanded.
    const expanding = computeSheetDetentDragFrame({ startHeightPx: 490, dy: -150, metrics });
    expect(expanding).toEqual({
      heightPx: 640,
      translateYPx: 0,
      backdropOpacity: 1,
    });
    expect(computeSheetDetentPanelTranslateY(expanding, metrics.expandedPx)).toBe(120);
    const over = computeSheetDetentDragFrame({ startHeightPx: 760, dy: -300, metrics });
    expect(over.heightPx).toBe(788);
    expect(over.translateYPx).toBe(0);
    expect(computeSheetDetentPanelTranslateY(over, metrics.expandedPx)).toBe(-28);

    // Dragging below default translates downward and fades backdrop.
    const pullingDown = computeSheetDetentDragFrame({ startHeightPx: 490, dy: 245, metrics });
    expect(pullingDown.heightPx).toBe(490);
    expect(pullingDown.translateYPx).toBe(245);
    expect(pullingDown.backdropOpacity).toBeCloseTo(0.5, 2);
    expect(computeSheetDetentPanelTranslateY(pullingDown, metrics.expandedPx)).toBe(515);

    // Fast flick up expands; fast flick down from expanded steps down to default rather than dismissing.
    expect(
      resolveSheetDetentOutcome({
        startDetent: "default",
        startHeightPx: 490,
        dy: -40,
        velocityY: -0.7,
        metrics,
      }),
    ).toBe("expanded");
    expect(
      resolveSheetDetentOutcome({
        startDetent: "expanded",
        startHeightPx: 760,
        dy: 80,
        velocityY: 0.7,
        metrics,
      }),
    ).toBe("default");

    // Flick down or deep drag from default dismisses.
    expect(
      resolveSheetDetentOutcome({
        startDetent: "default",
        startHeightPx: 490,
        dy: 60,
        velocityY: 0.6,
        metrics,
      }),
    ).toBe("dismiss");
    expect(
      resolveSheetDetentOutcome({
        startDetent: "default",
        startHeightPx: 490,
        dy: 180,
        velocityY: 0.1,
        metrics,
      }),
    ).toBe("dismiss");

    // Slow drag past midpoint snaps to expanded; short drag stays at default.
    expect(
      resolveSheetDetentOutcome({
        startDetent: "default",
        startHeightPx: 490,
        dy: -150,
        velocityY: -0.05,
        metrics,
      }),
    ).toBe("expanded");
    expect(
      resolveSheetDetentOutcome({
        startDetent: "default",
        startHeightPx: 490,
        dy: -40,
        velocityY: -0.05,
        metrics,
      }),
    ).toBe("default");
  });
});

describe("mid-flight DOMMatrixReadOnly transform offset pickup", () => {
  class FakeDOMMatrixReadOnly {
    m41 = 0;
    m42 = 0;
    constructor(transform: string) {
      const m = transform.match(/matrix\(([^)]+)\)/);
      if (m?.[1]) {
        const parts = m[1].split(",").map((s) => Number(s.trim()));
        this.m41 = parts[4] ?? 0;
        this.m42 = parts[5] ?? 0;
      }
    }
  }

  it("readElementTransformOffset reads live x/y translation via DOMMatrixReadOnly", () => {
    globalThis.DOMMatrixReadOnly = FakeDOMMatrixReadOnly as unknown as typeof DOMMatrixReadOnly;
    const transforms = new Map<unknown, string>();
    globalThis.window = {
      getComputedStyle: (el: unknown) => ({ transform: transforms.get(el) ?? "none" }),
    } as unknown as Window & typeof globalThis;

    const drawerEl = {} as Element;
    const sheetEl = {} as Element;
    transforms.set(drawerEl, "matrix(1, 0, 0, 1, -120, 0)");
    transforms.set(sheetEl, "matrix(1, 0, 0, 1, 0, 140)");

    expect(readElementTransformOffset(drawerEl, "x")).toBe(-120);
    expect(readElementTransformOffset(sheetEl, "y")).toBe(140);
    expect(readSheetTransformOffset(sheetEl, "y", "positive")).toBe(140);
    expect(readElementTransformOffset({} as Element, "x")).toBe(0);
    expect(readElementTransformOffset(null, "y")).toBe(0);
  });

  it("picks up an animating drawer or Settings view mid-transition with no jump", () => {
    const starts: Array<[number, number]> = [];
    const moves: Array<[number, number]> = [];
    const ends: Array<[boolean, number]> = [];

    // Drawer mid-transition at 120px toward closed (out of 280px).
    const handlers = createInteractiveDragHandlers({
      axis: "x",
      direction: "negative",
      getMaxDistance: () => 280,
      getInitialOffset: () => 120,
      velocityThreshold: 10,
      onDragStart: (offset, progress) => {
        starts.push([offset, progress]);
      },
      onDragMove: (offset, progress) => {
        moves.push([offset, progress]);
      },
      onDragEnd: (committed, offset) => {
        ends.push([committed, offset]);
      },
    });

    // Grab mid-flight and drag 20px further left -> continues from 120px to 140px with no snap to 0.
    handlers.onTouchStart(touchEvent(200, 180));
    handlers.onTouchMove(touchEvent(180, 180));
    handlers.onTouchEnd(touchEvent(180, 180));

    expect(starts).toEqual([[120, 120 / 280]]);
    expect(moves).toEqual([[140, 140 / 280]]);
    expect(ends).toEqual([[true, 140]]);

    // Grab mid-flight (120px) and pull 80px BACK toward open -> offset drops to 40px and snaps open.
    handlers.onTouchStart(touchEvent(120, 180));
    handlers.onTouchMove(touchEvent(200, 180));
    handlers.onTouchEnd(touchEvent(200, 180));

    expect(moves.at(-1)?.[0]).toBe(40);
    expect(ends.at(-1)).toEqual([false, 40]);
  });

  it("createIsolatedSheetDragHandlers reads live DOMMatrixReadOnly y-offset from getElement", () => {
    globalThis.DOMMatrixReadOnly = FakeDOMMatrixReadOnly as unknown as typeof DOMMatrixReadOnly;
    const sheetEl = {} as Element;
    globalThis.window = {
      getComputedStyle: () => ({ transform: "matrix(1, 0, 0, 1, 0, 110)" }),
    } as unknown as Window & typeof globalThis;

    const starts: number[] = [];
    const moves: number[] = [];
    const handlers = createIsolatedSheetDragHandlers({
      axis: "y",
      direction: "positive",
      getElement: () => sheetEl,
      getMaxDistance: () => 400,
      onDragStart: (offset) => starts.push(offset),
      onDragMove: (offset) => moves.push(offset),
      onDragEnd: () => {},
    });

    const mk = (x: number, y: number) => ({
      ...touchEvent(x, y),
      stopPropagation: () => {},
    });

    handlers.onTouchStart(mk(100, 200));
    handlers.onTouchMove(mk(100, 230));
    handlers.onTouchEnd(mk(100, 230));

    expect(starts).toEqual([110]);
    expect(moves).toEqual([140]);
  });
});

describe("instant touch press feedback and hybrid sticky-hover cleanup", () => {
  type EventHandler = (event: unknown) => void;

  function createFakeTouchDom() {
    const docListeners = new Map<string, EventHandler[]>();
    const winListeners = new Map<string, EventHandler[]>();
    const rootEl = { dataset: {} as Record<string, string> };

    const doc = {
      documentElement: rootEl,
      addEventListener(type: string, listener: EventHandler) {
        const list = docListeners.get(type) ?? [];
        list.push(listener);
        docListeners.set(type, list);
      },
      removeEventListener(type: string, listener: EventHandler) {
        const list = docListeners.get(type) ?? [];
        docListeners.set(
          type,
          list.filter((fn) => fn !== listener),
        );
      },
      dispatch(type: string, event: Record<string, unknown> = {}) {
        for (const fn of docListeners.get(type) ?? []) {
          fn(event);
        }
      },
    };

    const win = {
      addEventListener(type: string, listener: EventHandler) {
        const list = winListeners.get(type) ?? [];
        list.push(listener);
        winListeners.set(type, list);
      },
      removeEventListener(type: string, listener: EventHandler) {
        const list = winListeners.get(type) ?? [];
        winListeners.set(
          type,
          list.filter((fn) => fn !== listener),
        );
      },
      dispatch(type: string) {
        for (const fn of winListeners.get(type) ?? []) {
          fn({});
        }
      },
    };

    const makeControl = (opts?: { excluded?: boolean; disabled?: boolean }) => {
      const el = {
        dataset: {} as Record<string, string>,
        disabled: opts?.disabled ?? false,
        getAttribute: (name: string) =>
          name === "aria-disabled" && opts?.disabled ? "true" : null,
        matches: () => Boolean(opts?.excluded),
        closest: () => el,
      };
      return el;
    };

    return { doc, win, rootEl, makeControl };
  }

  it("applies data-touch-press on touch pointerdown and cancels on >=8px drag, scroll, or pointercancel", () => {
    const { doc, win, rootEl, makeControl } = createFakeTouchDom();
    const cleanup = installTouchFeedback(doc as unknown as Document, win as unknown as Window);
    const button = makeControl();

    // Immediate feedback on pointerdown.
    doc.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 1,
      isPrimary: true,
      clientX: 100,
      clientY: 200,
      target: button,
    });
    expect(button.dataset.touchPress).toBe("true");
    expect(rootEl.dataset.inputModality).toBe("touch");

    // Sub-slop movement (< 8px) keeps press active.
    doc.dispatch("pointermove", {
      pointerType: "touch",
      pointerId: 1,
      clientX: 105,
      clientY: 205,
    });
    expect(button.dataset.touchPress).toBe("true");

    // Movement >= 8px cancels press immediately.
    doc.dispatch("pointermove", {
      pointerType: "touch",
      pointerId: 1,
      clientX: 100 + TOUCH_PRESS_SLOP_PX,
      clientY: 200,
    });
    expect(button.dataset.touchPress).toBeUndefined();

    // Scroll cancels press immediately.
    doc.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 2,
      isPrimary: true,
      clientX: 50,
      clientY: 50,
      target: button,
    });
    expect(button.dataset.touchPress).toBe("true");
    doc.dispatch("scroll");
    expect(button.dataset.touchPress).toBeUndefined();

    // pointercancel cancels press immediately.
    doc.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 3,
      isPrimary: true,
      clientX: 50,
      clientY: 50,
      target: button,
    });
    expect(button.dataset.touchPress).toBe("true");
    doc.dispatch("pointercancel", { pointerType: "touch", pointerId: 3 });
    expect(button.dataset.touchPress).toBeUndefined();

    // Disabled and excluded backdrop controls never receive data-touch-press.
    const disabledBtn = makeControl({ disabled: true });
    const backdropBtn = makeControl({ excluded: true });
    doc.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 4,
      isPrimary: true,
      clientX: 10,
      clientY: 10,
      target: disabledBtn,
    });
    doc.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 5,
      isPrimary: true,
      clientX: 10,
      clientY: 10,
      target: backdropBtn,
    });
    expect(disabledBtn.dataset.touchPress).toBeUndefined();
    expect(backdropBtn.dataset.touchPress).toBeUndefined();

    cleanup();
  });

  it("clears hybrid touch hover suppression once a mouse or pen pointer moves again", () => {
    const { doc, win, rootEl, makeControl } = createFakeTouchDom();
    const cleanup = installTouchFeedback(doc as unknown as Document, win as unknown as Window);
    const button = makeControl();

    // Touch tap enables touch input modality (suppresses sticky hover on (hover: hover) laptops).
    doc.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 1,
      isPrimary: true,
      clientX: 40,
      clientY: 40,
      target: button,
    });
    doc.dispatch("pointerup", { pointerType: "touch", pointerId: 1 });
    expect(button.dataset.touchPress).toBeUndefined();
    expect(rootEl.dataset.inputModality).toBe("touch");

    // Mouse move restores normal hover on hybrid laptops.
    doc.dispatch("pointermove", { pointerType: "mouse", pointerId: 2, clientX: 60, clientY: 60 });
    expect(rootEl.dataset.inputModality).toBeUndefined();

    // Mouse pointerdown never sets data-touch-press.
    doc.dispatch("pointerdown", {
      pointerType: "mouse",
      pointerId: 2,
      isPrimary: true,
      clientX: 60,
      clientY: 60,
      target: button,
    });
    expect(button.dataset.touchPress).toBeUndefined();

    // Pen move also clears touch modality after another touch tap.
    doc.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 3,
      isPrimary: true,
      clientX: 40,
      clientY: 40,
      target: button,
    });
    expect(rootEl.dataset.inputModality).toBe("touch");
    doc.dispatch("pointermove", { pointerType: "pen", pointerId: 4, clientX: 45, clientY: 45 });
    expect(rootEl.dataset.inputModality).toBeUndefined();

    cleanup();
  });
});

describe("touch command palette focus behavior", () => {
  it("skips search input autofocus on coarse-pointer or touch-modality devices and preserves autofocus on desktop", () => {
    // Coarse pointer (phone/tablet) -> do not autofocus search input.
    globalThis.document = {
      documentElement: { dataset: {} },
    } as unknown as Document;
    globalThis.window = {
      matchMedia: (query: string) => ({ matches: query === "(pointer: coarse)" }),
    } as unknown as Window & typeof globalThis;
    expect(shouldAutofocusPaletteInput()).toBe(false);

    // Hybrid laptop in touch modality -> do not autofocus search input.
    globalThis.document = {
      documentElement: { dataset: { inputModality: "touch" } },
    } as unknown as Document;
    globalThis.window = {
      matchMedia: (query: string) => ({ matches: query === "(pointer: fine)" }),
    } as unknown as Window & typeof globalThis;
    expect(shouldAutofocusPaletteInput()).toBe(false);

    // Desktop keyboard / fine pointer -> immediate autofocus.
    globalThis.document = {
      documentElement: { dataset: {} },
    } as unknown as Document;
    globalThis.window = {
      matchMedia: (query: string) => ({ matches: query === "(pointer: fine)" }),
    } as unknown as Window & typeof globalThis;
    expect(shouldAutofocusPaletteInput()).toBe(true);
    expect(typeof SessionPalette).toBe("function");
  });

  it("resolveInitialFocusTarget focuses the dialog container on touch and the search input on desktop", () => {
    const searchInput = {
      id: "palette-input",
      hidden: false,
      tabIndex: 0,
      closest: () => null,
      getClientRects: () => [{}],
    } as unknown as HTMLElement;
    const dialogContainer = {
      id: "palette-dialog",
      tabIndex: -1,
      querySelectorAll: () => [searchInput],
    } as unknown as HTMLElement;

    expect(resolveInitialFocusTarget(dialogContainer, "container")).toBe(dialogContainer);
    expect(resolveInitialFocusTarget(dialogContainer, "first")).toBe(searchInput);
  });
});
