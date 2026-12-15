import { describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:net";
import {
  buildHybridOnlyClientHello,
  probeTlsX25519Mlkem768,
  TLS_GROUP_X25519MLKEM768,
  TLS_VERSION_1_3,
} from "../conformance/tls-probe";

function u16(v: number): Uint8Array {
  return new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
}

function u24(v: number): Uint8Array {
  return new Uint8Array([(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.byteLength;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function buildMockServerHello(options: {
  supportedVersion?: number;
  keyShareGroup?: number;
}): Uint8Array {
  const random = new Uint8Array(32).fill(0x42);
  const exts: Uint8Array[] = [];
  if (options.supportedVersion !== undefined) {
    exts.push(concat([u16(0x002b), u16(2), u16(options.supportedVersion)]));
  }
  if (options.keyShareGroup !== undefined) {
    const shareBody = new Uint8Array(32).fill(0xab);
    const keyShare = concat([u16(options.keyShareGroup), u16(shareBody.byteLength), shareBody]);
    exts.push(concat([u16(0x0033), u16(keyShare.byteLength), keyShare]));
  }
  const extBlock = concat(exts);
  const body = concat([
    new Uint8Array([0x03, 0x03]), // legacy_version TLS 1.2
    random,
    new Uint8Array([0x00]), // session_id len 0
    new Uint8Array([0x13, 0x01]), // TLS_AES_128_GCM_SHA256
    new Uint8Array([0x00]), // compression null
    u16(extBlock.byteLength),
    extBlock,
  ]);
  const handshake = concat([new Uint8Array([0x02]), u24(body.byteLength), body]);
  return concat([new Uint8Array([0x16, 0x03, 0x03]), u16(handshake.byteLength), handshake]);
}

function buildTlsAlert(level: number, description: number): Uint8Array {
  return new Uint8Array([0x15, 0x03, 0x03, 0x00, 0x02, level, description]);
}

async function withMockTcpServer(
  responseBytes: Uint8Array,
  fn: (port: number, receivedClientHello: () => Uint8Array) => Promise<void>,
): Promise<void> {
  let received = new Uint8Array(0);
  const server: Server = createServer((socket) => {
    socket.once("data", (chunk) => {
      if (typeof chunk === "string") {
        received = new TextEncoder().encode(chunk);
      } else {
        received = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      }
      socket.write(responseBytes);
      socket.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Expected TCP AddressInfo");
  }

  try {
    await fn(address.port, () => received);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("native TCP TLS 1.3 X25519MLKEM768 (0x11ec) probe", () => {
  test("skips loopback http:// targets cleanly", async () => {
    const result = await probeTlsX25519Mlkem768("http://127.0.0.1:4174");
    expect(result.ok).toBe(true);
    expect(result.skipped).toBe(true);
  });

  test("passes when server negotiates TLS 1.3 with X25519MLKEM768 (0x11ec)", async () => {
    const serverHello = buildMockServerHello({
      supportedVersion: TLS_VERSION_1_3,
      keyShareGroup: TLS_GROUP_X25519MLKEM768,
    });

    await withMockTcpServer(serverHello, async (port, getClientHello) => {
      const result = await probeTlsX25519Mlkem768(`https://127.0.0.1:${port}`);
      expect(result.ok).toBe(true);
      expect(result.negotiated_version).toBe(TLS_VERSION_1_3);
      expect(result.negotiated_group).toBe(TLS_GROUP_X25519MLKEM768);
      // Verify the probe actually sent a TLS ClientHello record
      const ch = getClientHello();
      expect(ch[0]).toBe(0x16);
      expect(ch[5]).toBe(0x01);
    });
  });

  test("fails when server negotiates classical-only X25519 (0x001d)", async () => {
    const classicalHello = buildMockServerHello({
      supportedVersion: TLS_VERSION_1_3,
      keyShareGroup: 0x001d,
    });

    await withMockTcpServer(classicalHello, async (port) => {
      const result = await probeTlsX25519Mlkem768(`https://127.0.0.1:${port}`);
      expect(result.ok).toBe(false);
      expect(result.negotiated_group).toBe(0x001d);
      expect(result.detail).toContain("0x001d");
      expect(result.detail).toContain("0x11ec");
    });
  });

  test("fails with alert diagnostic when classical-only server returns TLS handshake_failure", async () => {
    const alert = buildTlsAlert(2, 40); // fatal handshake_failure

    await withMockTcpServer(alert, async (port) => {
      const result = await probeTlsX25519Mlkem768(`https://127.0.0.1:${port}`);
      expect(result.ok).toBe(false);
      expect(result.alert_description).toBe(40);
      expect(result.detail).toContain("handshake_failure");
    });
  });

  test("fails when server downgrades to TLS 1.2", async () => {
    const tls12Hello = buildMockServerHello({});

    await withMockTcpServer(tls12Hello, async (port) => {
      const result = await probeTlsX25519Mlkem768(`https://127.0.0.1:${port}`);
      expect(result.ok).toBe(false);
      expect(result.negotiated_version).toBe(0x0303);
      expect(result.detail).toContain("TLS 1.3");
    });
  });

  test("ClientHello carries SNI for DNS hostnames and valid 0x11ec key_share", () => {
    const hello = buildHybridOnlyClientHello("agent.example.ts.net");
    expect(hello[0]).toBe(0x16);
    expect(hello[5]).toBe(0x01);
    const decoded = new TextDecoder().decode(hello);
    expect(decoded).toContain("agent.example.ts.net");
    // 1216-byte X25519MLKEM768 key_share guarantees ClientHello > 1300 bytes
    expect(hello.byteLength).toBeGreaterThan(1300);
  });
});
