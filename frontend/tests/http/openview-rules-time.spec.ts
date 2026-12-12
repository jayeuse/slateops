import { expect, test } from "./helpers/test";
import {
  installRulesApi,
  makeSeededRule,
  ruleIds,
} from "./helpers/openview-rules-api";
import { wireField } from "../helpers/wire";

const paylistAutomationsUrl = `/openview?section=views&module=${ruleIds.module}&view=${ruleIds.view}&tab=automations`;

const expiryId = "00000000-0000-4000-8000-000000000f41";
const productStatusId = "00000000-0000-4000-8000-000000000f42";
const daysPastId = "00000000-0000-4000-8000-000000000f43";
const activeOptId = "00000000-0000-4000-8000-000000000f51";
const nearExpiryOptId = "00000000-0000-4000-8000-000000000f52";
const expiredOptId = "00000000-0000-4000-8000-000000000f53";

function timeExtraFields() {
  return [
    wireField({
      id: expiryId,
      module_id: ruleIds.module,
      name: "Expiry date",
      type: "date",
      position: 3,
    }),
    wireField({
      id: productStatusId,
      module_id: ruleIds.module,
      name: "Status",
      type: "select",
      position: 4,
      config: {
        options: [
          { id: activeOptId, label: "Active" },
          { id: nearExpiryOptId, label: "Near expiry" },
          { id: expiredOptId, label: "Expired" },
        ],
      },
    }),
    wireField({
      id: daysPastId,
      module_id: ruleIds.module,
      name: "Days past due",
      type: "calculated",
      position: 5,
      config: {
        kind: "formula",
        expression: `DAYS({f:${expiryId}}, TODAY())`,
        result_type: "number",
        repair: null,
      },
    }),
  ];
}

test("AC-T11 AC-T14 AC-T15 manager builds a date-reached rule from the starter chip, previews date status, views skip reason, and sees time-based fields excluded from change triggers", async ({
  page,
}) => {
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    extraFields: timeExtraFields(),
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Mark expired",
        enabled: true,
        when_kind: "date-reached",
        when_field_id: expiryId,
        when_offset_days: 1,
        actions: [
          {
            kind: "set_field",
            field_id: productStatusId,
            value: { literal: expiredOptId },
          },
        ],
        last_run: {
          state: "skipped",
          created_at: "2026-12-06T09:00:00Z",
        },
      }),
    ],
    initialRunsByRule: {
      [ruleIds.rule1]: [
        {
          id: ruleIds.run1,
          created_at: "2026-12-06T09:00:00Z",
          record_id: ruleIds.record,
          record_title: "Lina Ford",
          state: "skipped",
          message: "The date changed before the rule ran",
          summary: [],
          posts: [],
        },
      ],
    },
    trialResult: {
      when: "not_evaluated",
      conditions_met: true,
      conditions: [],
      actions: [
        {
          index: 0,
          kind: "set_field",
          field_id: productStatusId,
          from: activeOptId,
          to: nearExpiryOptId,
        },
      ],
      refusals: [],
      date: {
        field_id: expiryId,
        value: "2026-03-31",
        target: "2026-03-01",
        status: "waiting",
      },
      next_runs: null,
      guards_note: "Guards run when the rule runs.",
    },
  });

  await page.goto(paylistAutomationsUrl);

  const rulesList = page.getByRole("list", { name: "Paylist workflows" });
  await expect(
    rulesList.getByText(
      "When a Paylist's Expiry date is 1 day past → set Status to Expired",
    ),
  ).toBeVisible();

  await page.getByRole("button", { name: "Runs for Mark expired" }).click();
  const runsSheet = page.getByRole("dialog", { name: "Mark expired runs" });
  await expect(
    runsSheet.getByText("The date changed before the rule ran"),
  ).toBeVisible();
  await runsSheet.getByRole("button", { name: "Close" }).last().click();
  await expect(runsSheet).toBeHidden();

  await page.getByRole("button", { name: "Add workflow" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await dialog
    .getByRole("button", {
      name: "Start from example: Set a field 30 days before a date",
    })
    .click();

  await expect(dialog.getByLabel("Date field")).toHaveValue(expiryId);
  await expect(dialog.getByLabel("Days", { exact: true })).toHaveValue("30");
  await expect(dialog.getByLabel("Timing")).toHaveValue("before");
  await expect(
    dialog.getByText(
      "Runs once per record, at the first daily check on or after that day.",
    ),
  ).toBeVisible();

  await dialog.getByLabel("Name").fill("Near expiry notice");
  const actionGroup = dialog.getByRole("group", {
    name: "Action 1: Set a field",
  });
  await actionGroup.getByLabel("Field to update").selectOption(productStatusId);
  await actionGroup
    .getByLabel("Value", { exact: true })
    .selectOption(nearExpiryOptId);

  await expect(
    dialog.getByText(
      "When a Paylist's Expiry date is 30 days away → set Status to Near expiry",
    ),
  ).toBeVisible();

  const tryRegion = dialog.getByRole("region", { name: "Try on one record" });
  await tryRegion.getByRole("button", { name: "Try on this record" }).click();
  await expect(
    tryRegion.getByText("Expiry date 2026-03-31 → runs on 2026-03-01"),
  ).toBeVisible();
  await expect(tryRegion.getByText("Waiting", { exact: true })).toBeVisible();
  await expect(
    tryRegion.getByText("Would set Status Active → Near expiry"),
  ).toBeVisible();
  expect(ruleState.trialRequests[0]?.automation).toMatchObject({
    when_kind: "date-reached",
    when_field_id: expiryId,
    when_offset_days: -30,
  });

  // Time-based formula field is excluded from field-changed When picker.
  await dialog.getByRole("radio", { name: "A field changes" }).click();
  const whenFieldOptions = dialog
    .getByRole("group", { name: "When" })
    .getByLabel("Field", { exact: true })
    .locator("option");
  await expect(
    whenFieldOptions.filter({ hasText: "Days past due" }),
  ).toHaveCount(0);

  await dialog.getByRole("radio", { name: "A date is reached" }).click();
  await dialog.getByLabel("Date field").selectOption(expiryId);
  await dialog.getByLabel("Timing").selectOption("before");
  await dialog.getByLabel("Days", { exact: true }).fill("30");

  await dialog.getByRole("button", { name: "Add workflow" }).click();
  await expect(dialog).toBeHidden();

  expect(ruleState.ruleCreates).toHaveLength(1);
  expect(ruleState.ruleCreates[0]).toMatchObject({
    name: "Near expiry notice",
    when_kind: "date-reached",
    when_field_id: expiryId,
    when_offset_days: -30,
  });
});

test("AC-T11 AC-T14 AC-T15 manager builds a monthly schedule rule, cleans up recordless parts, previews Manila runs, and sees Scheduled run", async ({
  page,
}) => {
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    includeReceivable: true,
    timeZone: "Asia/Manila",
    extraFields: timeExtraFields(),
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Existing monthly",
        enabled: true,
        when_kind: "schedule",
        when_field_id: null,
        when_condition: null,
        schedule: {
          cadence: "monthly",
          time: "08:00",
          weekday: null,
          month_days: [15, "last"],
        },
        actions: [
          {
            kind: "post",
            conversation_id: ruleIds.channel,
            message: "Release payroll",
          },
        ],
        last_run: {
          state: "succeeded",
          created_at: "2026-12-06T00:00:00Z",
        },
      }),
    ],
    initialRunsByRule: {
      [ruleIds.rule1]: [
        {
          id: ruleIds.run1,
          created_at: "2026-12-06T00:00:00Z",
          record_id: null,
          record_title: null,
          state: "succeeded",
          message: null,
          summary: [],
          posts: [{ state: "sent", failure: null }],
        },
      ],
    },
    trialResult: {
      when: "not_evaluated",
      conditions_met: true,
      conditions: [],
      actions: [
        {
          index: 0,
          kind: "post",
          channel_name: "payroll",
          message: "Release payroll",
        },
        {
          index: 1,
          kind: "create_record",
          module_id: ruleIds.receivableModule,
          link_field_id: null,
          values: { [ruleIds.receivableName]: "Monthly batch" },
        },
      ],
      refusals: [],
      date: null,
      next_runs: [
        "2027-02-15T00:00:00Z",
        "2027-02-28T00:00:00Z",
        "2027-03-15T00:00:00Z",
      ],
      guards_note: "Guards run when the rule runs.",
    },
  });

  await page.goto(paylistAutomationsUrl);

  const rulesList = page.getByRole("list", { name: "Paylist workflows" });
  await expect(
    rulesList.getByText(
      "On the 15th and the last day of each month at 08:00 → post in #payroll",
    ),
  ).toBeVisible();

  await page.getByRole("button", { name: "Runs for Existing monthly" }).click();
  const runsSheet = page.getByRole("dialog", {
    name: "Existing monthly runs",
  });
  await expect(runsSheet.getByText("Scheduled run")).toBeVisible();
  await runsSheet.getByRole("button", { name: "Close" }).last().click();
  await expect(runsSheet).toBeHidden();

  await page.getByRole("button", { name: "Add workflow" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  // Add a condition and customize Set a field before switching to On a schedule.
  await dialog.getByRole("button", { name: "Add condition" }).click();
  await dialog
    .getByRole("group", { name: "Action 1: Set a field" })
    .getByLabel("Value", { exact: true })
    .fill("100");

  await dialog.getByRole("radio", { name: "On a schedule" }).click();

  const cond1 = dialog.getByRole("group", { name: "Condition 1" });
  await expect(cond1.getByText("Not available on a schedule")).toBeVisible();
  const setFieldGroup = dialog.getByRole("group", {
    name: "Action 1: Set a field",
  });
  await expect(
    setFieldGroup.getByText("Not available on a schedule"),
  ).toBeVisible();

  await cond1.getByRole("button", { name: "Remove condition 1" }).click();
  await expect(
    dialog.getByText(
      "A scheduled rule runs once, not for a record, so it has no conditions.",
    ),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Add condition" }),
  ).toHaveCount(0);

  await dialog.getByRole("button", { name: "Add action" }).click();
  await expect(page.getByRole("menuitem", { name: "Set a field" })).toHaveCount(
    0,
  );
  await page.getByRole("menuitem", { name: "Post in a channel" }).click();
  await setFieldGroup.getByRole("button", { name: "Remove action 1" }).click();

  const postGroup = dialog.getByRole("group", {
    name: "Action 1: Post in a channel",
  });
  await expect(
    postGroup.getByRole("group", { name: "Insert a field" }),
  ).toHaveCount(0);
  await postGroup.getByLabel("Channel").selectOption(ruleIds.channel);
  await postGroup.getByLabel("Message").fill("Release payroll");

  await dialog.getByRole("button", { name: "Add action" }).click();
  await page.getByRole("menuitem", { name: "Create a linked record" }).click();
  const createGroup = dialog.getByRole("group", {
    name: "Action 2: Create a linked record",
  });
  await expect(createGroup.getByLabel("Link back to Paylist")).toHaveCount(0);
  await createGroup.getByLabel("Module").selectOption(ruleIds.receivableModule);
  await createGroup.getByRole("button", { name: "Add field value" }).click();
  await expect(createGroup.getByLabel("Value source")).toHaveCount(0);
  await createGroup
    .getByLabel("Target field")
    .selectOption(ruleIds.receivableName);
  await createGroup.getByLabel("Value", { exact: true }).fill("Monthly batch");

  await dialog.getByRole("button", { name: "Every month" }).click();
  await dialog.getByRole("button", { name: "1", exact: true }).click();
  await dialog.getByRole("button", { name: "15", exact: true }).click();
  await dialog.getByRole("button", { name: "Last day", exact: true }).click();
  await dialog.getByLabel("Time", { exact: true }).fill("08:00");

  await expect(dialog.getByText("Times are in Asia/Manila.")).toBeVisible();
  await expect(
    dialog.getByText(
      "On the 15th and the last day of each month at 08:00 → post in #payroll and create a Receivable",
    ),
  ).toBeVisible();

  const tryRegion = dialog.getByRole("region", { name: "Try this schedule" });
  await expect(tryRegion.getByLabel("Record to try")).toHaveCount(0);
  await tryRegion.getByRole("button", { name: "Try this schedule" }).click();
  await expect(tryRegion.getByText("Next runs (Asia/Manila)")).toBeVisible();
  await expect(tryRegion.getByText("Feb 15, 2027, 8:00 AM")).toBeVisible();
  await expect(tryRegion.getByText("Feb 28, 2027, 8:00 AM")).toBeVisible();
  await expect(tryRegion.getByText("Mar 15, 2027, 8:00 AM")).toBeVisible();
  await expect(
    tryRegion.getByText("Would create a Receivable record"),
  ).toBeVisible();
  expect(ruleState.trialRequests[0]?.record_id).toBeNull();

  await dialog.getByLabel("Name").fill("Release payroll");
  await dialog.getByRole("button", { name: "Add workflow" }).click();
  await expect(dialog).toBeHidden();

  expect(ruleState.ruleCreates).toHaveLength(1);
  expect(ruleState.ruleCreates[0]).toMatchObject({
    name: "Release payroll",
    when_kind: "schedule",
    when_field_id: null,
    schedule: {
      cadence: "monthly",
      time: "08:00",
      month_days: [15, "last"],
    },
    conditions: [],
    actions: [
      {
        kind: "post",
        conversation_id: ruleIds.channel,
        message: "Release payroll",
      },
      {
        kind: "create_record",
        module_id: ruleIds.receivableModule,
        link_field_id: null,
        values: [
          {
            field_id: ruleIds.receivableName,
            value: { literal: "Monthly batch" },
          },
        ],
      },
    ],
  });
});

test("AC-24 at 390px phone viewport date-reached and monthly schedule controls meet 44px targets without sideways scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    timeZone: "Asia/Manila",
    extraFields: timeExtraFields(),
    initialRules: [],
  });

  await page.goto(paylistAutomationsUrl);

  await page.getByRole("button", { name: "Add workflow" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await dialog.getByRole("radio", { name: "A date is reached" }).click();
  await dialog.getByLabel("Timing").selectOption("after");
  for (const control of [
    dialog.getByLabel("Date field"),
    dialog.getByLabel("Days", { exact: true }),
    dialog.getByLabel("Timing"),
  ]) {
    const box = await control.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }

  await dialog.getByRole("radio", { name: "On a schedule" }).click();
  const everyMonth = dialog.getByRole("button", { name: "Every month" });
  await everyMonth.click();

  const day15 = dialog.getByRole("button", { name: "15", exact: true });
  const lastDay = dialog.getByRole("button", {
    name: "Last day",
    exact: true,
  });
  const timeInput = dialog.getByLabel("Time", { exact: true });

  for (const control of [everyMonth, day15, lastDay, timeInput]) {
    const box = await control.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  const day15Box = await day15.boundingBox();
  expect(day15Box?.width ?? 0).toBeGreaterThanOrEqual(44);

  await day15.click();
  await lastDay.click();
  await timeInput.fill("08:00");

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);

  await dialog.getByLabel("Name").fill("Phone schedule");
  const postGroup = dialog.getByRole("group", {
    name: "Action 1: Post in a channel",
  });
  await postGroup.getByLabel("Channel").selectOption(ruleIds.channel);
  await postGroup.getByLabel("Message").fill("Daily summary");
  await dialog.getByRole("button", { name: "Add workflow" }).click();
  await expect(dialog).toBeHidden();
  expect(ruleState.ruleCreates).toHaveLength(1);
});
