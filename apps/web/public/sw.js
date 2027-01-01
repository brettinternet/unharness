const CACHE_NAME = "unharness-shell-dev";
const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

const SHELL_FALLBACK_URL = "/index.html";
const SHARE_TARGET_CACHE_NAME = "unharness-share-target-v1";
const SHARE_TARGET_PATH = "/share-target";
const IDB_NAME = "unharness-client";
const PUSH_STATE_STORE = "pushState";
const BACKENDS_STORE = "backends";
const FETCH_PREVIEW_TIMEOUT_MS = 3000;
const IDB_READ_MAX_ATTEMPTS = 3;
const IDB_READ_RETRY_DELAYS_MS = [50, 150];
const IDB_READ_TIMEOUT_MS = 800;
const pushContextCache = new Map();

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(async () => {
        // Activate immediately on first install or when no window tab is open.
        // When an older SW is actively controlling open tabs, wait for client coordination
        // so old lazy-chunk caches are not deleted out from under a live session.
        if (!self.registration?.active) {
          await self.skipWaiting();
          return;
        }
        const clients = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });
        if (clients.length === 0) {
          await self.skipWaiting();
        }
      }),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "unharness:skip-waiting") {
    void self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("unharness-shell-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function handleShareTargetPost(request) {
  try {
    const formData = await request.formData();
    const title = typeof formData.get("title") === "string" ? formData.get("title") : "";
    const text = typeof formData.get("text") === "string" ? formData.get("text") : "";
    const url = typeof formData.get("url") === "string" ? formData.get("url") : "";
    const rawFiles = formData.getAll("files");
    const files = rawFiles.filter(
      (entry) => entry && typeof entry === "object" && typeof entry.arrayBuffer === "function",
    );

    if (
      title.trim().length > 0 ||
      text.trim().length > 0 ||
      url.trim().length > 0 ||
      files.length > 0
    ) {
      const shareId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const encodedId = encodeURIComponent(shareId);
      const cache = await caches.open(SHARE_TARGET_CACHE_NAME);

      const fileMetas = [];
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const name =
          typeof file.name === "string" && file.name.trim() ? file.name : `shared-file-${i + 1}`;
        const type =
          typeof file.type === "string" && file.type ? file.type : "application/octet-stream";
        fileMetas.push({ name, type });
        await cache.put(
          `/__share-target/${encodedId}/file/${i}`,
          new Response(file, { headers: { "content-type": type } }),
        );
      }

      await cache.put(
        `/__share-target/${encodedId}/meta.json`,
        new Response(JSON.stringify({ title, text, url, files: fileMetas }), {
          headers: { "content-type": "application/json; charset=utf-8" },
        }),
      );

      return Response.redirect(`/#share=${encodedId}`, 303);
    }
  } catch {
    // Fall through to root redirect on malformed share POST.
  }
  return Response.redirect("/", 303);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // PWA Web Share Target (`POST /share-target` multipart/form-data).
  if (request.method === "POST" && url.pathname === SHARE_TARGET_PATH) {
    event.respondWith(handleShareTargetPost(request));
    return;
  }

  if (request.method !== "GET") {
    return;
  }

  // Never cache USP API endpoints or health checks in the app-shell cache.
  if (url.pathname.startsWith("/usp/") || url.pathname === "/health") {
    return;
  }

  // Navigation requests: network-first so online loads stay fresh, falling back to cached shell
  // offline or when the upstream proxy returns 5xx (e.g. 502/503/504 during a container redeploy).
  if (request.mode === "navigate") {
    const serveCachedShell = async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = (await cache.match(SHELL_FALLBACK_URL)) || (await cache.match("/"));
      if (cached) {
        return cached;
      }
      return new Response("Offline", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    };

    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(SHELL_FALLBACK_URL, copy)),
            );
            return response;
          }
          if (response.status >= 500) {
            return serveCachedShell();
          }
          return response;
        })
        .catch(() => serveCachedShell()),
    );
    return;
  }

  // Static shell assets: cache-first with network fallback.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      // The server answers `crossorigin` asset requests with `Vary: Origin`, which the precache
      // requests do not carry. These are same-origin static files, so the header does not matter.
      const cached = await cache.match(request, { ignoreVary: true });
      if (cached) {
        return cached;
      }
      const response = await fetch(request);
      if (response.ok) {
        cache.put(request, response.clone());
      }
      return response;
    }),
  );
});

// ---------------------------------------------------------------------------
// Push Doorbell & Sealed Preview Handling (`docs/protocol.md` §9)
// ---------------------------------------------------------------------------

function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && Object.is(value, -0)) {
      return "0";
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function base64UrlToBytes(input) {
  if (typeof input !== "string" || input.length === 0 || !/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new TypeError("Invalid base64url");
  }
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

function formatGenericNotification(kind, displayName) {
  const label =
    typeof displayName === "string" && displayName.trim() ? displayName.trim() : "Unharness";
  if (kind === "approval") {
    return { title: `Approval waiting · ${label}`, body: "Open to review" };
  }
  if (kind === "question") {
    return { title: `Question waiting · ${label}`, body: "Open to reply" };
  }
  return { title: `New message · ${label}`, body: "Open to read" };
}

function buildNavigateUrl(doorbell) {
  const origin = self.location.origin;
  if (
    doorbell &&
    typeof doorbell.session_id === "string" &&
    doorbell.session_id.length > 0 &&
    typeof doorbell.target_id === "string" &&
    doorbell.target_id.length > 0
  ) {
    return `${origin}/s/${encodeURIComponent(doorbell.session_id)}/${encodeURIComponent(doorbell.target_id)}`;
  }
  return `${origin}/`;
}

function resolveNavigateUrl(candidate, doorbell) {
  if (typeof candidate === "string" && candidate.trim().length > 0) {
    try {
      const parsed = new URL(candidate, self.location.origin);
      if (parsed.origin === self.location.origin) {
        return parsed.href;
      }
    } catch {
      // Fall back to doorbell-derived navigate URL.
    }
  }
  return buildNavigateUrl(doorbell);
}

function readPushContextFromIdbOnce(backendId) {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve({ ok: false, pushState: null, displayName: null });
  }
  return new Promise((resolve) => {
    let settled = false;
    let db = null;
    const finish = (val) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(val);
      }
    };
    const timer = setTimeout(() => {
      if (db) {
        try {
          db.close();
        } catch {
          // Ignore close errors on timed-out handle.
        }
      }
      finish({ ok: false, pushState: null, displayName: null });
    }, IDB_READ_TIMEOUT_MS);

    try {
      const req = indexedDB.open(IDB_NAME);
      req.onerror = () => finish({ ok: false, pushState: null, displayName: null });
      req.onblocked = () => finish({ ok: false, pushState: null, displayName: null });
      req.onsuccess = () => {
        db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close errors on version change.
          }
        };
        if (settled) {
          try {
            db.close();
          } catch {
            // Ignore close errors after timeout.
          }
          return;
        }
        const hasPush = db.objectStoreNames.contains(PUSH_STATE_STORE);
        const hasBackends = db.objectStoreNames.contains(BACKENDS_STORE);
        if (!hasPush && !hasBackends) {
          db.close();
          finish({ ok: true, pushState: null, displayName: null });
          return;
        }
        const stores = [];
        if (hasPush) stores.push(PUSH_STATE_STORE);
        if (hasBackends) stores.push(BACKENDS_STORE);
        try {
          const tx = db.transaction(stores, "readonly");
          let pushState = null;
          let displayName = null;

          if (hasPush && backendId) {
            const pReq = tx.objectStore(PUSH_STATE_STORE).get(backendId);
            pReq.onsuccess = () => {
              pushState = pReq.result || null;
              if (pushState && typeof pushState.displayName === "string") {
                displayName = pushState.displayName;
              }
            };
          }
          if (hasBackends && backendId) {
            const bReq = tx.objectStore(BACKENDS_STORE).get(backendId);
            bReq.onsuccess = () => {
              const rec = bReq.result;
              if (!displayName && rec && typeof rec.displayName === "string") {
                displayName = rec.displayName;
              }
            };
          }
          tx.oncomplete = () => {
            db.close();
            finish({ ok: true, pushState, displayName });
          };
          tx.onerror = () => {
            db.close();
            finish({ ok: false, pushState: null, displayName: null });
          };
          tx.onabort = () => {
            db.close();
            finish({ ok: false, pushState: null, displayName: null });
          };
        } catch {
          db.close();
          finish({ ok: false, pushState: null, displayName: null });
        }
      };
    } catch {
      finish({ ok: false, pushState: null, displayName: null });
    }
  });
}

async function readPushContextFromIdb(backendId) {
  if (!backendId) {
    return { pushState: null, displayName: null };
  }
  for (let attempt = 0; attempt < IDB_READ_MAX_ATTEMPTS; attempt += 1) {
    const result = await readPushContextFromIdbOnce(backendId);
    if (result.ok) {
      const ctx = { pushState: result.pushState, displayName: result.displayName };
      pushContextCache.set(backendId, ctx);
      return ctx;
    }
    const delayMs = IDB_READ_RETRY_DELAYS_MS[attempt];
    if (delayMs !== undefined) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return pushContextCache.get(backendId) || { pushState: null, displayName: null };
}

async function resolvePreviewKey(pushState) {
  if (!pushState) {
    return null;
  }
  try {
    const rawBytes = pushState.previewKeyBytes;
    if (
      (rawBytes instanceof ArrayBuffer || ArrayBuffer.isView(rawBytes)) &&
      rawBytes.byteLength === 32
    ) {
      return await crypto.subtle.importKey("raw", rawBytes, { name: "AES-GCM" }, false, [
        "decrypt",
      ]);
    }
    // Backwards compatibility for pre-migration records storing a CryptoKey directly.
    if (pushState.previewKey) {
      return pushState.previewKey;
    }
    return null;
  } catch {
    return null;
  }
}

async function openSealedPreview(previewKey, doorbell) {
  if (!previewKey || !doorbell?.sealed) {
    return null;
  }
  try {
    const nonce = base64UrlToBytes(doorbell.sealed.nonce);
    const ciphertext = base64UrlToBytes(doorbell.sealed.ciphertext);
    if (nonce.byteLength !== 12 || ciphertext.byteLength < 16) {
      return null;
    }
    const { sealed: _ignored, ...withoutSealed } = doorbell;
    const aad = new TextEncoder().encode(canonicalJson(withoutSealed));
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad },
      previewKey,
      ciphertext,
    );
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decrypted));
    if (
      parsed &&
      typeof parsed.title === "string" &&
      parsed.title.trim().length > 0 &&
      typeof parsed.body === "string"
    ) {
      return { title: parsed.title, body: parsed.body };
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchBoundedPreviewTitle(doorbell, displayName) {
  if (!doorbell || typeof doorbell.kind !== "string") {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_PREVIEW_TIMEOUT_MS);
  try {
    if (doorbell.kind === "approval" || doorbell.kind === "question") {
      const res = await fetch("/usp/v1/attention", {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (doorbell.kind === "approval" && Array.isArray(data.pending_approvals)) {
        const match = data.pending_approvals.find((a) => a.approval_id === doorbell.target_id);
        if (match && typeof match.title === "string" && match.title.trim()) {
          return { title: match.title, body: displayName || "Approval waiting" };
        }
      }
      if (doorbell.kind === "question" && Array.isArray(data.open_questions)) {
        const match = data.open_questions.find((q) => q.question_id === doorbell.target_id);
        if (match && typeof match.prompt === "string" && match.prompt.trim()) {
          return { title: displayName || "Question waiting", body: match.prompt };
        }
      }
      return null;
    }

    if (doorbell.kind === "message") {
      const res = await fetch("/usp/v1/sessions", {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (Array.isArray(data.sessions)) {
        const match = data.sessions.find((s) => s.id === doorbell.session_id);
        if (match && typeof match.title === "string" && match.title.trim()) {
          return { title: match.title, body: "New message" };
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function stripMarkdownForPreview(text) {
  if (typeof text !== "string") return "";
  const cleaned = text
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*(?:\n|$)/gm, "")
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}(?:\n|$)/gm, "")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+([^\n]*?)[ \t]*#*[ \t]*$/gm, "$1")
    .replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, "")
    .replace(/!\[([^\]\n]*)\]\([^)\n]+\)/g, "$1")
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, "$1")
    .replace(/``([^\n]+?)``/g, (_match, inner) => inner.trim())
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*\*(?=\S)((?:[^*\n]|\*(?!\*))+?)(?<=\S)\*\*/g, "$1")
    .replace(/~~(?=\S)([^~\n]+?)(?<=\S)~~/g, "$1")
    .replace(/(?<!\w)\*(?=\S)([^*\n]+?)(?<=\S)\*(?!\w)/g, "$1")
    .replace(/(?<!\w)_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return cleaned.length > 0 ? cleaned : text.trim();
}

async function resolveNotificationContent(doorbell, proposedFallback) {
  const backendId =
    doorbell && typeof doorbell.backend_id === "string" ? doorbell.backend_id : null;
  const { pushState, displayName } = await readPushContextFromIdb(backendId);
  const generic =
    !displayName &&
    proposedFallback &&
    typeof proposedFallback.title === "string" &&
    proposedFallback.title.trim() &&
    typeof proposedFallback.body === "string" &&
    proposedFallback.body.trim()
      ? { title: proposedFallback.title.trim(), body: proposedFallback.body.trim() }
      : formatGenericNotification(doorbell?.kind, displayName);

  // Expired doorbells always fall back to the generic prompt.
  if (doorbell && typeof doorbell.expires_at === "string") {
    const expMs = Date.parse(doorbell.expires_at);
    if (Number.isFinite(expMs) && expMs <= Date.now()) {
      return generic;
    }
  }

  if (pushState && pushState.previewsEnabled === true) {
    if (doorbell?.sealed) {
      const previewKey = await resolvePreviewKey(pushState);
      if (previewKey) {
        const opened = await openSealedPreview(previewKey, doorbell);
        if (opened) {
          return opened;
        }
      }
      // Missing key or tampered ciphertext -> generic prompt.
      return generic;
    }

    // Backend has no sealed preview -> bounded 3s fetch fallback when previews are on.
    const fetched = await fetchBoundedPreviewTitle(doorbell, displayName);
    if (fetched) {
      return fetched;
    }
  }

  return generic;
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      // Declarative push wake: event.notification !== null, event.data === null.
      // CRITICAL iOS WebKit rule: NEVER call or await navigator.setAppBadge() on this path.
      const isDeclarative = event.notification != null && event.data == null;

      let doorbell = null;
      let tag = "unharness";
      let navigate = `${self.location.origin}/`;
      let badge = null;
      let proposedFallback = null;

      if (isDeclarative) {
        const proposed = event.notification;
        doorbell = proposed.data || null;
        tag = proposed.tag || doorbell?.tag || doorbell?.session_id || "unharness";
        navigate = resolveNavigateUrl(proposed.navigate, doorbell);
        proposedFallback = { title: proposed.title, body: proposed.body };
      } else {
        let payload = null;
        try {
          payload = event.data ? event.data.json() : null;
        } catch {
          payload = null;
        }

        if (payload && payload.web_push === 8030 && payload.notification) {
          doorbell = payload.notification.data || null;
          tag = payload.notification.tag || doorbell?.tag || doorbell?.session_id || "unharness";
          navigate = resolveNavigateUrl(payload.notification.navigate, doorbell);
          proposedFallback = {
            title: payload.notification.title,
            body: payload.notification.body,
          };
          badge =
            typeof payload.app_badge === "number"
              ? payload.app_badge
              : typeof doorbell?.badge === "number"
                ? doorbell.badge
                : null;
        } else if (payload && typeof payload === "object") {
          doorbell = payload;
          tag = doorbell.tag || doorbell.session_id || "unharness";
          navigate = buildNavigateUrl(doorbell);
          badge = typeof doorbell.badge === "number" ? doorbell.badge : null;
        }

        // Classic non-declarative path only: update app badge from doorbell.badge / app_badge.
        if (typeof badge === "number" && badge >= 0) {
          try {
            if (badge > 0 && typeof self.navigator?.setAppBadge === "function") {
              await self.navigator.setAppBadge(badge);
            } else if (badge === 0 && typeof self.navigator?.clearAppBadge === "function") {
              await self.navigator.clearAppBadge();
            }
          } catch {
            // App Badging API unsupported or rejected.
          }
        }
      }

      const content = await resolveNotificationContent(doorbell, proposedFallback);
      const data =
        doorbell && typeof doorbell === "object" ? { ...doorbell, navigate } : { navigate };

      // iOS WebKit requires a valid top-level `navigate` URL on showNotification()
      // when replacing a mutable Declarative Web Push notification; omitting it
      // rejects with TypeError and silently falls back to the generic prompt.
      await self.registration.showNotification(stripMarkdownForPreview(content.title), {
        body: stripMarkdownForPreview(content.body),
        tag,
        silent: doorbell?.urgency === "low",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        navigate,
        data,
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  let sessionId = typeof data.session_id === "string" ? data.session_id : null;
  let targetId = typeof data.target_id === "string" ? data.target_id : null;
  const navigate = typeof data.navigate === "string" ? data.navigate : buildNavigateUrl(data);

  if ((!sessionId || !targetId) && typeof navigate === "string") {
    try {
      const parsed = new URL(navigate, self.location.origin);
      const pathSegments = parsed.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
      if (pathSegments.length === 3 && pathSegments[0] === "s") {
        sessionId = decodeURIComponent(pathSegments[1]);
        targetId = decodeURIComponent(pathSegments[2]);
      } else {
        const hash = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash;
        const openParam = new URLSearchParams(hash).get("open");
        if (openParam) {
          const slash = openParam.indexOf("/");
          if (slash > 0 && slash < openParam.length - 1) {
            sessionId = decodeURIComponent(openParam.slice(0, slash));
            targetId = decodeURIComponent(openParam.slice(slash + 1));
          }
        }
      }
    } catch {
      // Ignore malformed navigate URL.
    }
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if (new URL(client.url).origin === self.location.origin) {
            await client.focus();
            if (sessionId && targetId) {
              client.postMessage({ type: "unharness:open", sessionId, targetId });
            }
            return;
          }
        }
        await self.clients.openWindow(navigate);
      }),
  );
});
