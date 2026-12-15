import { describe, expect, test } from "bun:test";
import { assertSecureUspUrl, isLoopbackHostname, UspTransportError } from "../transport";

describe("USP transport URL security invariants", () => {
  test("allows https:// for any host", () => {
    expect(assertSecureUspUrl("https://agent.example.ts.net/usp/v1/events").protocol).toBe(
      "https:",
    );
    expect(assertSecureUspUrl("https://192.168.1.50:8443/usp/v1/info").hostname).toBe(
      "192.168.1.50",
    );
  });

  test("allows http:// only for loopback hosts (127.0.0.1, [::1], localhost)", () => {
    expect(isLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isLoopbackHostname("[::1]")).toBe(true);
    expect(isLoopbackHostname("localhost")).toBe(true);

    expect(assertSecureUspUrl("http://127.0.0.1:4000/usp/v1/events").hostname).toBe("127.0.0.1");
    expect(assertSecureUspUrl("http://[::1]:4000/usp/v1/events").hostname).toBe("[::1]");
    expect(assertSecureUspUrl("http://localhost:4000/usp/v1/events").hostname).toBe("localhost");
  });

  test("rejects plaintext http:// for all non-loopback hosts", () => {
    const forbidden = [
      "http://agent.example.ts.net/usp/v1/events",
      "http://example.com/usp/v1/info",
      "http://192.168.1.50/usp/v1/events",
      "http://10.0.0.5:8080/usp/v1/events",
      "http://127.0.0.2:8080/usp/v1/events",
      "http://localhost.evil.test/usp/v1/events",
      "http://0.0.0.0:3000/usp/v1/events",
    ];

    for (const url of forbidden) {
      expect(() => assertSecureUspUrl(url)).toThrow(UspTransportError);
      try {
        assertSecureUspUrl(url);
      } catch (err) {
        expect((err as UspTransportError).code).toBe("insecure_transport");
      }
    }
  });

  test("rejects non-HTTP(S) schemes and credentials in URLs", () => {
    expect(() => assertSecureUspUrl("ws://localhost:4000/usp/v1/events")).toThrow(
      UspTransportError,
    );
    const withUserinfo = new URL("https://agent.example.test/usp/v1/events");
    withUserinfo.username = "alice";
    expect(() => assertSecureUspUrl(withUserinfo)).toThrow(UspTransportError);
    expect(() =>
      assertSecureUspUrl("https://agent.example.test/usp/v1/events?token=secret123"),
    ).toThrow(UspTransportError);
    expect(() =>
      assertSecureUspUrl("https://agent.example.test/usp/v1/events?access_token=secret123"),
    ).toThrow(UspTransportError);
  });
});
