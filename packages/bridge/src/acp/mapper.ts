import { createHash } from "node:crypto";
import type {
  ApprovalOption,
  ApprovalOptionKind,
  ApprovalRisk,
  CommandInfo,
  PlanEntry,
  PlanEntryPriority,
  PlanEntryStatus,
  RunUsage,
  RunWait,
  SessionError,
  SessionOption,
  SessionOptionCategory,
  SessionOptionChoice,
  SessionPlan,
  ToolCompletedStatus,
} from "@unharness/protocol";

/**
 * Pinned upstream ACP v2 Preview schema tag (`agentclientprotocol/agent-client-protocol`).
 *
 * ACP v2 is in Preview and not yet frozen; `packages/bridge/src/acp/` implements a lean,
 * zero-dependency hand-written JSON-RPC client against this pinned schema tag rather than
 * depending on `@agentclientprotocol/sdk/experimental/v2`.
 */
export const ACP_V2_PREVIEW_SCHEMA_TAG = "schema-v2.0.0-beta.8" as const;

function syncSha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

const MAX_TOOL_OUTPUT_CHARS = 4096;
const MAX_ARGS_PREVIEW_CHARS = 240;

const BYPASS_MODE_VALUES = new Set([
  "auto",
  "bypass",
  "bypasspermissions",
  "bypass_permissions",
  "yolo",
  "full-auto",
  "full_auto",
  "dontask",
  "dont_ask",
  "never",
  "unrestricted",
]);

const PREFERRED_SAFE_MODES = ["default", "ask", "prompt", "safe", "plan", "normal", "confirm"];

const HIGH_RISK_TOOL_RE =
  /\b(bash|shell|exec|terminal|command|run_command|delete|remove|rm|drop|deploy|push|write_file|edit_file|patch|send|mail)\b/i;

/** Strip ANSI CSI/OSC escape sequences for display-only tool progress output. */
export function stripAnsi(input: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI escape stripping
  return input.replace(/\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\)|[@-Z\\-_])/g, "");
}

export function boundToolOutput(input: string, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
  const clean = stripAnsi(input);
  if (clean.length <= maxChars) {
    return clean;
  }
  return `…${clean.slice(clean.length - (maxChars - 1))}`;
}

export function formatArgsPreview(rawInput: Record<string, unknown>): string | undefined {
  const keys = Object.keys(rawInput);
  if (keys.length === 0) {
    return undefined;
  }
  const serialized = JSON.stringify(rawInput);
  if (serialized.length <= MAX_ARGS_PREVIEW_CHARS) {
    return serialized;
  }
  return `${serialized.slice(0, MAX_ARGS_PREVIEW_CHARS - 1)}…`;
}

export function isBypassModeValue(value: string): boolean {
  return BYPASS_MODE_VALUES.has(value.trim().toLowerCase());
}

/**
 * Pick a safe mode value from an ACP mode option when enforcing `permission_policy.mode = "safe"`.
 * Returns `null` if the current value is already safe or no safe choice exists.
 */
export function selectSafeModeValue(
  option: SessionOption,
  preferredSafeValue?: string,
): string | null {
  if (option.type !== "select") {
    return null;
  }
  if (
    preferredSafeValue !== undefined &&
    option.choices.some((c) => c.value === preferredSafeValue)
  ) {
    return option.value === preferredSafeValue ? null : preferredSafeValue;
  }
  if (!isBypassModeValue(option.value)) {
    return null;
  }
  for (const preferred of PREFERRED_SAFE_MODES) {
    const match = option.choices.find((c) => c.value.toLowerCase() === preferred);
    if (match !== undefined) {
      return match.value;
    }
  }
  const anySafe = option.choices.find((c) => !isBypassModeValue(c.value));
  return anySafe?.value ?? null;
}

function mapOptionCategory(raw: unknown): SessionOptionCategory | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  switch (raw.toLowerCase()) {
    case "model":
      return "model";
    case "mode":
    case "permission_mode":
    case "agent":
      return "mode";
    case "thought_level":
    case "effort":
    case "reasoning_effort":
      return "effort";
    case "speed":
    case "fast":
      return "speed";
    default:
      return "other";
  }
}

function parseSelectChoices(rawOptions: unknown): SessionOptionChoice[] {
  if (!Array.isArray(rawOptions)) {
    return [];
  }
  const choices: SessionOptionChoice[] = [];
  for (const item of rawOptions) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    // Support grouped options: { group, name, options: [...] }
    if (Array.isArray(rec.options)) {
      const groupName =
        typeof rec.name === "string"
          ? rec.name
          : typeof rec.group === "string"
            ? rec.group
            : undefined;
      for (const nested of rec.options) {
        if (typeof nested !== "object" || nested === null) {
          continue;
        }
        const nrec = nested as Record<string, unknown>;
        const value = typeof nrec.value === "string" ? nrec.value : undefined;
        const label =
          typeof nrec.name === "string"
            ? nrec.name
            : typeof nrec.label === "string"
              ? nrec.label
              : value;
        if (value !== undefined && value.length > 0 && label !== undefined && label.length > 0) {
          choices.push({
            value,
            label,
            ...(typeof nrec.description === "string" ? { description: nrec.description } : {}),
            ...(groupName !== undefined && groupName.length > 0 ? { group: groupName } : {}),
          });
        }
      }
      continue;
    }

    const value =
      typeof rec.value === "string" ? rec.value : typeof rec.id === "string" ? rec.id : undefined;
    const label =
      typeof rec.name === "string" ? rec.name : typeof rec.label === "string" ? rec.label : value;
    if (value !== undefined && value.length > 0 && label !== undefined && label.length > 0) {
      choices.push({
        value,
        label,
        ...(typeof rec.description === "string" ? { description: rec.description } : {}),
        ...(typeof rec.group === "string" && rec.group.length > 0 ? { group: rec.group } : {}),
      });
    }
  }
  return choices;
}

/**
 * Map ACP `configOptions` (and legacy v1 `modes` when `configOptions` is absent) to USP `SessionOption[]`.
 */
export function mapAcpConfigOptions(
  rawConfigOptions: unknown,
  rawModes?: unknown,
): SessionOption[] {
  const mapped: SessionOption[] = [];

  if (Array.isArray(rawConfigOptions)) {
    for (const entry of rawConfigOptions) {
      if (typeof entry !== "object" || entry === null) {
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : undefined;
      const label =
        typeof rec.name === "string" ? rec.name : typeof rec.label === "string" ? rec.label : id;
      if (id === undefined || id.length === 0 || label === undefined || label.length === 0) {
        continue;
      }
      const category = mapOptionCategory(rec.category ?? id);
      const description = typeof rec.description === "string" ? rec.description : undefined;
      const mutableDuringRun =
        typeof rec.mutableDuringRun === "boolean" ? rec.mutableDuringRun : undefined;

      if (rec.type === "boolean" || typeof rec.currentValue === "boolean") {
        mapped.push({
          id,
          label,
          type: "boolean",
          value: Boolean(rec.currentValue ?? rec.value ?? false),
          ...(category !== undefined ? { category } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(mutableDuringRun !== undefined ? { mutable_during_run: mutableDuringRun } : {}),
        });
        continue;
      }

      const choices = parseSelectChoices(rec.options ?? rec.choices);
      const currentValue =
        typeof rec.currentValue === "string"
          ? rec.currentValue
          : typeof rec.value === "string"
            ? rec.value
            : choices[0]?.value;
      if (currentValue !== undefined && currentValue.length > 0) {
        mapped.push({
          id,
          label,
          type: "select",
          value: currentValue,
          choices,
          ...(category !== undefined ? { category } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(mutableDuringRun !== undefined ? { mutable_during_run: mutableDuringRun } : {}),
        });
      }
    }
  }

  // Legacy ACP v1 `modes` fallback when no mode configOption was provided
  const hasModeOption = mapped.some((opt) => opt.category === "mode" || opt.id === "mode");
  if (!hasModeOption && typeof rawModes === "object" && rawModes !== null) {
    const modesRec = rawModes as Record<string, unknown>;
    const choices = parseSelectChoices(modesRec.availableModes);
    const currentModeId =
      typeof modesRec.currentModeId === "string" ? modesRec.currentModeId : choices[0]?.value;
    if (currentModeId !== undefined && currentModeId.length > 0 && choices.length > 0) {
      mapped.push({
        id: "mode",
        label: "Mode",
        type: "select",
        category: "mode",
        value: currentModeId,
        choices,
      });
    }
  }

  return mapped;
}

export function mapAcpCommands(rawCommands: unknown): CommandInfo[] {
  if (!Array.isArray(rawCommands)) {
    return [];
  }
  const commands: CommandInfo[] = [];
  for (const item of rawCommands) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (name.length === 0) {
      continue;
    }
    const description =
      typeof rec.description === "string" && rec.description.trim().length > 0
        ? rec.description.trim()
        : name;
    const inputObj =
      typeof rec.input === "object" && rec.input !== null
        ? (rec.input as Record<string, unknown>)
        : null;
    const argumentHint =
      typeof rec.argument_hint === "string"
        ? rec.argument_hint
        : typeof inputObj?.hint === "string"
          ? inputObj.hint
          : undefined;
    commands.push({
      name: name.startsWith("/") ? name.slice(1) : name,
      description,
      ...(argumentHint !== undefined && argumentHint.length > 0 ? { args_hint: argumentHint } : {}),
    });
  }
  return commands;
}

function mapPlanStatus(raw: unknown): PlanEntryStatus {
  if (typeof raw !== "string") {
    return "pending";
  }
  switch (raw.toLowerCase()) {
    case "in_progress":
    case "running":
    case "active":
      return "in_progress";
    case "completed":
    case "done":
      return "completed";
    case "canceled":
    case "cancelled":
    case "skipped":
      return "canceled";
    default:
      return "pending";
  }
}

function mapPlanPriority(raw: unknown): PlanEntryPriority | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const lower = raw.toLowerCase();
  if (lower === "low" || lower === "medium" || lower === "high") {
    return lower;
  }
  return undefined;
}

export function mapAcpPlan(
  raw: Record<string, unknown>,
  runId: string | undefined,
  nowMs: number,
): SessionPlan {
  // ACP v2 (schema-v2.0.0-beta.8) nests `{ plan: { type: "items", planId, entries } }`;
  // ACP v1 / legacy places `planId`, `title`, and `entries` at the top level.
  const source =
    typeof raw.plan === "object" && raw.plan !== null ? (raw.plan as Record<string, unknown>) : raw;
  const rawEntries = Array.isArray(source.entries) ? source.entries : [];
  const entries: PlanEntry[] = [];
  for (const item of rawEntries) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const content = typeof rec.content === "string" ? rec.content.trim() : "";
    if (content.length === 0) {
      continue;
    }
    const priority = mapPlanPriority(rec.priority);
    entries.push({
      ...(typeof rec.id === "string" && rec.id.length > 0 ? { id: rec.id } : {}),
      content,
      status: mapPlanStatus(rec.status),
      ...(priority !== undefined ? { priority } : {}),
    });
  }
  const planId =
    typeof source.planId === "string" && source.planId.length > 0
      ? source.planId
      : typeof source.id === "string" && source.id.length > 0
        ? source.id
        : "plan_current";
  const title =
    typeof source.title === "string" && source.title.trim().length > 0
      ? source.title.trim()
      : typeof raw.title === "string" && raw.title.trim().length > 0
        ? raw.title.trim()
        : undefined;

  return {
    plan_id: planId,
    ...(runId !== undefined ? { run_id: runId } : {}),
    ...(title !== undefined ? { title } : {}),
    entries,
    updated_at: new Date(nowMs).toISOString(),
  };
}

export interface MergedToolCallState {
  toolCallId: string;
  name: string;
  title: string;
  kind?: string;
  status: string;
  rawInput: Record<string, unknown>;
  rawOutput?: unknown;
  startedAtMs: number;
  startedEmitted: boolean;
  completedEmitted: boolean;
  emittedDiffKeys: Set<string>;
}

/**
 * Upsert an ACP tool call keyed by `toolCallId` following ACP v2 (`schema-v2.0.0-beta.8`)
 * `ToolCallUpdate` patch semantics: omitted fields retain their previous values, `null`
 * clears/resets a field to its protocol default, and concrete values replace it.
 */
export function mergeAcpToolCall(
  existing: MergedToolCallState | undefined,
  patch: Record<string, unknown>,
  nowMs?: number,
): MergedToolCallState {
  const toolCallId =
    typeof patch.toolCallId === "string" && patch.toolCallId.length > 0
      ? patch.toolCallId
      : (existing?.toolCallId ?? "tc_unknown");

  let mergedRawInput: Record<string, unknown>;
  if ("rawInput" in patch && patch.rawInput === null) {
    mergedRawInput = {};
  } else {
    const rawInputPatch =
      typeof patch.rawInput === "object" &&
      patch.rawInput !== null &&
      !Array.isArray(patch.rawInput)
        ? (patch.rawInput as Record<string, unknown>)
        : typeof patch.input === "object" && patch.input !== null && !Array.isArray(patch.input)
          ? (patch.input as Record<string, unknown>)
          : null;
    mergedRawInput =
      rawInputPatch !== null && Object.keys(rawInputPatch).length > 0
        ? { ...(existing?.rawInput ?? {}), ...rawInputPatch }
        : { ...(existing?.rawInput ?? {}) };
  }

  let kind = existing?.kind;
  if ("kind" in patch) {
    if (patch.kind === null) {
      kind = "other";
    } else if (typeof patch.kind === "string" && patch.kind.trim().length > 0) {
      kind = patch.kind.trim();
    }
  }

  let name: string;
  if ("name" in patch && patch.name === null) {
    name = kind ?? "tool";
  } else {
    const patchName =
      typeof patch.toolName === "string" && patch.toolName.trim().length > 0
        ? patch.toolName.trim()
        : typeof patch.name === "string" && patch.name.trim().length > 0
          ? patch.name.trim()
          : undefined;
    name = patchName ?? existing?.name ?? kind ?? "tool";
  }

  let title: string;
  if ("title" in patch && patch.title === null) {
    title = name;
  } else {
    const patchTitle =
      typeof patch.title === "string" && patch.title.trim().length > 0
        ? patch.title.trim()
        : undefined;
    title = patchTitle ?? existing?.title ?? name;
  }

  let status: string;
  if ("status" in patch && patch.status === null) {
    status = "pending";
  } else if (typeof patch.status === "string" && patch.status.length > 0) {
    status = patch.status;
  } else {
    status = existing?.status ?? "pending";
  }

  const rawOutput =
    "rawOutput" in patch
      ? patch.rawOutput === null
        ? undefined
        : patch.rawOutput
      : existing?.rawOutput;

  return {
    toolCallId,
    name,
    title,
    kind,
    status,
    rawInput: mergedRawInput,
    rawOutput,
    startedAtMs: existing?.startedAtMs ?? nowMs ?? Date.now(),
    startedEmitted: existing?.startedEmitted ?? false,
    completedEmitted: existing?.completedEmitted ?? false,
    emittedDiffKeys: existing?.emittedDiffKeys ?? new Set<string>(),
  };
}

export function mapToolStatus(acpStatus: string): ToolCompletedStatus | null {
  switch (acpStatus.toLowerCase()) {
    case "completed":
    case "succeeded":
    case "done":
    case "ok":
      return "ok";
    case "failed":
    case "error":
    case "rejected":
      return "error";
    case "cancelled":
    case "canceled":
    case "stopped":
      return "canceled";
    default:
      return null;
  }
}

export interface DiffFileChange {
  operation: string;
  path: string;
  oldPath?: string;
  fileType?: string;
  mimeType?: string;
}

export interface ExtractedDiff {
  key: string;
  path?: string;
  title: string;
  diff: string;
  changes?: DiffFileChange[];
}

function parseAcpV2DiffChanges(rawChanges: unknown): DiffFileChange[] {
  if (!Array.isArray(rawChanges)) {
    return [];
  }
  const changes: DiffFileChange[] = [];
  for (const item of rawChanges) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const operation = typeof rec.operation === "string" ? rec.operation.trim() : "";
    const path = typeof rec.path === "string" ? rec.path.trim() : "";
    if (operation.length === 0 || path.length === 0) {
      continue;
    }
    changes.push({
      operation,
      path,
      ...(typeof rec.oldPath === "string" && rec.oldPath.trim().length > 0
        ? { oldPath: rec.oldPath.trim() }
        : {}),
      ...(typeof rec.fileType === "string" && rec.fileType.trim().length > 0
        ? { fileType: rec.fileType.trim() }
        : {}),
      ...(typeof rec.mimeType === "string" && rec.mimeType.trim().length > 0
        ? { mimeType: rec.mimeType.trim() }
        : {}),
    });
  }
  return changes;
}

function formatDiffTitleFromChanges(changes: readonly DiffFileChange[]): string {
  const first = changes[0];
  if (first === undefined) {
    return "Diff";
  }
  if (changes.length === 1) {
    if ((first.operation === "move" || first.operation === "copy") && first.oldPath !== undefined) {
      return `Diff (${first.operation}): ${first.oldPath} -> ${first.path}`;
    }
    if (first.operation === "add" || first.operation === "delete") {
      return `Diff (${first.operation}): ${first.path}`;
    }
    return `Diff: ${first.path}`;
  }
  return `Diff: ${first.path} (+${changes.length - 1} more)`;
}

function synthesizePatchFromChanges(changes: readonly DiffFileChange[]): string {
  return changes
    .map((c) => {
      if ((c.operation === "move" || c.operation === "copy") && c.oldPath !== undefined) {
        return `${c.operation} ${c.oldPath} -> ${c.path}`;
      }
      return `${c.operation} ${c.path}`;
    })
    .join("\n");
}

export function extractDiffsFromToolContent(content: unknown): ExtractedDiff[] {
  if (!Array.isArray(content)) {
    return [];
  }
  const diffs: ExtractedDiff[] = [];
  for (let i = 0; i < content.length; i += 1) {
    const item = content[i];
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (rec.type !== "diff") {
      continue;
    }

    // ACP v2 (schema-v2.0.0-beta.8): structured `changes[]` + optional `patch: { format, text }`
    const changes = parseAcpV2DiffChanges(rec.changes);
    const patchObj =
      typeof rec.patch === "object" && rec.patch !== null
        ? (rec.patch as Record<string, unknown>)
        : null;
    const v2PatchText =
      typeof patchObj?.text === "string" && patchObj.text.length > 0 ? patchObj.text : undefined;

    if (changes.length > 0 || v2PatchText !== undefined) {
      const primaryPath = changes[0]?.path ?? (typeof rec.path === "string" ? rec.path : undefined);
      const title =
        changes.length > 0
          ? formatDiffTitleFromChanges(changes)
          : primaryPath !== undefined
            ? `Diff: ${primaryPath}`
            : "Diff";
      const diffText =
        v2PatchText ??
        (typeof rec.diff === "string" && rec.diff.length > 0
          ? rec.diff
          : synthesizePatchFromChanges(changes));
      const keyMaterial = `${JSON.stringify(changes)}\0${diffText}`;
      const key = syncSha256Hex(keyMaterial);
      diffs.push({
        key,
        ...(primaryPath !== undefined ? { path: primaryPath } : {}),
        title,
        diff: diffText,
        ...(changes.length > 0 ? { changes } : {}),
      });
      continue;
    }

    // ACP v1 legacy shape: `{ type: "diff", path?, diff?, oldText?, newText? }`
    const path = typeof rec.path === "string" ? rec.path : undefined;
    const title = path !== undefined ? `Diff: ${path}` : "Diff";
    let diffText: string;
    if (typeof rec.diff === "string" && rec.diff.length > 0) {
      diffText = rec.diff;
    } else {
      const oldText = typeof rec.oldText === "string" ? rec.oldText : "";
      const newText = typeof rec.newText === "string" ? rec.newText : "";
      const oldLines = oldText.length > 0 ? oldText.split("\n").map((l) => `-${l}`) : [];
      const newLines = newText.length > 0 ? newText.split("\n").map((l) => `+${l}`) : [];
      const header = path !== undefined ? `--- a/${path}\n+++ b/${path}\n` : "";
      diffText = `${header}${[...oldLines, ...newLines].join("\n")}`;
    }
    const key = syncSha256Hex(`${path ?? ""}\0${diffText}`);
    diffs.push({ key, path, title, diff: diffText });
  }
  return diffs;
}

function mapApprovalOptionKind(raw: unknown): ApprovalOptionKind | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  switch (raw.toLowerCase()) {
    case "allow_once":
      return "allow_once";
    case "allow_always":
      return "allow_always";
    case "reject_once":
      return "reject_once";
    case "reject_always":
      return "reject_always";
    default:
      return undefined;
  }
}

export function mapAcpPermissionOptions(rawOptions: unknown): ApprovalOption[] {
  if (!Array.isArray(rawOptions)) {
    return [
      { id: "allow_once", label: "Allow once", kind: "allow_once" },
      { id: "reject_once", label: "Deny", kind: "reject_once" },
    ];
  }
  const options: ApprovalOption[] = [];
  for (const item of rawOptions) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id =
      typeof rec.optionId === "string"
        ? rec.optionId
        : typeof rec.id === "string"
          ? rec.id
          : undefined;
    const label =
      typeof rec.name === "string" ? rec.name : typeof rec.label === "string" ? rec.label : id;
    if (id === undefined || id.length === 0 || label === undefined || label.length === 0) {
      continue;
    }
    const kind = mapApprovalOptionKind(rec.kind) ?? "allow_once";
    options.push({
      id,
      label,
      kind,
    });
  }
  return options.length > 0
    ? options
    : [
        { id: "allow_once", label: "Allow once", kind: "allow_once" },
        { id: "reject_once", label: "Deny", kind: "reject_once" },
      ];
}

export function deriveApprovalRisk(
  toolName: string,
  rawKind: unknown,
  explicitRisk: unknown,
): ApprovalRisk {
  if (explicitRisk === "high" || explicitRisk === "normal") {
    return explicitRisk;
  }
  if (typeof rawKind === "string") {
    const k = rawKind.toLowerCase();
    if (k === "execute" || k === "delete" || k === "edit") {
      return "high";
    }
    if (k === "read" || k === "search") {
      return "normal";
    }
  }
  if (HIGH_RISK_TOOL_RE.test(toolName)) {
    return "high";
  }
  return "normal";
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function extractAcpCostUsd(rawCost: unknown): number | undefined {
  if (typeof rawCost === "number" && Number.isFinite(rawCost)) {
    return rawCost;
  }
  if (typeof rawCost !== "object" || rawCost === null) {
    return undefined;
  }
  const rec = rawCost as Record<string, unknown>;
  const amount = readFiniteNumber(rec.amount);
  if (amount !== undefined) {
    const currency = typeof rec.currency === "string" ? rec.currency.toUpperCase() : "USD";
    if (currency === "USD") {
      return amount;
    }
    return undefined;
  }
  return readFiniteNumber(rec.total);
}

export function mapAcpUsage(raw: unknown): RunUsage | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  const inputTokens =
    readFiniteNumber(rec.inputTokens) ??
    readFiniteNumber(rec.input_tokens) ??
    readFiniteNumber(rec.input);
  const outputTokens =
    readFiniteNumber(rec.outputTokens) ??
    readFiniteNumber(rec.output_tokens) ??
    readFiniteNumber(rec.output);
  const cacheReadTokens =
    readFiniteNumber(rec.cachedReadTokens) ??
    readFiniteNumber(rec.cacheReadTokens) ??
    readFiniteNumber(rec.cache_read_tokens) ??
    readFiniteNumber(rec.cacheRead);
  const cacheWriteTokens =
    readFiniteNumber(rec.cachedWriteTokens) ??
    readFiniteNumber(rec.cacheWriteTokens) ??
    readFiniteNumber(rec.cache_write_tokens) ??
    readFiniteNumber(rec.cacheWrite);
  const costUsd =
    readFiniteNumber(rec.costUsd) ?? readFiniteNumber(rec.cost_usd) ?? extractAcpCostUsd(rec.cost);
  const durationMs = readFiniteNumber(rec.durationMs) ?? readFiniteNumber(rec.duration_ms);
  const modelId =
    typeof rec.modelId === "string" && rec.modelId.trim().length > 0
      ? rec.modelId.trim()
      : typeof rec.model_id === "string" && rec.model_id.trim().length > 0
        ? rec.model_id.trim()
        : typeof rec.model === "string" && rec.model.trim().length > 0
          ? rec.model.trim()
          : undefined;
  const thinkingLevel =
    typeof rec.thinkingLevel === "string" && rec.thinkingLevel.trim().length > 0
      ? rec.thinkingLevel.trim()
      : typeof rec.thinking_level === "string" && rec.thinking_level.trim().length > 0
        ? rec.thinking_level.trim()
        : typeof rec.thoughtLevel === "string" && rec.thoughtLevel.trim().length > 0
          ? rec.thoughtLevel.trim()
          : typeof rec.effort === "string" && rec.effort.trim().length > 0
            ? rec.effort.trim()
            : undefined;
  const toolCallsCount =
    readFiniteNumber(rec.toolCallsCount) ?? readFiniteNumber(rec.tool_calls_count);
  const budgetRemainingUsd =
    readFiniteNumber(rec.budgetRemainingUsd) ?? readFiniteNumber(rec.budget_remaining_usd);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    costUsd === undefined &&
    durationMs === undefined &&
    modelId === undefined &&
    thinkingLevel === undefined &&
    toolCallsCount === undefined &&
    budgetRemainingUsd === undefined
  ) {
    return undefined;
  }

  return {
    ...(inputTokens !== undefined ? { input_tokens: Math.max(0, Math.floor(inputTokens)) } : {}),
    ...(outputTokens !== undefined ? { output_tokens: Math.max(0, Math.floor(outputTokens)) } : {}),
    ...(cacheReadTokens !== undefined
      ? { cache_read_tokens: Math.max(0, Math.floor(cacheReadTokens)) }
      : {}),
    ...(cacheWriteTokens !== undefined
      ? { cache_write_tokens: Math.max(0, Math.floor(cacheWriteTokens)) }
      : {}),
    ...(costUsd !== undefined ? { cost_usd: costUsd } : {}),
    ...(durationMs !== undefined ? { duration_ms: Math.max(0, Math.floor(durationMs)) } : {}),
    ...(modelId !== undefined ? { model_id: modelId } : {}),
    ...(thinkingLevel !== undefined ? { thinking_level: thinkingLevel } : {}),
    ...(toolCallsCount !== undefined
      ? { tool_calls_count: Math.max(0, Math.floor(toolCallsCount)) }
      : {}),
    ...(budgetRemainingUsd !== undefined ? { budget_remaining_usd: budgetRemainingUsd } : {}),
  };
}

export function mapAcpAuthStatus(raw: unknown, nowMs: number): SessionError | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const status = typeof rec.status === "string" ? rec.status.toLowerCase() : "";
  const authenticated = rec.authenticated;
  if (
    authenticated === true ||
    status === "authenticated" ||
    status === "signed_in" ||
    status === "ok"
  ) {
    return null;
  }
  const message =
    typeof rec.message === "string" && rec.message.trim().length > 0
      ? rec.message.trim()
      : "Agent is signed out or requires authentication";
  const hint =
    typeof rec.hint === "string" && rec.hint.trim().length > 0
      ? rec.hint.trim()
      : "Sign in to the agent on the bridge host and retry.";
  return {
    kind: "auth_required",
    message: message.slice(0, 500),
    hint: hint.slice(0, 500),
    recoverable: true,
    updated_at: new Date(nowMs).toISOString(),
  };
}

export function mapAcpQuotaToWait(raw: unknown): RunWait | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const status = typeof rec.status === "string" ? rec.status.toLowerCase() : "";
  const exceeded =
    rec.exceeded === true ||
    status === "exceeded" ||
    status === "exhausted" ||
    status === "waiting";
  if (!exceeded && rec.resetAt === undefined && rec.reset_at === undefined) {
    return null;
  }
  if (status === "ok" || status === "available" || rec.exceeded === false) {
    return null;
  }
  const resetAt =
    typeof rec.resetAt === "string"
      ? rec.resetAt
      : typeof rec.reset_at === "string"
        ? rec.reset_at
        : undefined;
  const pool = typeof rec.pool === "string" && rec.pool.length > 0 ? rec.pool : undefined;
  const provider =
    typeof rec.provider === "string" && rec.provider.length > 0 ? rec.provider : undefined;
  const reason =
    typeof rec.reason === "string" && rec.reason.trim().length > 0
      ? rec.reason.trim()
      : typeof rec.message === "string" && rec.message.trim().length > 0
        ? rec.message.trim()
        : "Provider quota exceeded; waiting for reset";

  return {
    kind: "quota_reset",
    ...(provider !== undefined ? { provider } : {}),
    ...(pool !== undefined ? { pool } : {}),
    reason: reason.slice(0, 500),
    ...(resetAt !== undefined ? { reset_at: resetAt } : {}),
    retry_now: true,
  };
}

/**
 * Compute a deterministic `native_event_key` for deduplicating replayed ACP v1 history
 * when the agent omits stable native message IDs.
 */
export function computeNativeEventKey(
  kind: string,
  nativeId: string | undefined,
  fallbackComponents: readonly (string | number)[],
): string {
  if (nativeId !== undefined && nativeId.length > 0) {
    return `${kind}:id:${nativeId}`;
  }
  return `${kind}:hash:${syncSha256Hex(fallbackComponents.join("\0"))}`;
}
