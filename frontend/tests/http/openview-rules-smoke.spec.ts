import { expect, expectNoHorizontalScroll, test } from "./helpers/test";
import {
  installRulesApi,
  makeSeededRule,
  ruleIds,
} from "./helpers/openview-rules-api";

const paylistAutomationsUrl = `/openview?section=views&module=${ruleIds.module}&view=${ruleIds.view}&tab=automations`;

test("manager views Rules section, toggles rule, opens editor and runs panel, and visits department index at 1440 and 390", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Flag high tax",
        enabled: false,
      }),
    ],
    initialRunsByRule: {
      [ruleIds.rule1]: [
        {
          id: ruleIds.run1,
          created_at: "2026-12-06T10:00:00Z",
          record_id: ruleIds.record,
          record_title: "Lina Ford",
          state: "stopped_loop",
          message: "Stopped: loop (10 steps)",
          summary: [],
          posts: [],
        },
        {
          id: ruleIds.run2,
          created_at: "2026-12-06T09:30:00Z",
          record_id: ruleIds.record,
          record_title: "Lina Ford",
          state: "failed",
          message: "Refused by guard Tax limit",
          summary: [],
          posts: [
            {
              state: "failed",
              failure: "Post failed: Mara cannot post in #payroll",
            },
          ],
        },
      ],
    },
  });

  await page.goto(paylistAutomationsUrl);

  const rulesRegion = page.getByRole("region", { name: "Workflows" });
  await expect(rulesRegion).toBeVisible();
  await expect(rulesRegion.getByText("Flag high tax")).toBeVisible();

  await rulesRegion
    .getByRole("switch", { name: "Turn on Flag high tax" })
    .click();
  await expect(
    rulesRegion.getByRole("switch", { name: "Turn off Flag high tax" }),
  ).toBeVisible();
  expect(ruleState.rulePatches).toHaveLength(1);

  await rulesRegion.getByRole("button", { name: "Edit Flag high tax" }).click();
  const editSheet = page.getByRole("dialog", {
    name: "Edit Flag high tax for everyone on Paylist",
  });
  await expect(editSheet).toBeVisible();
  await expectNoHorizontalScroll(page);
  await editSheet.getByRole("button", { name: "Cancel" }).click();
  await expect(editSheet).toBeHidden();

  await rulesRegion
    .getByRole("button", { name: "Runs for Flag high tax" })
    .click();
  const runsSheet = page.getByRole("dialog", { name: "Flag high tax runs" });
  await expect(runsSheet).toBeVisible();
  await expect(runsSheet.getByText("Stopped: loop (10 steps)")).toBeVisible();
  await expect(runsSheet.getByText("Refused by guard Tax limit")).toBeVisible();
  await expect(
    runsSheet.getByText("Post failed: Mara cannot post in #payroll"),
  ).toBeVisible();
  await runsSheet
    .getByRole("button", { name: "Close", exact: true })
    .first()
    .click();
  await expect(runsSheet).toBeHidden();

  // Department sidebar link opens the department Automations index.
  await page
    .getByRole("list", { name: "Payroll pages" })
    .getByRole("link", { name: "Automations" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Payroll automations" }),
  ).toBeVisible();
  const indexRow = page.getByRole("link", { name: /Flag high tax/ });
  await expect(indexRow).toHaveAttribute(
    "href",
    `/openview?section=views&module=${ruleIds.module}&tab=automations`,
  );

  // Phone viewport (390px): opens the tab, editor, and runs panel cleanly without overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await indexRow.click();
  await expect(page.getByRole("region", { name: "Workflows" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "Add workflow" }).click();
  const addSheet = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(addSheet).toBeVisible();
  await expectNoHorizontalScroll(page);
  await addSheet.getByRole("button", { name: "Cancel" }).click();
  await expect(addSheet).toBeHidden();

  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  const phoneRuns = page.getByRole("dialog", { name: "Flag high tax runs" });
  await expect(phoneRuns).toBeVisible();
  await expectNoHorizontalScroll(page);
  await phoneRuns
    .getByRole("button", { name: "Close", exact: true })
    .first()
    .click();
  await expect(phoneRuns).toBeHidden();
});

test("module-level manager does not see the department Automations link in the sidebar", async ({
  page,
}) => {
  await installRulesApi(page, {
    edition: "office",
    viewer: "moduleManager",
  });

  await page.goto(
    `/openview?section=views&module=${ruleIds.module}&view=${ruleIds.view}`,
  );

  const deptNav = page.getByRole("list", { name: "Payroll pages" });
  await expect(deptNav.getByRole("link", { name: "Paylist" })).toBeVisible();
  await expect(deptNav.getByRole("link", { name: "Automations" })).toHaveCount(
    0,
  );
});
