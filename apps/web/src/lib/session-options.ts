import type { SessionOption, SessionOptionCategory, SessionOptionValue } from "@unharness/protocol";

const CATEGORY_LABELS: Record<SessionOptionCategory, string> = {
  model: "Model",
  mode: "Mode",
  effort: "Effort",
  speed: "Speed",
  other: "Other",
};

export interface SessionOptionGroup {
  readonly category: SessionOptionCategory;
  readonly label: string;
  readonly options: readonly SessionOption[];
}

/** Return the human-readable display label for an option's current value. */
export function formatOptionValueLabel(
  option: SessionOption,
  value: SessionOptionValue = option.value,
): string {
  if (option.type === "boolean") {
    return value ? "On" : "Off";
  }
  const choice = option.choices.find((c) => c.value === value);
  return choice?.label ?? String(value);
}

/**
 * Format a compact summary for the quiet composer options control showing the values a user cares
 * about most (e.g. `Sonnet 4 · Medium`, plus `Fast` when a speed toggle is active).
 */
export function formatOptionsButtonSummary(options: readonly SessionOption[]): string {
  if (options.length === 0) return "";

  const parts: string[] = [];
  const pickedIds = new Set<string>();

  const pickByCategory = (category: SessionOptionCategory, onlyWhenTrue = false) => {
    const match = options.find((opt) => opt.category === category && !pickedIds.has(opt.id));
    if (!match) return;
    if (match.type === "boolean") {
      if (onlyWhenTrue && !match.value) return;
      pickedIds.add(match.id);
      parts.push(match.value ? match.label : `${match.label}: Off`);
      return;
    }
    pickedIds.add(match.id);
    parts.push(formatOptionValueLabel(match));
  };

  pickByCategory("model");
  pickByCategory("effort");
  if (parts.length < 2) {
    pickByCategory("mode");
  }
  pickByCategory("speed", true);

  if (parts.length === 0) {
    for (const opt of options.slice(0, 2)) {
      if (opt.type === "boolean") {
        parts.push(`${opt.label}: ${opt.value ? "On" : "Off"}`);
      } else {
        parts.push(formatOptionValueLabel(opt));
      }
    }
  }

  return parts.join(" · ");
}

/**
 * Group options by `category` hint in the backend's first-appearance order, preserving each
 * option's relative order within its group.
 */
export function groupSessionOptions(options: readonly SessionOption[]): SessionOptionGroup[] {
  const groups = new Map<SessionOptionCategory, SessionOption[]>();
  for (const option of options) {
    const category: SessionOptionCategory = option.category ?? "other";
    const list = groups.get(category);
    if (list) {
      list.push(option);
    } else {
      groups.set(category, [option]);
    }
  }

  const result: SessionOptionGroup[] = [];
  for (const [category, list] of groups.entries()) {
    result.push({
      category,
      label: CATEGORY_LABELS[category],
      options: list,
    });
  }
  return result;
}

/** Immutably apply an optimistic value to a single option. */
export function applyOptimisticOptionValue(
  options: readonly SessionOption[],
  optionId: string,
  value: SessionOptionValue,
): SessionOption[] {
  return options.map((opt) => {
    if (opt.id !== optionId) return opt;
    if (opt.type === "boolean" && typeof value === "boolean") {
      return { ...opt, value };
    }
    if (opt.type === "select" && typeof value === "string") {
      return { ...opt, value };
    }
    return opt;
  });
}

/**
 * Produce a concise plain-text diff when options change externally (e.g. `"Model → Sonnet 4"`),
 * or `null` when no option values changed.
 */
export function summarizeOptionsDiff(
  prev: readonly SessionOption[] | undefined,
  next: readonly SessionOption[],
): string | null {
  if (!prev || prev.length === 0) return null;
  const prevMap = new Map(prev.map((opt) => [opt.id, opt]));
  const changes: string[] = [];

  for (const opt of next) {
    const before = prevMap.get(opt.id);
    if (!before || before.value === opt.value) continue;
    changes.push(`${opt.label} → ${formatOptionValueLabel(opt)}`);
  }

  return changes.length > 0 ? changes.join(", ") : null;
}

export interface PaletteOptionEntry {
  readonly kind: "option";
  readonly key: string;
  readonly optionId: string;
  readonly optionLabel: string;
  readonly category: SessionOptionCategory;
  readonly value: SessionOptionValue;
  readonly valueLabel: string;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly testId: string;
}

/**
 * Search session options by option label, category, choice label, or choice value for `Cmd+K`.
 * Returns entries only when `query` is non-empty so an empty palette stays focused on sessions
 * and top-level actions.
 */
export function filterOptionSearchEntries(
  options: readonly SessionOption[],
  query: string,
  isRunActive: boolean,
  canSend: boolean,
): PaletteOptionEntry[] {
  const q = query.trim().toLowerCase();
  if (!q || options.length === 0) return [];

  const entries: PaletteOptionEntry[] = [];
  for (const opt of options) {
    const category: SessionOptionCategory = opt.category ?? "other";
    const locked = !canSend || (isRunActive && opt.mutable_during_run === false);
    const baseText =
      `${opt.id} ${opt.label} ${category} ${CATEGORY_LABELS[category]}`.toLowerCase();

    if (opt.type === "boolean") {
      const nextVal = !opt.value;
      const valueLabel = nextVal ? "On" : "Off";
      const haystack = `${baseText} on off toggle true false`.toLowerCase();
      if (haystack.includes(q)) {
        entries.push({
          kind: "option",
          key: `opt:${opt.id}:toggle`,
          optionId: opt.id,
          optionLabel: opt.label,
          category,
          value: nextVal,
          valueLabel,
          active: opt.value,
          disabled: locked,
          testId: `palette-option-${opt.id}`,
        });
      }
      continue;
    }

    for (const choice of opt.choices) {
      const haystack =
        `${baseText} ${choice.value} ${choice.label} ${choice.group ?? ""}`.toLowerCase();
      if (haystack.includes(q)) {
        entries.push({
          kind: "option",
          key: `opt:${opt.id}:${choice.value}`,
          optionId: opt.id,
          optionLabel: opt.label,
          category,
          value: choice.value,
          valueLabel: choice.label,
          active: opt.value === choice.value,
          disabled: locked,
          testId: `palette-option-${opt.id}-${choice.value}`,
        });
      }
    }
  }

  return entries;
}
