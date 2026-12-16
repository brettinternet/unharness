import mermaid from "mermaid";

export type MermaidTheme = "light" | "dark";

let renderQueue: Promise<unknown> = Promise.resolve();
let renderCounter = 0;

/**
 * Defense-in-depth sanitizer for rendered Mermaid SVG before converting to a Blob URL.
 *
 * Even though Mermaid runs with `securityLevel: "strict"` and the output is displayed strictly
 * through `<img src="blob:...">` (where browsers disable scripts and external subresources),
 * stripping dangerous constructs also protects downloaded `.svg` files.
 */
export function sanitizeMermaidSvg(rawSvg: string): string {
  let svg = rawSvg.trim();
  if (!svg.toLowerCase().includes("<svg")) {
    throw new Error("Mermaid did not produce an SVG element");
  }

  // Strip script and foreignObject blocks completely.
  svg = svg
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject\s*>/gi, "");

  // Strip inline event handlers (`onload=...`, `onclick=...`, etc.).
  svg = svg.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  // Neutralize javascript: / vbscript: / data:text/html URLs and external http(s) references.
  svg = svg.replace(
    /\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:|https?:\/\/)[^"]*"|'\s*(?:javascript:|vbscript:|data:|https?:\/\/)[^']*')/gi,
    "",
  );

  // Ensure standalone SVG XML namespace so `<img src="blob:...">` renders in all browsers.
  if (!/<svg\b[^>]*\bxmlns=/i.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  return svg;
}

/**
 * Create a `blob:` URL for a sanitized SVG document. Caller is responsible for revoking it.
 */
export function createSvgBlobUrl(svg: string): string {
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  return URL.createObjectURL(blob);
}

async function renderMermaidTask(code: string, theme: MermaidTheme): Promise<string> {
  if (typeof document === "undefined" || !document.body) {
    throw new Error("Mermaid requires a browser DOM to render");
  }

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: theme === "dark" ? "dark" : "default",
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    htmlLabels: false,
    flowchart: {
      htmlLabels: false,
    },
    suppressErrorRendering: true,
  });

  renderCounter += 1;
  const renderId = `unh_mermaid_${renderCounter}`;
  const container = document.createElement("div");
  container.className = "mermaid-offscreen";
  container.setAttribute("aria-hidden", "true");
  document.body.appendChild(container);

  try {
    const result = await mermaid.render(renderId, code, container);
    return sanitizeMermaidSvg(result.svg);
  } finally {
    container.remove();
    document.getElementById(`d${renderId}`)?.remove();
    document.getElementById(renderId)?.remove();
  }
}

/**
 * Render a Mermaid diagram definition offscreen into a sanitized SVG string.
 * Calls are serialized so concurrent diagrams never race on Mermaid's global config.
 */
export function renderMermaidToSvg(code: string, theme: MermaidTheme): Promise<string> {
  const task = renderQueue.then(
    () => renderMermaidTask(code, theme),
    () => renderMermaidTask(code, theme),
  );
  renderQueue = task.catch(() => undefined);
  return task;
}
