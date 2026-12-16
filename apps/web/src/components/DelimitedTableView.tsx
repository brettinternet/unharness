import { memo, useCallback, useMemo, useState } from "react";
import { type DelimitedFormat, parseDelimitedText, sortTableRows } from "../lib/artifact-viewers";

export const DelimitedTableView = memo(function DelimitedTableView({
  text,
  format,
}: {
  text: string;
  format: DelimitedFormat;
}) {
  const table = useMemo(() => parseDelimitedText(text, format), [text, format]);
  const [mode, setMode] = useState<"table" | "raw">("table");
  const [sortState, setSortState] = useState<{ col: number; dir: "asc" | "desc" } | null>(null);

  const sortedRows = useMemo(() => {
    if (!sortState) return table.rows;
    return sortTableRows(table.rows, sortState.col, sortState.dir);
  }, [sortState, table.rows]);

  const toggleSort = useCallback((colIndex: number) => {
    setSortState((prev) => {
      if (!prev || prev.col !== colIndex) return { col: colIndex, dir: "asc" };
      if (prev.dir === "asc") return { col: colIndex, dir: "desc" };
      return null;
    });
  }, []);

  const tabClass = (active: boolean) =>
    `state-transition rounded-lg px-2.5 py-1 text-xs font-medium ${
      active
        ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-xs"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    }`;

  return (
    <div
      data-artifact-csv="true"
      data-delimited-format={format}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Table view mode"
          className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "table"}
            data-testid="csv-mode-table"
            onClick={() => setMode("table")}
            className={tabClass(mode === "table")}
          >
            Table
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "raw"}
            data-testid="csv-mode-raw"
            onClick={() => setMode("raw")}
            className={tabClass(mode === "raw")}
          >
            Raw
          </button>
        </div>

        <span className="text-xs text-[var(--text-muted)]">
          {table.rows.length} {table.rows.length === 1 ? "row" : "rows"} · {table.headers.length}{" "}
          {table.headers.length === 1 ? "col" : "cols"}
        </span>
      </div>

      {mode === "table" && table.headers.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]">
          <table
            data-artifact-csv-table="true"
            data-sort-col={sortState?.col}
            data-sort-dir={sortState?.dir}
            className="w-full border-collapse text-left text-xs leading-[1.5]"
          >
            <thead className="sticky top-0 bg-[var(--surface-subtle)]">
              <tr>
                {table.headers.map((header, colIdx) => {
                  const isSorted = sortState?.col === colIdx;
                  const ariaSort = !isSorted
                    ? "none"
                    : sortState.dir === "asc"
                      ? "ascending"
                      : "descending";
                  return (
                    <th
                      key={`${colIdx}:${header}`}
                      scope="col"
                      aria-sort={ariaSort}
                      className="border-b border-[var(--border-subtle)] p-0 font-semibold text-[var(--text-primary)]"
                    >
                      <button
                        type="button"
                        data-csv-sort-col={colIdx}
                        onClick={() => toggleSort(colIdx)}
                        className="flex w-full items-center justify-between gap-1.5 whitespace-nowrap px-3 py-2 text-left hover:bg-[var(--surface-canvas)]/60"
                      >
                        <span>{header}</span>
                        <span aria-hidden="true" className="text-[var(--text-muted)]">
                          {isSorted ? (sortState.dir === "asc" ? "↑" : "↓") : "⇅"}
                        </span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((row, rowIdx) => (
                <tr
                  key={rowIdx}
                  className="border-b border-[var(--border-subtle)] last:border-b-0 odd:bg-[var(--surface-canvas)]/40"
                >
                  {row.map((cell, colIdx) => (
                    <td
                      key={colIdx}
                      className="whitespace-pre-wrap break-words px-3 py-1.5 text-[var(--text-primary)]"
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <pre
          data-artifact-text="true"
          className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 font-mono text-xs leading-[var(--leading-prose)] text-[var(--text-primary)]"
        >
          {text}
        </pre>
      )}
    </div>
  );
});
