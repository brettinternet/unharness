import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, computeActionHash, verifyActionHash } from "../action-hash";
import type { ActionHashVectorFile, JcsVectorFile } from "../vectors";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const VECTORS_DIR = resolve(THIS_DIR, "../../vectors");

const jcsVectors = JSON.parse(readFileSync(join(VECTORS_DIR, "jcs.json"), "utf8")) as JcsVectorFile;
const actionHashVectors = JSON.parse(
  readFileSync(join(VECTORS_DIR, "action-hash.json"), "utf8"),
) as ActionHashVectorFile;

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

describe("RFC 8785 JCS canonicalJson (shared vectors/jcs.json)", () => {
  expect(jcsVectors.vectors.length).toBeGreaterThan(0);

  for (const vec of jcsVectors.vectors) {
    test(vec.name, () => {
      expect(canonicalJson(vec.input)).toBe(vec.expected);
    });
  }

  test("normalizes -0 to 0, omits undefined object members, and rejects non-finite numbers", () => {
    expect(canonicalJson(-0)).toBe("0");
    expect(canonicalJson({ b: undefined, a: 1 })).toBe('{"a":1}');
    expect(canonicalJson([1, undefined, 2])).toBe("[1,null,2]");
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(TypeError);
  });
});

describe("action_hash vectors (shared vectors/action-hash.json)", () => {
  expect(actionHashVectors.vectors.length).toBeGreaterThan(0);
  expect(actionHashVectors.tamper_vectors.length).toBeGreaterThan(0);

  for (const vec of actionHashVectors.vectors) {
    test(`matches shared vector and hashToolInvocation for ${vec.name}`, async () => {
      expect(canonicalJson(vec.args)).toBe(vec.canonical_args);
      expect(vec.action_hash).toMatch(/^sha256:[0-9a-f]{64}$/);

      const actual = await computeActionHash(vec.tool_name, vec.args);
      expect(actual).toBe(vec.action_hash);
      expect(await verifyActionHash(vec.tool_name, vec.args, vec.action_hash)).toBe(true);

      const reference = referencePersonalAgentHashToolInvocation(vec.tool_name, vec.args);
      expect(actual).toBe(reference);
    });
  }

  for (const vec of actionHashVectors.tamper_vectors) {
    test(`detects tampering: ${vec.name}`, async () => {
      expect(await verifyActionHash(vec.tool_name, vec.args, vec.expected_action_hash)).toBe(false);
    });
  }
});
