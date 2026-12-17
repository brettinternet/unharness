import {
  generateUuidV7,
  type HistoryResponse,
  HistoryResponseSchema,
  type MessageFeedbackRequest,
  type MessageFeedbackResponse,
  MessageFeedbackResponseSchema,
  type RetryWaitRequest,
  type RetryWaitResponse,
  RetryWaitResponseSchema,
  type StopRequest,
  type StopResponse,
  StopResponseSchema,
} from "@unharness/protocol";
import { buildHomeEndpoint, type FetchLike, readProblem, UspApiError } from "./api";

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

export async function setMessageFeedback(
  origin: string,
  sessionId: string,
  messageId: string,
  request: MessageFeedbackRequest,
  fetchFn: FetchLike = fetch,
): Promise<MessageFeedbackResponse> {
  const url = buildHomeEndpoint(
    origin,
    `/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/feedback`,
  );
  const response = await fetchFn(url, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "message_feedback_failed",
      problem?.detail ?? problem?.title ?? `Message feedback failed (HTTP ${response.status})`,
      problem,
    );
  }

  const parsed = MessageFeedbackResponseSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid feedback payload from backend");
  }
  return parsed.data;
}

export async function stopSessionWork(
  origin: string,
  sessionId: string,
  request: Omit<StopRequest, "idempotency_key"> & { idempotency_key?: string },
  fetchFn: FetchLike = fetch,
): Promise<StopResponse> {
  const url = buildHomeEndpoint(origin, `/sessions/${encodeURIComponent(sessionId)}/stop`);
  const payload: StopRequest = {
    ...request,
    idempotency_key: request.idempotency_key ?? generateUuidV7(),
  };
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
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

export async function retrySessionWait(
  origin: string,
  sessionId: string,
  request: Omit<RetryWaitRequest, "idempotency_key"> & { idempotency_key?: string } = {},
  fetchFn: FetchLike = fetch,
): Promise<RetryWaitResponse> {
  const url = buildHomeEndpoint(origin, `/sessions/${encodeURIComponent(sessionId)}/retry`);
  const payload: RetryWaitRequest = {
    ...request,
    idempotency_key: request.idempotency_key ?? generateUuidV7(),
  };
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "invalid_request",
      problem?.detail ?? problem?.title ?? `Retry request failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = RetryWaitResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /retry payload from backend");
  }
  return parsed.data;
}
