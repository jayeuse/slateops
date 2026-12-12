import { expect, test } from "./helpers/test";
import { openAuthenticatedSandbox } from "./helpers/sandbox-api";
import { configuredSandboxDesign } from "../helpers/sandbox-fixtures";

// Trigger removal T3 (TR-3): the Sandbox shows Build and History only. No
// Triggers or Test tab, no "Retiring" note, no New trigger. Legacy
// `?section=triggers` and `?section=test` open Build.

test("the Sandbox sidebar offers Build and History only", async ({ page }) => {
  await openAuthenticatedSandbox(page, configuredSandboxDesign);
  await page.goto("/sandbox");
  const group = page.getByRole("navigation", { name: "Main navigation" });
  const sandboxLinks = group.locator('a[href^="/sandbox"]');
  await expect(sandboxLinks).toHaveText(["Build", "History"]);
});

test("legacy Triggers and Test addresses open Build", async ({ page }) => {
  await openAuthenticatedSandbox(page, configuredSandboxDesign);
  for (const section of ["triggers", "test", "trigger", "simulation"]) {
    await page.goto(`/sandbox?section=${section}`);
    await expect(
      page.getByRole("heading", { name: "Build", level: 1, exact: true }),
    ).toBeVisible();
  }
  await page.goto("/sandbox?rule=sample-quiet");
  await expect(
    page.getByRole("heading", { name: "Build", level: 1, exact: true }),
  ).toBeVisible();
});

test("the Sandbox names no trigger authoring surface", async ({ page }) => {
  await openAuthenticatedSandbox(page, configuredSandboxDesign);
  for (const section of ["build", "history"]) {
    await page.goto(`/sandbox?section=${section}`);
    await expect(page.getByText("Retiring", { exact: false })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "New trigger", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Trigger name")).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Trigger list" }),
    ).toHaveCount(0);
  }
});
