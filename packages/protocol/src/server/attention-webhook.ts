import { createHmac } from "node:crypto";
import * as z from "zod/mini";
import { NonEmptyStringSchema, NonNegativeIntSchema, TimestampSchema } from "../schemas/common";
import type { PushDoorbellKind } from "../schemas/push";
import { constantTimeEqual } from "./crypto";
import type { DispatchDoorbellInput } from "./push";

export const ATTENTION_WEBHOOK_EVENT_HEADER = "X-Unharness-Event";
export const ATTENTION_WEBHOOK_SIGNATURE_HEADER = "X-Unharness-Signature-256";
export const DEFAULT_ATTENTION_WEBHOOK_TIMEOUT_MS = 5_000;
export const MAX_ATTENTION_WEBHOOK_BODY_BYTES = 4_096;

export const AttentionWebhookKindSchema = z.enum([
  "approval.requested",
  "question.requested",
  "run.finished",
]);
export type AttentionWebhookKind = z.infer<typeof AttentionWebhookKindSchema>;

export const AttentionWebhookUrgencySchema = z.enum(["high", "normal"]);
export type AttentionWebhookUrgency = z.infer<typeof AttentionWebhookUrgencySchema>;

/**
 * Strictly allowlisted content-free attention webhook payload (`docs/architecture.md` §9).
 * Uses `z.strictObject` so extra fields (such as prompt text, tool arguments, or secrets) are
 * refused on verification.
 */
export const ContentFreeAttentionPayloadSchema = z.strictObject({
  kind: AttentionWebhookKindSchema,
  backend_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  target_id: NonEmptyStringSchema,
  urgency: AttentionWebhookUrgencySchema,
  expires_at: z.optional(TimestampSchema),
  badge: NonNegativeIntSchema,
});

export interface ContentFreeAttentionPayload {
  readonly kind: AttentionWebhookKind;
  readonly backend_id: string;
  readonly session_id: string;
  readonly target_id: string;
  readonly urgency: AttentionWebhookUrgency;
  readonly expires_at?: string;
  readonly badge: number;
}

export type AttentionWebhookAuth =
  | { readonly type: "bearer"; readonly token: string }
  | { readonly type: "hmac"; readonly secret: string };

export interface AttentionWebhookConfig {
  readonly url: string;
  readonly auth: AttentionWebhookAuth;
  readonly timeout_ms?: number;
}

export interface AttentionWebhookResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly error?: string;
}

export type AttentionWebhookVerifyResult =
  | { readonly ok: true; readonly payload: ContentFreeAttentionPayload }
  | { readonly ok: false; readonly status: 400 | 401 | 413; readonly error: string };

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]";
}

/** Validate that an attention webhook URL uses HTTPS (or loopback HTTP for local development/tests). */
export function validateAttentionWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new TypeError(`Invalid attention_webhook URL: "${rawUrl}"`);
  }
  if (parsed.protocol === "https:") {
    return parsed;
  }
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
    return parsed;
  }
  throw new TypeError(
    `attention_webhook URL must use https:// (or loopback http:// for local testing), got "${rawUrl}"`,
  );
}

/**
 * Construct a strictly allowlisted content-free payload so no extra fields can ever leak across
 * the webhook boundary.
 */
export function sanitizeContentFreeAttentionPayload(
  payload: ContentFreeAttentionPayload,
): ContentFreeAttentionPayload {
  return {
    kind: payload.kind,
    backend_id: payload.backend_id,
    session_id: payload.session_id,
    target_id: payload.target_id,
    urgency: payload.urgency,
    ...(payload.expires_at !== undefined ? { expires_at: payload.expires_at } : {}),
    badge: payload.badge,
  };
}

/**
 * Compute HMAC-SHA256 signature header (`sha256=<hex>`) for an attention webhook payload.
 */
export function signAttentionWebhookPayload(secret: string, body: string): string {
  const digest = createHmac("sha256", secret).update(body, "utf8").digest("hex");
  return `sha256=${digest}`;
}

/**
 * Verify an HMAC-SHA256 signature header (`sha256=<hex>`) in constant time.
 */
export function verifyAttentionWebhookSignature(
  secret: string,
  body: string,
  signatureHeader: string | null | undefined,
): boolean {
  if (typeof signatureHeader !== "string" || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const expected = signAttentionWebhookPayload(secret, body);
  return constantTimeEqual(expected, signatureHeader);
}

/**
 * Post a strictly content-free needs-you payload to an operator-configured attention webhook
 * (typically a home backend relaying phone doorbells for a secondary durable agent or bridge).
 * Never includes prompt text, tool arguments, or host credentials.
 */
export type AttentionWebhookFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export async function postAttentionWebhook(
  config: AttentionWebhookConfig,
  payload: ContentFreeAttentionPayload,
  fetchImpl: AttentionWebhookFetchLike = fetch,
): Promise<AttentionWebhookResult> {
  let targetUrl: URL;
  try {
    targetUrl = validateAttentionWebhookUrl(config.url);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const sanitized = sanitizeContentFreeAttentionPayload(payload);
  const body = JSON.stringify(sanitized);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    [ATTENTION_WEBHOOK_EVENT_HEADER]: sanitized.kind,
  };

  if (config.auth.type === "bearer") {
    headers.Authorization = `Bearer ${config.auth.token}`;
  } else {
    headers[ATTENTION_WEBHOOK_SIGNATURE_HEADER] = signAttentionWebhookPayload(
      config.auth.secret,
      body,
    );
  }

  const controller = new AbortController();
  const timeoutMs = config.timeout_ms ?? DEFAULT_ATTENTION_WEBHOOK_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(targetUrl.toString(), {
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

/**
 * Authenticate and strictly validate an incoming content-free attention webhook request on a home
 * backend before relaying it through `PushDispatcher`.
 */
export async function verifyAttentionWebhookRequest(
  request: Request,
  auth: AttentionWebhookAuth,
  options: { maxBytes?: number } = {},
): Promise<AttentionWebhookVerifyResult> {
  const maxBytes = options.maxBytes ?? MAX_ATTENTION_WEBHOOK_BODY_BYTES;

  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Attention webhook body exceeds maximum size of ${maxBytes} bytes`,
      };
    }
  }

  const rawBytes = new Uint8Array(await request.arrayBuffer());
  if (rawBytes.byteLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      error: `Attention webhook body exceeds maximum size of ${maxBytes} bytes`,
    };
  }

  const body = new TextDecoder().decode(rawBytes);

  if (auth.type === "bearer") {
    const authHeader = request.headers.get("authorization");
    const match = authHeader !== null ? /^Bearer\s+(\S+)$/i.exec(authHeader.trim()) : null;
    if (match?.[1] === undefined || !constantTimeEqual(auth.token, match[1])) {
      return { ok: false, status: 401, error: "Invalid attention webhook bearer token" };
    }
  } else {
    const sig = request.headers.get(ATTENTION_WEBHOOK_SIGNATURE_HEADER);
    if (!verifyAttentionWebhookSignature(auth.secret, body, sig)) {
      return { ok: false, status: 401, error: "Invalid attention webhook HMAC signature" };
    }
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(body);
  } catch {
    return { ok: false, status: 400, error: "Attention webhook body must be valid JSON" };
  }

  const parsed = ContentFreeAttentionPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: "Attention webhook payload failed strict content-free validation",
    };
  }

  const eventHeader = request.headers.get(ATTENTION_WEBHOOK_EVENT_HEADER)?.trim();
  if (eventHeader !== undefined && eventHeader.length > 0 && eventHeader !== parsed.data.kind) {
    return {
      ok: false,
      status: 400,
      error: `Attention webhook ${ATTENTION_WEBHOOK_EVENT_HEADER} header does not match payload kind`,
    };
  }

  return { ok: true, payload: parsed.data };
}

/**
 * Map a verified content-free attention webhook payload to a `PushDispatcher.sendDoorbell` input
 * so a home backend can relay a generic phone wake notification deep-linked to `/b/<backend_id>/s/...`.
 */
export function attentionWebhookToDoorbellInput(
  payload: ContentFreeAttentionPayload,
  options: { displayName?: string } = {},
): DispatchDoorbellInput {
  const kind: PushDoorbellKind =
    payload.kind === "approval.requested"
      ? "approval"
      : payload.kind === "question.requested"
        ? "question"
        : "message";

  return {
    kind,
    backend_id: payload.backend_id,
    ...(options.displayName !== undefined ? { display_name: options.displayName } : {}),
    session_id: payload.session_id,
    target_id: payload.target_id,
    urgency: payload.urgency,
    badge: payload.badge,
    ...(payload.expires_at !== undefined ? { expires_at: payload.expires_at } : {}),
  };
}
