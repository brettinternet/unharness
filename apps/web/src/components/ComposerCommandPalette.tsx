import { useEffect, useRef } from "react";
import { applySlashCompletion, type SlashAutocompleteState } from "../lib/slash-autocomplete";

export {
  handleSlashPaletteKeyDown,
  resolveSlashAutocomplete,
} from "../lib/slash-autocomplete";

export const COMMAND_PALETTE_ID = "composer-command-palette";

export interface ComposerCommandPaletteProps {
  state: SlashAutocompleteState;
  activeIndex: number;
  onSend: (text: string) => void;
  onUpdateDraft: (draft: string, keepPaletteOpen: boolean) => void;
}

export function ComposerCommandPalette({
  state,
  activeIndex,
  onSend,
  onUpdateDraft,
}: ComposerCommandPaletteProps) {
  const { items, mode } = state;
  const activeOptionRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeOptionRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, items]);

  if (items.length === 0) return null;

  return (
    <div
      id={COMMAND_PALETTE_ID}
      role="listbox"
      aria-label={mode === "command" ? "Commands" : "Command arguments"}
      data-testid="command-palette"
      data-palette-mode={mode}
      className="absolute bottom-full left-3 right-3 z-20 mb-2 max-h-60 overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-1.5 shadow-lg sm:left-4 sm:right-4"
    >
      {items.map((item, idx) => {
        const selected = idx === activeIndex;
        return (
          <button
            key={item.key}
            ref={selected ? activeOptionRef : null}
            id={`${COMMAND_PALETTE_ID}-option-${idx}`}
            type="button"
            role="option"
            aria-selected={selected}
            data-command={item.kind === "command" ? item.value : undefined}
            data-arg={item.kind === "argument" ? item.value : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              const result = applySlashCompletion(state, item, "activate");
              if (result.action === "send") {
                onSend(result.text);
              } else {
                onUpdateDraft(result.draft, result.keepPaletteOpen);
              }
            }}
            className={`touch-target state-transition flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm ${
              selected
                ? "bg-[var(--accent-subtle)] text-[var(--text-primary)]"
                : "text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
            }`}
          >
            <span className="flex min-w-0 items-baseline gap-1.5">
              {item.kind === "command" ? (
                <span className="font-mono font-semibold text-[var(--accent)]">/{item.value}</span>
              ) : item.label ? (
                <>
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {item.label}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-[var(--accent)]">
                    {item.value}
                  </span>
                </>
              ) : (
                <span className="font-mono font-semibold text-[var(--accent)]">{item.value}</span>
              )}
              {item.argsHint ? (
                <span className="truncate font-mono text-xs text-[var(--text-muted)]">
                  {item.argsHint}
                </span>
              ) : null}
            </span>
            {item.description ? (
              <span className="truncate text-xs text-[var(--text-secondary)]">
                {item.description}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
