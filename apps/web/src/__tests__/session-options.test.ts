import { describe, expect, test } from "bun:test";
import type { SessionOption } from "@unharness/protocol";
import {
  applyOptimisticOptionValue,
  filterOptionSearchEntries,
  formatOptionsButtonSummary,
  groupSessionOptions,
  summarizeOptionsDiff,
} from "../lib/session-options";
import {
  createEmptyThreadState,
  type ReducibleBackendState,
  reduceBackendEvent,
} from "../state/reducer";

const SAMPLE_OPTIONS: SessionOption[] = [
  {
    id: "model",
    label: "Model",
    type: "select",
    category: "model",
    value: "sonnet",
    choices: [
      { value: "sonnet", label: "Sonnet 4" },
      { value: "opus", label: "Opus 4" },
    ],
    mutable_during_run: true,
  },
  {
    id: "effort",
    label: "Effort",
    type: "select",
    category: "effort",
    value: "medium",
    choices: [
      { value: "low", label: "Low" },
      { value: "medium", label: "Medium" },
      { value: "high", label: "High" },
    ],
    mutable_during_run: true,
  },
  {
    id: "mode",
    label: "Mode",
    type: "select",
    category: "mode",
    value: "code",
    choices: [
      { value: "code", label: "Code" },
      { value: "plan", label: "Plan" },
    ],
    mutable_during_run: false,
  },
  {
    id: "fast",
    label: "Fast mode",
    type: "boolean",
    category: "speed",
    value: false,
    mutable_during_run: true,
  },
];

describe("session options formatting, grouping, optimistic updates, and Cmd+K search (UNH-78)", () => {
  test("formatOptionsButtonSummary shows model, effort, and active speed toggle", () => {
    expect(formatOptionsButtonSummary([])).toBe("");
    expect(formatOptionsButtonSummary(SAMPLE_OPTIONS)).toBe("Sonnet 4 · Medium");
    const withFast = applyOptimisticOptionValue(SAMPLE_OPTIONS, "fast", true);
    expect(formatOptionsButtonSummary(withFast)).toBe("Sonnet 4 · Medium · Fast mode");
  });

  test("groupSessionOptions preserves backend category first-appearance order", () => {
    const groups = groupSessionOptions(SAMPLE_OPTIONS);
    expect(groups.map((g) => g.category)).toEqual(["model", "effort", "mode", "speed"]);
    expect(groups[0]?.options.map((o) => o.id)).toEqual(["model"]);
    expect(groups[3]?.options.map((o) => o.id)).toEqual(["fast"]);
  });

  test("applyOptimisticOptionValue updates target immutably and summarizeOptionsDiff reports changes", () => {
    const next = applyOptimisticOptionValue(SAMPLE_OPTIONS, "model", "opus");
    expect(SAMPLE_OPTIONS[0]?.value).toBe("sonnet");
    expect(next[0]?.value).toBe("opus");
    expect(summarizeOptionsDiff(SAMPLE_OPTIONS, next)).toBe("Model → Opus 4");
    expect(summarizeOptionsDiff(SAMPLE_OPTIONS, SAMPLE_OPTIONS)).toBeNull();
  });

  test("filterOptionSearchEntries matches option labels and values and locks non-mutable options mid-run", () => {
    expect(filterOptionSearchEntries(SAMPLE_OPTIONS, "", false, true)).toEqual([]);

    const opusMatches = filterOptionSearchEntries(SAMPLE_OPTIONS, "opus", false, true);
    expect(opusMatches.length).toBe(1);
    expect(opusMatches[0]?.optionId).toBe("model");
    expect(opusMatches[0]?.value).toBe("opus");

    const modeDuringRun = filterOptionSearchEntries(SAMPLE_OPTIONS, "plan", true, true);
    expect(modeDuringRun.length).toBe(1);
    expect(modeDuringRun[0]?.disabled).toBe(true);

    const fastDuringRun = filterOptionSearchEntries(SAMPLE_OPTIONS, "fast", true, true);
    expect(fastDuringRun.length).toBe(1);
    expect(fastDuringRun[0]?.disabled).toBe(false);
    expect(fastDuringRun[0]?.value).toBe(true);
  });

  test("reducer populates options from session.snapshot and replaces in place on session.options.updated", () => {
    let state: ReducibleBackendState = {
      activeSessionId: "main",
      sessions: {},
      threads: { main: createEmptyThreadState("main") },
      pendingApprovals: {},
      openQuestions: {},
      dockItems: [],
    };

    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "session.snapshot",
        data: {
          epoch: "ep_1",
          last_seq: 0,
          session: {
            id: "main",
            title: "Main",
            status: "idle",
            unread_count: 0,
            pending_approvals: 0,
            open_questions: 0,
            updated_at: "2026-12-17T22:00:00.000Z",
            epoch: "ep_1",
            last_seq: 0,
            read_seq: 0,
          },
          events: [],
          pending_approvals: [],
          open_questions: [],
          active_runs: [],
          options: SAMPLE_OPTIONS,
        },
      },
    });

    expect(state.threads.main?.options?.length).toBe(4);
    expect(state.threads.main?.events.length).toBe(0);

    const fallbackOptions = applyOptimisticOptionValue(SAMPLE_OPTIONS, "model", "opus");
    state = reduceBackendEvent(state, {
      stream: "session",
      sessionId: "main",
      event: {
        known: true,
        durable: false,
        event: "session.options.updated",
        data: {
          options: fallbackOptions,
          changed_by: "backend",
          reason: "Model fell back to Opus 4",
        },
      },
    });

    expect(state.threads.main?.options?.[0]?.value).toBe("opus");
    expect(state.threads.main?.events.length).toBe(0);
    expect(state.threads.main?.lastOptionsUpdate?.changedBy).toBe("backend");
    expect(state.threads.main?.lastOptionsUpdate?.summary).toBe("Model fell back to Opus 4");
  });
});
