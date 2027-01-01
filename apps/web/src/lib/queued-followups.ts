import {
  type BusyMode,
  generateUuidV7,
  type StopRequest,
  type StopResponse,
} from "@unharness/protocol";
import { savePersistedDraft } from "./storage";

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

export type SendFollowUpFn = (params: {
  backendId: string;
  origin: string;
  sessionId: string;
  text: string;
  mode?: BusyMode;
  input?: "text";
  onUnauthorized?: () => void;
}) => unknown;

export function mergeQueuedTextIntoDraft(existingDraft: string, queuedText: string): string {
  const trimmedQueued = queuedText.trim();
  if (!trimmedQueued) return existingDraft;
  if (existingDraft.trim().length === 0) {
    return trimmedQueued;
  }
  return `${existingDraft.trimEnd()}\n\n${trimmedQueued}`;
}

export function formatRecoveredQueueSummary(items: readonly RecoveredQueuedMessage[]): string {
  const first = items[0];
  if (!first) return "";
  if (items.length === 1) {
    return first.text;
  }
  return `${items.length} queued messages paused · ${first.text}`;
}

export async function pullQueuedFollowUpToComposer(params: {
  backendId: string;
  origin: string;
  sessionId: string;
  targetId: string;
  text: string;
  getExistingDraft: () => string;
  setDraft: (nextDraft: string) => void;
  saveDraft?: (backendId: string, sessionId: string, draft: string) => Promise<void>;
  focusComposer?: () => void;
  stopWork?: StopWorkFn;
}): Promise<{ pulled: boolean; draft?: string }> {
  const trimmed = params.text.trim();
  if (!trimmed) return { pulled: false };

  const stopWork = params.stopWork ?? (await import("./session-actions")).stopSessionWork;
  const res = await stopWork(params.origin, params.sessionId, {
    idempotency_key: generateUuidV7(),
    target_id: params.targetId,
  });
  if (!res.stopped) {
    return { pulled: false };
  }

  const nextDraft = mergeQueuedTextIntoDraft(params.getExistingDraft(), trimmed);
  params.setDraft(nextDraft);
  const saveDraft = params.saveDraft ?? savePersistedDraft;
  void saveDraft(params.backendId, params.sessionId, nextDraft);
  params.focusComposer?.();
  return { pulled: true, draft: nextDraft };
}

export async function promoteQueuedFollowUpToSteer(params: {
  backendId: string;
  origin: string;
  sessionId: string;
  targetId: string;
  text: string;
  onUnauthorized?: () => void;
  stopWork?: StopWorkFn;
  sendMessage?: SendFollowUpFn;
}): Promise<{ promoted: boolean }> {
  const trimmed = params.text.trim();
  if (!trimmed) return { promoted: false };

  const stopWork = params.stopWork ?? (await import("./session-actions")).stopSessionWork;
  const res = await stopWork(params.origin, params.sessionId, {
    idempotency_key: generateUuidV7(),
    target_id: params.targetId,
  });
  if (!res.stopped) {
    return { promoted: false };
  }

  const sendMessage = params.sendMessage ?? (await import("./outbox")).sendOrQueueMessage;
  sendMessage({
    backendId: params.backendId,
    origin: params.origin,
    sessionId: params.sessionId,
    text: trimmed,
    mode: "steer",
    input: "text",
    onUnauthorized: params.onUnauthorized,
  });
  return { promoted: true };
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
}): Promise<{ stopped: boolean; recovered: RecoveredQueuedMessage[] }> {
  const stopWork = params.stopWork ?? (await import("./session-actions")).stopSessionWork;
  const recovered: RecoveredQueuedMessage[] = [];

  for (const item of params.queuedItems) {
    const res = await stopWork(params.origin, params.sessionId, {
      idempotency_key: generateUuidV7(),
      target_id: item.targetId,
    });
    const trimmed = item.text.trim();
    if (res.stopped && trimmed.length > 0) {
      recovered.push({ id: item.targetId, text: trimmed });
    }
  }

  const runStop = await stopWork(params.origin, params.sessionId, {
    idempotency_key: generateUuidV7(),
  });

  return { stopped: runStop.stopped, recovered };
}

/** Stop the active run, returning the queued follow-ups it canceled first. */
export async function stopRun(
  origin: string,
  sessionId: string,
  dockItems: ReadonlyArray<{ group: string; targetId?: string; text?: string }>,
): Promise<RecoveredQueuedMessage[]> {
  const queuedItems = dockItems.flatMap((item) =>
    item.group === "queued" && item.targetId
      ? [{ targetId: item.targetId, text: item.text ?? "" }]
      : [],
  );
  if (queuedItems.length > 0) {
    return (await stopRunAndRecoverQueued({ origin, sessionId, queuedItems })).recovered;
  }
  const { stopSessionWork } = await import("./session-actions");
  await stopSessionWork(origin, sessionId, { idempotency_key: generateUuidV7() });
  return [];
}

export function sendRecoveredQueuedMessages(params: {
  backendId: string;
  origin: string;
  sessionId: string;
  items: readonly RecoveredQueuedMessage[];
  canFollowUp: boolean;
  onUnauthorized?: () => void;
  sendMessage?: SendFollowUpFn;
}): number {
  const texts = params.items.map((item) => item.text.trim()).filter((text) => text.length > 0);
  if (texts.length === 0) return 0;

  const sendMessage: SendFollowUpFn =
    params.sendMessage ??
    ((sendParams) => {
      void import("./outbox").then(({ sendOrQueueMessage }) => sendOrQueueMessage(sendParams));
    });
  if (texts.length === 1 || !params.canFollowUp) {
    sendMessage({
      backendId: params.backendId,
      origin: params.origin,
      sessionId: params.sessionId,
      text: texts.join("\n\n"),
      input: "text",
      onUnauthorized: params.onUnauthorized,
    });
    return 1;
  }

  texts.forEach((text, index) => {
    sendMessage({
      backendId: params.backendId,
      origin: params.origin,
      sessionId: params.sessionId,
      text,
      mode: index === 0 ? undefined : "follow_up",
      input: "text",
      onUnauthorized: params.onUnauthorized,
    });
  });
  return texts.length;
}
