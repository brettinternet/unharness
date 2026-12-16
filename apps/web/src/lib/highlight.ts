/**
 * Zero-dependency, lazy-loaded syntax tokenizer for fenced code blocks and JSON artifacts.
 *
 * Security invariant:
 * - Emits only typed `{ kind, text }` tokens rendered as React text nodes (never raw HTML).
 * - Guarantees lossless round-trip: `tokens.map((t) => t.text).join("") === code`.
 */

export type TokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "property"
  | "function"
  | "type"
  | "operator"
  | "punctuation"
  | "tag";

export interface HighlightToken {
  kind: TokenKind;
  text: string;
}

type LangFamily =
  | "json"
  | "js"
  | "python"
  | "shell"
  | "cfamily"
  | "sql"
  | "yaml"
  | "css"
  | "markup"
  | "diff"
  | "plain";

const LANG_ALIASES: Record<string, LangFamily> = {
  json: "json",
  jsonc: "json",
  json5: "json",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  javascript: "js",
  ts: "js",
  tsx: "js",
  mts: "js",
  cts: "js",
  typescript: "js",
  py: "python",
  python: "python",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  shell: "shell",
  shellsession: "shell",
  go: "cfamily",
  golang: "cfamily",
  rs: "cfamily",
  rust: "cfamily",
  c: "cfamily",
  h: "cfamily",
  cpp: "cfamily",
  cc: "cfamily",
  cxx: "cfamily",
  hpp: "cfamily",
  java: "cfamily",
  swift: "cfamily",
  kt: "cfamily",
  kotlin: "cfamily",
  cs: "cfamily",
  csharp: "cfamily",
  sql: "sql",
  sqlite: "sql",
  postgres: "sql",
  postgresql: "sql",
  yaml: "yaml",
  yml: "yaml",
  toml: "yaml",
  css: "css",
  scss: "css",
  html: "markup",
  htm: "markup",
  xml: "markup",
  svg: "markup",
  diff: "diff",
  patch: "diff",
};

const JS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "declare",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "keyof",
  "let",
  "new",
  "null",
  "of",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "satisfies",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
]);

const JS_TYPES = new Set([
  "Array",
  "BigInt",
  "Boolean",
  "Date",
  "Error",
  "Map",
  "Number",
  "Object",
  "Promise",
  "Record",
  "RegExp",
  "Set",
  "String",
  "Symbol",
  "Uint8Array",
  "URL",
  "any",
  "boolean",
  "never",
  "number",
  "object",
  "string",
  "unknown",
]);

const PYTHON_KEYWORDS = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "match",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
]);

const SHELL_KEYWORDS = new Set([
  "case",
  "do",
  "done",
  "elif",
  "else",
  "esac",
  "export",
  "fi",
  "for",
  "function",
  "if",
  "in",
  "local",
  "readonly",
  "return",
  "select",
  "set",
  "then",
  "unset",
  "until",
  "while",
  "true",
  "false",
]);

const CFAMILY_KEYWORDS = new Set([
  "as",
  "async",
  "auto",
  "await",
  "bool",
  "break",
  "case",
  "catch",
  "chan",
  "class",
  "const",
  "continue",
  "crate",
  "default",
  "defer",
  "do",
  "else",
  "enum",
  "extern",
  "fallthrough",
  "false",
  "final",
  "finally",
  "fn",
  "for",
  "func",
  "go",
  "guard",
  "if",
  "impl",
  "import",
  "in",
  "interface",
  "internal",
  "let",
  "loop",
  "map",
  "match",
  "mod",
  "move",
  "mut",
  "namespace",
  "new",
  "nil",
  "null",
  "nullptr",
  "override",
  "package",
  "private",
  "protocol",
  "pub",
  "public",
  "range",
  "ref",
  "return",
  "select",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "switch",
  "template",
  "this",
  "throw",
  "throws",
  "trait",
  "true",
  "try",
  "type",
  "typedef",
  "typename",
  "unsafe",
  "use",
  "using",
  "val",
  "var",
  "virtual",
  "void",
  "where",
  "while",
]);

const SQL_KEYWORDS = new Set([
  "ADD",
  "ALL",
  "ALTER",
  "AND",
  "AS",
  "ASC",
  "BEGIN",
  "BETWEEN",
  "BY",
  "CASE",
  "COMMIT",
  "CONFLICT",
  "CONSTRAINT",
  "CREATE",
  "DEFAULT",
  "DELETE",
  "DESC",
  "DISTINCT",
  "DO",
  "DROP",
  "ELSE",
  "END",
  "EXISTS",
  "FALSE",
  "FOREIGN",
  "FROM",
  "FULL",
  "GROUP",
  "HAVING",
  "IF",
  "IN",
  "INDEX",
  "INNER",
  "INSERT",
  "INTO",
  "IS",
  "JOIN",
  "KEY",
  "LEFT",
  "LIKE",
  "LIMIT",
  "NOT",
  "NULL",
  "OFFSET",
  "ON",
  "OR",
  "ORDER",
  "OUTER",
  "PRIMARY",
  "REFERENCES",
  "RETURNING",
  "RIGHT",
  "ROLLBACK",
  "SELECT",
  "SET",
  "TABLE",
  "THEN",
  "TRUE",
  "UNION",
  "UNIQUE",
  "UPDATE",
  "VALUES",
  "VIEW",
  "WHEN",
  "WHERE",
  "WITH",
]);

const YAML_LITERALS = new Set(["true", "false", "null", "yes", "no", "~"]);

function pushToken(tokens: HighlightToken[], kind: TokenKind, text: string): void {
  if (text.length === 0) return;
  const last = tokens.at(-1);
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    tokens.push({ kind, text });
  }
}

function readQuoted(code: string, start: number, quote: string): number {
  let i = start + quote.length;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (code.startsWith(quote, i)) {
      return i + quote.length;
    }
    if (ch === "\n" && quote.length === 1 && quote !== "`") {
      return i;
    }
    i += 1;
  }
  return code.length;
}

function tokenizeJson(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i] ?? "";

    // Whitespace
    if (/\s/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /\s/.test(code[end] ?? "")) end += 1;
      pushToken(tokens, "plain", code.slice(i, end));
      i = end;
      continue;
    }

    // JSONC comments
    if (ch === "/" && code[i + 1] === "/") {
      const nl = code.indexOf("\n", i + 2);
      const end = nl === -1 ? code.length : nl;
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      const close = code.indexOf("*/", i + 2);
      const end = close === -1 ? code.length : close + 2;
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }

    // String (property key if followed by `:`, otherwise string value)
    if (ch === '"') {
      const end = readQuoted(code, i, '"');
      let look = end;
      while (look < code.length && (code[look] === " " || code[look] === "\t")) {
        look += 1;
      }
      const kind: TokenKind = code[look] === ":" ? "property" : "string";
      pushToken(tokens, kind, code.slice(i, end));
      i = end;
      continue;
    }

    // Number
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(code.slice(i));
      if (numMatch?.[0]) {
        pushToken(tokens, "number", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Booleans and null
    const litMatch = /^(?:true|false|null)\b/.exec(code.slice(i));
    if (litMatch?.[0]) {
      pushToken(tokens, "keyword", litMatch[0]);
      i += litMatch[0].length;
      continue;
    }

    // Punctuation
    if ("{}[]:,".includes(ch)) {
      pushToken(tokens, "punctuation", ch);
      i += 1;
      continue;
    }

    pushToken(tokens, "plain", ch);
    i += 1;
  }
  return tokens;
}

function tokenizeCodeFamily(
  code: string,
  options: {
    keywords: Set<string>;
    types?: Set<string>;
    caseInsensitiveKeywords?: boolean;
    lineComment?: string;
    blockComment?: boolean;
    backtickString?: boolean;
    tripleQuote?: boolean;
    shellVars?: boolean;
  },
): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let i = 0;

  while (i < code.length) {
    const ch = code[i] ?? "";

    // Whitespace
    if (/\s/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /\s/.test(code[end] ?? "")) end += 1;
      pushToken(tokens, "plain", code.slice(i, end));
      i = end;
      continue;
    }

    // Line comment
    if (options.lineComment && code.startsWith(options.lineComment, i)) {
      const nl = code.indexOf("\n", i + options.lineComment.length);
      const end = nl === -1 ? code.length : nl;
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }

    // Block comment
    if (options.blockComment && ch === "/" && code[i + 1] === "*") {
      const close = code.indexOf("*/", i + 2);
      const end = close === -1 ? code.length : close + 2;
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }

    // Triple-quoted strings (Python)
    if (options.tripleQuote && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
      const quote = code.slice(i, i + 3);
      const end = readQuoted(code, i, quote);
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || (options.backtickString && ch === "`")) {
      const end = readQuoted(code, i, ch);
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }

    // Shell variables ($VAR, ${VAR})
    if (options.shellVars && ch === "$") {
      const varMatch = /^\$(?:\{[^}\n]+\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(code.slice(i));
      if (varMatch?.[0]) {
        pushToken(tokens, "property", varMatch[0]);
        i += varMatch[0].length;
        continue;
      }
    }

    // Decorators / attributes (@foo)
    if (ch === "@") {
      const decMatch = /^@[A-Za-z_][A-Za-z0-9_.]*/.exec(code.slice(i));
      if (decMatch?.[0]) {
        pushToken(tokens, "type", decMatch[0]);
        i += decMatch[0].length;
        continue;
      }
    }

    // Numbers
    if (ch >= "0" && ch <= "9") {
      const numMatch =
        /^(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)/.exec(
          code.slice(i),
        );
      if (numMatch?.[0]) {
        pushToken(tokens, "number", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers & keywords
    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /[A-Za-z0-9_$]/.test(code[end] ?? "")) end += 1;
      const word = code.slice(i, end);
      const lookup = options.caseInsensitiveKeywords ? word.toUpperCase() : word;
      if (options.keywords.has(lookup)) {
        pushToken(tokens, "keyword", word);
      } else if (options.types?.has(word)) {
        pushToken(tokens, "type", word);
      } else if (code[end] === "(") {
        pushToken(tokens, "function", word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && !options.caseInsensitiveKeywords) {
        pushToken(tokens, "type", word);
      } else {
        pushToken(tokens, "plain", word);
      }
      i = end;
      continue;
    }

    // Operators
    if ("+-*/%=!<>&|^~?:".includes(ch)) {
      pushToken(tokens, "operator", ch);
      i += 1;
      continue;
    }

    // Punctuation
    if ("{}[]().,;".includes(ch)) {
      pushToken(tokens, "punctuation", ch);
      i += 1;
      continue;
    }

    pushToken(tokens, "plain", ch);
    i += 1;
  }

  return tokens;
}

function tokenizeYaml(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const lines = code.split("\n");
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    if (lineIdx > 0) pushToken(tokens, "plain", "\n");
    const line = lines[lineIdx] ?? "";

    // Full-line comment
    if (/^\s*#/.test(line)) {
      pushToken(tokens, "comment", line);
      continue;
    }

    // TOML section header `[section]`
    if (/^\s*\[[^\]]+\]\s*$/.test(line)) {
      pushToken(tokens, "keyword", line);
      continue;
    }

    // Key: value or key = value
    const kvMatch = /^(\s*(?:-\s+)?)([A-Za-z0-9_."'-]+)(\s*[:=])(.*)$/.exec(line);
    if (kvMatch?.[2] && kvMatch[3]) {
      pushToken(tokens, "plain", kvMatch[1] ?? "");
      pushToken(tokens, "property", kvMatch[2]);
      pushToken(tokens, "punctuation", kvMatch[3]);
      const rest = kvMatch[4] ?? "";
      const trimmedRest = rest.trim();
      if (trimmedRest.startsWith("#")) {
        pushToken(tokens, "comment", rest);
      } else if (
        (trimmedRest.startsWith('"') && trimmedRest.endsWith('"')) ||
        (trimmedRest.startsWith("'") && trimmedRest.endsWith("'"))
      ) {
        pushToken(tokens, "string", rest);
      } else if (YAML_LITERALS.has(trimmedRest.toLowerCase())) {
        pushToken(tokens, "keyword", rest);
      } else if (/^-?\d+(?:\.\d+)?$/.test(trimmedRest)) {
        pushToken(tokens, "number", rest);
      } else {
        pushToken(tokens, "plain", rest);
      }
      continue;
    }

    pushToken(tokens, "plain", line);
  }
  return tokens;
}

function tokenizeCss(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i] ?? "";
    if (ch === "/" && code[i + 1] === "*") {
      const close = code.indexOf("*/", i + 2);
      const end = close === -1 ? code.length : close + 2;
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = readQuoted(code, i, ch);
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "@") {
      const m = /^@[a-zA-Z-]+/.exec(code.slice(i));
      if (m?.[0]) {
        pushToken(tokens, "keyword", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (ch === "#") {
      const m = /^#[0-9a-fA-F]{3,8}\b/.exec(code.slice(i));
      if (m?.[0]) {
        pushToken(tokens, "number", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (ch >= "0" && ch <= "9") {
      const m = /^\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|dvh|ms|s|deg|fr)?/.exec(code.slice(i));
      if (m?.[0]) {
        pushToken(tokens, "number", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[a-zA-Z_-]/.test(ch)) {
      const m = /^[a-zA-Z_-][a-zA-Z0-9_-]*/.exec(code.slice(i));
      if (m?.[0]) {
        const next = code[i + m[0].length];
        if (next === ":") {
          pushToken(tokens, "property", m[0]);
        } else if (next === "(") {
          pushToken(tokens, "function", m[0]);
        } else {
          pushToken(tokens, "plain", m[0]);
        }
        i += m[0].length;
        continue;
      }
    }
    if ("{}():;,".includes(ch)) {
      pushToken(tokens, "punctuation", ch);
      i += 1;
      continue;
    }
    pushToken(tokens, "plain", ch);
    i += 1;
  }
  return tokens;
}

function tokenizeMarkup(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let i = 0;
  while (i < code.length) {
    if (code.startsWith("<!--", i)) {
      const close = code.indexOf("-->", i + 4);
      const end = close === -1 ? code.length : close + 3;
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (code[i] === "<") {
      const tagMatch = /^(<\/?)([A-Za-z][A-Za-z0-9:.-]*)/.exec(code.slice(i));
      if (tagMatch?.[1] && tagMatch[2]) {
        pushToken(tokens, "punctuation", tagMatch[1]);
        pushToken(tokens, "tag", tagMatch[2]);
        i += tagMatch[0].length;
        // Scan attributes until `>`
        while (i < code.length && code[i] !== ">") {
          const ch = code[i] ?? "";
          if (/\s/.test(ch)) {
            pushToken(tokens, "plain", ch);
            i += 1;
          } else if (ch === "/" && code[i + 1] === ">") {
            pushToken(tokens, "punctuation", "/>");
            i += 2;
            break;
          } else if (ch === '"' || ch === "'") {
            const end = readQuoted(code, i, ch);
            pushToken(tokens, "string", code.slice(i, end));
            i = end;
          } else if (ch === "=") {
            pushToken(tokens, "punctuation", "=");
            i += 1;
          } else if (/[A-Za-z_:@-]/.test(ch)) {
            const attrMatch = /^[A-Za-z_:@-][A-Za-z0-9_.:@-]*/.exec(code.slice(i));
            if (attrMatch?.[0]) {
              pushToken(tokens, "property", attrMatch[0]);
              i += attrMatch[0].length;
            } else {
              pushToken(tokens, "plain", ch);
              i += 1;
            }
          } else {
            pushToken(tokens, "plain", ch);
            i += 1;
          }
        }
        if (code[i] === ">") {
          pushToken(tokens, "punctuation", ">");
          i += 1;
        }
        continue;
      }
    }
    pushToken(tokens, "plain", code[i] ?? "");
    i += 1;
  }
  return tokens;
}

function tokenizeDiff(code: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const lines = code.split("\n");
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (idx > 0) pushToken(tokens, "plain", "\n");
    const line = lines[idx] ?? "";
    if (line.startsWith("@@")) {
      pushToken(tokens, "function", line);
    } else if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")) {
      pushToken(tokens, "keyword", line);
    } else if (line.startsWith("+")) {
      pushToken(tokens, "string", line);
    } else if (line.startsWith("-")) {
      pushToken(tokens, "tag", line);
    } else {
      pushToken(tokens, "plain", line);
    }
  }
  return tokens;
}

/** Resolve whether a language tag has syntax highlighting support. */
export function normalizeHighlightLang(lang: string): LangFamily {
  const normalized = lang.trim().toLowerCase();
  return LANG_ALIASES[normalized] ?? "plain";
}

/** Tokenize `code` for `lang` into safe, lossless `{ kind, text }` tokens. */
export function highlightCode(code: string, lang: string): HighlightToken[] {
  if (code.length === 0) return [];
  const family = normalizeHighlightLang(lang);
  switch (family) {
    case "json":
      return tokenizeJson(code);
    case "js":
      return tokenizeCodeFamily(code, {
        keywords: JS_KEYWORDS,
        types: JS_TYPES,
        lineComment: "//",
        blockComment: true,
        backtickString: true,
      });
    case "python":
      return tokenizeCodeFamily(code, {
        keywords: PYTHON_KEYWORDS,
        lineComment: "#",
        tripleQuote: true,
      });
    case "shell":
      return tokenizeCodeFamily(code, {
        keywords: SHELL_KEYWORDS,
        lineComment: "#",
        backtickString: true,
        shellVars: true,
      });
    case "cfamily":
      return tokenizeCodeFamily(code, {
        keywords: CFAMILY_KEYWORDS,
        lineComment: "//",
        blockComment: true,
        backtickString: true,
      });
    case "sql":
      return tokenizeCodeFamily(code, {
        keywords: SQL_KEYWORDS,
        caseInsensitiveKeywords: true,
        lineComment: "--",
        blockComment: true,
      });
    case "yaml":
      return tokenizeYaml(code);
    case "css":
      return tokenizeCss(code);
    case "markup":
      return tokenizeMarkup(code);
    case "diff":
      return tokenizeDiff(code);
    default:
      return [{ kind: "plain", text: code }];
  }
}
