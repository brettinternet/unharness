import {
  type CalloutKind,
  type InlineNode,
  type MarkdownBlock,
  type MarkdownListItem,
  parseMarkdownBlock,
  splitMarkdownBlocks,
} from "./markdown";

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatPlainTextLink(label: string, href: string): string {
  const trimmedLabel = label.trim();
  if (trimmedLabel.length === 0) return href;
  if (trimmedLabel === href) return trimmedLabel;

  // Avoid duplicating the URL for bare autolinks or `[url](url)` where normalization only differs by case or trailing slash.
  try {
    if (new URL(trimmedLabel).toString() === href) {
      return trimmedLabel;
    }
  } catch {
    // Label is not a standalone URL.
  }

  // Avoid duplicating mailto:/tel:/sms: when the label is already the bare address or number.
  if (/^(mailto|tel|sms):/i.test(href)) {
    const bareTarget = href.replace(/^(mailto|tel|sms):/i, "");
    if (bareTarget.length > 0 && trimmedLabel.toLowerCase() === bareTarget.toLowerCase()) {
      return trimmedLabel;
    }
  }

  return `${trimmedLabel} (${href})`;
}

function inlineNodesToPlainText(nodes: readonly InlineNode[]): string {
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "code":
        out += node.text;
        break;
      case "math":
        out += node.tex;
        break;
      case "strong":
      case "em":
      case "del":
      case "message_jump":
        out += inlineNodesToPlainText(node.children);
        break;
      case "link":
        out += formatPlainTextLink(inlineNodesToPlainText(node.children), node.href);
        break;
      case "inert_image":
        out += node.alt.length > 0 ? node.alt : "Image";
        break;
    }
  }
  return out;
}

function formatCalloutLabel(kind: CalloutKind): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function listItemsToPlainText(
  items: readonly MarkdownListItem[],
  ordered: boolean,
  start: number,
  indent = "",
): string {
  return items
    .map((item, idx) => {
      const marker =
        item.checked !== undefined
          ? item.checked
            ? "[x] "
            : "[ ] "
          : ordered
            ? `${start + idx}. `
            : "• ";
      const line = `${indent}${marker}${inlineNodesToPlainText(item.inlines)}`;
      if (item.children.length === 0) return line;
      const childLines = item.children
        .map((child) =>
          child.type === "list"
            ? listItemsToPlainText(child.items, child.ordered, child.start, `${indent}  `)
            : blockToPlainText(child)
                .split("\n")
                .map((l) => `${indent}  ${l}`)
                .join("\n"),
        )
        .filter((chunk) => chunk.length > 0);
      return childLines.length > 0 ? `${line}\n${childLines.join("\n")}` : line;
    })
    .join("\n");
}

function blockToPlainText(block: MarkdownBlock): string {
  switch (block.type) {
    case "heading":
    case "paragraph":
      return inlineNodesToPlainText(block.inlines);
    case "code":
    case "mermaid":
      return block.code;
    case "math":
      return block.tex;
    case "blockquote":
      return block.blocks.map(blockToPlainText).join("\n\n");
    case "callout": {
      const label = formatCalloutLabel(block.kind);
      const body = block.blocks
        .map(blockToPlainText)
        .filter((chunk) => chunk.length > 0)
        .join("\n\n");
      return body.length > 0 ? `${label}: ${body}` : label;
    }
    case "details": {
      const summary = inlineNodesToPlainText(block.summary);
      const body = block.blocks
        .map(blockToPlainText)
        .filter((chunk) => chunk.length > 0)
        .join("\n\n");
      return body.length > 0 ? `${summary}\n${body}` : summary;
    }
    case "list":
      return listItemsToPlainText(block.items, block.ordered, block.start);
    case "hr":
      return "---";
    case "table": {
      const headerLine = block.headers.map((cell) => inlineNodesToPlainText(cell)).join("\t");
      const rowLines = block.rows.map((row) =>
        row.map((cell) => inlineNodesToPlainText(cell)).join("\t"),
      );
      return [headerLine, ...rowLines].join("\n");
    }
  }
}

/**
 * Convert Markdown to clean readable plain text (stripping formatting syntax and raw HTML)
 * for clipboard copy and native Web Share.
 */
export function markdownToPlainText(markdown: string): string {
  const blocks = splitMarkdownBlocks(markdown);
  if (blocks.length === 0) return "";
  return blocks
    .map((blockText) => blockToPlainText(parseMarkdownBlock(blockText)))
    .filter((chunk) => chunk.length > 0)
    .join("\n\n");
}

function inlineNodesToCleanHtml(nodes: readonly InlineNode[]): string {
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out += escapeHtmlText(node.text);
        break;
      case "code":
        out += `<code>${escapeHtmlText(node.text)}</code>`;
        break;
      case "math":
        out += `<code>${escapeHtmlText(node.tex)}</code>`;
        break;
      case "strong":
        out += `<strong>${inlineNodesToCleanHtml(node.children)}</strong>`;
        break;
      case "em":
        out += `<em>${inlineNodesToCleanHtml(node.children)}</em>`;
        break;
      case "del":
        out += `<del>${inlineNodesToCleanHtml(node.children)}</del>`;
        break;
      case "message_jump":
        out += inlineNodesToCleanHtml(node.children);
        break;
      case "link":
        out += `<a href="${escapeHtmlText(node.href)}">${inlineNodesToCleanHtml(node.children)}</a>`;
        break;
      case "inert_image": {
        const label = escapeHtmlText(node.alt.length > 0 ? node.alt : "Image");
        out += node.href ? `<a href="${escapeHtmlText(node.href)}">${label}</a>` : label;
        break;
      }
    }
  }
  return out;
}

function blockToCleanHtml(block: MarkdownBlock): string {
  switch (block.type) {
    case "heading":
      return `<h${block.level}>${inlineNodesToCleanHtml(block.inlines)}</h${block.level}>`;
    case "paragraph":
      return `<p>${inlineNodesToCleanHtml(block.inlines).replace(/\n/g, "<br>")}</p>`;
    case "code":
    case "mermaid":
      return `<pre><code>${escapeHtmlText(block.code)}</code></pre>`;
    case "math":
      return `<pre><code>${escapeHtmlText(block.tex)}</code></pre>`;
    case "blockquote":
      return `<blockquote>${block.blocks.map(blockToCleanHtml).join("")}</blockquote>`;
    case "callout": {
      const label = escapeHtmlText(formatCalloutLabel(block.kind));
      return `<blockquote><p><strong>${label}</strong></p>${block.blocks.map(blockToCleanHtml).join("")}</blockquote>`;
    }
    case "details": {
      const summary = inlineNodesToCleanHtml(block.summary);
      const body = block.blocks.map(blockToCleanHtml).join("");
      return `<details><summary>${summary}</summary>${body}</details>`;
    }
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const startAttr = block.ordered && block.start !== 1 ? ` start="${block.start}"` : "";
      const items = block.items
        .map((item) => {
          const check = item.checked === true ? "☑ " : item.checked === false ? "☐ " : "";
          const nested = item.children.map(blockToCleanHtml).join("");
          return `<li>${check}${inlineNodesToCleanHtml(item.inlines)}${nested}</li>`;
        })
        .join("");
      return `<${tag}${startAttr}>${items}</${tag}>`;
    }
    case "hr":
      return "<hr>";
    case "table": {
      const alignAttr = (idx: number): string => {
        const align = block.alignments[idx];
        return align === "left" || align === "center" || align === "right"
          ? ` style="text-align:${align}"`
          : "";
      };
      const head = block.headers
        .map((cell, idx) => `<th${alignAttr(idx)}>${inlineNodesToCleanHtml(cell)}</th>`)
        .join("");
      const body = block.rows
        .map(
          (row) =>
            `<tr>${row.map((cell, idx) => `<td${alignAttr(idx)}>${inlineNodesToCleanHtml(cell)}</td>`).join("")}</tr>`,
        )
        .join("");
      return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    }
  }
}

/**
 * Convert Markdown to sanitized, minimal semantic HTML for rich-text clipboard copy (`text/html`).
 * Preserves the same zero-raw-HTML and safe-URL invariants as `MarkdownContent`.
 */
export function markdownToCleanHtml(markdown: string): string {
  const blocks = splitMarkdownBlocks(markdown);
  if (blocks.length === 0) return "";
  return blocks.map((blockText) => blockToCleanHtml(parseMarkdownBlock(blockText))).join("");
}

/** True when the browser exposes the native Web Share API (`navigator.share`). */
export function canNativeShare(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

/** Share clean plain text via the native Web Share API (invoked synchronously inside user gesture). */
export async function shareMessageText(
  markdown: string,
): Promise<"shared" | "aborted" | "unsupported"> {
  if (!canNativeShare()) {
    return "unsupported";
  }
  try {
    await navigator.share({ text: markdownToPlainText(markdown) });
    return "shared";
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return "aborted";
    }
    return "unsupported";
  }
}
