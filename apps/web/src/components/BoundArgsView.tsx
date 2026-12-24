import { memo, useMemo } from "react";
import type { BoundArgField } from "../lib/approvals";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import { HighlightedCode } from "./HighlightedCode";
import { CheckIcon, CopyIcon } from "./Icons";

const SHORT_SCALAR_MAX_CHARS = 80;

const KEY_LANG_MAP: Record<string, string> = {
  command: "sh",
  cmd: "sh",
  shell: "sh",
  script: "sh",
  bash: "sh",
  sh: "sh",
  zsh: "sh",
  diff: "diff",
  patch: "diff",
  sql: "sql",
  json: "json",
  payload: "json",
};

const SQL_PREFIX_RE = /^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH)\b/i;

export interface ClassifiedBoundArg {
  field: BoundArgField;
  mode: "code" | "scalar";
  lang: string;
}

export function classifyBoundArg(field: BoundArgField): ClassifiedBoundArg {
  const key = field.key.trim().toLowerCase();
  const value = field.value;
  const trimmed = value.trim();
  const isMultiline = value.includes("\n");

  const keyLang = KEY_LANG_MAP[key];
  if (keyLang) {
    return { field, mode: "code", lang: keyLang };
  }

  if (
    trimmed.startsWith("diff --git ") ||
    (trimmed.startsWith("--- ") && value.includes("\n+++ "))
  ) {
    return { field, mode: "code", lang: "diff" };
  }

  if (key === "query" && SQL_PREFIX_RE.test(trimmed)) {
    return { field, mode: "code", lang: "sql" };
  }

  if (
    isMultiline &&
    ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]")))
  ) {
    return { field, mode: "code", lang: "json" };
  }

  if (isMultiline || value.length > SHORT_SCALAR_MAX_CHARS) {
    return { field, mode: "code", lang: "" };
  }

  return { field, mode: "scalar", lang: "" };
}

function BoundCodeField({ field, lang }: { field: BoundArgField; lang: string }) {
  const { copied, copy } = useCopyFeedback(field.value);

  return (
    <div
      data-arg-field={field.key}
      data-field-expanded="true"
      data-arg-code-lang={lang || undefined}
      className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-code)]"
    >
      <div className="flex items-center justify-between gap-2 bg-[var(--surface-code-header)] py-1 pr-1.5 pl-2.5 text-xs text-[var(--text-muted)]">
        <dt className="flex min-w-0 items-center gap-1.5 font-mono">
          <span className="truncate font-medium text-[var(--text-secondary)]">{field.label}</span>
          {lang ? (
            <span className="shrink-0 rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
              {lang}
            </span>
          ) : null}
        </dt>
        <button
          type="button"
          data-testid="copy-arg-button"
          aria-label={`Copy ${field.label}`}
          onClick={copy}
          className="state-transition flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <dd className="min-w-0">
        <pre className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] p-2.5 font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
          <HighlightedCode code={field.value} lang={lang} />
        </pre>
      </dd>
    </div>
  );
}

/**
 * Lossless renderer for content-bound approval arguments: short scalar metadata renders in a
 * compact key-value grid while commands, SQL, diffs, JSON, and multiline values render in full,
 * uncollapsed syntax-highlighted code blocks with a 1-tap Copy button.
 */
export const BoundArgsView = memo(function BoundArgsView({
  fields,
}: {
  fields: readonly BoundArgField[];
}) {
  const groups = useMemo(() => {
    const out: Array<
      { kind: "scalars"; items: ClassifiedBoundArg[] } | { kind: "code"; item: ClassifiedBoundArg }
    > = [];
    for (const field of fields) {
      const classified = classifyBoundArg(field);
      if (classified.mode === "code") {
        out.push({ kind: "code", item: classified });
      } else {
        const prev = out[out.length - 1];
        if (prev?.kind === "scalars") {
          prev.items.push(classified);
        } else {
          out.push({ kind: "scalars", items: [classified] });
        }
      }
    }
    return out;
  }, [fields]);

  return (
    <dl className="flex min-w-0 flex-col gap-2">
      {groups.map((group, groupIdx) => {
        if (group.kind === "code") {
          return (
            <BoundCodeField
              key={group.item.field.key}
              field={group.item.field}
              lang={group.item.lang}
            />
          );
        }
        return (
          <div
            key={`scalars-${groupIdx}`}
            className="flex min-w-0 flex-col gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-2"
          >
            {group.items.map(({ field }) => (
              <div
                key={field.key}
                data-arg-field={field.key}
                data-field-expanded="true"
                className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs"
              >
                <dt className="shrink-0 font-mono text-[var(--text-muted)]">{field.label}</dt>
                <dd className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono leading-[1.45] text-[var(--text-primary)]">
                  {field.value}
                </dd>
              </div>
            ))}
          </div>
        );
      })}
    </dl>
  );
});
