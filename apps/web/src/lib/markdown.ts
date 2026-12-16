/**
 * Lean, zero-raw-HTML Markdown parser and URL sanitizer for Unharness.
 *
 * Security invariants (`docs/security.md` §5):
 * - Zero raw HTML pass-through (raw HTML tags, comments, <script>, <style> are stripped).
 * - Only `https:`, `http:`, and `mailto:` URL schemes are linkified.
 * - `javascript:`, `data:`, `vbscript:`, and all other schemes are stripped.
 * - Remote images (`![alt](url)`) are NEVER rendered as `<img>`; they become inert links
 *   (or plain text when the URL scheme is unsafe) so rendering makes zero remote requests.
 */

export interface SafeUrl {
  href: string;
  host: string;
  protocol: "http:" | "https:" | "mailto:";
}

export type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "math"; tex: string; display: boolean }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "del"; children: InlineNode[] }
  | { type: "link"; href: string; host: string; children: InlineNode[] }
  | { type: "inert_image"; alt: string; href: string | null; host: string | null };

export type CalloutKind = "note" | "tip" | "warning" | "important" | "caution";

export type TableAlignment = "left" | "center" | "right" | null;

export interface MarkdownListItem {
  inlines: InlineNode[];
  checked?: boolean;
  children: MarkdownBlock[];
}

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: InlineNode[] }
  | { type: "code"; lang: string; code: string }
  | { type: "mermaid"; code: string; closed: boolean }
  | { type: "math"; tex: string }
  | { type: "blockquote"; blocks: MarkdownBlock[] }
  | { type: "callout"; kind: CalloutKind; blocks: MarkdownBlock[] }
  | { type: "details"; summary: InlineNode[]; blocks: MarkdownBlock[] }
  | { type: "list"; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { type: "hr" }
  | {
      type: "table";
      alignments: TableAlignment[];
      headers: InlineNode[][];
      rows: InlineNode[][][];
    }
  | { type: "paragraph"; inlines: InlineNode[] };

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

// Strip ASCII control characters, whitespace, and zero-width characters used to obfuscate schemes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional stripping of control characters for URL scheme sanitization
const SCHEME_OBFUSCATION_RE = /[\u0000-\u0020\u007f-\u009f\u200b-\u200d\ufeff]+/g;

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

/**
 * Validate and normalize a URL to one of `https:`, `http:`, or `mailto:`.
 * Returns `null` for `javascript:`, `data:`, `vbscript:`, relative URLs, or malformed inputs.
 */
export function sanitizeLinkUrl(raw: string): SafeUrl | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  // Decode entity-obfuscated characters and strip control/zero-width chars before scheme inspection.
  const deobfuscated = decodeBasicHtmlEntities(trimmed).replace(SCHEME_OBFUSCATION_RE, "");
  if (deobfuscated.length === 0) return null;

  // Reject protocol-relative URLs (`//example.com`) and relative paths.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(deobfuscated)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(deobfuscated);
  } catch {
    return null;
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }

  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    if (!parsed.host) return null;
    return {
      href: parsed.toString(),
      host: parsed.host,
      protocol: parsed.protocol,
    };
  }

  // mailto:
  const address = parsed.pathname.trim();
  if (address.length === 0) return null;
  return {
    href: parsed.toString(),
    host: address,
    protocol: "mailto:",
  };
}

/**
 * Format a sanitized link host for compact display by stripping a leading `www.`
 * from multi-label web hostnames while leaving email addresses and bare labels intact.
 */
export function formatDisplayHost(host: string): string {
  if (host.includes("@")) return host;
  const stripped = host.replace(/^www\./i, "");
  return stripped.includes(".") ? stripped : host;
}

/**
 * Strip raw HTML from non-code Markdown text while preserving safe autolinks
 * (`<https://...>`, `<http://...>`, `<mailto:...>`) and math comparisons (`a < b`).
 */
export function stripRawHtml(input: string): string {
  if (!input.includes("<")) return input;

  // Remove <script> and <style> elements along with their body content.
  let out = input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  // Strip remaining HTML tags (`<tag ...>`, `</tag>`, `<tag/>`, `<!DOCTYPE ...>`),
  // but keep autolinks like `<https://example.com>` and `<mailto:a@b.com>`.
  out = out.replace(/<\/?([a-zA-Z][a-zA-Z0-9:-]*)(?:\s[^<>]*)?\/?>|<!([^<>]*)>/g, (match, tag) => {
    if (typeof tag === "string") {
      const lower = tag.toLowerCase();
      if (
        (lower === "http" || lower === "https" || lower === "mailto") &&
        /^<(?:https?|mailto):[^\s<>]+>$/i.test(match)
      ) {
        return match;
      }
    }
    return "";
  });

  // Also strip unclosed `<script` / `<style` / `<iframe` / `<svg` / `<img` fragments.
  out = out.replace(/<(?:script|style|iframe|object|embed|svg|img|form)\b[^<>]*$/gi, "");

  return out;
}

/**
 * Split a Markdown document into independent top-level block strings so finished blocks
 * can be memoized while streaming (`docs/architecture.md` §4).
 */
export function splitMarkdownBlocks(markdown: string): string[] {
  if (markdown.length === 0) return [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let inMathBlock = false;
  let detailsDepth = 0;

  const flush = () => {
    if (current.length === 0) return;
    const text = current.join("\n").trim();
    if (text.length > 0) {
      blocks.push(text);
    }
    current = [];
  };

  for (const line of lines) {
    if (detailsDepth > 0) {
      current.push(line);
      if (fenceChar !== null) {
        const closeMatch = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`).exec(line);
        if (closeMatch) {
          fenceChar = null;
          fenceLen = 0;
        }
        continue;
      }
      const openInnerFence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (openInnerFence?.[1]) {
        fenceChar = openInnerFence[1][0] as "`" | "~";
        fenceLen = openInnerFence[1].length;
        continue;
      }
      const opens = (line.match(/<details(?:\s[^>]*)?>/gi) ?? []).length;
      const closes = (line.match(/<\/details\s*>/gi) ?? []).length;
      detailsDepth = Math.max(0, detailsDepth + opens - closes);
      if (detailsDepth === 0) {
        flush();
      }
      continue;
    }

    if (fenceChar !== null) {
      current.push(line);
      const closeMatch = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`).exec(line);
      if (closeMatch) {
        fenceChar = null;
        fenceLen = 0;
        flush();
      }
      continue;
    }

    if (inMathBlock) {
      current.push(line);
      if (/\$\$\s*$/.test(line)) {
        inMathBlock = false;
        flush();
      }
      continue;
    }

    const openFence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (openFence?.[1]) {
      flush();
      fenceChar = openFence[1][0] as "`" | "~";
      fenceLen = openFence[1].length;
      current.push(line);
      continue;
    }

    if (/^ {0,3}<details(?:\s[^>]*)?>/i.test(line)) {
      flush();
      const opens = (line.match(/<details(?:\s[^>]*)?>/gi) ?? []).length;
      const closes = (line.match(/<\/details\s*>/gi) ?? []).length;
      if (opens <= closes) {
        blocks.push(line.trim());
      } else {
        detailsDepth = opens - closes;
        current.push(line);
      }
      continue;
    }

    const singleLineMath = /^ {0,3}\$\$(.+)\$\$\s*$/.exec(line);
    if (singleLineMath?.[1] && singleLineMath[1].trim().length > 0) {
      flush();
      blocks.push(line.trim());
      continue;
    }

    if (/^ {0,3}\$\$/.test(line)) {
      flush();
      inMathBlock = true;
      current.push(line);
      continue;
    }

    if (line.trim().length === 0) {
      flush();
      continue;
    }

    // ATX headings and horizontal rules form standalone blocks.
    if (/^ {0,3}#{1,6}(?:\s|$)/.test(line) || /^ {0,3}(?:[-*_]\s*){3,}$/.test(line)) {
      flush();
      blocks.push(line.trim());
      continue;
    }

    current.push(line);
  }

  flush();
  return blocks;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c));
}

function parseTableAlignment(cell: string): TableAlignment {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

interface ParsedListMarker {
  indent: number;
  ordered: boolean;
  start: number;
  content: string;
}

function countIndent(prefix: string): number {
  let width = 0;
  for (const ch of prefix) {
    width += ch === "\t" ? 2 : 1;
  }
  return width;
}

function parseListMarker(line: string): ParsedListMarker | null {
  const ul = /^([ \t]*)[-*+]\s+(.*)$/.exec(line);
  if (ul?.[1] !== undefined && ul[2] !== undefined) {
    return {
      indent: countIndent(ul[1]),
      ordered: false,
      start: 1,
      content: ul[2],
    };
  }
  const ol = /^([ \t]*)(\d+)[.)]\s+(.*)$/.exec(line);
  if (ol?.[1] !== undefined && ol[2] && ol[3] !== undefined) {
    return {
      indent: countIndent(ol[1]),
      ordered: true,
      start: Number.parseInt(ol[2], 10) || 1,
      content: ol[3],
    };
  }
  return null;
}

function parseTaskPrefix(text: string): { checked?: boolean; text: string } {
  const match = /^\[([ xX])\](?:\s+(.*)|$)$/.exec(text);
  if (!match?.[1]) {
    return { text };
  }
  return {
    checked: match[1].toLowerCase() === "x",
    text: match[2] ?? "",
  };
}

function parseListBlocks(lines: string[], depth = 0): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const firstMarker = parseListMarker(lines[i] ?? "");
    if (!firstMarker) {
      i += 1;
      continue;
    }

    const baseIndent = firstMarker.indent;
    const ordered = firstMarker.ordered;
    const start = firstMarker.start;
    const items: MarkdownListItem[] = [];

    while (i < lines.length) {
      const marker = parseListMarker(lines[i] ?? "");
      if (!marker || marker.indent !== baseIndent || marker.ordered !== ordered) {
        break;
      }

      const rawFirst = marker.content;
      i += 1;

      const childLines: string[] = [];
      while (i < lines.length) {
        const nextLine = lines[i] ?? "";
        const nextMarker = parseListMarker(nextLine);
        if (nextMarker) {
          if (nextMarker.indent <= baseIndent) {
            break;
          }
          childLines.push(nextLine);
          i += 1;
          continue;
        }
        if (countIndent(/^[ \t]*/.exec(nextLine)?.[0] ?? "") > baseIndent) {
          childLines.push(nextLine);
          i += 1;
          continue;
        }
        break;
      }

      // Split leading non-list continuation lines from nested list lines.
      const firstNestedIdx = childLines.findIndex((line) => parseListMarker(line) !== null);
      const continuationLines =
        firstNestedIdx === -1 ? childLines : childLines.slice(0, firstNestedIdx);
      const nestedLines = firstNestedIdx === -1 ? [] : childLines.slice(firstNestedIdx);

      const { checked, text: itemHead } = parseTaskPrefix(rawFirst);
      const fullText =
        continuationLines.length > 0
          ? `${itemHead}\n${continuationLines.map((line) => line.trim()).join("\n")}`
          : itemHead;

      const children =
        nestedLines.length > 0 && depth < 8 ? parseListBlocks(nestedLines, depth + 1) : [];

      const item: MarkdownListItem = {
        inlines: parseInlineMarkdown(fullText),
        children,
      };
      if (checked !== undefined) {
        item.checked = checked;
      }
      items.push(item);
    }

    if (items.length > 0) {
      blocks.push({
        type: "list",
        ordered,
        start,
        items,
      });
    }
  }

  return blocks;
}

/** Extract plain text from parsed inline Markdown nodes. */
export function extractPlainText(nodes: readonly InlineNode[]): string {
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

/** Format a parsed Markdown table as CSV (RFC 4180) or TSV for clipboard copy. */
export function formatTableAsDelimited(
  headers: readonly InlineNode[][],
  rows: readonly InlineNode[][][],
  delimiter: "," | "\t",
): string {
  const escapeCell = (raw: string): string => {
    if (delimiter === "\t") {
      return raw.replace(/[\t\r\n]+/g, " ");
    }
    if (/[",\r\n]/.test(raw)) {
      return `"${raw.replace(/"/g, '""')}"`;
    }
    return raw;
  };

  const allRows = [headers, ...rows];
  return allRows
    .map((row) => row.map((cell) => escapeCell(extractPlainText(cell))).join(delimiter))
    .join("\n");
}

/** Parse one block string (produced by `splitMarkdownBlocks`) into a `MarkdownBlock`. */
export function parseMarkdownBlock(blockText: string): MarkdownBlock {
  const lines = blockText.split("\n");
  const first = lines[0] ?? "";

  // 1. Fenced code block (safe literal text — no HTML stripping inside code)
  const fenceOpen = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(first);
  if (fenceOpen?.[1]) {
    const markerChar = fenceOpen[1][0] as "`" | "~";
    const markerLen = fenceOpen[1].length;
    const lang = (fenceOpen[2] ?? "").trim().split(/\s+/)[0] ?? "";
    const lastLine = lines.at(-1) ?? "";
    const hasClosingFence =
      lines.length > 1 && new RegExp(`^ {0,3}${markerChar}{${markerLen},}\\s*$`).test(lastLine);
    const codeLines = hasClosingFence ? lines.slice(1, -1) : lines.slice(1);
    if (lang.toLowerCase() === "mermaid") {
      return {
        type: "mermaid",
        code: codeLines.join("\n"),
        closed: hasClosingFence,
      };
    }
    return {
      type: "code",
      lang,
      code: codeLines.join("\n"),
    };
  }

  // 1b. Block LaTeX math (`$$...$$`)
  const mathBlockMatch = /^ {0,3}\$\$([\s\S]+?)\$\$\s*$/.exec(blockText);
  if (mathBlockMatch?.[1] && mathBlockMatch[1].trim().length > 0) {
    return {
      type: "math",
      tex: mathBlockMatch[1].trim(),
    };
  }

  // 1c. Collapsible disclosure (`<details><summary>Title</summary>...</details>`).
  // Parsed into structured safe AST nodes (zero raw HTML pass-through).
  if (/^ {0,3}<details(?:\s[^>]*)?>/i.test(blockText)) {
    const innerRaw = blockText
      .replace(/^ {0,3}<details(?:\s[^>]*)?>/i, "")
      .replace(/<\/details\s*>\s*$/i, "");
    const summaryMatch = /^\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary\s*>/i.exec(innerRaw);
    const rawSummary = summaryMatch?.[1]?.trim() ?? "";
    const rawBody = summaryMatch ? innerRaw.slice(summaryMatch[0].length).trim() : innerRaw.trim();
    const summary = parseInlineMarkdown(rawSummary.length > 0 ? rawSummary : "Details");
    const innerBlocks =
      rawBody.length > 0 ? splitMarkdownBlocks(rawBody).map(parseMarkdownBlock) : [];
    return {
      type: "details",
      summary: summary.length > 0 ? summary : [{ type: "text", text: "Details" }],
      blocks: innerBlocks,
    };
  }

  // 2. Horizontal rule
  if (lines.length === 1 && /^ {0,3}(?:[-*_]\s*){3,}$/.test(first)) {
    return { type: "hr" };
  }

  // 3. ATX Heading
  const headingMatch = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*$/.exec(first);
  if (lines.length === 1 && headingMatch?.[1]) {
    const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
    return {
      type: "heading",
      level,
      inlines: parseInlineMarkdown(headingMatch[2] ?? ""),
    };
  }

  // 4. Blockquote & GitHub-style Callout (> [!NOTE], > [!TIP], > [!WARNING], etc.)
  if (lines.every((line) => /^ {0,3}>/.test(line))) {
    const innerLines = lines.map((line) => line.replace(/^ {0,3}> ?/, ""));
    const calloutMatch = /^\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]$/i.exec(
      (innerLines[0] ?? "").trim(),
    );
    if (calloutMatch?.[1]) {
      const kind = calloutMatch[1].toLowerCase() as CalloutKind;
      const bodyBlocks = splitMarkdownBlocks(innerLines.slice(1).join("\n")).map(
        parseMarkdownBlock,
      );
      return {
        type: "callout",
        kind,
        blocks: bodyBlocks,
      };
    }
    const innerBlocks = splitMarkdownBlocks(innerLines.join("\n")).map(parseMarkdownBlock);
    return {
      type: "blockquote",
      blocks: innerBlocks,
    };
  }

  // 5. Ordered, unordered, nested, and GFM task lists
  const firstListMarker = parseListMarker(first);
  if (
    firstListMarker &&
    firstListMarker.indent <= 3 &&
    lines.every((line) => {
      const m = parseListMarker(line);
      if (m) {
        return m.indent > firstListMarker.indent || m.ordered === firstListMarker.ordered;
      }
      return countIndent(/^[ \t]*/.exec(line)?.[0] ?? "") > firstListMarker.indent;
    })
  ) {
    const parsedLists = parseListBlocks(lines);
    const firstList = parsedLists[0];
    if (firstList) {
      return firstList;
    }
  }

  // 6. Pipe table with column alignment
  if (lines.length >= 2 && first.includes("|") && isTableSeparator(lines[1] ?? "")) {
    const alignments = splitTableRow(lines[1] ?? "").map(parseTableAlignment);
    const headers = splitTableRow(first).map((cell) => parseInlineMarkdown(cell));
    const rows = lines
      .slice(2)
      .map((rowLine) => splitTableRow(rowLine).map((cell) => parseInlineMarkdown(cell)));
    return {
      type: "table",
      alignments,
      headers,
      rows,
    };
  }

  // 8. Paragraph
  return {
    type: "paragraph",
    inlines: parseInlineMarkdown(blockText),
  };
}

/**
 * Find the matching closing `)` for a Markdown link/image destination starting right after `(`.
 * Supports one level of balanced parentheses inside URLs (e.g. Wikipedia links).
 */
function findClosingParen(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractUrlFromDestination(rawDest: string): string {
  const trimmed = rawDest.trim();
  if (trimmed.startsWith("<")) {
    const endAngle = trimmed.indexOf(">");
    if (endAngle > 1) {
      return trimmed.slice(1, endAngle);
    }
  }
  // Strip optional title after whitespace (`url "title"` or `url 'title'`)
  const spaceIdx = trimmed.search(/\s/);
  return spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
}

const INLINE_PLACEHOLDER_RE = /\uE000INL(\d+)\uE001/g;

function restoreInlinePlaceholders(
  nodes: readonly InlineNode[],
  placeholders: readonly InlineNode[],
): InlineNode[] {
  if (placeholders.length === 0) return [...nodes];
  const out: InlineNode[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text": {
        if (!node.text.includes("\uE000INL")) {
          out.push(node);
          break;
        }
        let lastIndex = 0;
        INLINE_PLACEHOLDER_RE.lastIndex = 0;
        for (
          let match = INLINE_PLACEHOLDER_RE.exec(node.text);
          match !== null;
          match = INLINE_PLACEHOLDER_RE.exec(node.text)
        ) {
          if (match.index > lastIndex) {
            out.push({ type: "text", text: node.text.slice(lastIndex, match.index) });
          }
          const idx = Number(match[1]);
          const replacement = placeholders[idx];
          if (replacement) {
            out.push(replacement);
          }
          lastIndex = match.index + match[0].length;
        }
        if (lastIndex < node.text.length) {
          out.push({ type: "text", text: node.text.slice(lastIndex) });
        }
        break;
      }
      case "strong":
      case "em":
      case "del":
        out.push({
          type: node.type,
          children: restoreInlinePlaceholders(node.children, placeholders),
        });
        break;
      case "link":
        out.push({
          ...node,
          children: restoreInlinePlaceholders(node.children, placeholders),
        });
        break;
      default:
        out.push(node);
        break;
    }
  }
  return out;
}

/** Parse inline Markdown into safe `InlineNode[]`. */
export function parseInlineMarkdown(rawText: string, depth = 0): InlineNode[] {
  if (rawText.length === 0) return [];

  // Mask inline code spans (`` `...` ``) and inline math (`$...$` / `$$...$$`) into opaque
  // placeholders before stripping raw HTML and parsing emphasis/links so constructs like
  // `**Apple Reminders (`reminders_add`)**`, `[`file.ts`](url)`, and `**$x + y$**` stay intact.
  const placeholders: InlineNode[] = [];
  const addPlaceholder = (node: InlineNode): string => {
    const idx = placeholders.length;
    placeholders.push(node);
    return `\uE000INL${idx}\uE001`;
  };

  const maskMathInSegment = (segment: string): string => {
    if (segment.length === 0 || !segment.includes("$")) {
      return segment;
    }

    let out = "";
    let plainStart = 0;
    let i = 0;

    while (i < segment.length) {
      if (segment[i] === "\\" && segment[i + 1] === "$") {
        i += 2;
        continue;
      }

      if (segment[i] !== "$") {
        i += 1;
        continue;
      }

      // Inline display math: `$$...$$`
      if (segment[i + 1] === "$") {
        let j = i + 2;
        let closeIdx = -1;
        while (j < segment.length - 1) {
          if (segment[j] === "\\" && j + 1 < segment.length) {
            j += 2;
            continue;
          }
          if (segment[j] === "$" && segment[j + 1] === "$") {
            closeIdx = j;
            break;
          }
          j += 1;
        }
        if (closeIdx > i + 2) {
          const tex = segment.slice(i + 2, closeIdx).trim();
          if (tex.length > 0) {
            if (i > plainStart) {
              out += segment.slice(plainStart, i);
            }
            out += addPlaceholder({ type: "math", tex, display: true });
            i = closeIdx + 2;
            plainStart = i;
            continue;
          }
        }
        i += 2;
        continue;
      }

      // Inline math: `$...$` (Pandoc/GitHub currency-safe rules)
      const prevChar = i > 0 ? (segment[i - 1] ?? "") : "";
      const nextChar = segment[i + 1] ?? "";
      if (/[a-zA-Z0-9]/.test(prevChar) || nextChar.length === 0 || /\s/.test(nextChar)) {
        i += 1;
        continue;
      }

      let j = i + 1;
      let matchedClose = -1;
      while (j < segment.length) {
        if (segment[j] === "\\" && j + 1 < segment.length) {
          j += 2;
          continue;
        }
        if (segment[j] === "$") {
          const beforeClose = segment[j - 1] ?? "";
          const afterClose = segment[j + 1] ?? "";
          if (
            j > i + 1 &&
            !/\s/.test(beforeClose) &&
            !/[0-9]/.test(afterClose) &&
            afterClose !== "$"
          ) {
            matchedClose = j;
          }
          break;
        }
        j += 1;
      }

      if (matchedClose !== -1) {
        const tex = segment.slice(i + 1, matchedClose);
        if (i > plainStart) {
          out += segment.slice(plainStart, i);
        }
        out += addPlaceholder({ type: "math", tex, display: false });
        i = matchedClose + 1;
        plainStart = i;
        continue;
      }

      i += 1;
    }

    if (plainStart < segment.length) {
      out += segment.slice(plainStart);
    }
    return out;
  };

  let masked = "";
  let cursor = 0;

  while (cursor < rawText.length) {
    const tickStart = rawText.indexOf("`", cursor);
    if (tickStart === -1) {
      masked += maskMathInSegment(rawText.slice(cursor));
      break;
    }

    let tickCount = 1;
    while (rawText[tickStart + tickCount] === "`") {
      tickCount += 1;
    }
    const delimiter = "`".repeat(tickCount);
    const closeIdx = rawText.indexOf(delimiter, tickStart + tickCount);
    if (closeIdx === -1) {
      masked += maskMathInSegment(rawText.slice(cursor));
      break;
    }

    if (tickStart > cursor) {
      masked += maskMathInSegment(rawText.slice(cursor, tickStart));
    }

    let codeContent = rawText.slice(tickStart + tickCount, closeIdx);
    if (
      codeContent.length >= 2 &&
      codeContent.startsWith(" ") &&
      codeContent.endsWith(" ") &&
      codeContent.trim().length > 0
    ) {
      codeContent = codeContent.slice(1, -1);
    }
    masked += addPlaceholder({ type: "code", text: codeContent });
    cursor = closeIdx + tickCount;
  }

  const cleaned = stripRawHtml(masked);
  if (cleaned.length === 0) return [];
  const parsed = parseInlineNoCode(cleaned, depth);
  return restoreInlinePlaceholders(parsed, placeholders);
}

function parseInlineNoCode(text: string, depth: number): InlineNode[] {
  if (text.length === 0) return [];
  if (depth > 6) {
    return [{ type: "text", text }];
  }

  const nodes: InlineNode[] = [];
  let textBuf = "";
  let i = 0;

  const flushText = () => {
    if (textBuf.length > 0) {
      nodes.push({ type: "text", text: textBuf });
      textBuf = "";
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Backslash escape for punctuation
    if (ch === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~<>$]/.test(text[i + 1] ?? "")) {
      textBuf += text[i + 1];
      i += 2;
      continue;
    }

    // Remote image: `![alt](url)` -> ALWAYS inert link (never `<img>`)
    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = text.indexOf("]", i + 2);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          flushText();
          const alt = stripRawHtml(text.slice(i + 2, closeBracket)).trim();
          const rawUrl = extractUrlFromDestination(text.slice(closeBracket + 2, closeParen));
          const safe = sanitizeLinkUrl(rawUrl);
          nodes.push({
            type: "inert_image",
            alt,
            href: safe?.href ?? null,
            host: safe?.host ?? null,
          });
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Link: `[label](url)`
    if (ch === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          flushText();
          const label = text.slice(i + 1, closeBracket);
          const rawUrl = extractUrlFromDestination(text.slice(closeBracket + 2, closeParen));
          const safe = sanitizeLinkUrl(rawUrl);
          const children = parseInlineNoCode(label, depth + 1);
          if (safe) {
            nodes.push({
              type: "link",
              href: safe.href,
              host: safe.host,
              children: children.length > 0 ? children : [{ type: "text", text: safe.host }],
            });
          } else {
            // Strip unsafe URL scheme; preserve visible label text only.
            nodes.push(...children);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Angle-bracket autolink: `<https://example.com>` or `<mailto:a@b.com>`
    if (ch === "<") {
      const closeAngle = text.indexOf(">", i + 1);
      if (closeAngle !== -1) {
        const candidate = text.slice(i + 1, closeAngle);
        const safe = sanitizeLinkUrl(candidate);
        if (safe) {
          flushText();
          nodes.push({
            type: "link",
            href: safe.href,
            host: safe.host,
            children: [{ type: "text", text: candidate }],
          });
          i = closeAngle + 1;
          continue;
        }
      }
    }

    // Bare http(s) autolink
    if (
      (ch === "h" || ch === "H") &&
      (text.slice(i, i + 8).toLowerCase() === "https://" ||
        text.slice(i, i + 7).toLowerCase() === "http://")
    ) {
      const match = /^https?:\/\/[^\s<>()]+/i.exec(text.slice(i));
      if (match?.[0]) {
        const raw = match[0].replace(/[.,;:!?]+$/, "");
        const safe = sanitizeLinkUrl(raw);
        if (safe) {
          flushText();
          nodes.push({
            type: "link",
            href: safe.href,
            host: safe.host,
            children: [{ type: "text", text: raw }],
          });
          i += raw.length;
          continue;
        }
      }
    }

    // Strong + emphasis: `***...***` or `___...___`
    if (
      ((ch === "*" && text[i + 1] === "*" && text[i + 2] === "*") ||
        (ch === "_" && text[i + 1] === "_" && text[i + 2] === "_")) &&
      i + 3 < text.length &&
      !/\s/.test(text[i + 3] ?? "")
    ) {
      const triple = ch + ch + ch;
      let searchFrom = i + 3;
      while (searchFrom < text.length) {
        const closeIdx = text.indexOf(triple, searchFrom);
        if (closeIdx === -1) break;
        if (closeIdx > i + 3 && !/\s/.test(text[closeIdx - 1] ?? "")) {
          flushText();
          nodes.push({
            type: "strong",
            children: [
              {
                type: "em",
                children: parseInlineNoCode(text.slice(i + 3, closeIdx), depth + 1),
              },
            ],
          });
          i = closeIdx + 3;
          searchFrom = -1;
          break;
        }
        searchFrom = closeIdx + 1;
      }
      if (searchFrom === -1) {
        continue;
      }
    }

    // Strong: `**...**` or `__...__` (handles nested `**Prefix *Title***` and `***Title* (year):**`)
    if (
      ((ch === "*" && text[i + 1] === "*") || (ch === "_" && text[i + 1] === "_")) &&
      i + 2 < text.length &&
      !/\s/.test(text[i + 2] ?? "")
    ) {
      const marker = ch + ch;
      let searchFrom = i + 2;
      let matchedClose = -1;
      while (searchFrom < text.length) {
        const closeIdx = text.indexOf(marker, searchFrom);
        if (closeIdx === -1) break;
        if (closeIdx > i + 2 && !/\s/.test(text[closeIdx - 1] ?? "")) {
          matchedClose = closeIdx;
          // If closing delimiter is `***` (e.g. `**Prefix *Title***`) and the inner span has an
          // odd number of single markers, give the first marker to the inner `*...*` emphasis.
          if (text[closeIdx + 2] === ch) {
            const inner = text.slice(i + 2, closeIdx);
            let singleCount = 0;
            for (let k = 0; k < inner.length; k += 1) {
              if (inner[k] === ch) singleCount += 1;
            }
            if (singleCount % 2 === 1) {
              matchedClose = closeIdx + 1;
            }
          }
          break;
        }
        searchFrom = closeIdx + 1;
      }
      if (matchedClose !== -1) {
        flushText();
        nodes.push({
          type: "strong",
          children: parseInlineNoCode(text.slice(i + 2, matchedClose), depth + 1),
        });
        i = matchedClose + 2;
        continue;
      }
    }

    // Strikethrough: `~~...~~`
    if (ch === "~" && text[i + 1] === "~") {
      const closeIdx = text.indexOf("~~", i + 2);
      if (closeIdx !== -1 && closeIdx > i + 2) {
        flushText();
        nodes.push({
          type: "del",
          children: parseInlineNoCode(text.slice(i + 2, closeIdx), depth + 1),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // Emphasis: `*...*` or `_..._`
    if (ch === "*" || ch === "_") {
      const prevChar = i > 0 ? text[i - 1] : " ";
      const nextChar = text[i + 1] ?? "";
      const canOpen =
        nextChar.length > 0 &&
        !/\s/.test(nextChar) &&
        (ch === "*" || !/[a-zA-Z0-9]/.test(prevChar ?? ""));
      if (canOpen) {
        let searchFrom = i + 1;
        let matchedClose = -1;
        while (searchFrom < text.length) {
          const closeIdx = text.indexOf(ch, searchFrom);
          if (closeIdx === -1) break;
          if (
            closeIdx > i + 1 &&
            !/\s/.test(text[closeIdx - 1] ?? "") &&
            (ch === "*" || !/[a-zA-Z0-9]/.test(text[closeIdx + 1] ?? ""))
          ) {
            matchedClose = closeIdx;
            break;
          }
          searchFrom = closeIdx + 1;
        }
        if (matchedClose !== -1) {
          flushText();
          nodes.push({
            type: "em",
            children: parseInlineNoCode(text.slice(i + 1, matchedClose), depth + 1),
          });
          i = matchedClose + 1;
          continue;
        }
      }
    }

    textBuf += ch;
    i += 1;
  }

  flushText();
  return nodes;
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
      case "link":
        out += inlineNodesToPlainText(node.children);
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
