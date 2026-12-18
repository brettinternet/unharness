import type { CommandArgChoice, CommandArgOption, CommandInfo } from "@unharness/protocol";

export interface SlashAutocompleteItem {
  /** Unique key within the current suggestion list. */
  key: string;
  /** Kind of suggestion: command name or argument/subcommand token. */
  kind: "command" | "argument";
  /** Primary token inserted into the draft (command name without `/` or argument value). */
  value: string;
  /** Optional human-readable display label when distinct from `value`. */
  label?: string;
  /** Optional trailing hint shown next to the token. */
  argsHint?: string;
  /** Concise description shown on the right. */
  description?: string;
  /** True when selecting this item expects further input (trailing space). */
  expectsMoreArgs: boolean;
  /** True when this item has structured nested argument choices (palette stays open). */
  hasNestedArgs: boolean;
}

export interface SlashAutocompleteState {
  mode: "command" | "argument";
  /** Draft prefix before the active token being completed (e.g. `"/"` or `"/schedules pause "`). */
  replacePrefix: string;
  /** Current partial token being filtered. */
  query: string;
  /** Ranked matching suggestions. */
  items: SlashAutocompleteItem[];
}

export type SlashCompletionResult =
  | { action: "send"; text: string }
  | { action: "update"; draft: string; keepPaletteOpen: boolean };

const IDENTIFIER_TOKEN_RE = /^[a-zA-Z0-9_-]+$/;
const SEGMENT_SPLIT_RE = /[:\-_./\s]+/;

/**
 * Fallback parser for backends that only provide a pipe-delimited enum `args_hint`
 * such as `[off|minimal|low|medium|high]` or `<on|off>` without structured `args[]`.
 * Single-token placeholders like `[instructions]` or `<request>` are ignored.
 */
export function parseEnumArgsHint(argsHint: string | undefined): CommandArgOption[] {
  if (!argsHint) return [];
  const trimmed = argsHint.trim();
  const wrapped =
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("<") && trimmed.endsWith(">"));
  if (!wrapped) return [];
  const inner = trimmed.slice(1, -1).trim();
  if (!inner.includes("|")) return [];
  const parts = inner.split("|").map((p) => p.trim());
  if (parts.length < 2) return [];
  if (!parts.every((p) => IDENTIFIER_TOKEN_RE.test(p))) return [];
  const seen = new Set<string>();
  const out: CommandArgOption[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ value: part });
  }
  return out;
}

function rankTokenMatch(
  value: string,
  queryLower: string,
  label?: string,
  description?: string,
): number | null {
  if (queryLower.length === 0) return 0;
  const valueLower = value.toLowerCase();
  if (valueLower === queryLower) return 0;
  if (valueLower.startsWith(queryLower)) return 1;
  const valueSegments = valueLower.split(SEGMENT_SPLIT_RE);
  if (valueSegments.some((seg) => seg.length > 0 && seg.startsWith(queryLower))) return 2;
  if (valueLower.includes(queryLower)) return 3;

  if (label) {
    const labelLower = label.toLowerCase();
    if (labelLower.startsWith(queryLower)) return 2;
    const labelSegments = labelLower.split(SEGMENT_SPLIT_RE);
    if (labelSegments.some((seg) => seg.length > 0 && seg.startsWith(queryLower))) return 3;
    if (labelLower.includes(queryLower)) return 4;
  }

  if (description?.toLowerCase().includes(queryLower)) {
    return 5;
  }

  return null;
}

function rankAndMap<T>(
  entries: readonly T[],
  scoreOf: (entry: T) => number | null,
  toItem: (entry: T) => SlashAutocompleteItem,
): SlashAutocompleteItem[] {
  const scored: Array<{ entry: T; score: number; index: number }> = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry === undefined) continue;
    const score = scoreOf(entry);
    if (score !== null) {
      scored.push({ entry, score, index: i });
    }
  }
  scored.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.index - b.index));
  return scored.map(({ entry }) => toItem(entry));
}

function argOptionToItem(opt: CommandArgOption | CommandArgChoice): SlashAutocompleteItem {
  const hasNestedArgs = "args" in opt && Array.isArray(opt.args) && opt.args.length > 0;
  const expectsMoreArgs =
    hasNestedArgs || Boolean(opt.args_hint && opt.args_hint.trim().length > 0);
  return {
    key: `arg:${opt.value}`,
    kind: "argument",
    value: opt.value,
    ...(opt.label && opt.label !== opt.value ? { label: opt.label } : {}),
    ...(opt.args_hint ? { argsHint: opt.args_hint } : {}),
    ...(opt.description ? { description: opt.description } : {}),
    expectsMoreArgs,
    hasNestedArgs,
  };
}

/**
 * Resolve slash-command or argument/subcommand autocomplete suggestions for the current draft.
 * Returns `null` when the draft is not a single-line `/` command or has no matching items.
 */
export function resolveSlashAutocomplete(
  draft: string,
  commands: readonly CommandInfo[],
): SlashAutocompleteState | null {
  if (commands.length === 0 || !draft.startsWith("/") || draft.includes("\n")) {
    return null;
  }

  // Command-name completion: `/<partial>` with no whitespace yet.
  if (/^\/[^\s]*$/.test(draft)) {
    const query = draft.slice(1);
    const queryLower = query.toLowerCase();
    const items = rankAndMap(
      commands,
      (cmd) => rankTokenMatch(cmd.name, queryLower, undefined, cmd.description),
      (cmd) => {
        const hasNestedArgs =
          Boolean(cmd.args && cmd.args.length > 0) || parseEnumArgsHint(cmd.args_hint).length > 0;
        const expectsMoreArgs =
          hasNestedArgs || Boolean(cmd.args_hint && cmd.args_hint.trim().length > 0);
        return {
          key: `cmd:${cmd.name}`,
          kind: "command",
          value: cmd.name,
          ...(cmd.args_hint ? { argsHint: cmd.args_hint } : {}),
          ...(cmd.description ? { description: cmd.description } : {}),
          expectsMoreArgs,
          hasNestedArgs,
        };
      },
    );
    if (items.length === 0) return null;
    return {
      mode: "command",
      replacePrefix: "/",
      query,
      items,
    };
  }

  // Argument / subcommand completion: `/<command> <args...>`
  const cmdMatch = /^\/([^\s]+)\s+([\s\S]*)$/.exec(draft);
  if (!cmdMatch) return null;
  const cmdName = cmdMatch[1] ?? "";
  const rest = cmdMatch[2] ?? "";

  const cmd = commands.find((c) => c.name.toLowerCase() === cmdName.toLowerCase());
  if (!cmd) return null;

  const topArgs = cmd.args && cmd.args.length > 0 ? cmd.args : parseEnumArgsHint(cmd.args_hint);
  if (topArgs.length === 0) return null;

  // 1st argument token: no whitespace inside `rest` yet.
  if (!/\s/.test(rest)) {
    const query = rest;
    const queryLower = query.toLowerCase();
    const items = rankAndMap(
      topArgs,
      (opt) => rankTokenMatch(opt.value, queryLower, opt.label, opt.description),
      argOptionToItem,
    );
    if (items.length === 0) return null;
    return {
      mode: "argument",
      replacePrefix: `/${cmd.name} `,
      query,
      items,
    };
  }

  // 2nd argument token: `<arg1> <partial-arg2>` with no further whitespace.
  const subMatch = /^([^\s]+)\s+([^\s]*)$/.exec(rest);
  if (!subMatch) return null;
  const firstToken = subMatch[1] ?? "";
  const secondQuery = subMatch[2] ?? "";

  const firstOpt = topArgs.find((opt) => opt.value.toLowerCase() === firstToken.toLowerCase());
  if (!firstOpt?.args || firstOpt.args.length === 0) return null;

  const queryLower = secondQuery.toLowerCase();
  const items = rankAndMap(
    firstOpt.args,
    (choice) => rankTokenMatch(choice.value, queryLower, choice.label, choice.description),
    argOptionToItem,
  );
  if (items.length === 0) return null;
  return {
    mode: "argument",
    replacePrefix: `/${cmd.name} ${firstOpt.value} `,
    query: secondQuery,
    items,
  };
}

/**
 * Returns true when `draft` is already an exact terminal match for a suggestion in `state`,
 * meaning Enter should submit the draft as-is rather than re-completing.
 */
export function isExactSlashSubmit(draft: string, state: SlashAutocompleteState): boolean {
  const trimmed = draft.trim();
  const trimmedLower = trimmed.toLowerCase();
  if (state.mode === "command") {
    return state.items.some((item) => `/${item.value.toLowerCase()}` === trimmedLower);
  }
  return state.items.some(
    (item) =>
      !item.expectsMoreArgs && `${state.replacePrefix}${item.value}`.toLowerCase() === trimmedLower,
  );
}

/**
 * Compute the next composer action when a user selects a slash-autocomplete item via
 * Tab (`"complete"`) or Enter/click (`"activate"`).
 */
export type SlashKeyAction =
  | { type: "dismiss" }
  | { type: "move"; nextIndex: number }
  | { type: "submit"; text: string }
  | { type: "select"; item: SlashAutocompleteItem; mode: "activate" | "complete" }
  | null;

/**
 * Pure keydown dispatcher for an open slash-autocomplete palette.
 * Returns `null` when the key is not handled by the palette.
 */
export function resolveSlashPaletteKeyAction(
  event: {
    key: string;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
  },
  draft: string,
  state: SlashAutocompleteState,
  activeIndex: number,
): SlashKeyAction {
  const len = state.items.length;
  if (len === 0) return null;
  if (event.key === "Escape") return { type: "dismiss" };
  if (event.key === "ArrowDown") return { type: "move", nextIndex: (activeIndex + 1) % len };
  if (event.key === "ArrowUp") return { type: "move", nextIndex: (activeIndex - 1 + len) % len };
  if (event.key === "Tab") {
    const item = state.items[activeIndex];
    return item ? { type: "select", item, mode: "complete" } : null;
  }
  if (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.ctrlKey
  ) {
    if (isExactSlashSubmit(draft, state)) {
      return { type: "submit", text: draft.trim() };
    }
    const item = state.items[activeIndex];
    return item ? { type: "select", item, mode: "activate" } : null;
  }
  return null;
}

export interface SlashKeyCallbacks {
  dismiss: () => void;
  setActiveIndex: (index: number) => void;
  send: (text: string) => void;
  updateDraft: (draft: string, keepPaletteOpen: boolean) => void;
}

/**
 * Keydown handler for an open slash-autocomplete palette.
 * Returns `true` when the event was handled.
 */
export function handleSlashPaletteKeyDown(
  event: {
    key: string;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
    preventDefault: () => void;
    stopPropagation: () => void;
  },
  draft: string,
  state: SlashAutocompleteState,
  activeIndex: number,
  callbacks: SlashKeyCallbacks,
): boolean {
  const action = resolveSlashPaletteKeyAction(event, draft, state, activeIndex);
  if (!action) return false;
  event.preventDefault();
  if (action.type === "dismiss") {
    event.stopPropagation();
    callbacks.dismiss();
  } else if (action.type === "move") {
    callbacks.setActiveIndex(action.nextIndex);
  } else if (action.type === "submit") {
    callbacks.send(action.text);
  } else {
    const result = applySlashCompletion(state, action.item, action.mode);
    if (result.action === "send") {
      callbacks.send(result.text);
    } else {
      callbacks.updateDraft(result.draft, result.keepPaletteOpen);
    }
  }
  return true;
}

export function applySlashCompletion(
  state: SlashAutocompleteState,
  item: SlashAutocompleteItem,
  mode: "activate" | "complete",
): SlashCompletionResult {
  if (item.kind === "command") {
    if (mode === "activate" && !item.expectsMoreArgs) {
      return { action: "send", text: `/${item.value}` };
    }
    return {
      action: "update",
      draft: item.expectsMoreArgs ? `/${item.value} ` : `/${item.value}`,
      keepPaletteOpen: item.hasNestedArgs,
    };
  }

  return {
    action: "update",
    draft: item.expectsMoreArgs
      ? `${state.replacePrefix}${item.value} `
      : `${state.replacePrefix}${item.value}`,
    keepPaletteOpen: item.hasNestedArgs,
  };
}
