import type { LiveProviderAction } from "../provider";

export interface AdapterWebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(
    type: "close",
    listener: (event: { code?: number; reason?: string }) => void,
  ): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
}

export type AdapterWebSocketFactory = (
  url: string,
  options: { headers: Record<string, string> },
) => AdapterWebSocketLike;

export function defaultCreateWebSocket(
  url: string,
  options: { headers: Record<string, string> },
): AdapterWebSocketLike {
  // Bun's WebSocket constructor accepts `{ headers }` as its second argument.
  const WS = WebSocket as unknown as new (
    url: string,
    opts?: { headers?: Record<string, string> },
  ) => AdapterWebSocketLike;
  return new WS(url, { headers: options.headers });
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function parseProviderAction(name: string, rawArgs: unknown): LiveProviderAction | null {
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === "string" && rawArgs.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawArgs) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (rawArgs !== null && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    args = rawArgs as Record<string, unknown>;
  }

  switch (name) {
    case "delegate": {
      const task = typeof args.task === "string" ? args.task.trim() : "";
      if (task.length === 0) return null;
      const mode =
        args.mode === "steer" || args.mode === "follow_up" || args.mode === "auto"
          ? args.mode
          : undefined;
      return { kind: "delegate", task, ...(mode !== undefined ? { mode } : {}) };
    }
    case "steer": {
      const task = typeof args.task === "string" ? args.task.trim() : "";
      if (task.length === 0) return null;
      return { kind: "steer", task };
    }
    case "status":
      return { kind: "status" };
    case "cancel_current":
      return { kind: "cancel_current" };
    case "cancel_subagent":
      return {
        kind: "cancel_subagent",
        ...(typeof args.subagent_id === "string"
          ? { subagentId: args.subagent_id }
          : typeof args.subagentId === "string"
            ? { subagentId: args.subagentId }
            : {}),
      };
    case "answer_question": {
      const questionId =
        typeof args.question_id === "string"
          ? args.question_id
          : typeof args.questionId === "string"
            ? args.questionId
            : "";
      const answer = typeof args.answer === "string" ? args.answer : "";
      if (questionId.length === 0 || answer.length === 0) return null;
      const optionId =
        typeof args.option_id === "string"
          ? args.option_id
          : typeof args.optionId === "string"
            ? args.optionId
            : undefined;
      return {
        kind: "answer_question",
        questionId,
        answer,
        ...(optionId !== undefined ? { optionId } : {}),
      };
    }
    case "take_composer_draft": {
      const reason =
        typeof args.reason === "string" && args.reason.trim().length > 0
          ? args.reason.trim()
          : undefined;
      return {
        kind: "take_composer_draft",
        ...(reason !== undefined ? { reason } : {}),
      };
    }
    case "approve":
      return {
        kind: "approve",
        ...(typeof args.approval_id === "string"
          ? { approvalId: args.approval_id }
          : typeof args.approvalId === "string"
            ? { approvalId: args.approvalId }
            : {}),
      };
    default:
      return null;
  }
}

export function waitForSocketOpen(ws: AdapterWebSocketLike, signal?: AbortSignal): Promise<void> {
  if (ws.readyState === 1) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve();
    };
    const onAbort = () => {
      try {
        ws.close(1000, "aborted");
      } catch {
        // Ignore
      }
      finish(new Error("WebSocket connection aborted"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    ws.addEventListener("open", () => finish());
    ws.addEventListener("error", () => finish(new Error("WebSocket connection failed")));
    ws.addEventListener("close", (ev) =>
      finish(new Error(`WebSocket closed before open (code ${String(ev.code ?? 1006)})`)),
    );
  });
}
