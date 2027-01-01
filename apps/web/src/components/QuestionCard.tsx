import type { QuestionItemAnswer, QuestionOption, QuestionRequest } from "@unharness/protocol";
import { memo, useCallback, useId, useMemo, useState } from "react";
import { UspApiError } from "../lib/api";
import { ExpiryBadge, useExpiryCountdown } from "../lib/approvals";
import { summarizeMarkdownPrompt } from "../lib/markdown";
import { useAnimatedPresence } from "../lib/motion";
import type { QuestionRow } from "../lib/timeline";
import { findQueuedReply } from "../state/reducer";
import { useAppStore } from "../state/store";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, MinimizeIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";
import { QuestionGroupForm } from "./QuestionGroupForm";
import {
  type DraftEntry,
  EMPTY_ENTRY,
  NoteInput,
  OptionChoices,
  OptionText,
  SUBMIT_BUTTON_CLASS,
  useQuestionDraft,
} from "./question-fields";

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
  const [submitting, setSubmitting] = useState(false);
  const draftState = useQuestionDraft(`${backendId}:${question.question_id}`);
  const { updateEntry } = draftState;
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const busy = submitting || dismissing;
  const countdown = useExpiryCountdown(question.expires_at);
  // A question is answered once: hold it while its reply waits in the outbox.
  const queued = useAppStore((state) =>
    findQueuedReply(state.backends[backendId]?.threads[question.session_id], question.question_id),
  );
  // After a reload only the outbox still holds what was answered.
  const queuedEntries: Array<[string, DraftEntry]> | undefined =
    queued &&
    (queued.answers
      ? queued.answers.map((answer) => [
          answer.id,
          { selectedIds: new Set(answer.option_ids), note: answer.text ?? "" },
        ])
      : [
          [
            "",
            {
              selectedIds: new Set(queued.optionIds),
              note: (queued.optionIds ? queued.answerNote : queued.text) ?? "",
            },
          ],
        ]);
  const shownState = queuedEntries
    ? { ...draftState, draft: { ...draftState.draft, entries: new Map(queuedEntries) } }
    : draftState;
  const { selectedIds, note } = shownState.draft.entries.get("") ?? EMPTY_ENTRY;
  const locked = !canSend || busy || queued !== undefined || countdown?.expired === true;
  const multiSelect = question.multi_select === true;
  const described = question.options.some((option) => option.description);
  const noteText = question.allow_text ? note.trim() : "";
  // A typed reply that no control on this card holds.
  const typedReply =
    queued && !queued.answers && !queued.optionIds && !(multiSelect && question.allow_text)
      ? queued.text
      : null;
  const descriptionIdPrefix = useId();
  const optionTones = useMemo(
    () => classifyQuestionOptionTones(question.options),
    [question.options],
  );

  const send = useCallback(
    (reply: {
      text: string;
      selection?: ReadonlyArray<{ id: string; label: string }>;
      answers?: QuestionItemAnswer[];
    }) => {
      if (locked) return;
      setDismissError(null);
      setSubmitting(true);
      void import("../lib/outbox")
        .then(
          ({ sendOrQueueMessage }) =>
            sendOrQueueMessage({
              backendId,
              origin,
              sessionId: question.session_id,
              replyTo: question.question_id,
              onUnauthorized,
              ...reply,
            }).promise,
        )
        .finally(() => {
          setSubmitting(false);
        });
    },
    [backendId, locked, onUnauthorized, origin, question.question_id, question.session_id],
  );
  const submitReply = useCallback(
    (options: readonly QuestionOption[], text: string) => {
      send({ text, selection: options.length > 0 ? options : undefined });
    },
    [send],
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

  const dismissButton = canDismiss ? (
    <button
      type="button"
      disabled={!canSend || busy}
      data-testid="question-dismiss"
      onClick={handleDismiss}
      className="touch-target state-transition rounded-xl border border-[var(--border-subtle)] bg-transparent px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
    >
      {dismissing ? "Dismissing…" : "Dismiss"}
    </button>
  ) : null;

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
        <div className="flex shrink-0 items-center gap-2">
          <ExpiryBadge countdown={countdown} testId="question-countdown" />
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
      </div>

      {question.questions ? (
        <QuestionGroupForm
          items={question.questions}
          state={shownState}
          locked={locked}
          onSubmit={(answers, text) => send({ answers, text })}
          actions={dismissButton}
        />
      ) : multiSelect ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const chosen = question.options.filter((option) => selectedIds.has(option.id));
            if (chosen.length > 0 || noteText) submitReply(chosen, noteText);
          }}
        >
          <OptionChoices
            legend="Select one or more options"
            options={question.options}
            multiSelect
            selectedIds={selectedIds}
            disabled={locked}
            onChange={(next) => updateEntry("", (prev) => ({ ...prev, selectedIds: next }))}
          />
          {question.allow_text ? (
            <NoteInput
              label="Note"
              placeholder="Add a note"
              value={note}
              disabled={locked}
              onChange={(value) => updateEntry("", (prev) => ({ ...prev, note: value }))}
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={locked || (selectedIds.size === 0 && !noteText)}
              data-testid="question-submit"
              className={SUBMIT_BUTTON_CLASS}
            >
              Submit
            </button>
            {dismissButton}
          </div>
        </form>
      ) : question.options.length > 0 ||
        (question.allow_text && !isBoundToComposer && onBindToComposer) ||
        canDismiss ? (
        <div className="flex flex-wrap items-center gap-2">
          {question.options.map((option, index) => {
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
                disabled={locked}
                data-testid="question-option"
                data-option-id={option.id}
                data-option-tone={tone}
                aria-pressed={queued ? selectedIds.has(option.id) : undefined}
                aria-labelledby={described ? `${descriptionIdPrefix}-label-${index}` : undefined}
                aria-describedby={
                  option.description ? `${descriptionIdPrefix}-${index}` : undefined
                }
                onClick={() => submitReply([option], "")}
                className={`touch-target state-transition rounded-xl px-3.5 text-sm disabled:cursor-not-allowed ${selectedIds.has(option.id) ? "ring-2 ring-[var(--accent)]" : "disabled:opacity-40"} ${described ? "flex w-full items-start gap-1.5 py-2 text-left" : ""} ${toneClass}`}
              >
                {queued && selectedIds.has(option.id) ? (
                  <CheckIcon size={14} className="mr-1 inline shrink-0" />
                ) : null}
                {described ? (
                  <OptionText
                    option={option}
                    labelId={`${descriptionIdPrefix}-label-${index}`}
                    descriptionId={`${descriptionIdPrefix}-${index}`}
                  />
                ) : (
                  option.label
                )}
              </button>
            );
          })}
          {question.allow_text && !isBoundToComposer && onBindToComposer ? (
            <button
              type="button"
              disabled={locked}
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
          {dismissButton}
        </div>
      ) : null}
      {typedReply ? (
        <p
          data-testid="question-queued-reply"
          className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]"
        >
          {typedReply}
        </p>
      ) : null}
      {queued?.status === "waiting" ? (
        <p role="status" className="text-xs text-[var(--text-muted)]">
          Waiting to send
        </p>
      ) : null}
      {dismissError ? (
        <p role="alert" className="text-xs text-[var(--danger-fg)]">
          {dismissError}
        </p>
      ) : null}
    </article>
  );
});

/** Offered options of a resolved question, with the chosen ones marked. */
function ResolvedOptions({
  options,
  chosenIds,
}: {
  options: readonly QuestionOption[];
  chosenIds: readonly string[] | undefined;
}) {
  if (options.length === 0) return null;
  return (
    <div data-testid="question-expanded-options" className="flex flex-wrap items-center gap-1.5">
      {options.map((option) => {
        const chosen = chosenIds?.includes(option.id) === true;
        return (
          <span
            key={option.id}
            data-testid="question-expanded-option"
            data-option-id={option.id}
            data-chosen={chosen ? "true" : undefined}
            className={`inline-flex items-start gap-1 rounded-lg border bg-[var(--surface-elevated)] px-2.5 py-1 text-xs font-medium [overflow-wrap:anywhere] ${
              chosen
                ? "border-[var(--accent)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            {chosen ? (
              <>
                <CheckIcon size={12} className="mt-0.5 shrink-0" />
                <span className="sr-only">Selected:</span>
              </>
            ) : null}
            <span className="flex min-w-0 flex-col">
              {option.label}
              {option.description ? (
                <span className="font-normal text-[var(--text-muted)]">{option.description}</span>
              ) : null}
            </span>
          </span>
        );
      })}
    </div>
  );
}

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

              {row.question.questions ? (
                row.question.questions.map((item) => {
                  const answer = row.resolution?.answers?.find((entry) => entry.id === item.id);
                  return (
                    <div
                      key={item.id}
                      data-testid="question-expanded-item"
                      data-item-id={item.id}
                      className="flex flex-col gap-1.5"
                    >
                      <span className="font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">
                        {item.header}
                      </span>
                      <MarkdownContent text={item.prompt} compact className="min-w-0 text-sm" />
                      <ResolvedOptions options={item.options} chosenIds={answer?.option_ids} />
                      {answer?.text ? (
                        <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {answer.text}
                        </span>
                      ) : null}
                    </div>
                  );
                })
              ) : (
                <ResolvedOptions
                  options={row.question.options}
                  chosenIds={row.resolution?.optionIds}
                />
              )}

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
