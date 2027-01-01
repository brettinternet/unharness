import type { QuestionItem, QuestionItemAnswer } from "@unharness/protocol";
import { type ReactNode, useRef } from "react";
import { CheckIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";
import {
  type DraftEntry,
  EMPTY_ENTRY,
  NoteInput,
  OptionChoices,
  SUBMIT_BUTTON_CLASS,
  type useQuestionDraft,
} from "./question-fields";

/** The answer as it will be sent, or `null` while the member is still unanswered. */
function toAnswer(item: QuestionItem, entry: DraftEntry) {
  const options = item.options.filter((option) => entry.selectedIds.has(option.id));
  const text = item.allow_text ? entry.note.trim() : "";
  if (options.length === 0 && !text) return null;
  const answer: QuestionItemAnswer = {
    id: item.id,
    ...(options.length > 0 ? { option_ids: options.map((option) => option.id) } : {}),
    ...(text ? { text } : {}),
  };
  const labels = options.map((option) => option.label).join(", ");
  return { answer, line: `${item.header}: ${[labels, text].filter(Boolean).join("\n")}` };
}

/** Several questions in one card: move between them freely, then submit once. */
export function QuestionGroupForm({
  items,
  state: { draft, updateDraft, updateEntry },
  locked,
  onSubmit,
  actions,
}: {
  items: readonly QuestionItem[];
  state: ReturnType<typeof useQuestionDraft>;
  locked: boolean;
  onSubmit: (answers: QuestionItemAnswer[], displayText: string) => void;
  actions: ReactNode;
}) {
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const step = Math.min(draft.step, items.length - 1);
  const answers = items.map((item) => toAnswer(item, draft.entries.get(item.id) ?? EMPTY_ENTRY));
  const complete = answers.every((entry) => entry !== null);
  const advances = !complete && step < items.length - 1;
  const show = (next: number) => updateDraft((prev) => ({ ...prev, step: next }));

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (advances) {
          show(step + 1);
          // The panel holding focus is about to be hidden.
          tabs.current[step + 1]?.focus({ preventScroll: true });
          return;
        }
        const given = answers.flatMap((entry) => entry ?? []);
        if (given.length === items.length) {
          onSubmit(
            given.map((entry) => entry.answer),
            given.map((entry) => entry.line).join("\n"),
          );
        }
      }}
    >
      <nav aria-label="Questions" className="flex flex-wrap gap-1.5">
        {items.map((item, index) => (
          <button
            key={item.id}
            ref={(node) => {
              tabs.current[index] = node;
            }}
            type="button"
            data-testid="question-step"
            data-item-id={item.id}
            data-answered={answers[index] ? "true" : undefined}
            aria-current={index === step ? "step" : undefined}
            onClick={() => show(index)}
            className="touch-target state-transition flex max-w-full items-center gap-1 rounded-xl border border-[var(--border-subtle)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] aria-[current=step]:border-[var(--accent)] aria-[current=step]:text-[var(--text-primary)]"
          >
            {answers[index] ? <CheckIcon size={12} className="shrink-0" /> : null}
            <span className="truncate">{item.header}</span>
            {answers[index] ? <span className="sr-only">(answered)</span> : null}
          </button>
        ))}
      </nav>

      {/* Members share one grid cell, so moving between them never resizes the card. */}
      <div className="grid">
        {items.map((item, index) => {
          const entry = draft.entries.get(item.id) ?? EMPTY_ENTRY;
          return (
            <div
              key={item.id}
              data-testid="question-panel"
              data-item-id={item.id}
              className={`col-start-1 row-start-1 flex min-w-0 flex-col gap-2 ${index === step ? "" : "invisible"}`}
            >
              <MarkdownContent
                text={item.prompt}
                compact
                className="min-w-0 text-sm leading-[var(--leading-ui)] text-[var(--text-primary)]"
              />
              {item.options.length > 0 ? (
                <OptionChoices
                  legend={item.header}
                  options={item.options}
                  multiSelect={item.multi_select === true}
                  selectedIds={entry.selectedIds}
                  disabled={locked}
                  onChange={(selectedIds) =>
                    updateEntry(item.id, (prev) => ({ ...prev, selectedIds }))
                  }
                />
              ) : null}
              {item.allow_text ? (
                <NoteInput
                  label={item.options.length > 0 ? "Note" : item.header}
                  placeholder={item.options.length > 0 ? "Add a note" : "Answer"}
                  value={entry.note}
                  disabled={locked}
                  onChange={(note) => updateEntry(item.id, (prev) => ({ ...prev, note }))}
                />
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={!advances && (locked || !complete)}
          data-testid={advances ? "question-next" : "question-submit"}
          className={SUBMIT_BUTTON_CLASS}
        >
          {advances ? "Next" : "Submit"}
        </button>
        {actions}
      </div>
    </form>
  );
}
