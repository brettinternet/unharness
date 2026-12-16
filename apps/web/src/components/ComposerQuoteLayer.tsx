import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type DraftQuoteBlock, parseDraftSegments } from "../lib/composer-quotes";
import { CloseIcon } from "./Icons";

export interface ComposerQuoteLayerProps {
  draft: string;
  armedQuoteIndex: number | null;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onRemoveQuote: (quote: DraftQuoteBlock) => void;
}

interface QuoteButtonPosition {
  index: number;
  top: number;
  visible: boolean;
}

function mirrorText(text: string): string {
  if (text.length === 0) return "\u200b";
  return text.endsWith("\n") ? `${text}\u200b` : text;
}

/**
 * Layered backdrop behind the transparent composer `<textarea>` that renders Markdown
 * quote blocks as distinct tinted cards with per-quote `×` remove controls while keeping
 * native `<textarea>` undo, IME, and voice dictation completely intact.
 */
export function ComposerQuoteLayer({
  draft,
  armedQuoteIndex,
  textareaRef,
  onRemoveQuote,
}: ComposerQuoteLayerProps) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const blockRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [buttonPositions, setButtonPositions] = useState<QuoteButtonPosition[]>([]);

  const { segments, quotes } = useMemo(() => parseDraftSegments(draft), [draft]);

  const syncScrollAndButtons = useCallback(() => {
    const textarea = textareaRef.current;
    const backdrop = backdropRef.current;
    if (!textarea || !backdrop || quotes.length === 0) {
      setButtonPositions([]);
      return;
    }

    const scrollTop = textarea.scrollTop;
    backdrop.scrollTop = scrollTop;
    const viewportHeight = textarea.clientHeight;

    const next: QuoteButtonPosition[] = [];
    for (const quote of quotes) {
      const el = blockRefs.current.get(quote.index);
      if (!el) continue;
      const top = el.offsetTop - scrollTop;
      const bottom = top + el.offsetHeight;
      const visible = bottom > 4 && top < viewportHeight - 4;
      next.push({
        index: quote.index,
        top: Math.max(2, top),
        visible,
      });
    }
    setButtonPositions(next);
  }, [quotes, textareaRef]);

  useLayoutEffect(() => {
    if (quotes.length === 0) {
      setButtonPositions([]);
      return;
    }
    syncScrollAndButtons();
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.addEventListener("scroll", syncScrollAndButtons, { passive: true });
    return () => textarea.removeEventListener("scroll", syncScrollAndButtons);
  }, [quotes.length, syncScrollAndButtons, textareaRef]);

  if (quotes.length === 0) {
    return null;
  }

  return (
    <>
      <div
        ref={backdropRef}
        aria-hidden="true"
        data-testid="composer-quote-backdrop"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden whitespace-pre-wrap break-words px-2.5 py-2.5 text-base leading-[var(--leading-ui)] text-transparent"
      >
        {segments.map((seg) => {
          if (seg.kind === "text") {
            return <div key={seg.key}>{mirrorText(seg.text)}</div>;
          }
          const armed = armedQuoteIndex === seg.block.index;
          return (
            <div
              key={seg.key}
              ref={(node) => {
                if (node) {
                  blockRefs.current.set(seg.block.index, node);
                } else {
                  blockRefs.current.delete(seg.block.index);
                }
              }}
              data-testid="composer-quote-block"
              data-quote-index={seg.block.index}
              data-quote-armed={armed ? "true" : "false"}
              className="relative"
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute -inset-x-1 -inset-y-0.5 rounded-lg border-l-[3px] ${
                  armed
                    ? "border-[var(--attention-border)] bg-[var(--attention-subtle)]"
                    : "border-[var(--border-strong)] bg-[var(--surface-subtle)]"
                }`}
              />
              <span className="relative">{mirrorText(seg.block.text)}</span>
            </div>
          );
        })}
      </div>

      <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
        {buttonPositions.map((pos) => {
          const quote = quotes[pos.index];
          if (!quote || !pos.visible) return null;
          return (
            <button
              key={`remove-${quote.index}-${quote.start}`}
              type="button"
              data-testid="composer-quote-remove"
              data-quote-index={quote.index}
              aria-label={`Remove quote ${quote.index + 1}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onRemoveQuote(quote)}
              style={{ top: `${pos.top}px` }}
              className="pointer-events-auto state-transition absolute right-1.5 flex h-6 w-6 items-center justify-center rounded-md bg-[var(--surface-composer)]/90 text-[var(--text-muted)] shadow-xs hover:bg-[var(--surface-elevated)] hover:text-[var(--text-primary)]"
            >
              <CloseIcon size={13} />
            </button>
          );
        })}
      </div>
    </>
  );
}
