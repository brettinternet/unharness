import { createHmac } from "node:crypto";
import type { AttentionWebhookConfig } from "./config";

export type AttentionWebhookKind = "approval.requested" | "question.requested" | "run.finished";

export interface ContentFreeAttentionPayload {
  readonly kind: AttentionWebhookKind;
  readonly backend_id: string;
  readonly session_id: string;
  readonly target_id: string;
  readonly urgency: "high" | "normal";
  readonly expires_at?: string;
  readonly badge: number;
}

export interface AttentionWebhookResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly error?: string;
}

/**
 * Compute HMAC-SHA256 signature header (`sha256=<hex>`) for an attention webhook payload.
 */
export function signAttentionWebhookPayload(secret: string, body: string): string {
  const digest = createHmac("sha256", secret).update(body, "utf8").digest("hex");
  return `sha256=${digest}`;
}

/**
 * Post a strictly content-free needs-you payload to an operator-configured attention webhook.
 * Never includes prompt text, tool arguments, or host credentials.
 */
export async function postAttentionWebhook(
  config: AttentionWebhookConfig,
  payload: ContentFreeAttentionPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<AttentionWebhookResult> {
  // Construct a strictly allowlisted object so no extra fields can ever leak
  const sanitized: ContentFreeAttentionPayload = {
    kind: payload.kind,
    backend_id: payload.backend_id,
    session_id: payload.session_id,
    target_id: payload.target_id,
    urgency: payload.urgency,
    ...(payload.expires_at !== undefined ? { expires_at: payload.expires_at } : {}),
    badge: payload.badge,
  };
  const body = JSON.stringify(sanitized);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Unharness-Event": sanitized.kind,
  };

  if (config.auth.type === "bearer") {
    headers.Authorization = `Bearer ${config.auth.token}`;
  } else {
    headers["X-Unharness-Signature-256"] = signAttentionWebhookPayload(config.auth.secret, body);
  }

  const controller = new AbortController();
  const timeoutMs = config.timeout_ms ?? 5_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(config.url, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
