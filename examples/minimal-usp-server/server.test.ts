import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import {
  generateUuidV7,
  InfoResponseSchema,
  PairResponseSchema,
  USP_BASE_PATH,
  USP_PROTOCOL_VERSION,
} from "../../packages/protocol/src/index";

const SERVER_SCRIPT = resolve(import.meta.dirname, "server.ts");

async function readUntilPairingUrl(
  stream: ReadableStream<Uint8Array>,
  timeoutMs = 5000,
): Promise<{ baseUrl: string; pairingCode: string }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;

  try {
    while (Date.now() < deadline) {
      const remaining = Math.max(1, deadline - Date.now());
      const result = await Promise.race([
        reader.read(),
        Bun.sleep(remaining).then(() => ({ done: true as const, value: undefined })),
      ]);
      if (result.value) {
        buffer += decoder.decode(result.value, { stream: true });
        const match = buffer.match(/(http:\/\/127\.0\.0\.1:\d+)\/#pair=([^\s]+)/);
        if (match?.[1] && match[2]) {
          return { baseUrl: match[1], pairingCode: match[2] };
        }
      }
      if (result.done) {
        break;
      }
    }
    throw new Error(`Timed out waiting for minimal USP server pairing URL. Output:\n${buffer}`);
  } finally {
    reader.releaseLock();
  }
}

describe("examples/minimal-usp-server", () => {
  it("boots, pairs a device, serves /usp/v1/info, and accepts attachment-only messages", async () => {
    const proc = Bun.spawn([process.execPath, SERVER_SCRIPT], {
      env: { ...process.env, PORT: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });

    try {
      const { baseUrl, pairingCode } = await readUntilPairingUrl(proc.stdout);

      const pairRes = await fetch(`${baseUrl}${USP_BASE_PATH}/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: pairingCode,
          device_name: "Smoke Test",
          credential: "bearer",
        }),
      });
      expect(pairRes.status).toBe(200);
      const pairData = PairResponseSchema.parse(await pairRes.json());
      expect(pairData.token).toBeDefined();

      const authHeaders = {
        Authorization: `Bearer ${pairData.token}`,
        "Content-Type": "application/json",
      };

      const infoRes = await fetch(`${baseUrl}${USP_BASE_PATH}/info`, {
        headers: authHeaders,
      });
      expect(infoRes.status).toBe(200);
      const info = InfoResponseSchema.parse(await infoRes.json());
      expect(info.protocol).toBe(USP_PROTOCOL_VERSION);
      expect(info.backend_id).toBe("minimal-example");

      const msgRes = await fetch(`${baseUrl}${USP_BASE_PATH}/sessions/main/messages`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          attachments: [
            {
              name: "note.txt",
              mime_type: "text/plain",
              data: Buffer.from("hello").toString("base64"),
            },
          ],
        }),
      });
      expect(msgRes.status).toBe(202);
      const msgBody = (await msgRes.json()) as { message_id: string; disposition: string };
      expect(msgBody.disposition).toBe("started");
    } finally {
      proc.kill();
      await proc.exited;
    }
  });
});
