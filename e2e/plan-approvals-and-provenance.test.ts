import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import {
  launchE2EBrowser,
  openApproval,
  waitForHashStatus,
  waitForResolvedApproval,
  withScenario,
} from "./helpers";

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

async function holdButton(page: Page, button: Locator, durationMs = 1000) {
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
          const card = await openApproval(page, "appr_plan_01");

          // Action hash verifies over the full propose_plan args.
          await waitForHashStatus(card, "verified");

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

          await waitForResolvedApproval(page, "appr_plan_01");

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

          const mismatchCard = await openApproval(page, "appr_plan_mismatch");
          await waitForHashStatus(mismatchCard, "mismatch");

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
          if (name === "mobile") {
            await mismatchCard.locator('button[aria-label="Minimize approval"]').click();
            await mismatchCard.waitFor({ state: "detached", timeout: 5000 });
          }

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

          const malformedCard = await openApproval(page, "appr_plan_malformed");
          await waitForHashStatus(malformedCard, "verified");

          await malformedCard
            .locator('[data-testid="approval-plan-malformed"]')
            .waitFor({ state: "visible", timeout: 5000 });
          expect(
            await malformedCard
              .locator('[data-testid="approval-option-button"][data-option-id="approve_plan"]')
              .isDisabled(),
          ).toBe(true);

          // Close malformed plan card before checking long-key wrapping and Approve all exclusion.
          if (name === "mobile") {
            await malformedCard.locator('button[aria-label="Minimize approval"]').click();
            await malformedCard.waitFor({ state: "detached", timeout: 5000 });
          }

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

          // Open the long-key plan card (via the overflow sheet on a phone) and verify wrapping.
          const overflowBtn = page.locator(
            '[data-region="dock"] [data-testid="dock-overflow-button"]',
          );
          let longKeyCard: Locator;
          if (name === "mobile" && (await overflowBtn.isVisible())) {
            await overflowBtn.click();
            longKeyCard = page.locator(
              '[data-testid="approval-card"][data-approval-surface="dock"][data-approval-id="appr_plan_long_key"]',
            );
            await longKeyCard.waitFor({ state: "visible", timeout: 5000 });
          } else {
            longKeyCard = await openApproval(page, "appr_plan_long_key");
          }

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
          const card = await openApproval(page, "appr_untrusted_01");

          await waitForHashStatus(card, "verified");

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
          const sendBtn = card.locator(
            '[data-testid="approval-option-button"][data-option-id="send"]',
          );
          expect(await sendBtn.getAttribute("data-hold-to-approve")).toBe("true");
          await sendBtn.click();
          await Bun.sleep(200);
          expect(await card.isVisible()).toBe(true);

          await holdButton(page, sendBtn);
          await waitForResolvedApproval(page, "appr_untrusted_01");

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

          const normCard = await openApproval(page, "appr_untrusted_normal_risk");
          await waitForHashStatus(normCard, "verified");

          const normSources = await normCard
            .locator('[data-testid="approval-provenance-source"]')
            .allTextContents();
          expect(normSources.map((s) => s.trim())).toEqual([
            "web:https://untrusted.example.test/invite",
          ]);

          const normAllowBtn = normCard.locator(
            '[data-testid="approval-option-button"][data-option-id="allow"]',
          );
          expect(await normAllowBtn.getAttribute("data-hold-to-approve")).toBe("true");
          await normAllowBtn.click();
          await Bun.sleep(200);
          expect(await normCard.isVisible()).toBe(true);

          await holdButton(page, normAllowBtn);
          await waitForResolvedApproval(page, "appr_untrusted_normal_risk");

          // Session-scoped carryover taint (e.g. 16 prior sources) collapses into a compact
          // single-line summary while staying non-dismissible and enforcing hold-to-approve.
          const manySources = Array.from({ length: 16 }, (_, i) => `mcp:work-a:tool_${i + 1}`);
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_untrusted_session_scope",
              tool_name: "schedule_update",
              args: { id: "sched_abc12345", cron: "0 9 * * 1-5" },
              title: 'Update schedule "Morning brief"',
              risk: "high",
              host_badge: "local",
              warnings: [],
              provenance: {
                integrity: "untrusted",
                confidentiality: "restricted",
                scope: "session",
                sources: manySources,
              },
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [
                { id: "allow", label: "Approve", kind: "allow_once" },
                { id: "deny", label: "Deny", kind: "reject_once" },
              ],
            },
            "direct_host",
          );

          const sessionCard = await openApproval(page, "appr_untrusted_session_scope");
          await waitForHashStatus(sessionCard, "verified");

          const sessionBanner = sessionCard.locator('[data-testid="approval-provenance-banner"]');
          expect(await sessionBanner.getAttribute("data-provenance-scope")).toBe("session");
          expect(await sessionBanner.textContent()).toContain("Untrusted session context");
          expect(await sessionBanner.textContent()).toContain("16 earlier sources");
          const collapsedHeight = (await sessionBanner.boundingBox())?.height ?? 999;
          expect(collapsedHeight).toBeLessThan(80);
          expect(
            await sessionCard
              .locator('[data-testid="approval-provenance-source"]')
              .first()
              .isVisible(),
          ).toBe(false);

          // Expanding reveals all 16 sources without horizontal overflow.
          await sessionBanner.locator("summary").click();
          expect(
            await sessionCard
              .locator('[data-testid="approval-provenance-source"]')
              .first()
              .isVisible(),
          ).toBe(true);
          expect(
            await sessionCard.locator('[data-testid="approval-provenance-source"]').count(),
          ).toBe(16);

          const sessionAllowBtn = sessionCard.locator(
            '[data-testid="approval-option-button"][data-option-id="allow"]',
          );
          expect(await sessionAllowBtn.getAttribute("data-hold-to-approve")).toBe("true");
          await holdButton(page, sessionAllowBtn);
          await waitForResolvedApproval(page, "appr_untrusted_session_scope");

          // Turn-scoped provenance shows only current-turn sources inline and collapses older session taint.
          await server.simulator.requestApproval(
            {
              session_id: "main",
              approval_id: "appr_untrusted_turn_scope",
              tool_name: "schedule_update",
              args: { id: "sched_abc12345", cron: "0 10 * * 1-5" },
              title: 'Update schedule "Morning brief"',
              risk: "high",
              host_badge: "local",
              warnings: [],
              provenance: {
                integrity: "untrusted",
                confidentiality: "restricted",
                scope: "turn",
                sources: ["web_search", ...manySources.slice(0, 15)],
                turn_sources: ["web_search"],
              },
              expires_at: "2030-12-14T15:19:00.000Z",
              options: [
                { id: "allow", label: "Approve", kind: "allow_once" },
                { id: "deny", label: "Deny", kind: "reject_once" },
              ],
            },
            "direct_host",
          );

          const turnCard = await openApproval(page, "appr_untrusted_turn_scope");
          await waitForHashStatus(turnCard, "verified");
          const turnBanner = turnCard.locator('[data-testid="approval-provenance-banner"]');
          expect(await turnBanner.getAttribute("data-provenance-scope")).toBe("turn");
          expect(
            await turnCard
              .locator('[data-testid="approval-provenance-source"]')
              .first()
              .textContent(),
          ).toBe("web_search");
          expect(
            await turnCard
              .locator('[data-testid="approval-provenance-source"]')
              .first()
              .isVisible(),
          ).toBe(true);
          expect(
            await turnCard.locator('[data-testid="approval-provenance-source"]').nth(1).isVisible(),
          ).toBe(false);
          expect(await turnBanner.locator("summary").textContent()).toContain(
            "+15 earlier in session",
          );
          const turnAllowBtn = turnCard.locator(
            '[data-testid="approval-option-button"][data-option-id="allow"]',
          );
          expect(await turnAllowBtn.getAttribute("data-hold-to-approve")).toBe("true");
          await turnAllowBtn.click();
          await Bun.sleep(200);
          expect(await turnCard.isVisible()).toBe(true);
          await holdButton(page, turnAllowBtn);
          await waitForResolvedApproval(page, "appr_untrusted_turn_scope");
        },
      );
    }, 45000);
  }
});
