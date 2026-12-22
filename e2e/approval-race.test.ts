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

describe("E2E: Needs You dock, content-bound approvals, and question quick replies", () => {
  test("verifies action_hash, hold-to-approve after full payload review, distinct badges, cross-device approval-race collapse, batch approve, and empty dock disappearance", async () => {
    await withScenario(
      browser,
      {
        scenario: "approval-race",
        viewport: { width: 1024, height: 800 },
      },
      async ({ server, page: deviceA }) => {
        // Pair a second independent device (Device B) against the same server.
        const contextB = await browser.newContext({ viewport: { width: 1024, height: 800 } });
        const deviceB = await contextB.newPage();
        try {
          const pairB = await server.mintPairingCode();
          await deviceB.goto(pairB.url, { waitUntil: "domcontentloaded" });
          await deviceB
            .locator('[data-testid="thread-items"]')
            .waitFor({ state: "visible", timeout: 15000 });

          // Both devices show the dock with the 3 seeded approvals from `approval-race`.
          await deviceA
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_grant_01"]',
            )
            .waitFor({ state: "visible", timeout: 15000 });
          await deviceB
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_grant_01"]',
            )
            .waitFor({ state: "visible", timeout: 15000 });

          // Open `appr_grant_01` (risk: high, host_badge: work, CROSS-HOST WARNING) in the dock on Device A.
          await deviceA
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_grant_01"]',
            )
            .click();

          const grantCardA = deviceA.locator(
            '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_grant_01"]',
          );
          await grantCardA.waitFor({ state: "visible", timeout: 5000 });

          // Local WebCrypto action_hash recomputation completes and verifies.
          await deviceA.waitForFunction(
            () =>
              document
                .querySelector(
                  '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_grant_01"]',
                )
                ?.getAttribute("data-hash-status") === "verified",
            { timeout: 5000 },
          );

          // Host and cross-host warning badges render distinctly and are not truncated/obscured.
          const badgeCheck = await grantCardA.evaluate((card) => {
            const host = card.querySelector<HTMLElement>('[data-testid="approval-host-badge"]');
            const warnings = Array.from(
              card.querySelectorAll<HTMLElement>('[data-testid="approval-warning-badge"]'),
            );
            const hostRect = host?.getBoundingClientRect();
            const warningTexts = warnings.map((el) => el.textContent?.trim() ?? "");
            const clipped = warnings.some((el) => el.scrollWidth > el.clientWidth + 1);
            return {
              hostText: host?.textContent?.trim() ?? "",
              hostVisible: Boolean(hostRect && hostRect.width > 0 && hostRect.height > 0),
              warningTexts,
              clipped,
            };
          });
          expect(badgeCheck.hostText).toBe("host: work");
          expect(badgeCheck.hostVisible).toBe(true);
          expect(badgeCheck.warningTexts).toEqual(["CROSS-HOST WARNING", "EXTERNAL RECIPIENT"]);
          expect(badgeCheck.clipped).toBe(false);

          // Quick click on hold-to-approve MUST NOT resolve `appr_grant_01`.
          const holdSendBtn = grantCardA.locator(
            '[data-testid="approval-option-button"][data-option-id="send"]',
          );
          expect(await holdSendBtn.isEnabled()).toBe(true);
          await holdSendBtn.click();
          await Bun.sleep(200);
          expect(await grantCardA.isVisible()).toBe(true);

          // Deliberate press-and-hold (> 850ms) resolves `appr_grant_01` and collapses it on BOTH devices!
          const box = await holdSendBtn.boundingBox();
          expect(box).not.toBeNull();
          if (box) {
            await deviceA.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await deviceA.mouse.down();
            await Bun.sleep(1000);
            await deviceA.mouse.up();
          }

          // Collapses in dock and thread on Device A AND Device B via SSE.
          await deviceA
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_grant_01"]',
            )
            .waitFor({ state: "detached", timeout: 10000 });
          await deviceB
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_grant_01"]',
            )
            .waitFor({ state: "detached", timeout: 10000 });
          await deviceA
            .locator(
              '[data-region="thread"] [data-row-kind="approval"][data-approval-id="appr_grant_01"][data-approval-status="resolved"]',
            )
            .waitFor({ state: "visible", timeout: 10000 });
          await deviceB
            .locator(
              '[data-region="thread"] [data-row-kind="approval"][data-approval-id="appr_grant_01"][data-approval-status="resolved"]',
            )
            .waitFor({ state: "visible", timeout: 10000 });

          // Device B resolves `appr_direct_01` -> collapses on Device A via SSE (`approval-race`).
          await deviceB
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_direct_01"]',
            )
            .click();
          const directAllowBtnB = deviceB.locator(
            '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_direct_01"] [data-option-id="allow"]',
          );
          await deviceB.waitForFunction(
            () =>
              !document.querySelector<HTMLButtonElement>(
                '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_direct_01"] [data-option-id="allow"]',
              )?.disabled,
            { timeout: 5000 },
          );
          await directAllowBtnB.click();

          await deviceA
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_direct_01"]',
            )
            .waitFor({ state: "detached", timeout: 10000 });
          await deviceA
            .locator(
              '[data-region="thread"] [data-row-kind="approval"][data-approval-id="appr_direct_01"][data-approval-status="resolved"]',
            )
            .waitFor({ state: "visible", timeout: 10000 });

          // Inject a high-risk approval with a long args field (> 120 chars) and verify
          // hold-to-approve stays disabled until the user expands every field in full.
          const mainSession = server.hub.getSession("main");
          expect(mainSession).toBeDefined();
          if (!mainSession) return;

          const longPayload = `DROP TABLE audit_archive_2025; -- ${"x".repeat(160)}`;
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_high_long_01",
              tool_name: "sql_exec",
              args: {
                database: "prod_analytics",
                query: longPayload,
              },
              title: "Run production SQL migration",
              risk: "high",
              host_badge: "prod-db",
              warnings: ["RESTRICTED"],
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [
                { id: "run", label: "Execute", kind: "allow_once" },
                { id: "deny", label: "Cancel", kind: "reject_once" },
              ],
            },
            "direct_host",
          );

          await deviceA
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_high_long_01"]',
            )
            .click();
          const longCard = deviceA.locator(
            '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_high_long_01"]',
          );
          await deviceA.waitForFunction(
            () =>
              document
                .querySelector(
                  '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_high_long_01"]',
                )
                ?.getAttribute("data-hash-status") === "verified",
            { timeout: 5000 },
          );

          const longHoldBtn = longCard.locator('[data-option-id="run"]');
          expect(await longCard.getAttribute("data-all-fields-shown")).toBe("false");
          expect(await longHoldBtn.isDisabled()).toBe(true);

          // Expand the collapsed long field -> hold-to-approve arms!
          await longCard
            .locator('[data-testid="expand-arg-field"][data-expand-field="query"]')
            .click();
          expect(await longCard.getAttribute("data-all-fields-shown")).toBe("true");
          expect(await longHoldBtn.isDisabled()).toBe(false);

          // Deny `appr_high_long_01` so it collapses cleanly.
          await longCard.locator('[data-option-id="deny"]').click();
          await deviceA
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_high_long_01"]',
            )
            .waitFor({ state: "detached", timeout: 10000 });

          // Inject a tampered approval (bad action_hash) and prove approve stays disabled.
          server.simulator.appendDurable(mainSession, "approval.requested", {
            session_id: "main",
            approval_id: "appr_tampered_01",
            tool_name: "mail_send",
            args: { to: ["attacker@example.com"], body: "secret" },
            action_hash: `sha256:${"f".repeat(64)}`,
            title: "Tampered approval",
            risk: "normal",
            warnings: ["CROSS-HOST WARNING"],
            expires_at: "2030-12-14T15:19:00.000Z",
            options: [
              { id: "allow", label: "Allow", kind: "allow_once" },
              { id: "deny", label: "Deny", kind: "reject_once" },
            ],
          });

          const tamperedRow = deviceA.locator(
            '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_tampered_01"]',
          );
          await tamperedRow.waitFor({ state: "visible", timeout: 10000 });
          await tamperedRow.click();

          const tamperedCard = deviceA.locator(
            '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_tampered_01"]',
          );
          await deviceA.waitForFunction(
            () =>
              document
                .querySelector(
                  '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_tampered_01"]',
                )
                ?.getAttribute("data-hash-status") === "mismatch",
            { timeout: 5000 },
          );
          expect(
            await tamperedCard.locator('[data-testid="approval-hash-mismatch"]').isVisible(),
          ).toBe(true);
          expect(await tamperedCard.locator('[data-option-id="allow"]').isDisabled()).toBe(true);

          // Clear tampered approval via durable withdrawal.
          server.simulator.appendDurable(mainSession, "approval.resolved", {
            session_id: "main",
            approval_id: "appr_tampered_01",
            status: "withdrawn",
            resolved_at: new Date().toISOString(),
          });
          await tamperedRow.waitFor({ state: "detached", timeout: 10000 });

          // Cross-session + batch approve test:
          // Add a secondary session with a normal allow_once approval AND a second normal allow_once
          // approval on `main`, while `appr_resume_01` (unreviewed risk: "high") is still pending.
          const opsSession = server.hub.createSession({
            id: "ops",
            title: "Ops Cluster",
            epoch: "ep_ops",
          });
          const opsSummary = opsSession.getSummary();
          server.store.saveSession({
            id: opsSummary.id,
            title: opsSummary.title,
            status: opsSummary.status,
            is_default: opsSummary.default === true,
            epoch: opsSummary.epoch,
            last_seq: opsSummary.last_seq,
            read_seq: opsSummary.read_seq,
            updated_at: opsSummary.updated_at,
          });
          await server.simulator.requestApproval(
            {
              session_id: opsSession.id,
              approval_id: "appr_batch_ops_01",
              tool_name: "cache_flush",
              args: { region: "us-west" },
              title: "Flush staging cache",
              risk: "normal",
              host_badge: "ops",
              warnings: [],
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [
                { id: "allow", label: "Allow once", kind: "allow_once" },
                { id: "deny", label: "Deny", kind: "reject_once" },
              ],
            },
            "direct_host",
          );
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_batch_main_02",
              tool_name: "note_append",
              args: { note: "done" },
              title: "Append status note",
              risk: "normal",
              warnings: [],
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [
                { id: "allow", label: "Allow once", kind: "allow_once" },
                { id: "deny", label: "Deny", kind: "reject_once" },
              ],
            },
            "direct_host",
          );

          // Secondary session's approval appears in the dock showing its session title ("Ops Cluster").
          const opsRow = deviceA.locator(
            '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_batch_ops_01"]',
          );
          await opsRow.waitFor({ state: "visible", timeout: 10000 });
          expect(await opsRow.textContent()).toContain("Ops Cluster");

          // Batch approve button shows ONLY the 2 normal allow_once approvals (excludes unreviewed high-risk `appr_resume_01`).
          const batchBtn = deviceA.locator('[data-testid="batch-approve-button"]');
          await batchBtn.waitFor({ state: "visible", timeout: 10000 });
          expect(await batchBtn.textContent()).toContain("Approve all (2)");
          await batchBtn.click();

          // Both normal approvals resolve (including the cross-session one without switching threads),
          // while unreviewed high-risk `appr_resume_01` remains pending!
          await opsRow.waitFor({ state: "detached", timeout: 10000 });
          await deviceA
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_batch_main_02"]',
            )
            .waitFor({ state: "detached", timeout: 10000 });
          expect(
            await deviceA
              .locator(
                '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_resume_01"]',
              )
              .isVisible(),
          ).toBe(true);

          // Finally deny `appr_resume_01` and verify the dock disappears completely when empty.
          await deviceA
            .locator(
              '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_resume_01"]',
            )
            .click();
          await deviceA
            .locator(
              '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_resume_01"] [data-option-id="deny"]',
            )
            .click();

          await deviceA.waitForFunction(
            () => document.querySelectorAll('[data-region="dock"]').length === 0,
            { timeout: 10000 },
          );
          await deviceB.waitForFunction(
            () => document.querySelectorAll('[data-region="dock"]').length === 0,
            { timeout: 10000 },
          );
        } finally {
          await contextB.close();
        }
      },
    );
  }, 45000);

  test("renders Question quick replies with reply_to, dismissible Answering bar for allow_text: true, and collapses across devices", async () => {
    await withScenario(
      browser,
      {
        scenario: "proactive-briefing",
        viewport: { width: 1024, height: 800 },
      },
      async ({ server, page: deviceA }) => {
        const contextB = await browser.newContext({ viewport: { width: 1024, height: 800 } });
        const deviceB = await contextB.newPage();
        try {
          const pairB = await server.mintPairingCode();
          await deviceB.goto(pairB.url, { waitUntil: "domcontentloaded" });
          await deviceB
            .locator('[data-testid="thread-items"]')
            .waitFor({ state: "visible", timeout: 15000 });

          // `q_pb_01` (`allow_text: true`) appears in the dock and auto-binds the composer "Answering: …" bar.
          const dockQuestionA = deviceA.locator(
            '[data-region="dock"] [data-testid="question-card"][data-question-id="q_pb_01"]',
          );
          await dockQuestionA.waitFor({ state: "visible", timeout: 15000 });
          await deviceB
            .locator(
              '[data-region="dock"] [data-testid="question-card"][data-question-id="q_pb_01"]',
            )
            .waitFor({ state: "visible", timeout: 15000 });

          const replyBar = deviceA.locator('[data-testid="composer-reply-bar"]');
          await replyBar.waitFor({ state: "visible", timeout: 5000 });
          expect(await replyBar.getAttribute("data-reply-to")).toBe("q_pb_01");
          expect(await replyBar.textContent()).toContain("Answering:");

          // Dismiss the bar -> send an unrelated message without closing `q_pb_01`.
          await deviceA.locator('[data-testid="dismiss-reply-target"]').click();
          await replyBar.waitFor({ state: "detached", timeout: 5000 });

          const composerInput = deviceA.locator("#composer-input");
          await composerInput.fill("Unrelated note while prompt stays open");
          await composerInput.press("Enter");

          // Wait for unrelated message to land in thread; question MUST still be open in dock!
          await deviceA.waitForFunction(
            () =>
              (document.querySelector('[data-testid="thread-items"]')?.textContent ?? "").includes(
                "Unrelated note while prompt stays open",
              ),
            { timeout: 10000 },
          );
          expect(await dockQuestionA.isVisible()).toBe(true);

          // Re-bind via "Reply" button and send a free-form reply -> resolves `q_pb_01` with `reply_to`!
          await dockQuestionA.locator('[data-testid="question-reply-in-composer"]').click();
          await replyBar.waitFor({ state: "visible", timeout: 5000 });
          await composerInput.fill("Let's move Pat's 1:1 to Friday instead");
          await composerInput.press("Enter");

          // Collapses on BOTH Device A and Device B via SSE, and reply bar disappears.
          await dockQuestionA.waitFor({ state: "detached", timeout: 10000 });
          await deviceB
            .locator(
              '[data-region="dock"] [data-testid="question-card"][data-question-id="q_pb_01"]',
            )
            .waitFor({ state: "detached", timeout: 10000 });
          await replyBar.waitFor({ state: "detached", timeout: 5000 });

          // Request a second question (`allow_text: false`) and answer via quick-reply button.
          const mainSession = server.hub.getSession("main");
          expect(mainSession).toBeDefined();
          if (!mainSession) return;

          server.simulator.requestQuestion(mainSession, {
            question_id: "q_pb_02",
            prompt: "Confirm reminder channel?",
            options: [
              { id: "push", label: "Push notification" },
              { id: "email", label: "Email digest" },
            ],
            allow_text: false,
          });

          const q2DockA = deviceA.locator(
            '[data-region="dock"] [data-testid="question-card"][data-question-id="q_pb_02"]',
          );
          await q2DockA.waitFor({ state: "visible", timeout: 10000 });
          // No composer reply bar since `allow_text: false`.
          expect(await replyBar.count()).toBe(0);

          await q2DockA.locator('[data-testid="question-option"][data-option-id="push"]').click();

          // Resolves and collapses on both devices, and dock disappears when empty.
          await q2DockA.waitFor({ state: "detached", timeout: 10000 });
          await deviceB
            .locator(
              '[data-region="dock"] [data-testid="question-card"][data-question-id="q_pb_02"]',
            )
            .waitFor({ state: "detached", timeout: 10000 });
          await deviceA.waitForFunction(
            () => document.querySelectorAll('[data-region="dock"]').length === 0,
            { timeout: 10000 },
          );
        } finally {
          await contextB.close();
        }
      },
    );
  }, 45000);

  test("high-risk approvals offer two-step Arm -> Confirm under prefers-reduced-motion and via keyboard, preserving payload review and anti-accidental-tap protection", async () => {
    await withScenario(
      browser,
      {
        scenario: "offline-resume",
        viewport: { width: 1024, height: 800 },
      },
      async ({ server, page }) => {
        // 1. Reduced-motion mode: high-risk approval switches to two-step Arm -> Confirm
        //    and stays gated on full payload review.
        await page.emulateMedia({ reducedMotion: "reduce" });
        const longPayload = `DELETE FROM sessions WHERE active = 0; -- ${"z".repeat(160)}`;
        await server.simulator.requestApproval(
          {
            session_id: "main",
            approval_id: "appr_a11y_reduced_01",
            tool_name: "sql_exec",
            args: { query: longPayload },
            title: "Prune inactive sessions",
            risk: "high",
            warnings: ["RESTRICTED"],
            expires_at: "2030-12-14T15:19:00.000Z",
            options: [
              { id: "run", label: "Execute", kind: "allow_once" },
              { id: "deny", label: "Cancel", kind: "reject_once" },
            ],
          },
          "direct_host",
        );

        const reducedRow = page.locator(
          '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_a11y_reduced_01"]',
        );
        await reducedRow.waitFor({ state: "visible", timeout: 10000 });
        await reducedRow.click();

        const reducedCard = page.locator(
          '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_a11y_reduced_01"]',
        );
        await page.waitForFunction(
          () =>
            document
              .querySelector(
                '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_a11y_reduced_01"]',
              )
              ?.getAttribute("data-hash-status") === "verified",
          { timeout: 5000 },
        );

        const armBtn = reducedCard.locator(
          '[data-testid="approval-option-button"][data-option-id="run"]',
        );
        expect(await armBtn.getAttribute("data-high-risk-mode")).toBe("two-step");
        expect(await armBtn.textContent()).toContain("Arm Execute");
        expect(await armBtn.isDisabled()).toBe(true);

        // Expand full payload -> Arm button enables.
        await reducedCard
          .locator('[data-testid="expand-arg-field"][data-expand-field="query"]')
          .click();
        expect(await armBtn.isDisabled()).toBe(false);

        // Single click arms (does NOT resolve); focus lands on Cancel to block accidental double-tap/double-Enter.
        await armBtn.click();
        const disarmBtn = reducedCard.locator('[data-testid="approval-disarm-button"]');
        const confirmBtn = reducedCard.locator('[data-testid="approval-confirm-button"]');
        await confirmBtn.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
          "approval-disarm-button",
        );
        expect(await reducedCard.isVisible()).toBe(true);

        // Disarming via Cancel returns to Arm state without resolving.
        await disarmBtn.click();
        await armBtn.waitFor({ state: "visible", timeout: 5000 });

        // Re-arm and explicitly click Confirm -> resolves and collapses.
        await armBtn.click();
        await confirmBtn.click();
        await reducedRow.waitFor({ state: "detached", timeout: 10000 });

        // 2. Normal motion + keyboard access: Enter on Hold button arms two-step confirm,
        //    Esc disarms back to Hold button, Space -> Tab -> Enter confirms.
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await server.simulator.requestApproval(
          {
            session_id: "main",
            approval_id: "appr_a11y_kbd_01",
            tool_name: "mail_send",
            args: { to: "alex@example.com", subject: "Confirm" },
            title: "Send confirmation email",
            risk: "high",
            warnings: ["EXTERNAL RECIPIENT"],
            expires_at: "2030-12-14T15:19:00.000Z",
            options: [
              { id: "send", label: "Send", kind: "allow_once" },
              { id: "deny", label: "Cancel", kind: "reject_once" },
            ],
          },
          "direct_host",
        );

        const kbdRow = page.locator(
          '[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="appr_a11y_kbd_01"]',
        );
        await kbdRow.waitFor({ state: "visible", timeout: 10000 });
        await kbdRow.click();

        const kbdCard = page.locator(
          '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_a11y_kbd_01"]',
        );
        await page.waitForFunction(
          () =>
            document
              .querySelector(
                '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_a11y_kbd_01"]',
              )
              ?.getAttribute("data-hash-status") === "verified",
          { timeout: 5000 },
        );

        const holdBtn = kbdCard.locator(
          '[data-testid="approval-option-button"][data-option-id="send"]',
        );
        expect(await holdBtn.getAttribute("data-high-risk-mode")).toBe("hold");
        await holdBtn.focus();
        await page.keyboard.press("Enter");

        const kbdConfirm = kbdCard.locator('[data-testid="approval-confirm-button"]');
        await kbdConfirm.waitFor({ state: "visible", timeout: 5000 });
        expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
          "approval-disarm-button",
        );

        // Escape disarms without closing the card and restores focus to Hold button.
        await page.keyboard.press("Escape");
        await holdBtn.waitFor({ state: "visible", timeout: 5000 });
        expect(await kbdCard.isVisible()).toBe(true);
        expect(
          await page.evaluate(() => document.activeElement?.getAttribute("data-option-id")),
        ).toBe("send");

        // Arm via Space, Tab to Confirm, press Enter to resolve.
        await page.keyboard.press("Space");
        await kbdConfirm.waitFor({ state: "visible", timeout: 5000 });
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
          "approval-confirm-button",
        );
        await page.keyboard.press("Enter");
        await kbdRow.waitFor({ state: "detached", timeout: 10000 });
      },
    );
  }, 45000);
});
