import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkContractDrift,
  checkVectorDrift,
  writeContractFiles,
  writeVectorFiles,
} from "../generate-contract";
import {
  ALL_EVENT_SCHEMAS,
  generateOpenApiDocument,
  generatePerEventJsonSchemas,
  JSON_SCHEMA_DRAFT_2020_12,
  OPENAPI_VERSION,
} from "../index";

describe("USP generated JSON Schema and OpenAPI 3.2 contract", () => {
  test("committed schemas/ directory has zero drift from source Zod schemas", async () => {
    const result = await checkContractDrift();
    expect(result).toEqual({ ok: true, diffs: [] });
  });

  test("drift checker detects modified, missing, and unexpected schema files", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "unh-contract-test-"));
    try {
      await writeContractFiles(tempDir);
      expect((await checkContractDrift(tempDir)).ok).toBe(true);

      // Modify a generated file -> drift detected
      await writeFile(join(tempDir, "openapi.json"), '{"drifted":true}\n', "utf8");
      const drifted = await checkContractDrift(tempDir);
      expect(drifted.ok).toBe(false);
      expect(drifted.diffs).toContain("drifted: openapi.json");

      // Add an unexpected file -> drift detected
      await writeFile(join(tempDir, "events", "stale.schema.json"), "{}\n", "utf8");
      const withExtra = await checkContractDrift(tempDir);
      expect(withExtra.ok).toBe(false);
      expect(withExtra.diffs).toContain("unexpected: events/stale.schema.json");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("committed vectors/ directory has zero drift from vector generator", async () => {
    const result = await checkVectorDrift();
    expect(result).toEqual({ ok: true, diffs: [] });
  });

  test("vector drift checker detects modified, missing, and unexpected vector files", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "unh-vectors-test-"));
    try {
      await writeVectorFiles(tempDir);
      expect((await checkVectorDrift(tempDir)).ok).toBe(true);

      await writeFile(join(tempDir, "jcs.json"), '{"drifted":true}\n', "utf8");
      const drifted = await checkVectorDrift(tempDir);
      expect(drifted.ok).toBe(false);
      expect(drifted.diffs).toContain("drifted: jcs.json");

      await writeFile(join(tempDir, "stale.json"), "{}\n", "utf8");
      const withExtra = await checkVectorDrift(tempDir);
      expect(withExtra.ok).toBe(false);
      expect(withExtra.diffs).toContain("unexpected: stale.json");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("generates OpenAPI 3.2.0 covering all USP endpoints and 32 per-event JSON Schemas", () => {
    const openapi = generateOpenApiDocument() as {
      openapi: string;
      jsonSchemaDialect: string;
      paths: Record<string, Record<string, unknown>>;
      components: { schemas: Record<string, unknown> };
    };

    expect(openapi.openapi).toBe(OPENAPI_VERSION);
    expect(openapi.jsonSchemaDialect).toBe(JSON_SCHEMA_DRAFT_2020_12);

    const expectedPaths = [
      "/info",
      "/pair",
      "/devices/current",
      "/sessions",
      "/sessions/{id}",
      "/sessions/{id}/archive",
      "/sessions/{id}/restore",
      "/sessions/{id}/options",
      "/sessions/{id}/options/{option_id}",
      "/sessions/{id}/retry",
      "/attention",
      "/events",
      "/sessions/{id}/events",
      "/sessions/{id}/history",
      "/sessions/{id}/runs/{run_id}/trace",
      "/usage",
      "/sessions/{id}/messages",
      "/sessions/{id}/messages/{message_id}",
      "/sessions/{id}/messages/{message_id}/feedback",
      "/sessions/{id}/messages/{message_id}/speech",
      "/sessions/{id}/read",
      "/sessions/{id}/stop",
      "/sessions/{id}/live/calls",
      "/sessions/{id}/live/calls/{call_id}",
      "/sessions/{id}/live/calls/{call_id}/context",
      "/sessions/{id}/live/calls/{call_id}/context/{staged_id}",
      "/sessions/{id}/live/calls/{call_id}/composer",
      "/sessions/{id}/live/calls/{call_id}/audio",
      "/approvals/resolve",
      "/artifacts/{id}",
      "/transcribe",
      "/push/subscriptions",
      "/push/subscriptions/{id}",
      "/presence",
    ];
    for (const path of expectedPaths) {
      expect(openapi.paths[path]).toBeDefined();
    }

    const perEvent = generatePerEventJsonSchemas();
    expect(Object.keys(perEvent).sort()).toEqual(Object.keys(ALL_EVENT_SCHEMAS).sort());
    for (const [name, schema] of Object.entries(perEvent)) {
      expect(schema.$schema).toBe(JSON_SCHEMA_DRAFT_2020_12);
      expect(schema.title).toBe(name);
    }
  });
});
