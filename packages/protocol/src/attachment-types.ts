export function normalizeMimeType(mimeType: string): string {
  return mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
}

/**
 * Check whether an attachment MIME type matches a backend's `accepted_attachment_types` list.
 * When `acceptedTypes` is absent (`undefined` or `null`), every MIME type is accepted.
 */
export function isAcceptedAttachmentType(
  mimeType: string,
  acceptedTypes: readonly string[] | null | undefined,
): boolean {
  if (acceptedTypes === undefined || acceptedTypes === null) {
    return true;
  }
  const normalized = normalizeMimeType(mimeType);
  const slashIdx = normalized.indexOf("/");
  if (slashIdx <= 0 || slashIdx === normalized.length - 1) {
    return false;
  }
  const type = normalized.slice(0, slashIdx);
  for (const rawPattern of acceptedTypes) {
    const pattern = normalizeMimeType(rawPattern);
    if (pattern === "*/*") return true;
    if (pattern.endsWith("/*")) {
      if (type === pattern.slice(0, -2)) return true;
    } else if (pattern === normalized) {
      return true;
    }
  }
  return false;
}
