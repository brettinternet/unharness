import type { RunUsage } from "../../schemas/events";
import {
  USAGE_SUMMARY_DAYS_DEFAULT,
  USAGE_SUMMARY_DAYS_MAX,
  USAGE_SUMMARY_GROUP_ROWS_MAX,
  type UsageSummaryResponse,
  UsageSummaryResponseSchema,
  type UsageTotals,
  WELL_KNOWN_USAGE_BUDGET_UNITS,
  WELL_KNOWN_USAGE_DIMENSIONS,
} from "../../schemas/usage";
import { assert, assertProblem, CheckSkipError, type ConformanceContext } from "../context";

const DAY_MS = 86_400_000;
const FORBIDDEN_USAGE_KEYS = [
  "args",
  "arguments",
  "input",
  "output",
  "prompt",
  "result",
  "secret",
  "text",
  "token",
] as const;

function dayMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function tokens(row: UsageTotals): number {
  return (
    (row.input_tokens ?? 0) +
    (row.output_tokens ?? 0) +
    (row.cache_read_tokens ?? 0) +
    (row.cache_write_tokens ?? 0)
  );
}

/** Assert window, day-series, row-cap, ranking, and metadata-only invariants of a summary. */
function assertSummaryInvariants(summary: UsageSummaryResponse, requestedDays: number): void {
  const fromMs = dayMs(summary.from);
  const toMs = dayMs(summary.to);
  const todayMs = dayMs(new Date().toISOString().slice(0, 10));
  assert(fromMs <= toMs, `from ${summary.from} is after to ${summary.to}`);
  assert(toMs <= todayMs + DAY_MS, `to ${summary.to} is in the future`);
  const span = (toMs - fromMs) / DAY_MS + 1;
  assert(
    span <= requestedDays,
    `Window ${summary.from}..${summary.to} exceeds ${requestedDays} days`,
  );

  if (summary.days !== undefined) {
    assert(
      summary.days.length === span,
      `days[] has ${summary.days.length} rows but ${summary.from}..${summary.to} spans ${span} days (zero days must be included)`,
    );
    summary.days.forEach((day, i) => {
      assert(
        dayMs(day.date) === fromMs + i * DAY_MS,
        `days[${i}].date ${day.date} is not consecutive oldest-first from ${summary.from}`,
      );
    });
  }

  for (const group of summary.groups ?? []) {
    assert(
      group.rows.length <= USAGE_SUMMARY_GROUP_ROWS_MAX,
      `Group "${group.dimension}" has ${group.rows.length} rows (max ${USAGE_SUMMARY_GROUP_ROWS_MAX})`,
    );
    if (group.from !== undefined) {
      const groupFromMs = dayMs(group.from);
      assert(
        groupFromMs >= fromMs && groupFromMs <= toMs,
        `Group "${group.dimension}" from ${group.from} is outside ${summary.from}..${summary.to}`,
      );
    }
    for (let i = 1; i < group.rows.length; i += 1) {
      const prev = group.rows[i - 1];
      const row = group.rows[i];
      if (prev === undefined || row === undefined) continue;
      const prevCost = prev.cost_usd ?? 0;
      const cost = row.cost_usd ?? 0;
      assert(
        prevCost > cost || (prevCost === cost && tokens(prev) >= tokens(row)),
        `Group "${group.dimension}" rows are not ranked by cost then tokens at "${row.key}"`,
      );
    }
    for (const row of group.rows) {
      for (const key of FORBIDDEN_USAGE_KEYS) {
        assert(
          !(key in row),
          `Group "${group.dimension}" row "${row.key}" exposed non-metadata field "${key}"`,
        );
      }
    }
  }
}

export async function runUsageSummaryChecks(ctx: ConformanceContext): Promise<void> {
  const supported = ctx.info?.capabilities.usage_summary === true;

  const getSummary = async (query = "", headers = ctx.bearerHeaders()) =>
    fetch(ctx.apiUrl(`/usage${query}`), { headers });

  const fetchSummary = async (query: string): Promise<UsageSummaryResponse> => {
    const res = await getSummary(query);
    assert(res.status === 200, `GET /usage${query} returned HTTP ${res.status}`);
    return UsageSummaryResponseSchema.parse(await res.json());
  };

  await ctx.recordCheck(
    "usage_summary.capability_gating",
    "GET /usage returns 501 capability_unsupported when usage_summary is not advertised",
    async () => {
      if (supported) {
        return "usage_summary capability advertised";
      }
      await assertProblem(await getSummary(), 501, "capability_unsupported", "GET /usage");
      return "GET /usage returns 501 capability_unsupported";
    },
  );

  await ctx.recordCheck(
    "usage_summary.contract",
    "GET /usage enforces auth, read scope, the days bound, UsageSummaryResponse schema, ranked capped groups, and metadata-only rows",
    async () => {
      if (!supported) {
        throw new CheckSkipError("Backend does not advertise usage_summary capability");
      }

      await assertProblem(
        await fetch(ctx.apiUrl("/usage")),
        401,
        "unauthorized",
        "unauthenticated GET /usage",
      );

      for (const bad of ["0", String(USAGE_SUMMARY_DAYS_MAX + 1), "abc", "1&days=2"]) {
        await assertProblem(
          await getSummary(`?days=${bad}`),
          400,
          "invalid_request",
          `GET /usage?days=${bad}`,
        );
      }

      const summary = await fetchSummary("");
      assertSummaryInvariants(summary, USAGE_SUMMARY_DAYS_DEFAULT);
      const max = await fetchSummary(`?days=${USAGE_SUMMARY_DAYS_MAX}`);
      assertSummaryInvariants(max, USAGE_SUMMARY_DAYS_MAX);

      const verifiedScopes: string[] = [];
      if (ctx.sendOnlyToken !== null) {
        await assertProblem(
          await getSummary("", { Authorization: `Bearer ${ctx.sendOnlyToken}` }),
          403,
          "forbidden",
          "send-only GET /usage",
        );
        verifiedScopes.push("send-only=403");
      }
      if (ctx.readOnlyToken !== null) {
        const res = await getSummary("", { Authorization: `Bearer ${ctx.readOnlyToken}` });
        assert(res.status === 200, `read-only GET /usage returned HTTP ${res.status}`);
        UsageSummaryResponseSchema.parse(await res.json());
        verifiedScopes.push("read-only=200");
      }

      const scopeSummary = verifiedScopes.length > 0 ? `; scopes ${verifiedScopes.join(", ")}` : "";
      return `Verified GET /usage (${summary.from}..${summary.to}, ${summary.groups?.length ?? 0} groups${scopeSummary})`;
    },
  );

  await ctx.recordCheck(
    "usage_summary.totals_and_truncation",
    "GET /usage totals grow by exactly the emitted run usage and a group over the row cap is cut with truncated: true",
    async () => {
      if (!supported) {
        throw new CheckSkipError("Backend does not advertise usage_summary capability");
      }
      if (ctx.options.emitUsageRuns === undefined) {
        throw new CheckSkipError("No emitUsageRuns hook to drive known usage into the backend");
      }

      // Settle runs earlier checks left in flight so they do not land between the snapshots.
      await ctx.options.emitUsageRuns(ctx.sessionId, []);
      // Two days so a run that straddles UTC midnight still lands in the window.
      const before = await fetchSummary("?days=2");
      const count = USAGE_SUMMARY_GROUP_ROWS_MAX + 1;
      const usages: RunUsage[] = Array.from({ length: count }, (_, i) => ({
        input_tokens: 10 + i,
        output_tokens: 5,
        cost_usd: (i + 1) / 10_000,
        model_id: `conformance-usage-model-${String(i + 1).padStart(2, "0")}`,
      }));
      await ctx.options.emitUsageRuns(ctx.sessionId, usages);
      const after = await fetchSummary("?days=2");
      assertSummaryInvariants(after, 2);

      type SummedField = "input_tokens" | "output_tokens" | "cost_usd" | "runs";
      const delta = (field: SummedField) =>
        (after.totals?.[field] ?? 0) - (before.totals?.[field] ?? 0);
      const sum = (field: "input_tokens" | "output_tokens" | "cost_usd") =>
        usages.reduce((acc, usage) => acc + (usage[field] ?? 0), 0);
      if (after.totals !== undefined) {
        for (const field of ["input_tokens", "output_tokens"] as const) {
          if (after.totals[field] !== undefined) {
            assert(delta(field) === sum(field), `totals.${field} grew by ${delta(field)}`);
          }
        }
        if (after.totals.cost_usd !== undefined) {
          assert(
            Math.abs(delta("cost_usd") - sum("cost_usd")) < 1e-9,
            `totals.cost_usd grew by ${delta("cost_usd")}, expected ${sum("cost_usd")}`,
          );
        }
        if (after.totals.runs !== undefined) {
          assert(delta("runs") === count, `totals.runs grew by ${delta("runs")}`);
        }
      }

      const model = after.groups?.find((g) => g.dimension === "model");
      if (model !== undefined) {
        assert(
          model.rows.length === USAGE_SUMMARY_GROUP_ROWS_MAX && model.truncated,
          `model group with ${count}+ keys returned ${model.rows.length} rows, truncated=${model.truncated}`,
        );
      }
      return `Verified totals delta for ${count} emitted runs${model !== undefined ? " and model group truncation" : ""}`;
    },
  );

  await ctx.recordCheck(
    "usage_summary.unknown_dimension",
    "UsageSummaryResponse tolerates unknown group dimensions, budget units, and extra fields",
    async () => {
      if (!supported) {
        throw new CheckSkipError("Backend does not advertise usage_summary capability");
      }
      const dimension = "vendor.custom_dimension";
      const unit = "vendor.credits";
      assert(
        !(WELL_KNOWN_USAGE_DIMENSIONS as readonly string[]).includes(dimension) &&
          !(WELL_KNOWN_USAGE_BUDGET_UNITS as readonly string[]).includes(unit),
        "Test values must not be well-known",
      );
      const live = await fetchSummary("");
      const augmented = UsageSummaryResponseSchema.parse({
        ...live,
        budgets: [...(live.budgets ?? []), { key: "vendor", unit, used: 3, limit: 10 }],
        groups: [
          ...(live.groups ?? []),
          {
            dimension,
            rows: [{ key: "probe", cost_usd: 0.01, future_row_field: "kept" }],
            truncated: false,
            future_group_field: true,
          },
        ],
        future_summary_field: true,
      });
      const group = augmented.groups?.find((g) => g.dimension === dimension);
      const budget = augmented.budgets?.find((b) => b.unit === unit);
      assert(group !== undefined, `Unknown dimension "${dimension}" was dropped`);
      assert(budget !== undefined, `Unknown budget unit "${unit}" was dropped`);
      assert(
        (group.rows[0] as Record<string, unknown> | undefined)?.future_row_field === "kept",
        "Extra row field was dropped",
      );
      return `Verified live GET /usage and unknown dimension "${dimension}" tolerance`;
    },
  );
}
