import {
  assertSecureUspUrl,
  type InfoResponse,
  InfoResponseSchema,
  type ProblemDetails,
  ProblemDetailsSchema,
  type ReadCursorResponse,
  ReadCursorResponseSchema,
  type SendMessageRequest,
  type SendMessageResponse,
  SendMessageResponseSchema,
  USP_BASE_PATH,
  type UspAuth,
} from "@unharness/protocol";
import { UspApiError } from "./api-error";
import {
  buildAuthRequestInit,
  getBackendAuth,
  type OriginAuthResolver,
  registerOriginAuthResolver,
  resolveRequestAuth,
} from "./auth";

export {
  buildAuthRequestInit,
  getBackendAuth,
  type OriginAuthResolver,
  registerOriginAuthResolver,
  resolveRequestAuth,
  UspApiError,
};

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type HomeInfoResult =
  | { status: "ok"; info: InfoResponse }
  | { status: "unauthorized" }
  | { status: "unreachable"; message: string };

/** Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) into positive seconds. */
export function parseRetryAfterSeconds(
  header: string | null,
  nowMs: number = Date.now(),
): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (trimmed.length === 0) return undefined;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : undefined;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const deltaSeconds = Math.ceil((parsedDateMs - nowMs) / 1000);
    return deltaSeconds > 0 ? Math.min(deltaSeconds, 3600) : undefined;
  }

  return undefined;
}

export function buildHomeEndpoint(origin: string, path: string): string {
  const base = assertSecureUspUrl(origin);
  return new URL(`${USP_BASE_PATH}${path}`, base).toString();
}

export async function readProblem(response: Response): Promise<ProblemDetails | undefined> {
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
  auth?: UspAuth,
): Promise<HomeInfoResult> {
  const url = buildHomeEndpoint(origin, "/info");
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, auth), {
    Accept: "application/json",
  });
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      credentials,
      headers,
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

export const fetchBackendInfo = fetchHomeInfo;

export async function advanceSessionReadCursor(
  origin: string,
  sessionId: string,
  seq: number,
  fetchFn: FetchLike = fetch,
  auth?: UspAuth,
): Promise<ReadCursorResponse> {
  const url = buildHomeEndpoint(origin, `/sessions/${encodeURIComponent(sessionId)}/read`);
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, auth), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "POST",
    credentials,
    headers,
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
  auth?: UspAuth,
): Promise<SendMessageResponse> {
  const url = buildHomeEndpoint(origin, `/sessions/${encodeURIComponent(sessionId)}/messages`);
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, auth), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "POST",
    credentials,
    headers,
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
