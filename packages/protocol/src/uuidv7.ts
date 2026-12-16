let lastTimestampMs = 0;
let lastSeq = 0;

function hexByte(value: number | undefined): string {
  return (value ?? 0).toString(16).padStart(2, "0");
}

/**
 * Generate an RFC 9562 UUIDv7 string suitable for USP `idempotency_key` (`z.uuidv7()`).
 * Uses `crypto.getRandomValues` and maintains sub-millisecond monotonicity within a process/tab.
 */
export function generateUuidV7(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);

  const nowMs = Date.now();
  let ts = nowMs;
  if (ts <= lastTimestampMs) {
    lastSeq = (lastSeq + 1) & 0x0fff;
    if (lastSeq === 0) {
      ts = lastTimestampMs + 1;
    } else {
      ts = lastTimestampMs;
    }
  } else {
    lastSeq = (((bytes[6] ?? 0) & 0x0f) << 8) | (bytes[7] ?? 0);
  }
  lastTimestampMs = ts;

  // 48-bit big-endian Unix timestamp in ms
  const tsHigh = Math.floor(ts / 0x100000000);
  const tsLow = ts >>> 0;
  bytes[0] = (tsHigh >>> 8) & 0xff;
  bytes[1] = tsHigh & 0xff;
  bytes[2] = (tsLow >>> 24) & 0xff;
  bytes[3] = (tsLow >>> 16) & 0xff;
  bytes[4] = (tsLow >>> 8) & 0xff;
  bytes[5] = tsLow & 0xff;

  // Version 7 + 12-bit monotonic sequence
  bytes[6] = 0x70 | ((lastSeq >>> 8) & 0x0f);
  bytes[7] = lastSeq & 0xff;

  // RFC 4122/9562 variant (10xx)
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  return (
    hexByte(bytes[0]) +
    hexByte(bytes[1]) +
    hexByte(bytes[2]) +
    hexByte(bytes[3]) +
    "-" +
    hexByte(bytes[4]) +
    hexByte(bytes[5]) +
    "-" +
    hexByte(bytes[6]) +
    hexByte(bytes[7]) +
    "-" +
    hexByte(bytes[8]) +
    hexByte(bytes[9]) +
    "-" +
    hexByte(bytes[10]) +
    hexByte(bytes[11]) +
    hexByte(bytes[12]) +
    hexByte(bytes[13]) +
    hexByte(bytes[14]) +
    hexByte(bytes[15])
  );
}
