import {
  LIVE_AUDIO_AUTH_TIMEOUT_SECONDS,
  LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED,
  LiveAudioClientFrameSchema,
  type LiveAudioServerFrame,
  type LiveVoiceAudioEncoding,
} from "@unharness/protocol";
import type { LiveAudioTicketManager } from "@unharness/protocol/server";
import type { LiveAudioSink, LiveProviderSession } from "./provider";

/**
 * Resample mono little-endian signed 16-bit PCM (`pcm16`) between sample rates using linear
 * interpolation. Returns the input buffer directly when `fromRate === toRate`.
 */
export function resamplePcm16Mono(input: Uint8Array, fromRate: number, toRate: number): Uint8Array {
  if (!Number.isFinite(fromRate) || !Number.isFinite(toRate) || fromRate <= 0 || toRate <= 0) {
    throw new RangeError(`Invalid PCM16 sample rates: ${String(fromRate)} -> ${String(toRate)}`);
  }
  if (fromRate === toRate || input.byteLength < 2) {
    return input;
  }

  const inputSamples = Math.floor(input.byteLength / 2);
  const outputSamples = Math.max(1, Math.round((inputSamples * toRate) / fromRate));
  const inputView = new DataView(input.buffer, input.byteOffset, inputSamples * 2);
  const output = new Uint8Array(outputSamples * 2);
  const outputView = new DataView(output.buffer);

  const ratio = fromRate / toRate;
  for (let i = 0; i < outputSamples; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.min(inputSamples - 1, Math.floor(srcPos));
    const idx1 = Math.min(inputSamples - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const s0 = inputView.getInt16(idx0 * 2, true);
    const s1 = inputView.getInt16(idx1 * 2, true);
    const interpolated = Math.round(s0 + (s1 - s0) * frac);
    const clamped = Math.max(-32768, Math.min(32767, interpolated));
    outputView.setInt16(i * 2, clamped, true);
  }

  return output;
}

/** Minimal transport-agnostic socket interface compatible with `Bun.ServerWebSocket` and tests. */
export interface LiveAudioSocketAdapter {
  sendText(text: string): void;
  sendBinary(bytes: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface LiveAudioRelayOptions {
  socket: LiveAudioSocketAdapter;
  ticketManager: LiveAudioTicketManager;
  sessionId: string;
  callId: string;
  clientSampleRate: number;
  providerSampleRate: number;
  encoding?: LiveVoiceAudioEncoding;
  providerSession: LiveProviderSession;
  audioSink: LiveAudioSink;
  audioStream: AsyncIterable<Uint8Array>;
  /** Unauthenticated socket timeout in ms (default: 5,000 ms per USP §11). */
  authTimeoutMs?: number;
  onAuthenticated?: (deviceId: string) => void;
  onMuteChange?: (muted: boolean) => void;
  onClose?: (code: number, reason: string) => void;
}

/**
 * Backend WebSocket audio relay for `transport: "websocket"`:
 * - enforces first-frame `auth` with single-use `audio_ticket` within 5 seconds (`4401` on failure)
 * - pipes mono PCM16 binary frames between browser and provider with resampling when rates differ
 * - handles `mute`, `flush` (barge-in both directions), and `ping`/`pong` JSON control frames
 */
export class LiveAudioRelay {
  private readonly socket: LiveAudioSocketAdapter;
  private readonly ticketManager: LiveAudioTicketManager;
  private readonly sessionId: string;
  private readonly callId: string;
  private readonly clientSampleRate: number;
  private readonly providerSampleRate: number;
  private readonly encoding: LiveVoiceAudioEncoding;
  private readonly providerSession: LiveProviderSession;
  private readonly audioSink: LiveAudioSink;
  private readonly audioStream: AsyncIterable<Uint8Array>;
  private readonly authTimeoutMs: number;
  private readonly onAuthenticated?: (deviceId: string) => void;
  private readonly onMuteChange?: (muted: boolean) => void;
  private readonly onClose?: (code: number, reason: string) => void;

  private authenticated = false;
  private muted = false;
  private closed = false;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeProvider: (() => void) | null = null;

  constructor(options: LiveAudioRelayOptions) {
    this.socket = options.socket;
    this.ticketManager = options.ticketManager;
    this.sessionId = options.sessionId;
    this.callId = options.callId;
    this.clientSampleRate = options.clientSampleRate;
    this.providerSampleRate = options.providerSampleRate;
    this.encoding = options.encoding ?? "pcm16";
    this.providerSession = options.providerSession;
    this.audioSink = options.audioSink;
    this.audioStream = options.audioStream;
    this.authTimeoutMs = options.authTimeoutMs ?? LIVE_AUDIO_AUTH_TIMEOUT_SECONDS * 1000;
    this.onAuthenticated = options.onAuthenticated;
    this.onMuteChange = options.onMuteChange;
    this.onClose = options.onClose;
  }

  /** Arm the unauthenticated 5-second timeout immediately upon WebSocket open. */
  start(): void {
    if (this.closed || this.authTimer !== null) {
      return;
    }
    this.authTimer = setTimeout(() => {
      if (!this.authenticated && !this.closed) {
        this.sendFrame({
          type: "error",
          code: "unauthorized",
          message: "Authentication timeout waiting for first-frame audio_ticket",
        });
        this.close(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED, "auth_timeout");
      }
    }, this.authTimeoutMs);
  }

  isAuthenticated(): boolean {
    return this.authenticated;
  }

  isClosed(): boolean {
    return this.closed;
  }

  /** Handle an incoming WebSocket message (JSON text control frame or PCM16 binary frame). */
  async handleMessage(message: string | Uint8Array | ArrayBuffer): Promise<void> {
    if (this.closed) {
      return;
    }

    if (typeof message !== "string") {
      if (!this.authenticated) {
        this.sendFrame({
          type: "error",
          code: "unauthorized",
          message: "First frame must be a JSON auth message",
        });
        this.close(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED, "unauthenticated_binary");
        return;
      }
      if (this.muted) {
        return;
      }
      const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
      const resampled = resamplePcm16Mono(bytes, this.clientSampleRate, this.providerSampleRate);
      await this.audioSink.write(resampled);
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(message);
    } catch {
      this.sendFrame({
        type: "error",
        code: "invalid_request",
        message: "Control frame must be valid JSON",
      });
      if (!this.authenticated) {
        this.close(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED, "invalid_auth_json");
      }
      return;
    }

    const parsed = LiveAudioClientFrameSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.sendFrame({
        type: "error",
        code: this.authenticated ? "invalid_request" : "unauthorized",
        message: parsed.error.message,
      });
      if (!this.authenticated) {
        this.close(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED, "invalid_auth_frame");
      }
      return;
    }

    const frame = parsed.data;
    if (!this.authenticated) {
      if (frame.type !== "auth") {
        this.sendFrame({
          type: "error",
          code: "unauthorized",
          message: "First frame must be an auth frame",
        });
        this.close(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED, "missing_auth");
        return;
      }

      const verified = await this.ticketManager.verifyAndConsume({
        ticket: frame.ticket,
        sessionId: this.sessionId,
        callId: this.callId,
      });
      if (!verified.ok) {
        this.sendFrame({
          type: "error",
          code: "unauthorized",
          message: `Audio ticket rejected (${verified.reason})`,
        });
        this.close(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED, verified.reason);
        return;
      }

      if (this.authTimer !== null) {
        clearTimeout(this.authTimer);
        this.authTimer = null;
      }
      this.authenticated = true;
      this.sendFrame({
        type: "ready",
        call_id: this.callId,
        sample_rate: this.clientSampleRate,
        encoding: this.encoding,
      });
      this.onAuthenticated?.(verified.record.device_id);
      this.attachProviderOutput();
      return;
    }

    switch (frame.type) {
      case "auth": {
        this.sendFrame({
          type: "error",
          code: "invalid_request",
          message: "Socket is already authenticated",
        });
        break;
      }
      case "mute": {
        this.muted = frame.muted;
        this.onMuteChange?.(frame.muted);
        await this.providerSession.mute?.(frame.muted);
        break;
      }
      case "flush": {
        await this.audioSink.flush();
        await this.providerSession.flush?.();
        break;
      }
      case "ping": {
        this.sendFrame({
          type: "pong",
          ...(frame.ts !== undefined ? { ts: frame.ts } : {}),
        });
        break;
      }
    }
  }

  /** Notify relay that the underlying client socket closed. */
  handleSocketClosed(code = 1000, reason = "closed"): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.cleanup();
    this.onClose?.(code, reason);
  }

  /** Close the relay and underlying client socket. */
  close(code = 1000, reason = "closed"): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.cleanup();
    try {
      this.socket.close(code, reason);
    } catch {
      // Ignore already-closed sockets.
    }
    this.onClose?.(code, reason);
  }

  private attachProviderOutput(): void {
    // Forward provider barge-in (`interrupted`) as a `flush` frame so client drops queued audio.
    this.unsubscribeProvider = this.providerSession.onEvent((event) => {
      if (this.closed) {
        return;
      }
      if (event.type === "interrupted") {
        this.sendFrame({ type: "flush" });
      }
    });

    void this.pumpProviderAudio();
  }

  private async pumpProviderAudio(): Promise<void> {
    try {
      for await (const chunk of this.audioStream) {
        if (this.closed) {
          break;
        }
        const resampled = resamplePcm16Mono(chunk, this.providerSampleRate, this.clientSampleRate);
        this.socket.sendBinary(resampled);
      }
    } catch {
      // Provider audio stream closed or errored; relay teardown follows session lifecycle.
    }
  }

  private sendFrame(frame: LiveAudioServerFrame): void {
    if (this.closed) {
      return;
    }
    try {
      this.socket.sendText(JSON.stringify(frame));
    } catch {
      // Ignore write failure on closing socket.
    }
  }

  private cleanup(): void {
    if (this.authTimer !== null) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    if (this.unsubscribeProvider !== null) {
      this.unsubscribeProvider();
      this.unsubscribeProvider = null;
    }
  }
}
