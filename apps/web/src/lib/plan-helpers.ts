import type { PlanEntry, PlanEntryStatus, SessionPlan } from "@unharness/protocol";

export interface PlanSummary {
  completed: number;
  total: number;
  currentEntry: PlanEntry | null;
  isCompleted: boolean;
  progressLabel: string;
  listLabel: string;
}

/**
 * True when a non-empty plan has no remaining pending/in-progress entries and at least one
 * completed entry. Used to trigger a single polite announcement on completion.
 */
export function isPlanCompleted(plan: SessionPlan | null): boolean {
  if (!plan || plan.entries.length === 0) return false;
  let hasCompleted = false;
  for (const entry of plan.entries) {
    if (entry.status === "completed") {
      hasCompleted = true;
    } else if (entry.status !== "canceled") {
      return false;
    }
  }
  return hasCompleted;
}

export function summarizePlan(plan: SessionPlan): PlanSummary {
  let completed = 0;
  let nonCanceled = 0;
  let inProgressEntry: PlanEntry | null = null;
  let firstPendingEntry: PlanEntry | null = null;

  for (const entry of plan.entries) {
    if (entry.status !== "canceled") {
      nonCanceled += 1;
    }
    if (entry.status === "completed") {
      completed += 1;
    } else if (entry.status === "in_progress" && inProgressEntry === null) {
      inProgressEntry = entry;
    } else if (entry.status === "pending" && firstPendingEntry === null) {
      firstPendingEntry = entry;
    }
  }

  const total = nonCanceled > 0 ? nonCanceled : plan.entries.length;
  const currentEntry = inProgressEntry ?? firstPendingEntry;
  const isCompleted = isPlanCompleted(plan);

  return {
    completed,
    total,
    currentEntry,
    isCompleted,
    progressLabel: `Plan · ${completed} of ${total}`,
    listLabel: plan.title ? `Plan: ${plan.title}` : "Agent plan",
  };
}

export function formatPlanEntryStatus(status: PlanEntryStatus): string {
  switch (status) {
    case "completed":
      return "Completed";
    case "in_progress":
      return "In progress";
    case "pending":
      return "Pending";
    case "canceled":
      return "Canceled";
  }
}
