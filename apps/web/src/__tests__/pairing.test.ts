import { describe, expect, test } from "bun:test";
import { STRICT_CSP, validateStrictCsp } from "../lib/csp";
import {
  checkHomeOriginTransport,
  consumePairingFragment,
  extractPairingCodeFromHash,
  parsePairingInput,
} from "../lib/pairing";

describe("pairing fragment & transport security", () => {
  test("extracts #pair= code and strips only the pair fragment via history.replaceState", () => {
    const calls: Array<{ data: unknown; unused: string; url: string | URL | null | undefined }> =
      [];
    const history = {
      replaceState(data: unknown, unused: string, url?: string | URL | null) {
        calls.push({ data, unused, url });
      },
    };

    const code = consumePairingFragment(
      {
        href: "https://agent.example.test/?view=main#pair=secret-code-256bit",
        origin: "https://agent.example.test",
        pathname: "/",
        search: "?view=main",
        hash: "#pair=secret-code-256bit",
      },
      history,
    );

    expect(code).toBe("secret-code-256bit");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/?view=main");
  });

  test("preserves unrelated hash parameters when stripping #pair=", () => {
    let replacedUrl: string | URL | null | undefined;
    const code = consumePairingFragment(
      {
        href: "https://agent.example.test/#pair=abc123&target=appr_1",
        origin: "https://agent.example.test",
        pathname: "/",
        search: "",
        hash: "#pair=abc123&target=appr_1",
      },
      {
        replaceState(_data, _unused, url) {
          replacedUrl = url;
        },
      },
    );

    expect(code).toBe("abc123");
    expect(replacedUrl).toBe("/#target=appr_1");
  });

  test("returns null and does not mutate history when #pair= is absent", () => {
    let called = false;
    const code = consumePairingFragment(
      {
        href: "https://agent.example.test/",
        origin: "https://agent.example.test",
        pathname: "/",
        search: "",
        hash: "",
      },
      {
        replaceState() {
          called = true;
        },
      },
    );

    expect(code).toBeNull();
    expect(called).toBe(false);
    expect(extractPairingCodeFromHash("#other=1")).toBeNull();
  });

  test("refuses plaintext http:// for non-loopback origins and allows https:// and loopback", () => {
    expect(checkHomeOriginTransport("http://agent.example.test").ok).toBe(false);
    expect(checkHomeOriginTransport("http://192.168.1.50:4174").ok).toBe(false);
    expect(checkHomeOriginTransport("https://agent.example.test").ok).toBe(true);
    expect(checkHomeOriginTransport("http://127.0.0.1:4173").ok).toBe(true);
    expect(checkHomeOriginTransport("http://localhost:4173").ok).toBe(true);
    expect(checkHomeOriginTransport("http://[::1]:4173").ok).toBe(true);
  });

  test("parsePairingInput rejects non-loopback http:// and cross-origin links", () => {
    const insecure = parsePairingInput(
      "http://agent.example.test/#pair=abc123",
      "https://agent.example.test",
    );
    expect(insecure.ok).toBe(false);
    if (!insecure.ok) {
      expect(insecure.code).toBe("insecure_transport");
    }

    const crossOrigin = parsePairingInput(
      "https://other.example.test/#pair=abc123",
      "https://agent.example.test",
    );
    expect(crossOrigin.ok).toBe(false);
    if (!crossOrigin.ok) {
      expect(crossOrigin.code).toBe("cross_origin");
    }

    const sameOrigin = parsePairingInput(
      "https://agent.example.test/#pair=valid-code",
      "https://agent.example.test",
    );
    expect(sameOrigin).toEqual({ ok: true, code: "valid-code" });

    const rawCode = parsePairingInput("raw-code-value", "https://agent.example.test");
    expect(rawCode).toEqual({ ok: true, code: "raw-code-value" });
  });
});

describe("strict CSP invariant", () => {
  test("canonical STRICT_CSP passes validation", () => {
    expect(validateStrictCsp(STRICT_CSP)).toEqual({ ok: true, errors: [] });
  });

  test("rejects inline scripts, third-party CDNs, and wildcards", () => {
    const unsafeInline = validateStrictCsp(
      STRICT_CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"),
    );
    expect(unsafeInline.ok).toBe(false);

    const thirdPartyFont = validateStrictCsp(
      STRICT_CSP.replace("font-src 'self'", "font-src 'self' https://fonts.gstatic.com"),
    );
    expect(thirdPartyFont.ok).toBe(false);

    const wildcardConnect = validateStrictCsp(
      STRICT_CSP.replace("connect-src 'self'", "connect-src *"),
    );
    expect(wildcardConnect.ok).toBe(false);
  });
});
