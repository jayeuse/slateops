import { expect, test } from "./helpers/test";
import { openAuthenticatedSandbox } from "./helpers/sandbox-api";
import type { Design } from "../../src/components/systems/sandbox/domain/model";

// AP-10: a publish creates a template's starter automations off. The route is
// best-effort: a starter that cannot be added is reported in the Published
// state and never fails the publish.

const moduleId = "00000000-0000-4000-8000-000000000a11";
const orderTotalId = "00000000-0000-4000-8000-000000000f11";
const needsReviewId = "00000000-0000-4000-8000-000000000f12";

/** The purchase-order module whose starter the published design holds. */
const starterDesign: Design = {
  departments: [{ id: "inv-procurement", name: "Procurement", closed: false }],
  modules: [
    {
      id: "inv-purchase-orders",
      department: "inv-procurement",
      name: "Purchase orders",
      closed: false,
      fields: [
        {
          id: "inv-purchase-orders-order-total",
          name: "Order total",
          type: "Number",
          required: true,
          value: "",
          options: "",
          closed: false,
        },
        {
          id: "inv-purchase-orders-needs-review",
          name: "Needs review",
          type: "Checkbox",
          required: false,
          value: "",
          options: "",
          closed: false,
        },
      ],
      x: 0,
      y: 0,
    },
  ],
  relationships: [],
  rules: [],
  layout: {
    "inv-procurement": { x: 0, y: 0, width: 680, height: 300 },
    "inv-purchase-orders": { x: 20, y: 60, width: 280, height: 220 },
  },
};

test("AP-10: a publish reports the starter automations it could not add", async ({
  page,
}) => {
  await openAuthenticatedSandbox(page, starterDesign, {
    bindings: [
      {
        kind: "module",
        sandbox_id: "inv-purchase-orders",
        parent_sandbox_id: null,
        live_id: moduleId,
        is_deleted: false,
      },
      {
        kind: "field",
        sandbox_id: "inv-purchase-orders-order-total",
        parent_sandbox_id: "inv-purchase-orders",
        live_id: orderTotalId,
        is_deleted: false,
      },
      {
        kind: "field",
        sandbox_id: "inv-purchase-orders-needs-review",
        parent_sandbox_id: "inv-purchase-orders",
        live_id: needsReviewId,
        is_deleted: false,
      },
    ],
  });
  await page.route("**/api/sandbox/publications", (route) =>
    route.fulfill({
      status: 201,
      json: {
        id: "00000000-0000-4000-8000-000000000a12",
        version: {
          id: "00000000-0000-4000-8000-000000000a13",
          sequence: 1,
          kind: "published",
          label: "Published",
        },
        documentRevision: 1,
        documentHash: "b".repeat(64),
        impactDigest: "c".repeat(64),
        publishedAt: "2026-12-12T00:00:00Z",
      },
    }),
  );
  const automationRequests: string[] = [];
  await page.route("**/api/modules/*/automations*", (route) => {
    const request = route.request();
    automationRequests.push(
      `${request.method()} ${new URL(request.url()).pathname}`,
    );
    if (request.method() === "GET") {
      return route.fulfill({
        json: {
          items: [],
          pagination: {
            limit: 100,
            offset: 0,
            count: 0,
            total: 0,
            has_more: false,
            total_is_capped: false,
          },
        },
      });
    }
    return route.fulfill({
      status: 500,
      json: { detail: "Automation service unavailable" },
    });
  });

  await page.getByRole("button", { name: "Review & Publish" }).click();
  const review = page.getByRole("dialog", { name: "Review & Publish" });
  await review.getByLabel("Your password").fill("local password");
  await review.getByRole("button", { name: "Publish changes" }).click();
  const published = page.getByRole("dialog", {
    name: "Published",
    exact: true,
  });
  await expect(published).toBeVisible();
  await expect(
    published.getByText("1 starter automation could not be added."),
  ).toBeVisible();
  expect(automationRequests).toHaveLength(2);
  expect(automationRequests[0]).toContain(
    `GET /api/modules/${moduleId}/automations`,
  );
  expect(automationRequests[1]).toBe(
    `POST /api/modules/${moduleId}/automations`,
  );
});
