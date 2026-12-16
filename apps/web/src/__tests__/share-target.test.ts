import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  consumeShareTargetFromLocation,
  formatSharedText,
  mergeSharedTextIntoDraft,
  SHARE_TARGET_CACHE_NAME,
} from "../lib/share-target";

function createMemoryCaches() {
  const buckets = new Map<string, Map<string, Response>>();
  return {
    buckets,
    async open(name: string) {
      let bucket = buckets.get(name);
      if (!bucket) {
        bucket = new Map<string, Response>();
        buckets.set(name, bucket);
      }
      return {
        async put(req: RequestInfo | URL, res: Response) {
          const key = typeof req === "string" ? req : req instanceof URL ? req.pathname : req.url;
          bucket.set(key, res);
        },
        async match(req: RequestInfo | URL) {
          const key = typeof req === "string" ? req : req instanceof URL ? req.pathname : req.url;
          const found = bucket.get(key);
          return found ? found.clone() : undefined;
        },
        async delete(req: RequestInfo | URL) {
          const key = typeof req === "string" ? req : req instanceof URL ? req.pathname : req.url;
          return bucket.delete(key);
        },
      } as unknown as Cache;
    },
  };
}

describe("PWA Web Share Target (manifest, service worker POST, and client composer hand-off)", () => {
  test("manifest.webmanifest declares POST multipart/form-data share_target with text, url, and files", () => {
    const manifestPath = resolve(import.meta.dirname, "../../public/manifest.webmanifest");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      share_target?: {
        action?: string;
        method?: string;
        enctype?: string;
        params?: {
          title?: string;
          text?: string;
          url?: string;
          files?: Array<{ name?: string; accept?: string[] }>;
        };
      };
    };

    expect(manifest.share_target?.action).toBe("/share-target");
    expect(manifest.share_target?.method).toBe("POST");
    expect(manifest.share_target?.enctype).toBe("multipart/form-data");
    expect(manifest.share_target?.params?.title).toBe("title");
    expect(manifest.share_target?.params?.text).toBe("text");
    expect(manifest.share_target?.params?.url).toBe("url");
    expect(manifest.share_target?.params?.files?.[0]?.name).toBe("files");
    expect(manifest.share_target?.params?.files?.[0]?.accept?.length).toBeGreaterThan(0);
  });

  test("formatSharedText deduplicates embedded URL/title and mergeSharedTextIntoDraft appends cleanly", () => {
    expect(
      formatSharedText({
        title: "Release notes",
        text: "Check this out",
        url: "https://example.test/release",
      }),
    ).toBe("Release notes\nCheck this out\nhttps://example.test/release");

    expect(
      formatSharedText({
        title: "https://example.test/release",
        text: "See https://example.test/release for details",
        url: "https://example.test/release",
      }),
    ).toBe("See https://example.test/release for details");

    expect(mergeSharedTextIntoDraft("", "Shared item")).toBe("Shared item");
    expect(mergeSharedTextIntoDraft("Existing draft", "Shared item")).toBe(
      "Existing draft\n\nShared item",
    );
  });

  test("sw.js POST /share-target caches shared text, URL, and files, redirects to /#share=<id>, and client consumes + purges it", async () => {
    const swPath = resolve(import.meta.dirname, "../../public/sw.js");
    const swSource = readFileSync(swPath, "utf8");
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const memoryCaches = createMemoryCaches();

    const mockSelf = {
      location: new URL("https://agent.example.test/sw.js"),
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    };

    const runner = new Function("self", "caches", swSource);
    runner(mockSelf, memoryCaches);

    const form = new FormData();
    form.set("title", "Invoice");
    form.set("text", "Please summarize");
    form.set("url", "https://example.test/inv/42");
    form.append("files", new File(["a,b\n1,2\n"], "invoice.csv", { type: "text/csv" }));

    const request = new Request("https://agent.example.test/share-target", {
      method: "POST",
      body: form,
    });

    const responsePromises: Array<Promise<Response>> = [];
    for (const handler of listeners.get("fetch") ?? []) {
      handler({
        request,
        respondWith(p: Promise<Response> | Response) {
          responsePromises.push(Promise.resolve(p));
        },
        waitUntil() {},
      });
    }

    const firstResponse = responsePromises[0];
    if (!firstResponse) {
      throw new Error("Expected sw.js fetch handler to respond to POST /share-target");
    }
    const response = await firstResponse;
    expect(response.status).toBe(303);
    const redirectLocation = response.headers.get("location") ?? "";
    expect(redirectLocation).toStartWith("/#share=");

    // Simulate client loading the redirected URL.
    const parsedUrl = new URL(redirectLocation, "https://agent.example.test");
    const replacedUrls: string[] = [];
    const payload = await consumeShareTargetFromLocation(
      {
        pathname: parsedUrl.pathname,
        search: parsedUrl.search,
        hash: parsedUrl.hash,
      },
      {
        replaceState(_data, _unused, url) {
          replacedUrls.push(String(url ?? ""));
        },
      },
      memoryCaches,
    );

    expect(replacedUrls).toEqual(["/"]);
    expect(payload).not.toBeNull();
    expect(payload?.title).toBe("Invoice");
    expect(payload?.text).toBe("Please summarize");
    expect(payload?.url).toBe("https://example.test/inv/42");
    expect(payload?.files).toHaveLength(1);
    expect(payload?.files[0]?.name).toBe("invoice.csv");
    expect(await payload?.files[0]?.text()).toBe("a,b\n1,2\n");

    // Cache entries are purged immediately after consumption.
    expect(memoryCaches.buckets.get(SHARE_TARGET_CACHE_NAME)?.size ?? 0).toBe(0);
  });

  test("consumeShareTargetFromLocation handles direct GET /share-target query fallback and cleans URL", async () => {
    const replacedUrls: string[] = [];
    const payload = await consumeShareTargetFromLocation(
      {
        pathname: "/share-target",
        search: "?title=Note&text=Hello&url=https%3A%2F%2Fexample.test",
        hash: "",
      },
      {
        replaceState(_data, _unused, url) {
          replacedUrls.push(String(url ?? ""));
        },
      },
    );

    expect(replacedUrls).toEqual(["/"]);
    expect(payload).toEqual({
      title: "Note",
      text: "Hello",
      url: "https://example.test",
      files: [],
    });
  });
});
