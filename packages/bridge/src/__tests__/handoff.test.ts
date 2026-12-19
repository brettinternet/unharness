import { afterEach, describe, expect, test } from "bun:test";
import {
  generateUuidV7,
  type HandoffArtifact,
  InfoResponseSchema,
  type MessageCreatedEvent,
} from "@unharness/protocol";
import { formatHandoffSeedPrompt } from "../handoff";
import { type BridgeServerHandle, startBridgeServer } from "../server";
import { fakeAgentArgv, fakePiPeerArgv, makeTempDir, pairBearer, waitUntil } from "./test-helpers";

const SAMPLE_HANDOFF: HandoffArtifact = {
  version: 1,
  source_backend_id: "personal-agent",
  source_session_id: "sess_019",
  title: "Refactor relay config loader",
  goal: "Split the config loader into per-module schemas",
  summary: "Agreed on schema_version: 2 with fail-closed validation.",
  constraints: ["No legacy v1 runtime fallback", "Preserve secret prefixes"],
  files: [
    { path: "src/config.ts", note: "Current monolithic schema" },
    { path: "src/schemas/relay.ts" },
  ],
  anchors: [{ entry_id: 42, preview: "Decision on the config layout" }],
  git: { repo: "acme/watch", branch: "main", base_sha: "0a1b2c3" },
  open_questions: ["Should dev mode warn or fail closed?"],
};

describe("bridge portable handoff seeding (UNH-96)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  test("formatHandoffSeedPrompt is deterministic and preserves all payload fields", () => {
    const first = formatHandoffSeedPrompt(SAMPLE_HANDOFF);
    const second = formatHandoffSeedPrompt(SAMPLE_HANDOFF);
    expect(first).toBe(second);
    expect(first).toContain("# Handoff: Refactor relay config loader");
    expect(first).toContain("- Source: personal-agent / sess_019");
    expect(first).toContain("- Git: acme/watch @main (0a1b2c3)");
    expect(first).toContain("## Goal\nSplit the config loader into per-module schemas");
    expect(first).toContain("## Summary\nAgreed on schema_version: 2 with fail-closed validation.");
    expect(first).toContain("- No legacy v1 runtime fallback");
    expect(first).toContain("- Preserve secret prefixes");
    expect(first).toContain("- `src/config.ts` — Current monolithic schema");
    expect(first).toContain("- `src/schemas/relay.ts`");
    expect(first).toContain("- #42: Decision on the config layout");
    expect(first).toContain("- Should dev mode warn or fail closed?");

    const withExtra = formatHandoffSeedPrompt(SAMPLE_HANDOFF, "Start with src/config.ts tests.");
    expect(withExtra).toContain("## Initial Instructions\nStart with src/config.ts tests.");
  });

  test("advertises create_session.handoff and seeds ACP, Pi RPC, and exec sessions deterministically", async () => {
    const rootTmp = makeTempDir("unh-handoff-root-");
    cleanups.push(rootTmp.cleanup);
    const piSessionsTmp = makeTempDir("unh-handoff-pi-");
    cleanups.push(piSessionsTmp.cleanup);

    const handle: BridgeServerHandle = await startBridgeServer({
      config: {
        backend_id: "handoff-bridge",
        backend_name: "Handoff Bridge",
        bind: { host: "127.0.0.1", port: 0 },
        db_path: ":memory:",
        roots: [{ id: "repo", path: rootTmp.dir, label: "Repo" }],
        agents: [
          {
            id: "acp-agent",
            label: "ACP Agent",
            tier: "acp",
            argv: fakeAgentArgv(),
          },
          {
            id: "pi-agent",
            label: "Pi",
            tier: "pi_rpc",
            argv: fakePiPeerArgv(["--session-dir", piSessionsTmp.dir]),
            session_dir: piSessionsTmp.dir,
            permission_policy: { mode: "safe", allow_unprompted_tools: true },
          },
          {
            id: "exec-agent",
            label: "Exec Cat",
            tier: "exec",
            argv: ["/bin/cat"],
          },
        ],
      },
    });
    cleanups.push(() => handle.stop());

    const token = await pairBearer(handle, ["read", "send", "approve"]);

    // Verify GET /info advertises create_session.handoff: true
    const infoRes = await fetch(`${handle.url}/usp/v1/info`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(infoRes.status).toBe(200);
    const info = InfoResponseSchema.parse(await infoRes.json());
    expect(
      typeof info.capabilities.create_session === "object" &&
        info.capabilities.create_session.handoff === true,
    ).toBe(true);

    const expectedSeed = formatHandoffSeedPrompt(SAMPLE_HANDOFF);

    for (const agentId of ["acp-agent", "pi-agent", "exec-agent"] as const) {
      const createRes = await fetch(`${handle.url}/usp/v1/sessions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotency_key: generateUuidV7(),
          agent_id: agentId,
          context_id: "repo",
          handoff: SAMPLE_HANDOFF,
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        session: { id: string; title: string; agent?: { id: string } };
      };
      expect(created.session.title).toBe(SAMPLE_HANDOFF.title);
      expect(created.session.agent?.id).toBe(agentId);

      // Wait for the seeded run to complete
      await waitUntil(() => {
        const events = handle.store.listEvents(created.session.id);
        return events.some((e) => e.event === "run.finished");
      }, 10_000);

      const events = handle.store.listEvents(created.session.id);
      const userMessage = events.find(
        (e) => e.event === "message.created" && (e.data as MessageCreatedEvent).role === "user",
      );
      expect(userMessage).toBeDefined();
      if (!userMessage) throw new Error("Expected seeded user message");
      const userText = (userMessage.data as MessageCreatedEvent).parts
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("");
      expect(userText).toBe(expectedSeed);

      const assistantMessage = events.find(
        (e) =>
          e.event === "message.created" && (e.data as MessageCreatedEvent).role === "assistant",
      );
      expect(assistantMessage).toBeDefined();
      if (!assistantMessage) throw new Error("Expected assistant reply");
      const assistantText = (assistantMessage.data as MessageCreatedEvent).parts
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("");
      expect(assistantText.length).toBeGreaterThan(0);
      if (agentId === "exec-agent") {
        // /bin/cat echoes stdin verbatim, confirming exact seed prompt delivery
        expect(assistantText).toBe(expectedSeed);
      }
    }
  });
});
