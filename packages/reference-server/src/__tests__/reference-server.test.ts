import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type ApprovalRequest,
  type AttentionResponse,
  CARD_ARTIFACT_MIME_TYPE,
  CardArtifactSchema,
  generateUuidV7,
  type HistoryResponse,
  type InfoResponse,
  type ListSessionsResponse,
  parseCardArtifact,
  parseSseStream,
  type RawSseFrame,
  type ResolveApprovalsResponse,
  type SendMessageResponse,
  STRICT_CSP_HEADER,
  type StopResponse,
  USP_BASE_PATH,
  UsageSummaryResponseSchema,
  validateStrictCsp,
} from "@unharness/protocol";
import {
  buildSampleCardArtifact,
  NAMED_SCENARIOS,
  type ReferenceServerHandle,
  runCli,
  type ScenarioName,
  startReferenceServer,
} from "../index";

const activeServers: ReferenceServerHandle[] = [];
const tempDirs: string[] = [];

function makeTempDbPath(name = "ref.sqlite"): string {
  const dir = mkdtempSync(join(tmpdir(), "unharness-ref-server-"));
  tempDirs.push(dir);
  return join(dir, name);
}

function trackServer(handle: ReferenceServerHandle): ReferenceServerHandle {
  activeServers.push(handle);
  return handle;
}

afterEach(() => {
  while (activeServers.length > 0) {
    activeServers.pop()?.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

let uuidCounter = 1;
function nextUuidV7(): string {
  const hex = (uuidCounter++).toString(16).padStart(12, "0");
  return `01945c90-7a10-7000-8000-${hex}`;
}

async function pairBearer(
  handle: ReferenceServerHandle,
  deviceName: string,
  scopes?: ("read" | "send" | "approve")[],
): Promise<{ deviceId: string; token: string }> {
  const link = await handle.mintPairingCode({ scopes });
  const res = await fetch(`${handle.url}${USP_BASE_PATH}/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: link.code,
      device_name: deviceName,
      credential: "bearer",
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { device_id: string; token: string };
  return { deviceId: body.device_id, token: body.token };
}

async function collectSseUntil(
  url: string,
  headers: Record<string, string>,
  predicate: (frames: RawSseFrame[]) => boolean,
  timeoutMs = 5000,
): Promise<RawSseFrame[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const frames: RawSseFrame[] = [];
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    expect(response.status).toBe(200);
    if (response.body === null) {
      throw new Error("SSE response body is null");
    }
    await parseSseStream(
      response.body,
      (frame) => {
        frames.push(frame);
        if (predicate(frames)) {
          controller.abort();
        }
      },
      undefined,
      controller.signal,
    );
  } catch (error) {
    if (!(error instanceof Error && error.name === "AbortError")) {
      throw error;
    }
  } finally {
    clearTimeout(timeout);
  }
  return frames;
}

describe("reference-server auth, pairing, CLI, and SQLite persistence", () => {
  test("binds loopback by default, enforces fail-closed auth/scopes/Origin CSRF, and supports CLI pair/list/revoke", async () => {
    const dbPath = makeTempDbPath();
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        stepDelayMs: 5,
      }),
    );

    expect(handle.hostname).toBe("127.0.0.1");

    // Health endpoint stays intact and unauthenticated
    const healthRes = await fetch(`${handle.url}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; protocol: string };
    expect(health.status).toBe("ok");
    expect(health.protocol).toBe("usp/1");

    // Fail-closed auth on /info
    const unauthInfo = await fetch(`${handle.url}${USP_BASE_PATH}/info`);
    expect(unauthInfo.status).toBe(401);

    // Mint a send-only pairing link via CLI against the same SQLite DB
    const pairOut: string[] = [];
    const pairErr: string[] = [];
    const pairCode = await runCli(
      ["pair", "--db", dbPath, "--scopes", "send", "--url", handle.url, "--json"],
      { stdout: (l) => pairOut.push(l), stderr: (l) => pairErr.push(l) },
    );
    expect(pairCode).toBe(0);
    expect(pairErr).toEqual([]);
    const minted = JSON.parse(pairOut.join("\n")) as {
      url: string;
      code: string;
      scopes: string[];
    };
    expect(minted.url).toBe(`${handle.url}/#pair=${minted.code}`);
    expect(minted.scopes).toEqual(["send"]);

    // Exchange CLI-minted pairing code over HTTP (single-use)
    const pairRes = await fetch(`${handle.url}${USP_BASE_PATH}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: minted.code,
        device_name: "Shortcut",
        credential: "bearer",
      }),
    });
    expect(pairRes.status).toBe(200);
    const sendDevice = (await pairRes.json()) as {
      device_id: string;
      token: string;
      scopes: string[];
    };
    expect(sendDevice.scopes).toEqual(["send"]);

    // Second exchange of same code fails with 401 pairing_invalid
    const replayPair = await fetch(`${handle.url}${USP_BASE_PATH}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: minted.code,
        device_name: "Replay",
        credential: "bearer",
      }),
    });
    expect(replayPair.status).toBe(401);

    // send-only device can read /info and POST /messages, but gets 403 on GET /sessions & POST /approvals/resolve
    const infoRes = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Authorization: `Bearer ${sendDevice.token}` },
    });
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as InfoResponse;
    expect(info.scopes).toEqual(["send"]);
    expect(info.capabilities.push).not.toBe(false);
    if (info.capabilities.push && typeof info.capabilities.push === "object") {
      expect(info.capabilities.push.vapid_public_key.length).toBeGreaterThan(20);
      expect(info.capabilities.push.sealed_previews).toBe(true);
    }

    const forbiddenSessions = await fetch(`${handle.url}${USP_BASE_PATH}/sessions`, {
      headers: { Authorization: `Bearer ${sendDevice.token}` },
    });
    expect(forbiddenSessions.status).toBe(403);

    const forbiddenApprove = await fetch(`${handle.url}${USP_BASE_PATH}/approvals/resolve`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sendDevice.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        resolutions: [
          {
            approval_id: "appr_1",
            option_id: "allow",
            action_hash: `sha256:${"0".repeat(64)}`,
          },
        ],
      }),
    });
    expect(forbiddenApprove.status).toBe(403);

    // Cookie credential omits token from body and enforces exact Origin validation
    // including on POST /pair itself (without consuming the pairing code on rejection).
    const cookieLink = await handle.mintPairingCode();
    const badCookiePairRes = await fetch(`${handle.url}${USP_BASE_PATH}/pair`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://sibling.example.ts.net",
        "Sec-Fetch-Site": "same-site",
      },
      body: JSON.stringify({
        code: cookieLink.code,
        device_name: "Home PWA",
        credential: "cookie",
      }),
    });
    expect(badCookiePairRes.status).toBe(403);

    const cookiePairRes = await fetch(`${handle.url}${USP_BASE_PATH}/pair`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: handle.url,
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({
        code: cookieLink.code,
        device_name: "Home PWA",
        credential: "cookie",
      }),
    });
    expect(cookiePairRes.status).toBe(200);
    const cookieBody = (await cookiePairRes.json()) as { device_id: string; token?: string };
    expect(cookieBody.token).toBeUndefined();
    const setCookie = cookiePairRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookiePair = setCookie.split(";")[0] ?? "";

    // Cookie request from sibling origin is rejected with 403
    const badOriginRes = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Cookie: cookiePair, Origin: "https://sibling.example.ts.net" },
    });
    expect(badOriginRes.status).toBe(403);

    // Cookie request from exact server origin succeeds
    const goodOriginRes = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Cookie: cookiePair, Origin: handle.url },
    });
    expect(goodOriginRes.status).toBe(200);

    // CLI devices list (never includes token_hash) and devices revoke
    const listOut: string[] = [];
    expect(
      await runCli(["devices", "list", "--db", dbPath, "--json"], {
        stdout: (l) => listOut.push(l),
        stderr: () => {},
      }),
    ).toBe(0);
    const listed = JSON.parse(listOut.join("\n")) as {
      devices: Array<Record<string, unknown>>;
    };
    expect(listed.devices).toHaveLength(2);
    for (const dev of listed.devices) {
      expect("token_hash" in dev).toBe(false);
    }

    const revokeOut: string[] = [];
    expect(
      await runCli(["devices", "revoke", sendDevice.device_id, "--db", dbPath, "--json"], {
        stdout: (l) => revokeOut.push(l),
        stderr: () => {},
      }),
    ).toBe(0);
    expect(JSON.parse(revokeOut.join("\n"))).toEqual({
      device_id: sendDevice.device_id,
      revoked: true,
    });

    // Revoked token is immediately rejected
    const revokedInfo = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Authorization: `Bearer ${sendDevice.token}` },
    });
    expect(revokedInfo.status).toBe(401);

    // Self-revoke via DELETE /devices/current
    const selfRevoke = await fetch(`${handle.url}${USP_BASE_PATH}/devices/current`, {
      method: "DELETE",
      headers: { Cookie: cookiePair, Origin: handle.url },
    });
    expect(selfRevoke.status).toBe(204);
    const afterSelfRevoke = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Cookie: cookiePair, Origin: handle.url },
    });
    expect(afterSelfRevoke.status).toBe(401);
  });

  test("persists sessions, events, read_seq, and stable epoch across SQLite restarts", async () => {
    const dbPath = makeTempDbPath("persist.sqlite");
    const first = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        stepDelayMs: 5,
      }),
    );
    const { token } = await pairBearer(first, "Phone");

    // Run a command so durable events advance deterministically
    const cmdRes = await fetch(`${first.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        text: "/new handoff to next restart",
      }),
    });
    expect(cmdRes.status).toBe(202);

    const beforeSessions = (await (
      await fetch(`${first.url}${USP_BASE_PATH}/sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as ListSessionsResponse;
    const beforeMain = beforeSessions.sessions.find((s) => s.id === "main");
    expect(beforeMain).toBeDefined();

    // Advance read cursor
    const readRes = await fetch(`${first.url}${USP_BASE_PATH}/sessions/main/read`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ seq: beforeMain?.last_seq ?? 0 }),
    });
    expect(readRes.status).toBe(200);

    const beforeHistory = (await (
      await fetch(`${first.url}${USP_BASE_PATH}/sessions/main/history?limit=100`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as HistoryResponse;

    first.stop();

    // Restart on the same SQLite DB: same token still works, same epoch & events survive
    const second = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        stepDelayMs: 5,
      }),
    );
    const afterSessions = (await (
      await fetch(`${second.url}${USP_BASE_PATH}/sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as ListSessionsResponse;
    const afterMain = afterSessions.sessions.find((s) => s.id === "main");
    expect(afterMain?.epoch).toBe(beforeMain?.epoch);
    expect(afterMain?.last_seq).toBe(beforeMain?.last_seq);
    expect(afterMain?.read_seq).toBe(beforeMain?.last_seq);

    const afterHistory = (await (
      await fetch(`${second.url}${USP_BASE_PATH}/sessions/main/history?limit=100`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as HistoryResponse;
    expect(afterHistory).toEqual(beforeHistory);
  });
});

describe("reference-server simulation features", () => {
  test("simulates streaming deltas, deep subagents, mid-run steer, queued follow_up cancel (message.updated), commands, markers, artifacts, STT, and idempotency", async () => {
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath: ":memory:",
        stepDelayMs: 25,
      }),
    );
    const { token } = await pairBearer(handle, "Desktop");
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // Start observing session SSE before sending slow deep subagent message
    const streamPromise = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      { Authorization: `Bearer ${token}` },
      (frames) => frames.some((f) => f.event === "run.finished"),
      6000,
    );

    const idemKey = nextUuidV7();
    const sendBody = {
      idempotency_key: idemKey,
      text: "Please run a slow deep subagent with draft artifact",
    };
    const sendRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(sendBody),
    });
    expect(sendRes.status).toBe(202);
    const sent = (await sendRes.json()) as SendMessageResponse;
    expect(sent.disposition).toBe("started");

    // Idempotent retry returns the same message_id; conflicting payload returns 409
    const retryRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(sendBody),
    });
    expect(retryRes.status).toBe(202);
    expect(await retryRes.json()).toEqual(sent);

    const conflictRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ idempotency_key: idemKey, text: "Different payload" }),
    });
    expect(conflictRes.status).toBe(409);

    // Mid-run steer
    const steerRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        text: "Focus only on afternoon conflicts",
        mode: "steer",
      }),
    });
    expect(steerRes.status).toBe(202);
    expect(((await steerRes.json()) as SendMessageResponse).disposition).toBe("steered");

    // Mid-run follow_up queued message, then cancel it via POST /stop -> durable message.updated
    const queueRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        text: "Queued follow-up to cancel",
        mode: "follow_up",
      }),
    });
    expect(queueRes.status).toBe(202);
    const queued = (await queueRes.json()) as SendMessageResponse;
    expect(queued.disposition).toBe("queued");

    const cancelRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/stop`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        target_id: queued.message_id,
      }),
    });
    expect(cancelRes.status).toBe(200);
    const canceled = (await cancelRes.json()) as StopResponse;
    expect(canceled).toEqual({ stopped: true, target_id: queued.message_id });

    // Slash command while run is active -> disposition: "handled" + system reply + context marker
    const cmdRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        text: "/compact",
      }),
    });
    expect(cmdRes.status).toBe(202);
    expect(((await cmdRes.json()) as SendMessageResponse).disposition).toBe("handled");

    const frames = await streamPromise;
    const eventNames = frames.map((f) => f.event);
    expect(eventNames).toContain("thinking.delta");
    expect(eventNames).toContain("text.delta");
    expect(eventNames).toContain("tool.progress");
    expect(eventNames).toContain("subagent.started");
    expect(eventNames).toContain("subagent.completed");
    expect(eventNames).toContain("artifact.created");
    expect(eventNames).toContain("marker.created");
    expect(eventNames).toContain("message.updated");
    expect(eventNames).toContain("run.finished");

    // Verify durable message.updated canceled payload
    const canceledFrame = frames.find((f) => f.event === "message.updated");
    expect(canceledFrame?.id).toBeDefined();
    expect(JSON.parse(canceledFrame?.data ?? "{}")).toMatchObject({
      message_id: queued.message_id,
      status: "canceled",
    });

    // Verify system reply for /compact
    const systemMsg = frames
      .filter((f) => f.event === "message.created")
      .map((f) => JSON.parse(f.data) as { role: string; parts: Array<{ text?: string }> })
      .find((m) => m.role === "system");
    expect(systemMsg?.parts[0]?.text).toContain("Compacted");

    // Verify lazy artifact fetch with ETag + sandbox CSP + 304
    const artifactFrame = frames.find((f) => f.event === "artifact.created");
    const artifactMeta = JSON.parse(artifactFrame?.data ?? "{}") as { artifact_id: string };
    const artRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/artifacts/${artifactMeta.artifact_id}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    expect(artRes.status).toBe(200);
    expect(artRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(artRes.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    const etag = artRes.headers.get("etag") ?? "";
    expect(etag.length).toBeGreaterThan(0);

    const notModRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/artifacts/${artifactMeta.artifact_id}`,
      {
        headers: { Authorization: `Bearer ${token}`, "If-None-Match": etag },
      },
    );
    expect(notModRes.status).toBe(304);

    // Verify mock STT endpoint
    const sttRes = await fetch(`${handle.url}${USP_BASE_PATH}/transcribe`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "audio/webm;codecs=opus",
      },
      body: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    expect(sttRes.status).toBe(200);
    const sttBody = (await sttRes.json()) as { text: string };
    expect(sttBody.text).toContain("calendar conflicts");

    // An advertised STT model is honored; an unlisted one fails closed.
    const sttWithModel = (model: string) =>
      fetch(`${handle.url}${USP_BASE_PATH}/transcribe?model=${encodeURIComponent(model)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "audio/mp4" },
        body: new Uint8Array([1, 2, 3, 4]),
      });
    const fastRes = await sttWithModel("reference/stt-fast");
    expect(fastRes.status).toBe(200);
    expect(((await fastRes.json()) as { text: string }).text).toContain("reference/stt-fast");
    expect((await sttWithModel("reference/unlisted")).status).toBe(400);
  });

  test("executes all three approval models and broadcasts cross-device resolution in approval-race", async () => {
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        scenario: "approval-race",
        stepDelayMs: 10,
      }),
    );

    const devA = await pairBearer(handle, "Phone");
    const devB = await pairBearer(handle, "Desktop");

    const attention = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/attention`, {
        headers: { Authorization: `Bearer ${devA.token}` },
      })
    ).json()) as AttentionResponse;

    expect(attention.pending_approvals).toHaveLength(3);
    const direct = attention.pending_approvals.find(
      (a) => a.approval_id === "appr_direct_01",
    ) as ApprovalRequest;
    const grant = attention.pending_approvals.find(
      (a) => a.approval_id === "appr_grant_01",
    ) as ApprovalRequest;
    const resume = attention.pending_approvals.find(
      (a) => a.approval_id === "appr_resume_01",
    ) as ApprovalRequest;
    expect(direct.host_badge).toBe("home");
    expect(grant.warnings).toContain("CROSS-HOST WARNING");
    expect(resume.run_id).toBe("run_paused_01");

    // Device B watches the backend stream for cross-device approval.resolved broadcasts
    const backendStreamPromise = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/events`,
      { Authorization: `Bearer ${devB.token}` },
      (frames) => frames.filter((f) => f.event === "approval.resolved").length >= 3,
      5000,
    );

    // Device B also watches the session stream to observe all 3 post-approval execution models
    const sessionStreamPromise = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      { Authorization: `Bearer ${devB.token}` },
      (frames) => {
        const completed = frames
          .filter((f) => f.event === "tool.completed")
          .map((f) => JSON.parse(f.data) as { approval_id?: string });
        const finishedRuns = frames
          .filter((f) => f.event === "run.finished")
          .map((f) => JSON.parse(f.data) as { run_id: string });
        return (
          completed.some((t) => t.approval_id === "appr_direct_01") &&
          completed.some((t) => t.approval_id === "appr_grant_01") &&
          finishedRuns.some((r) => r.run_id === "run_paused_01")
        );
      },
      5000,
    );

    // Wrong action_hash returns action_hash_mismatch without consuming the approval
    const badHashRes = await fetch(`${handle.url}${USP_BASE_PATH}/approvals/resolve`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${devA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        resolutions: [
          {
            approval_id: direct.approval_id,
            option_id: "allow",
            action_hash: `sha256:${"f".repeat(64)}`,
          },
        ],
      }),
    });
    expect(badHashRes.status).toBe(200);
    expect(await badHashRes.json()).toEqual({
      results: [{ approval_id: direct.approval_id, status: "action_hash_mismatch" }],
    });

    // Cross-device race on Model 1 (`appr_direct_01`)
    const [raceA, raceB] = await Promise.all([
      fetch(`${handle.url}${USP_BASE_PATH}/approvals/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${devA.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotency_key: nextUuidV7(),
          resolutions: [
            {
              approval_id: direct.approval_id,
              option_id: "allow",
              action_hash: direct.action_hash,
            },
          ],
        }),
      }).then((r) => r.json() as Promise<ResolveApprovalsResponse>),
      fetch(`${handle.url}${USP_BASE_PATH}/approvals/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${devB.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          idempotency_key: nextUuidV7(),
          resolutions: [
            {
              approval_id: direct.approval_id,
              option_id: "allow",
              action_hash: direct.action_hash,
            },
          ],
        }),
      }).then((r) => r.json() as Promise<ResolveApprovalsResponse>),
    ]);
    const statuses = [raceA.results[0]?.status, raceB.results[0]?.status].sort();
    expect(statuses).toEqual(["already_resolved", "resolved"]);

    // Resolve Model 2 (`appr_grant_01`) and Model 3 (`appr_resume_01`) in one batch
    const batchRes = await fetch(`${handle.url}${USP_BASE_PATH}/approvals/resolve`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${devA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        resolutions: [
          {
            approval_id: grant.approval_id,
            option_id: "send",
            action_hash: grant.action_hash,
          },
          {
            approval_id: resume.approval_id,
            option_id: "deploy",
            action_hash: resume.action_hash,
          },
        ],
      }),
    });
    expect(batchRes.status).toBe(200);
    expect(await batchRes.json()).toEqual({
      results: [
        { approval_id: grant.approval_id, status: "resolved" },
        { approval_id: resume.approval_id, status: "resolved" },
      ],
    });

    const [backendFrames, sessionFrames] = await Promise.all([
      backendStreamPromise,
      sessionStreamPromise,
    ]);

    expect(backendFrames.filter((f) => f.event === "approval.resolved")).toHaveLength(3);

    const toolStartedEvents = sessionFrames
      .filter((f) => f.event === "tool.started")
      .map((f) => JSON.parse(f.data) as { approval_id?: string; run_id?: string });

    // Model 1: direct host execution has approval_id and NO run_id
    const directTool = toolStartedEvents.find((t) => t.approval_id === "appr_direct_01");
    expect(directTool).toBeDefined();
    expect(directTool?.run_id).toBeUndefined();

    // Model 2: single-use grant consumed in a retry run and cannot be consumed twice
    const grantTool = toolStartedEvents.find((t) => t.approval_id === "appr_grant_01");
    expect(grantTool?.run_id).toBeDefined();
    const storedGrant = handle.store.getSingleUseGrant("appr_grant_01");
    expect(storedGrant?.consumed).toBe(true);
    expect(
      handle.store.consumeSingleUseGrant(
        "appr_grant_01",
        grant.action_hash,
        new Date().toISOString(),
      ),
    ).toBeNull();

    // Model 3: resumed paused run executes and finishes under `run_paused_01`
    const resumeTool = toolStartedEvents.find((t) => t.approval_id === "appr_resume_01");
    expect(resumeTool?.run_id).toBe("run_paused_01");
  });

  test("POST /approvals/resolve rejects multi-item batches containing an untrusted approval without consuming either item", async () => {
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        scenario: "proactive-briefing",
        stepDelayMs: 5,
      }),
    );
    const dev = await pairBearer(handle, "Phone");
    const sessionId = "main";

    const trusted = await handle.simulator.requestApproval(
      {
        session_id: sessionId,
        approval_id: "appr_trusted_batch_1",
        tool_name: "calendar_block",
        args: { title: "Focus", duration_minutes: 30 },
        title: "Block calendar",
        risk: "normal",
        warnings: [],
        expires_at: "2030-12-14T15:19:00.000Z",
        options: [{ id: "allow", label: "Allow once", kind: "allow_once" }],
      },
      "direct_host",
    );
    const untrusted = await handle.simulator.requestApproval(
      {
        session_id: sessionId,
        approval_id: "appr_untrusted_batch_1",
        tool_name: "calendar_block",
        args: { title: "External invite", duration_minutes: 15 },
        title: "Add invite from email",
        risk: "normal",
        warnings: [],
        provenance: {
          integrity: "untrusted",
          sources: ["mail:vendor@external.example.com"],
        },
        expires_at: "2030-12-14T15:19:00.000Z",
        options: [{ id: "allow", label: "Allow once", kind: "allow_once" }],
      },
      "direct_host",
    );

    const batchRes = await fetch(`${handle.url}${USP_BASE_PATH}/approvals/resolve`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${dev.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        resolutions: [
          {
            approval_id: trusted.approval_id,
            option_id: "allow",
            action_hash: trusted.action_hash,
          },
          {
            approval_id: untrusted.approval_id,
            option_id: "allow",
            action_hash: untrusted.action_hash,
          },
        ],
      }),
    });
    expect(batchRes.status).toBe(400);
    const problem = (await batchRes.json()) as { code: string };
    expect(problem.code).toBe("invalid_request");

    // Neither approval was consumed.
    const attnRes = await fetch(`${handle.url}${USP_BASE_PATH}/attention`, {
      headers: { Authorization: `Bearer ${dev.token}` },
    });
    expect(attnRes.status).toBe(200);
    const attn = (await attnRes.json()) as {
      pending_approvals: Array<{ approval_id: string }>;
    };
    expect(attn.pending_approvals.map((a) => a.approval_id).sort()).toEqual([
      "appr_trusted_batch_1",
      "appr_untrusted_batch_1",
    ]);

    // Single-item resolution of the untrusted approval succeeds individually.
    const singleRes = await fetch(`${handle.url}${USP_BASE_PATH}/approvals/resolve`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${dev.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        resolutions: [
          {
            approval_id: untrusted.approval_id,
            option_id: "allow",
            action_hash: untrusted.action_hash,
          },
        ],
      }),
    });
    expect(singleRes.status).toBe(200);
    expect(await singleRes.json()).toEqual({
      results: [{ approval_id: untrusted.approval_id, status: "resolved" }],
    });
  });

  test("handles cross-device question resolution and 409 question_closed on second answer", async () => {
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        scenario: "proactive-briefing",
        stepDelayMs: 5,
      }),
    );
    const devA = await pairBearer(handle, "Phone");
    const devB = await pairBearer(handle, "Desktop");

    const backendPromise = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/events`,
      { Authorization: `Bearer ${devB.token}` },
      (frames) => frames.some((f) => f.event === "question.resolved"),
      3000,
    );

    // Quick reply without text populates option label
    const answerA = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${devA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        reply_to: "q_pb_01",
        option_ids: ["move_pat"],
      }),
    });
    expect(answerA.status).toBe(202);

    // Second device answering the same question gets 409 question_closed
    const answerB = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${devB.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        reply_to: "q_pb_01",
        option_ids: ["skip_sync"],
      }),
    });
    expect(answerB.status).toBe(409);
    const closedProblem = (await answerB.json()) as { code: string };
    expect(closedProblem.code).toBe("question_closed");

    const backendFrames = await backendPromise;
    const resolvedFrame = backendFrames.find((f) => f.event === "question.resolved");
    expect(JSON.parse(resolvedFrame?.data ?? "{}")).toMatchObject({
      question_id: "q_pb_01",
      status: "answered",
      resolved_by: devA.deviceId,
    });
  });

  test("DELETE /sessions/:id/questions/:question_id withdraws open questions, enforces capability and scopes, and is idempotent", async () => {
    const handle = trackServer(
      await startReferenceServer({ port: 0, scenario: "proactive-briefing", stepDelayMs: 5 }),
    );
    const devA = await pairBearer(handle, "Phone");
    const readOnly = await pairBearer(handle, "Reader", ["read"]);

    const info = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
        headers: { Authorization: `Bearer ${devA.token}` },
      })
    ).json()) as InfoResponse;
    expect(info.capabilities.dismiss_question).toBe(true);

    // Requires send scope in addition to read.
    const forbidden = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/questions/q_pb_01`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${readOnly.token}` },
    });
    expect(forbidden.status).toBe(403);

    // Unknown question returns 404.
    const missing = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/questions/q_missing`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${devA.token}` },
    });
    expect(missing.status).toBe(404);

    const backendPromise = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/events`,
      { Authorization: `Bearer ${devA.token}` },
      (frames) => frames.some((f) => f.event === "question.resolved"),
      3000,
    );

    const dismissed = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/questions/q_pb_01`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${devA.token}` },
    });
    expect(dismissed.status).toBe(204);

    const backendFrames = await backendPromise;
    const resolvedFrame = backendFrames.find((f) => f.event === "question.resolved");
    expect(JSON.parse(resolvedFrame?.data ?? "{}")).toMatchObject({
      question_id: "q_pb_01",
      status: "withdrawn",
      resolved_by: devA.deviceId,
    });

    // Idempotent on repeat DELETE.
    const dismissedAgain = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/questions/q_pb_01`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${devA.token}` },
      },
    );
    expect(dismissedAgain.status).toBe(204);

    // Open questions list is cleared.
    const attention = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/attention`, {
        headers: { Authorization: `Bearer ${devA.token}` },
      })
    ).json()) as AttentionResponse;
    expect(attention.open_questions).toEqual([]);

    // Subsequent answer attempt sees 409 question_closed.
    const answerAfterDismiss = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${devA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        reply_to: "q_pb_01",
        option_ids: ["move_pat"],
      }),
    });
    expect(answerAfterDismiss.status).toBe(409);

    // Returns 501 when dismiss_question capability is disabled.
    const disabledHandle = trackServer(
      await startReferenceServer({
        port: 0,
        scenario: "proactive-briefing",
        capabilities: { dismiss_question: false },
      }),
    );
    const disabledDev = await pairBearer(disabledHandle, "Client");
    const unsupported = await fetch(
      `${disabledHandle.url}${USP_BASE_PATH}/sessions/main/questions/q_pb_01`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${disabledDev.token}` },
      },
    );
    expect(unsupported.status).toBe(501);
  });
});

describe("GET /usage (UNH-105)", () => {
  test("totals, day rows, and session rows equal the run.finished usage emitted in the window", async () => {
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath: ":memory:",
        scenario: "proactive-briefing",
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );
    const user = await pairBearer(handle, "Phone", ["read", "send"]);
    const headers = { Authorization: `Bearer ${user.token}` };

    const [first] = handle.hub.listSessions();
    if (first === undefined) throw new Error("Expected a seeded session");
    const session = handle.hub.getSession(first.id);
    if (session === null) throw new Error("Expected seeded session log");
    handle.simulator.emitUsageRuns(session, [
      {
        input_tokens: 100,
        output_tokens: 40,
        cache_write_tokens: 7,
        cost_usd: 0.02,
        model_id: "m-a",
      },
      { input_tokens: 5, cost_usd: 0.001, model_id: "m-b" },
      {},
    ]);
    // Outside the window: must not be counted.
    handle.simulator.appendDurable(
      session,
      "run.finished",
      { run_id: "run_old", status: "completed", usage: { input_tokens: 9_999, cost_usd: 9 } },
      { ts: new Date(Date.now() - 120 * 86_400_000).toISOString() },
    );

    const res = await fetch(`${handle.url}${USP_BASE_PATH}/usage?days=90`, { headers });
    expect(res.status).toBe(200);
    const summary = UsageSummaryResponseSchema.parse(await res.json());

    const fields = [
      "input_tokens",
      "output_tokens",
      "cache_read_tokens",
      "cache_write_tokens",
      "cost_usd",
    ] as const;
    const expected: Record<string, number> = { runs: 0 };
    for (const stored of handle.store.listSessions()) {
      for (const event of handle.store.listEvents(stored.id)) {
        const day = event.data.ts.slice(0, 10);
        if (event.event !== "run.finished" || day < summary.from || day > summary.to) continue;
        const usage = (event.data as { usage?: Record<string, number> }).usage ?? {};
        expected.runs = (expected.runs ?? 0) + 1;
        for (const field of fields) {
          if (usage[field] !== undefined) expected[field] = (expected[field] ?? 0) + usage[field];
        }
      }
    }
    expect(expected.runs).toBeGreaterThan(3);

    const totals = summary.totals as Record<string, number>;
    expect(totals.runs).toBe(expected.runs);
    expect(totals.requests).toBe(expected.runs);
    for (const field of fields) {
      if (expected[field] === undefined) {
        expect(totals[field]).toBeUndefined();
      } else {
        expect(totals[field]).toBeCloseTo(expected[field], 9);
      }
    }

    expect(summary.days).toHaveLength(90);
    const sessionGroup = summary.groups?.find((g) => g.dimension === "session");
    for (const rows of [summary.days ?? [], sessionGroup?.rows ?? []]) {
      const runs = rows.reduce((acc, row) => acc + (row.runs ?? 0), 0);
      const cost = rows.reduce((acc, row) => acc + (row.cost_usd ?? 0), 0);
      expect(runs).toBe(expected.runs ?? 0);
      expect(cost).toBeCloseTo(expected.cost_usd ?? 0, 9);
    }
    expect(sessionGroup?.rows.find((r) => r.session_id === session.id)?.label).toBe(first.title);
  });
});

describe("named deterministic scenarios", () => {
  test("every named scenario replays identically across independent runs", async () => {
    for (const scenario of NAMED_SCENARIOS) {
      const snap1 = await captureScenarioSnapshot(scenario);
      const snap2 = await captureScenarioSnapshot(scenario);
      expect(snap1).toEqual(snap2);
    }
  });

  test("seeded scenarios stay unchanged over time until seeded work is started", async () => {
    for (const scenario of NAMED_SCENARIOS) {
      const handle = trackServer(await startReferenceServer({ port: 0, scenario }));
      const lastSeqs = () => handle.hub.listSessions().map((s) => [s.id, s.last_seq]);
      const seeded = lastSeqs();
      // Longer than the simulator's 10 ms post-approval delay.
      await Bun.sleep(50);
      expect(lastSeqs()).toEqual(seeded);

      if (scenario === "live-voice") {
        handle.startSeededWork();
        // Runs on a real timer: wait for its three events; the test timeout is the bound.
        while ((handle.hub.getSession("main")?.getLastSeq() ?? 0) < 13) await Bun.sleep(5);
      }
    }
  });

  test("long-thread seeds 2,000 durable events and pages cleanly via history", async () => {
    const handle = trackServer(await startReferenceServer({ port: 0, scenario: "long-thread" }));
    const { token } = await pairBearer(handle, "Perf");

    const sessions = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as ListSessionsResponse;
    const main = sessions.sessions.find((s) => s.id === "main");
    expect(main?.last_seq).toBe(2000);
    expect(main?.unread_count).toBe(1);

    const page1 = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/history?before_seq=2001&limit=50`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as HistoryResponse;
    expect(page1.events).toHaveLength(50);
    expect(page1.has_more).toBe(true);
    expect(page1.events[0]?.data.seq).toBe(1951);
    expect(page1.events[49]?.data.seq).toBe(2000);
  });

  test("offline-resume replays missed events + partial/tool.progress and falls back to snapshot on epoch mismatch", async () => {
    const handle = trackServer(await startReferenceServer({ port: 0, scenario: "offline-resume" }));
    const { token } = await pairBearer(handle, "Phone");

    // 1. Valid Last-Event-ID replays events 11..19 + message.partial + tool.progress + replay.complete
    const replayFrames = await collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      {
        Authorization: `Bearer ${token}`,
        "Last-Event-ID": "ep_offline_resume:10",
      },
      (frames) => frames.some((f) => f.event === "replay.complete"),
      3000,
    );
    expect(replayFrames.some((f) => f.event === "session.snapshot")).toBe(false);
    expect(replayFrames.some((f) => f.event === "message.partial")).toBe(true);
    expect(replayFrames.some((f) => f.event === "tool.progress")).toBe(true);
    expect(replayFrames.at(-1)?.event).toBe("replay.complete");
    const durableReplayed = replayFrames.filter((f) => f.id !== undefined);
    expect(durableReplayed).toHaveLength(9);
    expect(durableReplayed[0]?.id).toBe("ep_offline_resume:11");
    expect(durableReplayed.at(-1)?.id).toBe("ep_offline_resume:19");

    // 2. Stale epoch falls back to session.snapshot + message.partial + tool.progress + replay.complete
    const snapshotFrames = await collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      {
        Authorization: `Bearer ${token}`,
        "Last-Event-ID": "ep_stale_epoch:5",
      },
      (frames) => frames.some((f) => f.event === "replay.complete"),
      3000,
    );
    expect(snapshotFrames[0]?.event).toBe("session.snapshot");
    expect(snapshotFrames[0]?.id).toBe("ep_offline_resume:19");
    expect(snapshotFrames.some((f) => f.event === "message.partial")).toBe(true);
    expect(snapshotFrames.some((f) => f.event === "tool.progress")).toBe(true);
  });

  test("emits and serves a valid declarative card artifact fixture when prompted with 'card'", async () => {
    const sample = buildSampleCardArtifact("art_ref_01");
    expect(CardArtifactSchema.safeParse(sample).success).toBe(true);

    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath: makeTempDbPath("card.sqlite"),
      }),
    );
    const { token } = await pairBearer(handle, "CardDevice");
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const sendRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        idempotency_key: "01945c90-7a10-7000-8000-000000000099",
        text: "Show homelab status card",
      }),
    });
    expect(sendRes.status).toBe(202);

    const frames = await collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      { Authorization: `Bearer ${token}` },
      (list) => list.some((f) => f.event === "run.finished"),
      4000,
    );

    const historyRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/history?limit=50`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const history = (await historyRes.json()) as HistoryResponse;
    const cardEvent = history.events.find(
      (ev) => ev.event === "artifact.created" && (ev.data as { kind?: string }).kind === "card",
    );
    expect(cardEvent).toBeDefined();
    expect(frames.length).toBeGreaterThan(0);

    const meta = cardEvent?.data as {
      artifact_id: string;
      kind: string;
      mime_type: string;
      inline_preview?: string;
    };
    expect(meta.mime_type).toBe(CARD_ARTIFACT_MIME_TYPE);
    expect(meta.inline_preview).toBeDefined();
    expect(parseCardArtifact(meta.inline_preview ?? "").ok).toBe(true);

    const bodyRes = await fetch(`${handle.url}${USP_BASE_PATH}/artifacts/${meta.artifact_id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(bodyRes.status).toBe(200);
    expect(bodyRes.headers.get("content-type")).toContain(CARD_ARTIFACT_MIME_TYPE);
    expect(bodyRes.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    const bodyText = await bodyRes.text();
    expect(parseCardArtifact(bodyText).ok).toBe(true);
  });
});

async function captureScenarioSnapshot(scenario: ScenarioName) {
  const handle = await startReferenceServer({ port: 0, scenario });
  try {
    const { token } = await pairBearer(handle, "DeterminismCheck");
    const headers = { Authorization: `Bearer ${token}` };
    const sessions = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/sessions`, { headers })
    ).json()) as ListSessionsResponse;
    const attention = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/attention`, { headers })
    ).json()) as AttentionResponse;
    const history = (await (
      await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/history?limit=100`, { headers })
    ).json()) as HistoryResponse;
    return { sessions, attention, history };
  } finally {
    handle.stop();
  }
}

describe("same-origin PWA bundle serving", () => {
  const webAppDir = resolve(import.meta.dirname, "../../../../apps/web");
  const webDistDir = resolve(webAppDir, "dist");

  beforeAll(() => {
    if (!existsSync(join(webDistDir, "index.html"))) {
      const build = Bun.spawnSync(["bun", "run", "--cwd", webAppDir, "build"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      if (build.exitCode !== 0) {
        throw new Error(
          `Failed to build apps/web for reference-server test: ${build.stderr.toString()}`,
        );
      }
    }
  });

  test("serves apps/web/dist same-origin at / with strict CSP beside /usp/v1/*", async () => {
    const handle = trackServer(
      await startReferenceServer({ port: 0, dbPath: ":memory:", cookie: { secure: false } }),
    );

    // 1. Root serves built index.html with strict CSP header and no-cache
    const indexRes = await fetch(`${handle.url}/`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(indexRes.headers.get("cache-control")).toBe("no-cache");
    const csp = indexRes.headers.get("content-security-policy") ?? "";
    expect(csp).toBe(STRICT_CSP_HEADER);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(validateStrictCsp(csp)).toEqual({ ok: true, errors: [] });
    expect(indexRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(indexRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(indexRes.headers.get("x-frame-options")).toBe("DENY");
    const html = await indexRes.text();
    expect(html).toContain('<div id="root">');

    // 2. Service worker and manifest served with no-cache and strict CSP
    const swRes = await fetch(`${handle.url}/sw.js`);
    expect(swRes.status).toBe(200);
    expect(swRes.headers.get("cache-control")).toBe("no-cache");
    expect(swRes.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);

    const manifestRes = await fetch(`${handle.url}/manifest.webmanifest`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("content-type")).toBe(
      "application/manifest+json; charset=utf-8",
    );
    expect(manifestRes.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);

    // 3. Built hashed JS asset is served with immutable caching and strict CSP
    const assetMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
    expect(assetMatch?.[1]).toBeTruthy();
    const assetRes = await fetch(`${handle.url}${assetMatch?.[1]}`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(assetRes.headers.get("content-security-policy")).toBe(STRICT_CSP_HEADER);

    // 4. SPA fallback serves index.html; traversal is rejected; /usp/v1/* still returns USP 404/JSON
    const spaRes = await fetch(`${handle.url}/sessions/main`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get("content-type")).toBe("text/html; charset=utf-8");

    const traversalRes = await fetch(`${handle.url}/assets/..%2f..%2fpackage.json`);
    expect(traversalRes.status).toBe(400);

    const unknownUsp = await fetch(`${handle.url}${USP_BASE_PATH}/nonexistent`);
    expect(unknownUsp.status).toBe(404);
    expect(unknownUsp.headers.get("content-type")).toContain("application/problem+json");

    // 5. Same-origin cookie pairing works cleanly beside /
    const minted = await handle.mintPairingCode();
    const pairRes = await fetch(`${handle.url}${USP_BASE_PATH}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: handle.url },
      body: JSON.stringify({
        code: minted.code,
        device_name: "Home PWA",
        credential: "cookie",
      }),
    });
    expect(pairRes.status).toBe(200);
    const setCookie = pairRes.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    const cookiePair = setCookie?.split(";")[0] ?? "";

    const infoRes = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Cookie: cookiePair, Origin: handle.url },
    });
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as InfoResponse;
    expect(info.protocol).toBe("usp/1");
  });

  test("supports disabling static bundle serving with webDistDir: false", async () => {
    const handle = trackServer(
      await startReferenceServer({ port: 0, dbPath: ":memory:", webDistDir: false }),
    );
    const res = await fetch(`${handle.url}/`);
    expect(res.status).toBe(404);
  });
});

describe("DELETE /sessions/:id/messages/:message_id (UNH-55)", () => {
  test("enforces delete_message capability, read+send scopes, uniform role removal, active-queue guard, live sync, snapshot/history omission, and SQLite restart persistence", async () => {
    const dbPath = makeTempDbPath("delete-msg.sqlite");
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );

    const fullUser = await pairBearer(handle, "Phone", ["read", "send", "approve"]);
    const secondDevice = await pairBearer(handle, "Laptop", ["read", "send"]);
    const sendOnly = await pairBearer(handle, "Shortcut", ["send"]);
    const readOnly = await pairBearer(handle, "Monitor", ["read"]);

    // 1. GET /info advertises delete_message capability.
    const infoRes = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Authorization: `Bearer ${fullUser.token}` },
    });
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as InfoResponse;
    expect(info.capabilities.delete_message).toBe(true);

    const session = handle.hub.getSession("main");
    if (!session) throw new Error("Expected default main session");

    // Seed user, assistant, handled command, system, and active-queued messages.
    const userMsg = handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_del_user",
      role: "user",
      origin: "user",
      parts: [{ type: "text", text: "sensitive user text" }],
    });
    const asstMsg = handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_del_asst",
      role: "assistant",
      origin: "user",
      parts: [{ type: "text", text: "noisy assistant reply" }],
    });
    const cmdMsg = handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_del_cmd",
      role: "user",
      origin: "user",
      disposition: "handled",
      parts: [{ type: "text", text: "/status" }],
    });
    const sysMsg = handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_del_sys",
      role: "system",
      origin: "user",
      parts: [{ type: "text", text: "Status: idle" }],
    });
    handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_del_queued",
      role: "user",
      origin: "user",
      disposition: "queued",
      parts: [{ type: "text", text: "queued follow-up" }],
    });
    const baselineSeq = session.getLastSeq();
    const epoch = session.getEpoch();

    // 2. Auth and scope enforcement: unauthenticated 401; send-only and read-only 403 forbidden.
    const unauthRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/messages/msg_del_user`,
      { method: "DELETE" },
    );
    expect(unauthRes.status).toBe(401);

    const sendOnlyRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/messages/msg_del_user`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${sendOnly.token}` },
      },
    );
    expect(sendOnlyRes.status).toBe(403);
    expect(((await sendOnlyRes.json()) as { code: string }).code).toBe("forbidden");

    const readOnlyRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/messages/msg_del_user`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${readOnly.token}` },
      },
    );
    expect(readOnlyRes.status).toBe(403);
    expect(((await readOnlyRes.json()) as { code: string }).code).toBe("forbidden");

    // 3. Unknown session / unknown message -> 404; active queued message -> 409 run_active.
    const badSessRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/missing/messages/msg_del_user`,
      { method: "DELETE", headers: { Authorization: `Bearer ${fullUser.token}` } },
    );
    expect(badSessRes.status).toBe(404);

    const badMsgRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/messages/msg_nonexistent`,
      { method: "DELETE", headers: { Authorization: `Bearer ${fullUser.token}` } },
    );
    expect(badMsgRes.status).toBe(404);

    const queuedRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/messages/msg_del_queued`,
      { method: "DELETE", headers: { Authorization: `Bearer ${fullUser.token}` } },
    );
    expect(queuedRes.status).toBe(409);
    expect(((await queuedRes.json()) as { code: string }).code).toBe("run_active");

    // Once canceled, the queued message can be removed cleanly.
    handle.simulator.appendDurable(session, "message.updated", {
      message_id: "msg_del_queued",
      status: "canceled",
    });

    // 4. Open two live SSE clients to verify cross-device durable message.deleted sync.
    const streamA = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      {
        Authorization: `Bearer ${fullUser.token}`,
        "Last-Event-ID": `${epoch}:${baselineSeq}`,
      },
      (frames) => frames.filter((f) => f.event === "message.deleted").length >= 5,
    );
    const streamB = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      {
        Authorization: `Bearer ${secondDevice.token}`,
        "Last-Event-ID": `${epoch}:${baselineSeq}`,
      },
      (frames) => frames.filter((f) => f.event === "message.deleted").length >= 5,
    );

    // Wait briefly so streams attach before deletions broadcast live.
    await Bun.sleep(25);

    const targetIds = [
      userMsg.data.message_id,
      asstMsg.data.message_id,
      cmdMsg.data.message_id,
      sysMsg.data.message_id,
      "msg_del_queued",
    ];
    for (const id of targetIds) {
      const delRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${secondDevice.token}` },
      });
      expect(delRes.status).toBe(204);
    }

    // Idempotent repeat DELETE returns 204 without appending a duplicate tombstone.
    const seqBeforeRepeat = session.getLastSeq();
    const repeatRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/messages/msg_del_user`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${fullUser.token}` },
      },
    );
    expect(repeatRes.status).toBe(204);
    expect(session.getLastSeq()).toBe(seqBeforeRepeat);

    const [framesA, framesB] = await Promise.all([streamA, streamB]);
    for (const frames of [framesA, framesB]) {
      const deleted = frames.filter((f) => f.event === "message.deleted");
      expect(deleted).toHaveLength(5);
      for (const frame of deleted) {
        expect(frame.id).toBeDefined();
      }
      expect(deleted.map((f) => (JSON.parse(f.data) as { message_id: string }).message_id)).toEqual(
        targetIds,
      );
    }

    // 5. History & cold snapshot omit all deleted message.created payloads while keeping monotonic seq.
    const historyRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/history?limit=100`,
      {
        headers: { Authorization: `Bearer ${fullUser.token}` },
      },
    );
    expect(historyRes.status).toBe(200);
    const history = (await historyRes.json()) as HistoryResponse;
    for (const id of targetIds) {
      expect(
        history.events.some(
          (ev) =>
            ev.event === "message.created" && "message_id" in ev.data && ev.data.message_id === id,
        ),
      ).toBe(false);
      expect(
        history.events.some(
          (ev) =>
            ev.event === "message.deleted" && "message_id" in ev.data && ev.data.message_id === id,
        ),
      ).toBe(true);
    }

    // 6. Restart server against the same SQLite DB: seq, epoch, and omission persist cleanly.
    const lastSeqBeforeRestart = session.getLastSeq();
    handle.stop();
    const restarted = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );

    const snapFrames = await collectSseUntil(
      `${restarted.url}${USP_BASE_PATH}/sessions/main/events`,
      { Authorization: `Bearer ${fullUser.token}` },
      (frames) => frames.some((f) => f.event === "replay.complete"),
    );
    const snapFrame = snapFrames.find((f) => f.event === "session.snapshot");
    expect(snapFrame).toBeDefined();
    const snap = JSON.parse(snapFrame?.data ?? "{}") as {
      epoch: string;
      last_seq: number;
      events: Array<{ event: string; data: { message_id?: string } }>;
    };
    expect(snap.epoch).toBe(epoch);
    expect(snap.last_seq).toBe(lastSeqBeforeRestart);
    for (const id of targetIds) {
      expect(
        snap.events.some((ev) => ev.event === "message.created" && ev.data.message_id === id),
      ).toBe(false);
    }
  });

  test("enforces message_feedback capability, read+send scopes, validation, assistant-only target, deleted 404, live sync, snapshot/history, and SQLite restart persistence", async () => {
    const dbPath = makeTempDbPath("message-feedback.sqlite");
    const handle = trackServer(
      await startReferenceServer({ port: 0, dbPath, stepDelayMs: 5, webDistDir: false }),
    );

    const fullUser = await pairBearer(handle, "Phone", ["read", "send", "approve"]);
    const secondDevice = await pairBearer(handle, "Laptop", ["read", "send"]);
    const sendOnly = await pairBearer(handle, "Shortcut", ["send"]);
    const readOnly = await pairBearer(handle, "Monitor", ["read"]);

    const infoRes = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Authorization: `Bearer ${fullUser.token}` },
    });
    expect(((await infoRes.json()) as InfoResponse).capabilities.message_feedback).toBe(true);

    const session = handle.hub.getSession("main");
    if (!session) throw new Error("Expected default main session");
    handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_fb_asst",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "Morning briefing" }],
    });
    handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_fb_user",
      role: "user",
      origin: "user",
      parts: [{ type: "text", text: "hello" }],
    });
    handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_fb_sys",
      role: "system",
      origin: "user",
      parts: [{ type: "text", text: "Status: idle" }],
    });
    handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_fb_gone",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "removed" }],
    });
    handle.simulator.appendDurable(session, "message.deleted", { message_id: "msg_fb_gone" });
    const baselineSeq = session.getLastSeq();
    const epoch = session.getEpoch();

    const put = (baseUrl: string, token: string | null, id: string, body: unknown, sid = "main") =>
      fetch(`${baseUrl}${USP_BASE_PATH}/sessions/${sid}/messages/${id}/feedback`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    const putMain = (token: string | null, id: string, body: unknown, sid = "main") =>
      put(handle.url, token, id, body, sid);

    expect((await putMain(null, "msg_fb_asst", { rating: "up" })).status).toBe(401);
    for (const token of [sendOnly.token, readOnly.token]) {
      const res = await putMain(token, "msg_fb_asst", { rating: "up" });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("forbidden");
    }
    expect(session.getLastSeq()).toBe(baselineSeq);

    // Validation, target and existence checks.
    for (const bad of [{ rating: "sideways" }, {}, { rating: "up", note: "x".repeat(501) }, "{"]) {
      const res = await putMain(fullUser.token, "msg_fb_asst", bad);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("invalid_request");
    }
    for (const id of ["msg_fb_user", "msg_fb_sys"]) {
      const res = await putMain(fullUser.token, id, { rating: "up" });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("invalid_request");
    }
    for (const [id, sid] of [
      ["msg_nonexistent", "main"],
      ["msg_fb_gone", "main"],
      ["msg_fb_asst", "missing"],
    ] as const) {
      const res = await putMain(fullUser.token, id, { rating: "up" }, sid);
      expect(res.status).toBe(404);
      expect(((await res.json()) as { code: string }).code).toBe("not_found");
    }
    expect(session.getLastSeq()).toBe(baselineSeq);

    // Live sync across devices.
    const streamB = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      { Authorization: `Bearer ${secondDevice.token}`, "Last-Event-ID": `${epoch}:${baselineSeq}` },
      (frames) => frames.filter((f) => f.event === "message.feedback").length >= 4,
    );
    await Bun.sleep(25);

    const upRes = await putMain(fullUser.token, "msg_fb_asst", { rating: "up" });
    expect(upRes.status).toBe(200);
    const downRes = await putMain(fullUser.token, "msg_fb_asst", {
      rating: "down",
      note: "  too long  ",
    });
    expect(downRes.status).toBe(200);
    const downBody = (await downRes.json()) as Record<string, unknown>;
    expect(downBody).toMatchObject({ message_id: "msg_fb_asst", rating: "down", note: "too long" });
    expect(typeof downBody.updated_at).toBe("string");
    const clearRes = await putMain(fullUser.token, "msg_fb_asst", { rating: null, note: "stale" });
    expect(clearRes.status).toBe(200);
    expect(await clearRes.json()).not.toHaveProperty("note");
    // Final state persisted across restart: down + note.
    const finalRes = await putMain(fullUser.token, "msg_fb_asst", {
      rating: "down",
      note: "final",
    });
    expect(finalRes.status).toBe(200);

    const framesB = (await streamB).filter((f) => f.event === "message.feedback");
    expect(framesB.map((f) => JSON.parse(f.data))).toMatchObject([
      { message_id: "msg_fb_asst", rating: "up" },
      { rating: "down", note: "too long" },
      { rating: null },
      { rating: "down", note: "final" },
    ]);
    for (const f of framesB) expect(f.id).toBeDefined();
    expect(JSON.parse(framesB[0]?.data ?? "{}").updated_by).toBeString();
    expect(JSON.parse(framesB[2]?.data ?? "{}")).not.toHaveProperty("note");

    // History includes feedback events (and never for deleted messages).
    const historyRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/main/history?limit=100`,
      { headers: { Authorization: `Bearer ${fullUser.token}` } },
    );
    const history = (await historyRes.json()) as HistoryResponse;
    expect(history.events.filter((e) => e.event === "message.feedback")).toHaveLength(4);

    // Restart: feedback persists and role tracking is rehydrated.
    handle.stop();
    const restarted = trackServer(
      await startReferenceServer({ port: 0, dbPath, stepDelayMs: 5, webDistDir: false }),
    );
    const frames = await collectSseUntil(
      `${restarted.url}${USP_BASE_PATH}/sessions/main/events`,
      { Authorization: `Bearer ${fullUser.token}` },
      (fs) => fs.some((f) => f.event === "replay.complete"),
    );
    const snap = JSON.parse(frames.find((f) => f.event === "session.snapshot")?.data ?? "{}") as {
      events: Array<{ event: string; data: { message_id?: string; rating?: string | null } }>;
    };
    const persisted = snap.events.filter((e) => e.event === "message.feedback");
    expect(persisted).toHaveLength(4);
    expect(persisted[3]?.data).toMatchObject({ message_id: "msg_fb_asst", rating: "down" });

    expect((await put(restarted.url, fullUser.token, "msg_fb_user", { rating: "up" })).status).toBe(
      409,
    );
    expect((await put(restarted.url, fullUser.token, "msg_fb_asst", { rating: "up" })).status).toBe(
      200,
    );
  });

  test("enforces message_resolution capability, scopes, validation, assistant-only target, deleted 404, live sync, snapshot/history, and SQLite restart persistence", async () => {
    const dbPath = makeTempDbPath("message-resolution.sqlite");
    const handle = trackServer(
      await startReferenceServer({ port: 0, dbPath, stepDelayMs: 5, webDistDir: false }),
    );

    const fullUser = await pairBearer(handle, "Phone", ["read", "send", "approve"]);
    const secondDevice = await pairBearer(handle, "Laptop", ["read", "send"]);
    const sendOnly = await pairBearer(handle, "Shortcut", ["send"]);
    const readOnly = await pairBearer(handle, "Monitor", ["read"]);

    const infoRes = await fetch(`${handle.url}${USP_BASE_PATH}/info`, {
      headers: { Authorization: `Bearer ${fullUser.token}` },
    });
    expect(((await infoRes.json()) as InfoResponse).capabilities.message_resolution).toBe(true);

    const session = handle.hub.getSession("main");
    if (!session) throw new Error("Expected default main session");
    handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_res_asst",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "Alert card" }],
    });
    handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_res_user",
      role: "user",
      origin: "user",
      parts: [{ type: "text", text: "hello" }],
    });
    handle.simulator.appendDurable(session, "message.created", {
      message_id: "msg_res_gone",
      role: "assistant",
      origin: "proactive",
      parts: [{ type: "text", text: "removed" }],
    });
    handle.simulator.appendDurable(session, "message.deleted", { message_id: "msg_res_gone" });
    const baselineSeq = session.getLastSeq();
    const epoch = session.getEpoch();

    const put = (baseUrl: string, token: string | null, id: string, body: unknown, sid = "main") =>
      fetch(`${baseUrl}${USP_BASE_PATH}/sessions/${sid}/messages/${id}/resolution`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });

    expect((await put(handle.url, null, "msg_res_asst", { state: "done" })).status).toBe(401);
    for (const token of [sendOnly.token, readOnly.token]) {
      const res = await put(handle.url, token, "msg_res_asst", { state: "done" });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("forbidden");
    }
    for (const bad of [
      { state: "archived" },
      { state: "snoozed" },
      { state: "snoozed", snooze_until: "2020-01-01T00:00:00.000Z" },
      { state: "done", snooze_until: "2099-01-01T00:00:00.000Z" },
      { state: null, snooze_until: "2099-01-01T00:00:00.000Z" },
      {},
      "{",
    ]) {
      const res = await put(handle.url, fullUser.token, "msg_res_asst", bad);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("invalid_request");
    }
    expect((await put(handle.url, fullUser.token, "msg_res_user", { state: "done" })).status).toBe(
      409,
    );
    expect((await put(handle.url, fullUser.token, "msg_res_gone", { state: "done" })).status).toBe(
      404,
    );
    expect((await put(handle.url, fullUser.token, "msg_missing", { state: "done" })).status).toBe(
      404,
    );

    const streamB = collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/main/events`,
      {
        Authorization: `Bearer ${secondDevice.token}`,
        "Last-Event-ID": `${epoch}:${baselineSeq}`,
      },
      (fs) => fs.filter((f) => f.event === "message.resolution").length >= 2,
    );

    const doneRes = await put(handle.url, fullUser.token, "msg_res_asst", { state: "done" });
    expect(doneRes.status).toBe(200);
    expect(await doneRes.json()).toMatchObject({ message_id: "msg_res_asst", state: "done" });

    const reopenRes = await put(handle.url, fullUser.token, "msg_res_asst", { state: null });
    expect(reopenRes.status).toBe(200);
    expect(await reopenRes.json()).toMatchObject({ message_id: "msg_res_asst", state: null });

    const framesB = (await streamB).filter((f) => f.event === "message.resolution");
    expect(framesB).toHaveLength(2);
    expect(JSON.parse(framesB[0]?.data ?? "{}")).toMatchObject({
      message_id: "msg_res_asst",
      state: "done",
    });
    expect(JSON.parse(framesB[1]?.data ?? "{}")).toMatchObject({
      message_id: "msg_res_asst",
      state: null,
    });

    // Snooze until a future timestamp and verify SQLite restart persistence + 501 when disabled.
    const snoozeUntil = new Date(Date.now() + 86_400_000).toISOString();
    const snoozeRes = await put(handle.url, fullUser.token, "msg_res_asst", {
      state: "snoozed",
      snooze_until: snoozeUntil,
    });
    expect(snoozeRes.status).toBe(200);
    expect(await snoozeRes.json()).toMatchObject({
      message_id: "msg_res_asst",
      state: "snoozed",
      snooze_until: snoozeUntil,
    });
    handle.stop();

    const restarted = trackServer(
      await startReferenceServer({ port: 0, dbPath, stepDelayMs: 5, webDistDir: false }),
    );
    const frames = await collectSseUntil(
      `${restarted.url}${USP_BASE_PATH}/sessions/main/events`,
      { Authorization: `Bearer ${fullUser.token}` },
      (fs) => fs.some((f) => f.event === "replay.complete"),
    );
    const snap = JSON.parse(frames.find((f) => f.event === "session.snapshot")?.data ?? "{}") as {
      events: Array<{
        event: string;
        data: { message_id?: string; state?: string | null; snooze_until?: string };
      }>;
    };
    const persisted = snap.events.filter((e) => e.event === "message.resolution");
    expect(persisted).toHaveLength(3);
    expect(persisted[2]?.data).toMatchObject({
      message_id: "msg_res_asst",
      state: "snoozed",
      snooze_until: snoozeUntil,
    });

    const disabledHandle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath: ":memory:",
        stepDelayMs: 5,
        webDistDir: false,
        capabilities: { message_resolution: false },
      }),
    );
    const disabledUser = await pairBearer(disabledHandle, "Phone", ["read", "send"]);
    const disabledRes = await put(disabledHandle.url, disabledUser.token, "msg_any", {
      state: "done",
    });
    expect(disabledRes.status).toBe(501);
    expect(((await disabledRes.json()) as { code: string }).code).toBe("capability_unsupported");
  });

  test("SQLite FTS5 history search indexes messages, artifact titles, and activity summaries, scopes per session, handles punctuation, excludes deleted messages, and respects search: false", async () => {
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath: ":memory:",
        scenario: "long-thread",
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );

    const user = await pairBearer(handle, "Phone", ["read", "send", "approve"]);
    const authHeaders = {
      Authorization: `Bearer ${user.token}`,
      "Content-Type": "application/json",
    };

    // Create a second session so we can verify session-scoped vs cross-session search.
    const createRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ idempotency_key: Bun.randomUUIDv7(), title: "Work Ops" }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { session: { id: string } };
    const workSession = handle.hub.getSession(created.session.id);
    if (!workSession) throw new Error("Expected work session");

    handle.simulator.appendDurable(workSession, "message.created", {
      message_id: "msg_work_1",
      role: "assistant",
      origin: "user",
      parts: [{ type: "text", text: "Quarterly aurora-telemetry rollout complete." }],
    });
    handle.simulator.appendDurable(workSession, "artifact.created", {
      artifact_id: "art_work_1",
      message_id: "msg_work_1",
      kind: "markdown",
      title: "Nebula Audit Report",
      mime_type: "text/markdown",
      byte_size: 42,
    });
    handle.simulator.appendDurable(workSession, "tool.completed", {
      tool_call_id: "tc_work_1",
      status: "ok",
      summary: "Indexed zephyr-cluster metrics across 4 nodes",
    });

    // Search old match in long-thread (item #5 is far older than the 100-event snapshot)
    const oldRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/search`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ query: "item #5" }),
    });
    expect(oldRes.status).toBe(200);
    const oldBody = (await oldRes.json()) as {
      matches: Array<{ session_id: string; seq: number; kind: string; snippet: string }>;
    };
    expect(oldBody.matches.length).toBeGreaterThanOrEqual(1);
    expect(oldBody.matches.every((m) => m.session_id === "main")).toBe(true);
    expect(oldBody.matches.some((m) => m.seq <= 50)).toBe(true);

    // Artifact title + activity summary + hyphenated query safety
    const artRes = await fetch(`${handle.url}${USP_BASE_PATH}/search`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ query: "Nebula Audit" }),
    });
    expect(artRes.status).toBe(200);
    const artBody = (await artRes.json()) as {
      matches: Array<{ session_id: string; kind: string; artifact_id?: string }>;
    };
    expect(
      artBody.matches.some(
        (m) =>
          m.session_id === workSession.id &&
          m.kind === "artifact" &&
          m.artifact_id === "art_work_1",
      ),
    ).toBe(true);

    const actRes = await fetch(`${handle.url}${USP_BASE_PATH}/search`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ query: "zephyr-cluster" }),
    });
    expect(actRes.status).toBe(200);
    const actBody = (await actRes.json()) as {
      matches: Array<{ session_id: string; kind: string }>;
    };
    expect(
      actBody.matches.some((m) => m.session_id === workSession.id && m.kind === "activity"),
    ).toBe(true);

    // Punctuation-only query does not 500
    const punctRes = await fetch(`${handle.url}${USP_BASE_PATH}/search`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ query: "!!!" }),
    });
    expect(punctRes.status).toBe(200);
    expect(((await punctRes.json()) as { matches: unknown[] }).matches).toEqual([]);

    // Deleting msg_work_1 removes both the message and its attached artifact from search
    const delRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/${encodeURIComponent(workSession.id)}/messages/msg_work_1`,
      { method: "DELETE", headers: { Authorization: `Bearer ${user.token}` } },
    );
    expect(delRes.status).toBe(204);
    const afterDelMsg = await fetch(`${handle.url}${USP_BASE_PATH}/search`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ query: "aurora-telemetry" }),
    });
    expect(((await afterDelMsg.json()) as { matches: unknown[] }).matches).toEqual([]);
    const afterDelArt = await fetch(`${handle.url}${USP_BASE_PATH}/search`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ query: "Nebula Audit" }),
    });
    expect(((await afterDelArt.json()) as { matches: unknown[] }).matches).toEqual([]);

    // Capability disabled -> capabilities.search === false and 501 capability_unsupported
    const disabled = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath: ":memory:",
        search: false,
        webDistDir: false,
      }),
    );
    const disabledUser = await pairBearer(disabled, "Phone", ["read"]);
    const disabledInfo = (await (
      await fetch(`${disabled.url}${USP_BASE_PATH}/info`, {
        headers: { Authorization: `Bearer ${disabledUser.token}` },
      })
    ).json()) as InfoResponse;
    expect(disabledInfo.capabilities.search).toBe(false);

    const unsupportedRes = await fetch(`${disabled.url}${USP_BASE_PATH}/search`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${disabledUser.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: "hello" }),
    });
    expect(unsupportedRes.status).toBe(501);
  });
});

describe("Session lifecycle and multi-agent scenario (UNH-77)", () => {
  test("multi-agent scenario supports declared options, per-session capabilities/commands, archive cleanup, and SQLite persistence", async () => {
    const dbPath = makeTempDbPath("multi-agent.sqlite");
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        scenario: "multi-agent",
        stepDelayMs: 40,
        webDistDir: false,
      }),
    );

    const user = await pairBearer(handle, "Multi-Agent Tester");
    const authHeaders = {
      Authorization: `Bearer ${user.token}`,
      "Content-Type": "application/json",
    };

    // Info advertises structured create_session, rename_session, archive_session
    const infoRes = await fetch(`${handle.url}${USP_BASE_PATH}/info`, { headers: authHeaders });
    const info = (await infoRes.json()) as InfoResponse;
    expect(typeof info.capabilities.create_session).toBe("object");
    expect(info.capabilities.rename_session).toBe(true);
    expect(info.capabilities.archive_session).toBe(true);

    // Per-session commands: /review is handled on claude-unharness, /diff on main
    const reviewRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/claude-unharness/messages`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ idempotency_key: nextUuidV7(), text: "/review" }),
      },
    );
    expect(reviewRes.status).toBe(202);
    expect(((await reviewRes.json()) as SendMessageResponse).disposition).toBe("handled");

    // Per-session capabilities: claude-unharness cannot steer during active run
    const startRun = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/claude-unharness/messages`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ idempotency_key: nextUuidV7(), text: "deep work" }),
      },
    );
    expect(startRun.status).toBe(202);

    const steerReject = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/claude-unharness/messages`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          idempotency_key: nextUuidV7(),
          text: "try to steer",
          mode: "steer",
        }),
      },
    );
    expect(steerReject.status).toBe(409);

    // Create a session with declared agent_id, context_id, options, and initial_message
    const createRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        idempotency_key: nextUuidV7(),
        title: "Ops Triage",
        agent_id: "claude",
        context_id: "homelab",
        initial_message: "Check NAS health",
        options: { model: "opus", fast: true },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      session: {
        id: string;
        title: string;
        agent?: { id: string; label: string };
        context?: Array<{ kind: string; value: string }>;
        capabilities?: { steer?: boolean };
        last_seq: number;
      };
    };
    expect(created.session.title).toBe("Ops Triage");
    expect(created.session.agent).toEqual({ id: "claude", label: "Claude Code" });
    expect(created.session.context?.some((c) => c.value === "acme/homelab")).toBe(true);
    expect(created.session.capabilities?.steer).toBe(false);
    expect(created.session.last_seq).toBeGreaterThan(0);

    // Add a pending approval and open question to the new session, then archive it
    const targetSession = handle.hub.getSession(created.session.id);
    if (!targetSession) {
      throw new Error(`Expected created session ${created.session.id} in hub`);
    }
    await handle.simulator.requestApproval(
      {
        session_id: created.session.id,
        tool_name: "restart_service",
        args: { service: "caddy" },
        title: "Restart caddy",
        risk: "normal",
        warnings: [],
        expires_at: "2030-12-14T15:19:00.000Z",
        options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
      },
      "direct_host",
    );
    handle.simulator.requestQuestion(targetSession, {
      prompt: "Proceed with reboot?",
      options: [{ id: "yes", label: "Yes" }],
      allow_text: false,
    });

    const archiveRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/${encodeURIComponent(created.session.id)}/archive`,
      { method: "POST", headers: authHeaders },
    );
    expect(archiveRes.status).toBe(200);
    const archived = (await archiveRes.json()) as {
      session: {
        archived?: boolean;
        archived_at?: string;
        unread_count: number;
        pending_approvals: number;
        open_questions: number;
      };
    };
    expect(archived.session.archived).toBe(true);
    expect(archived.session.archived_at).toBeDefined();
    expect(archived.session.unread_count).toBe(0);
    expect(archived.session.pending_approvals).toBe(0);
    expect(archived.session.open_questions).toBe(0);

    // Rename persists across SQLite restart
    const renameRes = await fetch(
      `${handle.url}${USP_BASE_PATH}/sessions/${encodeURIComponent(created.session.id)}`,
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ title: "Ops Triage (Archived)" }),
      },
    );
    expect(renameRes.status).toBe(200);

    handle.stop();
    const restarted = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        scenario: "multi-agent",
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );

    const listRes = await fetch(`${restarted.url}${USP_BASE_PATH}/sessions`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    const list = (await listRes.json()) as ListSessionsResponse;
    const restoredRow = list.sessions.find((s) => s.id === created.session.id);
    expect(restoredRow?.title).toBe("Ops Triage (Archived)");
    expect(restoredRow?.archived).toBe(true);
    expect(restoredRow?.agent).toEqual({ id: "claude", label: "Claude Code" });
    expect(restoredRow?.capabilities?.steer).toBe(false);
  });

  test("multi-agent scenario emits plan creation, updates, mid-run rewrite, removal, and restores plans from snapshot", async () => {
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath: ":memory:",
        scenario: "multi-agent",
        stepDelayMs: 10,
        webDistDir: false,
      }),
    );

    const user = await pairBearer(handle, "Plan Test Device", ["read", "send"]);
    const authHeaders = {
      Authorization: `Bearer ${user.token}`,
      "Content-Type": "application/json",
    };

    // 1. Seeded plan on claude-unharness restores from session.snapshot with zero replayed plan.updated frames
    const claudeFrames = await collectSseUntil(
      `${handle.url}${USP_BASE_PATH}/sessions/claude-unharness/events`,
      { Authorization: `Bearer ${user.token}` },
      (frames) => frames.some((f) => f.event === "replay.complete"),
    );
    const claudeSnapFrame = claudeFrames.find((f) => f.event === "session.snapshot");
    if (!claudeSnapFrame) throw new Error("Expected session.snapshot frame");
    const claudeSnap = JSON.parse(claudeSnapFrame.data) as {
      plan?: { plan_id: string; entries: Array<{ status: string }> };
    };
    expect(claudeSnap.plan?.plan_id).toBe("plan_ma_claude_01");
    expect(claudeSnap.plan?.entries).toHaveLength(4);
    expect(claudeFrames.filter((f) => f.event === "plan.updated")).toHaveLength(0);

    // 2. Live run on main emits create (5 entries) -> updates -> mid-run rewrite (4 entries) -> completion -> plan.removed
    const controller = new AbortController();
    const res = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/events`, {
      headers: { Authorization: `Bearer ${user.token}`, Accept: "text/event-stream" },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);

    const planUpdates: Array<{
      id?: string;
      plan_id: string;
      entries: Array<{ id?: string; status: string }>;
    }> = [];
    const planRemovals: Array<{ id?: string; plan_id?: string }> = [];
    let replayReady = false;
    let runDone = false;

    const body = res.body;
    if (!body) throw new Error("Expected SSE response body");

    const streamDone = (async () => {
      try {
        await parseSseStream(
          body,
          (frame) => {
            if (frame.event === "replay.complete") {
              replayReady = true;
            } else if (frame.event === "plan.updated") {
              const parsed = JSON.parse(frame.data) as {
                plan_id: string;
                entries: Array<{ id?: string; status: string }>;
              };
              planUpdates.push({ id: frame.id, ...parsed });
            } else if (frame.event === "plan.removed") {
              const parsed = JSON.parse(frame.data) as { plan_id?: string };
              planRemovals.push({ id: frame.id, ...parsed });
            } else if (frame.event === "run.finished") {
              runDone = true;
              controller.abort();
            }
          },
          undefined,
          controller.signal,
        );
      } catch {
        // Expected on abort
      }
    })();

    while (!replayReady) {
      await Bun.sleep(5);
    }

    const sendRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ idempotency_key: nextUuidV7(), text: "Run plan lifecycle" }),
    });
    expect(sendRes.status).toBe(202);

    await streamDone;
    expect(runDone).toBe(true);
    // Create + progress updates + mid-run rewrite (5 -> 4 entries) + completion
    expect(planUpdates.length).toBeGreaterThanOrEqual(5);
    expect(planUpdates.every((u) => u.id === undefined)).toBe(true);
    expect(planUpdates[0]?.entries).toHaveLength(5);
    expect(planUpdates.some((u) => u.entries.length === 4 && u.entries[2]?.id === "s3_rev")).toBe(
      true,
    );
    expect(
      planUpdates[planUpdates.length - 1]?.entries.every((e) => e.status === "completed"),
    ).toBe(true);
    expect(planRemovals).toHaveLength(1);
    expect(planRemovals[0]?.id).toBeUndefined();
  });
});

describe("Session options on multi-agent scenario (UNH-78)", () => {
  test("supports dependent options, mid-run mutability enforcement, server-initiated model fallback, and SQLite persistence", async () => {
    const dbPath = makeTempDbPath("session-options.sqlite");
    const handle = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        scenario: "multi-agent",
        stepDelayMs: 30,
        webDistDir: false,
      }),
    );

    const minted = await handle.mintPairingCode({ scopes: ["read", "send"] });
    const pairRes = await fetch(`${handle.url}${USP_BASE_PATH}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: minted.code,
        device_name: "Options Test",
        credential: "bearer",
      }),
    });
    const { token } = (await pairRes.json()) as { token: string };
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // 1. Dependent options: switching model to opus updates effort choices to include max
    const opusRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/options/model`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ value: "opus" }),
    });
    expect(opusRes.status).toBe(200);
    const opusBody = (await opusRes.json()) as {
      options: Array<{ id: string; value: unknown; choices?: Array<{ value: string }> }>;
    };
    const opusEffort = opusBody.options.find((o) => o.id === "effort");
    expect(opusEffort?.choices?.map((c) => c.value)).toEqual(["medium", "high", "max"]);

    const maxRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/options/effort`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ value: "max" }),
    });
    expect(maxRes.status).toBe(200);

    // Switching model to haiku narrows effort choices and coerces "max" -> "low"
    const haikuRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/options/model`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ value: "haiku" }),
    });
    expect(haikuRes.status).toBe(200);
    const haikuBody = (await haikuRes.json()) as {
      options: Array<{ id: string; value: unknown; choices?: Array<{ value: string }> }>;
    };
    const haikuEffort = haikuBody.options.find((o) => o.id === "effort");
    expect(haikuEffort?.choices?.map((c) => c.value)).toEqual(["low", "medium"]);
    expect(haikuEffort?.value).toBe("low");

    // 2. Mid-run mutability: start a slow run; mutable_during_run=false ("mode") -> 409 run_active, while "fast" -> 200
    const slowRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ idempotency_key: generateUuidV7(), text: "slow run check" }),
    });
    expect(slowRes.status).toBe(202);

    const lockedRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/options/mode`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ value: "plan" }),
    });
    expect(lockedRes.status).toBe(409);
    const lockedProblem = (await lockedRes.json()) as { code: string };
    expect(lockedProblem.code).toBe("run_active");

    const fastRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/options/fast`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ value: true }),
    });
    expect(fastRes.status).toBe(200);

    // Stop slow run cleanly
    await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/stop`, {
      method: "POST",
      headers,
      body: JSON.stringify({ idempotency_key: generateUuidV7() }),
    });

    // 3. Server-initiated mid-run model fallback emits non-durable session.options.updated with changed_by="backend"
    const controller = new AbortController();
    const sseRes = await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/events`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.body).not.toBeNull();
    if (sseRes.body === null) {
      throw new Error("Expected SSE response body");
    }
    const fallbackEvents: Array<{
      changed_by?: string;
      reason?: string;
      options: Array<{ id: string; value: unknown }>;
    }> = [];
    const readerDone = parseSseStream(sseRes.body, (frame) => {
      if (frame.event === "session.options.updated") {
        const parsed = JSON.parse(frame.data) as {
          changed_by?: string;
          reason?: string;
          options: Array<{ id: string; value: unknown }>;
        };
        fallbackEvents.push(parsed);
        if (parsed.changed_by === "backend") {
          controller.abort();
        }
      }
    }).catch(() => {});

    await fetch(`${handle.url}${USP_BASE_PATH}/sessions/main/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ idempotency_key: generateUuidV7(), text: "trigger fallback now" }),
    });
    await readerDone;

    const backendUpdate = fallbackEvents.find((ev) => ev.changed_by === "backend");
    expect(backendUpdate).toBeDefined();
    expect(backendUpdate?.reason).toContain("Sonnet 4");
    expect(backendUpdate?.options.find((o) => o.id === "model")?.value).toBe("sonnet");

    // 4. SQLite persistence across restart
    handle.stop();
    const restarted = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        scenario: "multi-agent",
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );
    const afterRestart = await fetch(`${restarted.url}${USP_BASE_PATH}/sessions/main/options`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(afterRestart.status).toBe(200);
    const persisted = (await afterRestart.json()) as {
      options: Array<{ id: string; value: unknown }>;
    };
    expect(persisted.options.find((o) => o.id === "model")?.value).toBe("sonnet");
    expect(persisted.options.find((o) => o.id === "fast")?.value).toBe(true);
  });

  test("durable sessions are decoupled from default, reject archive/delete with 409, and persist across SQLite restarts (UNH-89)", async () => {
    // 1. proactive-briefing exposes two durable sessions (main: default+durable, alerts: durable only)
    const dir = mkdtempSync(join(tmpdir(), "unh-durable-sqlite-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "durable.sqlite");

    const proactive = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        scenario: "proactive-briefing",
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );
    const { token } = await pairBearer(proactive, "Durable Test");
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const listRes = await fetch(`${proactive.url}${USP_BASE_PATH}/sessions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      sessions: Array<{ id: string; default?: boolean; durable?: boolean }>;
    };
    expect(list.sessions.find((s) => s.id === "main")?.durable).toBe(true);
    expect(list.sessions.find((s) => s.id === "alerts")?.durable).toBe(true);
    expect(list.sessions.find((s) => s.id === "alerts")?.default).toBeUndefined();

    // Archiving and deleting a non-default durable session both fail with 409 invalid_request
    const archiveAlerts = await fetch(`${proactive.url}${USP_BASE_PATH}/sessions/alerts/archive`, {
      method: "POST",
      headers,
    });
    expect(archiveAlerts.status).toBe(409);
    const deleteAlerts = await fetch(`${proactive.url}${USP_BASE_PATH}/sessions/alerts`, {
      method: "DELETE",
      headers,
    });
    expect(deleteAlerts.status).toBe(409);

    // Durable flag persists across SQLite restart
    proactive.stop();
    const restarted = trackServer(
      await startReferenceServer({
        port: 0,
        dbPath,
        scenario: "proactive-briefing",
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );
    const afterRestart = await fetch(`${restarted.url}${USP_BASE_PATH}/sessions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const persisted = (await afterRestart.json()) as {
      sessions: Array<{ id: string; durable?: boolean }>;
    };
    expect(persisted.sessions.find((s) => s.id === "main")?.durable).toBe(true);
    expect(persisted.sessions.find((s) => s.id === "alerts")?.durable).toBe(true);

    // 2. multi-agent default:true session is NOT durable and CAN be archived & restored
    const multiAgent = trackServer(
      await startReferenceServer({
        port: 0,
        scenario: "multi-agent",
        stepDelayMs: 5,
        webDistDir: false,
      }),
    );
    const { token: maToken } = await pairBearer(multiAgent, "Multi-Agent Test");
    const maHeaders = { Authorization: `Bearer ${maToken}`, "Content-Type": "application/json" };
    const maArchive = await fetch(`${multiAgent.url}${USP_BASE_PATH}/sessions/main/archive`, {
      method: "POST",
      headers: maHeaders,
    });
    expect(maArchive.status).toBe(200);
    const maRestore = await fetch(`${multiAgent.url}${USP_BASE_PATH}/sessions/main/restore`, {
      method: "POST",
      headers: maHeaders,
    });
    expect(maRestore.status).toBe(200);
  });
});
