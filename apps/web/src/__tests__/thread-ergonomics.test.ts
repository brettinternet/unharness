import { describe, expect, it } from "bun:test";
import type { DurableEventEnvelope } from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProviderWaitLine, SessionErrorNotice } from "../components/ThreadTailRows";
import { markdownToCleanHtml, markdownToPlainText } from "../lib/markdown";
import {
  copyCleanMessageToClipboard,
  formatDayDividerLabel,
  formatElapsedSeconds,
  formatFullTimestamp,
  formatMarkdownBlockquote,
  formatSessionErrorLabel,
  formatWaitHeadline,
  getLocalDayKey,
  getWaitingRunStartedAt,
  insertQuoteIntoDraft,
  resolveActiveProviderWait,
  shareMessageText,
} from "../lib/thread-ergonomics";
import { buildLiveTail, buildSettledTimeline } from "../lib/timeline";
import { applyDurableEventToThread, createEmptyThreadState } from "../state/reducer";

describe("day dividers and full timestamps", () => {
  it("labels Today, Yesterday, same-year dates, and prior-year dates in local calendar time", () => {
    const now = new Date(2026, 11, 16, 15, 30, 0); // Dec 16, 2026 3:30 PM local
    const todayTs = new Date(2026, 11, 16, 8, 0, 0).toISOString();
    const yesterdayTs = new Date(2026, 11, 15, 22, 15, 0).toISOString();
    const earlierSameYearTs = new Date(2026, 10, 4, 12, 0, 0).toISOString();
    const priorYearTs = new Date(2025, 11, 16, 12, 0, 0).toISOString();

    expect(formatDayDividerLabel(todayTs, now.getTime())).toBe("Today");
    expect(formatDayDividerLabel(yesterdayTs, now.getTime())).toBe("Yesterday");

    const sameYearLabel = formatDayDividerLabel(earlierSameYearTs, now.getTime());
    expect(sameYearLabel).toBeTruthy();
    expect(sameYearLabel).not.toBe("Today");
    expect(sameYearLabel).not.toBe("Yesterday");
    expect(sameYearLabel).not.toContain("2026");

    const priorYearLabel = formatDayDividerLabel(priorYearTs, now.getTime());
    expect(priorYearLabel).toBeTruthy();
    expect(priorYearLabel).toContain("2025");

    expect(getLocalDayKey(todayTs)).not.toBe(getLocalDayKey(yesterdayTs));
    expect(getLocalDayKey("not-a-date")).toBeNull();
    expect(formatFullTimestamp(todayTs)).toBeTruthy();
    expect(formatFullTimestamp(undefined)).toBeNull();
  });
});

describe("quote-reply formatting and composer insertion", () => {
  it("formats multi-line prose as a Markdown blockquote and appends cleanly to existing drafts", () => {
    expect(formatMarkdownBlockquote("  Line one\n\nLine two  ")).toBe(
      "> Line one\n>\n> Line two\n\n",
    );
    expect(formatMarkdownBlockquote("   ")).toBe("");

    expect(insertQuoteIntoDraft("", "Check calendar")).toBe("> Check calendar\n\n");
    expect(insertQuoteIntoDraft("Quick note:", "Check calendar")).toBe(
      "Quick note:\n\n> Check calendar\n\n",
    );
  });
});

describe("clean plain/rich-text copy and native Share", () => {
  it("converts Markdown to clean plain text and sanitized HTML without raw HTML or unsafe URLs", () => {
    const md = [
      "## Morning Summary",
      "",
      "Review **Q4 budget** and [calendar](https://example.com/cal) plus [bad](javascript:alert(1)).",
      "",
      "- Item one",
      "  - Nested child",
      "- [x] Shipped task",
      "- [ ] Open task",
      "",
      "> [!NOTE]",
      "> Verify **callout** body.",
      "",
      "| Metric | Value |",
      "| :--- | ---: |",
      "| Latency | 12ms |",
      "",
      "Inline math $E = mc^2$ and block math:",
      "",
      "$$",
      "a^2 + b^2 = c^2",
      "$$",
      "",
      "```mermaid",
      "graph TD; A-->B;",
      "```",
      "",
      "<script>alert('xss')</script><img src=x onerror=alert(1)>",
      "",
      "![tracker](https://attacker.example/pixel.png)",
    ].join("\n");

    const plain = markdownToPlainText(md);
    expect(plain).toContain("Morning Summary");
    expect(plain).toContain("Review Q4 budget and calendar plus bad.");
    expect(plain).toContain("• Item one");
    expect(plain).toContain("  • Nested child");
    expect(plain).toContain("[x] Shipped task");
    expect(plain).toContain("[ ] Open task");
    expect(plain).toContain("Note: Verify callout body.");
    expect(plain).toContain("Metric\tValue\nLatency\t12ms");
    expect(plain).toContain("Inline math E = mc^2 and block math:");
    expect(plain).toContain("a^2 + b^2 = c^2");
    expect(plain).toContain("graph TD; A-->B;");
    expect(plain).not.toContain("**");
    expect(plain).not.toContain("<script>");

    const html = markdownToCleanHtml(md);
    expect(html).toContain("<h2>Morning Summary</h2>");
    expect(html).toContain("<strong>Q4 budget</strong>");
    expect(html).toContain('<a href="https://example.com/cal">calendar</a>');
    expect(html).toContain("<ul><li>Item one<ul><li>Nested child</li></ul></li>");
    expect(html).toContain("<li>☑ Shipped task</li><li>☐ Open task</li>");
    expect(html).toContain(
      "<blockquote><p><strong>Note</strong></p><p>Verify <strong>callout</strong> body.</p></blockquote>",
    );
    expect(html).toContain('<th style="text-align:right">Value</th>');
    expect(html).toContain('<td style="text-align:right">12ms</td>');
    expect(html).toContain("<code>E = mc^2</code>");
    expect(html).toContain("<pre><code>a^2 + b^2 = c^2</code></pre>");
    expect(html).toContain("<pre><code>graph TD; A--&gt;B;</code></pre>");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("onerror");
  });

  it("writes text/plain and text/html via ClipboardItem when available and shares clean plain text", async () => {
    const written: unknown[] = [];
    const sharedPayloads: unknown[] = [];
    const origClipboard = navigator.clipboard;
    const origShare = navigator.share;
    const origClipboardItem = globalThis.ClipboardItem;

    class MockClipboardItem {
      readonly types: string[];
      readonly items: Record<string, Blob>;
      constructor(items: Record<string, Blob>) {
        this.items = items;
        this.types = Object.keys(items);
      }
    }

    Object.defineProperty(globalThis, "ClipboardItem", {
      value: MockClipboardItem,
      configurable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        write: async (items: unknown[]) => {
          written.push(...items);
        },
        writeText: async () => {},
      },
      configurable: true,
    });
    Object.defineProperty(navigator, "share", {
      value: async (data: ShareData) => {
        sharedPayloads.push(data);
      },
      configurable: true,
    });

    try {
      const ok = await copyCleanMessageToClipboard("Hello **world**");
      expect(ok).toBe(true);
      expect(written).toHaveLength(1);
      const item = written[0] as MockClipboardItem;
      expect(item.types).toEqual(["text/plain", "text/html"]);
      expect(await item.items["text/plain"]?.text()).toBe("Hello world");
      expect(await item.items["text/html"]?.text()).toBe("<p>Hello <strong>world</strong></p>");

      const shareResult = await shareMessageText("Hello **world**");
      expect(shareResult).toBe("shared");
      expect(sharedPayloads).toEqual([{ text: "Hello world" }]);
    } finally {
      Object.defineProperty(globalThis, "ClipboardItem", {
        value: origClipboardItem,
        configurable: true,
      });
      Object.defineProperty(navigator, "clipboard", {
        value: origClipboard,
        configurable: true,
      });
      Object.defineProperty(navigator, "share", {
        value: origShare,
        configurable: true,
      });
    }
  });
});

describe("TTFT waiting indicator state", () => {
  it("shows waiting indicator after run.started and clears once first activity step or token delta arrives", () => {
    const startedTs = "2026-12-16T10:00:00.000Z";
    let thread = createEmptyThreadState("main");
    const runStart: DurableEventEnvelope = {
      event: "run.started",
      data: { seq: 1, ts: startedTs, run_id: "run_1", trigger: "user" },
    };
    thread = applyDurableEventToThread(thread, runStart, "ep_1");

    const settledEmpty = buildSettledTimeline(thread.events);
    const liveEmpty = buildLiveTail(thread.drafts, thread.toolProgress, null);
    expect(
      getWaitingRunStartedAt({
        thread,
        sessionId: "main",
        settledResult: settledEmpty,
        liveTail: liveEmpty,
      }),
    ).toBe(startedTs);

    // Clears as soon as a live token delta arrives.
    const liveWithToken = buildLiveTail(
      {
        msg_1: {
          message_id: "msg_1",
          run_id: "run_1",
          parts: [{ type: "text", text: "Hi" }],
        },
      },
      {},
      null,
    );
    expect(
      getWaitingRunStartedAt({
        thread,
        sessionId: "main",
        settledResult: settledEmpty,
        liveTail: liveWithToken,
      }),
    ).toBeNull();

    // Clears as soon as an activity step (tool.started) arrives.
    const threadWithTool = applyDurableEventToThread(
      thread,
      {
        event: "tool.started",
        data: {
          seq: 2,
          ts: "2026-12-16T10:00:02.000Z",
          run_id: "run_1",
          tool_call_id: "tool_1",
          name: "calendar",
          label: "Calendar",
        },
      },
      "ep_1",
    );
    const settledWithTool = buildSettledTimeline(threadWithTool.events);
    expect(
      getWaitingRunStartedAt({
        thread: threadWithTool,
        sessionId: "main",
        settledResult: settledWithTool,
        liveTail: liveEmpty,
      }),
    ).toBeNull();

    expect(formatElapsedSeconds(0)).toBe("0s");
    expect(formatElapsedSeconds(42)).toBe("42s");
    expect(formatElapsedSeconds(60)).toBe("1m");
    expect(formatElapsedSeconds(125)).toBe("2m 5s");
  });

  it("formats and renders provider wait lines and actionable session errors as bounded plain text", () => {
    const nowMs = Date.parse("2026-12-16T10:00:00.000Z");
    const rateLimitWait = {
      kind: "rate_limit" as const,
      provider: "Acme Cloud",
      pool: "requests_per_minute",
      reason: "<script>alert(1)</script> https://evil.example.test/phish",
      reset_at: "2026-12-16T10:01:30.000Z",
      retry_now: true,
    };
    const rateHeadline = formatWaitHeadline(rateLimitWait, nowMs);
    expect(rateHeadline).toContain("Waiting for Acme Cloud limit");
    expect(rateHeadline).toContain("resets ");
    expect(rateHeadline).toContain("1m 30s");

    const backoffWait = {
      kind: "retry_backoff" as const,
      provider: "Acme Cloud",
      reason: "Transient 503; retrying automatically.",
      reset_at: "2026-12-16T10:00:12.000Z",
      attempt: 2,
      max_attempts: 3,
      retry_now: false,
    };
    const backoffHeadline = formatWaitHeadline(backoffWait, nowMs);
    expect(backoffHeadline).toContain("Retrying Acme Cloud (2/3)");
    expect(backoffHeadline).toContain("12s");

    // Provider wait suppresses TTFT waiting indicator and resolves via activeRuns
    const threadWithWait = {
      ...createEmptyThreadState("main"),
      activeRuns: {
        run_w1: {
          run_id: "run_w1",
          trigger: "user" as const,
          started_at: "2026-12-16T10:00:00.000Z",
          wait: rateLimitWait,
        },
      },
    };
    expect(resolveActiveProviderWait(threadWithWait, undefined)).toEqual({
      runId: "run_w1",
      wait: rateLimitWait,
    });
    expect(
      getWaitingRunStartedAt({
        thread: threadWithWait,
        sessionId: "main",
        settledResult: buildSettledTimeline([]),
        liveTail: buildLiveTail({}, {}, null),
      }),
    ).toBeNull();

    // ProviderWaitLine escapes HTML, never linkifies URLs, and exposes Retry now + Stop when supported
    const waitHtml = renderToStaticMarkup(
      createElement(ProviderWaitLine, {
        wait: rateLimitWait,
        canRetry: true,
        canStop: true,
        onRetry: () => {},
        onStop: () => {},
      }),
    );
    expect(waitHtml).toContain('data-testid="provider-wait-line"');
    expect(waitHtml).toContain('data-wait-kind="rate_limit"');
    expect(waitHtml).toContain('data-testid="wait-retry-button"');
    expect(waitHtml).toContain('data-testid="wait-stop-button"');
    expect(waitHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(waitHtml).not.toContain("<script>");
    expect(waitHtml).not.toContain("<a ");

    // Actionable SessionErrorNotice renders bounded plain text with zero raw HTML or links
    expect(formatSessionErrorLabel("auth_required")).toBe("Sign-in required");
    expect(formatSessionErrorLabel("agent_crashed")).toBe("Agent stopped");
    const errorHtml = renderToStaticMarkup(
      createElement(SessionErrorNotice, {
        error: {
          kind: "auth_required",
          message: "<b>Signed out</b> on host.",
          hint: "Visit https://example.test/auth or run `agent login`.",
          recoverable: true,
          updated_at: "2026-12-16T10:00:00.000Z",
        },
      }),
    );
    expect(errorHtml).toContain('data-testid="session-error-notice"');
    expect(errorHtml).toContain('data-error-kind="auth_required"');
    expect(errorHtml).toContain("Sign-in required");
    expect(errorHtml).toContain("&lt;b&gt;Signed out&lt;/b&gt;");
    expect(errorHtml).not.toContain("<b>");
    expect(errorHtml).not.toContain("<a ");
  });
});
