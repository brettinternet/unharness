#!/usr/bin/env bun
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
}

interface StoredFakeSession {
  id: string;
  cwd: string;
  title: string;
  updatedAt: string;
  closed: boolean;
  mode: string;
  model: string;
  thinkingLevel: string;
  fast: boolean;
  cumulativeCostUsd: number;
  seenIdempotencyKeys: Record<string, string>;
  messages: StoredMessage[];
}

interface FakeState {
  sessions: Record<string, StoredFakeSession>;
  lastClientCapabilities?: unknown;
  closedSessionIds: string[];
}

function parseFlags(argv: readonly string[]): {
  maxVersion: 1 | 2;
  rejectV2: boolean;
  stateFile?: string;
  defaultMode: string;
  legacyModes: boolean;
} {
  let maxVersion: 1 | 2 = 2;
  let rejectV2 = false;
  let stateFile: string | undefined;
  let defaultMode = "default";
  let legacyModes = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version") {
      const val = argv[++i];
      maxVersion = val === "1" ? 1 : 2;
    } else if (arg === "--reject-v2") {
      rejectV2 = true;
      maxVersion = 1;
    } else if (arg === "--state-file") {
      stateFile = argv[++i];
    } else if (arg === "--default-mode") {
      defaultMode = argv[++i] ?? "default";
    } else if (arg === "--legacy-modes") {
      legacyModes = true;
    }
  }
  return { maxVersion, rejectV2, stateFile, defaultMode, legacyModes };
}

const flags = parseFlags(process.argv.slice(2));
let negotiatedVersion: 1 | 2 = flags.maxVersion;
let nextReqId = 1000;
const instanceTag = randomUUID().slice(0, 8);
let seqCounter = 1;
const nextId = (prefix: string) => `${prefix}_${instanceTag}_${seqCounter++}`;
const pendingClientRequests = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (e: Error) => void }
>();
const activeCancels = new Map<string, { cancelled: boolean }>();

function loadState(): FakeState {
  if (flags.stateFile !== undefined && existsSync(flags.stateFile)) {
    try {
      return JSON.parse(readFileSync(flags.stateFile, "utf8")) as FakeState;
    } catch {
      // Fall through to empty state
    }
  }
  return { sessions: {}, closedSessionIds: [] };
}

const state = loadState();

function saveState(): void {
  if (flags.stateFile !== undefined) {
    writeFileSync(flags.stateFile, JSON.stringify(state, null, 2), "utf8");
  }
}

function send(msg: object): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id: string | number, result: unknown): void {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id: string | number, code: number, message: string, data?: unknown): void {
  send({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } });
}

function notify(method: string, params: unknown): void {
  send({ jsonrpc: "2.0", method, params });
}

function sessionUpdate(sessionId: string, update: Record<string, unknown>): void {
  notify("session/update", { sessionId, update });
}

function requestClient(method: string, params: unknown): Promise<unknown> {
  const id = nextReqId++;
  return new Promise((resolve, reject) => {
    pendingClientRequests.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

function buildConfigOptions(session: StoredFakeSession): unknown[] {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: session.model,
      options: [
        { value: "fake-sonnet", name: "Fake Sonnet" },
        { value: "fake-opus", name: "Fake Opus" },
      ],
    },
    {
      id: "thinking_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: session.thinkingLevel,
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
      ],
    },
    {
      id: "mode",
      name: "Permission Mode",
      category: "mode",
      type: "select",
      currentValue: session.mode,
      options: [
        { value: "default", name: "Ask before tools" },
        { value: "plan", name: "Plan only" },
        { value: "auto", name: "Auto-approve" },
      ],
    },
    {
      id: "fast",
      name: "Fast Mode",
      category: "speed",
      type: "boolean",
      currentValue: session.fast,
    },
  ];
}

function buildLegacyModes(session: StoredFakeSession): unknown {
  return {
    currentModeId: session.mode,
    availableModes: [
      { id: "default", name: "Ask before tools" },
      { id: "plan", name: "Plan only" },
      { id: "auto", name: "Auto-approve" },
    ],
  };
}

function getDefaultCommands(): unknown[] {
  return [
    { name: "review", description: "Review local changes", input: { hint: "[path]" } },
    { name: "compact", description: "Compact conversation context" },
  ];
}

async function runTurn(
  session: StoredFakeSession,
  promptText: string,
): Promise<{
  stopReason: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedReadTokens?: number;
    cachedWriteTokens?: number;
    costUsd?: number;
  };
}> {
  const cancelToken = { cancelled: false };
  activeCancels.set(session.id, cancelToken);

  const userMsgId = nextId("fake_u");
  session.messages.push({ id: userMsgId, role: "user", text: promptText });
  session.updatedAt = new Date().toISOString();
  saveState();

  if (negotiatedVersion === 2) {
    sessionUpdate(session.id, { sessionUpdate: "state_update", state: "running" });
  }

  if (promptText.includes("[crash]")) {
    process.stderr.write("simulated agent crash\n");
    process.exit(42);
  }

  if (promptText.includes("[signout]")) {
    notify("auth/status_update", {
      authenticated: false,
      status: "signed_out",
      message: "Session expired — please sign in again",
      hint: "Run `fake-agent login` on the bridge host.",
    });
    const out = { stopReason: "error", usage: { inputTokens: 10, outputTokens: 0 } };
    if (negotiatedVersion === 2) {
      sessionUpdate(session.id, {
        sessionUpdate: "token_usage",
        model: session.model,
        usage: {
          totalTokens: out.usage.inputTokens + out.usage.outputTokens,
          inputTokens: out.usage.inputTokens,
          outputTokens: out.usage.outputTokens,
        },
      });
      sessionUpdate(session.id, {
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: out.stopReason,
      });
    }
    return out;
  }

  if (promptText.includes("[quota]")) {
    notify("quota/status", {
      exceeded: true,
      status: "exceeded",
      provider: "fake-provider",
      pool: "pro-5h",
      reason: "5-hour quota pool exhausted",
      resetAt: new Date(Date.now() + 300_000).toISOString(),
    });
    // Wait until cancelled
    while (!cancelToken.cancelled) {
      await Bun.sleep(25);
    }
    notify("quota/status", { exceeded: false, status: "ok" });
    const out = { stopReason: "cancelled", usage: { inputTokens: 10, outputTokens: 0 } };
    if (negotiatedVersion === 2) {
      sessionUpdate(session.id, {
        sessionUpdate: "token_usage",
        model: session.model,
        usage: {
          totalTokens: out.usage.inputTokens + out.usage.outputTokens,
          inputTokens: out.usage.inputTokens,
          outputTokens: out.usage.outputTokens,
        },
      });
      sessionUpdate(session.id, {
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: out.stopReason,
      });
    }
    return out;
  }

  if (promptText.includes("[probe-fs]")) {
    let probeReply = "fs_allowed";
    try {
      await requestClient("fs/read_text_file", { path: "/etc/passwd" });
    } catch (err) {
      probeReply = `fs_rejected:${err instanceof Error ? err.message : String(err)}`;
    }
    const assistantId = nextId("fake_a");
    sessionUpdate(session.id, {
      sessionUpdate: "agent_message_chunk",
      messageId: assistantId,
      content: { type: "text", text: probeReply },
    });
    session.messages.push({ id: assistantId, role: "assistant", text: probeReply });
    saveState();
    const out = { stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 8 } };
    if (negotiatedVersion === 2) {
      sessionUpdate(session.id, {
        sessionUpdate: "token_usage",
        model: session.model,
        usage: {
          totalTokens: out.usage.inputTokens + out.usage.outputTokens,
          inputTokens: out.usage.inputTokens,
          outputTokens: out.usage.outputTokens,
        },
      });
      sessionUpdate(session.id, {
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: out.stopReason,
      });
    }
    return out;
  }

  if (promptText.includes("[plan]")) {
    if (negotiatedVersion === 2) {
      sessionUpdate(session.id, {
        sessionUpdate: "plan_update",
        plan: {
          type: "items",
          planId: "plan_fake_1",
          entries: [
            { content: "Inspect repository", status: "completed", priority: "high" },
            { content: "Apply patch", status: "in_progress", priority: "high" },
            { content: "Run tests", status: "pending", priority: "medium" },
          ],
        },
      });
    } else {
      sessionUpdate(session.id, {
        sessionUpdate: "plan_update",
        planId: "plan_fake_1",
        title: "Implementation Plan",
        entries: [
          { id: "p1", content: "Inspect repository", status: "completed", priority: "high" },
          { id: "p2", content: "Apply patch", status: "in_progress", priority: "high" },
          { id: "p3", content: "Run tests", status: "pending", priority: "medium" },
        ],
      });
    }
    if (promptText.includes("[plan-remove]")) {
      await Bun.sleep(10);
      sessionUpdate(session.id, {
        sessionUpdate: "plan_removed",
        planId: "plan_fake_1",
      });
    }
  }

  if (promptText.includes("[subagent]")) {
    if (negotiatedVersion === 2) {
      sessionUpdate(session.id, {
        sessionUpdate: "subagent_update",
        sessionId: "sub_1",
        title: "Explorer",
        description: "Scan config files",
        state: { state: "running" },
      });
      await Bun.sleep(15);
      sessionUpdate(session.id, {
        sessionUpdate: "subagent_update",
        sessionId: "sub_1",
        state: { state: "idle", stopReason: "end_turn" },
      });
      // Duplicate idle snapshot must be ignored idempotently per ACP v2
      sessionUpdate(session.id, {
        sessionUpdate: "subagent_update",
        sessionId: "sub_1",
        state: { state: "idle", stopReason: "end_turn" },
      });
    } else {
      sessionUpdate(session.id, {
        sessionUpdate: "subagent_update",
        subagentId: "sub_1",
        title: "Explorer",
        task: "Scan config files",
        status: "running",
      });
      await Bun.sleep(15);
      sessionUpdate(session.id, {
        sessionUpdate: "subagent_update",
        subagentId: "sub_1",
        title: "Explorer",
        status: "completed",
        summary: "Found 2 config files",
      });
    }
  }

  if (promptText.includes("[compaction]")) {
    if (negotiatedVersion === 2) {
      sessionUpdate(session.id, {
        sessionUpdate: "compaction_update",
        compactionId: nextId("cmp"),
        status: "completed",
        summary: [{ type: "text", text: "Compacted 12 earlier turns" }],
      });
    } else {
      sessionUpdate(session.id, {
        sessionUpdate: "compaction_update",
        id: nextId("cmp"),
        summary: "Compacted 12 earlier turns",
      });
    }
  }

  if (promptText.includes("[tool-diff]")) {
    const tcId = nextId("tc");
    // Initial pending stub with empty rawInput (real ACP v2 behavior)
    sessionUpdate(session.id, {
      sessionUpdate: "tool_call_update",
      toolCallId: tcId,
      name: "edit_file",
      title: "Edit file",
      status: "pending",
      rawInput: {},
    });
    await Bun.sleep(10);
    // Incremental upsert with real rawInput and updated title
    sessionUpdate(session.id, {
      sessionUpdate: "tool_call_update",
      toolCallId: tcId,
      title: "Edit src/hello.ts",
      status: "in_progress",
      rawInput: { path: "src/hello.ts", line: 1 },
    });
    if (negotiatedVersion === 2) {
      sessionUpdate(session.id, {
        sessionUpdate: "terminal_output_chunk",
        terminalId: tcId,
        data: Buffer.from("\x1b[32mApplied patch to src/hello.ts\x1b[0m\n", "utf8").toString(
          "base64",
        ),
      });
    } else {
      sessionUpdate(session.id, {
        sessionUpdate: "terminal_output_chunk",
        toolCallId: tcId,
        output: "\x1b[32mApplied patch to src/hello.ts\x1b[0m\n",
      });
    }
    const diffContent =
      negotiatedVersion === 2
        ? [
            {
              type: "diff",
              changes: [{ operation: "modify", path: "src/hello.ts", fileType: "text" }],
              patch: {
                format: "git_patch",
                text: '--- a/src/hello.ts\n+++ b/src/hello.ts\n@@ -1 +1 @@\n-export const greeting = "old";\n+export const greeting = "hello";',
              },
            },
          ]
        : [
            {
              type: "diff",
              path: "src/hello.ts",
              oldText: 'export const greeting = "old";',
              newText: 'export const greeting = "hello";',
            },
          ];
    sessionUpdate(session.id, {
      sessionUpdate: "tool_call_update",
      toolCallId: tcId,
      status: "completed",
      content: diffContent,
      ...(negotiatedVersion === 2
        ? { rawOutput: "Updated src/hello.ts" }
        : { summary: "Updated src/hello.ts" }),
    });
  }

  if (promptText.includes("[tool-diff-structured]")) {
    const tcId = nextId("tc_struct");
    sessionUpdate(session.id, {
      sessionUpdate: "tool_call_update",
      toolCallId: tcId,
      name: "rename_file",
      title: "Move src/old.ts to src/new.ts",
      status: "in_progress",
    });
    await Bun.sleep(5);
    sessionUpdate(session.id, {
      sessionUpdate: "tool_call_update",
      toolCallId: tcId,
      status: "completed",
      content: [
        {
          type: "diff",
          changes: [{ operation: "move", oldPath: "src/old.ts", path: "src/new.ts" }],
          patch: null,
        },
      ],
      ...(negotiatedVersion === 2
        ? { rawOutput: "Moved src/old.ts to src/new.ts" }
        : { summary: "Moved src/old.ts to src/new.ts" }),
    });
  }

  let approvalSummary = "";
  if (promptText.includes("[approval]")) {
    const tcId = nextId("tc_appr");
    // Stub with empty rawInput, then patch with real rawInput before permission request
    sessionUpdate(session.id, {
      sessionUpdate: "tool_call_update",
      toolCallId: tcId,
      ...(negotiatedVersion === 2 ? { name: "bash" } : { toolName: "bash" }),
      kind: "execute",
      title: "Run shell command",
      status: "pending",
      rawInput: {},
    });
    sessionUpdate(session.id, {
      sessionUpdate: "tool_call_update",
      toolCallId: tcId,
      title: "Run bun test",
      status: "pending",
      rawInput: { command: "bun test", cwd: session.cwd },
    });
    const permRes = (await requestClient(
      "session/request_permission",
      negotiatedVersion === 2
        ? {
            sessionId: session.id,
            title: "Allow running bun test?",
            subject: {
              type: "tool_call",
              toolCall: {
                toolCallId: tcId,
                name: "bash",
                kind: "execute",
                title: "Run bun test",
              },
            },
            options: [
              { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
              { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
              { optionId: "reject_once", name: "Deny", kind: "reject_once" },
              { optionId: "reject_always", name: "Never allow", kind: "reject_always" },
            ],
          }
        : {
            sessionId: session.id,
            title: "Allow running bun test?",
            toolCall: {
              toolCallId: tcId,
              toolName: "bash",
              kind: "execute",
              title: "Run bun test",
            },
            options: [
              { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
              { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
              { optionId: "reject_once", name: "Deny", kind: "reject_once" },
              { optionId: "reject_always", name: "Never allow", kind: "reject_always" },
            ],
          },
    )) as { outcome?: { outcome?: string; optionId?: string } } | undefined;

    const chosen = permRes?.outcome?.optionId ?? permRes?.outcome?.outcome ?? "cancelled";
    approvalSummary = ` [permission:${chosen}]`;
    sessionUpdate(session.id, {
      sessionUpdate: "tool_call_update",
      toolCallId: tcId,
      status: chosen.startsWith("allow") ? "completed" : "failed",
      ...(negotiatedVersion === 2
        ? { rawOutput: `Permission outcome: ${chosen}` }
        : { summary: `Permission outcome: ${chosen}` }),
    });
  }

  let questionSummary = "";
  const multiQuestion = promptText.includes("[multi-question]");
  if (multiQuestion || promptText.includes("[question]")) {
    const qRes = (await requestClient("elicitation/create", {
      elicitationId: nextId("elicit"),
      message: "Which target environment?",
      options: [
        { id: "staging", label: "Staging" },
        { id: "prod", label: "Production" },
      ],
      ...(multiQuestion ? { multiSelect: true } : {}),
    })) as { action?: string; content?: { answer?: string | string[] } } | undefined;
    questionSummary = ` [answer:${qRes?.content?.answer ?? qRes?.action ?? "none"}]`;
  }

  if (promptText.includes("[slow]")) {
    for (let i = 0; i < 20; i += 1) {
      if (cancelToken.cancelled) {
        const out = { stopReason: "cancelled", usage: { inputTokens: 15, outputTokens: 2 } };
        if (negotiatedVersion === 2) {
          sessionUpdate(session.id, {
            sessionUpdate: "token_usage",
            model: session.model,
            usage: {
              totalTokens: out.usage.inputTokens + out.usage.outputTokens,
              inputTokens: out.usage.inputTokens,
              outputTokens: out.usage.outputTokens,
            },
          });
          sessionUpdate(session.id, {
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: out.stopReason,
          });
        }
        return out;
      }
      await Bun.sleep(25);
    }
  }

  if (cancelToken.cancelled) {
    const out = { stopReason: "cancelled", usage: { inputTokens: 15, outputTokens: 0 } };
    if (negotiatedVersion === 2) {
      sessionUpdate(session.id, {
        sessionUpdate: "token_usage",
        model: session.model,
        usage: {
          totalTokens: out.usage.inputTokens + out.usage.outputTokens,
          inputTokens: out.usage.inputTokens,
          outputTokens: out.usage.outputTokens,
        },
      });
      sessionUpdate(session.id, {
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: out.stopReason,
      });
    }
    return out;
  }

  const assistantId = nextId("fake_a");
  sessionUpdate(session.id, {
    sessionUpdate: "agent_thought_chunk",
    messageId: assistantId,
    content: { type: "text", text: "Thinking through request." },
  });

  const replyText = `Fake ACP v${negotiatedVersion} reply (mode=${session.mode}, model=${session.model}): ${promptText}${approvalSummary}${questionSummary}`;
  const mid = Math.max(1, Math.floor(replyText.length / 2));
  sessionUpdate(session.id, {
    sessionUpdate: "agent_message_chunk",
    messageId: assistantId,
    content: { type: "text", text: replyText.slice(0, mid) },
  });
  await Bun.sleep(5);
  sessionUpdate(session.id, {
    sessionUpdate: "agent_message_chunk",
    messageId: assistantId,
    content: { type: "text", text: replyText.slice(mid) },
  });

  session.messages.push({ id: assistantId, role: "assistant", text: replyText });
  session.updatedAt = new Date().toISOString();
  session.cumulativeCostUsd = Number(((session.cumulativeCostUsd ?? 0) + 0.0012).toFixed(6));
  saveState();

  const out = {
    stopReason: "end_turn",
    usage: {
      inputTokens: 24,
      outputTokens: 16,
      cachedReadTokens: 12,
      cachedWriteTokens: 4,
      ...(negotiatedVersion === 1 ? { costUsd: 0.0012 } : {}),
    },
  };
  if (negotiatedVersion === 2) {
    sessionUpdate(session.id, {
      sessionUpdate: "token_usage",
      model: session.model,
      usage: {
        totalTokens: out.usage.inputTokens + out.usage.outputTokens,
        inputTokens: out.usage.inputTokens,
        outputTokens: out.usage.outputTokens,
        cachedReadTokens: out.usage.cachedReadTokens,
        cachedWriteTokens: out.usage.cachedWriteTokens,
      },
    });
    sessionUpdate(session.id, {
      sessionUpdate: "usage_update",
      used: 40,
      size: 200000,
      cost: { amount: session.cumulativeCostUsd, currency: "USD" },
    });
    sessionUpdate(session.id, {
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: out.stopReason,
    });
  }
  return out;
}

async function handleRequest(
  id: string | number,
  method: string,
  params: Record<string, unknown>,
): Promise<void> {
  switch (method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "number" ? params.protocolVersion : 1;
      state.lastClientCapabilities = params.clientCapabilities;
      saveState();
      if (requested >= 2 && flags.rejectV2) {
        sendError(id, -32602, "Unsupported protocolVersion: 2");
        return;
      }
      negotiatedVersion = requested >= 2 && flags.maxVersion === 2 ? 2 : 1;
      sendResult(id, {
        protocolVersion: negotiatedVersion,
        agentInfo: { name: "fake-acp-agent", version: "1.0.0" },
        agentCapabilities: {
          loadSession: true,
          sessionList: true,
        },
      });
      return;
    }

    case "session/new": {
      const cwd = typeof params.cwd === "string" ? params.cwd : process.cwd();
      const sessionId = nextId("fake_sess");
      const session: StoredFakeSession = {
        id: sessionId,
        cwd,
        title: "Fake ACP Session",
        updatedAt: new Date().toISOString(),
        closed: false,
        mode: flags.defaultMode,
        model: "fake-sonnet",
        thinkingLevel: "medium",
        fast: false,
        cumulativeCostUsd: 0,
        seenIdempotencyKeys: {},
        messages: [],
      };
      state.sessions[sessionId] = session;
      saveState();
      sendResult(id, {
        sessionId,
        ...(flags.legacyModes
          ? { modes: buildLegacyModes(session) }
          : { configOptions: buildConfigOptions(session) }),
        availableCommands: getDefaultCommands(),
      });
      sessionUpdate(sessionId, {
        sessionUpdate: "available_commands_update",
        availableCommands: getDefaultCommands(),
      });
      return;
    }

    case "session/list": {
      const cwdFilter = typeof params.cwd === "string" ? params.cwd : undefined;
      const sessions = Object.values(state.sessions)
        .filter((s) => !s.closed && (cwdFilter === undefined || s.cwd === cwdFilter))
        .map((s) => ({
          sessionId: s.id,
          cwd: s.cwd,
          title: s.title,
          updatedAt: s.updatedAt,
        }));
      sendResult(id, { sessions });
      return;
    }

    case "session/load":
    case "session/resume": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const session = state.sessions[sessionId];
      if (session === undefined) {
        sendError(id, -32004, `Session not found: ${sessionId}`);
        return;
      }
      const replayFrom = typeof params.replayFrom === "string" ? params.replayFrom : undefined;
      let startIdx = 0;
      if (method === "session/resume" && replayFrom !== undefined) {
        const idx = session.messages.findIndex((m) => m.id === replayFrom);
        if (idx !== -1) {
          startIdx = idx + 1;
        }
      }

      const toReplay = session.messages.slice(startIdx);
      for (const msg of toReplay) {
        sessionUpdate(sessionId, {
          sessionUpdate: msg.role === "user" ? "user_message_chunk" : "agent_message_chunk",
          messageId: msg.id,
          content: { type: "text", text: msg.text },
        });
      }

      if (method === "session/resume") {
        if (negotiatedVersion === 2) {
          sessionUpdate(sessionId, {
            sessionUpdate: "replay_complete",
          });
        } else {
          const lastMsg = session.messages[session.messages.length - 1];
          sessionUpdate(sessionId, {
            sessionUpdate: "replay_complete",
            lastMessageId: lastMsg?.id,
          });
        }
      }

      sendResult(id, {
        sessionId,
        ...(flags.legacyModes
          ? { modes: buildLegacyModes(session) }
          : { configOptions: buildConfigOptions(session) }),
        availableCommands: getDefaultCommands(),
      });
      return;
    }

    case "session/set_config_option": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const session = state.sessions[sessionId];
      if (session === undefined) {
        sendError(id, -32004, `Session not found: ${sessionId}`);
        return;
      }
      const configId = typeof params.configId === "string" ? params.configId : "";
      if (configId === "model" && typeof params.value === "string") {
        session.model = params.value;
      } else if (configId === "thinking_level" && typeof params.value === "string") {
        session.thinkingLevel = params.value;
      } else if (configId === "mode" && typeof params.value === "string") {
        session.mode = params.value;
      } else if (configId === "fast" && typeof params.value === "boolean") {
        session.fast = params.value;
      } else {
        sendError(id, -32602, `Unknown or invalid config option: ${configId}`);
        return;
      }
      saveState();
      const updated = buildConfigOptions(session);
      sendResult(id, { configOptions: updated });
      return;
    }

    case "session/set_mode": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const session = state.sessions[sessionId];
      if (session === undefined) {
        sendError(id, -32004, `Session not found: ${sessionId}`);
        return;
      }
      if (typeof params.modeId === "string") {
        session.mode = params.modeId;
        saveState();
      }
      sendResult(id, { currentModeId: session.mode });
      sessionUpdate(sessionId, {
        sessionUpdate: "current_mode_update",
        currentModeId: session.mode,
      });
      return;
    }

    case "session/set_title": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const session = state.sessions[sessionId];
      if (session === undefined) {
        sendError(id, -32004, `Session not found: ${sessionId}`);
        return;
      }
      if (typeof params.title === "string" && params.title.trim().length > 0) {
        session.title = params.title.trim();
        saveState();
        sessionUpdate(sessionId, {
          sessionUpdate: "session_info_update",
          title: session.title,
        });
      }
      sendResult(id, { ok: true });
      return;
    }

    case "session/close": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const session = state.sessions[sessionId];
      if (session !== undefined) {
        session.closed = true;
      }
      if (!state.closedSessionIds.includes(sessionId)) {
        state.closedSessionIds.push(sessionId);
      }
      saveState();
      sendResult(id, { ok: true });
      return;
    }

    case "session/prompt": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const session = state.sessions[sessionId];
      if (session === undefined) {
        sendError(id, -32004, `Session not found: ${sessionId}`);
        return;
      }
      const promptArr = Array.isArray(params.prompt) ? params.prompt : [];
      const text = promptArr
        .map((p) =>
          typeof p === "object" && p !== null && typeof (p as { text?: unknown }).text === "string"
            ? (p as { text: string }).text
            : "",
        )
        .join("\n");

      if (negotiatedVersion === 2) {
        const idempotencyKey =
          typeof params.idempotencyKey === "string" && params.idempotencyKey.length > 0
            ? params.idempotencyKey
            : undefined;
        session.seenIdempotencyKeys ??= {};
        if (
          idempotencyKey !== undefined &&
          session.seenIdempotencyKeys[idempotencyKey] !== undefined
        ) {
          sendResult(id, {
            messageId: session.seenIdempotencyKeys[idempotencyKey],
          });
          return;
        }
        const messageId = nextId("fake_prompt");
        if (idempotencyKey !== undefined) {
          session.seenIdempotencyKeys[idempotencyKey] = messageId;
          saveState();
        }
        // ACP v2 acknowledges immediately and streams state_update asynchronously
        sendResult(id, { messageId });
        void runTurn(session, text);
      } else {
        // ACP v1 blocks until turn finishes
        const out = await runTurn(session, text);
        sendResult(id, out);
      }
      return;
    }

    case "tool_call/cancel": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const token = activeCancels.get(sessionId);
      if (token !== undefined) {
        token.cancelled = true;
      }
      sendResult(id, { ok: true });
      return;
    }

    default:
      sendError(id, -32601, `Method not found: ${method}`);
  }
}

function handleLine(line: string): void {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return;
  }
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }

  const hasId = typeof msg.id === "string" || typeof msg.id === "number";
  const hasMethod = typeof msg.method === "string";

  if (hasId && !hasMethod) {
    const id = Number(msg.id);
    const pending = pendingClientRequests.get(id);
    if (pending !== undefined) {
      pendingClientRequests.delete(id);
      if (typeof msg.error === "object" && msg.error !== null) {
        const errObj = msg.error as Record<string, unknown>;
        pending.reject(new Error(typeof errObj.message === "string" ? errObj.message : "error"));
      } else {
        pending.resolve(msg.result);
      }
    }
    return;
  }

  if (hasId && hasMethod) {
    const params =
      typeof msg.params === "object" && msg.params !== null
        ? (msg.params as Record<string, unknown>)
        : {};
    void handleRequest(msg.id as string | number, msg.method as string, params);
    return;
  }

  if (!hasId && hasMethod && msg.method === "session/cancel") {
    const params =
      typeof msg.params === "object" && msg.params !== null
        ? (msg.params as Record<string, unknown>)
        : {};
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const token = activeCancels.get(sessionId);
    if (token !== undefined) {
      token.cancelled = true;
    }
  }
}

// Read line-delimited JSON-RPC from stdin
const decoder = new TextDecoder();
let buffer = "";
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  let idx = buffer.indexOf("\n");
  while (idx !== -1) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    handleLine(line);
    idx = buffer.indexOf("\n");
  }
}
buffer += decoder.decode();
if (buffer.trim().length > 0) {
  handleLine(buffer);
}
