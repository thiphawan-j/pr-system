import { expect, test } from "@playwright/test";
import { authenticate, expectStatus, getRequest } from "./receipt-support";
import { createRequestViaApi, credentials, postRequestAction } from "./support";

for (const role of ["approver", "management", "admin"] as const) {
  test(`${role} cannot review their own PR and is excluded from assignment and pending work`, async ({ page }) => {
    test.setTimeout(90_000);
    await authenticate(page, credentials[role]);
    const before = await (await page.request.get("/api/dashboard")).json();
    const department = role === "approver" ? "Operations" : role === "management" ? "บริหาร/จัดการ" : "Admin";
    const created = await createRequestViaApi(page, { submit: true, department });
    const detail = await getRequest(page, created.id);
    expect(detail.currentApprover?.id).toBeTruthy();
    expect(detail.currentApprover?.id).not.toBe(detail.requester.id);
    expect(detail.currentApprover?.role).toBe(role === "management" ? "ADMIN" : "APPROVER");
    for (const action of ["APPROVED", "REJECTED", "RETURNED"]) {
      const response = await postRequestAction(page, created.id, "approval", { action, comment: "Self-review blocked" });
      await expectStatus(response, 403);
      expect((await response.json()).error).toContain("PR ของตนเอง");
    }
    expect((await getRequest(page, created.id)).status).toBe("PENDING_APPROVAL");
    await page.goto(created.url);
    await expect(page.getByRole("heading", { name: created.prNumber })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(อนุมัติ|Approve)$/i })).toHaveCount(0);
    const after = await (await page.request.get("/api/dashboard")).json();
    expect(after.pendingCount).toBe(before.pendingCount);
    await page.goto("/dashboard");
    const queue = page.locator('[data-work-group="approval"]');
    await expect(queue).toBeVisible();
    await expect(page.locator(`a[href="${created.url}"]`)).toHaveCount(0);
  });
}

test("submitting a draft and editing with submit both exclude the original requester", async ({ page }) => {
  await authenticate(page, credentials.approver);
  for (const viaEdit of [false, true]) {
    const draft = await createRequestViaApi(page);
    const before = await getRequest(page, draft.id);
    const response = viaEdit
      ? await page.request.patch(`/api/purchase-requests/${draft.id}`, { data: {
          requestDate: before.requestDate, department: before.department, reason: before.reason,
          urgency: before.urgency, items: before.items, submit: true,
        } })
      : await postRequestAction(page, draft.id, "submit", {});
    await expectStatus(response, 200);
    const submitted = await getRequest(page, draft.id);
    expect(submitted.currentApprover?.id).toBeTruthy();
    expect(submitted.currentApprover?.id).not.toBe(before.requester.id);
  }
});
