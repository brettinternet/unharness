import { afterEach, describe, expect, it } from "bun:test";
import type { TouchEvent as ReactTouchEvent } from "react";
import { createInteractiveDragHandlers, getEdgeSwipeGuardPx } from "../lib/gestures";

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
});
