import { type Attachment, isAcceptedAttachmentType } from "@unharness/protocol";
import { formatByteSize } from "./format";

export interface ComposerAttachment {
  /** Client-local unique ID for rendering and removal. */
  id: string;
  /** File name (synthesized for unnamed clipboard images). */
  name: string;
  /** Normalized MIME type. */
  mimeType: string;
  /** Decoded binary size in bytes. */
  byteSize: number;
  /** Standard base64-encoded binary payload (no data URL prefix). */
  data: string;
  /** True when MIME type is `image/*`. */
  isImage: boolean;
  /** CSP-safe `blob:` object URL for image thumbnail previews. */
  previewUrl: string | null;
}

export interface AttachmentRejection {
  name: string;
  byteSize: number;
  reason: string;
}

let nextAttachmentSeq = 1;

export function nextAttachmentId(): string {
  const seq = nextAttachmentSeq;
  nextAttachmentSeq += 1;
  return `att_${Date.now().toString(36)}_${seq.toString(36)}`;
}

export function isImageMimeType(mimeType: string): boolean {
  return mimeType.toLowerCase().startsWith("image/");
}

export function base64ToBytes(base64: string): Uint8Array {
  if (base64.length === 0) return new Uint8Array(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function estimateDecodedBase64Bytes(base64: string): number {
  const clean = base64.replace(/\s+/g, "");
  if (clean.length === 0) return 0;
  let padding = 0;
  if (clean.endsWith("==")) padding = 2;
  else if (clean.endsWith("=")) padding = 1;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function createBlobPreviewUrl(bytes: Uint8Array, mimeType: string): string | null {
  if (!isImageMimeType(mimeType)) return null;
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return URL.createObjectURL(new Blob([copy], { type: mimeType }));
  } catch {
    return null;
  }
}

export function revokeAttachmentPreviews(items: readonly ComposerAttachment[]): void {
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") {
    return;
  }
  for (const item of items) {
    if (item.previewUrl) {
      try {
        URL.revokeObjectURL(item.previewUrl);
      } catch {
        // Ignore revoke errors on already-released URLs.
      }
    }
  }
}

export function formatLimitRejection(
  name: string,
  byteSize: number,
  maxAttachmentBytes: number,
): string {
  return `"${name}" (${formatByteSize(byteSize)}) exceeds the ${formatByteSize(maxAttachmentBytes)} limit`;
}

export function formatTypeRejection(
  name: string,
  mimeType: string,
  acceptedAttachmentTypes: readonly string[],
): string {
  if (acceptedAttachmentTypes.length === 0) {
    return `"${name}" cannot be attached because this backend does not accept file attachments`;
  }
  return `"${name}" (${mimeType}) is not an accepted file type (accepted: ${acceptedAttachmentTypes.join(", ")})`;
}

export function validateAttachmentsType(
  items: readonly ComposerAttachment[],
  acceptedAttachmentTypes: readonly string[] | null | undefined,
): AttachmentRejection[] {
  if (acceptedAttachmentTypes === null || acceptedAttachmentTypes === undefined) {
    return [];
  }
  const rejected: AttachmentRejection[] = [];
  for (const item of items) {
    if (!isAcceptedAttachmentType(item.mimeType, acceptedAttachmentTypes)) {
      rejected.push({
        name: item.name,
        byteSize: item.byteSize,
        reason: formatTypeRejection(item.name, item.mimeType, acceptedAttachmentTypes),
      });
    }
  }
  return rejected;
}

export function validateAttachmentsLimit(
  items: readonly ComposerAttachment[],
  maxAttachmentBytes: number | null | undefined,
): AttachmentRejection[] {
  if (maxAttachmentBytes === null || maxAttachmentBytes === undefined) {
    return [];
  }
  const rejected: AttachmentRejection[] = [];
  for (const item of items) {
    if (item.byteSize > maxAttachmentBytes) {
      rejected.push({
        name: item.name,
        byteSize: item.byteSize,
        reason: formatLimitRejection(item.name, item.byteSize, maxAttachmentBytes),
      });
    }
  }
  return rejected;
}

export function toProtocolAttachments(items: readonly ComposerAttachment[]): Attachment[] {
  return items.map((item) => ({
    name: item.name,
    mime_type: item.mimeType,
    data: item.data,
  }));
}

/**
 * Rebuild composer attachments (including `blob:` image thumbnails) from protocol `Attachment[]`,
 * e.g. when restoring composer state after a `413 payload_too_large` response.
 */
export function restoreComposerAttachments(items: readonly Attachment[]): ComposerAttachment[] {
  return items.map((item) => {
    const isImage = isImageMimeType(item.mime_type);
    let byteSize = estimateDecodedBase64Bytes(item.data);
    let previewUrl: string | null = null;
    if (isImage) {
      try {
        const bytes = base64ToBytes(item.data);
        byteSize = bytes.byteLength;
        previewUrl = createBlobPreviewUrl(bytes, item.mime_type);
      } catch {
        previewUrl = null;
      }
    }
    return {
      id: nextAttachmentId(),
      name: item.name,
      mimeType: item.mime_type,
      byteSize,
      data: item.data,
      isImage,
      previewUrl,
    };
  });
}

export function extractFilesFromDataTransfer(dt: DataTransfer | null | undefined): File[] {
  if (!dt) return [];
  if (dt.files && dt.files.length > 0) {
    return Array.from(dt.files);
  }
  const files: File[] = [];
  if (dt.items) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i];
      if (item && item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  return files;
}

export function hasFilesInDataTransfer(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) return true;
  if (dt.types) {
    for (let i = 0; i < dt.types.length; i += 1) {
      if (dt.types[i] === "Files") return true;
    }
  }
  if (dt.items) {
    for (let i = 0; i < dt.items.length; i += 1) {
      if (dt.items[i]?.kind === "file") return true;
    }
  }
  return false;
}

const attachmentQueueBySession = new Map<string, Promise<void>>();

/**
 * Serializes async attachment processing per `(backendId, sessionId)` across
 * picker, camera, clipboard paste, drag-and-drop, and Web Share Target so
 * concurrent file additions always land in input order.
 */
export function enqueueAttachmentWork(
  backendId: string,
  sessionId: string,
  task: () => Promise<void>,
): Promise<void> {
  const key = `${backendId}\0${sessionId}`;
  const prev = attachmentQueueBySession.get(key) ?? Promise.resolve();
  const next = prev.then(task, task);
  const cleanup = next.finally(() => {
    if (attachmentQueueBySession.get(key) === cleanup) {
      attachmentQueueBySession.delete(key);
    }
  });
  attachmentQueueBySession.set(key, cleanup);
  return next;
}
