import type { Attachment } from "@unharness/protocol";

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

export interface ProcessAttachmentsResult {
  accepted: ComposerAttachment[];
  rejected: AttachmentRejection[];
}

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/json": "json",
};

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  csv: "text/csv",
};

let nextAttachmentSeq = 1;

function nextAttachmentId(): string {
  const seq = nextAttachmentSeq;
  nextAttachmentSeq += 1;
  return `att_${Date.now().toString(36)}_${seq.toString(36)}`;
}

export function isImageMimeType(mimeType: string): boolean {
  return mimeType.toLowerCase().startsWith("image/");
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  const CHUNK_SIZE = 0x8000;
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
    const slice = bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength));
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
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

function inferMimeType(name: string, rawType: string): string {
  const base = rawType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base.length > 0) return base;
  const dotIdx = name.lastIndexOf(".");
  if (dotIdx !== -1 && dotIdx < name.length - 1) {
    const ext = name.slice(dotIdx + 1).toLowerCase();
    const mapped = EXT_TO_MIME[ext];
    if (mapped) return mapped;
  }
  return "application/octet-stream";
}

function normalizeFileName(rawName: string, mimeType: string): string {
  const trimmed = rawName.trim();
  if (trimmed.length > 0) return trimmed;
  const ext = MIME_TO_EXT[mimeType.toLowerCase()];
  if (isImageMimeType(mimeType)) {
    return ext ? `image.${ext}` : "image";
  }
  return ext ? `attachment.${ext}` : "attachment";
}

function createBlobPreviewUrl(bytes: Uint8Array, mimeType: string): string | null {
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

/**
 * Validate and base64-encode files selected via picker, camera, paste, or drop.
 * Refuses empty files and any file over `maxAttachmentBytes` before sending.
 */
export async function processAttachmentFiles(
  files: Iterable<File>,
  maxAttachmentBytes: number | null | undefined,
): Promise<ProcessAttachmentsResult> {
  const accepted: ComposerAttachment[] = [];
  const rejected: AttachmentRejection[] = [];

  for (const file of files) {
    const mimeType = inferMimeType(file.name, file.type);
    const name = normalizeFileName(file.name, mimeType);

    if (
      maxAttachmentBytes !== null &&
      maxAttachmentBytes !== undefined &&
      file.size > maxAttachmentBytes
    ) {
      rejected.push({
        name,
        byteSize: file.size,
        reason: formatLimitRejection(name, file.size, maxAttachmentBytes),
      });
      continue;
    }

    if (file.size === 0) {
      rejected.push({
        name,
        byteSize: 0,
        reason: `"${name}" is empty`,
      });
      continue;
    }

    let bytes: Uint8Array;
    try {
      const buffer = await file.arrayBuffer();
      bytes = new Uint8Array(buffer);
    } catch {
      rejected.push({
        name,
        byteSize: file.size,
        reason: `Could not read "${name}"`,
      });
      continue;
    }

    if (bytes.byteLength === 0) {
      rejected.push({
        name,
        byteSize: 0,
        reason: `"${name}" is empty`,
      });
      continue;
    }

    if (
      maxAttachmentBytes !== null &&
      maxAttachmentBytes !== undefined &&
      bytes.byteLength > maxAttachmentBytes
    ) {
      rejected.push({
        name,
        byteSize: bytes.byteLength,
        reason: formatLimitRejection(name, bytes.byteLength, maxAttachmentBytes),
      });
      continue;
    }

    const data = bytesToBase64(bytes);
    const isImage = isImageMimeType(mimeType);
    const previewUrl = isImage ? createBlobPreviewUrl(bytes, mimeType) : null;

    accepted.push({
      id: nextAttachmentId(),
      name,
      mimeType,
      byteSize: bytes.byteLength,
      data,
      isImage,
      previewUrl,
    });
  }

  return { accepted, rejected };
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
