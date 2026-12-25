import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

const UP = '[data-testid="feedback-up-button"]';
const DOWN = '[data-testid="feedback-down-button"]';

describe("E2E: proactive message feedback (UNH-71)", () => {
  test("rates proactive text and artifact-only messages with 1-tap toggle and optional down note, never on user/reply rows, and persists across reload", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1100, height: 800 },
        beforeNavigate: async (server) => {
          const main = server.hub.getSession("main");
          if (!main) throw new Error("Missing main session");
          await server.simulator.createArtifact(main, {
            artifact_id: "art_fb_diff",
            kind: "diff",
            title: "alert.diff",
            mime_type: "text/x-diff",
            body: "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n",
            inline_preview: "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n",
          });
          server.simulator.appendDurable(main, "message.created", {
            message_id: "msg_fb_text",
            role: "assistant",
            origin: "proactive",
            parts: [{ type: "text", text: "Feedback target briefing" }],
          });
          server.simulator.appendDurable(main, "message.created", {
            message_id: "msg_fb_card",
            role: "assistant",
            origin: "schedule",
            parts: [{ type: "artifact", artifact_id: "art_fb_diff" }],
          });
          server.simulator.appendDurable(main, "message.created", {
            message_id: "msg_fb_reply",
            role: "assistant",
            origin: "user",
            parts: [{ type: "text", text: "Plain reply to the user" }],
          });
          server.simulator.appendDurable(main, "message.created", {
            message_id: "msg_fb_user",
            role: "user",
            origin: "user",
            parts: [{ type: "text", text: "User prompt" }],
          });
        },
      },
      async ({ page, server }) => {
        const textRow = page.locator('[data-message-id="msg_fb_text"]');
        const cardRow = page.locator('[data-message-id="msg_fb_card"]');
        await textRow.waitFor({ state: "visible", timeout: 15000 });
        await cardRow.waitFor({ state: "visible", timeout: 15000 });

        // Eligible: proactive text + artifact-only scheduled card. Never reply/user rows.
        expect(await textRow.locator(UP).count()).toBe(1);
        expect(await cardRow.locator(UP).count()).toBe(1);
        expect(await page.locator('[data-message-id="msg_fb_reply"]').locator(UP).count()).toBe(0);
        expect(await page.locator('[data-message-id="msg_fb_user"]').locator(UP).count()).toBe(0);

        const main = server.hub.getSession("main");
        if (!main) throw new Error("Missing main session");
        const feedbackEvents = () =>
          main
            .getHistory({ limit: 200 })
            .events.filter((ev) => ev.event === "message.feedback")
            .map((ev) => ev.data as { message_id: string; rating: string | null; note?: string });

        // Thumbs up -> pressed; clicking again clears.
        await textRow.locator(UP).click();
        await textRow.locator(`${UP}[aria-pressed="true"]`).waitFor({ timeout: 5000 });
        expect(feedbackEvents().at(-1)).toMatchObject({ message_id: "msg_fb_text", rating: "up" });
        await textRow.locator(UP).click();
        await textRow.locator(`${UP}[aria-pressed="false"]`).waitFor({ timeout: 5000 });
        expect(feedbackEvents().at(-1)).toMatchObject({ message_id: "msg_fb_text", rating: null });

        // Thumbs down submits immediately and opens a dismissible note field; Enter saves the note.
        await textRow.locator(DOWN).click();
        await textRow.locator(`${DOWN}[aria-pressed="true"]`).waitFor({ timeout: 5000 });
        expect(feedbackEvents().at(-1)).toMatchObject({
          message_id: "msg_fb_text",
          rating: "down",
        });
        const input = textRow.locator('[data-testid="feedback-note-input"]');
        await input.waitFor({ state: "visible", timeout: 5000 });
        await input.fill("too long");
        await input.press("Enter");
        await textRow.locator('[data-testid="feedback-note"]').waitFor({ timeout: 5000 });
        expect(feedbackEvents().at(-1)).toMatchObject({
          message_id: "msg_fb_text",
          rating: "down",
          note: "too long",
        });

        // Escape dismisses the note field without clearing the thumbs-down (artifact-only card).
        await cardRow.locator(DOWN).click();
        const cardInput = cardRow.locator('[data-testid="feedback-note-input"]');
        await cardInput.waitFor({ state: "visible", timeout: 5000 });
        await cardInput.press("Escape");
        await cardInput.waitFor({ state: "detached", timeout: 5000 });
        expect(await cardRow.locator(`${DOWN}[aria-pressed="true"]`).count()).toBe(1);

        // Ratings and notes survive reload.
        await page.reload();
        await textRow.waitFor({ state: "visible", timeout: 15000 });
        await textRow.locator(`${DOWN}[aria-pressed="true"]`).waitFor({ timeout: 10000 });
        expect(await textRow.locator('[data-testid="feedback-note"]').textContent()).toContain(
          "too long",
        );
        expect(await cardRow.locator(`${DOWN}[aria-pressed="true"]`).count()).toBe(1);
      },
    );
  }, 45000);

  test("renders no feedback controls when the backend does not advertise message_feedback", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1100, height: 800 },
        beforeNavigate: async (server, page) => {
          const main = server.hub.getSession("main");
          if (!main) throw new Error("Missing main session");
          server.simulator.appendDurable(main, "message.created", {
            message_id: "msg_fb_gate",
            role: "assistant",
            origin: "proactive",
            parts: [{ type: "text", text: "Gated briefing" }],
          });
          await page.route("**/usp/v1/info", async (route) => {
            const response = await route.fetch();
            const info = (await response.json()) as { capabilities: Record<string, unknown> };
            if (info.capabilities) info.capabilities.message_feedback = false;
            await route.fulfill({ response, json: info });
          });
        },
      },
      async ({ page }) => {
        const row = page.locator('[data-message-id="msg_fb_gate"]');
        await row.waitFor({ state: "visible", timeout: 15000 });
        await row.locator('[data-testid="message-actions"]').waitFor({ timeout: 5000 });
        expect(await page.locator(UP).count()).toBe(0);
        expect(await page.locator(DOWN).count()).toBe(0);
      },
    );
  }, 30000);

  test("resolves proactive follow-up card via 1-tap Snooze 1d, Mark open undo, and Done across reload", async () => {
    const followupCard = JSON.stringify({
      version: 1,
      title: "Reply to Alex about Saturday dinner",
      subtitle: "imessage/Alex · 2d",
      badge: "Follow-up",
      tone: "accent",
      blocks: [
        {
          type: "fields",
          items: [
            { label: "Source", value: "personal" },
            { label: "ID", value: "fup_e2e_1", mono: true },
          ],
        },
        {
          type: "actions",
          items: [
            { action: "resolve", label: "Done", state: "done" },
            { action: "resolve", label: "Snooze 1d", state: "snoozed", snooze_seconds: 86_400 },
            {
              action: "resolve",
              label: "Snooze 3d",
              state: "snoozed",
              snooze_seconds: 259_200,
              placement: "overflow",
            },
          ],
        },
      ],
    });

    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1100, height: 800 },
        beforeNavigate: async (server) => {
          const main = server.hub.getSession("main");
          if (!main) throw new Error("Missing main session");
          await server.simulator.createArtifact(main, {
            artifact_id: "art_fup_e2e_1",
            kind: "card",
            title: "Reply to Alex about Saturday dinner",
            mime_type: "application/vnd.unharness.card+json",
            body: followupCard,
            inline_preview: followupCard,
          });
          server.simulator.appendDurable(main, "message.created", {
            message_id: "msg_fup_e2e_1",
            role: "assistant",
            origin: "proactive",
            parts: [{ type: "artifact", artifact_id: "art_fup_e2e_1" }],
          });
        },
      },
      async ({ page, server }) => {
        const row = page.locator('[data-message-id="msg_fup_e2e_1"]');
        await row.waitFor({ state: "visible", timeout: 15000 });
        await row
          .locator('[data-artifact-card="true"]')
          .waitFor({ state: "visible", timeout: 10000 });

        // Primary row renders Done (once, not duplicated) and Snooze 1d; overflow stays in header menu.
        expect(await row.locator('[data-card-action="mark_done"]').count()).toBe(1);
        expect(await row.locator('[data-card-action="snooze"]').count()).toBe(1);

        const waitForResolutionPut = () =>
          page.waitForResponse(
            (res) =>
              res.url().endsWith("/messages/msg_fup_e2e_1/resolution") &&
              res.request().method() === "PUT" &&
              res.status() === 200,
          );

        // 1-tap Snooze 1d collapses the card with a snooze timestamp and records durable event.
        await Promise.all([
          waitForResolutionPut(),
          row.locator('[data-card-action="snooze"]').click(),
        ]);
        await row
          .locator('[data-card-resolved="snoozed"][data-card-collapsed="true"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await row.locator('[data-card-snooze-label="true"]').waitFor({ state: "visible" });

        const main = server.hub.getSession("main");
        if (!main) throw new Error("Missing main session");
        const resolutionEvents = () =>
          main
            .getHistory({ limit: 200 })
            .events.filter((ev) => ev.event === "message.resolution")
            .map(
              (ev) =>
                ev.data as { message_id: string; state: string | null; snooze_until?: string },
            );
        expect(resolutionEvents().at(-1)).toMatchObject({
          message_id: "msg_fup_e2e_1",
          state: "snoozed",
        });
        expect(typeof resolutionEvents().at(-1)?.snooze_until).toBe("string");

        // Survives reload.
        await page.reload();
        await row
          .locator('[data-card-resolved="snoozed"][data-card-collapsed="true"]')
          .waitFor({ state: "visible", timeout: 15000 });

        // Overflow -> Mark open restores the card, then 1-tap Done collapses to done.
        await row.locator('[data-card-overflow-trigger="true"]').click();
        await Promise.all([
          waitForResolutionPut(),
          row.locator('[data-card-action="mark_open"]').click(),
        ]);
        await row.locator('[data-card-action="mark_done"]').waitFor({
          state: "visible",
          timeout: 5000,
        });
        expect(resolutionEvents().at(-1)).toMatchObject({
          message_id: "msg_fup_e2e_1",
          state: null,
        });

        await Promise.all([
          waitForResolutionPut(),
          row.locator('[data-card-action="mark_done"]').click(),
        ]);
        await row
          .locator('[data-card-resolved="done"][data-card-collapsed="true"]')
          .waitFor({ state: "visible", timeout: 5000 });
        expect(resolutionEvents().at(-1)).toMatchObject({
          message_id: "msg_fup_e2e_1",
          state: "done",
        });
      },
    );
  }, 45000);
});
