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

describe("E2E: failed-send recovery, DraftCard persistence, and desktop attention badges", () => {
  test("failed optimistic messages support Edit in composer, Retry (same idempotency_key), and Dismiss", async () => {
    await withScenario(
      browser,
      {
        serverOptions: { stepDelayMs: 5 },
        viewport: { width: 1024, height: 700 },
      },
      async ({ page }) => {
        const composerInput = page.locator("#composer-input");
        const sendButton = page.locator('[data-testid="composer-action-button"]');
        const fileInput = page.locator('[data-testid="attachment-file-input"]');

        let rejectNextSend = true;
        const capturedKeys: string[] = [];
        await page.route("**/usp/v1/sessions/*/messages", async (route) => {
          const body = route.request().postDataJSON() as { idempotency_key: string };
          capturedKeys.push(body.idempotency_key);
          if (rejectNextSend) {
            await route.fulfill({
              status: 400,
              contentType: "application/problem+json",
              body: JSON.stringify({
                type: "https://unharness.dev/problems/bad_request",
                title: "Bad Request",
                status: 400,
                code: "bad_request",
                detail: "Validation failed",
              }),
            });
            return;
          }
          await route.continue();
        });

        // 1. Send message + attachment -> fails -> Edit in composer restores both text and attachment
        await fileInput.setInputFiles({
          name: "draft-notes.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("note contents"),
        });
        await composerInput.fill("Recover this send");
        await sendButton.click();

        const failedBubble = page.locator('[data-optimistic-status="failed"]');
        await failedBubble.waitFor({ state: "visible", timeout: 10000 });
        await failedBubble
          .locator('[data-testid="optimistic-retry"]')
          .waitFor({ state: "visible" });
        await failedBubble.locator('[data-testid="optimistic-edit"]').waitFor({ state: "visible" });
        await failedBubble
          .locator('[data-testid="optimistic-dismiss"]')
          .waitFor({ state: "visible" });

        await failedBubble.locator('[data-testid="optimistic-edit"]').click();
        await failedBubble.waitFor({ state: "detached", timeout: 10000 });
        expect(await composerInput.inputValue()).toBe("Recover this send");
        expect(await page.locator('[data-testid="attachment-chip"]').count()).toBe(1);
        expect(
          await page
            .locator('[data-testid="attachment-chip"]')
            .first()
            .getAttribute("data-attachment-name"),
        ).toBe("draft-notes.txt");

        // 2. Re-send -> fails -> Retry reuses the exact same idempotency_key and delivers cleanly
        capturedKeys.length = 0;
        await sendButton.click();
        await failedBubble.waitFor({ state: "visible", timeout: 10000 });
        expect(capturedKeys).toHaveLength(1);
        const failedKey = capturedKeys[0];

        rejectNextSend = false;
        await failedBubble.locator('[data-testid="optimistic-retry"]').click();
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-optimistic="true"]').length === 0 &&
            document.body.textContent?.includes("Received 1 attachment(s)"),
          { timeout: 15000 },
        );
        expect(capturedKeys).toHaveLength(2);
        expect(capturedKeys[1]).toBe(failedKey);

        // 3. Another failed send can be dismissed cleanly
        rejectNextSend = true;
        await composerInput.fill("Dismiss me");
        await sendButton.click();
        await failedBubble.waitFor({ state: "visible", timeout: 10000 });
        await failedBubble.locator('[data-testid="optimistic-dismiss"]').click();
        await failedBubble.waitFor({ state: "detached", timeout: 10000 });

        await page.unroute("**/usp/v1/sessions/*/messages");
      },
    );
  }, 45000);

  test("DraftCard persists inline edits in IndexedDB across reloads, resets to original, and pre-fills composer on Ask agent to revise", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1024, height: 800 },
      },
      async ({ page }) => {
        const draftCard = page.locator('[data-draft-card="art_pb_draft_01"]');
        await draftCard.waitFor({ state: "visible", timeout: 15000 });

        const originalBody = (
          await draftCard.locator('[data-draft-body="art_pb_draft_01"]').textContent()
        )?.trim();
        expect(originalBody).toBeTruthy();

        // Edit inline
        await draftCard.locator('[data-draft-edit="art_pb_draft_01"]').click();
        const editor = draftCard.locator('[data-draft-editor="art_pb_draft_01"]');
        await editor.waitFor({ state: "visible" });
        await editor.fill("Edited draft persisted across reload");
        await draftCard.locator('[data-draft-edit="art_pb_draft_01"]').click();

        await draftCard
          .locator('[data-draft-reset="art_pb_draft_01"]')
          .waitFor({ state: "visible" });
        expect(
          await draftCard.locator('[data-draft-body="art_pb_draft_01"]').textContent(),
        ).toContain("Edited draft persisted across reload");

        // Reload page -> edited text persists from IndexedDB
        await page.reload({ waitUntil: "domcontentloaded" });
        await draftCard.waitFor({ state: "visible", timeout: 15000 });
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-draft-body="art_pb_draft_01"]')
              ?.textContent?.includes("Edited draft persisted across reload") === true,
          { timeout: 10000 },
        );
        await draftCard
          .locator('[data-draft-reset="art_pb_draft_01"]')
          .waitFor({ state: "visible" });

        // Reset to original restores original text and removes Reset control
        await draftCard.locator('[data-draft-reset="art_pb_draft_01"]').click();
        await draftCard.locator('[data-draft-reset="art_pb_draft_01"]').waitFor({
          state: "detached",
          timeout: 10000,
        });
        expect(
          (await draftCard.locator('[data-draft-body="art_pb_draft_01"]').textContent())?.trim(),
        ).toBe(originalBody);

        // Ask agent to revise pre-fills and focuses the composer referencing the draft
        await draftCard.locator('[data-draft-revise="art_pb_draft_01"]').click();
        const composerValue = await page.locator("#composer-input").inputValue();
        expect(composerValue).toContain("Revise the");
        expect(composerValue).toContain("Pat");
        const isComposerFocused = await page.evaluate(
          () => document.activeElement?.id === "composer-input",
        );
        expect(isComposerFocused).toBe(true);
      },
    );
  }, 45000);

  test("desktop background tab updates document.title and favicon for Needs You / unread counts and clears automatically once seen", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1024, height: 700 },
        async beforeNavigate(_server, page) {
          await page.addInitScript(() => {
            let simulatedState: DocumentVisibilityState = "visible";
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get: () => simulatedState,
            });
            Object.defineProperty(document, "hidden", {
              configurable: true,
              get: () => simulatedState === "hidden",
            });
            (
              window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
            ).__setVisibility = (next: DocumentVisibilityState) => {
              simulatedState = next;
              document.dispatchEvent(new Event("visibilitychange"));
            };
          });
        },
      },
      async ({ page, server }) => {
        expect(await page.title()).toBe("Unharness");

        // Hide the desktop tab
        await page.evaluate(() => {
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("hidden");
        });

        // Push an unread assistant message and a pending approval (Needs You) while hidden
        const main = server.hub.getSession("main");
        if (!main) throw new Error("main session missing");
        main.appendDurable("message.created", {
          message_id: "msg_bg_unread",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "text", text: "Background briefing arrived." }],
        });
        await server.simulator.requestApproval({
          approval_id: "apr_bg_attention",
          session_id: "main",
          title: "Send email to Alex",
          tool_name: "mail_send",
          args: { to: "alex@example.test", subject: "Status" },
          risk: "normal",
          expires_at: new Date(Date.now() + 300_000).toISOString(),
          options: [
            { id: "allow_once", label: "Allow once", kind: "allow_once" },
            { id: "reject_once", label: "Deny", kind: "reject_once" },
          ],
        });

        await page.waitForFunction(
          () => {
            const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
            return (
              document.title.includes("1 Needs You") &&
              Boolean(link?.href.startsWith("blob:")) &&
              link?.dataset.attentionState === "needs_you"
            );
          },
          { timeout: 10000 },
        );

        // Return to the tab -> title and favicon clear automatically once seen
        await page.evaluate(() => {
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("visible");
        });

        await page.waitForFunction(
          () => {
            const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
            return (
              document.title === "Unharness" &&
              Boolean(link?.getAttribute("href")?.endsWith("/icons/icon.svg")) &&
              link?.dataset.attentionState === undefined
            );
          },
          { timeout: 10000 },
        );
      },
    );
  }, 45000);

  test("inline Unread divider updates while hidden, stays as a reading bookmark when read_seq advances, and clears on focus return when caught up or on send (UNH-60)", async () => {
    await withScenario(
      browser,
      {
        viewport: { width: 1024, height: 700 },
        async beforeNavigate(_server, page) {
          await page.addInitScript(() => {
            let simulatedState: DocumentVisibilityState = "visible";
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get: () => simulatedState,
            });
            Object.defineProperty(document, "hidden", {
              configurable: true,
              get: () => simulatedState === "hidden",
            });
            (
              window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
            ).__setVisibility = (next: DocumentVisibilityState) => {
              simulatedState = next;
              document.dispatchEvent(new Event("visibilitychange"));
            };
          });
        },
      },
      async ({ page, server }) => {
        const main = server.hub.getSession("main");
        if (!main) throw new Error("main session missing");

        // Wait until initial read_seq catches up to last_seq, then hide/show once to start clean.
        await page.waitForFunction(() => true, { timeout: 5000 });
        const deadline = Date.now() + 5000;
        while (main.getSummary().read_seq < main.getSummary().last_seq && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(main.getSummary().read_seq).toBe(main.getSummary().last_seq);

        // Hide tab and deliver a new unread message while hidden.
        await page.evaluate(() => {
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("hidden");
        });
        main.appendDurable("message.created", {
          message_id: "msg_unread_lifecycle_1",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "text", text: "First hidden unread update." }],
        });

        await page
          .locator('[data-testid="unread-divider"]')
          .getByText("Unread")
          .waitFor({ state: "visible" });
        expect(await page.locator('[data-testid="unread-divider"]').count()).toBe(1);

        // Return visibility: read_seq advances to last_seq, yet divider stays as a reading bookmark.
        await page.evaluate(() => {
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("visible");
        });
        const catchupDeadline = Date.now() + 5000;
        while (
          main.getSummary().read_seq < main.getSummary().last_seq &&
          Date.now() < catchupDeadline
        ) {
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(main.getSummary().read_seq).toBe(main.getSummary().last_seq);
        expect(await page.locator('[data-testid="unread-divider"]').count()).toBe(1);

        // Leaving and returning visibility while already caught up clears the stale divider.
        await page.evaluate(() => {
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("hidden");
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("visible");
        });
        await page.locator('[data-testid="unread-divider"]').waitFor({ state: "detached" });

        // Hide again, receive another unread message, return visible, then send a message -> clears divider.
        await page.evaluate(() => {
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("hidden");
        });
        main.appendDurable("message.created", {
          message_id: "msg_unread_lifecycle_2",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "text", text: "Second hidden unread update." }],
        });
        await page
          .locator('[data-testid="unread-divider"]')
          .getByText("Unread")
          .waitFor({ state: "visible" });

        await page.evaluate(() => {
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("visible");
        });
        const composer = page.locator("#composer-input");
        await composer.fill("Got it, thanks!");
        await composer.press("Enter");
        await page.locator('[data-testid="unread-divider"]').waitFor({ state: "detached" });

        // Wait for the sent turn + reply to settle and read_seq to catch up.
        await page.waitForFunction(() => document.body.textContent?.includes("Got it, thanks!"), {
          timeout: 10000,
        });
        const settleDeadline = Date.now() + 5000;
        while (
          main.getSummary().read_seq < main.getSummary().last_seq &&
          Date.now() < settleDeadline
        ) {
          await new Promise((r) => setTimeout(r, 50));
        }

        // Hide again and deliver a tall batch of unread messages so read_seq stays behind after
        // returning visibility; verify Esc yields to search first, then marks read & clears divider.
        await page.evaluate(() => {
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("hidden");
        });
        const tallParagraph = Array.from(
          { length: 18 },
          (_, i) => `Line ${i + 1} of tall unread`,
        ).join("\n\n");
        main.appendDurable("message.created", {
          message_id: "msg_unread_esc_1",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "text", text: `First Esc unread update.\n\n${tallParagraph}` }],
        });
        main.appendDurable("message.created", {
          message_id: "msg_unread_esc_2",
          role: "assistant",
          origin: "proactive",
          parts: [{ type: "text", text: `Second Esc unread update.\n\n${tallParagraph}` }],
        });

        await page
          .locator('[data-testid="unread-divider"]')
          .getByText("Unread")
          .waitFor({ state: "visible" });

        // Scroll to the very top before returning visibility so the bottom unread message stays off-screen.
        await page.evaluate(() => {
          const scroller = document.querySelector('[data-region="thread"]');
          if (scroller) scroller.scrollTop = 0;
          (
            window as unknown as { __setVisibility: (next: DocumentVisibilityState) => void }
          ).__setVisibility("visible");
        });
        await new Promise((r) => setTimeout(r, 300));
        expect(main.getSummary().read_seq).toBeLessThan(main.getSummary().last_seq);
        expect(main.getSummary().unread_count).toBeGreaterThan(0);

        // Open thread search and press Esc: closes search WITHOUT clearing the unread divider or read_seq.
        await page.locator('[data-testid="thread-search-button"]').click();
        await page.locator('[data-testid="thread-search-input"]').waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await page.locator('[data-testid="thread-search-input"]').waitFor({ state: "detached" });
        expect(await page.locator('[data-testid="unread-divider"]').count()).toBe(1);
        expect(main.getSummary().read_seq).toBeLessThan(main.getSummary().last_seq);

        // Focus the idle composer and press Esc: clears the unread divider AND advances read_seq to last_seq.
        await composer.focus();
        await page.keyboard.press("Escape");
        await page.locator('[data-testid="unread-divider"]').waitFor({ state: "detached" });

        const escReadDeadline = Date.now() + 5000;
        while (
          main.getSummary().read_seq < main.getSummary().last_seq &&
          Date.now() < escReadDeadline
        ) {
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(main.getSummary().read_seq).toBe(main.getSummary().last_seq);
        expect(main.getSummary().unread_count).toBe(0);
      },
    );
  }, 45000);
});
