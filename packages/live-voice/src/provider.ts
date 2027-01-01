import type { LiveVoiceAudioEncoding, LiveVoiceTransport } from "@unharness/protocol";

export type LiveContextChannel = "commentary" | "speakable";

export interface AppendLiveContextInput {
  text: string;
  channel: LiveContextChannel;
  correlationId?: string;
}

export type LiveProviderAction =
  | {
      kind: "delegate";
      task: string;
      mode?: "auto" | "steer" | "follow_up";
    }
  | {
      kind: "steer";
      task: string;
    }
  | {
      kind: "status";
    }
  | {
      kind: "cancel_current";
    }
  | {
      kind: "cancel_subagent";
      subagentId?: string;
    }
  | {
      kind: "answer_question";
      questionId: string;
      answer: string;
      optionId?: string;
    }
  | {
      /** Pull the user's current unsubmitted composer draft into staged context when referenced. */
      kind: "take_composer_draft";
      reason?: string;
    }
  | {
      /** Spoken approval attempts are always rejected by LiveCallController (screen-only invariant). */
      kind: "approve";
      approvalId?: string;
    };

export type LiveProviderEvent =
  | {
      type: "user_speech_committed";
      turnId: string;
    }
  | {
      type: "input_transcript";
      text: string;
      finalized: boolean;
      turnId: string;
    }
  | {
      type: "output_transcript";
      text: string;
      finalized: boolean;
      turnId: string;
    }
  | {
      type: "turn_done";
      turnId: string;
    }
  | {
      type: "action";
      action: LiveProviderAction;
      turnId: string;
      callId?: string;
      /** Shared by the calls the model issued together; a later retry gets another value. */
      batchId?: string;
    }
  | {
      type: "interrupted";
      turnId?: string;
      /** Only a tool call was cancelled; this is not a sign that the user barged in. */
      cancellation?: boolean;
    }
  | {
      type: "error";
      message: string;
      code?: string;
      fatal?: boolean;
    }
  | {
      type: "disconnected";
      reason?: string;
    };

export interface LiveProviderActionResultInput {
  callId: string;
  output: string;
  speak?: boolean;
}

export interface LiveProviderSession {
  onEvent(listener: (event: LiveProviderEvent) => void): () => void;
  appendContext(input: AppendLiveContextInput): Promise<void> | void;
  sendActionResult?(input: LiveProviderActionResultInput): Promise<void> | void;
  mute?(muted: boolean): Promise<void> | void;
  flush?(): Promise<void> | void;
  close(reason?: string): Promise<void> | void;
}

export interface LiveAudioSink {
  write(pcm16: Uint8Array): Promise<void> | void;
  flush(): Promise<void> | void;
  close?(): Promise<void> | void;
}

export interface StartWebRtcCallInput {
  sdpOffer: string;
  instructions: string;
  voice?: string;
  sessionId: string;
  signal?: AbortSignal;
}

export interface StartWebRtcCallResult {
  sdpAnswer: string;
  providerCallId: string;
  session: LiveProviderSession;
}

export interface StartWebSocketCallInput {
  instructions: string;
  voice?: string;
  sessionId: string;
  signal?: AbortSignal;
}

export interface StartWebSocketCallResult {
  providerCallId: string;
  session: LiveProviderSession;
  sampleRate: number;
  encoding: LiveVoiceAudioEncoding;
  audioSink: LiveAudioSink;
  audioStream: AsyncIterable<Uint8Array>;
}

/**
 * Provider-agnostic realtime voice adapter interface.
 *
 * Implementations support WebRTC+sideband (`startWebRtcCall`), full-duplex WebSocket
 * audio (`startWebSocketCall`), or both.
 */
export interface LiveVoiceProvider {
  readonly id: string;
  readonly transports: readonly LiveVoiceTransport[];
  startWebRtcCall?(input: StartWebRtcCallInput): Promise<StartWebRtcCallResult>;
  startWebSocketCall?(input: StartWebSocketCallInput): Promise<StartWebSocketCallResult>;
}
