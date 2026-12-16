import { afterEach, describe, expect, it } from "bun:test";
import type { TouchEvent as ReactTouchEvent } from "react";
import {
  attachStandaloneEdgeSwipeGuard,
  createInteractiveDragHandlers,
  getEdgeSwipeGuardPx,
} from "../lib/gestures";
import {
  attachNonPassiveTouchMoveGuard,
  attachScrollableSheetDragGuard,
  createIsolatedSheetDragHandlers,
} from "../lib/sheet-touch";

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

afterEach(() => {
  if (originalWindow === undefined) {
    // @ts-expect-error test cleanup
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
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
});
