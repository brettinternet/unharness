import type { QuestionOption, QuestionRequest } from "@unharness/protocol";
import { memo, useCallback, useMemo, useState } from "react";
import { UspApiError } from "../lib/api";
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
  canDismiss?: boolean;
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
const LEGACY_TRAILING_NOTE_RE = /^Destructive-command checks remain enabled\.?$/i;
const LEGACY_RULE_ID_RE = /^\[([a-z0-9._-]+:[a-z0-9._-]+)\]$/i;

function markdownFenceFor(content: string): string {
  let maxRun = 0;
  for (const match of content.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

/**
 * Pure display upgrade for legacy/plain-text command prompts (without existing fences):
 * turns a `Command:` section (including multiline scripts with blank lines) into a fenced `sh`
 * code block and formats standalone `[rule:id]` lines as inline code so already-persisted
 * history rows render cleanly alongside newly formatted prompts.
 */
export function formatQuestionPromptForDisplay(prompt: string): string {
  if (/^\s*(```|~~~)/m.test(prompt)) return prompt;
  const lines = prompt.split("\n");
  const cmdLineIndex = lines.findIndex((line) => /^Command:\s*/.test(line));
  if (cmdLineIndex === -1) return prompt;

  const before = lines
    .slice(0, cmdLineIndex)
    .map((line) => {
      const ruleMatch = LEGACY_RULE_ID_RE.exec(line.trim());
      return ruleMatch?.[1] ? `\`${ruleMatch[1]}\`` : line;
    })
    .join("\n")
    .trim();

  const cmdLine = lines[cmdLineIndex] ?? "";
  const inlineCommand = cmdLine.replace(/^Command:\s*/, "");

  let cmdEndIndex = lines.length;
  const trailingNotes: string[] = [];
  while (cmdEndIndex > cmdLineIndex + 1) {
    const tailLine = (lines[cmdEndIndex - 1] ?? "").trim();
    if (tailLine === "") {
      cmdEndIndex -= 1;
      continue;
    }
    if (LEGACY_TRAILING_NOTE_RE.test(tailLine)) {
      trailingNotes.unshift(`*${tailLine}*`);
      cmdEndIndex -= 1;
      continue;
    }
    break;
  }

  const commandParts: string[] = [];
  if (inlineCommand.trim().length > 0) commandParts.push(inlineCommand);
  if (cmdEndIndex > cmdLineIndex + 1) {
    commandParts.push(...lines.slice(cmdLineIndex + 1, cmdEndIndex));
  }
  const commandText = commandParts.join("\n").trim();
  if (!commandText) return prompt;

  const sections: string[] = [];
  if (before) sections.push(before);
  const fence = markdownFenceFor(commandText);
  sections.push(`${fence}sh\n${commandText}\n${fence}`);
  if (trailingNotes.length > 0) sections.push(trailingNotes.join("\n"));
  return sections.join("\n\n");
}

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
  canDismiss = false,
  sessionTitle,
  surface,
  isBoundToComposer = false,
  onBindToComposer,
  onUnauthorized,
  onClose,
}: QuestionCardProps) {
  const [submittingOptionId, setSubmittingOptionId] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const busy = submittingOptionId !== null || dismissing;
  const optionTones = useMemo(
    () => classifyQuestionOptionTones(question.options),
    [question.options],
  );

  const handleSelectOption = useCallback(
    (option: QuestionOption) => {
      if (!canSend || busy) return;
      setDismissError(null);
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
              optionIds: [option.id],
              onUnauthorized,
            }).promise,
        )
        .finally(() => {
          setSubmittingOptionId(null);
        });
    },
    [backendId, busy, canSend, onUnauthorized, origin, question.question_id, question.session_id],
  );

  const handleDismiss = useCallback(() => {
    if (!canDismiss || !canSend || busy) return;
    setDismissError(null);
    setDismissing(true);
    void import("../lib/session-actions")
      .then(({ dismissSessionQuestion }) =>
        dismissSessionQuestion(origin, question.session_id, question.question_id),
      )
      .then(() => {
        onClose?.();
      })
      .catch((err: unknown) => {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        if (err instanceof UspApiError && err.code === "question_closed") {
          onClose?.();
          return;
        }
        setDismissError(err instanceof Error ? err.message : "Could not dismiss question");
      })
      .finally(() => {
        setDismissing(false);
      });
  }, [
    busy,
    canDismiss,
    canSend,
    onClose,
    onUnauthorized,
    origin,
    question.question_id,
    question.session_id,
  ]);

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
            text={formatQuestionPromptForDisplay(question.prompt)}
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
      (question.allow_text && !isBoundToComposer && onBindToComposer) ||
      canDismiss ? (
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
                disabled={!canSend || busy}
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
              disabled={busy}
              data-testid="question-reply-in-composer"
              onClick={() => {
                onBindToComposer(question);
                onClose?.();
              }}
              className="touch-target state-transition rounded-xl border border-[var(--border-subtle)] bg-transparent px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Reply
            </button>
          ) : null}
          {canDismiss ? (
            <button
              type="button"
              disabled={!canSend || busy}
              data-testid="question-dismiss"
              onClick={handleDismiss}
              className="touch-target state-transition rounded-xl border border-[var(--border-subtle)] bg-transparent px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {dismissing ? "Dismissing…" : "Dismiss"}
            </button>
          ) : null}
        </div>
      ) : null}
      {dismissError ? (
        <p role="alert" className="text-xs text-[var(--danger-fg)]">
          {dismissError}
        </p>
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
                    text={formatQuestionPromptForDisplay(row.question.prompt)}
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
