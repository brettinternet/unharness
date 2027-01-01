import {
  generateUuidV7,
  type MessageFeedbackRequest,
  type MessageResolutionRequest,
  type SessionOption,
  type SessionOptionValue,
  type SessionSummary,
} from "@unharness/protocol";
import { type BackendState, toPersistedBackendRecord, useAppStore } from "../state/store";
import { UspApiError } from "./api-error";
import type { LocalDraftSession } from "./draft-sessions";
import { edgeNotices } from "./notices";
import * as api from "./session-actions";
import { savePersistedBackend } from "./storage";

/**
 * What a session or message command does beyond the click: the request, the store update, and the
 * failure notice. Loaded on demand, so none of it is in the first paint.
 */
export interface CommandContext {
  owner: BackendState;
  onUnauthorized?: (backendId?: string) => void;
}

/** A 401 drops the credential; anything else is said once. */
function report({ owner, onUnauthorized }: CommandContext, err: unknown, id: string, text: string) {
  if (err instanceof UspApiError && err.status === 401) {
    onUnauthorized?.(owner.backendId);
    return;
  }
  edgeNotices.push({ id, message: err instanceof Error ? err.message : text });
}

function applySummary(backendId: string, summary: SessionSummary): void {
  useAppStore.getState().applyStreamEvent(backendId, {
    stream: "backend",
    event: { known: true, event: "session.updated", data: summary },
  });
}

/** Turn a local draft into a real session. `null` leaves the draft, and its text, as they were. */
export async function startSession(
  context: CommandContext,
  draft: LocalDraftSession,
  select: (sessionId: string, backendId: string) => void,
): Promise<string | null> {
  const { backendId, origin } = context.owner;
  try {
    const res = await api.createSession(origin, {
      idempotency_key: generateUuidV7(),
      ...draft.createRequest,
    });
    applySummary(backendId, res.session);
    useAppStore.getState().removeLocalDraftSession(backendId, draft.id);
    select(res.session.id, backendId);
    return res.session.id;
  } catch (err) {
    if (err instanceof UspApiError && err.status === 401) {
      context.onUnauthorized?.(backendId);
      return null;
    }
    const message = err instanceof Error ? err.message : "Could not create session";
    useAppStore.getState().setComposerError(backendId, draft.id, message);
    return null;
  }
}

export async function renameSession(
  context: CommandContext,
  sessionId: string,
  title: string | null,
): Promise<void> {
  try {
    const res = await api.renameSession(context.owner.origin, sessionId, title);
    applySummary(context.owner.backendId, res.session);
    useAppStore
      .getState()
      .announce(
        title === null
          ? `Reset session title to ${res.session.title}`
          : `Renamed session to ${res.session.title}`,
      );
  } catch (err) {
    report(context, err, `rename-error:${sessionId}`, "Could not rename session");
  }
}

export async function restoreSession(context: CommandContext, sessionId: string): Promise<void> {
  try {
    const res = await api.restoreSession(context.owner.origin, sessionId);
    applySummary(context.owner.backendId, res.session);
    useAppStore.getState().announce(`Restored session ${res.session.title}`);
  } catch (err) {
    report(context, err, `restore-error:${sessionId}`, "Could not restore session");
  }
}

export async function archiveSession(
  context: CommandContext,
  sessionId: string,
  afterRemoval: () => void,
): Promise<void> {
  try {
    const res = await api.archiveSession(context.owner.origin, sessionId);
    applySummary(context.owner.backendId, res.session);
    useAppStore.getState().announce(`Archived session ${res.session.title}`);
    edgeNotices.push({
      id: `archive:${sessionId}`,
      message: `Archived "${res.session.title}"`,
      action: {
        label: "Undo",
        onAction: () => {
          void restoreSession(context, sessionId);
        },
      },
    });
    afterRemoval();
  } catch (err) {
    report(context, err, `archive-error:${sessionId}`, "Could not archive session");
  }
}

export async function deleteSession(
  context: CommandContext,
  sessionId: string,
  afterRemoval: () => void,
): Promise<void> {
  const { backendId, origin, sessions } = context.owner;
  const title = sessions[sessionId]?.title || sessionId;
  try {
    await api.deleteSession(origin, sessionId);
    useAppStore.getState().applyStreamEvent(backendId, {
      stream: "backend",
      event: { known: true, event: "session.deleted", data: { session_id: sessionId } },
    });
    const updated = useAppStore.getState().backends[backendId];
    if (updated) {
      void savePersistedBackend(toPersistedBackendRecord(updated));
    }
    useAppStore.getState().announce(`Deleted session ${title}`);
    afterRemoval();
  } catch (err) {
    report(context, err, `delete-error:${sessionId}`, "Could not delete session");
  }
}

export async function removeMessage(
  context: CommandContext,
  sessionId: string,
  messageId: string,
): Promise<void> {
  try {
    await api.deleteSessionMessage(context.owner.origin, sessionId, messageId);
    useAppStore.getState().announce("Message removed from thread");
    edgeNotices.push({ id: `delete:${messageId}`, message: "Message removed from thread" });
  } catch (err) {
    report(context, err, `delete-error:${messageId}`, "Could not remove message");
  }
}

export async function sendFeedback(
  context: CommandContext,
  sessionId: string,
  messageId: string,
  body: MessageFeedbackRequest,
): Promise<void> {
  try {
    await api.setMessageFeedback(context.owner.origin, sessionId, messageId, body);
  } catch (err) {
    report(context, err, `feedback-error:${messageId}`, "Could not save feedback");
  }
}

/** Rejects so the card can keep the choice it had. */
export async function resolveMessage(
  context: CommandContext,
  sessionId: string,
  messageId: string,
  body: MessageResolutionRequest,
): Promise<void> {
  try {
    await api.setMessageResolution(context.owner.origin, sessionId, messageId, body);
  } catch (err) {
    report(context, err, `resolution-error:${messageId}`, "Could not update card status");
    throw err;
  }
}

export async function retryWait(
  context: CommandContext,
  sessionId: string,
  runId?: string,
): Promise<void> {
  try {
    await api.retrySessionWait(context.owner.origin, sessionId, {
      ...(runId !== undefined ? { run_id: runId } : {}),
    });
  } catch (err) {
    report(context, err, `wait-retry-error:${sessionId}`, "Could not retry right now");
  }
}

export async function stopWait(
  context: CommandContext,
  sessionId: string,
  runId?: string,
): Promise<void> {
  try {
    await api.stopSessionWork(context.owner.origin, sessionId, {
      ...(runId !== undefined ? { target_id: runId } : {}),
    });
  } catch (err) {
    report(context, err, `wait-stop-error:${sessionId}`, "Could not stop wait");
  }
}

/** Save an option the store already shows; `false` puts the old value back and says why. */
export async function changeOption(
  context: CommandContext,
  sessionId: string,
  change: {
    optionId: string;
    value: SessionOptionValue;
    previousOptions: readonly SessionOption[];
    previousVersion: number;
  },
): Promise<boolean> {
  const { backendId, origin } = context.owner;
  try {
    const res = await api.setSessionOption(origin, sessionId, change.optionId, change.value);
    useAppStore.getState().setSessionOptions(backendId, sessionId, res.options, true);
    return true;
  } catch (err) {
    const latest = useAppStore.getState().backends[backendId]?.threads[sessionId];
    const unauthorized = err instanceof UspApiError && err.status === 401;
    if (!unauthorized && (latest?.optionsVersion ?? 0) === change.previousVersion) {
      useAppStore.getState().setSessionOptions(backendId, sessionId, change.previousOptions, false);
    }
    report(context, err, `session-options-error:${sessionId}`, "Could not update session option");
    return false;
  }
}
