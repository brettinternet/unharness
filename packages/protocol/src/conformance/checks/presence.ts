import { DevicePresenceResponseSchema } from "../../schemas/push";
import { assert, assertProblem, CheckSkipError, type ConformanceContext } from "../context";

export async function runPresenceCheck(ctx: ConformanceContext): Promise<void> {
  await ctx.recordCheck(
    "presence.device_presence",
    "POST /presence validates payload, enforces read scope, and returns DevicePresenceResponse",
    async () => {
      // Probe POST /presence with focused state; skip cleanly if optional endpoint is unsupported
      const focusedRes = await fetch(ctx.apiUrl("/presence"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          state: "focused",
          session_id: ctx.sessionId,
          _usp_future_presence_field: true,
        }),
      });
      if (focusedRes.status === 404 || focusedRes.status === 501) {
        throw new CheckSkipError("Backend does not implement optional POST /presence endpoint");
      }
      const focusedText = await focusedRes.text();
      assert(
        focusedRes.status === 200,
        `POST /presence (focused) returned HTTP ${focusedRes.status}: ${focusedText}`,
      );
      const focusedData = DevicePresenceResponseSchema.parse(JSON.parse(focusedText));
      assert(
        focusedData.state === "focused",
        `Expected presence state="focused", got "${focusedData.state}"`,
      );
      assert(
        focusedData.session_id === ctx.sessionId,
        `Expected presence session_id="${ctx.sessionId}", got "${String(focusedData.session_id)}"`,
      );
      assert(
        Date.parse(focusedData.expires_at) > Date.now() - 5_000,
        `Expected future expires_at timestamp, got "${focusedData.expires_at}"`,
      );

      // Transition to visible
      const visibleRes = await fetch(ctx.apiUrl("/presence"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ state: "visible", session_id: ctx.sessionId }),
      });
      assert(
        visibleRes.status === 200,
        `POST /presence (visible) returned HTTP ${visibleRes.status}`,
      );
      const visibleData = DevicePresenceResponseSchema.parse(await visibleRes.json());
      assert(
        visibleData.state === "visible",
        `Expected state="visible", got "${visibleData.state}"`,
      );
      assert(
        visibleData.session_id === ctx.sessionId,
        `Expected session_id="${ctx.sessionId}", got "${String(visibleData.session_id)}"`,
      );

      // Transition to hidden with null session_id
      const hiddenRes = await fetch(ctx.apiUrl("/presence"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ state: "hidden", session_id: null }),
      });
      assert(hiddenRes.status === 200, `POST /presence (hidden) returned HTTP ${hiddenRes.status}`);
      const hiddenData = DevicePresenceResponseSchema.parse(await hiddenRes.json());
      assert(hiddenData.state === "hidden", `Expected state="hidden", got "${hiddenData.state}"`);
      assert(
        hiddenData.session_id === null,
        `Expected session_id=null for hidden state, got "${String(hiddenData.session_id)}"`,
      );

      // Invalid payload -> 400 invalid_request
      const invalidRes = await fetch(ctx.apiUrl("/presence"), {
        method: "POST",
        headers: ctx.bearerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ state: "away_invalid" }),
      });
      await assertProblem(invalidRes, 400, "invalid_request", "POST /presence invalid state");

      // Unauthenticated -> 401 unauthorized
      const unauthRes = await fetch(ctx.apiUrl("/presence"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: "hidden" }),
      });
      await assertProblem(unauthRes, 401, "unauthorized", "unauthenticated POST /presence");

      // Scope enforcement: requires `read` scope
      const verifiedScopes: string[] = [];
      if (ctx.sendOnlyToken !== null) {
        const sendOnlyRes = await fetch(ctx.apiUrl("/presence"), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ctx.sendOnlyToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ state: "focused", session_id: ctx.sessionId }),
        });
        await assertProblem(sendOnlyRes, 403, "forbidden", "send-only POST /presence");
        verifiedScopes.push("send-only rejected");
      }
      if (ctx.readOnlyToken !== null) {
        const readOnlyRes = await fetch(ctx.apiUrl("/presence"), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ctx.readOnlyToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ state: "hidden", session_id: null }),
        });
        assert(
          readOnlyRes.status === 200,
          `read-only POST /presence should succeed, got HTTP ${readOnlyRes.status}`,
        );
        DevicePresenceResponseSchema.parse(await readOnlyRes.json());
        verifiedScopes.push("read-only accepted");
      }

      const scopeNote = verifiedScopes.length > 0 ? ` (${verifiedScopes.join(", ")})` : "";
      return `Verified focused/visible/hidden presence transitions, 400 validation, and auth${scopeNote}`;
    },
  );
}
