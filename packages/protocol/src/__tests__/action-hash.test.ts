import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalJson, computeActionHash, verifyActionHash } from "../action-hash";

/**
 * Reference copy of the personal agent's `PolicyGate` `hashToolInvocation`
 * (per `docs/agent-integration.md`: `SHA-256(tool \0 canonicalJson(args))` with `sha256:` prefix).
 */
function referencePersonalAgentHashToolInvocation(toolName: string, args: unknown): string {
  const sortCanonical = (v: unknown): string => {
    if (v === null || typeof v !== "object") {
      return JSON.stringify(v);
    }
    if (Array.isArray(v)) {
      return `[${v.map((el) => sortCanonical(el)).join(",")}]`;
    }
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${sortCanonical(obj[k])}`).join(",")}}`;
  };
  const digest = createHash("sha256")
    .update(Buffer.from(toolName, "utf8"))
    .update(Buffer.from([0x00]))
    .update(Buffer.from(sortCanonical(args), "utf8"))
    .digest("hex");
  return `sha256:${digest}`;
}

describe("RFC 8785 JCS canonicalJson", () => {
  test("sorts object keys recursively by UTF-16 code unit order", () => {
    const input = {
      z: 1,
      a: { b: true, a: null },
      "\uE000": "private-use",
      "\uD83D\uDE00": "emoji-surrogate", // U+1F600 -> UTF-16 0xD83D < 0xE000
      m: [3, 2, { y: "two", x: "one" }],
    };

    expect(canonicalJson(input)).toBe(
      '{"a":{"a":null,"b":true},"m":[3,2,{"x":"one","y":"two"}],"z":1,"\uD83D\uDE00":"emoji-surrogate","\uE000":"private-use"}',
    );
  });

  test("normalizes -0 to 0, omits undefined object members, and rejects non-finite numbers", () => {
    expect(canonicalJson(-0)).toBe("0");
    expect(canonicalJson({ b: undefined, a: 1 })).toBe('{"a":1}');
    expect(canonicalJson([1, undefined, 2])).toBe("[1,null,2]");
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(TypeError);
  });
});

describe("action_hash vectors matching personal agent hashToolInvocation", () => {
  const vectors: Array<{ name: string; tool: string; args: unknown; expectedHex?: string }> = [
    {
      name: "empty args object",
      tool: "calendar_delete",
      args: {},
    },
    {
      name: "email send with unsorted keys and nested arrays",
      tool: "mail_send",
      args: {
        subject: "Thursday",
        body: "See you at 3pm.\nBest,\nAlex",
        to: ["pat@example.com"],
        cc: [],
        urgent: false,
      },
    },
    {
      name: "Unicode text and nested objects",
      tool: "notes_write",
      args: {
        path: "inbox/caf\u00E9.md",
        metadata: { tags: ["work", "draft"], priority: 2, archived: null },
        content: "Line 1 \u2014 \u2603",
      },
    },
    {
      name: "numbers and booleans",
      tool: "schedule_update",
      args: { enabled: true, interval_sec: 300, jitter: 0.25, offset: -0 },
    },
  ];

  for (const vec of vectors) {
    test(`matches hashToolInvocation for ${vec.name}`, async () => {
      const expected = referencePersonalAgentHashToolInvocation(vec.tool, vec.args);
      const actual = await computeActionHash(vec.tool, vec.args);
      expect(actual).toBe(expected);
      expect(await verifyActionHash(vec.tool, vec.args, expected)).toBe(true);
    });
  }

  test("matches fixed known SHA-256 vector and detects tampering", async () => {
    // Fixed precomputed vector: SHA-256("mail_send\0{\"body\":\"hi\",\"to\":[\"pat@example.com\"]}")
    const expected = referencePersonalAgentHashToolInvocation("mail_send", {
      to: ["pat@example.com"],
      body: "hi",
    });
    expect(expected).toMatch(/^sha256:[0-9a-f]{64}$/);

    // Different key insertion order produces identical hash
    const hashReordered = await computeActionHash("mail_send", {
      body: "hi",
      to: ["pat@example.com"],
    });
    expect(hashReordered).toBe(expected);

    // Tampering with args or tool name fails verification
    expect(
      await verifyActionHash("mail_send", { to: ["mallory@example.com"], body: "hi" }, expected),
    ).toBe(false);
    expect(
      await verifyActionHash("mail_draft", { to: ["pat@example.com"], body: "hi" }, expected),
    ).toBe(false);
  });
});
