import type { MouseEvent as ReactMouseEvent } from "react";

export interface SwitchProps {
  checked: boolean;
  label: string;
  disabled?: boolean;
  testId?: string;
  onChange: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}

/**
 * Accessible binary toggle switch with unambiguous visual on/off state.
 */
export function Switch({ checked, label, disabled = false, testId, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={onChange}
      className={`group inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end focus-visible:outline-none sm:pointer-fine:min-h-8 ${
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"
      }`}
    >
      <span
        aria-hidden="true"
        className={`state-transition relative inline-flex h-6 w-11 items-center rounded-full border transition-colors group-focus-visible:ring-2 group-focus-visible:ring-[var(--accent)] group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-[var(--surface-canvas)] ${
          checked
            ? "border-[var(--accent)] bg-[var(--accent)]"
            : "border-[var(--border-strong)] bg-[var(--surface-subtle)]"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
            checked ? "translate-x-5" : "translate-x-1"
          }`}
        />
      </span>
    </button>
  );
}
