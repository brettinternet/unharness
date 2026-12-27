import type { Attachment, LiveComposerPresence, LiveVoiceCapability } from "@unharness/protocol";
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { UspApiError } from "../lib/api";
import {
  endLiveCall,
  LiveVoiceClient,
  type LiveVoiceClientSnapshot,
  resolveEffectiveLiveVoiceSelection,
  selectLiveVoiceTransport,
  stageLiveCallContext,
  summarizeStagedContextItem,
  unlockLiveVoiceAudioGesture,
  unstageLiveCallContext,
  updateLiveComposerPresence,
} from "../lib/live-voice";
import { type LiveCallEndInfo, type LiveCallState, useAppStore } from "../state/store";
import {
  formatLiveVoicePhaseLabel,
  LiveVoiceBar,
  type LiveVoiceDisplayPhase,
  LiveVoiceRemoteBar,
  resolveLiveVoiceDisplayPhase,
  type StagedContextChip,
} from "./LiveVoiceBar";
import { LiveVoiceSheet } from "./LiveVoiceSheet";

export interface PulledComposerDraft {
  text?: string;
  attachments?: Attachment[];
  restore: () => void;
}

export interface LiveVoiceControllerHandle {
  startOrFocus: () => void;
  stageContext: (input: { text?: string; attachments?: Attachment[] }) => Promise<boolean>;
  updateComposerPresence: (presence: LiveComposerPresence) => void;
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
  onNotice: (message: string, action?: { label: string; onAction: () => void }) => void;
  onPullComposerDraft?: () => PulledComposerDraft | null;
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
  onPullComposerDraft,
  onFocusNeedsYou,
  onUnauthorized,
}: LiveVoiceControllerProps) {
  const announce = useAppStore((state) => state.announce);
  const clearLiveCall = useAppStore((state) => state.clearLiveCall);
  const clientRef = useRef<LiveVoiceClient | null>(null);
  const handledStartSeqRef = useRef(0);
  const handledEndSeqRef = useRef<number>(lastEndedLiveCall?.seq ?? 0);
  const handledPullSeqRef = useRef<number>(liveCall?.pendingComposerPull?.seq ?? 0);
  const lastAnnouncedPhaseRef = useRef<LiveVoiceDisplayPhase | null>(null);
  const presenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPresenceKeyRef = useRef<string | null>(null);
  const prevServerStagedCountRef = useRef<number>(0);

  const [snapshot, setSnapshot] = useState<LiveVoiceClientSnapshot | null>(null);
  const [level, setLevel] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [takeOverBusy, setTakeOverBusy] = useState(false);
  const [endingLocalCount, setEndingLocalCount] = useState(0);
  const [stagedItems, setStagedItems] = useState<StagedContextChip[]>([]);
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
    setStagedItems([]);
    lastPresenceKeyRef.current = null;
    prevServerStagedCountRef.current = 0;
    if (presenceTimerRef.current !== null) {
      clearTimeout(presenceTimerRef.current);
      presenceTimerRef.current = null;
    }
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
      setStagedItems([]);
      lastPresenceKeyRef.current = null;
      prevServerStagedCountRef.current = 0;
      if (presenceTimerRef.current !== null) {
        clearTimeout(presenceTimerRef.current);
        presenceTimerRef.current = null;
      }
      lastAnnouncedPhaseRef.current = null;
    }
  }, [backendId, sessionId]);

  useEffect(() => {
    return () => {
      if (presenceTimerRef.current !== null) {
        clearTimeout(presenceTimerRef.current);
        presenceTimerRef.current = null;
      }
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

    const selection = resolveEffectiveLiveVoiceSelection(backendId, capability);
    const transport = selectLiveVoiceTransport(capability, undefined, selection.transports);
    if (!transport) {
      onNotice("Live Voice is not supported in this browser");
      return;
    }

    // Synchronously unlock audio inside the user gesture before any await.
    const unlockedGesture = unlockLiveVoiceAudioGesture(transport);

    const client = new LiveVoiceClient({
      origin,
      sessionId,
      transport,
      ...(selection.model ? { model: selection.model } : {}),
      ...(selection.voice ? { voice: selection.voice } : {}),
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
        const res = await stageLiveCallContext(origin, sessionId, callId, input);
        if (res.staged_id) {
          const label = summarizeStagedContextItem(input);
          setStagedItems((prev) => [...prev, { stagedId: res.staged_id as string, label }]);
        }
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

  const handleUnstageItem = useCallback(
    (stagedId: string) => {
      const callId = clientRef.current?.getSnapshot().callId;
      setStagedItems((prev) => prev.filter((item) => item.stagedId !== stagedId));
      if (!callId) return;
      void unstageLiveCallContext(origin, sessionId, callId, stagedId).catch(() => {
        // Best-effort unstage; server may have already consumed or ended the call.
      });
    },
    [origin, sessionId],
  );

  const updateComposerPresence = useCallback(
    (presence: LiveComposerPresence) => {
      if (capability.context_staging !== true) return;
      const callId = clientRef.current?.getSnapshot().callId;
      if (!callId) return;
      const key = `${presence.has_text ? 1 : 0}:${presence.char_count}:${presence.line_count}:${presence.has_urls ? 1 : 0}:${presence.attachment_count}`;
      if (key === lastPresenceKeyRef.current) return;
      const wasEmpty =
        lastPresenceKeyRef.current === null || lastPresenceKeyRef.current.startsWith("0:0:0:0:0");
      const isEmpty = !presence.has_text && presence.attachment_count === 0;
      lastPresenceKeyRef.current = key;

      if (presenceTimerRef.current !== null) {
        clearTimeout(presenceTimerRef.current);
        presenceTimerRef.current = null;
      }
      const send = () => {
        const activeCallId = clientRef.current?.getSnapshot().callId;
        if (!activeCallId || activeCallId !== callId) return;
        void updateLiveComposerPresence(origin, sessionId, activeCallId, presence).catch(() => {
          // Presence is advisory; ignore transient failures.
        });
      };
      // Send immediately on empty <-> non-empty transitions; debounce mid-edit updates.
      if (wasEmpty || isEmpty) {
        send();
      } else {
        presenceTimerRef.current = setTimeout(() => {
          presenceTimerRef.current = null;
          send();
        }, 250);
      }
    },
    [capability.context_staging, origin, sessionId],
  );

  useImperativeHandle(
    controllerRef,
    () => ({
      startOrFocus: startCall,
      stageContext,
      updateComposerPresence,
    }),
    [stageContext, startCall, updateComposerPresence],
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

  // Clear local staged chips when server reports staged_count dropped to 0 (consumed by delegation).
  useEffect(() => {
    const serverStaged = matchingServerCall?.stagedCount ?? 0;
    if (prevServerStagedCountRef.current > 0 && serverStaged === 0) {
      setStagedItems([]);
    }
    prevServerStagedCountRef.current = serverStaged;
  }, [matchingServerCall?.stagedCount]);

  // Handle on-demand `live.composer_pull` requests on the device holding the active call.
  const pendingPull = matchingServerCall?.pendingComposerPull ?? null;
  useEffect(() => {
    if (!pendingPull || !localCallId || pendingPull.seq <= handledPullSeqRef.current) {
      return;
    }
    handledPullSeqRef.current = pendingPull.seq;
    const pullId = pendingPull.pullId;
    const pulled = onPullComposerDraft?.() ?? null;
    if (!pulled) {
      void stageLiveCallContext(origin, sessionId, localCallId, {
        pullId,
        empty: true,
      }).catch(() => {
        // Ignore transient failures on empty pull reply.
      });
      return;
    }
    void stageLiveCallContext(origin, sessionId, localCallId, {
      text: pulled.text,
      attachments: pulled.attachments,
      pullId,
    })
      .then((res) => {
        const stagedId = res.staged_id;
        if (stagedId) {
          const label = summarizeStagedContextItem(pulled);
          setStagedItems((prev) => [...prev, { stagedId, label }]);
        }
        onNotice("Pulled into Live Voice", {
          label: "Undo",
          onAction: () => {
            pulled.restore();
            if (stagedId) {
              handleUnstageItem(stagedId);
            }
          },
        });
      })
      .catch((err) => {
        pulled.restore();
        const message = err instanceof Error ? err.message : "Failed to pull composer draft";
        onNotice(message);
      });
  }, [
    handleUnstageItem,
    localCallId,
    onNotice,
    onPullComposerDraft,
    origin,
    pendingPull,
    sessionId,
  ]);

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
          stagedItems={stagedItems}
          onUnstageItem={handleUnstageItem}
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
