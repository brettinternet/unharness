import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Locator, Page, Route } from "playwright";
import { generateUuidV7 } from "../packages/protocol/src/conformance";
import { openPreview, randomBase64Url } from "../packages/protocol/src/server";
import type { ReferenceServerHandle } from "../packages/reference-server/src/server";
import { sampleQuestionGroup } from "../packages/reference-server/src/simulator";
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

function answers(server: ReferenceServerHandle, key = "option_ids") {
  const events = server.hub.getSession("main")?.getHistory({ limit: 200 }).events ?? [];
  return events.flatMap((e) => (e.event === "message.created" && key in e.data ? [e.data] : []));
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

/** Condition wait for state that only the server process can see. */
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for server state");
    await Bun.sleep(20);
  }
}

describe("E2E: grouped questions", () => {
  for (const viewport of [
    { width: 1024, height: 800 },
    { width: 390, height: 844 },
  ]) {
    test(`at ${viewport.width}px: one Needs You item; answers survive minimizing, are revised, and are submitted once`, async () => {
      await withScenario(
        browser,
        {
          scenario: "proactive-briefing",
          viewport,
          serverOptions: {
            push: {
              homeOrigin: "https://agent.example.com",
              vapidSubject: "https://agent.example.com",
            },
          },
          beforeNavigate: async (_server, page) => {
            await page.addInitScript(() => {
              Object.defineProperty(navigator, "setAppBadge", {
                configurable: true,
                value: async (count: number) => {
                  (window as unknown as { __badge?: number }).__badge = count;
                },
              });
            });
          },
        },
        async ({ server, page }) => {
          const token = await mintBearerToken(server);
          const headers = {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          };
          const previewKey = randomBase64Url(32);
          const subscribed = await fetch(`${server.url}/usp/v1/push/subscriptions`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              endpoint: "https://web.push.apple.com/sub-group",
              keys: { p256dh: "BGroupKey", auth: "GroupAuth" },
              preview_key: previewKey,
            }),
          });
          expect(subscribed.status).toBe(200);

          // Asked in a session that is not open, so it arrives as a dock line.
          const alerts = server.hub.getSession("alerts");
          if (!alerts) throw new Error("Missing alerts session");
          const before = server.hub.getAttention();
          const expected = before.pending_approvals.length + before.open_questions.length + 1;
          const askGroup = () =>
            server.simulator.requestQuestion(alerts, sampleQuestionGroup()).question_id;
          const askOddIds = () => {
            const group = sampleQuestionGroup();
            const [first, second] = group.questions;
            if (!first || !second) throw new Error("Missing members");
            const questions = [
              { ...first, id: "constructor" },
              { ...second, id: "__proto__" },
            ];
            return server.simulator.requestQuestion(alerts, { ...group, questions }).question_id;
          };
          const questionId = askGroup();

          // One group is one doorbell, one badge count, and one Needs You line.
          const doorbells = () =>
            server.sentPushes.filter((p) => p.message.notification.data.target_id === questionId);
          await until(() => doorbells().length > 0);
          expect(doorbells()).toHaveLength(1);
          const [doorbell] = doorbells();
          if (!doorbell) throw new Error("Missing doorbell");
          expect(doorbell.message.app_badge).toBe(expected);
          expect(await openPreview(previewKey, doorbell.message.notification.data)).toMatchObject({
            body: "How should I ship this release?",
          });
          await page.waitForFunction(
            (count) => (window as unknown as { __badge?: number }).__badge === count,
            expected,
          );

          const row = page.locator(
            `[data-region="dock"] [data-testid="dock-question-row"][data-question-id="${questionId}"]`,
          );
          await row.waitFor({ state: "visible", timeout: 15000 });
          expect(await row.count()).toBe(1);
          expect(await row.textContent()).toContain("4 questions");

          const card = page.locator(
            `[data-testid="question-card"][data-question-surface="dock"][data-question-id="${questionId}"]`,
          );
          const tab = (name: string) => card.getByRole("button", { name: new RegExp(`^${name}`) });
          const submit = card.locator('[data-testid="question-submit"]');
          const next = card.locator('[data-testid="question-next"]');
          await row.click();
          await card.waitFor({ state: "visible" });
          // The card holds its height while the user moves between members.
          const height = () => card.evaluate((el) => (el as HTMLElement).offsetHeight);
          const firstHeight = await height();

          await card.getByRole("radio", { name: "Staging", exact: true }).check();
          await next.click();
          expect(await height()).toBe(firstHeight);
          await card.getByRole("checkbox", { name: "Lint", exact: true }).check();
          await tab("Notes").click();
          await card.getByRole("textbox", { name: "Notes" }).fill("Watch the migration.");

          await card.getByRole("button", { name: "Minimize question" }).click();
          await card.waitFor({ state: "detached" });
          await row.click();
          await card.waitFor({ state: "visible" });
          expect(await tab("Notes").getAttribute("aria-current")).toBe("step");
          expect(await card.getByRole("textbox", { name: "Notes" }).inputValue()).toBe(
            "Watch the migration.",
          );
          // Three of four are answered: nothing can be sent yet.
          expect(await submit.isDisabled()).toBe(true);
          expect(await card.locator('[data-testid="question-step"][data-answered]').count()).toBe(
            3,
          );

          // Revise an earlier answer.
          await tab("Target").click();
          expect(await card.getByRole("radio", { name: "Staging" }).isChecked()).toBe(true);
          await card.getByRole("radio", { name: "Production" }).check();
          await tab("Checks").click();
          expect(await card.getByRole("checkbox", { name: "Lint" }).isChecked()).toBe(true);
          await card.getByRole("checkbox", { name: "Tests", exact: true }).check();
          await tab("Timing").click();
          await card.getByRole("radio", { name: "Tonight" }).check();
          await submit.click();

          await card.waitFor({ state: "detached", timeout: 15000 });
          await row.waitFor({ state: "detached", timeout: 15000 });
          const replies = alerts
            .getHistory({ limit: 200 })
            .events.flatMap((e) =>
              e.event === "message.created" && e.data.reply_to === questionId ? [e.data] : [],
            );
          expect(replies).toHaveLength(1);
          expect(replies[0]).toMatchObject({
            answers: [
              { id: "target", option_ids: ["prod"] },
              { id: "checks", option_ids: ["lint", "tests"] },
              { id: "timing", option_ids: ["later"] },
              { id: "notes", text: "Watch the migration." },
            ],
            parts: [
              {
                type: "text",
                text: "Target: Production\nChecks: Lint, Tests\nTiming: Tonight\nNotes: Watch the migration.",
              },
            ],
          });

          // Resolved elsewhere while this device has the card open: it closes here too.
          const secondId = askOddIds();
          const secondRow = page.locator(
            `[data-testid="dock-question-row"][data-question-id="${secondId}"]`,
          );
          await secondRow.click();
          const secondCard = page.locator(
            `[data-testid="question-card"][data-question-id="${secondId}"]`,
          );
          await secondCard.waitFor({ state: "visible" });
          await secondCard.getByRole("radio", { name: "Staging" }).check();
          expect(
            await secondCard.locator('[data-testid="question-step"][data-answered]').count(),
          ).toBe(1);
          const dismissed = await fetch(
            `${server.url}/usp/v1/sessions/alerts/questions/${secondId}`,
            { method: "DELETE", headers },
          );
          expect(dismissed.status).toBe(204);
          await secondCard.waitFor({ state: "detached", timeout: 15000 });
          await secondRow.waitFor({ state: "detached", timeout: 15000 });
        },
      );
    }, 60_000);
  }

  test("the thread card submits by keyboard, shows each choice in history, and closes on a second device", async () => {
    await withScenario(browser, { viewport: { width: 1024, height: 800 } }, async (session) => {
      const { server, page, context } = session;
      // The service worker must control the page for the offline reload below.
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await page.reload();
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      const card = await ask(server, page, "grouped-question");
      const other = await context.newPage();
      await other.goto(page.url(), { waitUntil: "domcontentloaded" });
      const otherCard = other.locator(
        '[data-testid="question-card"][data-question-surface="thread"]',
      );
      await otherCard.waitFor({ state: "visible", timeout: 15000 });

      await card.getByRole("radio", { name: "Staging", exact: true }).focus();
      await page.keyboard.press("Space");
      await card.locator('[data-testid="question-next"]').press("Enter");
      await card.getByRole("checkbox", { name: "Lint", exact: true }).check();
      await card.locator('[data-testid="question-next"]').click();
      // A chosen radio clears, by pointer and by keyboard, so a typed answer can stand alone.
      const now = card.getByRole("radio", { name: "Now" });
      await now.check();
      await now.click();
      expect(await now.isChecked()).toBe(false);
      await now.focus();
      await page.keyboard.press("Space");
      expect(await now.isChecked()).toBe(true);
      await page.keyboard.press("Space");
      expect(await now.isChecked()).toBe(false);
      await now.check();
      await card.locator('[data-testid="question-next"]').click();
      const notes = card.getByRole("textbox", { name: "Notes" });
      await notes.fill("None.");

      // Queued offline, the group cannot be revised into a second reply.
      await context.setOffline(true);
      await notes.press("Enter");
      await card.getByText("Waiting to send").waitFor({ state: "visible" });
      expect(await card.locator('[data-testid="question-submit"]').isDisabled()).toBe(true);
      expect(await notes.isDisabled()).toBe(true);
      // A reload drops the unsent draft; the locked card still shows what is queued.
      await page.reload();
      await card.getByText("Waiting to send").waitFor({ state: "visible", timeout: 15000 });
      expect(await card.getByRole("radio", { name: "Staging" }).isChecked()).toBe(true);
      expect(await card.locator('input[aria-label="Notes"]').inputValue()).toBe("None.");
      expect(await card.locator('[data-testid="question-step"][data-answered]').count()).toBe(4);
      await context.setOffline(false);

      const history = page.locator('[data-row-kind="question"][data-question-status="answered"]');
      await history.waitFor({ state: "visible", timeout: 15000 });
      await otherCard.waitFor({ state: "detached", timeout: 15000 });
      await history.locator("button").first().click();
      const chosen = history.locator('[data-testid="question-expanded-option"][data-chosen]');
      await chosen.first().waitFor({ state: "visible" });
      expect(
        await chosen.evaluateAll((els) => els.map((el) => el.getAttribute("data-option-id"))),
      ).toEqual(["staging", "lint", "now"]);
      expect(answers(server, "answers")).toHaveLength(1);
    });
  }, 60_000);
});

describe("E2E: queued answers to plain questions", () => {
  for (const viewport of [
    { width: 1200, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`at ${viewport.width}px: a queued answer locks its card through an offline reload and is sent once; a rejected one unlocks it`, async () => {
      await withScenario(browser, { viewport }, async ({ server, context, page }) => {
        // The service worker must control the page for the offline reload below.
        await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
        await page.reload();
        await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
        await page.locator('[data-testid="thread-items"]').waitFor({ timeout: 15000 });

        const session = server.hub.getSession("main");
        if (!session) throw new Error("Missing main session");
        const options = [
          { id: "one", label: "One" },
          { id: "two", label: "Two" },
        ];
        const ask = (prompt: string, extra: object) =>
          server.simulator.requestQuestion(session, {
            prompt,
            options,
            allow_text: false,
            ...extra,
          }).question_id;
        const single = ask("Pick one", {});
        const multi = ask("Pick some", { multi_select: true, allow_text: true });
        const text = ask("Say something", { options: [], allow_text: true });
        const card = (id: string) =>
          page.locator(`[data-question-surface="thread"][data-question-id="${id}"]`);
        const composer = page.locator("#composer-input");
        const bound = page.locator(`[data-reply-to="${text}"]`);
        for (const id of [single, multi, text]) {
          await card(id).waitFor({ state: "attached", timeout: 15000 });
        }
        await bound.waitFor();

        await context.setOffline(true);
        await card(single).getByRole("button", { name: "Two" }).click();
        await card(multi).getByRole("checkbox", { name: "One" }).check();
        await card(multi).getByRole("textbox", { name: "Note" }).fill("and more");
        await card(multi).getByRole("button", { name: "Submit" }).click();
        await composer.fill("typed answer");
        await composer.press("Enter");

        const expectQueued = async () => {
          for (const id of [single, multi, text]) {
            await card(id).getByText("Waiting to send").waitFor({ timeout: 15000 });
          }
          const picked = card(single).getByRole("button", { name: "Two", pressed: true });
          expect(await picked.isDisabled()).toBe(true);
          expect(await card(single).getByRole("button", { name: "One" }).isDisabled()).toBe(true);
          expect(await card(multi).getByRole("checkbox", { name: "One" }).isChecked()).toBe(true);
          const note = card(multi).locator('[data-testid="question-note"]');
          expect(await note.inputValue()).toBe("and more");
          expect(await card(multi).getByRole("button", { name: "Submit" }).isDisabled()).toBe(true);
          const typed = card(text).locator('[data-testid="question-queued-reply"]');
          expect(await typed.textContent()).toBe("typed answer");
          // The composer no longer answers a question that already has its answer.
          expect(await bound.count()).toBe(0);
        };
        await expectQueued();
        await page.reload();
        await expectQueued();

        await context.setOffline(false);
        await page
          .locator('[data-row-kind="question"][data-question-status="answered"]')
          .nth(2)
          .waitFor({ timeout: 15000 });
        const replies = (id: string) =>
          session
            .getHistory({ limit: 200 })
            .events.filter((e) => e.event === "message.created" && e.data.reply_to === id);
        for (const id of [single, multi, text]) expect(replies(id)).toHaveLength(1);
        expect(await page.locator('[data-optimistic-status="failed"]').count()).toBe(0);

        // A rejected reply leaves the still-open question answerable again.
        const again = ask("Pick again", {});
        await card(again).waitFor({ timeout: 15000 });
        await page.route(
          "**/sessions/main/messages",
          (route) =>
            route.fulfill({
              status: 422,
              contentType: "application/problem+json",
              body: JSON.stringify({ status: 422, code: "invalid_request", detail: "Not now" }),
            }),
          { times: 1 },
        );
        await card(again).getByRole("button", { name: "One" }).click();
        const failed = page.locator('[data-optimistic-status="failed"]');
        await failed.getByTestId("optimistic-retry").waitFor();
        await failed.getByTestId("optimistic-edit").waitFor();
        await card(again).getByRole("button", { name: "Two" }).click();
        await card(again).waitFor({ state: "detached", timeout: 15000 });
        expect(replies(again)).toHaveLength(1);
      });
    }, 60_000);
  }
});

describe("E2E: late answers from another session's card", () => {
  for (const viewport of [
    { width: 1200, height: 844 },
    { width: 390, height: 844 },
  ]) {
    test(`at ${viewport.width}px: the rejection is announced on screen and the text survives reloads until edited`, async () => {
      await withScenario(
        browser,
        { scenario: "proactive-briefing", viewport },
        async ({ server, context, page }) => {
          const alerts = server.hub.getSession("alerts");
          if (!alerts) throw new Error("Missing alerts session");
          const questionId = server.simulator.requestQuestion(alerts, {
            prompt: "Which checks?",
            options: [{ id: "lint", label: "Lint" }],
            multi_select: true,
            allow_text: true,
          }).question_id;
          await page
            .locator(`[data-testid="dock-question-row"][data-question-id="${questionId}"]`)
            .click();
          const card = page.locator(
            `[data-testid="question-card"][data-question-surface="dock"][data-question-id="${questionId}"]`,
          );
          await card.getByRole("checkbox", { name: "Lint" }).check();
          await card.getByRole("textbox", { name: "Note" }).fill("Typed too late.");

          // Queued offline, then another device wins the race.
          await context.setOffline(true);
          await card.getByRole("button", { name: "Submit" }).click();
          await card.getByText("Waiting to send").waitFor();
          const token = await mintBearerToken(server);
          const won = await fetch(`${server.url}/usp/v1/sessions/alerts/messages`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              idempotency_key: generateUuidV7(),
              reply_to: questionId,
              option_ids: ["lint"],
            }),
          });
          expect(won.status).toBe(202);
          await context.setOffline(false);

          const notice = page.locator('[data-testid="edge-notice-toast"]', {
            hasText: "already answered",
          });
          await notice.waitFor({ timeout: 15000 });
          expect(await notice.textContent()).toContain(alerts.getSummary().title);
          // Not yet looked at: a reload keeps both the text and the way to it.
          await page.reload();
          await notice.waitFor({ timeout: 15000 });
          await notice.getByTestId("edge-notice-action").click();

          const failed = page.locator('[data-optimistic-status="failed"]');
          await failed.waitFor({ timeout: 15000 });
          expect(await failed.textContent()).toContain("Typed too late.");
          await page
            .locator('[data-optimistic-status="failed"][data-open-target="true"]')
            .waitFor();
          expect(await notice.count()).toBe(0);
          await failed.getByTestId("optimistic-edit").click();
          const restored = () =>
            page.waitForFunction(
              () =>
                (document.querySelector("#composer-input") as HTMLTextAreaElement | null)?.value ===
                "Lint\nTyped too late.",
            );
          await restored();
          await page.reload();
          await restored();
          expect(await failed.count()).toBe(0);
          expect(await notice.count()).toBe(0);
        },
      );
    }, 60_000);
  }
});

describe("E2E: first tap with the composer focused", () => {
  test("at 390px touch: card controls and the dock line act on the first tap and the composer still collapses", async () => {
    await withScenario(
      browser,
      { scenario: "proactive-briefing", viewport: { width: 390, height: 844 }, hasTouch: true },
      async ({ server, page }) => {
        const main = server.hub.getSession("main");
        const alerts = server.hub.getSession("alerts");
        if (!main || !alerts) throw new Error("Missing sessions");
        const ask = (session: typeof main) =>
          server.simulator.requestQuestion(session, sampleQuestionGroup()).question_id;
        const composer = page.locator("#composer-input");
        const composerCard = (expanded: boolean) =>
          page.locator(`[data-testid="composer-card"][data-expanded="${expanded}"]`);
        /** One tap on `target` while the composer is focused, which also dismisses it. */
        const tapFocused = async (target: Locator, effect: () => Promise<unknown>) => {
          await target.scrollIntoViewIfNeeded();
          await composer.tap();
          await composerCard(true).waitFor();
          await target.tap();
          await effect();
          await composerCard(false).waitFor({ timeout: 5000 });
        };
        const focused = (target: Locator) =>
          target.evaluate((element) => element === document.activeElement);

        const first = ask(main);
        const card = page.locator(`[data-question-surface="thread"][data-question-id="${first}"]`);
        await card.waitFor({ timeout: 15000 });
        const step = (name: string) => card.getByRole("button", { name: new RegExp(`^${name}`) });
        const next = card.getByTestId("question-next");
        const staging = card.getByRole("radio", { name: "Staging" });
        await tapFocused(card.getByText("Staging", { exact: true }), async () => {
          expect(await staging.isChecked()).toBe(true);
        });
        await tapFocused(next, async () => {
          expect(await step("Checks").getAttribute("aria-current")).toBe("step");
        });
        await card.getByRole("checkbox", { name: "Lint" }).tap();
        await step("Timing").tap();
        await card.getByRole("radio", { name: "Now" }).tap();
        await step("Notes").tap();
        const note = card.getByRole("textbox", { name: "Notes" });
        await tapFocused(note, async () => {
          expect(await focused(note)).toBe(true);
        });
        await note.fill("Ship it.");
        await tapFocused(card.getByTestId("question-submit"), () =>
          card.waitFor({ state: "detached", timeout: 15000 }),
        );

        const second = ask(main);
        const dismissed = page.locator(
          `[data-question-surface="thread"][data-question-id="${second}"]`,
        );
        await dismissed.waitFor({ timeout: 15000 });
        await tapFocused(dismissed.getByTestId("question-dismiss"), () =>
          dismissed.waitFor({ state: "detached", timeout: 15000 }),
        );

        // A tap on nothing in particular still dismisses the keyboard.
        await composer.tap();
        await composerCard(true).waitFor();
        await page.getByTestId("thread-items").tap({ position: { x: 5, y: 5 } });
        await composerCard(false).waitFor({ timeout: 5000 });
        expect(await focused(composer)).toBe(false);

        const docked = ask(alerts);
        const row = page.locator(`[data-testid="dock-question-row"][data-question-id="${docked}"]`);
        await row.waitFor({ timeout: 15000 });
        await tapFocused(row, () =>
          page
            .locator(`[data-question-surface="dock"][data-question-id="${docked}"]`)
            .waitFor({ timeout: 5000 }),
        );
      },
    );
  }, 60_000);
});

describe("E2E: one outbox across tabs", () => {
  const queued = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const open = indexedDB.open("unharness-client");
          open.onsuccess = () => {
            const count = open.result.transaction("outbox").objectStore("outbox").count();
            count.onsuccess = () => {
              open.result.close();
              resolve(count.result);
            };
          };
        }),
    );

  const secondTab = async (page: Page) => {
    const other = await page.context().newPage();
    await other.goto(page.url());
    await other.locator('[data-testid="thread-items"]').waitFor({ timeout: 15000 });
    return other;
  };

  const rejectOnce = (page: Page, status: number) =>
    page.route(
      "**/messages",
      (route) =>
        route.fulfill({
          status,
          contentType: "application/problem+json",
          body: JSON.stringify({ status, code: "invalid_request", detail: "Not now" }),
        }),
      { times: 1 },
    );

  const send = async (page: Page, text: string) => {
    await page.locator("#composer-input").fill(text);
    await page.locator("#composer-input").press("Enter");
  };

  const sent = (server: ReferenceServerHandle) => answers(server, "idempotency_key");

  test("an answer queued in one tab locks the card in the other and is sent once", async () => {
    await withScenario(browser, {}, async ({ server, context, page }) => {
      const other = await secondTab(page);
      const session = server.hub.getSession("main");
      if (!session) throw new Error("Missing main session");
      const questionId = server.simulator.requestQuestion(session, {
        prompt: "Pick one",
        options: [{ id: "one", label: "One" }],
        allow_text: false,
      }).question_id;
      const card = (tab: Page) =>
        tab.locator(`[data-question-surface="thread"][data-question-id="${questionId}"]`);
      await card(page).waitFor();
      await card(other).waitFor();

      await context.setOffline(true);
      await card(page).getByRole("button", { name: "One" }).click();
      await card(other).getByText("Waiting to send").waitFor();
      await context.setOffline(false);

      await card(other).waitFor({ state: "detached", timeout: 15000 });
      expect(answers(server, "reply_to")).toHaveLength(1);
      expect(await queued(page)).toBe(0);
    });
  }, 60_000);

  test("a slow send is posted once and the other tab does not show it as waiting", async () => {
    await withScenario(browser, {}, async ({ server, context, page }) => {
      const other = await secondTab(page);
      await other.evaluate(() => {
        const seen = window as unknown as { optimisticRows: number };
        seen.optimisticRows = 0;
        new MutationObserver(() => {
          seen.optimisticRows += document.querySelectorAll("[data-optimistic-status]").length;
        }).observe(document.body, { subtree: true, childList: true });
      });
      let posts = 0;
      // Longer than the first retry, which is when the other tab looks.
      await context.route("**/messages", async (route) => {
        posts++;
        await Bun.sleep(3000);
        await route.continue();
      });
      await send(page, "slow");
      await until(() => sent(server).length > 0);
      await page.locator("[data-optimistic-status]").waitFor({ state: "detached" });
      expect(posts).toBe(1);
      expect(
        await other.evaluate(
          () => (window as unknown as { optimisticRows: number }).optimisticRows,
        ),
      ).toBe(0);
    });
  }, 60_000);

  test("a message that fails once while online is retried without a reconnect", async () => {
    // A stream that stays up: a reconnect would flush the outbox and hide a missing retry.
    await withScenario(
      browser,
      { serverOptions: { keepaliveIntervalMs: 2000 } },
      async ({ server, page }) => {
        await rejectOnce(page, 500);
        await send(page, "patient");
        await until(() => sent(server).length > 0);
        expect(sent(server)).toHaveLength(1);
        await page.locator("[data-optimistic-status]").waitFor({ state: "detached" });
      },
    );
  }, 60_000);

  test("a rejected message dismissed in one tab leaves the other and is not sent again", async () => {
    await withScenario(browser, {}, async ({ server, context, page }) => {
      const other = await secondTab(page);
      const failed = (tab: Page) => tab.locator('[data-optimistic-status="failed"]');
      // Both tabs: whichever sends it must be rejected, as a real backend would.
      const reject = (route: Route) =>
        route.fulfill({
          status: 422,
          contentType: "application/problem+json",
          body: JSON.stringify({ status: 422, code: "invalid_request", detail: "Not now" }),
        });
      await context.route("**/messages", reject);
      await send(page, "doomed");
      await failed(other).getByTestId("optimistic-dismiss").click();
      await failed(page).waitFor({ state: "detached" });
      await context.unroute("**/messages", reject);

      // Reconnecting flushes both tabs.
      await context.setOffline(true);
      await context.setOffline(false);
      await send(page, "after");
      await until(() => sent(server).length > 0);
      expect(sent(server)).toHaveLength(1);
      expect(await queued(page)).toBe(0);
    });
  }, 60_000);

  test("a session deleted elsewhere takes its rejected message with it", async () => {
    await withScenario(browser, {}, async ({ server, page }) => {
      const token = await mintBearerToken(server);
      const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
      const created = await fetch(`${server.url}/usp/v1/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ idempotency_key: generateUuidV7(), title: "Scratch" }),
      });
      const sessionId = /sess_[\w-]+/.exec(await created.text())?.[0];
      expect(sessionId).toBeDefined();
      await page.goto(`${server.url}/s/${sessionId}`);
      await page.getByText("Scratch").first().waitFor({ timeout: 15000 });
      await rejectOnce(page, 422);
      await send(page, "doomed");
      await page.locator('[data-optimistic-status="failed"]').waitFor({ timeout: 15000 });

      // Deleted while this client is closed, so only the next load can learn of it.
      await page.goto("about:blank");
      const deleted = await fetch(`${server.url}/usp/v1/sessions/${sessionId}`, {
        method: "DELETE",
        headers,
      });
      expect(deleted.status).toBe(204);
      await page.goto(server.url);
      await page.locator('[data-testid="thread-items"]').waitFor({ timeout: 15000 });
      for (let tries = 0; (await queued(page)) > 0 && tries < 100; tries++) await Bun.sleep(100);
      expect(await queued(page)).toBe(0);
    });
  }, 60_000);
});
