import {
  type DevicePresenceRequest,
  type DevicePresenceResponse,
  DevicePresenceResponseSchema,
  type DevicePresenceState,
  type UspAuth,
} from "@unharness/protocol";
import { buildAuthRequestInit, buildHomeEndpoint, type FetchLike, resolveRequestAuth } from "./api";

/**
 * Best-effort ephemeral presence report (`POST /usp/v1/presence`) for
 * server-side cross-device push suppression. Silently returns `null` when
 * offline or unsupported by an older backend.
 */
export async function reportDevicePresence(
  origin: string,
  request: DevicePresenceRequest,
  fetchFn: FetchLike = fetch,
  auth?: UspAuth,
): Promise<DevicePresenceResponse | null> {
  const url = buildHomeEndpoint(origin, "/presence");
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, auth), {
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  try {
    const response = await fetchFn(url, {
      method: "POST",
      credentials,
      keepalive: request.state === "hidden",
      headers,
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

export const DEFAULT_PRESENCE_HEARTBEAT_MS = 30_000;

export interface PresenceDocumentLike {
  readonly visibilityState?: DocumentVisibilityState;
  hasFocus?: () => boolean;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

export interface PresenceWindowLike {
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

/**
 * Derive USP device presence from the document's visibility and window focus:
 * - `hidden`: tab is backgrounded / minimized / screen locked
 * - `focused`: tab is visible AND the browser window has OS focus
 * - `visible`: tab is visible, but the browser window is unfocused (e.g. second monitor or behind another app)
 */
export function computeDevicePresenceState(
  doc?: Pick<PresenceDocumentLike, "visibilityState" | "hasFocus">,
): DevicePresenceState {
  if (!doc) return "focused";
  if (doc.visibilityState === "hidden") return "hidden";
  if (typeof doc.hasFocus === "function") {
    return doc.hasFocus() ? "focused" : "visible";
  }
  return "focused";
}

/**
 * Only auto-advance `POST /sessions/:id/read` when the tab is both visible and
 * the window is actively focused, so an unattended open desktop tab does not
 * silently mark messages read and swallow mobile notifications.
 */
export function canAutoAdvanceReadCursor(
  doc?: Pick<PresenceDocumentLike, "visibilityState" | "hasFocus">,
): boolean {
  return computeDevicePresenceState(doc) === "focused";
}

export interface DevicePresenceReporterOptions {
  origin: string;
  sessionId: string | null;
  heartbeatIntervalMs?: number;
  document?: PresenceDocumentLike;
  window?: PresenceWindowLike;
  fetchFn?: FetchLike;
  reportFn?: (origin: string, request: DevicePresenceRequest) => Promise<unknown>;
}

/**
 * Reports ephemeral focus/visibility transitions and periodic heartbeats to
 * `POST /usp/v1/presence` while the tab is visible or focused.
 */
export class DevicePresenceReporter {
  private readonly origin: string;
  private sessionId: string | null;
  private readonly heartbeatIntervalMs: number;
  private readonly doc: PresenceDocumentLike | null;
  private readonly win: PresenceWindowLike | null;
  private readonly report: (origin: string, request: DevicePresenceRequest) => Promise<unknown>;

  private started = false;
  private stopped = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastSentKey: string | null = null;

  private readonly onTransition = () => {
    this.sync(false);
  };

  private readonly onPageHide = () => {
    this.sendState("hidden", null, true);
    this.stopHeartbeat();
  };

  constructor(options: DevicePresenceReporterOptions) {
    this.origin = options.origin;
    this.sessionId = options.sessionId;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_PRESENCE_HEARTBEAT_MS;
    this.doc =
      options.document ??
      (typeof document !== "undefined" ? (document as PresenceDocumentLike) : null);
    this.win =
      options.window ?? (typeof window !== "undefined" ? (window as PresenceWindowLike) : null);
    this.report =
      options.reportFn ?? ((origin, req) => reportDevicePresence(origin, req, options.fetchFn));
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.doc?.addEventListener("visibilitychange", this.onTransition);
    this.win?.addEventListener("focus", this.onTransition);
    this.win?.addEventListener("blur", this.onTransition);
    this.win?.addEventListener("pagehide", this.onPageHide);
    this.sync(true);
  }

  setSessionId(sessionId: string | null): void {
    if (this.sessionId === sessionId) return;
    this.sessionId = sessionId;
    if (this.started && !this.stopped) {
      this.sync(false);
    }
  }

  stop(sendHidden = false): void {
    if (this.stopped) return;
    this.stopped = true;
    this.stopHeartbeat();
    this.doc?.removeEventListener("visibilitychange", this.onTransition);
    this.win?.removeEventListener("focus", this.onTransition);
    this.win?.removeEventListener("blur", this.onTransition);
    this.win?.removeEventListener("pagehide", this.onPageHide);
    if (sendHidden) {
      this.sendState("hidden", null, true);
    }
  }

  private sync(force: boolean): void {
    if (this.stopped) return;
    const state = computeDevicePresenceState(this.doc ?? undefined);
    const sessionId = state === "hidden" ? null : this.sessionId;
    this.sendState(state, sessionId, force);

    if (state === "hidden") {
      this.stopHeartbeat();
    } else {
      this.ensureHeartbeat();
    }
  }

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer !== null || this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped) return;
      const state = computeDevicePresenceState(this.doc ?? undefined);
      if (state === "hidden") {
        this.stopHeartbeat();
        return;
      }
      this.sendState(state, this.sessionId, true);
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendState(state: DevicePresenceState, sessionId: string | null, force: boolean): void {
    const key = `${state}:${sessionId ?? ""}`;
    if (!force && this.lastSentKey === key) {
      return;
    }
    this.lastSentKey = key;
    void this.report(this.origin, {
      state,
      session_id: state === "hidden" ? null : sessionId,
    }).catch(() => {
      // Best-effort presence reporting never throws into UI handlers.
    });
  }
}
