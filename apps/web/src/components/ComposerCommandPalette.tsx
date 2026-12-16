import type { CommandInfo } from "@unharness/protocol";

export interface ComposerCommandPaletteProps {
  commands: readonly CommandInfo[];
  activeIndex: number;
  onSelect: (cmd: CommandInfo) => void;
}

export function ComposerCommandPalette({
  commands,
  activeIndex,
  onSelect,
}: ComposerCommandPaletteProps) {
  if (commands.length === 0) return null;

  return (
    <div
      role="listbox"
      aria-label="Commands"
      data-testid="command-palette"
      className="absolute bottom-full left-3 right-3 z-20 mb-2 max-h-60 overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-1.5 shadow-lg sm:left-4 sm:right-4"
    >
      {commands.map((cmd, idx) => {
        const selected = idx === activeIndex;
        return (
          <button
            key={cmd.name}
            type="button"
            role="option"
            aria-selected={selected}
            data-command={cmd.name}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onSelect(cmd)}
            className={`touch-target state-transition flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm ${
              selected
                ? "bg-[var(--accent-subtle)] text-[var(--text-primary)]"
                : "text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
            }`}
          >
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="font-mono font-semibold text-[var(--accent)]">/{cmd.name}</span>
              {cmd.args_hint ? (
                <span className="truncate font-mono text-xs text-[var(--text-muted)]">
                  {cmd.args_hint}
                </span>
              ) : null}
            </span>
            <span className="truncate text-xs text-[var(--text-secondary)]">{cmd.description}</span>
          </button>
        );
      })}
    </div>
  );
}
