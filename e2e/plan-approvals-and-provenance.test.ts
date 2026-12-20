import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1024, height: 800 } },
  { name: "mobile", viewport: { width: 390, height: 844 } },
] as const;

async function openDockApproval(page: Page, approvalId: string) {
  const row = page.locator(
    `[data-region="dock"] [data-testid="dock-approval-row"][data-approval-id="${approvalId}"]`,
  );
  await row.waitFor({ state: "visible", timeout: 15000 });
  await row.click();

  const card = page.locator(
    `[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="${approvalId}"]`,
  );
  await card.waitFor({ state: "visible", timeout: 5000 });
  return { row, card };
}

async function holdButton(page: Page, selector: string, durationMs = 1000) {
  const button = page.locator(selector);
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await Bun.sleep(durationMs);
  await page.mouse.up();
}

describe("E2E: Plan approvals (propose_plan) and untrusted provenance banners", () => {
  for (const { name, viewport } of VIEWPORTS) {
    test(`[${name}] renders propose_plan steps expanded by default, approves valid plans, and locks out hash-mismatch and malformed plans`, async () => {
      await withScenario(
        browser,
        {
          scenario: "plan-approval",
          viewport,
        },
        async ({ server, page }) => {
          const { row, card } = await openDockApproval(page, "appr_plan_01");

          // Action hash verifies over the full propose_plan args.
          await page.waitForFunction(
            () =>
              document
                .querySelector(
                  '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_plan_01"]',
                )
                ?.getAttribute("data-hash-status") === "verified",
            { timeout: 5000 },
          );

          // All 3 steps render in order with every step expanded by default showing exact arguments.
          const stepSummary = await card.evaluate((el) => {
            const steps = Array.from(
              el.querySelectorAll<HTMLLIElement>('[data-testid="approval-plan-step"]'),
            );
            return steps.map((step) => ({
              index: step.getAttribute("data-step-index"),
              tool: step
                .querySelector('[data-testid="approval-plan-step-tool"]')
                ?.textContent?.trim(),
              expanded: step.getAttribute("data-step-expanded"),
              argsText:
                step.querySelector('[data-testid="approval-plan-step-args"]')?.textContent ?? "",
            }));
          });

          expect(stepSummary).toHaveLength(3);
          expect(stepSummary.map((s) => s.tool)).toEqual(["file_write", "git_tag", "slack_post"]);
          expect(stepSummary.every((s) => s.expanded === "true")).toBe(true);
          expect(stepSummary[0]?.argsText).toContain('"path": "CHANGELOG.md"');
          expect(stepSummary[0]?.argsText).toContain("v2.4.0");
          expect(stepSummary[1]?.argsText).toContain('"message": "Release v2.4.0"');
          expect(stepSummary[2]?.argsText).toContain('"channel": "#ops"');

          // Hiding any step disarms plan approval; re-expanding re-arms it.
          const approveBtn = card.locator(
            '[data-testid="approval-option-button"][data-option-id="approve_plan"]',
          );
          const cancelBtn = card.locator(
            '[data-testid="approval-option-button"][data-option-id="deny"]',
          );
          expect(await approveBtn.isEnabled()).toBe(true);

          const firstStepToggle = card.locator(
            '[data-testid="approval-plan-step"][data-step-index="0"] [data-testid="approval-plan-step-toggle"]',
          );
          await firstStepToggle.click();
          expect(await card.getAttribute("data-all-steps-shown")).toBe("false");
          expect(await approveBtn.isDisabled()).toBe(true);
          expect(await cancelBtn.isEnabled()).toBe(true);

          await firstStepToggle.click();
          expect(await card.getAttribute("data-all-steps-shown")).toBe("true");
          expect(await approveBtn.isEnabled()).toBe(true);

          // Approve the valid plan -> resolves and collapses into the thread.
          await approveBtn.click();

          await row.waitFor({ state: "detached", timeout: 10000 });
          await page
            .locator(
              '[data-region="thread"] [data-row-kind="approval"][data-approval-id="appr_plan_01"][data-approval-status="resolved"]',
            )
            .waitFor({ state: "visible", timeout: 10000 });

          // Inject a hash-mismatched propose_plan approval -> must lock out approval.
          const mainSession = server.hub.getSession("main");
          expect(mainSession).not.toBeNull();
          if (!mainSession) return;

          mainSession.appendDurable("approval.requested", {
            session_id: "main",
            approval_id: "appr_plan_mismatch",
            tool_name: "propose_plan",
            args: {
              steps: [{ tool_name: "git_tag", args: { tag: "v9.9.9" } }],
            },
            action_hash: `sha256:${"0".repeat(64)}`,
            title: "Tampered release plan",
            risk: "normal",
            warnings: [],
            expires_at: "2030-12-14T15:19:00.000Z",
            options: [
              { id: "approve_plan", label: "Approve plan", kind: "allow_once" },
              { id: "deny", label: "Cancel", kind: "reject_once" },
            ],
          });

          const { card: mismatchCard } = await openDockApproval(page, "appr_plan_mismatch");
          await page.waitForFunction(
            () =>
              document
                .querySelector(
                  '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_plan_mismatch"]',
                )
                ?.getAttribute("data-hash-status") === "mismatch",
            { timeout: 5000 },
          );

          await mismatchCard
            .locator('[data-testid="approval-hash-mismatch"]')
            .waitFor({ state: "visible", timeout: 5000 });
          expect(
            await mismatchCard
              .locator('[data-testid="approval-option-button"][data-option-id="approve_plan"]')
              .isDisabled(),
          ).toBe(true);
          expect(
            await mismatchCard
              .locator('[data-testid="approval-option-button"][data-option-id="deny"]')
              .isEnabled(),
          ).toBe(true);

          // Close mismatch card before opening malformed plan card.
          await mismatchCard.locator('button[aria-label="Close approval card"]').click();
          await mismatchCard.waitFor({ state: "detached", timeout: 5000 });

          // Inject a malformed propose_plan (valid hash, empty steps) -> must lock out approval.
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_plan_malformed",
              tool_name: "propose_plan",
              args: { steps: [] },
              title: "Malformed empty plan",
              risk: "normal",
              warnings: [],
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [
                { id: "approve_plan", label: "Approve plan", kind: "allow_once" },
                { id: "deny", label: "Cancel", kind: "reject_once" },
              ],
            },
            "direct_host",
          );

          const { card: malformedCard } = await openDockApproval(page, "appr_plan_malformed");
          await page.waitForFunction(
            () =>
              document
                .querySelector(
                  '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_plan_malformed"]',
                )
                ?.getAttribute("data-hash-status") === "verified",
            { timeout: 5000 },
          );

          await malformedCard
            .locator('[data-testid="approval-plan-malformed"]')
            .waitFor({ state: "visible", timeout: 5000 });
          expect(
            await malformedCard
              .locator('[data-testid="approval-option-button"][data-option-id="approve_plan"]')
              .isDisabled(),
          ).toBe(true);

          // Close malformed plan card before checking long-key wrapping and Approve all exclusion.
          await malformedCard.locator('button[aria-label="Close approval card"]').click();
          await malformedCard.waitFor({ state: "detached", timeout: 5000 });

          // Inject a valid plan with a 500-char key + array value, plus two normal approvals.
          // Unopened plans must never be counted in Approve all, and a 500-char key must stay inside the card.
          const longKey = "k".repeat(500);
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_plan_long_key",
              tool_name: "propose_plan",
              args: {
                steps: [
                  {
                    tool_name: "issue_label",
                    args: {
                      [longKey]: "v",
                      labels: ["alpha", "beta"],
                    },
                  },
                ],
              },
              title: "Plan with long key",
              risk: "normal",
              warnings: [],
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [
                { id: "approve_plan", label: "Approve plan", kind: "allow_once" },
                { id: "deny", label: "Cancel", kind: "reject_once" },
              ],
            },
            "direct_host",
          );
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_batch_norm_1",
              tool_name: "calendar_block",
              args: { title: "Focus 1", duration_minutes: 15 },
              title: "Normal approval 1",
              risk: "normal",
              warnings: [],
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [{ id: "allow", label: "Allow once", kind: "allow_once" }],
            },
            "direct_host",
          );
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_batch_norm_2",
              tool_name: "calendar_block",
              args: { title: "Focus 2", duration_minutes: 15 },
              title: "Normal approval 2",
              risk: "normal",
              warnings: [],
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [{ id: "allow", label: "Allow once", kind: "allow_once" }],
            },
            "direct_host",
          );

          // Approve all must only count the 2 normal approvals, never the unopened plan.
          const batchBtn = page.locator(
            '[data-region="dock"] [data-testid="batch-approve-button"]',
          );
          await batchBtn.waitFor({ state: "visible", timeout: 10000 });
          expect(await batchBtn.textContent()).toBe("Approve all (2)");

          // Open the long-key plan card (via overflow sheet if needed on small stacks) and verify wrapping.
          const overflowBtn = page.locator(
            '[data-region="dock"] [data-testid="dock-overflow-button"]',
          );
          if (await overflowBtn.isVisible()) {
            await overflowBtn.click();
          }
          const longKeyCard = page.locator(
            '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_plan_long_key"]',
          );
          if (!(await longKeyCard.isVisible())) {
            const longKeyRow = page.locator(
              '[data-testid="dock-approval-row"][data-approval-id="appr_plan_long_key"]',
            );
            await longKeyRow.waitFor({ state: "visible", timeout: 5000 });
            await longKeyRow.click();
          }
          await longKeyCard.waitFor({ state: "visible", timeout: 5000 });

          const layoutCheck = await longKeyCard.evaluate((el, key) => {
            const cardRect = el.getBoundingClientRect();
            const pre = el.querySelector<HTMLElement>(
              '[data-testid="approval-plan-step-args-json"]',
            );
            const step = el.querySelector<HTMLElement>('[data-testid="approval-plan-step"]');
            const preRect = pre?.getBoundingClientRect();
            const stepRect = step?.getBoundingClientRect();
            return {
              text: pre?.textContent ?? "",
              containsFullKey: (pre?.textContent ?? "").includes(`"${key}"`),
              cardOverflowX: el.scrollWidth > el.clientWidth + 1,
              preOverflowX: pre ? pre.scrollWidth > pre.clientWidth + 1 : true,
              preRightWithinCard: preRect ? preRect.right <= cardRect.right + 1 : false,
              stepRightWithinCard: stepRect ? stepRect.right <= cardRect.right + 1 : false,
              docOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            };
          }, longKey);

          expect(layoutCheck.containsFullKey).toBe(true);
          expect(layoutCheck.text).toContain('"labels": [\n    "alpha",\n    "beta"\n  ]');
          expect(layoutCheck.cardOverflowX).toBe(false);
          expect(layoutCheck.preOverflowX).toBe(false);
          expect(layoutCheck.preRightWithinCard).toBe(true);
          expect(layoutCheck.stepRightWithinCard).toBe(true);
          expect(layoutCheck.docOverflowX).toBe(false);
        },
      );
    }, 45000);

    test(`[${name}] shows a non-dismissible provenance banner naming sources and enforces hold-to-approve for untrusted provenance`, async () => {
      await withScenario(
        browser,
        {
          scenario: "untrusted-provenance",
          viewport,
        },
        async ({ server, page }) => {
          const { row, card } = await openDockApproval(page, "appr_untrusted_01");

          await page.waitForFunction(
            () =>
              document
                .querySelector(
                  '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_untrusted_01"]',
                )
                ?.getAttribute("data-hash-status") === "verified",
            { timeout: 5000 },
          );

          // Non-dismissible provenance banner lists all sources without horizontal overflow.
          const bannerCheck = await card.evaluate((el) => {
            const banner = el.querySelector<HTMLElement>(
              '[data-testid="approval-provenance-banner"]',
            );
            const sources = Array.from(
              el.querySelectorAll<HTMLElement>('[data-testid="approval-provenance-source"]'),
            ).map((node) => node.textContent?.trim() ?? "");
            const dismissButtons = banner ? banner.querySelectorAll("button").length : -1;
            const overflow = banner ? banner.scrollWidth > banner.clientWidth + 1 : true;
            return {
              visible: Boolean(banner && banner.getBoundingClientRect().height > 0),
              role: banner?.getAttribute("role"),
              confidentiality: banner?.getAttribute("data-provenance-confidentiality"),
              sources,
              dismissButtons,
              overflow,
            };
          });

          expect(bannerCheck.visible).toBe(true);
          expect(bannerCheck.role).toBe("alert");
          expect(bannerCheck.confidentiality).toBe("restricted");
          expect(bannerCheck.sources).toEqual([
            "mail:vendor@external.example.com",
            "web:https://invoice.example.test/4821",
          ]);
          expect(bannerCheck.dismissButtons).toBe(0);
          expect(bannerCheck.overflow).toBe(false);

          // Quick click MUST NOT resolve; hold-to-approve (> 850ms) resolves.
          const sendSelector =
            '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_untrusted_01"] [data-testid="approval-option-button"][data-option-id="send"]';
          const sendBtn = page.locator(sendSelector);
          expect(await sendBtn.getAttribute("data-hold-to-approve")).toBe("true");
          await sendBtn.click();
          await Bun.sleep(200);
          expect(await card.isVisible()).toBe(true);

          await holdButton(page, sendSelector);
          await row.waitFor({ state: "detached", timeout: 10000 });
          await page
            .locator(
              '[data-region="thread"] [data-row-kind="approval"][data-approval-id="appr_untrusted_01"][data-approval-status="resolved"]',
            )
            .waitFor({ state: "visible", timeout: 10000 });

          // Even when backend sets risk: "normal", untrusted provenance still enforces hold-to-approve.
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_untrusted_normal_risk",
              tool_name: "calendar_block",
              args: { title: "External invite", duration_minutes: 30 },
              title: "Add calendar event from web link",
              risk: "normal",
              warnings: [],
              provenance: {
                integrity: "untrusted",
                sources: ["web:https://untrusted.example.test/invite"],
              },
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [
                { id: "allow", label: "Allow once", kind: "allow_once" },
                { id: "deny", label: "Deny", kind: "reject_once" },
              ],
            },
            "direct_host",
          );

          const { row: normRow, card: normCard } = await openDockApproval(
            page,
            "appr_untrusted_normal_risk",
          );
          await page.waitForFunction(
            () =>
              document
                .querySelector(
                  '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_untrusted_normal_risk"]',
                )
                ?.getAttribute("data-hash-status") === "verified",
            { timeout: 5000 },
          );

          const normSources = await normCard
            .locator('[data-testid="approval-provenance-source"]')
            .allTextContents();
          expect(normSources.map((s) => s.trim())).toEqual([
            "web:https://untrusted.example.test/invite",
          ]);

          const normAllowSelector =
            '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_untrusted_normal_risk"] [data-testid="approval-option-button"][data-option-id="allow"]';
          expect(await page.locator(normAllowSelector).getAttribute("data-hold-to-approve")).toBe(
            "true",
          );
          await page.locator(normAllowSelector).click();
          await Bun.sleep(200);
          expect(await normCard.isVisible()).toBe(true);

          await holdButton(page, normAllowSelector);
          await normRow.waitFor({ state: "detached", timeout: 10000 });
        },
      );
    }, 45000);
  }
});
