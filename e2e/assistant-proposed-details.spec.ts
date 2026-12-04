import { test, expect } from "./fixtures/auth";
import type { Page } from "@playwright/test";

/**
 * A proposed action that reaches outside the app (an email, a link the user
 * didn't type) shows its key details on its chip, as the call was sent: the
 * user judges the real recipients and address, not the model's account of them.
 *
 * No model is needed: the send is intercepted and answered with a canned SSE
 * reply carrying two proposals (previews waiting for the user's yes).
 */

const ORG = "test-org";

function drawer(page: Page) {
  return page.getByRole("complementary", { name: "assistant drawer" });
}

async function openAssistant(page: Page) {
  await expect(async () => {
    await page.getByRole("button", { name: "Open assistant" }).click();
    await expect(drawer(page)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

const preview = (tool: string, change: Record<string, unknown>) => ({
  status: "confirmation_required",
  tool,
  change,
  targetCount: 1,
  targetIds: [],
  expiresAt: new Date(Date.now() + 300_000).toISOString(),
  instruction: "Nothing has changed yet.",
});

test("a proposed email and link show their recipients and full URL on the chip", async ({ page, signInAs }) => {
  await signInAs("alice@test.local");
  await page.route("**/assistant/conversations/*/messages", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const toolCalls = [
      {
        id: "t1",
        name: "send_email",
        arguments: { to: ["outside@partner.example"], subject: "Q3 numbers", body: "…" },
        result: preview("send_email", { to: ["outside@partner.example"], subject: "Q3 numbers", body: "…" }),
      },
      {
        id: "t2",
        name: "fetch_found_url",
        arguments: { url: "https://found.example/page?ref=42" },
        result: preview("fetch_found_url", { url: "https://found.example/page?ref=42" }),
      },
    ];
    const events = [
      { type: "text", text: "Shall I send it?" },
      { type: "done", messageId: "m-1", content: "Shall I send it?", toolCalls },
    ];
    await route.fulfill({
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
      body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
    });
  });

  await page.goto(`/${ORG}`);
  await openAssistant(page);
  const box = drawer(page).getByPlaceholder(/type a message/i);
  await expect(box).toBeEnabled({ timeout: 20_000 });
  await box.fill("email the Q3 numbers to our partner");
  await box.press("Enter");

  const chips = drawer(page).getByTestId("tool-call-chip");
  await expect(chips.filter({ hasText: "Proposed: send email" })).toBeVisible({ timeout: 15_000 });
  const details = drawer(page).getByTestId("tool-call-chip-details");
  await expect(details.filter({ hasText: "To: outside@partner.example" })).toBeVisible();
  await expect(details.filter({ hasText: "Subject: Q3 numbers" })).toBeVisible();
  await expect(details.filter({ hasText: "Link: https://found.example/page?ref=42" })).toBeVisible();
});
