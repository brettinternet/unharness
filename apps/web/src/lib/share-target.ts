/**
 * PWA Web Share Target client helpers (`manifest.webmanifest` + `sw.js`).
 *
 * Supports two hand-off paths:
 * 1. Service Worker `POST /share-target` (`multipart/form-data` with text/URL/files) ->
 *    stored transiently in Cache Storage (`unharness-share-target-v1`) -> `303` redirect to `/#share=<id>`.
 * 2. Direct `GET /share-target?title=...&text=...&url=...` navigation fallback.
 *
 * Both paths strip share parameters from browser history immediately and route the shared
 * text/URL/files into the active session composer for user review (never auto-sending).
 */

export const SHARE_TARGET_CACHE_NAME = "unharness-share-target-v1";
export const SHARE_TARGET_PATH = "/share-target";

export interface ShareTargetPayload {
  title: string;
  text: string;
  url: string;
  files: File[];
}

interface StoredShareMeta {
  title?: string;
  text?: string;
  url?: string;
  files?: Array<{ name?: string; type?: string }>;
}

export function formatSharedText(
  payload: Pick<ShareTargetPayload, "title" | "text" | "url">,
): string {
  const title = payload.title.trim();
  const text = payload.text.trim();
  const url = payload.url.trim();

  const parts: string[] = [];
  if (title.length > 0 && !text.startsWith(title) && title !== url) {
    parts.push(title);
  }
  if (text.length > 0) {
    parts.push(text);
  }
  if (url.length > 0 && !text.includes(url)) {
    parts.push(url);
  }
  return parts.join("\n");
}

export function mergeSharedTextIntoDraft(existingDraft: string, sharedText: string): string {
  const trimmedShared = sharedText.trim();
  if (trimmedShared.length === 0) return existingDraft;
  if (existingDraft.trim().length === 0) return trimmedShared;
  return `${existingDraft.trimEnd()}\n\n${trimmedShared}`;
}

export function hasShareTargetContent(payload: ShareTargetPayload): boolean {
  return (
    payload.title.trim().length > 0 ||
    payload.text.trim().length > 0 ||
    payload.url.trim().length > 0 ||
    payload.files.length > 0
  );
}

/**
 * Extract `#share=<id>` from the URL fragment or `?title=&text=&url=` from `/share-target`,
 * immediately stripping share parameters from browser history.
 */
export function extractShareTargetIntent(
  locationObj: Pick<Location, "pathname" | "search" | "hash">,
  historyObj: Pick<History, "replaceState">,
): { kind: "stored"; shareId: string } | { kind: "inline"; payload: ShareTargetPayload } | null {
  // 1. Fragment hand-off from SW POST /share-target -> /#share=<id>
  const hash = locationObj.hash.startsWith("#") ? locationObj.hash.slice(1) : locationObj.hash;
  if (hash.length > 0) {
    const params = new URLSearchParams(hash);
    const shareId = params.get("share")?.trim() ?? "";
    if (shareId.length > 0) {
      params.delete("share");
      const remaining = params.toString();
      const nextUrl = `${locationObj.pathname}${locationObj.search}${remaining ? `#${remaining}` : ""}`;
      historyObj.replaceState(null, "", nextUrl);
      return { kind: "stored", shareId };
    }
  }

  // 2. Direct GET /share-target?title=...&text=...&url=...
  if (locationObj.pathname === SHARE_TARGET_PATH) {
    const searchParams = new URLSearchParams(locationObj.search);
    const payload: ShareTargetPayload = {
      title: searchParams.get("title") ?? "",
      text: searchParams.get("text") ?? "",
      url: searchParams.get("url") ?? "",
      files: [],
    };
    historyObj.replaceState(null, "", `/${locationObj.hash}`);
    if (hasShareTargetContent(payload)) {
      return { kind: "inline", payload };
    }
  }

  return null;
}

/**
 * Read and immediately delete a stored share payload from Cache Storage (`unharness-share-target-v1`).
 */
export async function consumeStoredShareTarget(
  shareId: string,
  cachesImpl: Pick<CacheStorage, "open"> | undefined = typeof caches !== "undefined"
    ? caches
    : undefined,
): Promise<ShareTargetPayload | null> {
  if (!cachesImpl || shareId.trim().length === 0) {
    return null;
  }

  const encodedId = encodeURIComponent(shareId);
  const metaKey = `/__share-target/${encodedId}/meta.json`;

  try {
    const cache = await cachesImpl.open(SHARE_TARGET_CACHE_NAME);
    const metaRes = await cache.match(metaKey);
    if (!metaRes) {
      return null;
    }

    const meta = (await metaRes.json()) as StoredShareMeta;
    const files: File[] = [];
    const fileMetas = Array.isArray(meta.files) ? meta.files : [];

    for (let i = 0; i < fileMetas.length; i += 1) {
      const fileKey = `/__share-target/${encodedId}/file/${i}`;
      const fileRes = await cache.match(fileKey);
      if (fileRes) {
        const blob = await fileRes.blob();
        const fileMeta = fileMetas[i];
        const name = fileMeta?.name?.trim() || `shared-file-${i + 1}`;
        const type = fileMeta?.type || blob.type || "application/octet-stream";
        files.push(new File([blob], name, { type }));
      }
      await cache.delete(fileKey);
    }

    await cache.delete(metaKey);

    const payload: ShareTargetPayload = {
      title: typeof meta.title === "string" ? meta.title : "",
      text: typeof meta.text === "string" ? meta.text : "",
      url: typeof meta.url === "string" ? meta.url : "",
      files,
    };

    return hasShareTargetContent(payload) ? payload : null;
  } catch {
    return null;
  }
}

export async function consumeShareTargetFromLocation(
  locationObj: Pick<Location, "pathname" | "search" | "hash">,
  historyObj: Pick<History, "replaceState">,
  cachesImpl?: Pick<CacheStorage, "open">,
): Promise<ShareTargetPayload | null> {
  const intent = extractShareTargetIntent(locationObj, historyObj);
  if (!intent) return null;
  if (intent.kind === "inline") {
    return intent.payload;
  }
  return consumeStoredShareTarget(intent.shareId, cachesImpl);
}
