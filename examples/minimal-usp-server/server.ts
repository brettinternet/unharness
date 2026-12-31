/**
 * Minimal runnable USP (`usp/1`) backend using `@unharness/protocol/server`.
 *
 * Run from the repository root:
 *   bun run --cwd apps/web build
 *   bun examples/minimal-usp-server/server.ts
 *
 * Open the printed `#pair=...` URL in your browser.
 * Type any prompt for a streamed reply, or type `approve` to test a content-bound approval card.
 *
 * Outside this monorepo, replace the relative imports below with:
 *   import { ... } from "@unharness/protocol";
 *   import { ... } from "@unharness/protocol/server";
 */

import { resolve } from "node:path";
import {
  HistoryQuerySchema,
  type InfoResponse,
  ReadCursorRequestSchema,
  ResolveApprovalsRequestSchema,
  SendMessageRequestSchema,
  USP_BASE_PATH,
  USP_PROTOCOL_VERSION,
} from "../../packages/protocol/src/index";
import {
  ApprovalManager,
  buildClearCookieHeader,
  createStaticBundleHandler,
  DeviceRegistry,
  formatPairingUrl,
  IdempotencyStore,
  jsonResponse,
  PROBLEM_JSON_CONTENT_TYPE,
  problemResponse,
  randomBase64Url,
  UspSessionHub,
} from "../../packages/protocol/src/server/index";

const PORT = Number(process.env.PORT ?? 4175);
const WEB_DIST_DIR = resolve(import.meta.dirname, "../../apps/web/dist");

const registry = new DeviceRegistry({ cookie: { secure: false } }); // Loopback dev only; use secure: true behind HTTPS
const idempotency = new IdempotencyStore();
const serveWeb = createStaticBundleHandler({ rootDir: WEB_DIST_DIR });

const approvals = new ApprovalManager({
  onRequested: (approval) => {
    hub.getSession(approval.session_id)?.appendDurable("approval.requested", approval);
  },
  onResolved: (resolved, approval) => {
    const session = hub.getSession(resolved.session_id);
    if (!session) {
      return;
    }
    session.appendDurable("approval.resolved", resolved);
    if (resolved.option_id === "allow_once") {
      session.appendDurable("message.created", {
        message_id: `msg_${randomBase64Url(8)}`,
        role: "assistant",
        origin: "user",
        parts: [{ type: "text", text: `Executed \`${approval.tool_name}\` with verified args.` }],
      });
    }
  },
});

const hub = new UspSessionHub({ approvals });
const mainSession = hub.createSession({ id: "main", title: "Minimal Agent", default: true });

// Seed one sample approval so both first-time visitors and the conformance suite see it immediately.
await hub.requestApproval({
  session_id: "main",
  tool_name: "calendar_create",
  title: "Create calendar event",
  args: { calendar: "Personal", title: "Dentist", start: "2026-04-20T15:00:00Z" },
  risk: "normal",
  expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  options: [
    { id: "allow_once", label: "Approve", kind: "allow_once" },
    { id: "deny", label: "Deny", kind: "reject_once" },
  ],
});

async function runAgentTurn(prompt: string): Promise<void> {
  const runId = `run_${randomBase64Url(8)}`;
  const messageId = `msg_${randomBase64Url(8)}`;
  mainSession.appendDurable("run.started", { run_id: runId, trigger: "user" });

  // Demonstrate a content-bound approval card when asked.
  if (prompt.trim().toLowerCase() === "approve") {
    await hub.requestApproval({
      session_id: "main",
      run_id: runId,
      tool_name: "calendar_create",
      title: "Create calendar event",
      args: { calendar: "Personal", title: "Dentist", start: "2026-04-20T15:00:00Z" },
      risk: "normal",
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      options: [
        { id: "allow_once", label: "Approve", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "reject_once" },
      ],
    });
    mainSession.appendDurable("run.finished", { run_id: runId, status: "completed" });
    return;
  }

  // Demonstrate a tool call collapsed into the thread's activity line.
  const toolId = `tool_${randomBase64Url(6)}`;
  mainSession.appendDurable("tool.started", {
    run_id: runId,
    tool_call_id: toolId,
    name: "echo_lookup",
    label: "Inspecting prompt",
    args_preview: "",
  });
  await Bun.sleep(150);
  mainSession.appendDurable("tool.completed", {
    run_id: runId,
    tool_call_id: toolId,
    status: "ok",
    summary: `${prompt.length} chars`,
  });

  // Stream live tokens, then commit one durable assistant message.
  const reply = `You said: **${prompt}**\n\nSend \`approve\` to try a content-bound approval card.`;
  for (const chunk of reply.match(/.{1,6}/g) ?? [reply]) {
    mainSession.emitTextDelta({ run_id: runId, message_id: messageId, delta: chunk });
    await Bun.sleep(20);
  }
  mainSession.appendDurable("message.created", {
    message_id: messageId,
    run_id: runId,
    role: "assistant",
    origin: "user",
    parts: [{ type: "text", text: reply }],
  });
  mainSession.appendDurable("run.finished", { run_id: runId, status: "completed" });
}

let baseUrl = `http://127.0.0.1:${PORT}`;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  async fetch(request) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    // Serve the built Unharness PWA same-origin with strict CSP headers.
    if (!pathname.startsWith(`${USP_BASE_PATH}/`)) {
      return (await serveWeb(request)) ?? new Response("Not Found", { status: 404 });
    }

    const route = pathname.slice(USP_BASE_PATH.length);

    // 1. Only unauthenticated USP route: POST /usp/v1/pair
    if (method === "POST" && route === "/pair") {
      const result = await registry.exchangePairingCode(await request.json().catch(() => null));
      if (!result.ok) {
        return new Response(JSON.stringify(result.problem), {
          status: result.status,
          headers: { "Content-Type": PROBLEM_JSON_CONTENT_TYPE },
        });
      }
      return jsonResponse(
        result.response,
        200,
        result.setCookieHeader ? { "Set-Cookie": result.setCookieHeader } : undefined,
      );
    }

    // All other /usp/v1/* routes fail closed unless authenticated.
    const auth = await registry.authenticateRequest(request, {
      requiredScope: null,
      allowedOrigins: [baseUrl],
    });
    if (!auth.ok) {
      return auth.response();
    }

    if (method === "GET" && route === "/info") {
      const info: InfoResponse = {
        protocol: USP_PROTOCOL_VERSION,
        backend_id: "minimal-example",
        display_name: "Minimal Example Agent",
        default_busy_mode: "steer",
        max_attachment_bytes: 10 * 1024 * 1024,
        scopes: [...auth.device.scopes],
        capabilities: {
          create_session: false,
          steer: false,
          follow_up: false,
          stop: false,
          approvals: true,
          batch_approvals: false,
          questions: false,
          artifacts: false,
          voice_stt: false,
          push: false,
        },
      };
      return jsonResponse(info);
    }

    if (method === "DELETE" && route === "/devices/current") {
      registry.revokeDevice(auth.device.device_id);
      return new Response(null, {
        status: 204,
        headers:
          auth.authMode === "cookie"
            ? { "Set-Cookie": buildClearCookieHeader({ secure: false }) }
            : undefined,
      });
    }

    if (method === "GET" && route === "/sessions") {
      if (!auth.device.scopes.includes("read")) {
        return problemResponse(403, "forbidden");
      }
      return jsonResponse({ sessions: hub.listSessions() });
    }

    if (method === "GET" && route === "/attention") {
      if (!auth.device.scopes.includes("read")) {
        return problemResponse(403, "forbidden");
      }
      return jsonResponse(hub.getAttention());
    }

    if (method === "GET" && route === "/events") {
      if (!auth.device.scopes.includes("read")) {
        return problemResponse(403, "forbidden");
      }
      return hub.openBackendStream({ signal: request.signal });
    }

    if (method === "POST" && route === "/approvals/resolve") {
      if (!auth.device.scopes.includes("approve")) {
        return problemResponse(403, "forbidden");
      }
      const parsed = ResolveApprovalsRequestSchema.safeParse(
        await request.json().catch(() => null),
      );
      if (!parsed.success) {
        return problemResponse(400, "invalid_request");
      }
      const exec = await idempotency.execute(
        { deviceId: auth.device.device_id, route, idempotencyKey: parsed.data.idempotency_key },
        parsed.data,
        () => approvals.resolveBatch(parsed.data, { resolvedBy: auth.device.device_id }),
      );
      if (exec.status === "conflict") {
        return new Response(JSON.stringify(exec.problem), {
          status: 409,
          headers: { "Content-Type": PROBLEM_JSON_CONTENT_TYPE },
        });
      }
      if (!exec.value.ok) {
        return new Response(JSON.stringify(exec.value.problem), {
          status: exec.value.status,
          headers: { "Content-Type": PROBLEM_JSON_CONTENT_TYPE },
        });
      }
      return jsonResponse({ results: exec.value.results });
    }

    const match = route.match(/^\/sessions\/([^/]+)\/(events|history|messages|read)$/);
    if (!match) {
      return problemResponse(404, "not_found");
    }
    const [, sessionId = "", action = ""] = match;
    const session = hub.getSession(sessionId);
    if (!session) {
      return problemResponse(404, "not_found");
    }

    if (method === "GET" && action === "events") {
      if (!auth.device.scopes.includes("read")) {
        return problemResponse(403, "forbidden");
      }
      return (
        hub.openSessionStream(sessionId, request.headers.get("last-event-id"), {
          signal: request.signal,
        }) ?? problemResponse(404, "not_found")
      );
    }

    if (method === "GET" && action === "history") {
      if (!auth.device.scopes.includes("read")) {
        return problemResponse(403, "forbidden");
      }
      const parsed = HistoryQuerySchema.safeParse({
        before_seq: url.searchParams.get("before_seq") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      });
      if (!parsed.success) {
        return problemResponse(400, "invalid_request");
      }
      return jsonResponse(session.getHistory(parsed.data));
    }

    if (method === "POST" && action === "read") {
      if (!auth.device.scopes.includes("read")) {
        return problemResponse(403, "forbidden");
      }
      const parsed = ReadCursorRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        return problemResponse(400, "invalid_request");
      }
      return jsonResponse({ read_seq: session.advanceReadCursor(parsed.data.seq) });
    }

    if (method === "POST" && action === "messages") {
      if (!auth.device.scopes.includes("send")) {
        return problemResponse(403, "forbidden");
      }
      const parsed = SendMessageRequestSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        return problemResponse(400, "invalid_request");
      }
      const exec = await idempotency.execute(
        { deviceId: auth.device.device_id, route, idempotencyKey: parsed.data.idempotency_key },
        parsed.data,
        () => {
          const messageId = `msg_${randomBase64Url(8)}`;
          const attachmentCount = parsed.data.attachments?.length ?? 0;
          const prompt =
            parsed.data.text && parsed.data.text.length > 0
              ? parsed.data.text
              : (parsed.data.option_ids?.join(", ") ??
                (attachmentCount > 0
                  ? `[${attachmentCount} attachment${attachmentCount === 1 ? "" : "s"}]`
                  : ""));
          session.appendDurable("message.created", {
            message_id: messageId,
            role: "user",
            origin: "user",
            parts: [{ type: "text", text: prompt }],
            idempotency_key: parsed.data.idempotency_key,
          });
          void runAgentTurn(prompt);
          return { message_id: messageId, disposition: "started" as const };
        },
      );
      if (exec.status === "conflict") {
        return new Response(JSON.stringify(exec.problem), {
          status: 409,
          headers: { "Content-Type": PROBLEM_JSON_CONTENT_TYPE },
        });
      }
      return jsonResponse(exec.value, 202);
    }

    return problemResponse(404, "not_found");
  },
});

baseUrl = `http://127.0.0.1:${server.port}`;

const pair = await registry.mintPairingCode();
console.log(`Minimal USP server listening at ${baseUrl}`);
console.log(`Open to pair (90s): ${formatPairingUrl(baseUrl, pair.code)}`);
