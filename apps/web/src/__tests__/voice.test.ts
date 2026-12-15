import { afterEach, describe, expect, it } from "bun:test";
import { jsonResponse, problemResponse } from "@unharness/protocol/server";
import { type FetchLike, transcribeAudio, UspApiError } from "../lib/api";
import { sendOrQueueMessage } from "../lib/outbox";
import {
  classifyVoiceError,
  computeByteRmsLevel,
  formatRecordingDuration,
  mergeTranscriptIntoDraft,
  selectSupportedAudioMimeType,
} from "../lib/voice";
import { useAppStore } from "../state/store";

afterEach(() => {
  useAppStore.getState().resetAll();
});

describe("voice codec selection", () => {
  it("prefers audio/webm;codecs=opus when supported, falling back to audio/mp4 on Safari-like runtimes", () => {
    const chromiumLike = {
      isTypeSupported: (mime: string) => mime === "audio/webm;codecs=opus" || mime === "audio/webm",
    };
    expect(selectSupportedAudioMimeType(chromiumLike)).toBe("audio/webm;codecs=opus");

    const safariLike = {
      isTypeSupported: (mime: string) => mime === "audio/mp4",
    };
    expect(selectSupportedAudioMimeType(safariLike)).toBe("audio/mp4");

    const unsupported = {
      isTypeSupported: () => false,
    };
    expect(selectSupportedAudioMimeType(unsupported)).toBeNull();
    expect(selectSupportedAudioMimeType(undefined)).toBeNull();
  });
});

describe("audio level meter, transcript merge, and error classification", () => {
  it("computes bounded normalized RMS levels from 8-bit time-domain samples", () => {
    expect(computeByteRmsLevel([])).toBe(0);
    expect(computeByteRmsLevel(new Uint8Array(64).fill(128))).toBe(0);

    const speech = new Uint8Array(64);
    for (let i = 0; i < speech.length; i += 1) {
      speech[i] = i % 2 === 0 ? 156 : 100;
    }
    const speechLevel = computeByteRmsLevel(speech);
    expect(speechLevel).toBeGreaterThan(0.5);
    expect(speechLevel).toBeLessThanOrEqual(1);

    const loud = new Uint8Array(64);
    for (let i = 0; i < loud.length; i += 1) {
      loud[i] = i % 2 === 0 ? 255 : 0;
    }
    expect(computeByteRmsLevel(loud)).toBe(1);
  });

  it("merges transcripts into composer drafts without losing typed text", () => {
    expect(mergeTranscriptIntoDraft("", "  Check calendar  ")).toBe("Check calendar");
    expect(mergeTranscriptIntoDraft("Note:", "Check calendar")).toBe("Note: Check calendar");
    expect(mergeTranscriptIntoDraft("Line 1\n", "Check calendar")).toBe("Line 1\nCheck calendar");
    expect(mergeTranscriptIntoDraft("Keep me", "   ")).toBe("Keep me");
  });

  it("formats recording durations and classifies permission denial, cancel, and API errors", () => {
    expect(formatRecordingDuration(0)).toBe("0:00");
    expect(formatRecordingDuration(65_400)).toBe("1:05");

    const denied = Object.assign(new Error("Permission dismissed"), { name: "NotAllowedError" });
    expect(classifyVoiceError(denied)).toEqual({
      kind: "permission_denied",
      message: "Microphone permission denied",
    });

    const canceled = Object.assign(new Error("Aborted"), { name: "AbortError" });
    expect(classifyVoiceError(canceled).kind).toBe("aborted");

    expect(classifyVoiceError(new UspApiError(413, "payload_too_large", "Too big")).kind).toBe(
      "too_large",
    );
    expect(classifyVoiceError(new UspApiError(401, "unauthorized", "Expired")).kind).toBe(
      "unauthorized",
    );
    expect(classifyVoiceError(new UspApiError(403, "forbidden", "Denied")).kind).toBe("forbidden");
  });
});

describe("transcribeAudio API and voice client_context", () => {
  it("uploads raw audio with probed Content-Type to /usp/v0/transcribe and returns transcript text", async () => {
    const captured: Array<{ url: string; contentType: string | null; byteLength: number }> = [];
    const mockFetch: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      const body = init?.body;
      let byteLength = 0;
      if (body instanceof Blob) {
        byteLength = body.size;
      } else if (body instanceof ArrayBuffer) {
        byteLength = body.byteLength;
      }
      captured.push({
        url: String(input),
        contentType: headers.get("content-type"),
        byteLength,
      });
      return jsonResponse({ text: "Check afternoon calendar" }, 200);
    };

    const result = await transcribeAudio(
      "http://127.0.0.1:4174",
      new Uint8Array([1, 2, 3, 4, 5, 6]),
      "audio/mp4",
      { fetchFn: mockFetch },
    );

    expect(result.text).toBe("Check afternoon calendar");
    expect(captured).toEqual([
      {
        url: "http://127.0.0.1:4174/usp/v0/transcribe",
        contentType: "audio/mp4",
        byteLength: 6,
      },
    ]);
  });

  it("throws UspApiError with problem code on /transcribe failure", async () => {
    const mockFetch: FetchLike = async () =>
      problemResponse(413, "payload_too_large", { detail: "Audio exceeds limit" });

    let caught: unknown;
    try {
      await transcribeAudio(
        "http://127.0.0.1:4174",
        new Uint8Array([1, 2, 3]),
        "audio/webm;codecs=opus",
        { fetchFn: mockFetch },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(UspApiError);
    expect((caught as UspApiError).status).toBe(413);
    expect((caught as UspApiError).code).toBe("payload_too_large");
  });

  it("sends client_context.input = voice when a reviewed transcript is submitted", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const mockFetch: FetchLike = async (_input, init) => {
      sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({ message_id: "msg_voice_1", disposition: "started" }, 202);
    };

    const { promise } = sendOrQueueMessage({
      backendId: "test-backend",
      origin: "http://127.0.0.1:4174",
      sessionId: "main",
      text: "Check afternoon calendar",
      input: "voice",
      fetchFn: mockFetch,
    });
    await promise;

    expect(sentBodies).toHaveLength(1);
    expect((sentBodies[0]?.client_context as { input?: string })?.input).toBe("voice");
  });
});
