import {
  assertSecureUspUrl,
  type DevicePresenceRequest,
  type DevicePresenceResponse,
  DevicePresenceResponseSchema,
  type HistoryResponse,
  HistoryResponseSchema,
  type InfoResponse,
  InfoResponseSchema,
  type PairResponse,
  PairResponseSchema,
  type ProblemDetails,
  ProblemDetailsSchema,
  type PushSubscriptionRequest,
  type PushSubscriptionResponse,
  PushSubscriptionResponseSchema,
  type ReadCursorResponse,
  ReadCursorResponseSchema,
  type ResolveApprovalsRequest,
  type ResolveApprovalsResponse,
  ResolveApprovalsResponseSchema,
  type SendMessageRequest,
  type SendMessageResponse,
  SendMessageResponseSchema,
  type StopRequest,
  type StopResponse,
  StopResponseSchema,
  type TranscribeResponse,
  TranscribeResponseSchema,
  USP_BASE_PATH,
} from "@unharness/protocol";

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type HomeInfoResult =
  | { status: "ok"; info: InfoResponse }
  | { status: "unauthorized" }
  | { status: "unreachable"; message: string };

export class UspApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem?: ProblemDetails;

  constructor(status: number, code: string, message: string, problem?: ProblemDetails) {
    super(message);
    this.name = "UspApiError";
    this.status = status;
    this.code = code;
    this.problem = problem;
  }
}

function buildHomeEndpoint(origin: string, path: string): string {
  const base = assertSecureUspUrl(origin);
  return new URL(`${USP_BASE_PATH}${path}`, base).toString();
}

async function readProblem(response: Response): Promise<ProblemDetails | undefined> {
  try {
    const json: unknown = await response.json();
    const parsed = ProblemDetailsSchema.safeParse(json);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchHomeInfo(
  origin: string,
  fetchFn: FetchLike = fetch,
): Promise<HomeInfoResult> {
  const url = buildHomeEndpoint(origin, "/info");
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
  } catch (err) {
    return {
      status: "unreachable",
      message: err instanceof Error ? err.message : "Network request failed",
    };
  }

  if (response.status === 401) {
    return { status: "unauthorized" };
  }

  if (!response.ok) {
    const problem = await readProblem(response);
    return {
      status: "unreachable",
      message: problem?.detail ?? problem?.title ?? `Backend returned HTTP ${response.status}`,
    };
  }

  const json: unknown = await response.json();
  const parsed = InfoResponseSchema.safeParse(json);
  if (!parsed.success) {
    return { status: "unreachable", message: "Invalid /usp/v1/info payload from backend" };
  }
  return { status: "ok", info: parsed.data };
}

export async function pairHomeBackend(
  origin: string,
  input: { code: string; deviceName: string },
  fetchFn: FetchLike = fetch,
): Promise<PairResponse> {
  const url = buildHomeEndpoint(origin, "/pair");
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      code: input.code,
      device_name: input.deviceName,
      credential: "cookie",
    }),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "pairing_invalid",
      problem?.detail ?? problem?.title ?? "Pairing link expired or invalid",
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = PairResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /usp/v1/pair payload from backend");
  }
  return parsed.data;
}

export async function unpairHomeBackend(
  origin: string,
  fetchFn: FetchLike = fetch,
): Promise<"revoked" | "already_unauthenticated"> {
  const url = buildHomeEndpoint(origin, "/devices/current");
  const response = await fetchFn(url, {
    method: "DELETE",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (response.status === 401) {
    return "already_unauthenticated";
  }

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "revoke_failed",
      problem?.detail ?? problem?.title ?? `Unpair failed (HTTP ${response.status})`,
      problem,
    );
  }

  return "revoked";
}

export async function fetchSessionHistory(
  origin: string,
  sessionId: string,
  options: { beforeSeq?: number; limit?: number } = {},
  fetchFn: FetchLike = fetch,
): Promise<HistoryResponse> {
  const params = new URLSearchParams();
  if (options.beforeSeq !== undefined) {
    params.set("before_seq", String(options.beforeSeq));
  }
  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }
  const query = params.toString();
  const path = `/sessions/${encodeURIComponent(sessionId)}/history${query ? `?${query}` : ""}`;
  const url = buildHomeEndpoint(origin, path);

  const response = await fetchFn(url, {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "history_failed",
      problem?.detail ?? problem?.title ?? `History fetch failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = HistoryResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /history payload from backend");
  }
  return parsed.data;
}

export async function advanceSessionReadCursor(
  origin: string,
  sessionId: string,
  seq: number,
  fetchFn: FetchLike = fetch,
): Promise<ReadCursorResponse> {
  const url = buildHomeEndpoint(origin, `/sessions/${encodeURIComponent(sessionId)}/read`);
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ seq }),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "read_cursor_failed",
      problem?.detail ?? problem?.title ?? `Read cursor update failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = ReadCursorResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /read payload from backend");
  }
  return parsed.data;
}

export async function sendSessionMessage(
  origin: string,
  sessionId: string,
  request: SendMessageRequest,
  fetchFn: FetchLike = fetch,
): Promise<SendMessageResponse> {
  const url = buildHomeEndpoint(origin, `/sessions/${encodeURIComponent(sessionId)}/messages`);
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "invalid_request",
      problem?.detail ?? problem?.title ?? `Send message failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = SendMessageResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /messages payload from backend");
  }
  return parsed.data;
}

export async function deleteSessionMessage(
  origin: string,
  sessionId: string,
  messageId: string,
  fetchFn: FetchLike = fetch,
): Promise<void> {
  const url = buildHomeEndpoint(
    origin,
    `/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}`,
  );
  const response = await fetchFn(url, {
    method: "DELETE",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "delete_message_failed",
      problem?.detail ?? problem?.title ?? `Delete message failed (HTTP ${response.status})`,
      problem,
    );
  }
}

export async function stopSessionWork(
  origin: string,
  sessionId: string,
  request: StopRequest,
  fetchFn: FetchLike = fetch,
): Promise<StopResponse> {
  const url = buildHomeEndpoint(origin, `/sessions/${encodeURIComponent(sessionId)}/stop`);
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "invalid_request",
      problem?.detail ?? problem?.title ?? `Stop request failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = StopResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /stop payload from backend");
  }
  return parsed.data;
}

export async function transcribeAudio(
  origin: string,
  audio: Blob | ArrayBuffer | Uint8Array,
  mimeType: string,
  options: { signal?: AbortSignal; fetchFn?: FetchLike } = {},
): Promise<TranscribeResponse> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = buildHomeEndpoint(origin, "/transcribe");
  const normalizedType = mimeType.trim() || "audio/webm;codecs=opus";
  let body: Blob | ArrayBuffer;
  if (audio instanceof Uint8Array) {
    const copy = new Uint8Array(audio.byteLength);
    copy.set(audio);
    body = copy.buffer;
  } else {
    body = audio;
  }

  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": normalizedType,
      Accept: "application/json",
    },
    body,
    signal: options.signal,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "transcribe_failed",
      problem?.detail ?? problem?.title ?? `Transcription failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = TranscribeResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /transcribe payload from backend");
  }
  return parsed.data;
}

export async function resolveApprovals(
  origin: string,
  request: ResolveApprovalsRequest,
  fetchFn: FetchLike = fetch,
): Promise<ResolveApprovalsResponse> {
  const url = buildHomeEndpoint(origin, "/approvals/resolve");
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "invalid_request",
      problem?.detail ?? problem?.title ?? `Approval resolve failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = ResolveApprovalsResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(
      502,
      "invalid_response",
      "Invalid /approvals/resolve payload from backend",
    );
  }
  return parsed.data;
}

export async function registerPushSubscription(
  origin: string,
  request: PushSubscriptionRequest,
  fetchFn: FetchLike = fetch,
): Promise<PushSubscriptionResponse> {
  const url = buildHomeEndpoint(origin, "/push/subscriptions");
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "push_register_failed",
      problem?.detail ?? problem?.title ?? `Push registration failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = PushSubscriptionResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /push/subscriptions payload");
  }
  return parsed.data;
}

export async function deletePushSubscription(
  origin: string,
  subscriptionId: string,
  fetchFn: FetchLike = fetch,
): Promise<void> {
  const url = buildHomeEndpoint(
    origin,
    `/push/subscriptions/${encodeURIComponent(subscriptionId)}`,
  );
  const response = await fetchFn(url, {
    method: "DELETE",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (response.status === 404 || response.status === 401 || response.ok) {
    return;
  }

  const problem = await readProblem(response);
  throw new UspApiError(
    response.status,
    problem?.code ?? "push_delete_failed",
    problem?.detail ?? problem?.title ?? `Push unregister failed (HTTP ${response.status})`,
    problem,
  );
}

/**
 * Best-effort ephemeral presence report (`POST /usp/v1/presence`) for
 * server-side cross-device push suppression. Silently returns `null` when
 * offline or unsupported by an older backend.
 */
export async function reportDevicePresence(
  origin: string,
  request: DevicePresenceRequest,
  fetchFn: FetchLike = fetch,
): Promise<DevicePresenceResponse | null> {
  const url = buildHomeEndpoint(origin, "/presence");
  try {
    const response = await fetchFn(url, {
      method: "POST",
      credentials: "same-origin",
      keepalive: request.state === "hidden",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      return null;
    }
    const json: unknown = await response.json();
    const parsed = DevicePresenceResponseSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
