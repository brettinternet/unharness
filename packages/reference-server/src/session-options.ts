import type { SessionOption, SessionOptionChoice, SessionOptionValue } from "@unharness/protocol";

const MODEL_CHOICES: readonly SessionOptionChoice[] = [
  { value: "sonnet", label: "Sonnet 4" },
  { value: "opus", label: "Opus 4" },
  { value: "haiku", label: "Haiku 4" },
];

const SONNET_EFFORT_CHOICES: readonly SessionOptionChoice[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

const EFFORT_CHOICES_BY_MODEL: Record<string, readonly SessionOptionChoice[]> = {
  sonnet: SONNET_EFFORT_CHOICES,
  opus: [
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
    { value: "max", label: "Max" },
  ],
  haiku: [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
  ],
};

const DEFAULT_EFFORT_BY_MODEL: Record<string, string> = {
  sonnet: "medium",
  opus: "high",
  haiku: "low",
};

const MODE_CHOICES: readonly SessionOptionChoice[] = [
  { value: "code", label: "Code" },
  { value: "plan", label: "Plan" },
  { value: "ask", label: "Ask" },
];

function isValidChoice(choices: readonly SessionOptionChoice[], value: unknown): value is string {
  return typeof value === "string" && choices.some((choice) => choice.value === value);
}

/**
 * Build the full `SessionOption[]` list for a `multi-agent` session from a value map,
 * enforcing dependent `effort` choices for the active `model`.
 */
export function buildMultiAgentSessionOptions(
  values?: Readonly<Record<string, SessionOptionValue>>,
): SessionOption[] {
  const modelValue = isValidChoice(MODEL_CHOICES, values?.model) ? values.model : "sonnet";
  const effortChoices = EFFORT_CHOICES_BY_MODEL[modelValue] ?? SONNET_EFFORT_CHOICES;
  const effortValue = isValidChoice(effortChoices, values?.effort)
    ? values.effort
    : (DEFAULT_EFFORT_BY_MODEL[modelValue] ?? "medium");
  const modeValue = isValidChoice(MODE_CHOICES, values?.mode) ? values.mode : "code";
  const fastValue = typeof values?.fast === "boolean" ? values.fast : false;

  return [
    {
      id: "model",
      label: "Model",
      type: "select",
      category: "model",
      value: modelValue,
      choices: MODEL_CHOICES.map((c) => ({ ...c })),
      mutable_during_run: true,
    },
    {
      id: "effort",
      label: "Effort",
      type: "select",
      category: "effort",
      value: effortValue,
      choices: effortChoices.map((c) => ({ ...c })),
      mutable_during_run: true,
    },
    {
      id: "mode",
      label: "Mode",
      type: "select",
      category: "mode",
      value: modeValue,
      choices: MODE_CHOICES.map((c) => ({ ...c })),
      mutable_during_run: false,
    },
    {
      id: "fast",
      label: "Fast mode",
      type: "boolean",
      category: "speed",
      value: fastValue,
      mutable_during_run: true,
    },
  ];
}

/** Extract a plain `{ [id]: value }` map for SQLite persistence. */
export function extractSessionOptionValues(
  options: readonly SessionOption[],
): Record<string, SessionOptionValue> {
  const values: Record<string, SessionOptionValue> = {};
  for (const option of options) {
    values[option.id] = option.value;
  }
  return values;
}

export type ApplySessionOptionResult =
  | { ok: true; options: SessionOption[]; values: Record<string, SessionOptionValue> }
  | {
      ok: false;
      status: 400 | 404 | 409;
      code: "invalid_request" | "not_found" | "run_active";
      title: string;
      detail: string;
    };

/**
 * Validate and apply a single option mutation, recomputing dependent options (`effort` for `model`)
 * and returning the full updated `SessionOption[]`.
 */
export function applySessionOptionUpdate(
  currentOptions: readonly SessionOption[],
  optionId: string,
  value: SessionOptionValue,
  isRunActive: boolean,
): ApplySessionOptionResult {
  const target = currentOptions.find((opt) => opt.id === optionId);
  if (target === undefined) {
    return {
      ok: false,
      status: 404,
      code: "not_found",
      title: "Option Not Found",
      detail: `Unknown session option "${optionId}"`,
    };
  }

  if (target.type === "boolean") {
    if (typeof value !== "boolean") {
      return {
        ok: false,
        status: 400,
        code: "invalid_request",
        title: "Invalid Option Value",
        detail: `Option "${optionId}" requires a boolean value`,
      };
    }
  } else {
    if (typeof value !== "string" || !target.choices.some((choice) => choice.value === value)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_request",
        title: "Invalid Option Value",
        detail: `Option "${optionId}" does not allow value ${JSON.stringify(value)}`,
      };
    }
  }

  if (isRunActive && target.mutable_during_run === false) {
    return {
      ok: false,
      status: 409,
      code: "run_active",
      title: "Option Locked During Run",
      detail: `Option "${target.label}" cannot be changed while a run is active`,
    };
  }

  const nextValues = extractSessionOptionValues(currentOptions);
  nextValues[optionId] = value;

  // Rebuild via the canonical multi-agent schema so dependent options (e.g. effort choices for model)
  // update atomically.
  const nextOptions = buildMultiAgentSessionOptions(nextValues);
  return {
    ok: true,
    options: nextOptions,
    values: extractSessionOptionValues(nextOptions),
  };
}

/**
 * Compute a deterministic mid-run model fallback (`opus -> sonnet`, `sonnet -> haiku`, `haiku -> sonnet`)
 * along with its dependent effort update and human-readable reason.
 */
export function computeModelFallbackOptions(
  currentOptions: readonly SessionOption[],
): { options: SessionOption[]; values: Record<string, SessionOptionValue>; reason: string } | null {
  const modelOpt = currentOptions.find((opt) => opt.id === "model" && opt.type === "select");
  if (modelOpt === undefined) {
    return null;
  }
  const nextModel =
    modelOpt.value === "opus" ? "sonnet" : modelOpt.value === "sonnet" ? "haiku" : "sonnet";
  const nextLabel = MODEL_CHOICES.find((c) => c.value === nextModel)?.label ?? nextModel;
  const values = extractSessionOptionValues(currentOptions);
  values.model = nextModel;
  const options = buildMultiAgentSessionOptions(values);
  return {
    options,
    values: extractSessionOptionValues(options),
    reason: `Model fell back to ${nextLabel} due to upstream load`,
  };
}
