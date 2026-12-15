import type { QuestionOption, QuestionRequest } from "@unharness/protocol";
import { memo, useCallback, useState } from "react";
import { sendOrQueueMessage } from "../lib/outbox";
import type { QuestionRow } from "../lib/timeline";

export interface QuestionCardProps {
  backendId: string;
  origin: string;
  question: QuestionRequest;
  canSend: boolean;
  sessionTitle?: string;
  surface: "dock" | "thread";
  isBoundToComposer?: boolean;
  onBindToComposer?: (question: QuestionRequest) => void;
  onUnauthorized?: () => void;
}

export const QuestionCard = memo(function QuestionCard({
  backendId,
  origin,
  question,
  canSend,
  sessionTitle,
  surface,
  isBoundToComposer = false,
  onBindToComposer,
  onUnauthorized,
}: QuestionCardProps) {
  const [submittingOptionId, setSubmittingOptionId] = useState<string | null>(null);

  const handleSelectOption = useCallback(
    (option: QuestionOption) => {
      if (!canSend || submittingOptionId !== null) return;
      setSubmittingOptionId(option.id);
      const { promise } = sendOrQueueMessage({
        backendId,
        origin,
        sessionId: question.session_id,
        text: option.label,
        replyTo: question.question_id,
        optionId: option.id,
        onUnauthorized,
      });
      void promise.finally(() => {
        setSubmittingOptionId(null);
      });
    },
    [
      backendId,
      canSend,
      onUnauthorized,
      origin,
      question.question_id,
      question.session_id,
      submittingOptionId,
    ],
  );

  return (
    <article
      data-testid="question-card"
      data-question-id={question.question_id}
      data-question-surface={surface}
      className="flex flex-col gap-2 rounded-2xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2.5 text-[var(--text-primary)]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {sessionTitle ? (
            <div
              data-testid="question-session-title"
              className="mb-0.5 text-[var(--text-xs)] font-medium text-[var(--attention-fg)] opacity-80"
            >
              {sessionTitle}
            </div>
          ) : null}
          <p className="break-words text-[var(--text-sm)] font-medium leading-[var(--leading-ui)] text-[var(--attention-fg)]">
            {question.prompt}
          </p>
        </div>
        {question.allow_text && !isBoundToComposer && onBindToComposer ? (
          <button
            type="button"
            data-testid="question-reply-in-composer"
            onClick={() => onBindToComposer(question)}
            className="touch-target state-transition shrink-0 rounded-xl border border-[var(--attention-border)] bg-[var(--surface-canvas)] px-2.5 text-[var(--text-xs)] font-medium text-[var(--attention-fg)] hover:opacity-90"
          >
            Reply
          </button>
        ) : null}
      </div>

      {question.options.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {question.options.map((option) => (
            <button
              key={option.id}
              type="button"
              disabled={!canSend || submittingOptionId !== null}
              data-testid="question-option"
              data-option-id={option.id}
              onClick={() => handleSelectOption(option)}
              className="touch-target state-transition rounded-xl border border-[var(--attention-border)] bg-[var(--surface-canvas)] px-3 text-[var(--text-sm)] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-elevated)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </article>
  );
});

export const CollapsedQuestionRow = memo(function CollapsedQuestionRow({
  row,
}: {
  row: QuestionRow;
}) {
  const status = row.resolution?.status ?? "answered";
  const statusLabel =
    status === "answered" ? "Answered" : status === "expired" ? "Expired" : "Withdrawn";

  return (
    <div
      data-row-kind="question"
      data-row-key={row.key}
      data-question-id={row.question.question_id}
      data-question-status={status}
      data-seq-end={row.endSeq}
      className="thread-row flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-2 text-[var(--text-xs)] text-[var(--text-secondary)]"
    >
      <span className="truncate font-medium text-[var(--text-primary)]">{row.question.prompt}</span>
      <span
        data-testid="question-collapsed-status"
        className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-medium text-[var(--text-secondary)]"
      >
        {statusLabel}
      </span>
    </div>
  );
});
