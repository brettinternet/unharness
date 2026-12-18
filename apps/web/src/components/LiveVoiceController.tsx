import type { Attachment, LiveVoiceCapability } from "@unharness/protocol";
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { UspApiError } from "../lib/api";
import {
  endLiveCall,
  LiveVoiceClient,
  type LiveVoiceClientSnapshot,
  readPreferredLiveVoice,
  selectLiveVoiceTransport,
  stageLiveCallContext,
  unlockLiveVoiceAudioGesture,
} from "../lib/live-voice";
import { type LiveCallEndInfo, type LiveCallState, useAppStore } from "../state/store";
import {
  formatLiveVoicePhaseLabel,
  LiveVoiceBar,
  type LiveVoiceDisplayPhase,
  LiveVoiceRemoteBar,
  resolveLiveVoiceDisplayPhase,
} from "./LiveVoiceBar";
import { LiveVoiceSheet } from "./LiveVoiceSheet";

export interface LiveVoiceControllerHandle {
  startOrFocus: () => void;
  stageContext: (input: { text?: string; attachments?: Attachment[] }) => Promise<boolean>;
}

export interface LiveVoiceControllerProps {
  controllerRef: React.RefObject<LiveVoiceControllerHandle | null>;
  backendId: string;
  origin: string;
  sessionId: string;
  capability: LiveVoiceCapability;
  liveCall: LiveCallState | null;
  lastEndedLiveCall: LiveCallEndInfo | null;
  needsYouCount: number;
  startRequestSeq: number;
  onLocalCallChange: (callId: string | null) => void;
  onNotice: (message: string) => void;
  onFocusNeedsYou: () => void;
  onUnauthorized?: () => void;
}

export function LiveVoiceController({
  controllerRef,
  backendId,
  origin,
  sessionId,
  capability,
  liveCall,
  lastEndedLiveCall,
  needsYouCount,
  startRequestSeq,
  onLocalCallChange,
  onNotice,
  onFocusNeedsYou,
  onUnauthorized,
}: LiveVoiceControllerProps) {
  const announce = useAppStore((state) => state.announce);
  const clearLiveCall = useAppStore((state) => state.clearLiveCall);
  const clientRef = useRef<LiveVoiceClient | null>(null);
  const handledStartSeqRef = useRef(0);
  const handledEndSeqRef = useRef<number>(lastEndedLiveCall?.seq ?? 0);
  const lastAnnouncedPhaseRef = useRef<LiveVoiceDisplayPhase | null>(null);

  const [snapshot, setSnapshot] = useState<LiveVoiceClientSnapshot | null>(null);
  const [level, setLevel] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [takeOverBusy, setTakeOverBusy] = useState(false);
  const [endingLocalCount, setEndingLocalCount] = useState(0);
  // Captions are the accessible equivalent of the audio and stay on by default.
  const [captionsVisible] = useState(true);

  const localCallActive = snapshot !== null && snapshot.status !== "ended";
  const localCallId = localCallActive ? snapshot.callId : null;

  useEffect(() => {
    onLocalCallChange(localCallId);
  }, [localCallId, onLocalCallChange]);

  const teardownClient = useCallback(() => {
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      client.teardown();
    }
    setSnapshot(null);
    setLevel(0);
    setSheetOpen(false);
    setTakeOverBusy(false);
    lastAnnouncedPhaseRef.current = null;
  }, []);

  // Tear down cleanly on unmount or session/backend switch.
  const prevScopeRef = useRef(`${backendId}:${sessionId}`);
  useEffect(() => {
    const scope = `${backendId}:${sessionId}`;
    if (prevScopeRef.current !== scope) {
      prevScopeRef.current = scope;
      const client = clientRef.current;
      clientRef.current = null;
      if (client) {
        void client.end();
      }
      setSnapshot(null);
      setLevel(0);
      setSheetOpen(false);
      setTakeOverBusy(false);
      setEndingLocalCount(0);
      lastAnnouncedPhaseRef.current = null;
    }
  }, [backendId, sessionId]);

  useEffect(() => {
    return () => {
      const client = clientRef.current;
      clientRef.current = null;
      if (client) {
        client.teardown();
      }
    };
  }, []);

  const startCall = useCallback(() => {
    if (clientRef.current && snapshot && snapshot.status !== "ended") {
      setSheetOpen(true);
      return;
    }

    const transport = selectLiveVoiceTransport(capability);
    if (!transport) {
      onNotice("Live Voice is not supported in this browser");
      return;
    }

    // Synchronously unlock audio inside the user gesture before any await.
    const unlockedGesture = unlockLiveVoiceAudioGesture(transport);
    const voice = readPreferredLiveVoice(backendId, capability);

    const client = new LiveVoiceClient({
      origin,
      sessionId,
      transport,
      voice,
      unlockedGesture,
      onStateChange: (next) => {
        setSnapshot(next);
        if (next.status === "ended") {
          if (clientRef.current === client) {
            clientRef.current = null;
          }
          setSheetOpen(false);
          setTakeOverBusy(false);
        }
      },
      onLevel: (nextLevel) => {
        setLevel(nextLevel);
      },
      onServerCallEnded: (endedCallId) => {
        clearLiveCall(backendId, sessionId, endedCallId);
      },
      onError: (message) => {
        onNotice(message);
      },
      onUnauthorized,
    });

    clientRef.current = client;
    setTakeOverBusy(true);
    void client
      .start()
      .catch(() => {
        // Error already reported via onError/onStateChange.
      })
      .finally(() => {
        setTakeOverBusy(false);
      });
  }, [backendId, capability, clearLiveCall, onNotice, onUnauthorized, origin, sessionId, snapshot]);

  // Respond to external start requests from Shell (composer button, header, Cmd+K, Cmd+Shift+L).
  useEffect(() => {
    if (startRequestSeq > handledStartSeqRef.current) {
      handledStartSeqRef.current = startRequestSeq;
      startCall();
    }
  }, [startCall, startRequestSeq]);

  // Handle server-side `live.ended` (including `transferred` when another device takes over).
  useEffect(() => {
    if (!lastEndedLiveCall || lastEndedLiveCall.seq <= handledEndSeqRef.current) {
      return;
    }
    handledEndSeqRef.current = lastEndedLiveCall.seq;

    const localId = clientRef.current?.getSnapshot().callId ?? null;
    if (localId && localId === lastEndedLiveCall.callId) {
      teardownClient();
      if (lastEndedLiveCall.reason === "transferred") {
        announce("Live Voice call transferred");
        onNotice("Call transferred to another device");
      } else {
        announce("Live Voice call ended");
        if (lastEndedLiveCall.reason === "error" && lastEndedLiveCall.error) {
          onNotice(lastEndedLiveCall.error);
        }
      }
    }
  }, [announce, lastEndedLiveCall, onNotice, teardownClient]);

  const handleEnd = useCallback(() => {
    const client = clientRef.current;
    clientRef.current = null;
    setSnapshot(null);
    setLevel(0);
    setSheetOpen(false);
    lastAnnouncedPhaseRef.current = null;
    announce("Live Voice call ended");
    if (client) {
      setEndingLocalCount((count) => count + 1);
      void client.end().finally(() => {
        setEndingLocalCount((count) => Math.max(0, count - 1));
      });
    }
  }, [announce]);

  const handleEndRemote = useCallback(() => {
    if (!liveCall || takeOverBusy) return;
    const callId = liveCall.callId;
    setTakeOverBusy(true);
    void endLiveCall(origin, sessionId, callId)
      .then(() => {
        clearLiveCall(backendId, sessionId, callId);
        announce("Live Voice call ended");
      })
      .catch((err: unknown) => {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        const message = err instanceof Error ? err.message : "Failed to end Live Voice call";
        onNotice(message);
      })
      .finally(() => {
        setTakeOverBusy(false);
      });
  }, [
    announce,
    backendId,
    clearLiveCall,
    liveCall,
    onNotice,
    onUnauthorized,
    origin,
    sessionId,
    takeOverBusy,
  ]);

  const handleToggleMute = useCallback(() => {
    const client = clientRef.current;
    if (!client) return;
    const current = client.getSnapshot();
    if (current.status === "ended") return;
    client.setMuted(!current.muted);
  }, []);

  const handleTogglePause = useCallback(() => {
    const client = clientRef.current;
    if (!client) return;
    const current = client.getSnapshot();
    if (current.status === "paused") {
      const unlocked = unlockLiveVoiceAudioGesture(current.transport);
      void client.resume(unlocked).catch(() => {
        // Error surfaced via onError.
      });
    } else if (current.status === "active") {
      client.pause("manual");
    }
  }, []);

  const stageContext = useCallback(
    async (input: { text?: string; attachments?: Attachment[] }): Promise<boolean> => {
      const callId = clientRef.current?.getSnapshot().callId;
      if (!callId) return false;
      try {
        await stageLiveCallContext(origin, sessionId, callId, input);
        onNotice("Staged for Live Voice");
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to stage context";
        onNotice(message);
        return false;
      }
    },
    [onNotice, origin, sessionId],
  );

  useImperativeHandle(
    controllerRef,
    () => ({
      startOrFocus: startCall,
      stageContext,
    }),
    [stageContext, startCall],
  );

  // `Space` toggles mute during an active call when the composer input is empty and focus is not
  // inside another editable control or interactive button.
  useEffect(() => {
    if (!localCallActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== " " || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "BUTTON" || tag === "A" || tag === "SELECT") return;
        if (tag === "TEXTAREA" || tag === "INPUT") {
          const val = (target as HTMLTextAreaElement | HTMLInputElement).value;
          if (val.length > 0) return;
          if (target.id !== "composer-input") return;
        } else if (target.isContentEditable) {
          return;
        }
      }
      event.preventDefault();
      handleToggleMute();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleToggleMute, localCallActive]);

  const matchingServerCall =
    liveCall && localCallId && liveCall.callId === localCallId ? liveCall : null;

  const displayPhase: LiveVoiceDisplayPhase | null = localCallActive
    ? resolveLiveVoiceDisplayPhase({
        clientStatus: snapshot.status,
        serverPhase: matchingServerCall?.phase,
        muted: snapshot.muted,
      })
    : null;

  // Polite live region announces ONLY phase changes and call end, never transcript tokens.
  useEffect(() => {
    if (!displayPhase) return;
    if (lastAnnouncedPhaseRef.current === displayPhase) return;
    lastAnnouncedPhaseRef.current = displayPhase;
    announce(`Live Voice ${formatLiveVoicePhaseLabel(displayPhase).toLowerCase()}`);
  }, [announce, displayPhase]);

  const isRemoteCall = liveCall !== null && (!localCallId || liveCall.callId !== localCallId);

  if (localCallActive && displayPhase) {
    const transcript = matchingServerCall?.transcript ?? [];
    const latestCaption =
      transcript.length > 0 ? (transcript[transcript.length - 1] ?? null) : null;
    const workCount =
      (matchingServerCall?.queuedDelegations ?? 0) +
      (matchingServerCall?.activeBackgroundCount ?? 0);

    return (
      <>
        <LiveVoiceBar
          displayPhase={displayPhase}
          level={level}
          muted={snapshot.muted}
          paused={snapshot.status === "paused"}
          captionsVisible={captionsVisible}
          latestCaption={latestCaption}
          workCount={workCount}
          onToggleMute={handleToggleMute}
          onTogglePause={handleTogglePause}
          onExpand={() => setSheetOpen(true)}
          onEnd={handleEnd}
        />
        <LiveVoiceSheet
          open={sheetOpen}
          displayPhase={displayPhase}
          level={level}
          muted={snapshot.muted}
          paused={snapshot.status === "paused"}
          captionsVisible={captionsVisible}
          transcript={transcript}
          needsYouCount={needsYouCount}
          workCount={workCount}
          onToggleMute={handleToggleMute}
          onTogglePause={handleTogglePause}
          onCollapse={() => setSheetOpen(false)}
          onOpenNeedsYou={() => {
            setSheetOpen(false);
            onFocusNeedsYou();
          }}
          onEnd={handleEnd}
        />
      </>
    );
  }

  if (endingLocalCount === 0 && isRemoteCall && liveCall) {
    return (
      <LiveVoiceRemoteBar
        remoteCall={liveCall}
        busy={takeOverBusy}
        onTakeOver={startCall}
        onEnd={handleEndRemote}
      />
    );
  }

  return null;
}
