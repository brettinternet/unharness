import { afterEach, describe, expect, it } from "bun:test";
import { type Attachment, SendMessageRequestSchema } from "@unharness/protocol";
import { IdempotencyStore, jsonResponse, problemResponse } from "@unharness/protocol/server";
import type { FetchLike } from "../lib/api";
import { getLocalArtifactBlobUrl, purgeArtifactCache } from "../lib/artifact-helpers";
import { fetchArtifactBody } from "../lib/artifacts";
import {
  base64ToBytes,
  bytesToBase64,
  processAttachmentFiles,
  toProtocolAttachments,
  validateAttachmentsLimit,
  validateAttachmentsType,
} from "../lib/attachments";
import { clearInMemoryOutbox, flushOutboxForBackend, sendOrQueueMessage } from "../lib/outbox";
import { useAppStore } from "../state/store";

const SAMPLE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function setupBackend(origin: string, maxAttachmentBytes: number | null = 1024) {
  useAppStore.getState().upsertHomeBackendFromInfo(origin, {
    protocol: "usp/1",
    backend_id: "att-backend",
    display_name: "Attachment Test",
    default_busy_mode: "steer",
    max_attachment_bytes: maxAttachmentBytes ?? undefined,
    scopes: ["read", "send", "approve"],
    commands: [],
    capabilities: {
      create_session: false,
      steer: true,
      follow_up: true,
      stop: true,
      approvals: false,
      batch_approvals: false,
      questions: false,
      artifacts: false,
      voice_stt: false,
      push: false,
    },
  });
}

afterEach(() => {
  clearInMemoryOutbox();
  useAppStore.getState().resetAll();
});

describe("attachment encoding and max_attachment_bytes validation", () => {
  it("encodes images and files to inline base64 attachments, normalizes unnamed pasted images, and refuses oversized or empty files", async () => {
    const pastedImage = new File([SAMPLE_PNG_BYTES], "", { type: "image/png" });
    const noteFile = new File(["hello world"], "notes.txt", { type: "text/plain" });
    const tooLarge = new File([new Uint8Array(200)], "huge.bin", {
      type: "application/octet-stream",
    });
    const emptyFile = new File([], "empty.txt", { type: "text/plain" });

    const result = await processAttachmentFiles([pastedImage, noteFile, tooLarge, emptyFile], 128);

    expect(result.accepted).toHaveLength(2);
    expect(result.rejected).toHaveLength(2);

    const [img, txt] = result.accepted;
    expect(img?.name).toBe("image.png");
    expect(img?.mimeType).toBe("image/png");
    expect(img?.isImage).toBe(true);
    expect(img?.byteSize).toBe(SAMPLE_PNG_BYTES.byteLength);
    expect(base64ToBytes(img?.data ?? "")).toEqual(SAMPLE_PNG_BYTES);

    expect(txt?.name).toBe("notes.txt");
    expect(txt?.mimeType).toBe("text/plain");
    expect(txt?.isImage).toBe(false);
    expect(new TextDecoder().decode(base64ToBytes(txt?.data ?? ""))).toBe("hello world");

    expect(result.rejected[0]?.name).toBe("huge.bin");
    expect(result.rejected[0]?.reason).toContain("exceeds");
    expect(result.rejected[1]?.name).toBe("empty.txt");
    expect(result.rejected[1]?.reason).toContain("empty");

    const protocolAttachments = toProtocolAttachments(result.accepted);
    const validReq = SendMessageRequestSchema.safeParse({
      idempotency_key: "01945c90-7a10-7000-8000-000000000001",
      attachments: protocolAttachments,
    });
    expect(validReq.success).toBe(true);

    // Defense-in-depth send guard refuses any attached item exceeding an updated limit.
    expect(validateAttachmentsLimit(result.accepted, 8)).toHaveLength(2);
    expect(validateAttachmentsLimit(result.accepted, 128)).toHaveLength(0);

    const typeFiltered = await processAttachmentFiles(
      [pastedImage, noteFile, new File(["%PDF"], "doc.pdf", { type: "application/pdf" })],
      128,
      ["image/*", "text/plain"],
    );
    expect(typeFiltered.accepted.map((a) => a.name)).toEqual(["image.png", "notes.txt"]);
    expect(typeFiltered.rejected).toHaveLength(1);
    expect(typeFiltered.rejected[0]?.reason).toContain("doc.pdf");
    expect(typeFiltered.rejected[0]?.reason).toContain("application/pdf");
    expect(validateAttachmentsType(typeFiltered.accepted, ["image/*"])).toHaveLength(1);
    expect(validateAttachmentsType(typeFiltered.accepted, ["image/*", "text/*"])).toHaveLength(0);
  });
});

describe("415 unsupported_media_type recovery and local attachment echo seeding", () => {
  it("restores message text and attachments to the composer on 415 unsupported_media_type", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        if (request.method === "POST" && url.pathname === "/usp/v1/sessions/main/messages") {
          return problemResponse(415, "unsupported_media_type", {
            detail: 'Attachment "archive.zip" (application/zip) is not an accepted attachment type',
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;
    try {
      setupBackend(baseUrl, 4096);
      const attachment: Attachment = {
        name: "archive.zip",
        mime_type: "application/zip",
        data: bytesToBase64(new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
      };
      const { promise } = sendOrQueueMessage({
        backendId: "att-backend",
        origin: baseUrl,
        sessionId: "main",
        text: "Please unpack this",
        attachments: [attachment],
      });
      await promise;

      const backend = useAppStore.getState().backends["att-backend"];
      expect(backend?.threads.main?.optimisticMessages).toHaveLength(0);
      expect(backend?.composerDrafts.main).toBe("Please unpack this");
      expect(backend?.composerAttachments.main).toHaveLength(1);
      expect(backend?.composerAttachments.main?.[0]?.name).toBe("archive.zip");
      expect(backend?.composerErrors.main).toContain("not an accepted attachment type");
    } finally {
      server.stop(true);
    }
  });

  it("seeds local attachment bytes on echoed message.created so thumbnails and ArtifactViewer never refetch", async () => {
    purgeArtifactCache("att-backend");
    setupBackend("https://att.example.test", 4096);

    const attachment: Attachment = {
      name: "photo.png",
      mime_type: "image/png",
      data: bytesToBase64(SAMPLE_PNG_BYTES),
    };
    const idempotencyKey = "01945c90-7a10-7000-8000-000000000099";

    useAppStore.getState().addOptimisticMessage("att-backend", "main", {
      idempotencyKey,
      sessionId: "main",
      text: "Check this",
      attachmentNames: ["photo.png"],
      attachments: [attachment],
      createdAt: "2026-12-17T00:00:00Z",
      status: "sent",
    });

    useAppStore.getState().applyStreamEvent("att-backend", {
      stream: "session",
      sessionId: "main",
      epoch: "ep1",
      event: {
        known: true,
        durable: true,
        event: "artifact.created",
        data: {
          seq: 1,
          ts: "2026-12-17T00:00:01Z",
          artifact_id: "art_local_1",
          message_id: "msg_local_1",
          kind: "image",
          title: "photo.png",
          mime_type: "image/png",
          byte_size: SAMPLE_PNG_BYTES.byteLength,
        },
      },
    });

    useAppStore.getState().applyStreamEvent("att-backend", {
      stream: "session",
      sessionId: "main",
      epoch: "ep1",
      event: {
        known: true,
        durable: true,
        event: "message.created",
        data: {
          seq: 2,
          ts: "2026-12-17T00:00:01Z",
          message_id: "msg_local_1",
          role: "user",
          origin: "user",
          idempotency_key: idempotencyKey,
          disposition: "started",
          parts: [
            { type: "text", text: "Check this" },
            { type: "artifact", artifact_id: "art_local_1" },
          ],
        },
      },
    });

    expect(
      useAppStore.getState().backends["att-backend"]?.threads.main?.optimisticMessages,
    ).toHaveLength(0);

    let fetchCalls = 0;
    const result = await fetchArtifactBody(
      "https://att.example.test",
      "att-backend",
      "art_local_1",
      {
        fetchFn: () => {
          fetchCalls += 1;
          return Promise.reject(new Error("Should not refetch locally seeded bytes"));
        },
      },
    );
    expect(fetchCalls).toBe(0);
    expect(result.source).toBe("cache");
    expect(Array.from(result.entry.bytes)).toEqual(Array.from(SAMPLE_PNG_BYTES));
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      expect(getLocalArtifactBlobUrl("att-backend", "art_local_1")?.startsWith("blob:")).toBe(true);
    }
    purgeArtifactCache("att-backend");
  });
});

describe("413 payload_too_large recovery", () => {
  it("restores message text and attachments to the composer and clears the optimistic bubble", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        if (request.method === "POST" && url.pathname === "/usp/v1/sessions/main/messages") {
          return problemResponse(413, "payload_too_large", {
            detail: "Combined attachment payload exceeds server limit",
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      setupBackend(baseUrl, 4096);
      const attachment: Attachment = {
        name: "photo.png",
        mime_type: "image/png",
        data: bytesToBase64(SAMPLE_PNG_BYTES),
      };

      const { promise } = sendOrQueueMessage({
        backendId: "att-backend",
        origin: baseUrl,
        sessionId: "main",
        text: "Please inspect this photo",
        attachments: [attachment],
      });

      await promise;

      const backend = useAppStore.getState().backends["att-backend"];
      expect(backend?.threads.main?.optimisticMessages).toHaveLength(0);
      expect(backend?.composerDrafts.main).toBe("Please inspect this photo");
      expect(backend?.composerAttachments.main).toHaveLength(1);
      expect(backend?.composerAttachments.main?.[0]?.name).toBe("photo.png");
      expect(backend?.composerAttachments.main?.[0]?.data).toBe(attachment.data);
      expect(backend?.composerErrors.main).toContain("exceeds server limit");
    } finally {
      server.stop(true);
    }
  });
});

describe("offline outbox delivery with inline attachments", () => {
  it("queues a message with attachments while offline and delivers it once with the same idempotency_key on reconnect", async () => {
    const idempotency = new IdempotencyStore();
    const received: Array<{
      idempotencyKey: string;
      text?: string;
      attachments?: Attachment[];
    }> = [];
    let createdCount = 0;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (request.method === "POST" && url.pathname === "/usp/v1/sessions/main/messages") {
          const parsed = SendMessageRequestSchema.parse(await request.json());
          const result = await idempotency.execute(
            {
              deviceId: "dev_att",
              route: "POST /sessions/main/messages",
              idempotencyKey: parsed.idempotency_key,
            },
            parsed,
            () => {
              createdCount += 1;
              received.push({
                idempotencyKey: parsed.idempotency_key,
                text: parsed.text,
                attachments: parsed.attachments,
              });
              return { message_id: `msg_att_${createdCount}`, disposition: "started" };
            },
          );
          if (result.status === "conflict") {
            return jsonResponse(result.problem, 409);
          }
          return jsonResponse(result.value, 202);
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      setupBackend(baseUrl, 4096);
      let offline = true;
      const flakyFetch: FetchLike = (input, init) => {
        if (offline) {
          return Promise.reject(new TypeError("Offline"));
        }
        return fetch(input, init);
      };

      const attachment: Attachment = {
        name: "receipt.png",
        mime_type: "image/png",
        data: bytesToBase64(SAMPLE_PNG_BYTES),
      };

      const { idempotencyKey, promise } = sendOrQueueMessage({
        backendId: "att-backend",
        origin: baseUrl,
        sessionId: "main",
        text: "Expense receipt",
        attachments: [attachment],
        fetchFn: flakyFetch,
      });

      await promise;

      const waiting =
        useAppStore.getState().backends["att-backend"]?.threads.main?.optimisticMessages[0];
      expect(waiting?.status).toBe("waiting");
      expect(waiting?.attachmentNames).toEqual(["receipt.png"]);
      expect(createdCount).toBe(0);

      // Reconnect and flush twice to verify once-only delivery.
      offline = false;
      await flushOutboxForBackend("att-backend", baseUrl, { fetchFn: flakyFetch });
      await flushOutboxForBackend("att-backend", baseUrl, { fetchFn: flakyFetch });

      expect(createdCount).toBe(1);
      expect(received).toHaveLength(1);
      expect(received[0]?.idempotencyKey).toBe(idempotencyKey);
      expect(received[0]?.text).toBe("Expense receipt");
      expect(received[0]?.attachments).toEqual([attachment]);

      const delivered =
        useAppStore.getState().backends["att-backend"]?.threads.main?.optimisticMessages[0];
      expect(delivered?.status).toBe("sent");
      expect(delivered?.messageId).toBe("msg_att_1");
    } finally {
      server.stop(true);
    }
  });
});
