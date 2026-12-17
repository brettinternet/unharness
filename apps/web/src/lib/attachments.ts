import { isAcceptedAttachmentType } from "@unharness/protocol";
import {
  type AttachmentRejection,
  type ComposerAttachment,
  createBlobPreviewUrl,
  formatLimitRejection,
  formatTypeRejection,
  isImageMimeType,
  nextAttachmentId,
} from "./attachment-helpers";
import { formatByteSize } from "./format";

export {
  type AttachmentRejection,
  base64ToBytes,
  type ComposerAttachment,
  estimateDecodedBase64Bytes,
  extractFilesFromDataTransfer,
  formatLimitRejection,
  formatTypeRejection,
  hasFilesInDataTransfer,
  isImageMimeType,
  restoreComposerAttachments,
  revokeAttachmentPreviews,
  toProtocolAttachments,
  validateAttachmentsLimit,
  validateAttachmentsType,
} from "./attachment-helpers";
export { formatByteSize };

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

/**
 * Validate and base64-encode files selected via picker, camera, paste, drop, or share target.
 * Refuses unaccepted MIME types, empty files, and any file over `maxAttachmentBytes` before sending.
 */
export async function processAttachmentFiles(
  files: Iterable<File>,
  maxAttachmentBytes: number | null | undefined,
  acceptedAttachmentTypes?: readonly string[] | null,
): Promise<ProcessAttachmentsResult> {
  const accepted: ComposerAttachment[] = [];
  const rejected: AttachmentRejection[] = [];

  for (const file of files) {
    const mimeType = inferMimeType(file.name, file.type);
    const name = normalizeFileName(file.name, mimeType);

    if (
      acceptedAttachmentTypes !== null &&
      acceptedAttachmentTypes !== undefined &&
      !isAcceptedAttachmentType(mimeType, acceptedAttachmentTypes)
    ) {
      rejected.push({
        name,
        byteSize: file.size,
        reason: formatTypeRejection(name, mimeType, acceptedAttachmentTypes),
      });
      continue;
    }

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
