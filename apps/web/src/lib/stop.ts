/**
 * Stops and cancels. Part of the first download: Stop is what the user reaches for when something is
 * wrong, so it must not wait on fetching its own code.
 */
import {
  assertSecureUspUrl,
  generateUuidV7,
  type StopRequest,
  type StopResponse,
  USP_BASE_PATH,
} from "@unharness/protocol";
import { UspApiError } from "./api-error";
import { buildAuthRequestInit, resolveRequestAuth } from "./auth";
import { edgeNotices } from "./notices";

export interface RecoveredQueuedMessage {
  readonly id: string;
  readonly text: string;
}

export interface QueuedFollowUpItem {
  readonly targetId: string;
  readonly text: string;
}

export type StopWorkFn = (
  origin: string,
  sessionId: string,
  request: StopRequest,
) => Promise<StopResponse>;

let underWay = 0;

/** Whether reloading now would drop a stop or cancel. */
export const isStopUnderWay = () => underWay > 0;

export async function stopSessionWork(...args: Parameters<typeof postStop>): Promise<StopResponse> {
  underWay++;
  try {
    return await postStop(...args);
  } finally {
    underWay--;
  }
}

// Without the response schemas: they would pull the schema library into the first download.
async function postStop(
  origin: string,
  sessionId: string,
  request: StopRequest,
): Promise<StopResponse> {
  const url = new URL(
    `${USP_BASE_PATH}/sessions/${encodeURIComponent(sessionId)}/stop`,
    assertSecureUspUrl(origin),
  );
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  const response = await fetch(url, {
    method: "POST",
    credentials,
    headers,
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new UspApiError(response.status, "stop_failed", "Stop request failed");
  }
  const result = (await response.json()) as Partial<StopResponse>;
  if (typeof result.stopped !== "boolean") {
    throw new UspApiError(502, "invalid_response", "Invalid /stop payload from backend");
  }
  return result as StopResponse;
}

export function reportStopFailure(error: unknown, onUnauthorized?: () => void): void {
  if (error instanceof UspApiError && error.status === 401) {
    onUnauthorized?.();
    return;
  }
  edgeNotices.push({ id: "stop-error", message: "Couldn't send Stop" });
}

/**
 * Cancel pending queued follow-ups before stopping the active run so the server neither
 * immediately drains nor silently drops them, returning the canceled texts for recovery.
 */
export async function stopRunAndRecoverQueued(params: {
  origin: string;
  sessionId: string;
  queuedItems: readonly QueuedFollowUpItem[];
  stopWork?: StopWorkFn;
}): Promise<{ stopped: boolean; recovered: RecoveredQueuedMessage[]; failure?: unknown }> {
  const stopWork = params.stopWork ?? stopSessionWork;
  const recovered: RecoveredQueuedMessage[] = [];
  let failure: unknown;
  // A failed request keeps neither the stop from going out nor what was canceled from its return.
  const send = (target?: { target_id: string }) =>
    stopWork(params.origin, params.sessionId, {
      idempotency_key: generateUuidV7(),
      ...target,
    }).catch((error: unknown) => {
      failure = error;
      return { stopped: false };
    });

  for (const item of params.queuedItems) {
    const res = await send({ target_id: item.targetId });
    const trimmed = item.text.trim();
    if (res.stopped && trimmed.length > 0) {
      recovered.push({ id: item.targetId, text: trimmed });
    }
  }

  const runStop = await send();

  return { stopped: runStop.stopped, recovered, failure };
}
