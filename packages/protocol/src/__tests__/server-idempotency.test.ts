import { describe, expect, test } from "bun:test";
import { IdempotencyStore } from "@unharness/protocol/server";

const KEY_1 = "01945c90-7a10-7000-8000-000000000001";

describe("scoped idempotency store", () => {
  test("returns original result on retry with canonically identical payload and rejects payload mismatch with 409", async () => {
    const store = new IdempotencyStore();
    let executions = 0;

    const first = await store.execute(
      { deviceId: "dev_1", route: "POST /sessions/main/messages", idempotencyKey: KEY_1 },
      { text: "hello", mode: "steer", nested: { b: 2, a: 1 } },
      async () => {
        executions += 1;
        return { message_id: "msg_01", disposition: "started" };
      },
    );
    expect(first).toEqual({
      status: "executed",
      value: { message_id: "msg_01", disposition: "started" },
    });
    expect(executions).toBe(1);

    // Retry with different key order in JSON payload: JCS canonicalizes identically -> replayed.
    const retry = await store.execute(
      { deviceId: "dev_1", route: "POST /sessions/main/messages", idempotencyKey: KEY_1 },
      { mode: "steer", nested: { a: 1, b: 2 }, text: "hello" },
      async () => {
        executions += 1;
        return { message_id: "msg_02", disposition: "started" };
      },
    );
    expect(retry).toEqual({
      status: "replayed",
      value: { message_id: "msg_01", disposition: "started" },
    });
    expect(executions).toBe(1);

    // Same key on same (device, route) with different payload -> 409 invalid_request.
    const conflict = await store.execute(
      { deviceId: "dev_1", route: "POST /sessions/main/messages", idempotencyKey: KEY_1 },
      { text: "different message", mode: "steer" },
      async () => {
        executions += 1;
        return { message_id: "msg_03", disposition: "started" };
      },
    );
    expect(conflict.status).toBe("conflict");
    if (conflict.status === "conflict") {
      expect(conflict.problem.status).toBe(409);
      expect(conflict.problem.code).toBe("invalid_request");
    }
    expect(executions).toBe(1);
  });

  test("isolates keys per (device_id, route) and coalesces concurrent retries", async () => {
    let now = 1_700_000_000_000;
    const store = new IdempotencyStore({ ttlMs: 1_000, now: () => now });
    let count = 0;

    // Different device with same key executes independently.
    const devA = await store.execute(
      { deviceId: "dev_a", route: "POST /sessions/main/stop", idempotencyKey: KEY_1 },
      { target_id: "run_1" },
      () => ({ stopped: true, run: ++count }),
    );
    const devB = await store.execute(
      { deviceId: "dev_b", route: "POST /sessions/main/stop", idempotencyKey: KEY_1 },
      { target_id: "run_2" },
      () => ({ stopped: true, run: ++count }),
    );
    const otherRoute = await store.execute(
      { deviceId: "dev_a", route: "POST /sessions", idempotencyKey: KEY_1 },
      { title: "New" },
      () => ({ id: "s2", run: ++count }),
    );

    expect(devA.status).toBe("executed");
    expect(devB.status).toBe("executed");
    expect(otherRoute.status).toBe("executed");
    expect(count).toBe(3);

    // Concurrent in-flight retries coalesce; concurrent mismatched payload conflicts.
    let inFlightRuns = 0;
    const scope = {
      deviceId: "dev_c",
      route: "POST /approvals/resolve",
      idempotencyKey: KEY_1,
    };
    const [r1, r2, rConflict] = await Promise.all([
      store.execute(scope, { resolutions: [{ approval_id: "a1" }] }, async () => {
        inFlightRuns += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return { ok: true, run: inFlightRuns };
      }),
      store.execute(scope, { resolutions: [{ approval_id: "a1" }] }, async () => {
        inFlightRuns += 1;
        return { ok: true, run: inFlightRuns };
      }),
      store.execute(scope, { resolutions: [{ approval_id: "a2" }] }, async () => {
        inFlightRuns += 1;
        return { ok: true, run: inFlightRuns };
      }),
    ]);

    expect(inFlightRuns).toBe(1);
    expect(r1).toEqual({ status: "executed", value: { ok: true, run: 1 } });
    expect(r2).toEqual({ status: "replayed", value: { ok: true, run: 1 } });
    expect(rConflict.status).toBe("conflict");

    // Entry expires after TTL.
    now += 1_000;
    const afterExpiry = await store.execute(
      { deviceId: "dev_a", route: "POST /sessions/main/stop", idempotencyKey: KEY_1 },
      { target_id: "run_99" },
      () => ({ stopped: true, fresh: true }),
    );
    expect(afterExpiry).toEqual({ status: "executed", value: { stopped: true, fresh: true } });
  });
});
