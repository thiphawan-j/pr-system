import { expect, test } from "@playwright/test";
import type { DashboardSummary, PurchaseRequestListPage } from "../../src/lib/types";
import { authenticate, expectStatus } from "./receipt-support";
import { createRequestViaApi, credentials, postRequestAction, signIn, switchUser, uniqueValue } from "./support";

const roleGroups = [
  { role: "employee", groups: ["drafts", "returned", "receipts"] },
  { role: "approver", groups: ["drafts", "returned", "approval", "receipts"] },
  { role: "purchasing", groups: ["drafts", "returned", "purchasing", "receipts"] },
  { role: "admin", groups: ["drafts", "returned", "approval", "purchasing", "receipts"] },
  { role: "management", groups: ["drafts", "returned", "approval", "receipts"] },
] as const;

for (const { role, groups } of roleGroups) {
  test(`${role} sees only appropriate work groups with bounded detail links`, async ({ page }) => {
    await signIn(page, credentials[role]);
    const queue = page.locator("[data-personal-work-queue]");
    await expect(queue).toBeVisible();
    await expect(queue.locator("[data-work-group]")).toHaveCount(groups.length);
    for (const group of groups) {
      const section = queue.locator(`[data-work-group="${group}"]`);
      await expect(section).toBeVisible();
      expect(await section.locator("li").count()).toBeLessThanOrEqual(5);
      // Queue offers navigation, not approval or receiving mutations.
      await expect(section.locator("button, form")).toHaveCount(0);
    }
  });
}

test("employee queue does not expose another employee's private draft", async ({ page }) => {
  await signIn(page, credentials.employee2);
  const otherDraft = await createRequestViaApi(page);
  await switchUser(page, credentials.employee);
  const queue = page.locator("[data-personal-work-queue]");
  await expect(queue).toBeVisible();
  await expect(queue.locator(`a[href*="${otherDraft.id}"]`)).toHaveCount(0);
  await expect(queue.getByText(otherDraft.prNumber, { exact: false })).toHaveCount(0);
  const response = await page.request.get(`/api/purchase-requests/${otherDraft.id}`);
  expect([403, 404]).toContain(response.status());
});

test("personal work queue stays inside the mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, credentials.employee);
  await expect(page.locator("[data-personal-work-queue]")).toBeVisible();
  const tabs = page.getByRole("tablist", { name: /สรุปจำนวน PR|PR volume summary/i });
  for (const tab of await tabs.getByRole("tab").all()) {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    expect(await tab.evaluate((element) => Boolean(document.getElementById(element.getAttribute("aria-controls") ?? "")))).toBe(true);
    await expect(page.getByRole("tabpanel")).toBeVisible();
    await expect(page.getByRole("tabpanel").locator(".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value").first()).toBeVisible();
  }
  expect(await page.locator("body").evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(390);
});

test("dashboard distinguishes rejected requests from those needing revision", async ({ page }) => {
  await authenticate(page);
  const initialResponse = await page.request.get("/api/dashboard");
  await expectStatus(initialResponse, 200);
  const initial = await initialResponse.json() as DashboardSummary;
  const marker = uniqueValue("E2E-DASHBOARD-STATUS");
  const rejected = await createRequestViaApi(page, { submit: true, reason: `${marker} rejected` });
  const revision = await createRequestViaApi(page, { submit: true, reason: `${marker} revision` });

  await authenticate(page, credentials.approver);
  await expectStatus(await postRequestAction(page, rejected.id, "approval", {
    action: "REJECTED", comment: "Dashboard status regression test",
  }), 200);
  await expectStatus(await postRequestAction(page, revision.id, "approval", { action: "APPROVED" }), 200);
  await authenticate(page, credentials.purchasing);
  await expectStatus(await postRequestAction(page, revision.id, "status", {
    action: "REQUEST_REVISION", comment: "Dashboard status regression test",
  }), 200);

  await authenticate(page);
  await page.goto("/dashboard");
  await expect(page.locator('a[href="/purchase-requests?preset=rejected"] [data-slot="card-content"] > p').first()).toHaveText(String(initial.rejectedCount + 1));
  await expect(page.locator('a[href="/purchase-requests?preset=needs_revision"] [data-slot="card-content"] > p').first()).toHaveText(String(initial.needsRevisionCount + 1));
  for (const [preset, request] of [["rejected", rejected], ["needs_revision", revision]] as const) {
    const response = await page.request.get(`/api/purchase-requests?preset=${preset}&query=${encodeURIComponent(marker)}`);
    await expectStatus(response, 200);
    const result = await response.json() as PurchaseRequestListPage;
    expect(result.items.map((item) => item.id)).toEqual([request.id]);
  }
});


test("own drafts paginate independently and preserve browser back navigation", async ({ page }) => {
  await signIn(page, credentials.employee);
  // Create only through the existing authenticated API against E2E fixtures.
  for (let i = 0; i < 6; i++) await createRequestViaApi(page);
  await page.goto("/dashboard?wq_receipts=2");
  const drafts = page.locator('[data-work-group="drafts"]');
  await expect(drafts.locator("li")).toHaveCount(5);
  const firstPageIds = await drafts.locator("li a").evaluateAll(links => links.map(link => link.getAttribute("href")));
  await drafts.locator('a[rel="next"]').click();
  await expect(page).toHaveURL(/wq_drafts=2/);
  await expect(drafts.locator('a[rel="prev"]')).toBeVisible();
  const nextPageIds = await drafts.locator("li a").evaluateAll(links => links.map(link => link.getAttribute("href")));
  expect(nextPageIds.length).toBeGreaterThan(0);
  expect(nextPageIds.some(id => firstPageIds.includes(id))).toBe(false);
  await page.goBack();
  await expect(drafts.locator("li a").first()).toHaveAttribute("href", firstPageIds[0]!);
  await page.goto("/dashboard?wq_drafts=-1&wq_approval=999");
  await expect(drafts.locator("li a").first()).toHaveAttribute("href", firstPageIds[0]!);
  await expect(page.locator('[data-work-group="approval"]')).toHaveCount(0);
});
