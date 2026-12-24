import type { ApprovalProvenance } from "@unharness/protocol";
import { ChevronRightIcon } from "./Icons";

const MAX_INLINE_SOURCES = 3;

function dedupeSources(items: readonly string[] | undefined): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export interface ProvenanceBannerProps {
  provenance: ApprovalProvenance;
  /** Render as `role="alert"` on active approval cards; omit on resolved history rows. */
  alert?: boolean;
  compact?: boolean;
}

export function ProvenanceBanner({
  provenance,
  alert = false,
  compact = false,
}: ProvenanceBannerProps) {
  const isSessionScope = provenance.scope === "session";
  const sources = dedupeSources(provenance.sources);
  const turnSources = dedupeSources(provenance.turn_sources);

  let inlineSources: string[];
  let overflowSources: string[];
  let overflowLabel: string;

  if (isSessionScope) {
    inlineSources = [];
    overflowSources = sources;
    overflowLabel =
      overflowSources.length === 1
        ? "1 earlier source"
        : `${overflowSources.length} earlier sources`;
  } else if (turnSources.length > 0) {
    inlineSources = turnSources.slice(0, MAX_INLINE_SOURCES);
    const inlineSet = new Set(inlineSources);
    overflowSources = [
      ...turnSources.slice(MAX_INLINE_SOURCES),
      ...sources.filter((s) => !inlineSet.has(s)),
    ];
    overflowLabel =
      turnSources.length <= MAX_INLINE_SOURCES
        ? `+${overflowSources.length} earlier in session`
        : `+${overflowSources.length} more`;
  } else {
    inlineSources = sources.slice(0, MAX_INLINE_SOURCES);
    overflowSources = sources.slice(MAX_INLINE_SOURCES);
    overflowLabel = `+${overflowSources.length} more`;
  }

  const showConfidentiality =
    Boolean(provenance.confidentiality) && provenance.confidentiality !== "public";
  const confidentialityBadge = showConfidentiality ? (
    <span
      data-testid="approval-provenance-confidentiality"
      className="rounded-md bg-[var(--attention)] px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white"
    >
      {provenance.confidentiality}
    </span>
  ) : null;

  const heading = isSessionScope ? "Untrusted session context" : "Untrusted provenance";
  const frameClass = compact
    ? "flex flex-col gap-1.5 rounded-lg border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-2.5 py-2 text-xs text-[var(--attention-fg)]"
    : "flex flex-col gap-1.5 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 py-2 text-xs text-[var(--attention-fg)]";

  return (
    <div
      role={alert ? "alert" : undefined}
      data-testid="approval-provenance-banner"
      data-provenance-integrity="untrusted"
      data-provenance-confidentiality={provenance.confidentiality}
      data-provenance-scope={provenance.scope ?? "turn"}
      className={frameClass}
    >
      {isSessionScope && overflowSources.length > 0 ? (
        <details data-testid="approval-provenance-overflow" className="group">
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-1.5 font-semibold [&::-webkit-details-marker]:hidden">
            <span className="flex flex-wrap items-center gap-1.5">
              <span>{heading}</span>
              {confidentialityBadge}
            </span>
            <span className="inline-flex items-center gap-1 font-normal opacity-90">
              <span>{overflowLabel}</span>
              <ChevronRightIcon size={12} className="transition-transform group-open:rotate-90" />
            </span>
          </summary>
          <ul className="mt-2 flex flex-wrap gap-1 font-mono text-xs">
            {overflowSources.map((source, idx) => (
              <li
                key={`${source}:${idx}`}
                data-testid="approval-provenance-source"
                className="max-w-full break-all rounded-md bg-[var(--surface-canvas)]/70 px-2 py-0.5 text-[var(--text-primary)]"
              >
                {source}
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5 font-semibold">
            <span>{heading}</span>
            {confidentialityBadge}
          </div>
          {inlineSources.length > 0 ? (
            <ul className="flex flex-wrap gap-1 font-mono text-xs">
              {inlineSources.map((source, idx) => (
                <li
                  key={`${source}:${idx}`}
                  data-testid="approval-provenance-source"
                  className="max-w-full break-all rounded-md bg-[var(--surface-canvas)]/70 px-2 py-0.5 text-[var(--text-primary)]"
                >
                  {source}
                </li>
              ))}
            </ul>
          ) : null}
          {overflowSources.length > 0 ? (
            <details data-testid="approval-provenance-overflow" className="group">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-medium opacity-90 hover:opacity-100 [&::-webkit-details-marker]:hidden">
                <ChevronRightIcon size={12} className="transition-transform group-open:rotate-90" />
                <span>{overflowLabel}</span>
              </summary>
              <ul className="mt-1.5 flex flex-wrap gap-1 font-mono text-xs">
                {overflowSources.map((source, idx) => (
                  <li
                    key={`${source}:${idx}`}
                    data-testid="approval-provenance-source"
                    className="max-w-full break-all rounded-md bg-[var(--surface-canvas)]/70 px-2 py-0.5 text-[var(--text-primary)]"
                  >
                    {source}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </div>
  );
}
