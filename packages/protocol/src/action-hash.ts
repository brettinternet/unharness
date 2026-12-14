const utf8Encoder = new TextEncoder();

/**
 * Serialize a JSON value per RFC 8785 (JSON Canonicalization Scheme / JCS).
 *
 * Matches the personal agent's `PolicyGate` `canonicalJson` for all valid JSON values:
 * - Object keys are sorted by UTF-16 code unit order (`a < b ? -1 : a > b ? 1 : 0`).
 * - Object properties with `undefined` values are omitted; `undefined` array elements become `null`.
 * - Numbers use ES2015+ `Number.prototype.toString()` (RFC 8785 §3.2.2.3), rejecting non-finite numbers.
 * - Strings use `JSON.stringify` (RFC 8785 §3.2.2.2).
 */
export function canonicalJson(value: unknown): string {
  if (value === null) {
    return "null";
  }

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        throw new TypeError(`Cannot canonicalize non-finite number: ${String(value)}`);
      }
      return Object.is(value, -0) ? "0" : JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        const items: string[] = [];
        for (const item of value) {
          items.push(item === undefined ? "null" : canonicalJson(item));
        }
        return `[${items.join(",")}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const parts: string[] = [];
      for (const key of keys) {
        const prop = record[key];
        if (prop === undefined) {
          continue;
        }
        parts.push(`${JSON.stringify(key)}:${canonicalJson(prop)}`);
      }
      return `{${parts.join(",")}}`;
    }
    default:
      throw new TypeError(`Unsupported value type for JCS canonicalization: ${typeof value}`);
  }
}

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] ?? 0;
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Compute USP content-bound approval hash:
 * `"sha256:" + hex(SHA-256(UTF8(toolName) || 0x00 || UTF8(JCS(args))))`.
 *
 * Uses WebCrypto (`crypto.subtle.digest`) so it runs identically in browsers,
 * service workers, and Bun.
 */
export async function computeActionHash(toolName: string, args: unknown): Promise<string> {
  if (toolName.length === 0) {
    throw new TypeError("toolName must be a non-empty string");
  }
  const canonical = canonicalJson(args);
  const toolBytes = utf8Encoder.encode(toolName);
  const argsBytes = utf8Encoder.encode(canonical);
  const payload = new Uint8Array(toolBytes.byteLength + 1 + argsBytes.byteLength);
  payload.set(toolBytes, 0);
  payload[toolBytes.byteLength] = 0x00;
  payload.set(argsBytes, toolBytes.byteLength + 1);

  const digest = await crypto.subtle.digest("SHA-256", payload);
  return `sha256:${toHex(digest)}`;
}

/** Constant-time string comparison for fixed-format hashes. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Recompute `action_hash` from rendered `toolName` and `args` and verify against `expectedHash`. */
export async function verifyActionHash(
  toolName: string,
  args: unknown,
  expectedHash: string,
): Promise<boolean> {
  const computed = await computeActionHash(toolName, args);
  return constantTimeEqual(computed, expectedHash);
}
