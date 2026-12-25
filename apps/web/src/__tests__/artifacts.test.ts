import { afterEach, describe, expect, test } from "bun:test";
import {
  CARD_ARTIFACT_MIME_TYPE,
  type CardArtifact,
  type DurableEventEnvelope,
  type HandoffArtifact,
  parseHandoffArtifact,
} from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityLine } from "../components/ActivityLine";
import { ArtifactIndexSheet } from "../components/ArtifactIndexSheet";
import { ArtifactBodyContent, DiffView, JsonArtifactView } from "../components/ArtifactViewer";
import { CardArtifactView, InlineCardPreview } from "../components/CardArtifactView";
import { DraftCard } from "../components/DraftCard";
import {
  buildHandoffCreateSessionRequest,
  HandoffArtifactView,
  resolveHandoffTargets,
  sanitizeHandoffPayload,
} from "../components/HandoffArtifactView";
import { InlineArtifactPreview } from "../components/InlineArtifactPreview";
import {
  buildSessionArtifactIndex,
  buildSessionLinkIndex,
  canonicalizeLinkHref,
  filterSessionArtifacts,
  filterSessionLinks,
  groupEntriesByRecency,
  isEphemeralLinkHost,
  splitEntriesByEphemeral,
  splitLinksByRecency,
} from "../lib/artifact-index";
import {
  buildSplitDiffRows,
  clampLightboxPan,
  computeDiffHash,
  computePinchTransform,
  countJsonNodes,
  detectDelimitedFormat,
  formatJsonPath,
  groupDiffLinesByFile,
  loadViewedDiffFiles,
  parseDelimitedText,
  parseEnhancedDiff,
  parseJsonForTree,
  resolveDiffLayout,
  saveViewedDiffFiles,
  serializeJsonNodeValue,
  sortTableRows,
} from "../lib/artifact-viewers";
import {
  buildDraftRevisePrompt,
  buildMailtoHref,
  buildSmsHref,
  clearDraftEdits,
  decodeArtifactText,
  deleteDraftEdit,
  fetchArtifactBody,
  formatJsonArtifact,
  getCachedArtifact,
  getDraftEdit,
  hydrateDraftEdits,
  isBinaryArtifactMimeType,
  isInlinePreviewComplete,
  parseDiffLines,
  purgeArtifactCache,
  setDraftEdit,
  shouldRenderDraftAsMarkdown,
} from "../lib/artifacts";
import { openExternalLinkInNewTab } from "../lib/external-link";
import { formatByteSize } from "../lib/format";
import { createSession } from "../lib/session-actions";
import { type ArtifactRef, buildSettledTimeline, type TimelineRow } from "../lib/timeline";
import { stubProperty } from "./helpers/stub-property";

afterEach(() => {
  purgeArtifactCache();
  clearDraftEdits();
});

describe("lazy artifact fetching, ETag 304 revalidation, and cache control", () => {
  test("respects ETag If-None-Match / 304 Not Modified, Cache-Control, and credentials: same-origin", async () => {
    const requests: Array<{ url: string; ifNoneMatch: string | null; credentials?: string }> = [];
    let nowMs = 1_700_000_000_000;

    const fetchMock = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      const ifNoneMatch = headers.get("if-none-match");
      requests.push({ url, ifNoneMatch, credentials: init?.credentials });

      if (ifNoneMatch === '"etag-v1"') {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: '"etag-v1"',
            "Cache-Control": "private, max-age=60",
          },
        });
      }

      return new Response("hello artifact body", {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          ETag: '"etag-v1"',
          "Cache-Control": "private, max-age=10",
        },
      });
    };

    // 1. Initial lazy fetch hits network
    const first = await fetchArtifactBody("http://127.0.0.1:4174", "b1", "art_1", {
      fetchFn: fetchMock,
      now: () => nowMs,
    });
    expect(first.source).toBe("network");
    expect(decodeArtifactText(first.entry.bytes)).toBe("hello artifact body");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("http://127.0.0.1:4174/usp/v1/artifacts/art_1");
    expect(requests[0]?.url).not.toContain("token=");
    expect(requests[0]?.credentials).toBe("same-origin");

    // 2. Within max-age window -> serves from cache with zero network requests
    nowMs += 5_000;
    const second = await fetchArtifactBody("http://127.0.0.1:4174", "b1", "art_1", {
      fetchFn: fetchMock,
      now: () => nowMs,
    });
    expect(second.source).toBe("cache");
    expect(requests).toHaveLength(1);

    // 3. Past max-age window -> sends If-None-Match and reuses cached bytes on 304 Not Modified
    nowMs += 10_000;
    const third = await fetchArtifactBody("http://127.0.0.1:4174", "b1", "art_1", {
      fetchFn: fetchMock,
      now: () => nowMs,
    });
    expect(third.source).toBe("revalidated_304");
    expect(decodeArtifactText(third.entry.bytes)).toBe("hello artifact body");
    expect(requests).toHaveLength(2);
    expect(requests[1]?.ifNoneMatch).toBe('"etag-v1"');

    // 4. Purge clears only the target backend's cached entries
    purgeArtifactCache("b1");
    expect(getCachedArtifact("b1", "art_1")).toBeUndefined();
  });

  test("rejects non-loopback plaintext http:// origins", async () => {
    await expect(fetchArtifactBody("http://agent.example.com", "b1", "art_1")).rejects.toThrow();
  });
});

describe("sandboxed artifact rendering security invariants", () => {
  test('HTML artifacts render only in scriptless opaque-origin sandboxed iframes (sandbox="", no allow-same-origin)', () => {
    const htmlArtifact: ArtifactRef = {
      artifactId: "art_html",
      title: "Untrusted HTML",
      kind: "html",
      mimeType: "text/html; charset=utf-8",
      byteSize: 64,
    };
    const maliciousHtml = "<p>hi</p><script>alert(1)</script>";
    const bytes = new TextEncoder().encode(maliciousHtml);

    const markup = renderToStaticMarkup(
      createElement(ArtifactBodyContent, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: htmlArtifact,
        bytes,
        mimeType: htmlArtifact.mimeType,
        blobUrl: null,
      }),
    );

    expect(markup).toContain("<iframe");
    expect(markup).toContain('sandbox=""');
    expect(markup).not.toContain("allow-same-origin");
    expect(markup).not.toContain("allow-scripts");
    expect(markup).not.toContain("<script>");
    expect(markup).toContain("srcDoc=");
  });

  test('SVG artifacts render only through <img src="blob:..."> with zero inline <svg>', () => {
    const svgArtifact: ArtifactRef = {
      artifactId: "art_svg",
      title: "Untrusted SVG",
      kind: "svg",
      mimeType: "image/svg+xml",
      byteSize: 90,
    };
    const maliciousSvg = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`;
    const bytes = new TextEncoder().encode(maliciousSvg);

    const markup = renderToStaticMarkup(
      createElement(ArtifactBodyContent, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: svgArtifact,
        bytes,
        mimeType: svgArtifact.mimeType,
        blobUrl: "blob:http://127.0.0.1:4174/test-svg-id",
      }),
    );

    expect(markup).toContain("<img");
    expect(markup).toContain('src="blob:http://127.0.0.1:4174/test-svg-id"');
    expect(markup).not.toContain("<svg");
    expect(markup).not.toContain("<iframe");
    expect(markup).not.toContain("<script");
  });
});

describe("Draft Cards and channel hand-off builders", () => {
  test("builds sanitized prefilled mailto: and sms: links", () => {
    const mailto = buildMailtoHref(
      {
        channel: "email",
        to: "pat@example.com\r\nBcc:evil@example.com?subject=hijack",
        subject: "Sync today",
      },
      "Hi Pat,\nSee you at 15:30.",
    );
    expect(mailto).toBe(
      "mailto:pat@example.comBcc%3Aevil@example.comsubject%3Dhijack?subject=Sync%20today&body=Hi%20Pat%2C%0ASee%20you%20at%2015%3A30.",
    );
    expect(mailto).not.toContain("\r");
    expect(mailto).not.toContain("\n");

    const sms = buildSmsHref({ channel: "sms", to: "+15550100\n" }, "On my way");
    expect(sms).toBe("sms:+15550100?body=On%20my%20way");
  });

  test("renders DraftCard with channel hand-off, 1-tap copy, and inline edit controls", () => {
    const emailDraft: ArtifactRef = {
      artifactId: "art_email",
      title: "Email Pat",
      kind: "draft",
      mimeType: "text/plain; charset=utf-8",
      byteSize: 12,
      inlinePreview: "Hello Pat...",
      draft: { channel: "email", to: "pat@example.com", subject: "Hello" },
    };
    const emailHtml = renderToStaticMarkup(
      createElement(DraftCard, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: emailDraft,
      }),
    );
    expect(emailHtml).toContain('data-draft-handoff="mailto"');
    expect(emailHtml).toContain(
      'href="mailto:pat@example.com?subject=Hello&amp;body=Hello%20Pat..."',
    );
    expect(emailHtml).toContain('data-draft-copy="art_email"');
    expect(emailHtml).toContain('data-draft-edit="art_email"');

    const otherDraft: ArtifactRef = {
      artifactId: "art_other",
      title: "PR Reply",
      kind: "draft",
      mimeType: "text/plain; charset=utf-8",
      byteSize: 4,
      inlinePreview: "LGTM",
      draft: { channel: "other" },
    };
    const otherHtml = renderToStaticMarkup(
      createElement(DraftCard, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: otherDraft,
      }),
    );
    expect(otherHtml).toContain('data-draft-handoff="share"');
    expect(otherHtml).toContain("Share");
  });

  test("renders DraftCard Reset control when edited, Ask agent to revise handoff, and builds revise prompts", () => {
    const emailDraft: ArtifactRef = {
      artifactId: "art_email_edit",
      title: "Email Pat",
      kind: "draft",
      mimeType: "text/plain; charset=utf-8",
      byteSize: 12,
      inlinePreview: "Hello Pat...",
      draft: { channel: "email", to: "pat@example.com", subject: "Hello" },
    };

    expect(buildDraftRevisePrompt(emailDraft)).toBe(
      'Revise the "Email Pat" draft (email to pat@example.com): ',
    );
    expect(
      buildDraftRevisePrompt({
        ...emailDraft,
        title: "Copy draft",
        draft: undefined,
      }),
    ).toBe("Revise this draft: ");
    expect(
      buildDraftRevisePrompt({
        ...emailDraft,
        title: "Email draft",
        draft: { channel: "email", to: "pat@example.com" },
      }),
    ).toBe('Revise the "Email draft" (email to pat@example.com): ');

    // Rich Markdown/Mermaid drafts render via MarkdownContent in Preview mode; plain email/SMS preserve plain text.
    expect(shouldRenderDraftAsMarkdown("```mermaid\nflowchart TD\nA-->B\n```", "text/plain")).toBe(
      true,
    );
    expect(shouldRenderDraftAsMarkdown("Hi Pat,\n\nThanks,\nBrett", "text/plain", "email")).toBe(
      false,
    );
    const mermaidBody = "```mermaid\nflowchart TD\n  A --> B\n```";
    const mermaidDraft: ArtifactRef = {
      artifactId: "art_mermaid_draft",
      title: "Architecture flow",
      kind: "draft",
      mimeType: "text/plain; charset=utf-8",
      byteSize: mermaidBody.length,
      inlinePreview: mermaidBody,
    };
    const mermaidHtml = renderToStaticMarkup(
      createElement(DraftCard, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: mermaidDraft,
      }),
    );
    expect(mermaidHtml).toContain('data-draft-preview="markdown"');
    expect(mermaidHtml).toContain('data-mermaid-block="true"');

    // Without edits, Reset is hidden; Ask agent to revise renders when onRevise is supplied.
    const cleanHtml = renderToStaticMarkup(
      createElement(DraftCard, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: emailDraft,
        onRevise: () => {},
      }),
    );
    expect(cleanHtml).not.toContain('data-draft-reset="art_email_edit"');
    expect(cleanHtml).toContain('data-draft-revise="art_email_edit"');

    // Hydrated/edited draft renders edited text and Reset button.
    hydrateDraftEdits("b1", { art_email_edit: "Updated body text" });
    expect(getDraftEdit("b1", "art_email_edit")).toBe("Updated body text");
    const editedHtml = renderToStaticMarkup(
      createElement(DraftCard, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: emailDraft,
        onRevise: () => {},
      }),
    );
    expect(editedHtml).toContain("Updated body text");
    expect(editedHtml).toContain('data-draft-reset="art_email_edit"');

    setDraftEdit("b1", "art_email_edit", "Second edit");
    expect(getDraftEdit("b1", "art_email_edit")).toBe("Second edit");
    deleteDraftEdit("b1", "art_email_edit");
    expect(getDraftEdit("b1", "art_email_edit")).toBeUndefined();
  });
});

describe("artifact helpers and timeline metadata indexing", () => {
  test("formats byte sizes, detects truncated inline previews, parses diffs, and pretty-prints JSON", () => {
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(4096)).toBe("4.0 KB");
    expect(formatByteSize(2 * 1024 * 1024)).toBe("2.0 MB");

    expect(
      isInlinePreviewComplete({
        artifactId: "a",
        title: "Large",
        kind: "draft",
        mimeType: "text/plain",
        byteSize: 10_000,
        inlinePreview: "short",
      }),
    ).toBe(false);

    const diff = parseDiffLines("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n ctx");
    expect(diff.map((d) => d.kind)).toEqual(["file", "file", "hunk", "remove", "add", "context"]);

    expect(formatJsonArtifact('{"a":1}').valid).toBe(true);
    expect(formatJsonArtifact('{"a":1}').formatted).toBe('{\n  "a": 1\n}');
    expect(formatJsonArtifact("{broken").valid).toBe(false);
  });

  test("buildSettledTimeline attaches artifact metadata even if artifact.created appears after message.created", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-12-14T15:00:00.000Z",
          message_id: "m1",
          role: "assistant",
          origin: "user",
          parts: [
            { type: "text", text: "See draft." },
            { type: "artifact", artifact_id: "art_late" },
          ],
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 2,
          ts: "2026-12-14T15:00:01.000Z",
          artifact_id: "art_late",
          kind: "draft",
          title: "Late Draft",
          mime_type: "text/plain",
          byte_size: 5,
          inline_preview: "Hello",
          draft: { channel: "sms", to: "+15550100" },
        },
      },
    ];

    const timeline = buildSettledTimeline(events);
    const msg = timeline.rows[0];
    expect(msg?.kind).toBe("message");
    if (msg?.kind === "message") {
      expect(msg.artifactRefs).toHaveLength(1);
      expect(msg.artifactRefs[0]?.kind).toBe("draft");
      expect(msg.artifactRefs[0]?.draft?.channel).toBe("sms");
      expect(msg.artifactRefs[0]?.inlinePreview).toBe("Hello");
    }
    expect(timeline.artifacts.art_late?.title).toBe("Late Draft");
  });

  test("buildSettledTimeline resolves artifact metadata when message.created precedes artifact.created in an incremental tail batch", () => {
    const initial: DurableEventEnvelope[] = [
      {
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-12-14T15:00:00.000Z",
          message_id: "m0",
          role: "user",
          origin: "user",
          parts: [{ type: "text", text: "status" }],
        },
      },
      {
        event: "message.created",
        data: {
          seq: 2,
          ts: "2026-12-14T15:00:01.000Z",
          message_id: "m1",
          role: "assistant",
          origin: "user",
          parts: [{ type: "text", text: "ok" }],
        },
      },
    ];
    // Prime the incremental timeline cache with the initial prefix.
    buildSettledTimeline(initial);

    const cardJson = JSON.stringify({
      version: 1,
      title: "Herdr agent done",
      blocks: [{ type: "callout", text: "Finished." }],
    });
    const appended: DurableEventEnvelope[] = [
      ...initial,
      {
        event: "message.created",
        data: {
          seq: 3,
          ts: "2026-12-14T15:00:02.000Z",
          message_id: "m2",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "artifact", artifact_id: "art_card_tail" }],
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 4,
          ts: "2026-12-14T15:00:03.000Z",
          artifact_id: "art_card_tail",
          kind: "card",
          title: "Herdr agent done",
          mime_type: CARD_ARTIFACT_MIME_TYPE,
          byte_size: cardJson.length,
          inline_preview: cardJson,
        },
      },
    ];

    const timeline = buildSettledTimeline(appended);
    const proactive = timeline.rows.find((r) => r.kind === "message" && r.messageId === "m2");
    expect(proactive?.kind).toBe("message");
    if (proactive?.kind === "message") {
      expect(proactive.artifactRefs).toHaveLength(1);
      expect(proactive.artifactRefs[0]?.kind).toBe("card");
      expect(proactive.artifactRefs[0]?.title).toBe("Herdr agent done");
      expect(proactive.artifactRefs[0]?.inlinePreview).toBe(cardJson);
    }
  });
});

describe("InlineArtifactPreview safety", () => {
  const render = (artifact: ArtifactRef) =>
    renderToStaticMarkup(
      createElement(InlineArtifactPreview, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact,
        onOpen: () => {},
      }),
    );
  const base = { artifactId: "art_x", title: "Sample", mimeType: "text/plain", byteSize: 40 };

  test("svg never renders inline <svg>/<iframe> and stays a placeholder until fetched", () => {
    const html = render({ ...base, kind: "svg", mimeType: "image/svg+xml" });
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("<iframe");
    expect(html).toContain("data-inline-artifact-loading");
  });

  test("html stays a tap-to-open chip even with an inline preview", () => {
    const html = render({ ...base, kind: "html", inlinePreview: "<script>alert(1)</script>" });
    expect(html).toContain('data-artifact-ref="art_x"');
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("data-inline-artifact-preview");
  });

  test("diff/json/markdown cards render the inline preview without injecting markup", () => {
    const diff = render({
      ...base,
      kind: "diff",
      inlinePreview: "@@ -1 +1 @@\n-old\n+<script>x</script>",
    });
    expect(diff).toContain('data-inline-artifact-preview="art_x"');
    expect(diff).toContain('data-diff-line="add"');
    expect(diff).not.toContain("<script");

    const json = render({ ...base, kind: "json", inlinePreview: '{"a":1}' });
    expect(json).toContain("&quot;a&quot;: 1");

    const md = render({
      ...base,
      kind: "markdown",
      inlinePreview:
        '<img src="https://evil.example.test/x.png"> ![t](https://evil.example.test/b.png)',
    });
    expect(md).not.toContain('src="https://evil.example.test');
  });

  test("falls back to a chip when no inline preview is available", () => {
    const html = render({ ...base, kind: "diff" });
    expect(html).toContain('data-artifact-ref="art_x"');
    expect(html).not.toContain("data-inline-artifact-preview");
  });
});

describe("ArtifactViewer rich renderers (JSON tree, CSV/TSV table, enhanced diff, lightbox math)", () => {
  test("JSON tree helpers compute paths, counts, values, and render collapsible tree with copy controls", () => {
    expect(formatJsonPath([])).toBe("$");
    expect(formatJsonPath(["users", 0, "first-name"])).toBe('$.users[0]["first-name"]');
    expect(serializeJsonNodeValue("hello")).toBe("hello");
    expect(serializeJsonNodeValue({ a: 1 })).toBe('{\n  "a": 1\n}');

    const parsed = parseJsonForTree('{"users":[{"name":"Ada"},{"name":"Grace"}],"active":true}');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(countJsonNodes(parsed.value)).toEqual({ direct: 2, total: 7 });
    }

    const markup = renderToStaticMarkup(
      createElement(JsonArtifactView, {
        text: '{"users":[{"name":"Ada"}],"count":1}',
      }),
    );
    expect(markup).toContain('data-testid="json-mode-tree"');
    expect(markup).toContain('data-testid="json-mode-raw"');
    expect(markup).toContain('data-json-count="$"');
    expect(markup).toContain("2 keys");
    expect(markup).toContain('data-json-copy-path="$.users"');
    expect(markup).toContain('data-json-copy-value="$.users"');
  });

  test("CSV/TSV parser handles RFC 4180 quotes, sorts numerically, and ArtifactBodyContent renders text/csv as a table", () => {
    expect(detectDelimitedFormat("text/csv; charset=utf-8", "report.txt")).toBe("csv");
    expect(detectDelimitedFormat("text/tab-separated-values", "data")).toBe("tsv");
    expect(detectDelimitedFormat("text/plain", "metrics.csv")).toBe("csv");
    expect(detectDelimitedFormat("text/plain", "notes.txt")).toBeNull();

    const csv =
      'Name,Score,Notes\r\n"Ada, L.",100,"Line 1\nLine ""2"""\r\nGrace,25,Fast\r\nBob,9,\r\n';
    const parsed = parseDelimitedText(csv, "csv");
    expect(parsed.headers).toEqual(["Name", "Score", "Notes"]);
    expect(parsed.rows).toEqual([
      ["Ada, L.", "100", 'Line 1\nLine "2"'],
      ["Grace", "25", "Fast"],
      ["Bob", "9", ""],
    ]);

    const asc = sortTableRows(parsed.rows, 1, "asc");
    expect(asc.map((r) => r[0])).toEqual(["Bob", "Grace", "Ada, L."]);
    const desc = sortTableRows(parsed.rows, 1, "desc");
    expect(desc.map((r) => r[0])).toEqual(["Ada, L.", "Grace", "Bob"]);

    const tsv = parseDelimitedText("ColA\tColB\n1\talpha\n2\tbeta", "tsv");
    expect(tsv.headers).toEqual(["ColA", "ColB"]);
    expect(tsv.rows).toEqual([
      ["1", "alpha"],
      ["2", "beta"],
    ]);

    const csvArtifact: ArtifactRef = {
      artifactId: "art_csv",
      title: "scores.csv",
      kind: "text",
      mimeType: "text/csv",
      byteSize: csv.length,
    };
    const markup = renderToStaticMarkup(
      createElement(ArtifactBodyContent, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: csvArtifact,
        bytes: new TextEncoder().encode(csv),
        mimeType: "text/csv",
        blobUrl: null,
      }),
    );
    expect(markup).toContain('data-artifact-csv-table="true"');
    expect(markup).toContain('data-csv-sort-col="1"');
    expect(markup).toContain("Ada, L.");
  });

  test("enhanced diff parser tracks line numbers, intra-line word highlights, and multi-file navigation", () => {
    const multiFileDiff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +10,3 @@",
      " const x = 1;",
      "-const label = 'oldValue';",
      "+const label = 'newValue';",
      " export { x, label };",
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -1,2 +1,3 @@",
      " export const ok = true;",
      "+export const added = 2;",
    ].join("\n");

    const parsed = parseEnhancedDiff(multiFileDiff);
    expect(parsed.files).toHaveLength(2);
    expect(parsed.files[0]).toMatchObject({ path: "src/a.ts", additions: 1, deletions: 1 });
    expect(parsed.files[1]).toMatchObject({ path: "src/b.ts", additions: 1, deletions: 0 });

    const removed = parsed.lines.find((l) => l.kind === "remove");
    const added = parsed.lines.find((l) => l.kind === "add");
    expect(removed?.oldLine).toBe(11);
    expect(removed?.newLine).toBeNull();
    expect(added?.oldLine).toBeNull();
    expect(added?.newLine).toBe(11);
    expect(removed?.segments?.some((s) => s.changed && s.text.includes("oldValue"))).toBe(true);
    expect(added?.segments?.some((s) => s.changed && s.text.includes("newValue"))).toBe(true);

    const markup = renderToStaticMarkup(createElement(DiffView, { text: multiFileDiff }));
    expect(markup).toContain('data-testid="diff-file-nav"');
    expect(markup).toContain('data-diff-file-jump="0"');
    expect(markup).toContain('data-diff-file-jump="1"');
    expect(markup).toContain('data-diff-old-line="11"');
    expect(markup).toContain('data-diff-new-line="11"');
    expect(markup).toContain('data-diff-word-change="true"');
    expect(markup).toContain('data-testid="diff-viewed-summary"');
    expect(markup).toContain("0/2 viewed");
    expect(markup).toContain('data-testid="diff-layout-toggle"');
    expect(markup).toContain('data-testid="diff-file-viewed-0"');
    expect(markup).toContain('data-testid="diff-file-viewed-1"');

    // Split rows pair contiguous remove/add runs and keep context/meta rows aligned.
    const sections = groupDiffLinesByFile(parsed);
    expect(sections).toHaveLength(2);
    const splitRows = buildSplitDiffRows(sections[0]?.lines ?? []);
    const pairedChange = splitRows.find(
      (r) => r.kind === "pair" && r.left?.kind === "remove" && r.right?.kind === "add",
    );
    expect(pairedChange).toBeDefined();
    expect(resolveDiffLayout("auto", 800)).toBe("split");
    expect(resolveDiffLayout("auto", 500)).toBe("unified");
    expect(resolveDiffLayout("unified", 1000)).toBe("unified");
    expect(resolveDiffLayout("split", 400)).toBe("split");

    // Viewed state persists locally by diff hash.
    const store = new Map<string, string>();
    const restoreStorage = stubProperty(globalThis, "localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    try {
      const hash = computeDiffHash(multiFileDiff, "art_diff_1");
      expect(computeDiffHash(multiFileDiff, "art_diff_1")).toBe(hash);
      expect(computeDiffHash(`${multiFileDiff}\n+extra`, "art_diff_1")).not.toBe(hash);
      expect(loadViewedDiffFiles(hash).size).toBe(0);
      saveViewedDiffFiles(hash, new Set(["0:src/a.ts"]));
      expect(Array.from(loadViewedDiffFiles(hash))).toEqual(["0:src/a.ts"]);
      saveViewedDiffFiles(hash, new Set());
      expect(loadViewedDiffFiles(hash).size).toBe(0);
    } finally {
      restoreStorage();
    }
  });

  test("lightbox pinch-zoom and pan math clamps scale and offsets cleanly", () => {
    const zoomed = computePinchTransform({
      initialTransform: { scale: 1, tx: 0, ty: 0 },
      initialPoints: [
        { x: 150, y: 200 },
        { x: 250, y: 200 },
      ],
      currentPoints: [
        { x: 100, y: 200 },
        { x: 300, y: 200 },
      ],
      stageCenter: { x: 200, y: 200 },
      stageWidth: 400,
      stageHeight: 400,
    });
    expect(zoomed.scale).toBeCloseTo(2, 3);
    expect(zoomed.tx).toBeCloseTo(0, 3);
    expect(zoomed.ty).toBeCloseTo(0, 3);

    // Extreme pinch clamps to MAX_LIGHTBOX_SCALE (4)
    const overZoomed = computePinchTransform({
      initialTransform: { scale: 2, tx: 0, ty: 0 },
      initialPoints: [
        { x: 190, y: 200 },
        { x: 210, y: 200 },
      ],
      currentPoints: [
        { x: 0, y: 200 },
        { x: 400, y: 200 },
      ],
      stageCenter: { x: 200, y: 200 },
      stageWidth: 400,
      stageHeight: 400,
    });
    expect(overZoomed.scale).toBe(4);

    // Pan clamping bounds offsets to stage bounds and resets to (0, 0) at scale 1
    expect(clampLightboxPan(999, -999, 2, 400, 300)).toEqual({ tx: 200, ty: -150 });
    expect(clampLightboxPan(50, 50, 1, 400, 300)).toEqual({ tx: 0, ty: 0 });
  });

  test("buildSessionArtifactIndex indexes artifacts and drafts newest-first with row keys and filters", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "artifact.created",
        data: {
          seq: 1,
          ts: "2026-12-16T01:00:00.000Z",
          artifact_id: "art_diff",
          kind: "diff",
          title: "fix.diff",
          mime_type: "text/x-diff",
          byte_size: 120,
        },
      },
      {
        event: "message.created",
        data: {
          seq: 2,
          ts: "2026-12-16T01:00:01.000Z",
          message_id: "m1",
          role: "assistant",
          origin: "user",
          parts: [
            { type: "text", text: "Patch ready" },
            { type: "artifact", artifact_id: "art_diff" },
          ],
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 3,
          ts: "2026-12-16T01:01:00.000Z",
          artifact_id: "art_draft",
          kind: "draft",
          title: "Reply to Alex",
          mime_type: "text/plain",
          byte_size: 40,
          draft: { channel: "email", to: "alex@example.com" },
        },
      },
      {
        event: "message.created",
        data: {
          seq: 4,
          ts: "2026-12-16T01:01:01.000Z",
          message_id: "m2",
          role: "assistant",
          origin: "user",
          parts: [{ type: "artifact", artifact_id: "art_draft" }],
        },
      },
    ];

    const timeline = buildSettledTimeline(events);
    const index = buildSessionArtifactIndex(timeline.rows, timeline.artifacts);
    expect(index.map((e) => e.artifact.artifactId)).toEqual(["art_draft", "art_diff"]);
    expect(index[0]?.rowKey).toBe("msg:m2:4");
    expect(index[1]?.rowKey).toBe("msg:m1:2");

    expect(filterSessionArtifacts(index, "alex").map((e) => e.artifact.artifactId)).toEqual([
      "art_draft",
    ]);
    expect(filterSessionArtifacts(index, "diff").map((e) => e.artifact.artifactId)).toEqual([
      "art_diff",
    ]);
  });

  test("excludes raw tool-output overflow artifacts from default index while keeping them openable in ActivityLine", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "tool.started",
        data: {
          seq: 1,
          ts: "2026-12-16T02:00:00.000Z",
          run_id: "r1",
          tool_call_id: "tc1",
          name: "web_search",
          display: "Search docs",
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 2,
          ts: "2026-12-16T02:00:01.000Z",
          artifact_id: "art_tool_dump",
          kind: "json",
          title: "web_search output",
          mime_type: "application/json",
          byte_size: 4096,
        },
      },
      {
        event: "tool.completed",
        data: {
          seq: 3,
          ts: "2026-12-16T02:00:02.000Z",
          run_id: "r1",
          tool_call_id: "tc1",
          status: "ok",
          summary: "5 results",
          artifact_id: "art_tool_dump",
        },
      },
      {
        event: "artifact.created",
        data: {
          seq: 4,
          ts: "2026-12-16T02:00:03.000Z",
          artifact_id: "art_shared",
          kind: "markdown",
          title: "Summary.md",
          mime_type: "text/markdown",
          byte_size: 300,
        },
      },
      {
        event: "tool.started",
        data: {
          seq: 5,
          ts: "2026-12-16T02:00:04.000Z",
          run_id: "r1",
          tool_call_id: "tc2",
          name: "write_report",
          display: "Write summary",
        },
      },
      {
        event: "tool.completed",
        data: {
          seq: 6,
          ts: "2026-12-16T02:00:05.000Z",
          run_id: "r1",
          tool_call_id: "tc2",
          status: "ok",
          artifact_id: "art_shared",
        },
      },
      {
        event: "message.created",
        data: {
          seq: 7,
          ts: "2026-12-16T02:00:06.000Z",
          message_id: "m1",
          role: "assistant",
          origin: "user",
          parts: [
            { type: "text", text: "Here is the summary." },
            { type: "artifact", artifact_id: "art_shared" },
          ],
        },
      },
    ];

    const timeline = buildSettledTimeline(events);
    const index = buildSessionArtifactIndex(timeline.rows, timeline.artifacts);

    // Tool-only overflow dump is excluded; artifact attached to a message stays indexed.
    expect(index.map((e) => e.artifact.artifactId)).toEqual(["art_shared"]);
    expect(index[0]?.rowKey).toBe("msg:m1:7");

    // The tool-output artifact remains in timeline.artifacts and openable from ActivityLine.
    expect(timeline.artifacts.art_tool_dump?.title).toBe("web_search output");
    const activityRow = timeline.rows.find((row) => row.kind === "activity");
    expect(activityRow?.kind).toBe("activity");
    if (activityRow?.kind === "activity") {
      const singleStepRow = { ...activityRow, steps: activityRow.steps.slice(0, 1) };
      const html = renderToStaticMarkup(
        createElement(ActivityLine, {
          row: singleStepRow,
          defaultExpanded: true,
          artifacts: timeline.artifacts,
          onOpenArtifact: () => {},
        }),
      );
      expect(html).toContain("Open web_search output");
    }
  });

  test("buildSessionLinkIndex extracts safe http/https links, strips www. for displayHost, deduplicates newest-first, and filters", () => {
    const events: DurableEventEnvelope[] = [
      {
        event: "message.created",
        data: {
          seq: 1,
          ts: "2026-12-16T03:00:00.000Z",
          message_id: "m1",
          role: "assistant",
          origin: "user",
          parts: [
            {
              type: "text",
              text: [
                "Read [Old Docs](https://www.example.com/docs) and [Mail](mailto:hi@example.com).",
                "Ignore [XSS](javascript:alert(1)) and `https://ignored-inline.example.com`.",
                "```",
                "https://ignored-codeblock.example.com",
                "```",
              ].join("\n\n"),
            },
          ],
        },
      },
      {
        event: "message.created",
        data: {
          seq: 2,
          ts: "2026-12-16T03:01:00.000Z",
          message_id: "m2",
          role: "user",
          origin: "user",
          parts: [
            {
              type: "text",
              text: "Check http://status.example.test/incident and **[Updated Docs](https://www.example.com/docs)**",
            },
          ],
        },
      },
    ];

    const timeline = buildSettledTimeline(events);
    const links = buildSessionLinkIndex(timeline.rows);

    expect(links).toEqual([
      {
        href: "https://www.example.com/docs",
        host: "www.example.com",
        displayHost: "example.com",
        label: "Updated Docs",
        rowKey: "msg:m2:2",
        seq: 2,
        timestamp: "2026-12-16T03:01:00.000Z",
      },
      {
        href: "http://status.example.test/incident",
        host: "status.example.test",
        displayHost: "status.example.test",
        label: "http://status.example.test/incident",
        rowKey: "msg:m2:2",
        seq: 2,
        timestamp: "2026-12-16T03:01:00.000Z",
      },
    ]);

    expect(filterSessionLinks(links, "updated").map((l) => l.href)).toEqual([
      "https://www.example.com/docs",
    ]);
    expect(filterSessionLinks(links, "status.example").map((l) => l.href)).toEqual([
      "http://status.example.test/incident",
    ]);
    expect(filterSessionLinks(links, "/docs").map((l) => l.href)).toEqual([
      "https://www.example.com/docs",
    ]);
  });

  test("ArtifactIndexSheet renders segmented tabs when both exist, and safe external Link rows with Jump", () => {
    const sampleArtifact: ArtifactRef = {
      artifactId: "art_1",
      title: "Report.md",
      kind: "markdown",
      mimeType: "text/markdown",
      byteSize: 256,
    };
    const artifactEntries = [{ artifact: sampleArtifact, rowKey: "msg:m1:1", seq: 1 }];
    const linkEntries = [
      {
        href: "https://www.example.com/guide",
        host: "www.example.com",
        displayHost: "example.com",
        label: "User Guide",
        rowKey: "msg:m2:2",
        seq: 2,
      },
    ];

    // Both present: renders segmented tabs defaulting to Artifacts.
    const bothHtml = renderToStaticMarkup(
      createElement(ArtifactIndexSheet, {
        open: true,
        entries: artifactEntries,
        links: linkEntries,
        onOpenArtifact: () => {},
        onJumpToRow: () => {},
        onClose: () => {},
      }),
    );
    expect(bothHtml).toContain('role="tablist"');
    expect(bothHtml).toContain('data-testid="artifact-index-tab-artifacts"');
    expect(bothHtml).toContain('data-testid="artifact-index-tab-links"');
    expect(bothHtml).toContain('data-active-tab="artifacts"');
    expect(bothHtml).toContain('data-sheet-detent="default"');
    expect(bothHtml).toContain('data-testid="artifact-index-handle"');
    expect(bothHtml).toContain("detent-sheet-panel");
    expect(bothHtml).toContain("Report.md");
    expect(bothHtml).toContain('data-testid="artifact-index-filter"');
    expect(bothHtml).toContain("text-base");

    // Links only (or Links tab active): renders safe external link + stripped displayHost pill + Jump.
    const linksOnlyHtml = renderToStaticMarkup(
      createElement(ArtifactIndexSheet, {
        open: true,
        entries: [],
        links: linkEntries,
        onOpenArtifact: () => {},
        onJumpToRow: () => {},
        onClose: () => {},
      }),
    );
    expect(linksOnlyHtml).not.toContain('role="tablist"');
    expect(linksOnlyHtml).toContain('data-active-tab="links"');
    expect(linksOnlyHtml).toContain('data-testid="artifact-index-link-row"');
    expect(linksOnlyHtml).toContain('href="https://www.example.com/guide"');
    expect(linksOnlyHtml).toContain('target="_blank"');
    expect(linksOnlyHtml).toContain('rel="noopener noreferrer nofollow"');
    expect(linksOnlyHtml).toContain('data-testid="artifact-index-link-host"');
    expect(linksOnlyHtml).toContain(">example.com<");
    expect(linksOnlyHtml).toContain('data-testid="artifact-index-jump"');
    expect(linksOnlyHtml).toContain('aria-label="Jump to User Guide in thread"');

    // Recency splitting and grouping: links >30 days old fold behind "Show N older", artifacts group only when spanning buckets.
    const nowMs = new Date(2026, 11, 17, 15, 0, 0).getTime();
    const recentTs = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
    const oldTs = new Date(nowMs - 45 * 24 * 60 * 60 * 1000).toISOString();
    const baseLink = linkEntries[0];
    if (!baseLink) throw new Error("Expected base link");
    const mixedLinks = [
      {
        ...baseLink,
        href: "https://example.com/recent",
        label: "Recent",
        timestamp: recentTs,
      },
      {
        ...baseLink,
        href: "https://example.com/old",
        label: "Old",
        timestamp: oldTs,
        seq: 1,
      },
    ];
    const split = splitLinksByRecency(mixedLinks, nowMs);
    expect(split.recent.map((l) => l.href)).toEqual(["https://example.com/recent"]);
    expect(split.olderCount).toBe(1);

    const mixedLinksHtml = renderToStaticMarkup(
      createElement(ArtifactIndexSheet, {
        open: true,
        entries: [],
        links: mixedLinks,
        onOpenArtifact: () => {},
        onJumpToRow: () => {},
        onClose: () => {},
      }),
    );
    expect(mixedLinksHtml).toContain("https://example.com/recent");
    expect(mixedLinksHtml).not.toContain("https://example.com/old");
    expect(mixedLinksHtml).toContain('data-testid="artifact-index-show-older-links"');
    expect(mixedLinksHtml).toContain("Show 1 older");

    const groupNowMs = new Date(2026, 11, 18, 12, 0, 0).getTime();
    const grouped = groupEntriesByRecency(
      [
        {
          artifact: sampleArtifact,
          rowKey: "msg:m3:3",
          seq: 3,
          timestamp: new Date(groupNowMs - 2 * 60 * 60 * 1000).toISOString(),
        },
        {
          artifact: { ...sampleArtifact, artifactId: "art_2" },
          rowKey: "msg:m2:2",
          seq: 2,
          timestamp: new Date(groupNowMs - 4 * 24 * 60 * 60 * 1000).toISOString(),
        },
        {
          artifact: { ...sampleArtifact, artifactId: "art_3" },
          rowKey: "msg:m1:1",
          seq: 1,
          timestamp: new Date(groupNowMs - 45 * 24 * 60 * 60 * 1000).toISOString(),
        },
      ],
      groupNowMs,
    );
    expect(grouped.map((g) => g.label)).toEqual(["Today", "Last 7 days", "Older"]);
  });

  test("coalesces repeated artifacts and card links, canonicalizes URLs, and demotes ephemeral entries", () => {
    expect(canonicalizeLinkHref("https://www.Example.com/docs/?utm_source=x&b=2&a=1#section")).toBe(
      "https://example.com/docs?a=1&b=2",
    );
    expect(isEphemeralLinkHost("localhost:3000")).toBe(true);
    expect(isEphemeralLinkHost("127.0.0.1:4174")).toBe(true);
    expect(isEphemeralLinkHost("[::1]:8080")).toBe(true);
    expect(isEphemeralLinkHost("dev.local")).toBe(true);
    expect(isEphemeralLinkHost("example.com")).toBe(false);

    const makeCardJson = (title: string, url: string) =>
      JSON.stringify({
        version: 1,
        title,
        blocks: [{ type: "actions", items: [{ action: "open_url", label: "Open", url }] }],
      });

    const card1Json = makeCardJson("Ready for review", "https://review.example.test/runs/1");
    const card2Json = makeCardJson("Ready for review", "https://review.example.test/runs/2");
    const doneCardJson = makeCardJson("Old alert", "https://alerts.example.test/a/1");

    const rows: TimelineRow[] = [
      {
        kind: "message",
        key: "msg:c1:1",
        messageId: "c1",
        role: "assistant",
        origin: "proactive",
        text: "",
        live: false,
        resolution: { state: "done" },
        artifactRefs: [
          {
            artifactId: "art_c1",
            kind: "card",
            title: "Ready for review",
            mimeType: CARD_ARTIFACT_MIME_TYPE,
            byteSize: 1800,
            inlinePreview: card1Json,
          },
        ],
        startSeq: 1,
        endSeq: 1,
        timestamp: "2026-12-24T10:00:00.000Z",
      },
      {
        kind: "message",
        key: "msg:c2:2",
        messageId: "c2",
        role: "assistant",
        origin: "proactive",
        text: "",
        live: false,
        artifactRefs: [
          {
            artifactId: "art_c2",
            kind: "card",
            title: "Ready for review",
            mimeType: CARD_ARTIFACT_MIME_TYPE,
            byteSize: 2100,
            inlinePreview: card2Json,
          },
        ],
        startSeq: 2,
        endSeq: 2,
        timestamp: "2026-12-24T10:05:00.000Z",
      },
      {
        kind: "message",
        key: "msg:c3:3",
        messageId: "c3",
        role: "assistant",
        origin: "proactive",
        text: "",
        live: false,
        resolution: { state: "done" },
        artifactRefs: [
          {
            artifactId: "art_done",
            kind: "card",
            title: "Old alert",
            mimeType: CARD_ARTIFACT_MIME_TYPE,
            byteSize: 900,
            inlinePreview: doneCardJson,
          },
        ],
        startSeq: 3,
        endSeq: 3,
        timestamp: "2026-12-24T10:06:00.000Z",
      },
      {
        kind: "message",
        key: "msg:m4:4",
        messageId: "m4",
        role: "assistant",
        origin: "user",
        text: "See [Docs](https://www.example.com/guide/?utm_source=ref#top) and http://localhost:4174/preview",
        live: false,
        artifactRefs: [],
        startSeq: 4,
        endSeq: 4,
        timestamp: "2026-12-24T10:07:00.000Z",
      },
      {
        kind: "message",
        key: "msg:m5:5",
        messageId: "m5",
        role: "assistant",
        origin: "user",
        text: "Latest [Guide](https://example.com/guide)",
        live: false,
        artifactRefs: [],
        startSeq: 5,
        endSeq: 5,
        timestamp: "2026-12-24T10:08:00.000Z",
      },
    ];

    const artifactIndex = buildSessionArtifactIndex(rows, {});
    expect(artifactIndex.map((e) => e.artifact.artifactId)).toEqual(["art_done", "art_c2"]);
    expect(artifactIndex[0]?.ephemeral).toBe(true);
    expect(artifactIndex[1]?.ephemeral).toBeUndefined();
    expect(artifactIndex[1]?.olderEntries?.map((e) => e.artifact.artifactId)).toEqual(["art_c1"]);
    expect(splitEntriesByEphemeral(artifactIndex).ephemeralCount).toBe(1);

    const linkIndex = buildSessionLinkIndex(rows);
    expect(linkIndex.map((l) => l.href)).toEqual([
      "https://example.com/guide",
      "http://localhost:4174/preview",
      "https://alerts.example.test/a/1",
      "https://review.example.test/runs/2",
    ]);
    expect(linkIndex[0]?.ephemeral).toBeUndefined();
    expect(linkIndex[1]?.ephemeral).toBe(true);
    expect(linkIndex[2]?.ephemeral).toBe(true);
    expect(linkIndex[3]?.ephemeral).toBeUndefined();
    expect(linkIndex[3]?.olderEntries?.map((l) => l.href)).toEqual([
      "https://review.example.test/runs/1",
    ]);
    // Search finds older coalesced links as well.
    expect(filterSessionLinks(linkIndex, "runs/1").map((l) => l.href)).toEqual([
      "https://review.example.test/runs/1",
    ]);

    const artifactsHtml = renderToStaticMarkup(
      createElement(ArtifactIndexSheet, {
        open: true,
        entries: artifactIndex,
        links: linkIndex,
        onOpenArtifact: () => {},
        onJumpToRow: () => {},
        onClose: () => {},
      }),
    );
    expect(artifactsHtml).toContain("×2");
    expect(artifactsHtml).toContain('data-testid="artifact-index-coalesced-toggle"');
    expect(artifactsHtml).toContain('data-testid="artifact-index-show-ephemeral-artifacts"');
    expect(artifactsHtml).toContain("Show 1 ephemeral");
    expect(artifactsHtml).not.toContain("Old alert");

    const linksHtml = renderToStaticMarkup(
      createElement(ArtifactIndexSheet, {
        open: true,
        entries: [],
        links: linkIndex,
        onOpenArtifact: () => {},
        onJumpToRow: () => {},
        onClose: () => {},
      }),
    );
    expect(linksHtml).toContain("×2");
    expect(linksHtml).toContain('data-testid="artifact-index-show-ephemeral-links"');
    expect(linksHtml).toContain("Show 2 ephemeral");
    expect(linksHtml).not.toContain("http://localhost:4174/preview");
    expect(linksHtml).not.toContain("https://alerts.example.test/a/1");
  });

  test("binary and non-text MIME types render a safe metadata + Download card instead of UTF-8 text", () => {
    expect(isBinaryArtifactMimeType("application/pdf")).toBe(true);
    expect(isBinaryArtifactMimeType("application/octet-stream")).toBe(true);
    expect(isBinaryArtifactMimeType("application/zip")).toBe(true);
    expect(isBinaryArtifactMimeType("audio/mpeg")).toBe(true);
    expect(isBinaryArtifactMimeType("video/mp4")).toBe(true);
    expect(isBinaryArtifactMimeType("text/plain; charset=utf-8")).toBe(false);
    expect(isBinaryArtifactMimeType("text/csv")).toBe(false);
    expect(isBinaryArtifactMimeType("application/json")).toBe(false);
    expect(isBinaryArtifactMimeType("application/problem+json")).toBe(false);
    expect(isBinaryArtifactMimeType("application/xml")).toBe(false);

    const pdfArtifact: ArtifactRef = {
      artifactId: "art_pdf",
      title: "quarterly-report.pdf",
      kind: "text",
      mimeType: "application/pdf",
      byteSize: 4096,
    };
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0xff, 0xfe]);

    const pdfMarkup = renderToStaticMarkup(
      createElement(ArtifactBodyContent, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: pdfArtifact,
        bytes: pdfBytes,
        mimeType: "application/pdf",
        blobUrl: "blob:http://127.0.0.1:4174/test-pdf-blob",
      }),
    );

    expect(pdfMarkup).toContain('data-artifact-binary="true"');
    expect(pdfMarkup).toContain('data-artifact-mime="application/pdf"');
    expect(pdfMarkup).toContain("quarterly-report.pdf");
    expect(pdfMarkup).toContain("application/pdf");
    expect(pdfMarkup).toContain('data-artifact-binary-download="true"');
    expect(pdfMarkup).toContain('href="blob:http://127.0.0.1:4174/test-pdf-blob"');
    expect(pdfMarkup).toContain('download="quarterly-report.pdf"');
    expect(pdfMarkup).not.toContain("data-artifact-text");
    expect(pdfMarkup).not.toContain("%PDF-1.7");
    expect(pdfMarkup).not.toContain("<iframe");
    expect(pdfMarkup).not.toContain("<script");

    const binArtifact: ArtifactRef = {
      artifactId: "art_bin",
      title: "archive.bin",
      kind: "text",
      mimeType: "application/octet-stream",
      byteSize: 16,
    };
    const binMarkup = renderToStaticMarkup(
      createElement(ArtifactBodyContent, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: binArtifact,
        bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
        mimeType: "application/octet-stream",
        blobUrl: null,
      }),
    );
    expect(binMarkup).toContain('data-artifact-binary="true"');
    expect(binMarkup).toContain('data-artifact-binary-download="true"');
    expect(binMarkup).toContain("application/octet-stream");
    expect(binMarkup).not.toContain("data-artifact-text");
  });
});

describe("Declarative card artifacts (CardArtifactView, InlineArtifactPreview, ArtifactViewer)", () => {
  const SAMPLE_CARD: CardArtifact = {
    version: 1,
    title: "Homelab Snapshot",
    subtitle: "09:00 UTC",
    badge: "Healthy",
    tone: "ok",
    blocks: [
      {
        type: "header",
        title: "Cluster <script>alert(1)</script>",
        subtitle: "2 nodes",
        badge: "live",
        tone: "accent",
      },
      {
        type: "fields",
        items: [
          { label: "Host", value: "home-nas.example.test", mono: true, copyable: true },
          { label: "Uptime", value: "42d 6h" },
        ],
      },
      {
        type: "table",
        sortable: true,
        columns: [
          { key: "service", label: "Service" },
          { key: "latency", label: "Latency", align: "right" },
        ],
        rows: [
          {
            service: { text: "backup-sync", badge: "ok", tone: "ok", mono: true },
            latency: 18,
          },
          { service: "media-index", latency: 142 },
        ],
      },
      {
        type: "list",
        items: [
          {
            title: "zfs-scrub",
            subtitle: "0 repaired bytes",
            badge: "ok",
            tone: "ok",
            mono: true,
          },
        ],
      },
      {
        type: "callout",
        tone: "warn",
        text: "media-index retried once.",
      },
      {
        type: "code",
        label: "check",
        language: "bash",
        code: "systemctl --failed",
      },
      {
        type: "section",
        title: "Expanded Details",
        default_open: true,
        blocks: [
          {
            type: "callout",
            tone: "error",
            text: "Nested callout inside open section",
          },
        ],
      },
      {
        type: "section",
        title: "Collapsed Details",
        default_open: false,
        blocks: [
          {
            type: "callout",
            tone: "neutral",
            text: "Hidden until toggled",
          },
        ],
      },
      {
        type: "actions",
        items: [
          {
            action: "send_message",
            label: "Re-run checks",
            text: "Re-run homelab checks",
            confirm: true,
          },
          {
            action: "open_artifact",
            label: "Open Log",
            artifact_id: "art_log_01",
          },
          {
            action: "open_artifact",
            label: "Unreferenced Artifact",
            artifact_id: "art_unknown_99",
          },
          {
            action: "open_url",
            label: "Status Docs",
            url: "https://status.example.test/homelab",
          },
        ],
      },
    ],
  };

  test("CardArtifactView renders all block types, escapes raw HTML, and enforces safe actions", () => {
    const html = renderToStaticMarkup(
      createElement(CardArtifactView, {
        card: SAMPLE_CARD,
        onSendMessage: () => {},
        onOpenArtifactById: () => {},
        availableArtifactIds: new Set(["art_log_01"]),
      }),
    );

    expect(html).toContain('data-artifact-card="true"');
    expect(html).toContain('data-card-header="root"');
    expect(html).toContain("Homelab Snapshot");
    expect(html).toContain('data-card-block="header"');
    // Raw HTML/script tags must be escaped, never executed
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    // Fields, table (sortable), list, callout, code, sections
    expect(html).toContain('data-card-block="fields"');
    expect(html).toContain('data-card-copy-field="Host"');
    expect(html).toContain('data-card-block="table"');
    expect(html).toContain('data-card-table-sort="service"');
    expect(html).toContain("backup-sync");
    expect(html).toContain('data-card-block="list"');
    expect(html).toContain("zfs-scrub");
    expect(html).toContain('data-card-block="callout"');
    expect(html).toContain("media-index retried once.");
    expect(html).toContain('data-card-block="code"');
    expect(html).toContain('data-card-copy-code="true"');

    // Collapsible sections respect default_open
    expect(html).toContain('data-card-section-toggle="Expanded Details"');
    expect(html).toContain("Nested callout inside open section");
    expect(html).toContain('data-card-section-toggle="Collapsed Details"');
    expect(html).not.toContain("Hidden until toggled");

    // Actions: send_message (prefill/confirm), open_artifact (referenced only), open_url (host shown)
    expect(html).toContain('data-card-action="send_message"');
    expect(html).toContain('data-card-action-confirm-required="true"');

    // Referenced artifact button is enabled; unreferenced artifact button is disabled
    expect(html).toContain('data-card-artifact-id="art_log_01"');
    expect(html).not.toMatch(/data-card-artifact-id="art_log_01"[^>]* disabled="/);
    expect(html).toMatch(/data-card-artifact-id="art_unknown_99"[^>]* disabled="/);

    // open_url displays destination host and uses safe rel/target attributes
    expect(html).toContain('data-card-action="open_url"');
    expect(html).toContain('href="https://status.example.test/homelab"');
    expect(html).toContain('data-card-url-host="status.example.test"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(">status.example.test<");
  });

  test("openExternalLinkInNewTab opens unmodified left clicks via window.open with noopener,noreferrer and preserves modified/middle clicks", () => {
    const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    const opened: Array<[string, string | undefined, string | undefined]> = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        open: (url: string, target?: string, features?: string) => {
          opened.push([url, target, features]);
          return null;
        },
      },
    });
    try {
      let prevented = false;
      const handled = openExternalLinkInNewTab(
        {
          button: 0,
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          defaultPrevented: false,
          preventDefault: () => {
            prevented = true;
          },
        },
        "https://inbox.example.test/focus/herdr?terminal=t7",
      );
      expect(handled).toBe(true);
      expect(prevented).toBe(true);
      expect(opened).toEqual([
        ["https://inbox.example.test/focus/herdr?terminal=t7", "_blank", "noopener,noreferrer"],
      ]);

      for (const overrides of [
        { button: 1 },
        { metaKey: true },
        { ctrlKey: true },
        { shiftKey: true },
        { altKey: true },
        { defaultPrevented: true },
      ]) {
        let modPrevented = false;
        const result = openExternalLinkInNewTab(
          {
            button: 0,
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            defaultPrevented: false,
            preventDefault: () => {
              modPrevented = true;
            },
            ...overrides,
          },
          "https://inbox.example.test/focus/herdr?terminal=t7",
        );
        expect(result).toBe(false);
        expect(modPrevented).toBe(false);
      }
      expect(opened).toHaveLength(1);
    } finally {
      if (originalWindowDescriptor) {
        Object.defineProperty(globalThis, "window", originalWindowDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, "window");
      }
    }
  });

  test("InlineCardPreview and InlineArtifactPreview render valid card inline and fall back to chip when absent or truncated", () => {
    const validCardJson = JSON.stringify(SAMPLE_CARD);
    const validHtml = renderToStaticMarkup(
      createElement(InlineCardPreview, {
        artifact: {
          artifactId: "art_card_1",
          kind: "card",
          title: "Homelab Snapshot",
          mimeType: CARD_ARTIFACT_MIME_TYPE,
          byteSize: validCardJson.length,
          inlinePreview: validCardJson,
        },
        onOpen: () => {},
      }),
    );
    expect(validHtml).toContain('data-inline-artifact-preview="art_card_1"');
    expect(validHtml).toContain('data-artifact-card="true"');

    const truncatedHtml = renderToStaticMarkup(
      createElement(InlineCardPreview, {
        artifact: {
          artifactId: "art_card_2",
          kind: "card",
          title: "Truncated Card",
          mimeType: CARD_ARTIFACT_MIME_TYPE,
          byteSize: 8000,
          inlinePreview: '{"version":1,"blocks":[',
        },
        onOpen: () => {},
      }),
    );
    expect(truncatedHtml).toContain('data-artifact-ref="art_card_2"');
    expect(truncatedHtml).not.toContain('data-artifact-card="true"');

    const absentHtml = renderToStaticMarkup(
      createElement(InlineArtifactPreview, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: {
          artifactId: "art_card_3",
          kind: "card",
          title: "Lazy Card",
          mimeType: CARD_ARTIFACT_MIME_TYPE,
          byteSize: 512,
        },
        onOpen: () => {},
      }),
    );
    expect(absentHtml).toContain('data-artifact-ref="art_card_3"');
    expect(absentHtml).not.toContain('data-artifact-card="true"');
  });

  test("ArtifactBodyContent renders Card/Raw JSON toggle for valid cards and falls back to JsonArtifactView on invalid payloads", () => {
    const encoder = new TextEncoder();
    const validBytes = encoder.encode(JSON.stringify(SAMPLE_CARD));
    const validHtml = renderToStaticMarkup(
      createElement(ArtifactBodyContent, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: {
          artifactId: "art_card_v1",
          kind: "card",
          title: "Homelab Snapshot",
          mimeType: CARD_ARTIFACT_MIME_TYPE,
          byteSize: validBytes.byteLength,
        },
        bytes: validBytes,
        mimeType: CARD_ARTIFACT_MIME_TYPE,
        blobUrl: null,
      }),
    );
    expect(validHtml).toContain('data-artifact-card-viewer="true"');
    expect(validHtml).toContain('data-testid="card-mode-card"');
    expect(validHtml).toContain('data-testid="card-mode-raw"');
    expect(validHtml).toContain('data-artifact-card="true"');

    const invalidPayload = JSON.stringify({
      version: 99,
      blocks: [{ type: "actions", items: [{ action: "resolve_approval", approval_id: "x" }] }],
    });
    const invalidBytes = encoder.encode(invalidPayload);
    const fallbackHtml = renderToStaticMarkup(
      createElement(ArtifactBodyContent, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: {
          artifactId: "art_card_bad",
          kind: "card",
          title: "Malformed Card",
          mimeType: CARD_ARTIFACT_MIME_TYPE,
          byteSize: invalidBytes.byteLength,
        },
        bytes: invalidBytes,
        mimeType: CARD_ARTIFACT_MIME_TYPE,
        blobUrl: null,
      }),
    );
    expect(fallbackHtml).toContain('data-card-fallback="json"');
    expect(fallbackHtml).toContain('data-artifact-json="true"');
    expect(fallbackHtml).not.toContain('data-artifact-card="true"');

    // Placeholder text ArtifactRef (e.g. when artifact.created fell outside the loaded window)
    // still renders as a Card when the fetched response carries the card MIME type.
    const placeholderHtml = renderToStaticMarkup(
      createElement(ArtifactBodyContent, {
        backendId: "b1",
        origin: "http://127.0.0.1:4174",
        artifact: {
          artifactId: "art_card_placeholder",
          kind: "text",
          title: "art_card_placeholder",
          mimeType: "text/plain; charset=utf-8",
          byteSize: 0,
        },
        bytes: validBytes,
        mimeType: CARD_ARTIFACT_MIME_TYPE,
        blobUrl: null,
      }),
    );
    expect(placeholderHtml).toContain('data-artifact-card-viewer="true"');
    expect(placeholderHtml).toContain('data-artifact-card="true"');
  });

  test("CardArtifactView safely autolinks bare http(s) URLs in callouts/fields/lists and buildSessionLinkIndex extracts card links", () => {
    const card: CardArtifact = {
      version: 1,
      title: "Road closure on Main St",
      subtitle: "watch:home",
      badge: "High",
      tone: "error",
      blocks: [
        {
          type: "fields",
          items: [
            { label: "Source", value: "Traffic (https://511.example.gov/Event/Incidents/42)" },
          ],
        },
        {
          type: "callout",
          tone: "neutral",
          text: "Full closure near Main St. (https://511.example.gov/map) Ignore javascript:alert(1) and https://alice@evil.example.test/",
        },
        {
          type: "actions",
          items: [
            {
              action: "open_url",
              label: "Open",
              url: "https://511.example.gov/Event/Incidents/42",
            },
          ],
        },
      ],
    };

    const html = renderToStaticMarkup(createElement(CardArtifactView, { card }));
    expect(html).toContain('href="https://511.example.gov/Event/Incidents/42"');
    expect(html).toContain('href="https://511.example.gov/map"');
    expect(html).toContain('data-card-inline-link="true"');
    expect(html).not.toContain('href="javascript:alert(1)"');
    expect(html).not.toContain('href="https://alice@evil.example.test/"');

    const cardJson = JSON.stringify(card);
    const linkRows: TimelineRow[] = [
      {
        kind: "message",
        key: "msg:card_1:10",
        messageId: "card_1",
        role: "assistant",
        origin: "proactive",
        text: "",
        live: false,
        artifactRefs: [
          {
            artifactId: "art_card_link",
            kind: "card",
            title: "Road closure on Main St",
            mimeType: CARD_ARTIFACT_MIME_TYPE,
            byteSize: cardJson.length,
            inlinePreview: cardJson,
          },
        ],
        startSeq: 10,
        endSeq: 10,
        timestamp: "2026-12-17T16:47:00.000Z",
      },
    ];
    const links = buildSessionLinkIndex(linkRows);
    expect(links.map((l) => l.href)).toContain("https://511.example.gov/Event/Incidents/42");
    expect(links.map((l) => l.href)).toContain("https://511.example.gov/map");
    expect(links.find((l) => l.href === "https://511.example.gov/Event/Incidents/42")?.label).toBe(
      "Road closure on Main St",
    );
  });
});

describe("Portable handoff card and target resolution (UNH-96)", () => {
  test("HandoffArtifactView renders full payload fields, escapes HTML, and resolveHandoffTargets filters by create_session.handoff + send scope", () => {
    const handoff: HandoffArtifact = {
      version: 1,
      source_backend_id: "personal-agent",
      source_session_id: "sess_019",
      title: "Refactor relay config loader",
      goal: "Split the config loader into <script>alert(1)</script> per-module schemas",
      summary: "Agreed on schema_version: 2 with fail-closed validation.",
      constraints: ["No legacy v1 runtime fallback", "Preserve secret prefixes"],
      files: [{ path: "src/config.ts", note: "Current monolithic schema" }],
      anchors: [{ entry_id: 42, preview: "Decision on the config layout" }],
      git: { repo: "acme/watch", branch: "main", base_sha: "0a1b2c3" },
      open_questions: ["Should dev mode warn or fail closed?"],
    };

    const targets = resolveHandoffTargets({
      home: {
        backendId: "home",
        displayName: "Personal Assistant",
        origin: "https://home.example.test",
        isHome: true,
        connectionState: "connected",
        scopes: ["read", "send"],
        capabilities: { create_session: true },
      } as never,
      readonlyBridge: {
        backendId: "readonly-bridge",
        displayName: "Read-Only Bridge",
        origin: "https://ro.example.test",
        isHome: false,
        connectionState: "connected",
        scopes: ["read"],
        capabilities: { create_session: { handoff: true } },
      } as never,
      codingBridge: {
        backendId: "dev-bridge",
        displayName: "Dev Bridge",
        origin: "https://bridge.example.test",
        isHome: false,
        connectionState: "connected",
        scopes: ["read", "send"],
        capabilities: {
          create_session: {
            agents: [
              { id: "pi", label: "Pi" },
              { id: "claude", label: "Claude Code" },
            ],
            allow_title: true,
            handoff: true,
          },
        },
      } as never,
    });

    expect(targets.map((t) => t.backendId)).toEqual(["dev-bridge"]);

    const html = renderToStaticMarkup(
      createElement(HandoffArtifactView, {
        handoff,
        targets,
        onContinue: () => {},
      }),
    );

    expect(html).toContain('data-handoff-card="true"');
    expect(html).toContain("Refactor relay config loader");
    expect(html).toContain("personal-agent");
    expect(html).toContain("sess_019");
    expect(html).toContain("Agreed on schema_version: 2 with fail-closed validation.");
    expect(html).toContain("No legacy v1 runtime fallback");
    expect(html).toContain("src/config.ts");
    expect(html).toContain("#42");
    expect(html).toContain("acme/watch");
    expect(html).toContain("Should dev mode warn or fail closed?");
    expect(html).toContain("Continue in…");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  test("strips unknown handoff fields before POST /sessions, shows full source IDs without truncation, and matches visible card payload to captured request body (UNH-102)", async () => {
    const longBackendId = "personal-assistant-home-backend-01967890-abcdef-1234567890";
    const longSessionId = "sess_01967890_abcdef_1234567890_full_source_identifier";
    const rawJson = JSON.stringify({
      version: 1,
      source_backend_id: longBackendId,
      source_session_id: longSessionId,
      title: "Handoff payload parity check",
      goal: "Send only what the user reviewed on the card",
      summary: "   ",
      constraints: ["Never forward hidden keys"],
      files: [
        {
          path: "src/config.ts",
          note: "Visible file note",
          extra_note: "HIDDEN_FILE_EXTRA_NOTE",
        },
        {
          path: "src/empty-note.ts",
          note: "",
          extra_flag: true,
        },
      ],
      anchors: [
        {
          entry_id: 99,
          preview: "Visible anchor preview",
          hidden_anchor_field: "HIDDEN_ANCHOR_VALUE",
        },
      ],
      git: {
        repo: "acme/watch",
        branch: "feat/handoff",
        base_sha: "deadbeef",
        secret_token: "HIDDEN_GIT_SECRET",
      },
      open_questions: ["Is the request body exact?"],
      top_level_hidden: "HIDDEN_TOP_LEVEL_SECRET",
    });

    const parsed = parseHandoffArtifact(rawJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // 1. Render card and confirm full source IDs are shown without CSS truncation,
    //    and no unknown fields appear on screen.
    const html = renderToStaticMarkup(
      createElement(HandoffArtifactView, {
        handoff: parsed.handoff,
        targets: [
          {
            backendId: "dev-bridge",
            displayName: "Dev Bridge",
            spec: { handoff: true, allow_title: true, agents: [{ id: "pi", label: "Pi" }] },
          },
        ],
        onContinue: () => {},
      }),
    );

    const sourceIdParagraphMatch =
      /<p[^>]*data-testid="handoff-source-ids"[^>]*>([\s\S]*?)<\/p>/.exec(html);
    expect(sourceIdParagraphMatch).not.toBeNull();
    expect(sourceIdParagraphMatch?.[0]).not.toContain("truncate");
    expect(sourceIdParagraphMatch?.[0]).toContain("break-all");
    expect(sourceIdParagraphMatch?.[1]).toContain(longBackendId);
    expect(sourceIdParagraphMatch?.[1]).toContain(longSessionId);

    // Strip HTML tags to get visible card text
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toContain("HIDDEN_FILE_EXTRA_NOTE");
    expect(visibleText).not.toContain("HIDDEN_ANCHOR_VALUE");
    expect(visibleText).not.toContain("HIDDEN_GIT_SECRET");
    expect(visibleText).not.toContain("HIDDEN_TOP_LEVEL_SECRET");

    // 2. Capture the exact POST /sessions request body sent by Continue
    let capturedBodyText: string | null = null;
    const captureFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBodyText = typeof init?.body === "string" ? init.body : null;
      return new Response(
        JSON.stringify({
          session: {
            id: "sess_new_01",
            title: parsed.handoff.title,
            status: "idle",
            epoch: "ep_1",
            last_seq: 1,
            read_seq: 0,
            unread_count: 1,
            pending_approvals: 0,
            open_questions: 0,
            updated_at: "2026-12-20T00:00:00Z",
          },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    };

    const request = buildHandoffCreateSessionRequest(
      {
        backendId: "dev-bridge",
        agentId: "pi",
        handoff: sanitizeHandoffPayload(parsed.handoff),
      },
      true,
    );
    await createSession("http://127.0.0.1:4174", request, captureFetch);

    expect(capturedBodyText).not.toBeNull();
    const capturedBody = JSON.parse(capturedBodyText ?? "{}") as {
      handoff: Record<string, unknown>;
    };

    // Unknown fields must not appear anywhere in the serialized request body
    expect(capturedBodyText).not.toContain("extra_note");
    expect(capturedBodyText).not.toContain("HIDDEN_FILE_EXTRA_NOTE");
    expect(capturedBodyText).not.toContain("extra_flag");
    expect(capturedBodyText).not.toContain("hidden_anchor_field");
    expect(capturedBodyText).not.toContain("HIDDEN_ANCHOR_VALUE");
    expect(capturedBodyText).not.toContain("secret_token");
    expect(capturedBodyText).not.toContain("HIDDEN_GIT_SECRET");
    expect(capturedBodyText).not.toContain("top_level_hidden");
    expect(capturedBodyText).not.toContain("HIDDEN_TOP_LEVEL_SECRET");

    // Whitespace-only summary and empty optional file.note are not smuggled across
    expect(capturedBody.handoff.summary).toBe("");
    expect((capturedBody.handoff.files as Array<Record<string, unknown>>)[1]).toEqual({
      path: "src/empty-note.ts",
    });

    // Every non-empty leaf value in capturedBody.handoff (except schema version) must be visible on the card
    const collectLeafValues = (value: unknown, key?: string): string[] => {
      if (key === "version") return [];
      if (typeof value === "string") return value.length > 0 ? [value] : [];
      if (typeof value === "number" || typeof value === "boolean") return [String(value)];
      if (Array.isArray(value)) return value.flatMap((item) => collectLeafValues(item));
      if (value && typeof value === "object") {
        return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
          collectLeafValues(v, k),
        );
      }
      return [];
    };

    const sentLeafValues = collectLeafValues(capturedBody.handoff);
    expect(sentLeafValues.length).toBeGreaterThan(10);
    for (const leaf of sentLeafValues) {
      expect(visibleText).toContain(leaf);
    }
  });
});
