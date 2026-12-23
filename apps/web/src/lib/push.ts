import {
  type PushSubscriptionRequest,
  type PushSubscriptionResponse,
  PushSubscriptionResponseSchema,
} from "@unharness/protocol";
import { buildHomeEndpoint, type FetchLike, readProblem, UspApiError } from "./api";
import {
  deletePersistedPushState,
  loadPersistedPushState,
  type PersistedPushRecord,
  savePersistedPushState,
} from "./storage";
import { registerAppShellServiceWorker } from "./sw";

export {
  consumeOpenTargetFragment,
  extractOpenTargetFromHash,
  type OpenTarget,
} from "./open-target";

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

export type PushEnvironmentStatus = "needs_homescreen" | "denied" | "unsupported" | "ready";

export interface PushUiState {
  envStatus: PushEnvironmentStatus;
  subscribed: boolean;
  previewsEnabled: boolean;
  subscriptionId: string | null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToUint8Array(input: string): Uint8Array<ArrayBuffer> {
  const padded = input
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface PushEnvironmentProbe {
  userAgent?: string;
  maxTouchPoints?: number;
  isStandalone?: boolean;
  hasNotification?: boolean;
  notificationPermission?: NotificationPermission;
  hasServiceWorker?: boolean;
  hasPushManager?: boolean;
}

/**
 * Detect whether the current browser can subscribe to Web Push, or requires
 * iOS Add-to-Home-Screen first (`docs/design.md` §8).
 */
export function getPushEnvironmentStatus(probe?: PushEnvironmentProbe): PushEnvironmentStatus {
  const ua = probe?.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  const touchPoints =
    probe?.maxTouchPoints ?? (typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0);
  const isIos = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  const isStandalone =
    probe?.isStandalone ??
    (typeof window !== "undefined" &&
      (window.matchMedia?.("(display-mode: standalone)").matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true));
  const hasNotification = probe?.hasNotification ?? typeof Notification !== "undefined";
  const hasServiceWorker =
    probe?.hasServiceWorker ?? (typeof navigator !== "undefined" && "serviceWorker" in navigator);
  const hasPushManager =
    probe?.hasPushManager ?? (typeof window !== "undefined" && "PushManager" in window);

  if (isIos && (!isStandalone || !hasNotification)) {
    return "needs_homescreen";
  }
  if (!hasNotification || !hasServiceWorker || !hasPushManager) {
    return "unsupported";
  }
  const permission = probe?.notificationPermission ?? Notification.permission;
  if (permission === "denied") {
    return "denied";
  }
  return "ready";
}

/**
 * Generate a 256-bit random sealed-preview key:
 * - `keyBytes` is persisted in IndexedDB so `sw.js` can import it on demand even on a locked iPhone
 *   (iOS WebKit wraps structured-cloned IndexedDB `CryptoKey`s with a `WhenUnlocked` Keychain item).
 * - `cryptoKey` is a non-extractable AES-256-GCM `CryptoKey` (`extractable: false`) for immediate use/tests.
 * - `base64UrlKey` is sent once during registration in `POST /usp/v1/push/subscriptions`.
 */
export async function generateSealedPreviewKey(): Promise<{
  keyBytes: Uint8Array<ArrayBuffer>;
  cryptoKey: CryptoKey;
  base64UrlKey: string;
}> {
  const keyBytes = new Uint8Array(32);
  crypto.getRandomValues(keyBytes);
  const base64UrlKey = bytesToBase64Url(keyBytes);
  const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, [
    "decrypt",
  ]);
  return { keyBytes, cryptoKey, base64UrlKey };
}

function serializePushSubscription(
  sub: PushSubscription,
  previewKey: string | null,
): PushSubscriptionRequest {
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh ?? "";
  const auth = json.keys?.auth ?? "";
  if (!sub.endpoint || !p256dh || !auth) {
    throw new Error("Browser returned an incomplete PushSubscription");
  }
  return {
    endpoint: sub.endpoint,
    keys: { p256dh, auth },
    expirationTime: sub.expirationTime ?? null,
    preview_key: previewKey,
  };
}

async function getActiveRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing) return existing;
  const registered = await registerAppShellServiceWorker();
  if (registered) return registered;
  return navigator.serviceWorker.ready;
}

export async function loadPushUiState(backendId: string): Promise<PushUiState> {
  const envStatus = getPushEnvironmentStatus();
  const persisted = await loadPersistedPushState(backendId);
  let hasBrowserSub = false;
  if (envStatus === "ready" && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager?.getSubscription();
      hasBrowserSub = sub !== null && sub !== undefined;
    } catch {
      hasBrowserSub = false;
    }
  }
  const subscribed = Boolean(persisted?.subscriptionId && hasBrowserSub);
  return {
    envStatus,
    subscribed,
    previewsEnabled: subscribed ? Boolean(persisted?.previewsEnabled) : false,
    subscriptionId: subscribed ? (persisted?.subscriptionId ?? null) : null,
  };
}

/**
 * Enable push notifications on explicit user gesture:
 * requests `Notification.requestPermission()`, subscribes via `PushManager`,
 * and registers with `POST /usp/v1/push/subscriptions`.
 */
export async function enablePushNotifications(input: {
  backendId: string;
  origin: string;
  displayName: string;
  vapidPublicKey: string;
  sealedPreviewsSupported: boolean;
  previewsEnabled?: boolean;
  isHome?: boolean;
  fetchFn?: FetchLike;
}): Promise<PersistedPushRecord> {
  if (input.isHome === false) {
    throw new Error("Push subscriptions are only permitted on the home backend");
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted");
  }

  const reg = await getActiveRegistration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    try {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(input.vapidPublicKey),
      });
    } catch (err) {
      const name =
        typeof err === "object" && err !== null && "name" in err
          ? String((err as { name: unknown }).name)
          : "";
      const message = err instanceof Error ? err.message : String(err ?? "");
      if (name === "AbortError" && /push service/i.test(message)) {
        throw new Error(
          "Browser push service is unavailable or disabled (common in Ungoogled Chromium or Brave with push services off).",
        );
      }
      throw err;
    }
  }

  const wantPreviews = input.previewsEnabled === true;
  let keyBytes: Uint8Array<ArrayBuffer> | null = null;
  let base64UrlKey: string | null = null;
  if (wantPreviews && input.sealedPreviewsSupported) {
    const generated = await generateSealedPreviewKey();
    keyBytes = generated.keyBytes;
    base64UrlKey = generated.base64UrlKey;
  }

  const req = serializePushSubscription(sub, base64UrlKey);
  const res = await registerPushSubscription(input.origin, req, input.fetchFn);

  const record: PersistedPushRecord = {
    backendId: input.backendId,
    subscriptionId: res.subscription_id,
    endpoint: sub.endpoint,
    previewsEnabled: wantPreviews,
    previewKeyBytes: keyBytes,
    previewKey: null,
    displayName: input.displayName,
    updatedAt: new Date().toISOString(),
  };
  await savePersistedPushState(record);
  return record;
}

/**
 * Toggle notification previews on/off:
 * - On (with sealed_previews): generates a fresh 256-bit key, registers it, and persists raw bytes.
 * - Off: immediately deletes the local key from IDB and re-registers with `preview_key: null`
 *   so the server deletes its copy immediately.
 */
export async function setPushPreviewsEnabled(input: {
  backendId: string;
  origin: string;
  displayName: string;
  sealedPreviewsSupported: boolean;
  enabled: boolean;
  fetchFn?: FetchLike;
}): Promise<PersistedPushRecord> {
  const reg = await getActiveRegistration();
  const sub = await reg.pushManager.getSubscription();
  if (!sub) {
    throw new Error("No active push subscription");
  }

  let keyBytes: Uint8Array<ArrayBuffer> | null = null;
  let base64UrlKey: string | null = null;
  if (input.enabled && input.sealedPreviewsSupported) {
    const generated = await generateSealedPreviewKey();
    keyBytes = generated.keyBytes;
    base64UrlKey = generated.base64UrlKey;
  }

  // Delete local key immediately when toggling previews off before network round-trip.
  if (!input.enabled) {
    const existing = await loadPersistedPushState(input.backendId);
    if (existing) {
      await savePersistedPushState({
        ...existing,
        previewsEnabled: false,
        previewKeyBytes: null,
        previewKey: null,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  const req = serializePushSubscription(sub, base64UrlKey);
  const res = await registerPushSubscription(input.origin, req, input.fetchFn);

  const record: PersistedPushRecord = {
    backendId: input.backendId,
    subscriptionId: res.subscription_id,
    endpoint: sub.endpoint,
    previewsEnabled: input.enabled,
    previewKeyBytes: keyBytes,
    previewKey: null,
    displayName: input.displayName,
    updatedAt: new Date().toISOString(),
  };
  await savePersistedPushState(record);
  return record;
}

/**
 * Rotate any legacy IndexedDB push record that persisted a structured-cloned `CryptoKey`
 * (which iOS WebKit cannot unwrap while locked) to raw `previewKeyBytes`.
 */
export async function migrateLegacyPushPreviewKey(input: {
  backendId: string;
  origin: string;
  displayName: string;
  sealedPreviewsSupported: boolean;
  fetchFn?: FetchLike;
}): Promise<boolean> {
  if (!input.sealedPreviewsSupported) return false;
  const persisted = await loadPersistedPushState(input.backendId);
  if (!persisted?.subscriptionId || !persisted.previewsEnabled) return false;
  const hasRawBytes =
    persisted.previewKeyBytes instanceof Uint8Array && persisted.previewKeyBytes.byteLength === 32;
  if (hasRawBytes && persisted.previewKey === null) {
    return false;
  }
  if (getPushEnvironmentStatus() !== "ready") return false;
  try {
    await setPushPreviewsEnabled({
      backendId: input.backendId,
      origin: input.origin,
      displayName: input.displayName,
      sealedPreviewsSupported: true,
      enabled: true,
      fetchFn: input.fetchFn,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Unsubscribe push notifications and delete both server and local preview keys.
 */
export async function disablePushNotifications(input: {
  backendId: string;
  origin: string;
  fetchFn?: FetchLike;
}): Promise<void> {
  const persisted = await loadPersistedPushState(input.backendId);
  await deletePersistedPushState(input.backendId);

  if (persisted?.subscriptionId) {
    await deletePushSubscription(input.origin, persisted.subscriptionId, input.fetchFn);
  }

  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager?.getSubscription();
      await sub?.unsubscribe();
    }
  } catch {
    // Best-effort browser unsubscribe.
  }
}
