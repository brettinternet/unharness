import { SessionSnapshotEventSchema } from "../../schemas/events";
import {
  type SessionOption,
  SessionOptionsResponseSchema,
  SessionOptionsUpdatedEventSchema,
  type SessionOptionValue,
} from "../../schemas/session-model";
import {
  assert,
  assertProblem,
  CheckSkipError,
  type ConformanceContext,
  openCollectedStream,
  parseFrameJson,
} from "../context";

function pickAlternateOptionMutation(options: readonly SessionOption[]): {
  option: SessionOption;
  nextValue: SessionOptionValue;
  originalValue: SessionOptionValue;
} | null {
  for (const opt of options) {
    if (opt.type === "select") {
      const alternate = opt.choices.find((choice) => choice.value !== opt.value);
      if (alternate !== undefined) {
        return { option: opt, nextValue: alternate.value, originalValue: opt.value };
      }
    } else if (opt.type === "boolean") {
      return { option: opt, nextValue: !opt.value, originalValue: opt.value };
    }
  }
  return null;
}

export async function runSessionOptionsChecks(ctx: ConformanceContext): Promise<void> {
  const encodedSession = encodeURIComponent(ctx.sessionId);
  const optionsPath = `/sessions/${encodedSession}/options`;
  const supported = ctx.info?.capabilities.session_options === true;

  await ctx.recordCheck(
    "session_options.capability_gating",
    "Session options routes are capability-gated (501 capability_unsupported when unadvertised)",
    async () => {
      if (supported) {
        return "session_options capability advertised";
      }
      const getRes = await fetch(ctx.apiUrl(optionsPath), {
        headers: ctx.bearerHeaders(),
      });
      await assertProblem(getRes, 501, "capability_unsupported", "GET /options when unsupported");

      const putRes = await fetch(ctx.apiUrl(`${optionsPath}/model`), {
        method: "PUT",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ value: "sonnet" }),
      });
      await assertProblem(
        putRes,
        501,
        "capability_unsupported",
        "PUT /options/:id when unsupported",
      );

      return "GET/PUT /sessions/:id/options return 501 capability_unsupported";
    },
  );

  await ctx.recordCheck(
    "session_options.contract",
    "Session options enforce auth, scopes, 404/400 validation, full-list PUT response, and live session.options.updated across connected devices",
    async () => {
      if (!supported) {
        throw new CheckSkipError("Backend does not advertise session_options capability");
      }

      // 1. Unauthenticated fail-closed 401
      const unauthGet = await fetch(ctx.apiUrl(optionsPath));
      await assertProblem(unauthGet, 401, "unauthorized", "unauthenticated GET /options");

      const unauthPut = await fetch(ctx.apiUrl(`${optionsPath}/model`), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "sonnet" }),
      });
      await assertProblem(unauthPut, 401, "unauthorized", "unauthenticated PUT /options/:id");

      // 2. Read current options via GET /sessions/:id/options
      const getRes = await fetch(ctx.apiUrl(optionsPath), {
        headers: ctx.bearerHeaders(),
      });
      assert(getRes.status === 200, `GET ${optionsPath} returned HTTP ${getRes.status}`);
      const initial = SessionOptionsResponseSchema.parse(await getRes.json());

      // 3. Unknown session & unknown option -> 404 not_found
      const missingSessionRes = await fetch(
        ctx.apiUrl("/sessions/__conformance_missing_session__/options"),
        { headers: ctx.bearerHeaders() },
      );
      await assertProblem(missingSessionRes, 404, "not_found", "GET /options unknown session");

      const missingOptionRes = await fetch(
        ctx.apiUrl(`${optionsPath}/__conformance_missing_option__`),
        {
          method: "PUT",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ value: "invalid" }),
        },
      );
      await assertProblem(missingOptionRes, 404, "not_found", "PUT unknown option");

      // 4. Scope enforcement (read for GET, send for PUT)
      const verifiedScopes: string[] = [];
      if (ctx.readOnlyToken !== null) {
        const roGet = await fetch(ctx.apiUrl(optionsPath), {
          headers: { Authorization: `Bearer ${ctx.readOnlyToken}` },
        });
        assert(roGet.status === 200, `read-only GET /options returned HTTP ${roGet.status}`);
        const targetId = initial.options[0]?.id ?? "model";
        const roPut = await fetch(ctx.apiUrl(`${optionsPath}/${encodeURIComponent(targetId)}`), {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${ctx.readOnlyToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ value: initial.options[0]?.value ?? "x" }),
        });
        await assertProblem(roPut, 403, "forbidden", "read-only PUT /options/:id");
        verifiedScopes.push("read-only");
      }
      if (ctx.sendOnlyToken !== null) {
        const soGet = await fetch(ctx.apiUrl(optionsPath), {
          headers: { Authorization: `Bearer ${ctx.sendOnlyToken}` },
        });
        await assertProblem(soGet, 403, "forbidden", "send-only GET /options");
        verifiedScopes.push("send-only");
      }

      // 5. Invalid value validation (400 invalid_request)
      const selectOpt = initial.options.find((opt) => opt.type === "select");
      if (selectOpt !== undefined) {
        const unlistedRes = await fetch(
          ctx.apiUrl(`${optionsPath}/${encodeURIComponent(selectOpt.id)}`),
          {
            method: "PUT",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ value: "__conformance_unlisted_choice__" }),
          },
        );
        await assertProblem(unlistedRes, 400, "invalid_request", "PUT unlisted select choice");

        const wrongTypeRes = await fetch(
          ctx.apiUrl(`${optionsPath}/${encodeURIComponent(selectOpt.id)}`),
          {
            method: "PUT",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ value: true }),
          },
        );
        await assertProblem(wrongTypeRes, 400, "invalid_request", "PUT boolean for select option");
      }

      const boolOpt = initial.options.find((opt) => opt.type === "boolean");
      if (boolOpt !== undefined) {
        const wrongBoolRes = await fetch(
          ctx.apiUrl(`${optionsPath}/${encodeURIComponent(boolOpt.id)}`),
          {
            method: "PUT",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ value: "not-a-boolean" }),
          },
        );
        await assertProblem(wrongBoolRes, 400, "invalid_request", "PUT string for boolean option");
      }

      // 6. Full-list PUT response + live session.options.updated on multiple connected devices
      const mutation = pickAlternateOptionMutation(initial.options);
      if (mutation === null) {
        return `GET/404/400/scopes(${verifiedScopes.join(",") || "none"}) passed (no mutable option with alternate value)`;
      }

      const deviceA = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );
      const deviceB = await openCollectedStream(
        ctx.apiUrl(`/sessions/${encodedSession}/events`),
        ctx.bearerHeaders(),
        ctx.timeoutMs,
      );

      try {
        const snapA = await deviceA.waitFor(
          (f) => f.event === "session.snapshot",
          "device A session.snapshot",
        );
        const parsedSnapA = SessionSnapshotEventSchema.parse(parseFrameJson(snapA));
        assert(
          parsedSnapA.options !== undefined &&
            parsedSnapA.options.length === initial.options.length,
          "session.snapshot.options should include declared session options",
        );
        await deviceA.waitFor((f) => f.event === "replay.complete", "device A replay.complete");
        await deviceB.waitFor((f) => f.event === "replay.complete", "device B replay.complete");

        const startA = deviceA.frames.length;
        const startB = deviceB.frames.length;

        const putRes = await fetch(
          ctx.apiUrl(`${optionsPath}/${encodeURIComponent(mutation.option.id)}`),
          {
            method: "PUT",
            headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ value: mutation.nextValue }),
          },
        );
        assert(putRes.status === 200, `PUT option returned HTTP ${putRes.status}`);
        const updatedBody = SessionOptionsResponseSchema.parse(await putRes.json());
        assert(
          updatedBody.options.length >= initial.options.length,
          "PUT /options/:id must return the full updated options list",
        );
        const updatedTarget = updatedBody.options.find((opt) => opt.id === mutation.option.id);
        assert(
          updatedTarget !== undefined && updatedTarget.value === mutation.nextValue,
          `PUT response did not reflect updated value for "${mutation.option.id}"`,
        );

        const matchUpdated = (
          frames: typeof deviceA.frames,
          start: number,
          frame: (typeof deviceA.frames)[number],
        ) => {
          if (frames.indexOf(frame) < start || frame.event !== "session.options.updated") {
            return false;
          }
          const parsed = SessionOptionsUpdatedEventSchema.safeParse(parseFrameJson(frame));
          if (!parsed.success) return false;
          const opt = parsed.data.options.find((o) => o.id === mutation.option.id);
          return opt?.value === mutation.nextValue;
        };

        const frameA = await deviceA.waitFor(
          (f) => matchUpdated(deviceA.frames, startA, f),
          "device A session.options.updated",
        );
        const frameB = await deviceB.waitFor(
          (f) => matchUpdated(deviceB.frames, startB, f),
          "device B session.options.updated",
        );

        assert(
          frameA.id === undefined && frameB.id === undefined,
          "session.options.updated must be non-durable (no SSE id / seq)",
        );

        // Restore original option value so subsequent checks observe clean state
        await fetch(ctx.apiUrl(`${optionsPath}/${encodeURIComponent(mutation.option.id)}`), {
          method: "PUT",
          headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ value: mutation.originalValue }),
        });

        return `${initial.options.length} options, 404/400/scopes(${verifiedScopes.join(",") || "none"}), full-list PUT & live multi-device sync passed`;
      } finally {
        deviceA.close();
        deviceB.close();
      }
    },
  );
}
