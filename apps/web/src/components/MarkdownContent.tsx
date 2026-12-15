import { Fragment, memo, type ReactNode, useMemo } from "react";
import {
  type InlineNode,
  type MarkdownBlock,
  parseMarkdownBlock,
  splitMarkdownBlocks,
} from "../lib/markdown";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import { CheckIcon, CopyIcon } from "./Icons";

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const { copied, copy } = useCopyFeedback(code);
  return (
    <div
      data-code-lang={lang || undefined}
      className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)]"
    >
      <div className="flex items-center justify-between bg-[var(--surface-code-header)] py-1 pr-1.5 pl-3 text-[var(--text-xs)] text-[var(--text-muted)]">
        <span className="font-mono">{lang || "code"}</span>
        <button
          type="button"
          data-testid="copy-code-button"
          aria-label="Copy code"
          onClick={copy}
          className="state-transition flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-[var(--text-sm)] leading-[1.5] text-[var(--text-primary)]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function extractPlainText(nodes: readonly InlineNode[]): string {
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "code":
        out += node.text;
        break;
      case "strong":
      case "em":
      case "del":
      case "link":
        out += extractPlainText(node.children);
        break;
      case "inert_image":
        out += node.alt;
        break;
    }
  }
  return out;
}

function renderInlineNodes(
  nodes: readonly InlineNode[],
  keyPrefix: string,
  insideLink = false,
): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "code":
        return (
          <code
            key={key}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[0.875em] text-[var(--text-primary)]"
          >
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong key={key} className="font-semibold">
            {renderInlineNodes(node.children, key, insideLink)}
          </strong>
        );
      case "em":
        return <em key={key}>{renderInlineNodes(node.children, key, insideLink)}</em>;
      case "del":
        return <del key={key}>{renderInlineNodes(node.children, key, insideLink)}</del>;
      case "link": {
        if (insideLink) {
          return <Fragment key={key}>{renderInlineNodes(node.children, key, true)}</Fragment>;
        }
        const visibleText = extractPlainText(node.children).toLowerCase();
        const showHost = node.host.length > 0 && !visibleText.includes(node.host.toLowerCase());
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            title={node.href}
            data-link-host={node.host}
            className="text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
          >
            {renderInlineNodes(node.children, key, true)}
            {showHost ? (
              <span className="ml-1 text-[var(--text-xs)] text-[var(--text-muted)] no-underline">
                ({node.host})
              </span>
            ) : null}
          </a>
        );
      }
      case "inert_image": {
        const label = node.alt.length > 0 ? node.alt : "Image";
        if (node.href && node.host && !insideLink) {
          return (
            <a
              key={key}
              href={node.href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              title={node.href}
              data-inert-image="true"
              data-link-host={node.host}
              className="inline-flex items-baseline gap-1 rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[var(--text-sm)] text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
            >
              <span>{label}</span>
              <span className="text-[var(--text-xs)] text-[var(--text-muted)] no-underline">
                ({node.host})
              </span>
            </a>
          );
        }
        return (
          <span
            key={key}
            data-inert-image="true"
            className="text-[var(--text-sm)] text-[var(--text-muted)]"
          >
            [{label}]
          </span>
        );
      }
      default:
        return null;
    }
  });
}

function renderBlock(block: MarkdownBlock, keyPrefix: string) {
  switch (block.type) {
    case "heading": {
      const content = renderInlineNodes(block.inlines, keyPrefix);
      switch (block.level) {
        case 1:
          return (
            <h1 className="mt-3 mb-1.5 text-[1.25rem] font-semibold leading-[var(--leading-ui)] first:mt-0">
              {content}
            </h1>
          );
        case 2:
          return (
            <h2 className="mt-3 mb-1.5 text-[1.125rem] font-semibold leading-[var(--leading-ui)] first:mt-0">
              {content}
            </h2>
          );
        case 3:
          return (
            <h3 className="mt-2.5 mb-1 text-[1rem] font-semibold leading-[var(--leading-ui)] first:mt-0">
              {content}
            </h3>
          );
        default:
          return (
            <h4 className="mt-2 mb-1 text-[var(--text-sm)] font-semibold leading-[var(--leading-ui)] first:mt-0">
              {content}
            </h4>
          );
      }
    }
    case "code":
      return <CodeBlock lang={block.lang} code={block.code} />;
    case "blockquote":
      return (
        <blockquote className="my-2 border-l-[3px] border-[var(--border-strong)] pl-3.5 text-[var(--text-secondary)]">
          {block.blocks.map((inner, idx) => (
            <Fragment key={`${keyPrefix}-bq-${idx}`}>
              {renderBlock(inner, `${keyPrefix}-bq-${idx}`)}
            </Fragment>
          ))}
        </blockquote>
      );
    case "list":
      if (block.ordered) {
        return (
          <ol
            start={block.start}
            className="my-2 list-decimal space-y-1 pl-5 text-[var(--text-base)] leading-[var(--leading-prose)]"
          >
            {block.items.map((item, idx) => (
              <li key={`${keyPrefix}-li-${idx}`} className="break-words">
                {renderInlineNodes(item, `${keyPrefix}-li-${idx}`)}
              </li>
            ))}
          </ol>
        );
      }
      return (
        <ul className="my-2 list-disc space-y-1 pl-5 text-[var(--text-base)] leading-[var(--leading-prose)]">
          {block.items.map((item, idx) => (
            <li key={`${keyPrefix}-li-${idx}`} className="break-words">
              {renderInlineNodes(item, `${keyPrefix}-li-${idx}`)}
            </li>
          ))}
        </ul>
      );
    case "hr":
      return <hr className="my-3 border-0 border-t border-[var(--border-subtle)]" />;
    case "table":
      return (
        <div className="my-2 overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
          <table className="w-full border-collapse text-left text-[var(--text-sm)]">
            <thead>
              <tr className="border-b border-[var(--border-strong)]">
                {block.headers.map((header, idx) => (
                  <th
                    key={`${keyPrefix}-th-${idx}`}
                    className="px-2 py-1.5 font-semibold text-[var(--text-primary)]"
                  >
                    {renderInlineNodes(header, `${keyPrefix}-th-${idx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIdx) => (
                <tr
                  key={`${keyPrefix}-tr-${rowIdx}`}
                  className="border-b border-[var(--border-subtle)]"
                >
                  {row.map((cell, cellIdx) => (
                    <td
                      key={`${keyPrefix}-td-${rowIdx}-${cellIdx}`}
                      className="px-2 py-1.5 text-[var(--text-primary)]"
                    >
                      {renderInlineNodes(cell, `${keyPrefix}-td-${rowIdx}-${cellIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "paragraph":
      return (
        <p className="my-2 whitespace-pre-wrap break-words first:mt-0 last:mb-0">
          {renderInlineNodes(block.inlines, keyPrefix)}
        </p>
      );
  }
}

const MemoizedMarkdownBlock = memo(function MemoizedMarkdownBlock({
  blockText,
  index,
}: {
  blockText: string;
  index: number;
}) {
  const parsed = useMemo(() => parseMarkdownBlock(blockText), [blockText]);
  return <>{renderBlock(parsed, `b${index}`)}</>;
});

export interface MarkdownContentProps {
  text: string;
  className?: string;
}

/**
 * Incremental block-memoized Markdown renderer.
 * Finished blocks stay memoized while only the trailing block re-parses during streaming.
 */
export const MarkdownContent = memo(function MarkdownContent({
  text,
  className,
}: MarkdownContentProps) {
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text]);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <div className={className}>
      {blocks.map((blockText, index) => (
        <MemoizedMarkdownBlock key={index} blockText={blockText} index={index} />
      ))}
    </div>
  );
});
