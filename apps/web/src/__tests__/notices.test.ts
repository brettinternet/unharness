import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EdgeNoticeToast } from "../components/EdgeNoticeToast";
import { NoticeManager } from "../lib/notices";

interface FakeTimer {
  id: number;
  runAt: number;
  fn: () => void;
  cleared: boolean;
}

function createFakeClock(startMs = 1_000) {
  let nowMs = startMs;
  let nextTimerId = 1;
  const timers: FakeTimer[] = [];

  const setTimeoutFn = (fn: () => void, ms: number) => {
    const entry: FakeTimer = {
      id: nextTimerId++,
      runAt: nowMs + Math.max(0, ms),
      fn,
      cleared: false,
    };
    timers.push(entry);
    return entry.id as unknown as ReturnType<typeof globalThis.setTimeout>;
  };

  const clearTimeoutFn = (handle: ReturnType<typeof globalThis.setTimeout>) => {
    const id = handle as unknown as number;
    const found = timers.find((t) => t.id === id);
    if (found) found.cleared = true;
  };

  const advance = (deltaMs: number) => {
    const target = nowMs + deltaMs;
    while (true) {
      const next = timers
        .filter((t) => !t.cleared && t.runAt <= target)
        .sort((a, b) => a.runAt - b.runAt)[0];
      if (!next) break;
      next.cleared = true;
      nowMs = next.runAt;
      next.fn();
    }
    nowMs = target;
  };

  return {
    now: () => nowMs,
    setTimeoutFn,
    clearTimeoutFn,
    advance,
  };
}

describe("NoticeManager hold-on-hover/focus timers and Undo eviction protection", () => {
  test("pauses dismiss countdown on hover and focus, resuming only when both clear", () => {
    const clock = createFakeClock();
    const manager = new NoticeManager({
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });

    const id = manager.push({
      id: "clear:b1:main",
      message: "Screen cleared",
      durationMs: 5_000,
      action: { label: "Undo", onAction: () => {} },
    });
    expect(id).toBe("clear:b1:main");
    if (!id) throw new Error("expected notice id");

    // Advance 2s, then hover to pause with 3s remaining.
    clock.advance(2_000);
    manager.setHovered(id, true);
    expect(manager.getSnapshot()[0]?.paused).toBe(true);
    expect(manager.getSnapshot()[0]?.remainingMs).toBe(3_000);

    // Advance 10s while hovered: notice must stay visible.
    clock.advance(10_000);
    expect(manager.getSnapshot()).toHaveLength(1);

    // Also focus keyboard on Undo, then move pointer away: focus keeps timer paused.
    manager.setFocused(id, true);
    manager.setHovered(id, false);
    expect(manager.getSnapshot()[0]?.paused).toBe(true);
    clock.advance(10_000);
    expect(manager.getSnapshot()).toHaveLength(1);

    // Blur resumes with exact 3s remaining.
    manager.setFocused(id, false);
    expect(manager.getSnapshot()[0]?.paused).toBe(false);
    clock.advance(2_999);
    expect(manager.getSnapshot()).toHaveLength(1);
    clock.advance(1);
    expect(manager.getSnapshot()).toHaveLength(0);
  });

  test("preserves labeled Undo notices under burst routine updates", () => {
    const clock = createFakeClock();
    const manager = new NoticeManager({
      maxVisible: 2,
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
    });

    let undone = 0;
    manager.push({
      id: "undo-clear",
      message: "Screen cleared",
      action: {
        label: "Undo",
        onAction: () => {
          undone += 1;
        },
      },
    });

    // Burst of 5 routine notices must evict only older routine notices, never Undo.
    for (let i = 1; i <= 5; i += 1) {
      manager.push({ id: `del-${i}`, message: `Message removed ${i}` });
    }

    const ids = manager.getSnapshot().map((n) => n.id);
    expect(ids).toEqual(["undo-clear", "del-5"]);
    expect(manager.getSnapshot()[0]?.protected).toBe(true);

    // Even when every visible slot holds a protected Undo notice, routine notices do not evict them.
    manager.push({
      id: "undo-second",
      message: "Second undoable action",
      action: { label: "Undo", onAction: () => {} },
    });
    expect(manager.getSnapshot().map((n) => n.id)).toEqual(["undo-clear", "undo-second"]);

    const dropped = manager.push({ id: "routine-burst", message: "Message removed from thread" });
    expect(dropped).toBeNull();
    expect(manager.getSnapshot().map((n) => n.id)).toEqual(["undo-clear", "undo-second"]);

    // Triggering Undo invokes callback and removes the notice immediately.
    expect(manager.triggerAction("undo-clear")).toBe(true);
    expect(undone).toBe(1);
    expect(manager.getSnapshot().map((n) => n.id)).toEqual(["undo-second"]);
  });

  test("EdgeNoticeToast renders accessible Undo and message-removal notices", () => {
    const html = renderToStaticMarkup(
      createElement(EdgeNoticeToast, {
        notices: [
          {
            id: "clear:b1:main",
            message: "Screen cleared",
            action: { label: "Undo", onAction: () => {} },
            protected: true,
            durationMs: 6500,
            remainingMs: 4200,
            paused: true,
          },
          {
            id: "delete:msg_1",
            message: "Message removed from thread",
            protected: false,
            durationMs: 4000,
            remainingMs: 4000,
            paused: false,
          },
        ],
        onHoverChange: () => {},
        onFocusChange: () => {},
        onTriggerAction: () => {},
        onDismiss: () => {},
      }),
    );

    expect(html).toContain('data-region="edge-notices"');
    expect(html).toContain('role="status"');
    expect(html).toContain("Screen cleared");
    expect(html).toContain('data-testid="edge-notice-action"');
    expect(html).toContain(">Undo<");
    expect(html).toContain('data-paused="true"');
    expect(html).toContain('data-protected="true"');
    expect(html).toContain("Message removed from thread");
  });
});
