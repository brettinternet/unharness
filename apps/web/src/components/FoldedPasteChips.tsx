import { memo } from "react";
import { type FoldedPaste, formatPasteChipLabel } from "../lib/composer-paste";
import { CloseIcon } from "./Icons";

export interface FoldedPasteChipsProps {
  pastes: readonly FoldedPaste[];
  onExpand: (paste: FoldedPaste) => void;
  onRemove: (paste: FoldedPaste) => void;
}

export const FoldedPasteChips = memo(function FoldedPasteChips({
  pastes,
  onExpand,
  onRemove,
}: FoldedPasteChipsProps) {
  if (pastes.length === 0) {
    return null;
  }

  return (
    <ul
      data-testid="folded-paste-chips"
      className="mb-2 flex list-none flex-wrap items-center gap-2 p-0"
      aria-label="Folded pastes"
    >
      {pastes.map((paste) => {
        const label = formatPasteChipLabel(paste.id, paste.lineCount);
        return (
          <li
            key={paste.id}
            data-testid="folded-paste-chip"
            data-paste-id={paste.id}
            className="flex max-w-full items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] pl-2.5 pr-0.5 text-xs text-[var(--text-primary)]"
          >
            <button
              type="button"
              data-testid="folded-paste-expand"
              aria-label={`Expand ${label}`}
              title="Expand"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onExpand(paste)}
              className="touch-target state-transition flex min-w-0 items-center gap-1.5 rounded-lg pr-1.5 text-left font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
            >
              <span className="truncate">{label}</span>
              <span className="shrink-0 font-normal text-[var(--accent)]">Expand</span>
            </button>

            <button
              type="button"
              data-testid="folded-paste-remove"
              aria-label={`Remove ${label}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onRemove(paste)}
              className="touch-target state-transition flex shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <CloseIcon size={14} />
            </button>
          </li>
        );
      })}
    </ul>
  );
});
