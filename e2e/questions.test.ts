import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { generateUuidV7 } from "../packages/protocol/src/conformance";
import type { ReferenceServerHandle } from "../packages/reference-server/src/server";
import { launchE2EBrowser, mintBearerToken, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

/** Have the agent ask, then return its thread card. */
async function ask(server: ReferenceServerHandle, page: Page, keyword: string) {
  const token = await mintBearerToken(server);
  const res = await fetch(`${server.url}/usp/v1/sessions/main/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ idempotency_key: generateUuidV7(), text: keyword }),
  });
  expect(res.status).toBe(202);
  // Open in the thread, the card is in view at any width, so the dock shows no duplicate.
  const card = page.locator('[data-testid="question-card"][data-question-surface="thread"]');
  await card.waitFor({ state: "visible", timeout: 15000 });
  return card;
}

function answers(server: ReferenceServerHandle) {
  const events = server.hub.getSession("main")?.getHistory({ limit: 200 }).events ?? [];
  return events.flatMap((e) =>
    e.event === "message.created" && "option_ids" in e.data ? [e.data] : [],
  );
}

describe("E2E: multi-select and single-select question cards", () => {
  for (const viewport of [
    { width: 1024, height: 800 },
    { width: 390, height: 844 },
  ]) {
    test(`at ${viewport.width}px: keyboard multi-select with a note survives the outbox, single-select is one tap, history marks the choices`, async () => {
      await withScenario(browser, { viewport }, async ({ server, context, page }) => {
        const card = await ask(server, page, "multi-question");
        expect(await card.locator('[data-testid="question-countdown"]').textContent()).toMatch(
          /^1[45]m/,
        );

        // Screen-reader names: each checkbox is named by its label and described separately.
        const lint = card.getByRole("checkbox", { name: "Lint", exact: true });
        const tests = card.getByRole("checkbox", { name: "Tests", exact: true });
        const submit = card.getByRole("button", { name: "Submit" });
        expect(await submit.isDisabled()).toBe(true);

        // A pointer pick must survive the thread moving on underneath the open card.
        await card.getByText("Lint", { exact: true }).click();
        expect(await lint.isChecked()).toBe(true);
        const token = await mintBearerToken(server, "e2e-other");
        await fetch(`${server.url}/usp/v1/sessions/main/messages`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ idempotency_key: generateUuidV7(), text: "Anything else?" }),
        });
        await page.getByText('Working on "Anything else?"').waitFor({ timeout: 15000 });
        await Bun.sleep(1500);
        expect(await lint.isChecked()).toBe(true);
        await lint.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Space");
        expect(await lint.isChecked()).toBe(true);
        expect(await tests.isChecked()).toBe(true);
        await card.getByRole("textbox", { name: "Note" }).fill("Skip the slow ones.");

        await context.setOffline(true);
        await card.getByRole("textbox", { name: "Note" }).press("Enter");
        const pending = page.locator('[data-optimistic="true"]');
        await pending.waitFor({ state: "attached" });
        expect(await pending.textContent()).toContain("Lint, Tests");
        expect(answers(server)).toHaveLength(0);
        await context.setOffline(false);

        const history = page.locator('[data-row-kind="question"][data-question-status="answered"]');
        await history.waitFor({ state: "visible", timeout: 15000 });
        const [multi] = answers(server);
        expect(multi).toMatchObject({
          option_ids: ["lint", "tests"],
          parts: [{ type: "text", text: "Lint, Tests\nSkip the slow ones." }],
        });

        await history.locator("button").first().click();
        const chosen = history.locator('[data-testid="question-expanded-option"][data-chosen]');
        await chosen.first().waitFor({ state: "visible" });
        expect(
          await chosen.evaluateAll((els) => els.map((el) => el.getAttribute("data-option-id"))),
        ).toEqual(["lint", "tests"]);

        const single = await ask(server, page, "strict-question");
        await single.getByRole("button", { name: "16:00 UTC" }).click();
        await page
          .locator('[data-row-kind="question"][data-question-status="answered"]')
          .nth(1)
          .waitFor({ state: "visible", timeout: 15000 });
        expect(answers(server)[1]).toMatchObject({
          option_ids: ["opt_16"],
          parts: [{ type: "text", text: "16:00 UTC" }],
        });
      });
    }, 60_000);
  }
});
