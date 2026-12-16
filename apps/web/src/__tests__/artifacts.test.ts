import { afterEach, describe, expect, test } from "bun:test";
import type { DurableEventEnvelope } from "@unharness/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ArtifactBodyContent } from "../components/ArtifactViewer";
import { DraftCard } from "../components/DraftCard";
import { InlineArtifactPreview } from "../components/InlineArtifactPreview";
import {
  buildDraftRevisePrompt,
  buildMailtoHref,
  buildSmsHref,
  clearDraftEdits,
  decodeArtifactText,
  deleteDraftEdit,
  fetchArtifactBody,
  formatByteSize,
  formatJsonArtifact,
  getCachedArtifact,
  getDraftEdit,
  hydrateDraftEdits,
  isInlinePreviewComplete,
  parseDiffLines,
  purgeArtifactCache,
  setDraftEdit,
} from "../lib/artifacts";
import { type ArtifactRef, buildSettledTimeline } from "../lib/timeline";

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
