import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  buildMailtoHref,
  buildSmsHref,
  copyTextToClipboard,
  decodeArtifactText,
  deleteDraftEdit,
  fetchArtifactBody,
  getCachedArtifact,
  getDraftEdit,
  isInlinePreviewComplete,
  loadDraftEdit,
  setDraftEdit,
  shouldRenderDraftAsMarkdown,
} from "../lib/artifacts";
import { formatByteSize } from "../lib/format";
import type { ArtifactRef } from "../lib/timeline";
import { MarkdownContent } from "./MarkdownContent";

export interface DraftCardProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  onRevise?: (artifact: ArtifactRef) => void;
}

export const DraftCard = memo(function DraftCard({
  backendId,
  origin,
  artifact,
  onRevise,
}: DraftCardProps) {
  const initialEdit = getDraftEdit(backendId, artifact.artifactId);
  const initialCached = getCachedArtifact(backendId, artifact.artifactId);
  const inlineComplete = isInlinePreviewComplete(artifact);
  const initialOriginal = initialCached
    ? decodeArtifactText(initialCached.bytes)
    : inlineComplete
      ? (artifact.inlinePreview ?? "")
      : null;

  const [originalText, setOriginalText] = useState<string | null>(initialOriginal);
  const [text, setText] = useState<string>(() => {
    if (initialEdit !== undefined) return initialEdit;
    if (initialOriginal !== null) return initialOriginal;
    return artifact.inlinePreview ?? "";
  });
  const [hasEdits, setHasEdits] = useState<boolean>(
    () =>
      initialEdit !== undefined && (initialOriginal === null || initialEdit !== initialOriginal),
  );
  const [fullLoaded, setFullLoaded] = useState<boolean>(
    () => initialEdit !== undefined || initialCached !== undefined || inlineComplete,
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const userTouchedRef = useRef(false);

  useEffect(() => {
    if (initialEdit !== undefined) return;
    let cancelled = false;
    void loadDraftEdit(backendId, artifact.artifactId).then((persisted) => {
      if (cancelled || userTouchedRef.current || persisted === undefined) return;
      setText(persisted);
      setFullLoaded(true);
      setHasEdits(originalText === null || persisted !== originalText);
    });
    return () => {
      cancelled = true;
    };
  }, [artifact.artifactId, backendId, initialEdit, originalText]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (editing && textareaRef.current) {
      textareaRef.current.focus();
      const len = textareaRef.current.value.length;
      textareaRef.current.setSelectionRange(len, len);
    }
  }, [editing]);

  const ensureFullText = useCallback(async (): Promise<string> => {
    if (fullLoaded) return text;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await fetchArtifactBody(origin, backendId, artifact.artifactId);
      const decoded = decodeArtifactText(result.entry.bytes);
      setOriginalText(decoded);
      setText(decoded);
      setFullLoaded(true);
      return decoded;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load draft";
      setLoadError(message);
      return text;
    } finally {
      setLoading(false);
    }
  }, [artifact.artifactId, backendId, fullLoaded, origin, text]);

  const handleTextChange = useCallback(
    (nextValue: string) => {
      userTouchedRef.current = true;
      setText(nextValue);
      setFullLoaded(true);
      if (originalText !== null && nextValue === originalText) {
        deleteDraftEdit(backendId, artifact.artifactId);
        setHasEdits(false);
      } else {
        setDraftEdit(backendId, artifact.artifactId, nextValue);
        setHasEdits(true);
      }
    },
    [artifact.artifactId, backendId, originalText],
  );

  const handleReset = useCallback(async () => {
    userTouchedRef.current = true;
    deleteDraftEdit(backendId, artifact.artifactId);
    if (originalText !== null) {
      setText(originalText);
      setFullLoaded(true);
      setHasEdits(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const result = await fetchArtifactBody(origin, backendId, artifact.artifactId);
      const decoded = decodeArtifactText(result.entry.bytes);
      setOriginalText(decoded);
      setText(decoded);
      setFullLoaded(true);
      setHasEdits(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load original draft";
      setLoadError(message);
    } finally {
      setLoading(false);
    }
  }, [artifact.artifactId, backendId, origin, originalText]);

  const handleToggleEdit = useCallback(async () => {
    if (!editing && !fullLoaded) {
      await ensureFullText();
    }
    setEditing((prev) => !prev);
  }, [editing, ensureFullText, fullLoaded]);

  const handleCopy = useCallback(async () => {
    const content = fullLoaded ? text : await ensureFullText();
    const ok = await copyTextToClipboard(content);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    }
  }, [ensureFullText, fullLoaded, text]);

  const handleShare = useCallback(async () => {
    const content = fullLoaded ? text : await ensureFullText();
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: artifact.title,
          text: content,
        });
        setShareFeedback(null);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
      }
    }
    const ok = await copyTextToClipboard(content);
    if (ok) {
      setShareFeedback("Copied");
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setShareFeedback(null);
        copyTimerRef.current = null;
      }, 1600);
    }
  }, [artifact.title, ensureFullText, fullLoaded, text]);

  const draftMeta = artifact.draft;
  const channel = draftMeta?.channel;
  const mailtoHref = channel === "email" && draftMeta ? buildMailtoHref(draftMeta, text) : null;
  const smsHref = channel === "sms" && draftMeta ? buildSmsHref(draftMeta, text) : null;

  const metaParts: string[] = [];
  if (channel === "email") {
    metaParts.push("Email");
  } else if (channel === "sms") {
    metaParts.push("SMS");
  }
  if (draftMeta?.to) {
    metaParts.push(draftMeta.to);
  }

  const renderMarkdownPreview = shouldRenderDraftAsMarkdown(text, artifact.mimeType, channel);

  return (
    <section
      data-draft-card={artifact.artifactId}
      data-draft-channel={channel ?? "other"}
      aria-label={artifact.title}
      className="mt-2 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
    >
      <div className="border-b border-[var(--border-subtle)] px-3.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                {artifact.title}
              </h3>
              {metaParts.length > 0 ? (
                <span className="shrink-0 truncate text-xs text-[var(--text-muted)]">
                  {metaParts.join(" · ")}
                </span>
              ) : null}
            </div>
            {draftMeta?.subject ? (
              <div className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                {draftMeta.subject}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            disabled={loading}
            data-draft-edit={artifact.artifactId}
            aria-pressed={editing}
            onClick={() => void handleToggleEdit()}
            className="touch-target state-transition inline-flex shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            {editing ? "Preview" : "Edit"}
          </button>
        </div>
      </div>

      <div className="px-3.5 py-3">
        {editing ? (
          <textarea
            ref={textareaRef}
            aria-label={`Edit ${artifact.title}`}
            data-draft-editor={artifact.artifactId}
            value={text}
            onChange={(event) => handleTextChange(event.target.value)}
            rows={Math.min(12, Math.max(4, text.split("\n").length + 1))}
            className="w-full resize-y rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-2.5 text-base leading-[var(--leading-prose)] text-[var(--text-primary)]"
          />
        ) : (
          <div
            data-draft-body={artifact.artifactId}
            data-draft-preview={renderMarkdownPreview ? "markdown" : "plain"}
            className={
              renderMarkdownPreview
                ? "text-sm leading-[var(--leading-prose)] text-[var(--text-primary)]"
                : "whitespace-pre-wrap break-words text-sm leading-[var(--leading-prose)] text-[var(--text-primary)]"
            }
          >
            {renderMarkdownPreview ? (
              <MarkdownContent
                text={fullLoaded ? text : `${text}\n\n…`}
                className="text-sm leading-[var(--leading-prose)] text-[var(--text-primary)]"
              />
            ) : (
              <>
                {text}
                {!fullLoaded ? "…" : ""}
              </>
            )}
          </div>
        )}

        {!fullLoaded ? (
          <div className="mt-2">
            <button
              type="button"
              disabled={loading}
              data-draft-load-full={artifact.artifactId}
              onClick={() => void ensureFullText()}
              className="touch-target state-transition rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)] disabled:opacity-50"
            >
              {loading ? "Loading…" : `Load full draft (${formatByteSize(artifact.byteSize)})`}
            </button>
          </div>
        ) : null}

        {loadError ? (
          <p role="alert" className="mt-2 text-xs text-[var(--attention)]">
            {loadError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] px-3 py-2">
        {mailtoHref ? (
          <a
            href={mailtoHref}
            data-draft-handoff="mailto"
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
          >
            Open in Mail
          </a>
        ) : smsHref ? (
          <a
            href={smsHref}
            data-draft-handoff="sms"
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
          >
            Open in Messages
          </a>
        ) : (
          <button
            type="button"
            disabled={loading}
            data-draft-handoff="share"
            onClick={() => void handleShare()}
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            {shareFeedback ?? "Share"}
          </button>
        )}

        <button
          type="button"
          disabled={loading}
          data-draft-copy={artifact.artifactId}
          onClick={() => void handleCopy()}
          className="touch-target state-transition inline-flex items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:opacity-50"
        >
          {copied ? "Copied" : "Copy"}
        </button>

        {hasEdits ? (
          <button
            type="button"
            disabled={loading}
            data-draft-reset={artifact.artifactId}
            aria-label="Reset to original"
            onClick={() => void handleReset()}
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-transparent px-3.5 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            Reset
          </button>
        ) : null}

        {onRevise ? (
          <button
            type="button"
            disabled={loading}
            data-draft-revise={artifact.artifactId}
            onClick={() => onRevise(artifact)}
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-transparent px-3.5 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            Ask agent to revise
          </button>
        ) : null}
      </div>
    </section>
  );
});
