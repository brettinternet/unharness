import type { QuestionOption } from "@unharness/protocol";
import { type KeyboardEvent, useCallback, useId, useSyncExternalStore } from "react";

/** What the user has picked and typed for one question, not yet sent. */
export interface DraftEntry {
  selectedIds: ReadonlySet<string>;
  note: string;
}

export interface QuestionDraft {
  /** Keyed by group member id, which the agent chooses; a plain question uses `""`. */
  entries: ReadonlyMap<string, DraftEntry>;
  /** Member of a group last shown. */
  step: number;
}

export const EMPTY_ENTRY: DraftEntry = { selectedIds: new Set(), note: "" };
const EMPTY_DRAFT: QuestionDraft = { entries: new Map(), step: 0 };

/**
 * Unsent answers, shared by every mounted card of a question: the card unmounts on minimize,
 * scroll, or surface change, and the thread card stays mounted while a sheet edits the same one.
 */
const drafts = new Map<string, QuestionDraft>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useQuestionDraft(key: string) {
  const read = () => drafts.get(key) ?? EMPTY_DRAFT;
  const draft = useSyncExternalStore(subscribe, read, read);
  const updateDraft = useCallback(
    (update: (prev: QuestionDraft) => QuestionDraft) => {
      drafts.set(key, update(drafts.get(key) ?? EMPTY_DRAFT));
      for (const listener of listeners) listener();
    },
    [key],
  );
  const updateEntry = useCallback(
    (id: string, update: (prev: DraftEntry) => DraftEntry) => {
      updateDraft((prev) => ({
        ...prev,
        entries: new Map(prev.entries).set(id, update(prev.entries.get(id) ?? EMPTY_ENTRY)),
      }));
    },
    [updateDraft],
  );
  return { draft, updateDraft, updateEntry };
}

export function OptionText({
  option,
  labelId,
  descriptionId,
}: {
  option: QuestionOption;
  labelId: string;
  descriptionId: string;
}) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5 break-words">
      <span id={labelId} className="font-medium">
        {option.label}
      </span>
      {option.description ? (
        <span id={descriptionId} className="text-xs font-normal opacity-80">
          {option.description}
        </span>
      ) : null}
    </span>
  );
}

const CHOICE_INPUT_CLASS = "mt-0.5 size-4 shrink-0 accent-[var(--accent)]";

/** Checkboxes (multi-select) or radios for options that are sent with a Submit button. */
export function OptionChoices({
  legend,
  options,
  multiSelect,
  selectedIds,
  disabled,
  onChange,
}: {
  legend: string;
  options: readonly QuestionOption[];
  multiSelect: boolean;
  selectedIds: ReadonlySet<string>;
  disabled: boolean;
  onChange: (selectedIds: ReadonlySet<string>) => void;
}) {
  const idPrefix = useId();
  const choiceProps = (option: QuestionOption, index: number) => ({
    name: idPrefix,
    checked: selectedIds.has(option.id),
    onChange: () => {
      if (!multiSelect) {
        onChange(new Set([option.id]));
        return;
      }
      const next = new Set(selectedIds);
      if (!next.delete(option.id)) next.add(option.id);
      onChange(next);
    },
    // Activating the chosen radio clears it, so a typed answer can stand alone.
    onClick: () => {
      if (!multiSelect && selectedIds.has(option.id)) onChange(new Set());
    },
    onKeyUp: (event: KeyboardEvent) => {
      if (multiSelect || event.key !== " " || !selectedIds.has(option.id)) return;
      event.preventDefault();
      onChange(new Set());
    },
    "aria-labelledby": `${idPrefix}-label-${index}`,
    "aria-describedby": option.description ? `${idPrefix}-${index}` : undefined,
  });
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-1.5">
      <legend className="sr-only">{legend}</legend>
      {options.map((option, index) => (
        // biome-ignore lint/a11y/noLabelWithoutControl: the input is inside, in either branch
        <label
          key={option.id}
          data-testid="question-option"
          data-option-id={option.id}
          className="touch-target state-transition flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-2.5 text-sm hover:bg-[var(--surface-subtle)] has-checked:border-[var(--accent)] has-disabled:cursor-not-allowed has-disabled:opacity-40"
        >
          {multiSelect ? (
            <input type="checkbox" className={CHOICE_INPUT_CLASS} {...choiceProps(option, index)} />
          ) : (
            <input type="radio" className={CHOICE_INPUT_CLASS} {...choiceProps(option, index)} />
          )}
          <OptionText
            option={option}
            labelId={`${idPrefix}-label-${index}`}
            descriptionId={`${idPrefix}-${index}`}
          />
        </label>
      ))}
    </fieldset>
  );
}

export function NoteInput({
  label,
  placeholder,
  value,
  disabled,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <input
      type="text"
      value={value}
      disabled={disabled}
      data-testid="question-note"
      aria-label={label}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      className="touch-target w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-base text-[var(--text-primary)] disabled:opacity-40"
    />
  );
}

export const SUBMIT_BUTTON_CLASS =
  "touch-target state-transition rounded-xl bg-[var(--attention)] px-4 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40";
