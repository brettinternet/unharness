import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { ACP_V2_PREVIEW_SCHEMA_TAG } from "../acp/mapper";
import { LfJsonlSplitter } from "../pi/jsonl";
import { fakeAgentArgv, fakePiPeerArgv } from "./test-helpers";

/**
 * Strict wire-contract schemas pinned to:
 * 1. ACP v2 Preview `agentclientprotocol/agent-client-protocol@schema-v2.0.0-beta.8`
 *    (`schema/v2/schema.unstable.json`).
 * 2. Pi RPC (`@earendil-works/pi-coding-agent` `rpc-types.ts` and `docs/json.md`).
 *
 * Every object schema uses `.strict()` so undocumented fields (such as the previously
 * drifted `summary` on ACP v2 `subagent_update` or `null` `sessionFile` on Pi `get_state`)
 * fail CI immediately.
 */

const MetaSchema = z.record(z.string(), z.unknown()).nullable().optional();

// --- ACP v2 Preview (schema-v2.0.0-beta.8) ---

const AcpTextContentBlockSchema = z
  .object({
    type: z.literal("text"),
    text: z.string(),
    _meta: MetaSchema,
  })
  .strict();

const AcpContentBlockSchema = AcpTextContentBlockSchema;

const AcpRunningStateSchema = z
  .object({
    state: z.literal("running"),
    background: z.array(z.unknown()).nullable().optional(),
    _meta: MetaSchema,
  })
  .strict();

const AcpIdleStateSchema = z
  .object({
    state: z.literal("idle"),
    stopReason: z
      .enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled", "error"])
      .nullable()
      .optional(),
    background: z.array(z.unknown()).nullable().optional(),
    _meta: MetaSchema,
  })
  .strict();

const AcpStateUpdateSchema = z.discriminatedUnion("state", [
  AcpRunningStateSchema,
  AcpIdleStateSchema,
]);

const AcpDiffChangeSchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.enum(["add", "delete", "modify"]),
      path: z.string(),
      fileType: z.enum(["text", "binary"]).nullable().optional(),
      mimeType: z.string().nullable().optional(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      operation: z.enum(["move", "copy"]),
      oldPath: z.string(),
      path: z.string(),
      fileType: z.enum(["text", "binary"]).nullable().optional(),
      mimeType: z.string().nullable().optional(),
      _meta: MetaSchema,
    })
    .strict(),
]);

const AcpDiffPatchSchema = z
  .object({
    format: z.literal("git_patch"),
    text: z.string(),
    _meta: MetaSchema,
  })
  .strict();

const AcpToolCallContentSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("content"),
      content: AcpContentBlockSchema,
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("diff"),
      changes: z.array(AcpDiffChangeSchema).min(1),
      patch: AcpDiffPatchSchema.nullable().optional(),
      _meta: MetaSchema,
    })
    .strict(),
]);

const AcpToolCallUpdateFields = {
  toolCallId: z.string(),
  name: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  kind: z
    .enum(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "other"])
    .nullable()
    .optional(),
  status: z.enum(["pending", "in_progress", "completed", "failed"]).nullable().optional(),
  content: z.array(AcpToolCallContentSchema).nullable().optional(),
  locations: z.array(z.unknown()).nullable().optional(),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(),
  capabilities: z.record(z.string(), z.unknown()).nullable().optional(),
  _meta: MetaSchema,
};

const AcpToolCallUpdateObjectSchema = z.object(AcpToolCallUpdateFields).strict();

const AcpPlanEntrySchema = z
  .object({
    content: z.string(),
    priority: z.enum(["high", "medium", "low"]),
    status: z.enum(["pending", "in_progress", "completed"]),
    _meta: MetaSchema,
  })
  .strict();

const AcpUsageSchema = z
  .object({
    totalTokens: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative().nullable().optional(),
    outputTokens: z.number().int().nonnegative().nullable().optional(),
    thoughtTokens: z.number().int().nonnegative().nullable().optional(),
    cachedReadTokens: z.number().int().nonnegative().nullable().optional(),
    cachedWriteTokens: z.number().int().nonnegative().nullable().optional(),
    _meta: MetaSchema,
  })
  .strict();

const AcpSessionUpdateSchema = z.union([
  z
    .object({
      sessionUpdate: z.literal("state_update"),
      state: z.literal("running"),
      background: z.array(z.unknown()).nullable().optional(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("state_update"),
      state: z.literal("idle"),
      stopReason: z
        .enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled", "error"])
        .nullable()
        .optional(),
      background: z.array(z.unknown()).nullable().optional(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.enum(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk"]),
      messageId: z.string(),
      content: AcpContentBlockSchema,
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("tool_call_update"),
      ...AcpToolCallUpdateFields,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("terminal_output_chunk"),
      terminalId: z.string(),
      data: z.string(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("plan_update"),
      plan: z
        .object({
          type: z.literal("items"),
          planId: z.string(),
          entries: z.array(AcpPlanEntrySchema),
          _meta: MetaSchema,
        })
        .strict(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("plan_removed"),
      planId: z.string(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("subagent_update"),
      sessionId: z.string(),
      title: z.string().nullable().optional(),
      description: z.string().nullable().optional(),
      state: AcpStateUpdateSchema.nullable().optional(),
      cwd: z.string().nullable().optional(),
      additionalDirectories: z.array(z.string()).nullable().optional(),
      capabilities: z.record(z.string(), z.unknown()).nullable().optional(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("compaction_update"),
      compactionId: z.string(),
      status: z.enum(["in_progress", "completed", "failed"]).nullable().optional(),
      summary: z.array(AcpContentBlockSchema).nullable().optional(),
      error: z.string().nullable().optional(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("token_usage"),
      model: z.string().nullable().optional(),
      usage: AcpUsageSchema,
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("usage_update"),
      used: z.number().int().nonnegative().nullable().optional(),
      size: z.number().int().nonnegative().nullable().optional(),
      cost: z
        .object({
          amount: z.number(),
          currency: z.string(),
        })
        .strict()
        .nullable()
        .optional(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("available_commands_update"),
      availableCommands: z.array(
        z
          .object({
            name: z.string(),
            description: z.string(),
            input: z.object({ hint: z.string() }).strict().optional(),
          })
          .strict(),
      ),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("session_info_update"),
      title: z.string().nullable().optional(),
      updatedAt: z.string().nullable().optional(),
      _meta: MetaSchema,
    })
    .strict(),
  z
    .object({
      sessionUpdate: z.literal("replay_complete"),
      _meta: MetaSchema,
    })
    .strict(),
]);

const AcpSessionUpdateParamsSchema = z
  .object({
    sessionId: z.string(),
    update: AcpSessionUpdateSchema,
  })
  .strict();

const AcpRequestPermissionParamsSchema = z
  .object({
    sessionId: z.string(),
    title: z.string(),
    description: z.string().nullable().optional(),
    subject: z
      .object({
        type: z.literal("tool_call"),
        toolCall: AcpToolCallUpdateObjectSchema,
        _meta: MetaSchema,
      })
      .strict()
      .nullable()
      .optional(),
    options: z
      .array(
        z
          .object({
            optionId: z.string(),
            name: z.string(),
            kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]),
          })
          .strict(),
      )
      .min(1),
    _meta: MetaSchema,
  })
  .strict();

const AcpPromptResponseSchema = z
  .object({
    messageId: z.string(),
    _meta: MetaSchema,
  })
  .strict();

// --- Pi RPC (@earendil-works/pi-coding-agent rpc-types.ts & docs/json.md) ---

const PiUsageSchema = z
  .object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    totalTokens: z.number(),
    cost: z
      .object({
        input: z.number(),
        output: z.number(),
        cacheRead: z.number(),
        cacheWrite: z.number(),
        total: z.number(),
      })
      .strict(),
  })
  .strict();

const PiModelSchema = z
  .object({
    provider: z.string(),
    id: z.string(),
    name: z.string(),
    reasoning: z.boolean(),
  })
  .strict();

const PiSourceInfoSchema = z
  .object({
    path: z.string(),
    source: z.string(),
    scope: z.enum(["user", "project", "temporary"]),
    origin: z.enum(["package", "top-level"]),
    baseDir: z.string().optional(),
    changelogPath: z.string().optional(),
  })
  .strict();

const PiResponseSchema = z.union([
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.literal("get_state"),
      success: z.literal(true),
      data: z
        .object({
          model: PiModelSchema.optional(),
          thinkingLevel: z.string(),
          isStreaming: z.boolean(),
          isCompacting: z.boolean(),
          steeringMode: z.enum(["all", "one-at-a-time"]),
          followUpMode: z.enum(["all", "one-at-a-time"]),
          sessionFile: z.string().optional(),
          sessionId: z.string(),
          sessionName: z.string().optional(),
          autoCompactionEnabled: z.boolean(),
          messageCount: z.number().int().nonnegative(),
          pendingMessageCount: z.number().int().nonnegative(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.literal("get_available_models"),
      success: z.literal(true),
      data: z.object({ models: z.array(PiModelSchema) }).strict(),
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.literal("get_available_thinking_levels"),
      success: z.literal(true),
      data: z.object({ levels: z.array(z.string()) }).strict(),
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.literal("get_commands"),
      success: z.literal(true),
      data: z
        .object({
          commands: z.array(
            z
              .object({
                name: z.string(),
                description: z.string().optional(),
                source: z.enum(["extension", "prompt", "skill"]),
                sourceInfo: PiSourceInfoSchema,
              })
              .strict(),
          ),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.literal("get_entries"),
      success: z.literal(true),
      data: z
        .object({
          entries: z.array(z.record(z.string(), z.unknown())),
          leafId: z.string().nullable(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.literal("set_model"),
      success: z.literal(true),
      data: PiModelSchema,
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.enum(["set_thinking_level", "set_session_name", "abort", "abort_retry"]),
      success: z.literal(true),
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.enum(["prompt", "steer", "follow_up"]),
      success: z.literal(true),
      data: z.object({ disposition: z.enum(["started", "queued", "handled"]) }).strict(),
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.literal("clear_queue"),
      success: z.literal(true),
      data: z.object({ steering: z.array(z.string()), followUp: z.array(z.string()) }).strict(),
    })
    .strict(),
  z
    .object({
      id: z.string().optional(),
      type: z.literal("response"),
      command: z.string(),
      success: z.literal(false),
      error: z.string(),
    })
    .strict(),
]);

const PiWireRecordSchema = z.union([
  PiResponseSchema,
  z.object({ type: z.literal("agent_start") }).strict(),
  z
    .object({
      type: z.literal("agent_end"),
      messages: z.array(z.unknown()),
      willRetry: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal("agent_settled"), aborted: z.boolean() }).strict(),
  z
    .object({
      type: z.enum(["message_start", "message_end"]),
      message: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      type: z.literal("message_update"),
      usage: PiUsageSchema,
      assistantMessageEvent: z.discriminatedUnion("type", [
        z
          .object({
            type: z.enum(["text_delta", "thinking_delta"]),
            contentIndex: z.number().int().nonnegative(),
            delta: z.string(),
          })
          .strict(),
      ]),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool_execution_start"),
      toolCallId: z.string(),
      toolName: z.string(),
      args: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool_execution_update"),
      toolCallId: z.string(),
      toolName: z.string(),
      args: z.record(z.string(), z.unknown()),
      partialResult: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool_execution_end"),
      toolCallId: z.string(),
      toolName: z.string(),
      result: z.record(z.string(), z.unknown()),
      isError: z.boolean(),
      durationMs: z.number().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("queue_update"),
      steering: z.array(z.string()),
      followUp: z.array(z.string()),
    })
    .strict(),
  z
    .object({
      type: z.literal("compaction_start"),
      reason: z.enum(["manual", "threshold", "overflow"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("compaction_end"),
      reason: z.enum(["manual", "threshold", "overflow"]),
      result: z
        .object({
          summary: z.string(),
          firstKeptEntryId: z.string(),
          tokensBefore: z.number(),
          estimatedTokensAfter: z.number().optional(),
        })
        .strict()
        .optional(),
      aborted: z.boolean(),
      willRetry: z.boolean(),
      errorMessage: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("auto_retry_start"),
      attempt: z.number().int().positive(),
      maxAttempts: z.number().int().positive(),
      delayMs: z.number().nonnegative(),
      errorMessage: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("auto_retry_end"),
      success: z.boolean(),
      attempt: z.number().int().positive(),
      finalError: z.string().optional(),
    })
    .strict(),
  z.object({ type: z.literal("thinking_level_changed"), level: z.string() }).strict(),
  z.object({ type: z.literal("session_info_changed"), name: z.string().optional() }).strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("confirm"),
      title: z.string(),
      message: z.string(),
      timeout: z.number().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("setWidget"),
      widgetKey: z.string(),
      widgetLines: z.array(z.string()).optional(),
      widgetPlacement: z.enum(["aboveEditor", "belowEditor"]).optional(),
    })
    .strict(),
]);

describe("bridge fake peer upstream schema validation (UNH-103)", () => {
  test(`fake ACP v2 agent conforms strictly to pinned ${ACP_V2_PREVIEW_SCHEMA_TAG} schema`, async () => {
    expect(ACP_V2_PREVIEW_SCHEMA_TAG).toBe("schema-v2.0.0-beta.8");

    // Negative guard: undocumented `summary` on `subagent_update` must be rejected.
    expect(
      AcpSessionUpdateSchema.safeParse({
        sessionUpdate: "subagent_update",
        sessionId: "sub_1",
        state: { state: "idle", stopReason: "end_turn" },
        summary: "undocumented field",
      }).success,
    ).toBe(false);

    const proc = Bun.spawn(fakeAgentArgv(["--version", "2"]), {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const records: Record<string, unknown>[] = [];
    const responses = new Map<number, Record<string, unknown>>();
    let nextId = 1;
    let idleCount = 0;
    let replayCompleteCount = 0;

    const sendLine = (msg: object): void => {
      proc.stdin.write(`${JSON.stringify(msg)}\n`);
    };

    const call = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      const id = nextId++;
      sendLine({ jsonrpc: "2.0", id, method, params });
      const deadline = Date.now() + 5_000;
      while (!responses.has(id) && Date.now() < deadline) {
        await Bun.sleep(5);
      }
      const res = responses.get(id);
      if (res === undefined) {
        throw new Error(`Timed out waiting for ACP response to ${method}`);
      }
      return res.result;
    };

    const readerTask = (async () => {
      const splitter = new LfJsonlSplitter();
      for await (const chunk of proc.stdout) {
        for (const line of splitter.push(chunk)) {
          if (line.trim().length === 0) continue;
          const msg = JSON.parse(line) as Record<string, unknown>;
          records.push(msg);

          if (typeof msg.id === "number" && typeof msg.method !== "string") {
            responses.set(msg.id, msg);
          } else if (msg.method === "session/request_permission" && typeof msg.id === "number") {
            AcpRequestPermissionParamsSchema.parse(msg.params);
            sendLine({
              jsonrpc: "2.0",
              id: msg.id,
              result: { outcome: { outcome: "selected", optionId: "allow_once" } },
            });
          } else if (msg.method === "session/update") {
            const parsed = AcpSessionUpdateParamsSchema.parse(msg.params);
            if (parsed.update.sessionUpdate === "state_update" && parsed.update.state === "idle") {
              idleCount += 1;
            }
            if (parsed.update.sessionUpdate === "replay_complete") {
              replayCompleteCount += 1;
            }
          }
        }
      }
    })();

    try {
      await call("initialize", { protocolVersion: 2, clientCapabilities: {} });
      const created = (await call("session/new", { cwd: process.cwd() })) as { sessionId: string };
      const sessionId = created.sessionId;
      await call("session/list", {});
      await call("session/set_config_option", {
        sessionId,
        configId: "model",
        value: "fake-opus",
      });
      await call("session/set_title", { sessionId, title: "Schema Check" });

      const promptRes = await call("session/prompt", {
        sessionId,
        idempotencyKey: "idem_schema_1",
        prompt: [
          {
            type: "text",
            text: "validate [plan] [plan-remove] [subagent] [compaction] [tool-diff] [tool-diff-structured] [approval]",
          },
        ],
      });
      AcpPromptResponseSchema.parse(promptRes);

      const deadline = Date.now() + 5_000;
      while (idleCount < 1 && Date.now() < deadline) {
        await Bun.sleep(10);
      }
      expect(idleCount).toBe(1);

      await call("session/resume", { sessionId });
      expect(replayCompleteCount).toBe(1);
      await call("session/close", { sessionId });
    } finally {
      proc.stdin.end();
      await proc.exited;
      await readerTask;
    }

    const updateKinds = new Set(
      records
        .filter((r) => r.method === "session/update")
        .map((r) => (r.params as { update: { sessionUpdate: string } }).update.sessionUpdate),
    );
    expect(updateKinds.has("subagent_update")).toBe(true);
    expect(updateKinds.has("plan_update")).toBe(true);
    expect(updateKinds.has("plan_removed")).toBe(true);
    expect(updateKinds.has("compaction_update")).toBe(true);
    expect(updateKinds.has("tool_call_update")).toBe(true);
    expect(updateKinds.has("terminal_output_chunk")).toBe(true);
    expect(updateKinds.has("token_usage")).toBe(true);
    expect(updateKinds.has("usage_update")).toBe(true);
    expect(updateKinds.has("state_update")).toBe(true);
    expect(updateKinds.has("replay_complete")).toBe(true);
  });

  test("fake Pi RPC peer conforms strictly to pinned Pi RPC wire schema", async () => {
    const proc = Bun.spawn(fakePiPeerArgv(["--no-session"]), {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const records: Record<string, unknown>[] = [];
    const responses = new Map<string, Record<string, unknown>>();
    let settledCount = 0;
    let reqCounter = 1;

    const sendLine = (msg: object): void => {
      proc.stdin.write(`${JSON.stringify(msg)}\n`);
    };

    const call = async (cmd: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = `req_${reqCounter++}`;
      sendLine({ id, ...cmd });
      const deadline = Date.now() + 5_000;
      while (!responses.has(id) && Date.now() < deadline) {
        await Bun.sleep(5);
      }
      const res = responses.get(id);
      if (res === undefined) {
        throw new Error(`Timed out waiting for Pi RPC response to ${String(cmd.type)}`);
      }
      return res;
    };

    const readerTask = (async () => {
      const splitter = new LfJsonlSplitter();
      for await (const chunk of proc.stdout) {
        for (const line of splitter.push(chunk)) {
          if (line.trim().length === 0) continue;
          const rec = JSON.parse(line) as Record<string, unknown>;
          PiWireRecordSchema.parse(rec);
          records.push(rec);

          if (rec.type === "response" && typeof rec.id === "string") {
            responses.set(rec.id, rec);
          } else if (rec.type === "extension_ui_request" && rec.method === "confirm") {
            sendLine({
              type: "extension_ui_response",
              id: rec.id,
              confirmed: true,
            });
          } else if (rec.type === "agent_settled") {
            settledCount += 1;
          }
        }
      }
    })();

    try {
      await call({ type: "get_state" });
      await call({ type: "get_available_models" });
      await call({ type: "get_available_thinking_levels" });
      await call({ type: "get_commands" });
      await call({ type: "get_entries" });
      await call({ type: "set_model", provider: "openai", modelId: "gpt-5.4" });
      await call({ type: "set_thinking_level", level: "high" });
      await call({ type: "set_session_name", name: "Pi Schema Check" });
      await call({ type: "prompt", message: "/ping" });
      await call({
        type: "prompt",
        message: "validate [retry] [tool] [diff] [question] [compaction] [thinking]",
      });

      const deadline = Date.now() + 5_000;
      while (settledCount < 1 && Date.now() < deadline) {
        await Bun.sleep(10);
      }
      expect(settledCount).toBe(1);

      await call({ type: "steer", message: "queued steer" });
      await call({ type: "follow_up", message: "queued follow-up" });
      await call({ type: "clear_queue" });
      await call({ type: "abort" });
    } finally {
      proc.stdin.end();
      await proc.exited;
      await readerTask;
    }

    const recordTypes = new Set(records.map((r) => String(r.type)));
    expect(recordTypes.has("response")).toBe(true);
    expect(recordTypes.has("agent_start")).toBe(true);
    expect(recordTypes.has("agent_end")).toBe(true);
    expect(recordTypes.has("agent_settled")).toBe(true);
    expect(recordTypes.has("message_update")).toBe(true);
    expect(recordTypes.has("tool_execution_start")).toBe(true);
    expect(recordTypes.has("tool_execution_update")).toBe(true);
    expect(recordTypes.has("tool_execution_end")).toBe(true);
    expect(recordTypes.has("compaction_start")).toBe(true);
    expect(recordTypes.has("compaction_end")).toBe(true);
    expect(recordTypes.has("auto_retry_start")).toBe(true);
    expect(recordTypes.has("auto_retry_end")).toBe(true);
    expect(recordTypes.has("extension_ui_request")).toBe(true);
    expect(recordTypes.has("queue_update")).toBe(true);
  });
});
