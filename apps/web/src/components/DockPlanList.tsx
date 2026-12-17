import type { PlanEntryStatus, SessionPlan } from "@unharness/protocol";
import { formatPlanEntryStatus, type PlanSummary } from "../lib/plan-helpers";

export interface DockPlanListProps {
  plan: SessionPlan;
  summary: PlanSummary;
}

function PlanStatusMark({ status }: { status: PlanEntryStatus }) {
  switch (status) {
    case "completed":
      return (
        <svg
          aria-hidden="true"
          focusable="false"
          width={14}
          height={14}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="mt-0.5 shrink-0 text-[var(--text-muted)]"
        >
          <path d="M3.5 8.5L6.5 11.5L12.5 4.5" />
        </svg>
      );
    case "in_progress":
      return (
        <svg
          aria-hidden="true"
          focusable="false"
          width={14}
          height={14}
          viewBox="0 0 16 16"
          fill="none"
          className="mt-0.5 shrink-0 text-[var(--accent)]"
        >
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth={1.5} />
          <circle cx="8" cy="8" r="2.75" fill="currentColor" />
        </svg>
      );
    case "pending":
      return (
        <svg
          aria-hidden="true"
          focusable="false"
          width={14}
          height={14}
          viewBox="0 0 16 16"
          fill="none"
          className="mt-0.5 shrink-0 text-[var(--text-muted)]"
        >
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth={1.5} />
        </svg>
      );
    case "canceled":
      return (
        <svg
          aria-hidden="true"
          focusable="false"
          width={14}
          height={14}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
          className="mt-0.5 shrink-0 text-[var(--text-muted)]"
        >
          <path d="M4.5 8h7" />
        </svg>
      );
  }
}

/**
 * Labeled plan step list rendered in place on desktop or inside the mobile bottom sheet.
 * Lazily loaded so it stays out of the initial JS bundle.
 */
export default function DockPlanList({ plan, summary }: DockPlanListProps) {
  return (
    <ol
      aria-label={summary.listLabel}
      data-testid="dock-plan-list"
      className="flex flex-col gap-1.5"
    >
      {plan.entries.map((entry, idx) => {
        const key = entry.id ?? `${idx}:${entry.content}`;
        const statusText = formatPlanEntryStatus(entry.status);
        const textClass =
          entry.status === "in_progress"
            ? "font-medium text-[var(--text-primary)]"
            : entry.status === "canceled"
              ? "line-through text-[var(--text-muted)]"
              : entry.status === "completed"
                ? "text-[var(--text-muted)]"
                : "text-[var(--text-secondary)]";
        return (
          <li
            key={key}
            data-testid="dock-plan-entry"
            data-plan-status={entry.status}
            className="flex items-start gap-2 text-sm leading-snug"
          >
            <PlanStatusMark status={entry.status} />
            <span className="sr-only">{statusText}: </span>
            <span className={`min-w-0 flex-1 break-words ${textClass}`}>{entry.content}</span>
            {entry.priority === "high" ? (
              <span className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                High
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
