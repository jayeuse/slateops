import { expect, signedInAs, test, type Page } from "./helpers/test";
import { wirePagination } from "../helpers/pagination";

async function openSignedIn(page: Page, path: string) {
  await signedInAs(page, {
    id: "00000000-0000-4000-8000-000000000101",
    role: "admin",
  });
  await page.goto(path);
}

test("Platform Files keeps the legacy file link and opens an empty department library", async ({
  page,
}) => {
  await page.route(
    (url) => url.pathname === "/api/departments",
    (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              items: [],
              pagination: wirePagination({ limit: 100, count: 0, total: 0 }),
            },
          })
        : route.fallback(),
  );
  await openSignedIn(
    page,
    "/platform?section=files&file=sample-file-checklist",
  );
  await expect(page).toHaveURL(
    /\/platform\?section=files&file=sample-file-checklist$/,
  );
  await expect(
    page.getByRole("heading", { name: "Department file library", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Department", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByText("No departments are available to you.", { exact: true }),
  ).toBeVisible();
});
