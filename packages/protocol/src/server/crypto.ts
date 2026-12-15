const utf8Encoder = new TextEncoder();

export function randomBytes(byteLength: number): Uint8Array {
  if (!Number.isInteger(byteLength) || byteLength <= 0) {
    throw new TypeError(`byteLength must be a positive integer, got ${String(byteLength)}`);
  }
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/** Strictly decode an unpadded base64url string to bytes. */
export function base64UrlToBytes(input: string): Uint8Array {
  if (input.length === 0 || !BASE64URL_RE.test(input) || input.length % 4 === 1) {
    throw new TypeError("Invalid base64url encoding");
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

/** Generate a CSPRNG unpadded base64url secret (defaults to 32 bytes / 256-bit security). */
export function randomBase64Url(byteLength = 32): string {
  return bytesToBase64Url(randomBytes(byteLength));
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

function toBytes(input: string | Uint8Array): Uint8Array<ArrayBuffer> {
  if (typeof input === "string") {
    return utf8Encoder.encode(input);
  }
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  return copy;
}

/** Compute SHA-256 digest as raw bytes. */
export async function sha256Bytes(input: string | Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", toBytes(input));
  return new Uint8Array(digest);
}

/** Compute SHA-256 digest as 64 lowercase hex characters. */
export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(input));
}

/**
 * Constant-time equality comparison over byte slices.
 *
 * Never short-circuits on content mismatch. When lengths differ, compares against
 * `a` while recording a non-zero length difference so branch behavior stays uniform.
 */
export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const len = a.length;
  let diff = a.length ^ b.length;
  const target = b.length === len ? b : a;
  for (let i = 0; i < len; i += 1) {
    diff |= (a[i] ?? 0) ^ (target[i] ?? 0);
  }
  return diff === 0;
}

/** Constant-time equality comparison over UTF-8 strings or byte slices. */
export function constantTimeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const aBytes = typeof a === "string" ? utf8Encoder.encode(a) : a;
  const bBytes = typeof b === "string" ? utf8Encoder.encode(b) : b;
  return constantTimeEqualBytes(aBytes, bBytes);
}
