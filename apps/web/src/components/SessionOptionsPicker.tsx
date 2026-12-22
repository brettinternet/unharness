import type { SessionOption, SessionOptionValue } from "@unharness/protocol";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef } from "react";
import { useFocusTrap } from "../lib/a11y";
import { createSwipeHandlers } from "../lib/gestures";
import { useEnterTransition } from "../lib/motion";
import { groupSessionOptions } from "../lib/session-options";
import { CheckIcon, CloseIcon } from "./Icons";

export interface SessionOptionsPickerProps {
  open: boolean;
  visualState?: "open" | "closed";
  options: readonly SessionOption[];
  isRunActive: boolean;
  canSend: boolean;
  onChangeOption: (optionId: string, value: SessionOptionValue) => void;
  onClose: () => void;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
}

export function SessionOptionsPicker({
  open,
  visualState,
  options,
  isRunActive,
  canSend,
  onChangeOption,
  onClose,
  triggerRef,
}: SessionOptionsPickerProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const groups = useMemo(() => groupSessionOptions(options), [options]);

  useFocusTrap(panelRef, {
    active: open,
    initialFocus: "container",
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        triggerRef?.current?.focus();
      }
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef?.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, onClose, triggerRef]);

  const sheetSwipe = useMemo(
    () =>
      createSwipeHandlers({
        minDistance: 44,
        onSwipeDown: () => {
          onClose();
          triggerRef?.current?.focus();
        },
      }),
    [onClose, triggerRef],
  );

  const targetVisualState = visualState ?? (open ? "open" : "closed");
  const effectiveVisualState = useEnterTransition(targetVisualState);

  if ((visualState === undefined && !open) || options.length === 0) return null;

  const handleRadioKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    option: Extract<SessionOption, { type: "select" }>,
    choiceIndex: number,
    locked: boolean,
  ) => {
    if (locked || option.choices.length < 2) return;
    let nextIndex = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (choiceIndex + 1) % option.choices.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (choiceIndex - 1 + option.choices.length) % option.choices.length;
    } else {
      return;
    }
    event.preventDefault();
    const nextChoice = option.choices[nextIndex];
    if (!nextChoice) return;
    onChangeOption(option.id, nextChoice.value);
    const nextButton = panelRef.current?.querySelector<HTMLButtonElement>(
      `[data-testid="session-option-${CSS.escape(option.id)}-${CSS.escape(nextChoice.value)}"]`,
    );
    nextButton?.focus();
  };

  return (
    <div
      data-state={effectiveVisualState}
      aria-hidden={!open || undefined}
      className={`fixed inset-0 z-50 flex items-end justify-center sm:static sm:inset-auto sm:z-40 sm:block ${
        open ? "" : "pointer-events-none"
      }`}
    >
      {/* Mobile bottom-sheet backdrop */}
      <button
        type="button"
        tabIndex={-1}
        data-no-touch-press="true"
        data-state={effectiveVisualState}
        aria-label="Close session options"
        onClick={() => {
          onClose();
          triggerRef?.current?.focus();
        }}
        className="sheet-backdrop fixed inset-0 bg-black/40 sm:hidden"
      />

      <div
        ref={panelRef}
        data-testid="session-options-picker"
        data-state={effectiveVisualState}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        {...sheetSwipe}
        className="popover-sheet-panel relative z-10 flex max-h-[80dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] [box-shadow:var(--shadow-float)] outline-none sm:absolute sm:bottom-full sm:left-0 sm:mb-2 sm:max-h-[min(32rem,70dvh)] sm:w-56 sm:rounded-2xl"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4 sm:hidden">
          <h2 id={titleId} className="text-sm font-semibold text-[var(--text-primary)]">
            Session options
          </h2>
          <button
            type="button"
            aria-label="Close session options"
            onClick={() => {
              onClose();
              triggerRef?.current?.focus();
            }}
            className="touch-target state-transition -mr-2 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto">
          {groups.map((group) => (
            <div
              key={group.category}
              data-testid={`session-options-group-${group.category}`}
              className="flex flex-col gap-1 p-1.5"
            >
              {group.options.map((opt) => {
                const locked = !canSend || (isRunActive && opt.mutable_during_run === false);

                if (opt.type === "boolean") {
                  return (
                    <div
                      key={opt.id}
                      className={`flex min-h-11 items-center justify-between gap-3 px-2.5 sm:pointer-fine:min-h-8 ${locked ? "opacity-50" : ""}`}
                    >
                      <span className="text-sm text-[var(--text-primary)]">{opt.label}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={opt.value}
                        aria-label={opt.label}
                        data-testid={`session-option-${opt.id}`}
                        disabled={locked}
                        onClick={() => onChangeOption(opt.id, !opt.value)}
                        className={`state-transition relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-elevated)] ${
                          opt.value
                            ? "border-[var(--accent)] bg-[var(--accent)]"
                            : "border-[var(--border-strong)] bg-[var(--surface-subtle)]"
                        } ${locked ? "cursor-not-allowed" : "cursor-pointer"}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`inline-block h-4 w-4 rounded-full bg-[var(--surface-elevated)] shadow-sm transition-transform ${
                            opt.value ? "translate-x-5" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>
                  );
                }

                const selectedIndex = opt.choices.findIndex((choice) => choice.value === opt.value);

                return (
                  <div
                    key={opt.id}
                    role="radiogroup"
                    aria-label={opt.label}
                    className={`flex flex-col gap-px ${locked ? "opacity-50" : ""}`}
                  >
                    <div
                      aria-hidden="true"
                      className="px-2.5 pt-1 pb-0.5 text-xs text-[var(--text-muted)]"
                    >
                      {opt.label}
                    </div>
                    {opt.choices.map((choice, choiceIndex) => {
                      const selected = choiceIndex === selectedIndex;
                      return (
                        // biome-ignore lint/a11y/useSemanticElements: menu row styled as a button
                        <button
                          key={choice.value}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          tabIndex={choiceIndex === Math.max(selectedIndex, 0) ? 0 : -1}
                          data-testid={`session-option-${opt.id}-${choice.value}`}
                          disabled={locked}
                          onClick={() => {
                            if (!selected) {
                              onChangeOption(opt.id, choice.value);
                            }
                          }}
                          onKeyDown={(event) => handleRadioKeyDown(event, opt, choiceIndex, locked)}
                          className={`touch-target state-transition flex w-full items-center justify-between gap-3 rounded-lg px-2.5 text-left -outline-offset-2 text-sm text-[var(--text-primary)] sm:pointer-fine:min-h-8! ${
                            selected ? "bg-[var(--surface-subtle)] font-medium" : ""
                          } ${locked ? "cursor-not-allowed" : "cursor-pointer hover:bg-[var(--surface-subtle)]"}`}
                        >
                          <span className="min-w-0 truncate">{choice.label}</span>
                          {selected ? <CheckIcon size={16} className="shrink-0" /> : null}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
