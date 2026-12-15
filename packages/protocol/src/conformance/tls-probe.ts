import { connect } from "node:net";

/** Named group code point for hybrid post-quantum `X25519MLKEM768` (draft-ietf-tls-ecdhe-mlkem). */
export const TLS_GROUP_X25519MLKEM768 = 0x11ec;

/** TLS 1.3 version code point (`0x0304`). */
export const TLS_VERSION_1_3 = 0x0304;

/** ML-KEM-768 modulus `q = 3329` (FIPS 203). */
const MLKEM_Q = 3329;

/** ML-KEM-768 encapsulation key (1184 bytes) + X25519 public key (32 bytes). */
const X25519MLKEM768_CLIENT_SHARE_BYTES = 1184 + 32;

/** RFC 8446 §4.1.3 HelloRetryRequest sentinel random value. */
const HELLO_RETRY_REQUEST_RANDOM = new Uint8Array([
  0xcf, 0x21, 0xad, 0x74, 0xe5, 0x9a, 0x61, 0x11, 0xbe, 0x1d, 0x8c, 0x02, 0x1e, 0x65, 0xb8, 0x91,
  0xc2, 0xa2, 0x11, 0x16, 0x7a, 0xbb, 0x8c, 0x5e, 0x07, 0x9e, 0x09, 0xe2, 0xc8, 0xa8, 0x33, 0x9c,
]);

const TLS_ALERT_DESCRIPTIONS: Readonly<Record<number, string>> = {
  0: "close_notify",
  10: "unexpected_message",
  20: "bad_record_mac",
  40: "handshake_failure",
  42: "bad_certificate",
  46: "certificate_unknown",
  47: "illegal_parameter",
  48: "unknown_ca",
  50: "decode_error",
  51: "decrypt_error",
  70: "protocol_version",
  71: "insufficient_security",
  80: "internal_error",
  86: "inappropriate_fallback",
  109: "missing_extension",
  110: "unsupported_extension",
  112: "unrecognized_name",
};

export interface TlsProbeResult {
  ok: boolean;
  skipped?: boolean;
  negotiated_version?: number;
  negotiated_group?: number;
  hello_retry_request?: boolean;
  alert_level?: number;
  alert_description?: number;
  detail: string;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function u16(value: number): Uint8Array {
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
}

function u24(value: number): Uint8Array {
  return new Uint8Array([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
}

function readU16(buf: Uint8Array, offset: number): number {
  return ((buf[offset] ?? 0) << 8) | (buf[offset + 1] ?? 0);
}

function readU24(buf: Uint8Array, offset: number): number {
  return ((buf[offset] ?? 0) << 16) | ((buf[offset + 1] ?? 0) << 8) | (buf[offset + 2] ?? 0);
}

function isIpLiteral(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare)) {
    return true;
  }
  return bare.includes(":");
}

function formatHex16(value: number): string {
  return `0x${value.toString(16).padStart(4, "0")}`;
}

/**
 * Generate a structurally valid 1216-byte `X25519MLKEM768` ClientHello key_share payload:
 * - 1152 bytes of packed 12-bit ML-KEM-768 polynomial coefficients strictly `< 3329` (FIPS 203),
 * - 32 bytes of ML-KEM-768 public seed `rho`,
 * - 32 bytes of X25519 u-coordinate.
 */
function buildSyntheticX25519Mlkem768KeyShare(): Uint8Array {
  const share = new Uint8Array(X25519MLKEM768_CLIENT_SHARE_BYTES);
  const rand = new Uint8Array(768 * 2 + 64);
  crypto.getRandomValues(rand);

  // Pack 768 12-bit coefficients in [0, 3328] into 1152 bytes (3 bytes per 2 coefficients).
  let out = 0;
  for (let i = 0; i < 768; i += 2) {
    const c0 = readU16(rand, i * 2) % MLKEM_Q;
    const c1 = readU16(rand, (i + 1) * 2) % MLKEM_Q;
    share[out] = c0 & 0xff;
    share[out + 1] = ((c0 >> 8) & 0x0f) | ((c1 & 0x0f) << 4);
    share[out + 2] = (c1 >> 4) & 0xff;
    out += 3;
  }

  // 32-byte ML-KEM-768 seed `rho` + 32-byte X25519 public key (clear MSB per RFC 7748).
  share.set(rand.subarray(768 * 2, 768 * 2 + 64), 1152);
  share[1184 + 31] = (share[1184 + 31] ?? 0) & 0x7f;
  return share;
}

function buildExtension(type: number, body: Uint8Array): Uint8Array {
  return concatBytes([u16(type), u16(body.byteLength), body]);
}

/**
 * Build a TLS 1.3 ClientHello record offering ONLY named group `0x11ec` (`X25519MLKEM768`).
 */
export function buildHybridOnlyClientHello(hostname: string): Uint8Array {
  const random = new Uint8Array(32);
  const legacySessionId = new Uint8Array(32);
  crypto.getRandomValues(random);
  crypto.getRandomValues(legacySessionId);

  const cipherSuites = new Uint8Array([
    0x13,
    0x01, // TLS_AES_128_GCM_SHA256
    0x13,
    0x02, // TLS_AES_256_GCM_SHA384
    0x13,
    0x03, // TLS_CHACHA20_POLY1305_SHA256
  ]);

  const extensions: Uint8Array[] = [];

  // 1. server_name (SNI) for DNS hostnames
  if (hostname.length > 0 && !isIpLiteral(hostname)) {
    const nameBytes = new TextEncoder().encode(hostname);
    const sniEntry = concatBytes([new Uint8Array([0x00]), u16(nameBytes.byteLength), nameBytes]);
    const sniList = concatBytes([u16(sniEntry.byteLength), sniEntry]);
    extensions.push(buildExtension(0x0000, sniList));
  }

  // 2. supported_versions: TLS 1.3 (0x0304) only
  extensions.push(buildExtension(0x002b, new Uint8Array([0x02, 0x03, 0x04])));

  // 3. supported_groups: X25519MLKEM768 (0x11ec) only
  extensions.push(buildExtension(0x000a, concatBytes([u16(2), u16(TLS_GROUP_X25519MLKEM768)])));

  // 4. signature_algorithms
  const sigAlgs = new Uint8Array([
    0x04,
    0x03, // ecdsa_secp256r1_sha256
    0x08,
    0x04, // rsa_pss_rsae_sha256
    0x08,
    0x07, // ed25519
    0x05,
    0x03, // ecdsa_secp384r1_sha384
    0x08,
    0x05, // rsa_pss_rsae_sha384
    0x04,
    0x01, // rsa_pkcs1_sha256
  ]);
  extensions.push(buildExtension(0x000d, concatBytes([u16(sigAlgs.byteLength), sigAlgs])));

  // 5. psk_key_exchange_modes: psk_dhe_ke (1)
  extensions.push(buildExtension(0x002d, new Uint8Array([0x01, 0x01])));

  // 6. key_share: single X25519MLKEM768 (0x11ec) entry
  const keyExchange = buildSyntheticX25519Mlkem768KeyShare();
  const keyShareEntry = concatBytes([
    u16(TLS_GROUP_X25519MLKEM768),
    u16(keyExchange.byteLength),
    keyExchange,
  ]);
  extensions.push(
    buildExtension(0x0033, concatBytes([u16(keyShareEntry.byteLength), keyShareEntry])),
  );

  const extensionsBlock = concatBytes(extensions);

  const clientHelloBody = concatBytes([
    new Uint8Array([0x03, 0x03]), // legacy_version = TLS 1.2
    random,
    new Uint8Array([legacySessionId.byteLength]),
    legacySessionId,
    u16(cipherSuites.byteLength),
    cipherSuites,
    new Uint8Array([0x01, 0x00]), // legacy_compression_methods = [null]
    u16(extensionsBlock.byteLength),
    extensionsBlock,
  ]);

  const handshake = concatBytes([
    new Uint8Array([0x01]), // ClientHello
    u24(clientHelloBody.byteLength),
    clientHelloBody,
  ]);

  // TLSPlaintext record header (ContentType=22 Handshake, legacy_record_version=0x0301)
  return concatBytes([new Uint8Array([0x16, 0x03, 0x01]), u16(handshake.byteLength), handshake]);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Parse a TLS server response record buffer (Handshake ServerHello or Alert) and verify
 * whether TLS 1.3 + `X25519MLKEM768` (`0x11ec`) was selected.
 */
export function parseTlsServerResponse(
  recordPayload: Uint8Array,
  contentType: number,
): TlsProbeResult {
  if (contentType === 0x15) {
    const level = recordPayload[0] ?? 0;
    const desc = recordPayload[1] ?? 0;
    const descName = TLS_ALERT_DESCRIPTIONS[desc] ?? `alert_${desc}`;
    return {
      ok: false,
      alert_level: level,
      alert_description: desc,
      detail: `Server rejected X25519MLKEM768-only ClientHello with TLS alert ${descName} (${desc}); target is likely classical-only`,
    };
  }

  if (contentType !== 0x16) {
    return {
      ok: false,
      detail: `Unexpected TLS record content type ${contentType} (expected Handshake 22)`,
    };
  }

  if (recordPayload.byteLength < 4) {
    return { ok: false, detail: "Truncated TLS Handshake header" };
  }

  const handshakeType = recordPayload[0] ?? 0;
  const handshakeLen = readU24(recordPayload, 1);
  if (handshakeType !== 0x02) {
    return {
      ok: false,
      detail: `Expected ServerHello (2), received Handshake type ${handshakeType}`,
    };
  }
  if (recordPayload.byteLength < 4 + handshakeLen) {
    return { ok: false, detail: "Truncated TLS ServerHello body" };
  }

  const body = recordPayload.subarray(4, 4 + handshakeLen);
  if (body.byteLength < 38) {
    return { ok: false, detail: "ServerHello body too short" };
  }

  let offset = 0;
  const legacyVersion = readU16(body, offset);
  offset += 2;

  const serverRandom = body.subarray(offset, offset + 32);
  const isHelloRetryRequest = bytesEqual(serverRandom, HELLO_RETRY_REQUEST_RANDOM);
  offset += 32;

  const sessionIdLen = body[offset] ?? 0;
  offset += 1 + sessionIdLen;
  if (offset + 3 > body.byteLength) {
    return { ok: false, detail: "Malformed ServerHello session_id / cipher_suite" };
  }

  // cipher_suite (2 bytes) + legacy_compression_method (1 byte)
  offset += 3;

  let negotiatedVersion = legacyVersion;
  let negotiatedGroup: number | undefined;

  if (offset + 2 <= body.byteLength) {
    const extTotalLen = readU16(body, offset);
    offset += 2;
    const extEnd = Math.min(body.byteLength, offset + extTotalLen);

    while (offset + 4 <= extEnd) {
      const extType = readU16(body, offset);
      const extLen = readU16(body, offset + 2);
      offset += 4;
      if (offset + extLen > extEnd) {
        break;
      }
      const extData = body.subarray(offset, offset + extLen);
      offset += extLen;

      if (extType === 0x002b && extLen >= 2) {
        negotiatedVersion = readU16(extData, 0);
      } else if (extType === 0x0033 && extLen >= 2) {
        negotiatedGroup = readU16(extData, 0);
      }
    }
  }

  if (negotiatedVersion !== TLS_VERSION_1_3) {
    return {
      ok: false,
      negotiated_version: negotiatedVersion,
      negotiated_group: negotiatedGroup,
      hello_retry_request: isHelloRetryRequest,
      detail: `Server negotiated ${formatHex16(negotiatedVersion)} instead of TLS 1.3 (0x0304)`,
    };
  }

  if (negotiatedGroup !== TLS_GROUP_X25519MLKEM768) {
    const groupLabel = negotiatedGroup !== undefined ? formatHex16(negotiatedGroup) : "(none)";
    return {
      ok: false,
      negotiated_version: negotiatedVersion,
      negotiated_group: negotiatedGroup,
      hello_retry_request: isHelloRetryRequest,
      detail: `Server negotiated TLS 1.3 group ${groupLabel} instead of X25519MLKEM768 (0x11ec)`,
    };
  }

  return {
    ok: true,
    negotiated_version: negotiatedVersion,
    negotiated_group: negotiatedGroup,
    hello_retry_request: isHelloRetryRequest,
    detail: isHelloRetryRequest
      ? "Server negotiated TLS 1.3 with X25519MLKEM768 (0x11ec) via HelloRetryRequest"
      : "Server negotiated TLS 1.3 with X25519MLKEM768 (0x11ec)",
  };
}

/**
 * Perform a native TCP TLS 1.3 handshake probe offering only `X25519MLKEM768` (`0x11ec`).
 *
 * Reports classical-only `https://` targets as a failure without depending on an external
 * OpenSSL 3.5 binary. For loopback `http://` targets, returns `{ ok: true, skipped: true }`.
 */
export async function probeTlsX25519Mlkem768(
  targetUrl: string | URL,
  options: { timeoutMs?: number } = {},
): Promise<TlsProbeResult> {
  const url = targetUrl instanceof URL ? targetUrl : new URL(targetUrl);
  if (url.protocol !== "https:") {
    return {
      ok: true,
      skipped: true,
      detail: `Target uses ${url.protocol}; TLS 1.3 X25519MLKEM768 (0x11ec) probe applies only to https:// targets`,
    };
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port !== "" ? Number(url.port) : 443;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const clientHello = buildHybridOnlyClientHello(host);

  return await new Promise<TlsProbeResult>((resolve) => {
    let settled = false;
    let buffer: Uint8Array = new Uint8Array(0);
    let handshakeBuf: Uint8Array = new Uint8Array(0);

    const finish = (result: TlsProbeResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };

    const socket = connect({ host, port });

    const timer = setTimeout(() => {
      finish({
        ok: false,
        detail: `TLS 1.3 X25519MLKEM768 probe to ${host}:${port} timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    socket.on("connect", () => {
      socket.write(clientHello);
    });

    socket.on("data", (chunk: Buffer) => {
      buffer = concatBytes([
        buffer,
        new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
      ]);

      while (buffer.byteLength >= 5) {
        const contentType = buffer[0] ?? 0;
        const recordLen = readU16(buffer, 3);
        if (buffer.byteLength < 5 + recordLen) {
          return;
        }
        const recordPayload = buffer.subarray(5, 5 + recordLen);
        buffer = buffer.subarray(5 + recordLen);

        if (contentType === 0x15) {
          finish(parseTlsServerResponse(recordPayload, contentType));
          return;
        }

        if (contentType === 0x16) {
          handshakeBuf = concatBytes([handshakeBuf, recordPayload]);
          if (handshakeBuf.byteLength >= 4) {
            const hsLen = readU24(handshakeBuf, 1);
            if (handshakeBuf.byteLength >= 4 + hsLen) {
              finish(parseTlsServerResponse(handshakeBuf, 0x16));
              return;
            }
          }
          continue;
        }

        finish(parseTlsServerResponse(recordPayload, contentType));
        return;
      }
    });

    socket.on("error", (err: Error) => {
      finish({
        ok: false,
        detail: `TCP connection error during TLS probe to ${host}:${port}: ${err.message}`,
      });
    });

    socket.on("end", () => {
      finish({
        ok: false,
        detail: `Server ${host}:${port} closed connection before sending ServerHello (likely rejected X25519MLKEM768)`,
      });
    });
  });
}
