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

const OVERFLOW = '[data-testid="message-overflow-button"]';
const MENU = '[data-testid="message-overflow-menu"]';
const UP = '[data-testid="feedback-up-button"]';
const DOWN = '[data-testid="feedback-down-button"]';
const SPEECH = '[data-testid="message-speech-button"]';

describe("E2E: proactive message feedback & read aloud", () => {
  test("tucks thumbs up/down into overflow menu on proactive/scheduled rows, persists across reload, and supports read aloud + settings model/voice picker", async () => {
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
        const replyRow = page.locator('[data-message-id="msg_fb_reply"]');
        const userRow = page.locator('[data-message-id="msg_fb_user"]');
        await textRow.waitFor({ state: "visible", timeout: 15000 });
        await cardRow.waitFor({ state: "visible", timeout: 15000 });

        // Thumbs up/down are tucked in the overflow menu, never inline in the action bar.
        expect(await page.locator(UP).count()).toBe(0);
        expect(await page.locator(DOWN).count()).toBe(0);

        // Play button appears on assistant text rows, never artifact-only or user rows.
        expect(await textRow.locator(SPEECH).count()).toBe(1);
        expect(await replyRow.locator(SPEECH).count()).toBe(1);
        expect(await cardRow.locator(SPEECH).count()).toBe(0);
        expect(await userRow.locator(SPEECH).count()).toBe(0);

        // Reply row overflow menu does NOT include thumbs up/down.
        await replyRow.locator(OVERFLOW).click();
        await page.locator(MENU).waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator(`${MENU} ${UP}`).count()).toBe(0);
        await page.keyboard.press("Escape");
        await page.locator(MENU).waitFor({ state: "detached", timeout: 5000 });

        const main = server.hub.getSession("main");
        if (!main) throw new Error("Missing main session");
        const feedbackEvents = () =>
          main
            .getHistory({ limit: 200 })
            .events.filter((ev) => ev.event === "message.feedback")
            .map((ev) => ev.data as { message_id: string; rating: string | null; note?: string });

        const clickOverflowFeedback = async (
          row: ReturnType<typeof page.locator>,
          selector: string,
        ) => {
          const responsePromise = page.waitForResponse(
            (res) => res.request().method() === "PUT" && res.url().includes("/feedback"),
          );
          await row.locator(OVERFLOW).click();
          await page.locator(MENU).waitFor({ state: "visible", timeout: 5000 });
          await page.locator(`${MENU} ${selector}`).click();
          await page.locator(MENU).waitFor({ state: "detached", timeout: 5000 });
          await responsePromise;
        };

        // Thumbs up via overflow menu -> checked; clicking again clears.
        await clickOverflowFeedback(textRow, UP);
        expect(feedbackEvents().at(-1)).toMatchObject({
          message_id: "msg_fb_text",
          rating: "up",
        });
        await textRow.locator(OVERFLOW).click();
        await page.locator(`${MENU} ${UP}[aria-checked="true"]`).waitFor({ timeout: 5000 });
        const clearPromise = page.waitForResponse(
          (res) => res.request().method() === "PUT" && res.url().includes("/feedback"),
        );
        await page.locator(`${MENU} ${UP}`).click();
        await clearPromise;
        expect(feedbackEvents().at(-1)).toMatchObject({
          message_id: "msg_fb_text",
          rating: null,
        });

        // Thumbs down via overflow menu submits immediately and opens note field; Enter saves.
        await clickOverflowFeedback(textRow, DOWN);
        expect(feedbackEvents().at(-1)).toMatchObject({
          message_id: "msg_fb_text",
          rating: "down",
        });
        const input = textRow.locator('[data-testid="feedback-note-input"]');
        await input.waitFor({ state: "visible", timeout: 5000 });
        await input.fill("too long");
        const noteSavePromise = page.waitForResponse(
          (res) => res.request().method() === "PUT" && res.url().includes("/feedback"),
        );
        await input.press("Enter");
        await noteSavePromise;
        await textRow.locator('[data-testid="feedback-note"]').waitFor({ timeout: 5000 });
        expect(feedbackEvents().at(-1)).toMatchObject({
          message_id: "msg_fb_text",
          rating: "down",
          note: "too long",
        });

        // Artifact-only scheduled card also exposes thumbs down in its overflow menu.
        await clickOverflowFeedback(cardRow, DOWN);
        const cardInput = cardRow.locator('[data-testid="feedback-note-input"]');
        await cardInput.waitFor({ state: "visible", timeout: 5000 });
        await cardInput.press("Escape");
        await cardInput.waitFor({ state: "detached", timeout: 5000 });

        // Read Aloud: capture speech requests and verify model/voice selection from Settings.
        const speechPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
        page.on("request", (req) => {
          if (req.method() === "POST" && req.url().includes("/speech")) {
            try {
              speechPayloads.push({
                url: req.url(),
                body: JSON.parse(req.postData() || "{}") as Record<string, unknown>,
              });
            } catch {
              speechPayloads.push({ url: req.url(), body: {} });
            }
          }
        });

        // Count MSE source buffers to prove the streamed (not buffered Blob) path plays audio/mpeg.
        await page.evaluate(() => {
          const scope = window as unknown as { __sourceBuffers: number };
          scope.__sourceBuffers = 0;
          const original = MediaSource.prototype.addSourceBuffer;
          MediaSource.prototype.addSourceBuffer = function (this: MediaSource, type: string) {
            scope.__sourceBuffers += 1;
            return original.call(this, type);
          };
        });
        const firstSpeechResponse = page.waitForResponse(
          (res) => res.url().includes("/msg_fb_reply/speech") && res.status() === 200,
        );
        await replyRow.locator(SPEECH).click();
        await firstSpeechResponse;
        expect(speechPayloads.at(-1)?.body).toEqual({
          model: "reference/tts-standard",
          voice: "george",
        });
        await replyRow.locator(`${SPEECH}[data-speech-state="playing"]`).waitFor({ timeout: 5000 });
        expect(
          await page.evaluate(
            () => (window as unknown as { __sourceBuffers: number }).__sourceBuffers,
          ),
        ).toBe(1);

        // Speed chip cycles and persists; pause/resume toggles the same button.
        const rateChip = replyRow.locator('[data-testid="message-speech-rate"]');
        expect(await rateChip.textContent()).toBe("1×");
        await rateChip.click();
        expect(await rateChip.textContent()).toBe("1.25×");
        expect(await page.evaluate(() => localStorage.getItem("unharness:read-aloud-rate"))).toBe(
          "1.25",
        );
        await replyRow.locator(SPEECH).click();
        await replyRow.locator(`${SPEECH}[data-speech-state="paused"]`).waitFor({ timeout: 5000 });
        await replyRow.locator(SPEECH).click();
        await replyRow.locator(`${SPEECH}[data-speech-state="playing"]`).waitFor({ timeout: 5000 });
        // Playback runs to the end on its own and collapses back to the idle speaker button.
        await replyRow.locator(`${SPEECH}[data-speech-state="idle"]`).waitFor({ timeout: 15000 });
        expect(await rateChip.count()).toBe(0);

        // Open Settings -> change Read Aloud model & voice -> Play sends updated selection.
        await page.locator('[data-testid="open-settings-button"]').click();
        const modelPicker = page.locator('[data-testid="voice-tts-model-picker"]');
        await modelPicker.waitFor({ state: "visible", timeout: 5000 });
        await modelPicker.selectOption("reference/tts-fast");
        const voicePicker = page.locator('[data-testid="voice-tts-voice-picker"]');
        await voicePicker.selectOption("apollo");
        await page.locator('[data-testid="settings-back-button"]').click();
        await replyRow.waitFor({ state: "visible", timeout: 5000 });

        const secondSpeechResponse = page.waitForResponse(
          (res) => res.url().includes("/msg_fb_reply/speech") && res.status() === 200,
        );
        await replyRow.locator(SPEECH).click();
        await secondSpeechResponse;
        expect(speechPayloads.at(-1)?.body).toEqual({
          model: "reference/tts-fast",
          voice: "apollo",
        });
        await replyRow.locator(`${SPEECH}[data-speech-state="playing"]`).waitFor({ timeout: 5000 });
        expect(await rateChip.textContent()).toBe("1.25×");
        await replyRow.locator('[data-testid="message-speech-stop"]').click();
        await replyRow.locator(`${SPEECH}[data-speech-state="idle"]`).waitFor({ timeout: 5000 });

        // Ratings and notes survive reload.
        await page.reload();
        await textRow.waitFor({ state: "visible", timeout: 15000 });
        expect(await textRow.locator('[data-testid="feedback-note"]').textContent()).toContain(
          "too long",
        );
        await textRow.locator(OVERFLOW).click();
        await page.locator(`${MENU} ${DOWN}[aria-checked="true"]`).waitFor({ timeout: 5000 });
        await page.keyboard.press("Escape");
        await cardRow.locator(OVERFLOW).click();
        await page.locator(`${MENU} ${DOWN}[aria-checked="true"]`).waitFor({ timeout: 5000 });
      },
    );
  }, 45000);

  test("renders no feedback or speech controls when capabilities are disabled", async () => {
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
            if (info.capabilities) {
              info.capabilities.message_feedback = false;
              info.capabilities.voice_tts = false;
            }
            await route.fulfill({ response, json: info });
          });
        },
      },
      async ({ page }) => {
        const row = page.locator('[data-message-id="msg_fb_gate"]');
        await row.waitFor({ state: "visible", timeout: 15000 });
        await row.locator('[data-testid="message-actions"]').waitFor({ timeout: 5000 });
        expect(await row.locator(SPEECH).count()).toBe(0);
        await row.locator(OVERFLOW).click();
        await page.locator(MENU).waitFor({ state: "visible", timeout: 5000 });
        expect(await page.locator(`${MENU} ${UP}`).count()).toBe(0);
        expect(await page.locator(`${MENU} ${DOWN}`).count()).toBe(0);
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
