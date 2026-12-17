import type { LiveVoiceTransport } from "@unharness/protocol";
import type {
  AppendLiveContextInput,
  LiveAudioSink,
  LiveProviderEvent,
  LiveProviderSession,
  LiveVoiceProvider,
  StartWebRtcCallInput,
  StartWebRtcCallResult,
  StartWebSocketCallInput,
  StartWebSocketCallResult,
} from "./provider";

export class FakeLiveProviderSession implements LiveProviderSession {
  readonly providerCallId: string;
  readonly transport: LiveVoiceTransport;
  readonly instructions: string;
  readonly voice?: string;
  readonly sessionId: string;

  readonly injectedContexts: AppendLiveContextInput[] = [];
  readonly receivedAudioChunks: Uint8Array[] = [];
  readonly muteHistory: boolean[] = [];
  flushCount = 0;
  closed = false;
  closeReason?: string;

  private readonly listeners = new Set<(event: LiveProviderEvent) => void>();
  private readonly audioQueue: Uint8Array[] = [];
  private readonly audioWaiters: Array<(result: IteratorResult<Uint8Array>) => void> = [];

  constructor(input: {
    providerCallId: string;
    transport: LiveVoiceTransport;
    instructions: string;
    voice?: string;
    sessionId: string;
  }) {
    this.providerCallId = input.providerCallId;
    this.transport = input.transport;
    this.instructions = input.instructions;
    this.voice = input.voice;
    this.sessionId = input.sessionId;
  }

  onEvent(listener: (event: LiveProviderEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: LiveProviderEvent): void {
    if (this.closed) {
      return;
    }
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }

  pushOutputAudio(chunk: Uint8Array): void {
    if (this.closed) {
      return;
    }
    const waiter = this.audioWaiters.shift();
    if (waiter !== undefined) {
      waiter({ value: chunk, done: false });
    } else {
      this.audioQueue.push(chunk);
    }
  }

  createAudioSink(): LiveAudioSink {
    return {
      write: (pcm16: Uint8Array) => {
        this.receivedAudioChunks.push(new Uint8Array(pcm16));
      },
      flush: () => {
        this.flushCount += 1;
      },
      close: () => {
        this.closeAudioStream();
      },
    };
  }

  createAudioStream(): AsyncIterable<Uint8Array> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<Uint8Array>> => {
          const queued = this.audioQueue.shift();
          if (queued !== undefined) {
            return Promise.resolve({ value: queued, done: false });
          }
          if (this.closed) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise<IteratorResult<Uint8Array>>((resolve) => {
            this.audioWaiters.push(resolve);
          });
        },
      }),
    };
  }

  appendContext(input: AppendLiveContextInput): void {
    this.injectedContexts.push({ ...input });
  }

  mute(muted: boolean): void {
    this.muteHistory.push(muted);
  }

  flush(): void {
    this.flushCount += 1;
  }

  close(reason?: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.closeReason = reason;
    this.closeAudioStream();
    this.listeners.clear();
  }

  private closeAudioStream(): void {
    while (this.audioWaiters.length > 0) {
      const waiter = this.audioWaiters.shift();
      waiter?.({ value: undefined, done: true });
    }
  }
}

export interface FakeLiveVoiceProviderOptions {
  id?: string;
  transports?: readonly LiveVoiceTransport[];
  sampleRate?: number;
  onSessionCreated?: (session: FakeLiveProviderSession) => void;
}

/**
 * Deterministic in-memory `LiveVoiceProvider` for unit tests and the reference-server
 * `live-voice` scenario. Exercises both `webrtc` and `websocket` transports with zero network I/O.
 */
export class FakeLiveVoiceProvider implements LiveVoiceProvider {
  readonly id: string;
  readonly transports: readonly LiveVoiceTransport[];
  readonly sampleRate: number;
  readonly sessions: FakeLiveProviderSession[] = [];
  private readonly onSessionCreated?: (session: FakeLiveProviderSession) => void;
  private callCounter = 0;

  constructor(options: FakeLiveVoiceProviderOptions = {}) {
    this.id = options.id ?? "fake-live-voice";
    this.transports = options.transports ?? ["websocket", "webrtc"];
    this.sampleRate = options.sampleRate ?? 24_000;
    this.onSessionCreated = options.onSessionCreated;
  }

  getLatestSession(): FakeLiveProviderSession | undefined {
    return this.sessions[this.sessions.length - 1];
  }

  async startWebRtcCall(input: StartWebRtcCallInput): Promise<StartWebRtcCallResult> {
    this.callCounter += 1;
    const providerCallId = `fake_webrtc_${String(this.callCounter).padStart(2, "0")}`;
    const session = new FakeLiveProviderSession({
      providerCallId,
      transport: "webrtc",
      instructions: input.instructions,
      voice: input.voice,
      sessionId: input.sessionId,
    });
    this.sessions.push(session);
    this.onSessionCreated?.(session);

    const sdpAnswer = [
      "v=0",
      `o=- ${this.callCounter} 2 IN IP4 127.0.0.1`,
      "s=unharness-fake-live-voice",
      "t=0 0",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=rtpmap:111 opus/48000/2",
      "",
    ].join("\r\n");

    return {
      sdpAnswer,
      providerCallId,
      session,
    };
  }

  async startWebSocketCall(input: StartWebSocketCallInput): Promise<StartWebSocketCallResult> {
    this.callCounter += 1;
    const providerCallId = `fake_ws_${String(this.callCounter).padStart(2, "0")}`;
    const session = new FakeLiveProviderSession({
      providerCallId,
      transport: "websocket",
      instructions: input.instructions,
      voice: input.voice,
      sessionId: input.sessionId,
    });
    this.sessions.push(session);
    this.onSessionCreated?.(session);

    return {
      providerCallId,
      session,
      sampleRate: this.sampleRate,
      encoding: "pcm16",
      audioSink: session.createAudioSink(),
      audioStream: session.createAudioStream(),
    };
  }
}
