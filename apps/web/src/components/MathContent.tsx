import { createElement, memo, type ReactNode, useEffect, useMemo, useState } from "react";
import type { MathMlNode } from "../lib/math";

type RenderMathFn = (tex: string, displayMode: boolean) => MathMlNode | null;

let cachedRenderer: RenderMathFn | null = null;
let rendererPromise: Promise<RenderMathFn> | null = null;

function loadMathRenderer(): Promise<RenderMathFn> {
  if (cachedRenderer) {
    return Promise.resolve(cachedRenderer);
  }
  if (!rendererPromise) {
    rendererPromise = import("../lib/math").then((mod) => {
      cachedRenderer = mod.renderLatexToMathTree;
      return mod.renderLatexToMathTree;
    });
  }
  return rendererPromise;
}

function renderMathMlNode(node: MathMlNode, key: string): ReactNode {
  if (node.kind === "text") {
    return node.text;
  }
  const children = node.children.map((child, idx) => renderMathMlNode(child, `${key}-${idx}`));
  return createElement(node.tag, { key, ...node.attrs }, ...children);
}

export interface MathContentProps {
  tex: string;
  displayMode: boolean;
}

/**
 * Lazy-loaded native MathML renderer for inline (`$...$`) and block (`$$...$$`) LaTeX.
 *
 * - Dynamically imports `../lib/math` only when math delimiters are present.
 * - Renders strictly via allowlisted MathML `React.createElement` nodes (zero raw HTML injection,
 *   zero remote or bundled font files).
 * - Falls back gracefully to escaped source text on invalid LaTeX.
 */
export const MathContent = memo(function MathContent({ tex, displayMode }: MathContentProps) {
  const [ready, setReady] = useState(() => cachedRenderer !== null);

  useEffect(() => {
    if (cachedRenderer !== null) {
      return;
    }
    let cancelled = false;
    void loadMathRenderer().then(() => {
      if (!cancelled) {
        setReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const tree = useMemo(() => {
    if (!ready || !cachedRenderer) {
      return undefined;
    }
    return cachedRenderer(tex, displayMode);
  }, [displayMode, ready, tex]);

  const rawSource = displayMode ? `$$${tex}$$` : `$${tex}$`;

  if (tree === undefined) {
    // Loading state: render safe escaped source without layout jump.
    if (displayMode) {
      return (
        <div
          data-math-block="true"
          data-math-loading="true"
          className="my-2 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)] px-3 py-2 text-center font-mono text-sm text-[var(--text-secondary)]"
        >
          <code>{rawSource}</code>
        </div>
      );
    }
    return (
      <code
        data-math-inline="true"
        data-math-loading="true"
        className="rounded-md bg-[var(--surface-subtle)] px-1 py-0.5 text-[0.875em] text-[var(--text-secondary)]"
      >
        {rawSource}
      </code>
    );
  }

  if (tree === null) {
    // Graceful fallback on LaTeX syntax error.
    if (displayMode) {
      return (
        <div
          data-math-block="true"
          data-math-fallback="true"
          className="my-2 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)] px-3 py-2 font-mono text-sm text-[var(--text-secondary)]"
        >
          <code>{rawSource}</code>
        </div>
      );
    }
    return (
      <code
        data-math-inline="true"
        data-math-fallback="true"
        className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[0.875em] text-[var(--text-primary)]"
      >
        {rawSource}
      </code>
    );
  }

  const mathElement = renderMathMlNode(tree, "m");

  if (displayMode) {
    return (
      <div
        data-math-block="true"
        data-math-rendered="true"
        className="math-block my-2 overflow-x-auto overscroll-x-contain py-1 text-center"
      >
        {mathElement}
      </div>
    );
  }

  return (
    <span data-math-inline="true" data-math-rendered="true" className="math-inline">
      {mathElement}
    </span>
  );
});
