import { Fragment, memo, useEffect, useMemo, useState } from "react";
import type { HighlightToken, TokenKind } from "../lib/highlight";

type HighlightFn = (code: string, lang: string) => HighlightToken[];

let cachedHighlighter: HighlightFn | null = null;
let highlighterPromise: Promise<HighlightFn> | null = null;

function loadHighlighter(): Promise<HighlightFn> {
  if (cachedHighlighter) {
    return Promise.resolve(cachedHighlighter);
  }
  if (!highlighterPromise) {
    highlighterPromise = import("../lib/highlight").then((mod) => {
      cachedHighlighter = mod.highlightCode;
      return mod.highlightCode;
    });
  }
  return highlighterPromise;
}

const TOKEN_CLASSES: Record<Exclude<TokenKind, "plain">, string> = {
  keyword: "text-[var(--syntax-keyword)]",
  string: "text-[var(--syntax-string)]",
  number: "text-[var(--syntax-number)]",
  comment: "text-[var(--syntax-comment)] italic",
  property: "text-[var(--syntax-property)]",
  function: "text-[var(--syntax-function)]",
  type: "text-[var(--syntax-type)]",
  operator: "text-[var(--syntax-operator)]",
  punctuation: "text-[var(--syntax-punctuation)]",
  tag: "text-[var(--syntax-tag)]",
};

export interface HighlightedCodeProps {
  code: string;
  lang: string;
}

/**
 * Lazy-loaded syntax-highlighted `<code>` element.
 * Renders plain text immediately while the highlighter chunk loads asynchronously,
 * then upgrades to theme-aware CSS-variable token spans with zero raw HTML.
 */
export const HighlightedCode = memo(function HighlightedCode({ code, lang }: HighlightedCodeProps) {
  const normalizedLang = lang.trim();
  const [ready, setReady] = useState(() => cachedHighlighter !== null);

  useEffect(() => {
    if (normalizedLang.length === 0 || cachedHighlighter !== null) {
      return;
    }
    let cancelled = false;
    void loadHighlighter().then(() => {
      if (!cancelled) {
        setReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [normalizedLang]);

  const tokens = useMemo(() => {
    if (!ready || !cachedHighlighter || normalizedLang.length === 0) {
      return null;
    }
    return cachedHighlighter(code, normalizedLang);
  }, [code, normalizedLang, ready]);

  if (!tokens) {
    return <code>{code}</code>;
  }

  return (
    <code data-highlighted="true">
      {tokens.map((token, idx) =>
        token.kind === "plain" ? (
          <Fragment key={idx}>{token.text}</Fragment>
        ) : (
          <span key={idx} data-token={token.kind} className={TOKEN_CLASSES[token.kind]}>
            {token.text}
          </span>
        ),
      )}
    </code>
  );
});
