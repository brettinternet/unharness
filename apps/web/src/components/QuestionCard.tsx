import type { QuestionOption, QuestionRequest } from "@unharness/protocol";
import { memo, useCallback, useMemo, useState } from "react";
import { summarizeMarkdownPrompt } from "../lib/markdown";
import { useAnimatedPresence } from "../lib/motion";
import type { QuestionRow } from "../lib/timeline";
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, MinimizeIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";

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
  /** Set when the card fills its own dialog or sheet, which then supplies the frame. */
  onClose?: () => void;
}

type QuestionOptionTone = "primary" | "secondary" | "quiet";

const DENY_LABEL_RE = /^(deny|no|cancel|reject|block|decline|abort)\b/i;
const ALLOW_LABEL_RE = /^(allow|approve|yes|confirm|continue|proceed|accept)\b/i;
const NARROW_ALLOW_RE =
  /^(allow once|approve once|approve|yes|allow|confirm|continue|proceed|accept)$/i;

/**
 * Classifies quick-reply options for calm button hierarchy: only emphasizes the narrowest
 * allow option when the choice set is a clear approval/denial prompt, leaving open choices neutral.
 */
export function classifyQuestionOptionTones(
  options: readonly QuestionOption[],
): ReadonlyMap<string, QuestionOptionTone> {
  const tones = new Map<string, QuestionOptionTone>();
  const hasDeny = options.some((opt) => DENY_LABEL_RE.test(opt.label.trim()));
  const allowOptions = options.filter((opt) => ALLOW_LABEL_RE.test(opt.label.trim()));

  if (!hasDeny || allowOptions.length === 0) {
    for (const opt of options) tones.set(opt.id, "secondary");
    return tones;
  }

  const primaryAllow =
    allowOptions.find((opt) => NARROW_ALLOW_RE.test(opt.label.trim())) ?? allowOptions[0];

  for (const opt of options) {
    const label = opt.label.trim();
    if (primaryAllow && opt.id === primaryAllow.id) {
      tones.set(opt.id, "primary");
    } else if (DENY_LABEL_RE.test(label)) {
      tones.set(opt.id, "quiet");
    } else {
      tones.set(opt.id, "secondary");
    }
  }
  return tones;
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
  onClose,
}: QuestionCardProps) {
  const [submittingOptionId, setSubmittingOptionId] = useState<string | null>(null);
  const optionTones = useMemo(
    () => classifyQuestionOptionTones(question.options),
    [question.options],
  );

  const handleSelectOption = useCallback(
    (option: QuestionOption) => {
      if (!canSend || submittingOptionId !== null) return;
      setSubmittingOptionId(option.id);
      void import("../lib/outbox")
        .then(
          ({ sendOrQueueMessage }) =>
            sendOrQueueMessage({
              backendId,
              origin,
              sessionId: question.session_id,
              text: option.label,
              replyTo: question.question_id,
              optionId: option.id,
              onUnauthorized,
            }).promise,
        )
        .finally(() => {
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
      className={`flex min-w-0 flex-col gap-3 bg-[var(--surface-canvas)] text-[var(--text-primary)] focus:outline-2 focus:outline-offset-2 focus:outline-[var(--accent)] ${
        onClose ? "" : "rounded-2xl border border-[var(--attention-border)] p-3.5"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {sessionTitle ? (
            <div
              data-testid="question-session-title"
              className="mb-1 text-xs font-medium text-[var(--text-muted)]"
            >
              {sessionTitle}
            </div>
          ) : null}
          <MarkdownContent
            text={question.prompt}
            compact
            className="min-w-0 text-sm leading-[var(--leading-ui)] text-[var(--text-primary)] [&_em]:text-xs [&_em]:text-[var(--text-muted)]"
          />
        </div>
        {onClose ? (
          <button
            type="button"
            aria-label="Minimize question"
            onClick={onClose}
            className="touch-target state-transition -my-2.5 -mr-2 flex shrink-0 items-center justify-center rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
          >
            <CloseIcon className="md:hidden" />
            <MinimizeIcon className="hidden md:block" />
          </button>
        ) : null}
      </div>

      {question.options.length > 0 ||
      (question.allow_text && !isBoundToComposer && onBindToComposer) ? (
        <div className="flex flex-wrap items-center gap-2">
          {question.options.map((option) => {
            const tone = optionTones.get(option.id) ?? "secondary";
            const toneClass =
              tone === "primary"
                ? "bg-[var(--attention)] font-semibold text-white hover:opacity-90"
                : tone === "quiet"
                  ? "border border-[var(--border-strong)] bg-[var(--surface-canvas)] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                  : "border border-[var(--border-strong)] bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]";
            return (
              <button
                key={option.id}
                type="button"
                disabled={!canSend || submittingOptionId !== null}
                data-testid="question-option"
                data-option-id={option.id}
                data-option-tone={tone}
                onClick={() => handleSelectOption(option)}
                className={`touch-target state-transition rounded-xl px-3.5 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${toneClass}`}
              >
                {option.label}
              </button>
            );
          })}
          {question.allow_text && !isBoundToComposer && onBindToComposer ? (
            <button
              type="button"
              data-testid="question-reply-in-composer"
              onClick={() => {
                onBindToComposer(question);
                onClose?.();
              }}
              className="touch-target state-transition rounded-xl border border-[var(--border-subtle)] bg-transparent px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              Reply
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
});

export interface CollapsedQuestionRowProps {
  row: QuestionRow;
  defaultExpanded?: boolean;
}

export const CollapsedQuestionRow = memo(function CollapsedQuestionRow({
  row,
  defaultExpanded = false,
}: CollapsedQuestionRowProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const status = row.resolution?.status ?? "answered";
  const statusLabel =
    status === "answered" ? "Answered" : status === "expired" ? "Expired" : "Withdrawn";
  const expandable = row.question.prompt.trim().length > 0 || row.question.options.length > 0;
  const isExpanded = expandable && expanded;
  const detailPresence = useAnimatedPresence(isExpanded);
  const summaryText = useMemo(
    () => summarizeMarkdownPrompt(row.question.prompt),
    [row.question.prompt],
  );

  return (
    <div
      data-row-kind="question"
      data-row-key={row.key}
      data-question-id={row.question.question_id}
      data-question-status={status}
      data-seq-end={row.endSeq}
      className="thread-row flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-xs text-[var(--text-secondary)]"
    >
      <button
        type="button"
        disabled={!expandable}
        aria-expanded={expandable ? isExpanded : undefined}
        onClick={() => {
          if (expandable) setExpanded((prev) => !prev);
        }}
        className="touch-target state-transition flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--surface-subtle)] disabled:pointer-events-none"
      >
        <span className="flex min-w-0 items-center gap-2">
          {expandable ? (
            <span aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">
              {isExpanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
            </span>
          ) : null}
          <span className="truncate font-medium text-[var(--text-primary)]">{summaryText}</span>
        </span>
        <span
          data-testid="question-collapsed-status"
          className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-medium text-[var(--text-secondary)]"
        >
          {statusLabel}
        </span>
      </button>

      {detailPresence.mounted ? (
        <div
          className="collapse-grid"
          data-state={isExpanded && detailPresence.visible ? "open" : "closed"}
        >
          <div className="collapse-grid-inner">
            <div
              data-testid="question-expanded-detail"
              className="flex flex-col gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2.5 text-xs text-[var(--text-secondary)]"
            >
              {row.question.prompt.trim().length > 0 ? (
                <div data-testid="question-expanded-prompt">
                  <MarkdownContent
                    text={row.question.prompt}
                    compact
                    className="min-w-0 text-sm leading-[var(--leading-ui)] text-[var(--text-primary)] [&_em]:text-xs [&_em]:text-[var(--text-muted)]"
                  />
                </div>
              ) : null}

              {row.question.options.length > 0 ? (
                <div
                  data-testid="question-expanded-options"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {row.question.options.map((option) => (
                    <span
                      key={option.id}
                      data-testid="question-expanded-option"
                      data-option-id={option.id}
                      className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)]"
                    >
                      {option.label}
                    </span>
                  ))}
                </div>
              ) : null}

              <div
                data-testid="question-resolution-meta"
                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-muted)]"
              >
                <span
                  data-testid="question-resolution-status"
                  className="font-medium text-[var(--text-secondary)]"
                >
                  {statusLabel}
                </span>
                {row.resolution?.resolvedBy ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span data-testid="question-resolved-by">by {row.resolution.resolvedBy}</span>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});
