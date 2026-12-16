import temml from "temml";

/**
 * Strict allowlist of MathML Core presentation tags.
 * Only these tags can ever be emitted into React's element tree — zero raw HTML.
 */
const ALLOWED_MATHML_TAGS = new Set([
  "math",
  "mrow",
  "mi",
  "mn",
  "mo",
  "mtext",
  "mspace",
  "ms",
  "mfrac",
  "msqrt",
  "mroot",
  "mstyle",
  "mpadded",
  "mphantom",
  "msub",
  "msup",
  "msubsup",
  "munder",
  "mover",
  "munderover",
  "mmultiscripts",
  "mprescripts",
  "none",
  "mtable",
  "mtr",
  "mtd",
  "semantics",
  "annotation",
  "menclose",
  "merror",
]);

/**
 * Strict allowlist of safe MathML presentation attributes.
 * Excludes `style`, `href`, `xlink:href`, `id`, `class`, and all `on*` handlers
 * so rendering stays 100% compliant with `style-src 'self'` and zero-XSS invariants.
 */
const ALLOWED_MATHML_ATTRS = new Set([
  "display",
  "mathvariant",
  "mathsize",
  "dir",
  "stretchy",
  "symmetric",
  "maxsize",
  "minsize",
  "largeop",
  "movablelimits",
  "accent",
  "accentunder",
  "lspace",
  "rspace",
  "form",
  "fence",
  "separator",
  "linethickness",
  "width",
  "height",
  "depth",
  "voffset",
  "columnspan",
  "rowspan",
  "columnalign",
  "rowalign",
  "columnlines",
  "rowlines",
  "frame",
  "framespacing",
  "equalrows",
  "equalcolumns",
  "displaystyle",
  "scriptlevel",
  "encoding",
  "notation",
  "aria-label",
]);

export type MathMlNode =
  | { kind: "text"; text: string }
  | {
      kind: "element";
      tag: string;
      attrs: Record<string, string>;
      children: MathMlNode[];
    };

interface TemmlRawNode {
  type?: unknown;
  text?: unknown;
  attributes?: Record<string, unknown>;
  children?: unknown[];
}

function sanitizeTemmlNode(raw: unknown, depth = 0): MathMlNode | null {
  if (!raw || typeof raw !== "object" || depth > 64) {
    return null;
  }

  const node = raw as TemmlRawNode;

  if (typeof node.text === "string") {
    return { kind: "text", text: node.text };
  }

  const rawChildren = Array.isArray(node.children) ? node.children : [];
  const children: MathMlNode[] = [];
  for (const child of rawChildren) {
    const converted = sanitizeTemmlNode(child, depth + 1);
    if (converted) {
      children.push(converted);
    }
  }

  // DocumentFragment or wrapper without a tag: flatten into an mrow when non-empty.
  if (typeof node.type !== "string") {
    if (children.length === 0) return null;
    if (children.length === 1) return children[0] ?? null;
    return { kind: "element", tag: "mrow", attrs: {}, children };
  }

  const tag = node.type.toLowerCase();
  if (!ALLOWED_MATHML_TAGS.has(tag)) {
    // Drop disallowed tags (e.g. HTML spans) while preserving any safe MathML descendants.
    if (children.length === 0) return null;
    if (children.length === 1) return children[0] ?? null;
    return { kind: "element", tag: "mrow", attrs: {}, children };
  }

  const attrs: Record<string, string> = {};
  if (node.attributes && typeof node.attributes === "object") {
    for (const [key, value] of Object.entries(node.attributes)) {
      const lower = key.toLowerCase();
      if (!ALLOWED_MATHML_ATTRS.has(lower)) continue;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        attrs[lower] = String(value);
      }
    }
  }

  return { kind: "element", tag, attrs, children };
}

/**
 * Convert a LaTeX math expression into a sanitized native MathML AST.
 *
 * Security invariants:
 * - `trust: false` disables `\href`, `\url`, `\htmlClass`, `\htmlStyle`, `\includegraphics`, etc.
 * - `maxExpand: 1000` prevents macro expansion DoS.
 * - Output is an allowlisted MathML AST rendered with `React.createElement` (zero raw HTML).
 * - Zero remote or bundled font assets are required; browsers render native MathML Core.
 */
export function renderLatexToMathTree(tex: string, displayMode: boolean): MathMlNode | null {
  const trimmed = tex.trim();
  if (trimmed.length === 0) {
    return null;
  }

  try {
    const rawTree = temml.__renderToMathMLTree(trimmed, {
      displayMode,
      throwOnError: true,
      trust: false,
      strict: false,
      maxSize: [10, 10],
      maxExpand: 1000,
    });
    const sanitized = sanitizeTemmlNode(rawTree);
    if (!sanitized) return null;

    if (sanitized.kind === "element" && sanitized.tag === "math") {
      if (displayMode) {
        sanitized.attrs.display = "block";
      } else {
        delete sanitized.attrs.display;
      }
      return sanitized;
    }

    return {
      kind: "element",
      tag: "math",
      attrs: displayMode ? { display: "block" } : {},
      children: [sanitized],
    };
  } catch {
    return null;
  }
}
