import type { Page } from "@playwright/test";

import { expect, signedInAs, test } from "./helpers/test";
import {
  installRulesApi,
  makeSeededApproval,
  makeSeededRule,
  ruleIds,
} from "./helpers/openview-rules-api";

// S8 cross-department approval (docs/specs/automations-approval.md):
// AP-1 (saves off and says which department must approve), AP-2 (that
// department approves, then the owner switches it on), AP-4 (withdraw puts it
// back to waiting, off), AP-11 (the row names the department; the target
// department lists approvals with Approve and Withdraw; 390px has no sideways
// scroll). AP-5's stale fingerprint has its own example. AP-9's payload is the
// mock's: the list carries only cross actions.

const paylistAutomationsUrl = `/openview?section=views&module=${ruleIds.module}&view=${ruleIds.view}&tab=automations`;
const financeAutomationsUrl = `/openview?section=automations&department=${ruleIds.financeDepartment}`;
const approvalFingerprint = "a".repeat(64);

/** One manager who manages both departments (A7), so the Finance page opens. */
async function signInAsTwoDepartmentManager(page: Page) {
  await signedInAs(page, {
    id: ruleIds.user,
    role: "member",
    access: [
      { department_id: ruleIds.department, module_id: null, level: "manage" },
      {
        department_id: ruleIds.financeDepartment,
        module_id: null,
        level: "manage",
      },
    ],
  });
}

test("AP-1 AP-2 AP-4 AP-11 waiting, approve, enable, withdraw, and the 390px list", async ({
  page,
}) => {
  const { ruleState, approvalState } = await installRulesApi(page, {
    edition: "office",
    financeDepartment: true,
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Create disbursement",
        enabled: false,
        actions: [
          {
            kind: "create_record",
            module_id: ruleIds.financeModule,
            link_field_id: ruleIds.disbursementLink,
            cross_department: true,
            values: [
              {
                field_id: ruleIds.disbursementTotal,
                value: { literal: 500 },
              },
            ],
          },
        ],
      }),
    ],
    initialApprovals: [makeSeededApproval()],
  });
  await signInAsTwoDepartmentManager(page);

  // AP-1: the automation stays off and names the department that must approve.
  await page.goto(paylistAutomationsUrl);
  const rules = page.getByRole("list", { name: "Paylist workflows" });
  await expect(rules.getByText("Create disbursement")).toBeVisible();
  await expect(rules.getByText("Off", { exact: true })).toBeVisible();
  await expect(rules.getByText("Waiting for Finance approval")).toBeVisible();

  // The On switch explains itself in plain words, never the server's message.
  await rules
    .getByRole("switch", { name: "Turn on Create disbursement" })
    .click();
  await expect(
    rules.getByText(
      "This workflow needs another department's approval before it can turn on.",
    ),
  ).toBeVisible();
  await expect(
    rules.getByRole("switch", { name: "Turn on Create disbursement" }),
  ).not.toBeChecked();
  expect(ruleState.rulePatches).toEqual([{ enabled: true }]);

  // AP-11: the target department lists the automation with its source and only
  // its cross-department action summary (A9).
  await page.goto(financeAutomationsUrl);
  await expect(
    page.getByRole("heading", { name: "Finance automations" }),
  ).toBeVisible();
  const approvals = page.getByRole("region", { name: "Approvals" });
  await expect(approvals).toBeVisible();
  const approvalList = approvals.getByRole("list", {
    name: "Automation approvals",
  });
  await expect(approvalList.getByText("Create disbursement")).toBeVisible();
  await expect(approvalList.getByText("From Payroll · Paylist")).toBeVisible();
  await expect(
    approvalList.getByText(
      "Create a record in Disbursement, linked by Paylist",
    ),
  ).toBeVisible();
  await expect(approvalList.getByText("Fields: Total = 500")).toBeVisible();
  await expect(
    approvalList.getByText("Waiting", { exact: true }),
  ).toBeVisible();

  // AP-2: the Finance manager approves the fingerprint it reviewed.
  await approvalList
    .getByRole("button", { name: "Approve Create disbursement" })
    .click();
  await expect(
    approvalList.getByRole("button", { name: "Withdraw Create disbursement" }),
  ).toBeVisible();
  await expect(approvalList.getByText("Approved by Mara")).toBeVisible();
  expect(approvalState.approves).toEqual([
    { automationId: ruleIds.rule1, fingerprint: approvalFingerprint },
  ]);

  // AP-2: with that approval the owner can switch it on.
  await page.goto(paylistAutomationsUrl);
  const approvedRules = page.getByRole("list", { name: "Paylist workflows" });
  await approvedRules
    .getByRole("switch", { name: "Turn on Create disbursement" })
    .click();
  await expect(
    approvedRules.getByRole("switch", { name: "Turn off Create disbursement" }),
  ).toBeChecked();
  await expect(approvedRules.getByText("On", { exact: true })).toBeVisible();
  await expect(
    approvedRules.getByText("Waiting for Finance approval"),
  ).toHaveCount(0);

  // AP-4: Finance withdraws; the automation is off and waits again.
  await page.goto(financeAutomationsUrl);
  const withdrawn = page
    .getByRole("region", { name: "Approvals" })
    .getByRole("list", { name: "Automation approvals" });
  await withdrawn
    .getByRole("button", { name: "Withdraw Create disbursement" })
    .click();
  await expect(
    withdrawn.getByRole("button", { name: "Approve Create disbursement" }),
  ).toBeVisible();
  expect(approvalState.withdraws).toEqual([ruleIds.rule1]);
  expect(
    ruleState.rules.find((rule) => rule.id === ruleIds.rule1)?.enabled,
  ).toBe(false);

  await page.goto(paylistAutomationsUrl);
  const waitingRules = page.getByRole("list", { name: "Paylist workflows" });
  await expect(waitingRules.getByText("Off", { exact: true })).toBeVisible();
  await expect(
    waitingRules.getByText("Waiting for Finance approval"),
  ).toBeVisible();
  await waitingRules
    .getByRole("switch", { name: "Turn on Create disbursement" })
    .click();
  await expect(
    waitingRules.getByText(
      "This workflow needs another department's approval before it can turn on.",
    ),
  ).toBeVisible();

  // AP-11 at 390px: the approval list stays inside the panel.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(financeAutomationsUrl);
  const smallApprovals = page.getByRole("region", { name: "Approvals" });
  await expect(smallApprovals).toBeVisible();
  const approveSmall = smallApprovals.getByRole("button", {
    name: "Approve Create disbursement",
  });
  await expect(approveSmall).toBeVisible();
  const box = await approveSmall.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("AP-5 A8 a stale fingerprint says the automation changed and reloads the list", async ({
  page,
}) => {
  const { approvalState } = await installRulesApi(page, {
    edition: "office",
    financeDepartment: true,
    initialApprovals: [makeSeededApproval()],
    staleApproveOnRuleIds: [ruleIds.rule1],
  });
  await signInAsTwoDepartmentManager(page);

  await page.goto(financeAutomationsUrl);
  const approvals = page
    .getByRole("region", { name: "Approvals" })
    .getByRole("list", { name: "Automation approvals" });
  const approve = approvals.getByRole("button", {
    name: "Approve Create disbursement",
  });
  await expect(approve).toBeVisible();
  const listedBefore = approvalState.listRequests;

  await approve.click();
  await expect(
    approvals.getByText("This automation changed. Reload to review it."),
  ).toBeVisible();
  // The reviewed fingerprint was still sent, and the list reloads.
  expect(approvalState.approves).toEqual([
    { automationId: ruleIds.rule1, fingerprint: approvalFingerprint },
  ]);
  await expect
    .poll(() => approvalState.listRequests)
    .toBeGreaterThan(listedBefore);
  await expect(
    approvals.getByRole("button", { name: "Approve Create disbursement" }),
  ).toBeVisible();
});
