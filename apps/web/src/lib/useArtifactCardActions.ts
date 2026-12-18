import { useCallback, useMemo } from "react";
import type { CardActionHandlers } from "../components/CardArtifactView";
import { useAppStore } from "../state/store";
import { buildDraftRevisePrompt } from "./artifact-helpers";
import { savePersistedDraft } from "./storage";
import type { ArtifactRef } from "./timeline";

export function focusComposerAtEnd(deferFocus = false): void {
  const focusAndPlaceCaret = () => {
    const input = document.getElementById("composer-input");
    if (input instanceof HTMLTextAreaElement) {
      const alreadyFocused = document.activeElement === input;
      if (!alreadyFocused) {
        input.focus({ preventScroll: true });
      }
      // Preserve an active range selection (e.g. select-all before typing or deleting).
      if (!alreadyFocused || input.selectionStart === input.selectionEnd) {
        const len = input.value.length;
        input.setSelectionRange(len, len);
      }
    }
  };

  if (!deferFocus) {
    const input = document.getElementById("composer-input");
    if (input instanceof HTMLTextAreaElement) {
      input.focus({ preventScroll: true });
    }
  }
  requestAnimationFrame(focusAndPlaceCaret);
}

export interface UseArtifactCardActionsOptions {
  backendId: string;
  sessionId: string;
  artifacts: Readonly<Record<string, ArtifactRef>>;
  canSend: boolean;
  onOpenArtifact?: (artifact: ArtifactRef) => void;
  /** Defer composer focus to the next animation frame (e.g. after closing a modal viewer). */
  deferFocus?: boolean;
}

export interface UseArtifactCardActionsResult {
  handleReviseDraft: (artifact: ArtifactRef) => void;
  handleCardSendMessage: (text: string) => void;
  handleCardOpenArtifactById: (artifactId: string) => void;
  availableArtifactIds: ReadonlySet<string>;
  cardActions: CardActionHandlers;
}

export function useArtifactCardActions({
  backendId,
  sessionId,
  artifacts,
  canSend,
  onOpenArtifact,
  deferFocus = false,
}: UseArtifactCardActionsOptions): UseArtifactCardActionsResult {
  const handleReviseDraft = useCallback(
    (artifact: ArtifactRef) => {
      const prompt = buildDraftRevisePrompt(artifact);
      const store = useAppStore.getState();
      const existing = store.backends[backendId]?.composerDrafts[sessionId] ?? "";
      const nextDraft =
        existing.trim().length > 0 && !existing.startsWith(prompt)
          ? `${prompt}${existing}`
          : existing.startsWith(prompt)
            ? existing
            : prompt;
      store.setComposerDraft(backendId, sessionId, nextDraft);
      void savePersistedDraft(backendId, sessionId, nextDraft);
      focusComposerAtEnd(deferFocus);
    },
    [backendId, deferFocus, sessionId],
  );

  const handleCardSendMessage = useCallback(
    (text: string) => {
      const store = useAppStore.getState();
      store.setComposerDraft(backendId, sessionId, text);
      void savePersistedDraft(backendId, sessionId, text);
      focusComposerAtEnd(deferFocus);
    },
    [backendId, deferFocus, sessionId],
  );

  const availableArtifactIds = useMemo(() => new Set(Object.keys(artifacts)), [artifacts]);

  const handleCardOpenArtifactById = useCallback(
    (artifactId: string) => {
      const target = artifacts[artifactId];
      if (!target || !onOpenArtifact) return;
      onOpenArtifact(target);
    },
    [artifacts, onOpenArtifact],
  );

  const cardActions = useMemo<CardActionHandlers>(
    () => ({
      onSendMessage: canSend ? handleCardSendMessage : undefined,
      onOpenArtifactById: onOpenArtifact ? handleCardOpenArtifactById : undefined,
      availableArtifactIds,
    }),
    [
      availableArtifactIds,
      canSend,
      handleCardOpenArtifactById,
      handleCardSendMessage,
      onOpenArtifact,
    ],
  );

  return {
    handleReviseDraft,
    handleCardSendMessage,
    handleCardOpenArtifactById,
    availableArtifactIds,
    cardActions,
  };
}
