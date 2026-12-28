import {
  chooseWhen,
  startBlankWithSetField,
  nameWorkflow,
  openMoreOptions,
  pickWhenField,
  startWorkflowFromCard,
} from "./helpers/openview-builders";
import {
  expect,
  expectNoHorizontalScroll,
  heldResponse,
  settleReact,
  test,
} from "./helpers/test";
import { sendOpenViewEvent } from "./helpers/openview-event-source";
import {
  installRulesApi,
  makeSeededRule,
  ruleIds,
} from "./helpers/openview-rules-api";

// E-U11 http journeys for the Automations Rules section
// (docs/specs/automations-engine.md sections 7 and 8):
// J1 (AC-24), J2 (AC-12), J3 (AC-14/AC-16), J4 (AC-17), J5 (AC-20), J6 (dept index).

const paylistListUrl = `/openview?section=views&module=${ruleIds.module}&view=${ruleIds.view}`;
const paylistAutomationsUrl = `${paylistListUrl}&tab=automations`;

test("AC-24 department manager creates a rule from a starter chip, edits actions, saves off, and switches it on", async ({
  page,
}) => {
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    initialRules: [],
  });

  await page.goto(paylistAutomationsUrl);

  const rulesRegion = page.getByRole("region", { name: "Workflows" });
  await expect(rulesRegion).toBeVisible();
  await expect(rulesRegion.getByText("No workflows yet")).toBeVisible();

  await rulesRegion.getByRole("button", { name: "Add workflow" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await startWorkflowFromCard(
    dialog,
    "Notify a person when a record is created",
  );
  await expect(dialog.getByText("What should this workflow do?")).toHaveCount(
    0,
  );
  await nameWorkflow(dialog, "Notify manager on create");

  const notifyGroup = dialog.getByRole("group", {
    name: "Action 1: Notify people",
  });
  // The starter picks nobody: the manager chooses who is told.
  await expect(
    notifyGroup.getByRole("checkbox", { name: "Manager" }),
  ).not.toBeChecked();
  await notifyGroup.getByRole("checkbox", { name: "Manager" }).check();
  await notifyGroup.getByLabel("Message").fill("Created {Employee}");

  await dialog.getByRole("button", { name: "Add action" }).click();
  await page.getByRole("menuitem", { name: "Set a field" }).click();
  const setFieldGroup = dialog.getByRole("group", {
    name: "Action 2: Set a field",
  });
  await setFieldGroup.getByLabel("Field to update").selectOption(ruleIds.tax);
  await setFieldGroup.getByLabel("Value", { exact: true }).fill("500");

  const createSwitch = dialog.getByRole("switch", {
    name: "Off until you turn it on",
  });
  await expect(createSwitch).not.toBeChecked();
  await expect(createSwitch).toBeDisabled();

  await dialog.getByRole("button", { name: "Add workflow" }).click();
  await expect(dialog).toBeHidden();
  expect(ruleState.ruleCreates).toHaveLength(1);
  // TOAST-1: the confirmation is a toast, not a card in the page.
  await expect(
    page
      .getByLabel("Status messages")
      .getByText("Notify manager on create created."),
  ).toBeVisible();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Notify manager on create created." }),
  ).toHaveCount(0);
  // TOAST-2: a bar at the foot of the toast shows its life and pauses on hover.
  const lifespan = page
    .getByLabel("Status messages")
    .locator('[data-slot="toast-lifespan"] > span');
  await expect(lifespan).toHaveCSS("animation-play-state", "running");
  await page
    .getByLabel("Status messages")
    .getByText("Notify manager on create created.")
    .hover();
  await expect(lifespan).toHaveCSS("animation-play-state", "paused");
  // TOAST-4: dismissing plays the closing slide and then removes the toast.
  await page
    .getByLabel("Status messages")
    .getByRole("button", { name: "Dismiss notification" })
    .click();
  await expect(
    page.getByLabel("Status messages").getByRole("dialog"),
  ).toHaveCount(0);

  const rulesList = rulesRegion.getByRole("list", {
    name: "Paylist workflows",
  });
  await expect(rulesList.getByText("Notify manager on create")).toBeVisible();
  await expect(rulesList.getByText("Off", { exact: true })).toBeVisible();

  const turnOnSwitch = rulesList.getByRole("switch", {
    name: "Turn on Notify manager on create",
  });
  await expect(turnOnSwitch).not.toBeChecked();
  await turnOnSwitch.click();

  await expect(
    rulesList.getByRole("switch", {
      name: "Turn off Notify manager on create",
    }),
  ).toBeChecked();
  await expect(rulesList.getByText("On", { exact: true })).toBeVisible();
  // TOAST-5: with reduced motion the notice neither moves nor shows its life bar.
  const turnedOn = page
    .getByLabel("Status messages")
    .getByRole("dialog")
    .filter({ hasText: "Notify manager on create turned on." });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(turnedOn.locator('[data-slot="toast-lifespan"]')).toBeHidden();
  await expect(turnedOn).toHaveCSS("transition-property", "none");
  expect(ruleState.rulePatches).toEqual([{ enabled: true }]);
});

for (const viewer of ["reader", "moduleManager"] as const) {
  test(`AC-24 ${viewer} sees no Automations tab or Add rule control`, async ({
    page,
  }) => {
    await installRulesApi(page, {
      edition: "office",
      viewer,
      initialRules: [makeSeededRule()],
    });

    await page.goto(paylistListUrl);

    await expect(
      page
        .getByRole("navigation", { name: "Paylist page" })
        .getByRole("link", { name: /^Automations/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Add workflow" }),
    ).toHaveCount(0);

    await page.goto(paylistAutomationsUrl);
    await expect(page.getByRole("region", { name: "Workflows" })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: "Add workflow" }),
    ).toHaveCount(0);
  });
}

test("AC-12 Try on one record shows planned effects for all action kinds and a refusal row", async ({
  page,
}) => {
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    includeReceivable: true,
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Flag high tax",
        enabled: false,
      }),
    ],
    trialResult: {
      when: "not_evaluated",
      conditions_met: true,
      conditions: [{ index: 0, met: true, left_value: "23000" }],
      actions: [
        {
          index: 0,
          kind: "set_field",
          field_id: ruleIds.tax,
          from: 5250,
          to: 180,
        },
        {
          index: 1,
          kind: "create_record",
          module_id: ruleIds.receivableModule,
          link_field_id: ruleIds.receivableLink,
          values: { [ruleIds.budget]: "1000" },
        },
        {
          index: 2,
          kind: "notify",
          recipient_count: 2,
          recipients: [
            { id: ruleIds.user, name: "Manager" },
            { id: ruleIds.mara, name: "Mara" },
          ],
          message: "Paylist updated for Lina Ford",
        },
        {
          index: 3,
          kind: "post",
          channel_name: "payroll",
          message: "Automation: Flag high tax — Tax updated",
        },
        {
          index: 4,
          kind: "board_card",
          stage_name: "To do",
          title: "Review Lina Ford",
          description: null,
        },
      ],
      refusals: [
        {
          index: 3,
          code: "outside_department",
          message: "Channel is outside the department",
        },
      ],
      guards_note: "Guards run when the rule runs.",
    },
  });

  await page.goto(paylistAutomationsUrl);

  await page.getByRole("button", { name: "Edit Flag high tax" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Edit Flag high tax for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  const tryRegion = dialog.getByRole("region", { name: "Try on one record" });
  await expect(tryRegion.getByLabel("Record to try")).toHaveValue(
    ruleIds.record,
  );
  await tryRegion.getByRole("button", { name: "Try on this record" }).click();

  await expect(tryRegion.getByText("Would set Tax 5250 → 180")).toBeVisible();
  await expect(
    tryRegion.getByText("Would create a Receivable record linked via Paylist"),
  ).toBeVisible();
  await expect(tryRegion.getByText("Budget: 1000")).toBeVisible();
  await expect(
    tryRegion.getByText("Would notify 2 people (Manager, Mara)"),
  ).toBeVisible();
  await expect(tryRegion.getByText("Would post in #payroll")).toBeVisible();
  await expect(
    tryRegion.getByText("Would add a Board card in To do: Review Lina Ford"),
  ).toBeVisible();
  await expect(
    tryRegion.getByText("Action 4 refused: Channel is outside the department"),
  ).toBeVisible();
  await expect(
    tryRegion.getByText("Guards run when the rule runs."),
  ).toBeVisible();
  expect(ruleState.trialRequests).toHaveLength(1);
});

test("AC-14 AC-16 editor adds create-record, post, and Board-card actions and save payload carries them", async ({
  page,
}) => {
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    includeReceivable: true,
    initialRules: [],
  });

  await page.goto(paylistAutomationsUrl);

  await page.getByRole("button", { name: "Add workflow" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await startBlankWithSetField(dialog);
  await nameWorkflow(dialog, "Create, post, and track");

  await dialog.getByRole("button", { name: "Add action" }).click();
  await page.getByRole("menuitem", { name: "Create a linked record" }).click();
  await dialog
    .getByRole("group", { name: "Action 1: Set a field" })
    .getByRole("button", { name: "Remove action 1" })
    .click();

  const createGroup = dialog.getByRole("group", {
    name: "Action 1: Create a linked record",
  });
  await createGroup.getByLabel("Module").selectOption(ruleIds.receivableModule);
  await createGroup
    .getByLabel("Link back to Paylist")
    .selectOption(ruleIds.receivableLink);
  await createGroup.getByRole("button", { name: "Add field value" }).click();
  await createGroup
    .getByLabel("Target field")
    .selectOption(ruleIds.receivableName);
  await createGroup.getByLabel("Value", { exact: true }).fill("Q4 Payroll");

  await dialog.getByRole("button", { name: "Add action" }).click();
  await page.getByRole("menuitem", { name: "Post in a channel" }).click();
  const postGroup = dialog.getByRole("group", {
    name: "Action 2: Post in a channel",
  });
  await postGroup.getByLabel("Channel").selectOption(ruleIds.channel);
  await postGroup.getByLabel("Message").fill("Approved {Employee}");

  await dialog.getByRole("button", { name: "Add action" }).click();
  await page.getByRole("menuitem", { name: "Add a Board card" }).click();
  const cardGroup = dialog.getByRole("group", {
    name: "Action 3: Add a Board card",
  });
  await cardGroup.getByLabel("Stage").selectOption(ruleIds.stage);
  await cardGroup.getByLabel("Card title").fill("Release {Employee}");
  await cardGroup.getByLabel("Description (optional)").fill("Salary {Salary}");

  await dialog.getByRole("button", { name: "Add workflow" }).click();
  await expect(dialog).toBeHidden();

  expect(ruleState.ruleCreates).toHaveLength(1);
  expect(ruleState.ruleCreates[0]?.actions).toEqual([
    {
      kind: "create_record",
      module_id: ruleIds.receivableModule,
      link_field_id: ruleIds.receivableLink,
      values: [
        {
          field_id: ruleIds.receivableName,
          value: { literal: "Q4 Payroll" },
        },
      ],
    },
    {
      kind: "post",
      conversation_id: ruleIds.channel,
      message: "Approved {Employee}",
    },
    {
      kind: "board_card",
      title: "Release {Employee}",
      description: "Salary {Salary}",
      stage_id: ruleIds.stage,
    },
  ]);
});

test("AC-17 runs panel lists a succeeded and a failed run with its message", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRulesApi(page, {
    edition: "office",
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Flag high tax",
        enabled: true,
        last_run: {
          state: "succeeded",
          created_at: "2026-12-06T10:00:00Z",
        },
      }),
    ],
    initialRunsByRule: {
      [ruleIds.rule1]: [
        {
          id: ruleIds.run1,
          created_at: "2026-12-06T10:00:00Z",
          record_id: ruleIds.record,
          record_title: "Lina Ford",
          state: "succeeded",
          message: "Updated Tax to 500",
          summary: [],
          posts: [{ state: "sent", failure: null }],
        },
        {
          id: ruleIds.run2,
          created_at: "2026-12-06T09:30:00Z",
          record_id: ruleIds.record,
          record_title: "Mark Chen",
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
        {
          id: "00000000-0000-4000-8000-0000000000f3",
          created_at: "2026-12-06T09:00:00Z",
          record_id: ruleIds.record,
          record_title: "Lina Ford",
          state: "stopped_loop",
          message: "Stopped: loop (10 steps)",
          summary: [],
          posts: [],
        },
      ],
    },
  });

  await page.goto(paylistAutomationsUrl);

  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  const runsSheet = page.getByRole("dialog", { name: "Flag high tax runs" });
  await expect(runsSheet).toBeVisible();

  const runsList = runsSheet.getByRole("list", { name: "Flag high tax runs" });
  await expect(runsList.getByText("Succeeded", { exact: true })).toBeVisible();
  await expect(runsList.getByText("Lina Ford")).toHaveCount(2);
  await expect(runsList.getByText("Updated Tax to 500")).toBeVisible();
  await expect(runsList.getByText("Post sent")).toBeVisible();

  await expect(runsList.getByText("Failed", { exact: true })).toBeVisible();
  await expect(runsList.getByText("Mark Chen")).toBeVisible();
  await expect(runsList.getByText("Refused by guard Tax limit")).toBeVisible();
  await expect(
    runsList.getByText("Post failed: Mara cannot post in #payroll"),
  ).toBeVisible();
  await expect(runsList.getByText("Stopped: loop (10 steps)")).toBeVisible();
  await runsSheet
    .getByRole("button", { name: "Close", exact: true })
    .first()
    .click();
  await expect(runsSheet).toBeHidden();

  await page.getByRole("button", { name: "Edit Flag high tax" }).click();
  const editSheet = page.getByRole("dialog", {
    name: "Edit Flag high tax for everyone on Paylist",
  });
  await expect(editSheet).toBeVisible();
  await expectNoHorizontalScroll(page);
  await editSheet.getByRole("button", { name: "Cancel" }).click();
  await expect(editSheet).toBeHidden();

  // A phone shows the list, the new-workflow panel, and the runs panel without overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("region", { name: "Workflows" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole("button", { name: "Add workflow" }).click();
  const addSheet = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(addSheet).toBeVisible();
  await expectNoHorizontalScroll(page);
  await addSheet.getByRole("button", { name: "Close" }).click();
  await expect(addSheet).toBeHidden();
  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  await expect(runsSheet).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("AC-20 Needs repair shows the repair reason, refuses toggle with 409 automation_needs_repair, and enables after save", async ({
  page,
}) => {
  await installRulesApi(page, {
    edition: "office",
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Broken tax rule",
        enabled: false,
        position: 0,
        repair: { reason: "field_closed", field_id: ruleIds.tax },
        last_run: null,
      }),
      makeSeededRule({
        id: ruleIds.rule2,
        name: "Stale repair rule",
        enabled: false,
        position: 1,
        repair: null,
        last_run: null,
      }),
    ],
    needsRepairOnEnableRuleIds: [ruleIds.rule2],
  });

  await page.goto(paylistAutomationsUrl);

  const rulesList = page.getByRole("list", { name: "Paylist workflows" });
  const brokenRow = rulesList
    .getByRole("listitem")
    .filter({ hasText: "Broken tax rule" });
  await expect(brokenRow.getByText("Needs repair")).toBeVisible();
  await expect(
    brokenRow.getByRole("switch", { name: "Turn on Broken tax rule" }),
  ).toBeDisabled();

  const staleRow = rulesList
    .getByRole("listitem")
    .filter({ hasText: "Stale repair rule" });
  const staleSwitch = staleRow.getByRole("switch", {
    name: "Turn on Stale repair rule",
  });
  await staleSwitch.click();
  await expect(staleRow.getByRole("status")).toHaveText(
    "Save a valid rule before switching it on.",
  );
  await expect(staleSwitch).not.toBeChecked();

  await brokenRow.getByRole("button", { name: "Edit Broken tax rule" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Edit Broken tax rule for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Needs repair")).toBeVisible();
  await expect(
    dialog.getByText(
      "Tax was closed. Fix the broken reference and save to re-enable.",
    ),
  ).toBeVisible();
  await openMoreOptions(dialog);
  await expect(dialog.getByRole("switch", { name: "Enabled" })).toBeDisabled();
  await expect(
    dialog.getByText("Save a valid workflow before switching it on."),
  ).toBeVisible();

  const actionGroup = dialog.getByRole("group", {
    name: "Action 1: Set a field",
  });
  await actionGroup.getByLabel("Field to update").selectOption(ruleIds.salary);
  await actionGroup.getByLabel("Value", { exact: true }).fill("25000");

  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).toBeHidden();

  await expect(brokenRow.getByText("Needs repair")).toHaveCount(0);
  await expect(brokenRow.getByText("Off", { exact: true })).toBeVisible();
  const repairedSwitch = brokenRow.getByRole("switch", {
    name: "Turn on Broken tax rule",
  });
  await expect(repairedSwitch).toBeEnabled();
  await repairedSwitch.click();
  await expect(
    brokenRow.getByRole("switch", { name: "Turn off Broken tax rule" }),
  ).toBeChecked();
  await expect(brokenRow.getByText("On", { exact: true })).toBeVisible();
});

test("department Automations index lists rules of two modules and links to each module", async ({
  page,
}) => {
  await installRulesApi(page, {
    edition: "office",
    includeReceivable: true,
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        module_id: ruleIds.module,
        module_name: "Paylist",
        name: "Flag high tax",
        enabled: true,
      }),
      makeSeededRule({
        id: ruleIds.rule2,
        module_id: ruleIds.receivableModule,
        module_name: "Receivable",
        name: "Watch budget",
        enabled: false,
        actions: [
          {
            kind: "set_field",
            field_id: ruleIds.budget,
            value: { literal: 1000 },
          },
        ],
      }),
    ],
  });

  await page.goto(paylistAutomationsUrl);

  await page
    .getByRole("list", { name: "Payroll pages" })
    .getByRole("link", { name: "Automations" })
    .click();

  await expect(
    page.getByRole("heading", { name: "Payroll automations" }),
  ).toBeVisible();
  await expect(page.getByText("2 workflows across 2 modules")).toBeVisible();

  await expect(
    page.getByRole("heading", { name: "Paylist", level: 2 }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Receivable", level: 2 }),
  ).toBeVisible();

  const paylistLink = page
    .getByRole("list", { name: "Paylist automations" })
    .getByRole("link", { name: /Flag high tax/ });
  await expect(paylistLink).toHaveAttribute(
    "href",
    `/openview?section=views&module=${ruleIds.module}&tab=automations`,
  );

  const receivableLink = page
    .getByRole("list", { name: "Receivable automations" })
    .getByRole("link", { name: /Watch budget/ });
  await expect(receivableLink).toHaveAttribute(
    "href",
    `/openview?section=views&module=${ruleIds.receivableModule}&tab=automations`,
  );

  await receivableLink.click();
  await expect(page.getByRole("heading", { name: "Receivable" })).toBeVisible();
  const rulesRegion = page.getByRole("region", { name: "Workflows" });
  await expect(rulesRegion).toBeVisible();
  await expect(rulesRegion.getByText("Watch budget")).toBeVisible();

  // "Add a rule" lands on the module with the new-rule panel open, once.
  await page.goBack();
  await page
    .getByRole("link", { name: "Add a workflow in Receivable" })
    .click();
  const newRule = page.getByRole("dialog", {
    name: "New workflow for everyone on Receivable",
  });
  await expect(newRule).toBeVisible();
  await expect(page).not.toHaveURL(/add=rule/);
  await page.keyboard.press("Escape");
  await expect(newRule).toBeHidden();
});

test("module-level manager does not see the department Automations link in the sidebar", async ({
  page,
}) => {
  await installRulesApi(page, {
    edition: "office",
    viewer: "moduleManager",
  });

  await page.goto(paylistListUrl);

  const deptNav = page.getByRole("list", { name: "Payroll pages" });
  await expect(deptNav.getByRole("link", { name: "Paylist" })).toBeVisible();
  await expect(deptNav.getByRole("link", { name: "Automations" })).toHaveCount(
    0,
  );
});

test("AC-24 a new rule panel keeps its starter chips and closes without a prompt when its data arrives late", async ({
  page,
}) => {
  await installRulesApi(page, { edition: "office", initialRules: [] });
  const fieldsUrl = /\/api\/views\/data-sources\/[0-9a-f-]{36}\/fields/;
  const fields = heldResponse();
  await page.route(fieldsUrl, async (route) => {
    fields.enter();
    await fields.released;
    await route.fallback();
  });

  const fieldsArrived = page.waitForResponse(fieldsUrl);
  await page.goto(paylistAutomationsUrl);
  const rulesRegion = page.getByRole("region", { name: "Workflows" });
  await rulesRegion.getByRole("button", { name: "Add workflow" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await fields.entered;
  fields.release();
  await fieldsArrived;
  await settleReact(page);
  await expect(dialog.getByText("What should this workflow do?")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});

test("AC-SP13 AC-SP14 editor adds a Who made the change condition, previews Tried as you, and saves the rule", async ({
  page,
}) => {
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    includeStatusPathFields: true,
    initialRules: [],
    trialResult: {
      when: "not_evaluated",
      conditions_met: true,
      conditions: [{ index: 0, met: true, left_value: "Manager" }],
      actions: [
        {
          index: 0,
          kind: "set_field",
          field_id: ruleIds.tax,
          from: 5250,
          to: 100,
        },
      ],
      refusals: [],
      who_as: "Manager",
      guards_note: "Guards run when the rule runs.",
    },
  });

  await page.goto(paylistAutomationsUrl);

  await page.getByRole("button", { name: "Add workflow" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New workflow for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await startBlankWithSetField(dialog);
  await nameWorkflow(dialog, "Approver status change");
  await chooseWhen(dialog, "field-changed");
  await pickWhenField(dialog, "Status");

  await dialog.getByRole("button", { name: "Only if…" }).click();
  const cond1 = dialog.getByRole("group", { name: "Condition 1" });
  await cond1.getByLabel("Field", { exact: true }).selectOption("__who__");
  await cond1.getByLabel("Operator").selectOption("is_field");
  await cond1.getByLabel("Person field").selectOption(ruleIds.approver);

  await expect(
    dialog.getByText(
      /When a Paylist's Status changes, if the change was made by the person in Approver/,
    ),
  ).toBeVisible();

  const setFieldGroup = dialog.getByRole("group", {
    name: "Action 1: Set a field",
  });
  await setFieldGroup.getByLabel("Field to update").selectOption(ruleIds.tax);
  await setFieldGroup.getByLabel("Value", { exact: true }).fill("100");

  const tryRegion = dialog.getByRole("region", { name: "Try on one record" });
  await tryRegion.getByRole("button", { name: "Try on this record" }).click();
  await expect(tryRegion.getByText("Condition 1: met (Manager)")).toBeVisible();
  await expect(tryRegion.getByText("Tried as you")).toBeVisible();

  await dialog.getByRole("button", { name: "Add workflow" }).click();
  await expect(dialog).toBeHidden();

  expect(ruleState.ruleCreates).toHaveLength(1);
  expect(ruleState.ruleCreates[0]?.conditions).toEqual([
    { who: "is_field", field_id: ruleIds.approver },
  ]);

  const rulesList = page.getByRole("list", { name: "Paylist workflows" });
  await expect(
    rulesList.getByText(
      "When a Paylist's Status changes, if the change was made by the person in Approver → set Tax to 100",
    ),
  ).toBeVisible();
});

async function installStaleRulePatchOnce(
  page: import("@playwright/test").Page,
  ruleState: Awaited<ReturnType<typeof installRulesApi>>["ruleState"],
) {
  let returnedStale = false;
  await page.route(`**/api/automations/${ruleIds.rule1}`, async (route) => {
    if (route.request().method() !== "PATCH" || returnedStale) {
      return route.fallback();
    }
    returnedStale = true;
    const current = ruleState.rules.find((item) => item.id === ruleIds.rule1);
    if (current) {
      current.name = "Server renamed workflow";
      current.updated_at = "2026-12-06T09:05:00Z";
    }
    return route.fulfill({
      status: 412,
      json: {
        detail: {
          code: "stale_automation",
          message: "Workflow changed since you opened it",
        },
      },
    });
  });
}

test("Escape on a changed workflow asks to discard, keeps the draft on Keep editing, and closes on Discard changes", async ({
  page,
}) => {
  await installRulesApi(page, {
    edition: "office",
    initialRules: [makeSeededRule()],
  });

  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Edit Flag high tax" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Edit Flag high tax for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await nameWorkflow(dialog, "Edited workflow name");
  await page.keyboard.press("Escape");

  const discard = page.getByRole("alertdialog", { name: "Discard changes?" });
  await expect(discard).toBeVisible();
  await expect(
    discard.getByText("Your unsaved changes to this workflow will be lost."),
  ).toBeVisible();

  await discard.getByRole("button", { name: "Keep editing" }).click();
  await expect(discard).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Edited workflow name",
  );

  await page.keyboard.press("Escape");
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "Discard changes" }).click();
  await expect(discard).toBeHidden();
  await expect(dialog).toBeHidden();
});

test("412 on workflow save shows the stale notice and Reload workflow loads the newer version", async ({
  page,
}) => {
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    initialRules: [makeSeededRule()],
  });
  await installStaleRulePatchOnce(page, ruleState);

  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Edit Flag high tax" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Edit Flag high tax for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await nameWorkflow(dialog, "My unsaved workflow");
  await dialog.getByRole("button", { name: "Save changes" }).click();

  const staleAlert = dialog.getByRole("alert").filter({
    hasText: "Someone changed this workflow. Reload it to see their version.",
  });
  await expect(staleAlert).toBeVisible();

  await staleAlert.getByRole("button", { name: "Reload workflow" }).click();
  const reloadedDialog = page.getByRole("dialog", {
    name: "Edit Server renamed workflow for everyone on Paylist",
  });
  await expect(reloadedDialog).toBeVisible();
  await expect(staleAlert).toBeHidden();
  await expect(reloadedDialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Server renamed workflow",
  );

  // The reloaded form has no edits, so it closes without a question.
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("alertdialog", { name: "Discard changes?" }),
  ).toHaveCount(0);
  await expect(reloadedDialog).toBeHidden();
});

test("Escape does nothing while a workflow save is held", async ({ page }) => {
  await installRulesApi(page, {
    edition: "office",
    initialRules: [makeSeededRule()],
  });
  let markSaveStarted: () => void = () => {};
  let releaseSave: () => void = () => {};
  const saveStarted = new Promise<void>((resolve) => {
    markSaveStarted = resolve;
  });
  const saveHeld = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route(`**/api/automations/${ruleIds.rule1}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    markSaveStarted();
    await saveHeld;
    return route.fallback();
  });

  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Edit Flag high tax" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Edit Flag high tax for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  await nameWorkflow(dialog, "Held workflow");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await saveStarted;

  await expect(dialog.getByRole("button", { name: "Saving…" })).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(dialog.getByRole("button", { name: "Close" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(
    page.getByRole("alertdialog", { name: "Discard changes?" }),
  ).toHaveCount(0);

  releaseSave();
  await expect(dialog).toBeHidden();
  await expect(
    page
      .getByRole("list", { name: "Paylist workflows" })
      .getByText("Held workflow"),
  ).toBeVisible();
});

function seededRuns(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(1100 + index).padStart(12, "0")}`,
    created_at: `2026-12-06T${String(23 - (index % 24)).padStart(2, "0")}:00:00Z`,
    record_id: ruleIds.record,
    record_title: `Record ${index + 1}`,
    state: index % 2 === 0 ? ("succeeded" as const) : ("failed" as const),
    message: index % 2 === 0 ? "Updated Tax to 500" : "Refused by guard",
    summary: [],
    posts: [],
  }));
}

test("runs panel loads 30 runs on scroll, filters by state, and ends the list", async ({
  page,
}) => {
  await installRulesApi(page, {
    edition: "office",
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Flag high tax",
        enabled: true,
      }),
    ],
    initialRunsByRule: { [ruleIds.rule1]: seededRuns(30) },
  });
  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  const sheet = page.getByRole("dialog", { name: "Flag high tax runs" });
  const runs = sheet.getByRole("list", { name: "Flag high tax runs" });
  await expect(runs.getByRole("listitem")).toHaveCount(20);
  await sheet
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(runs.getByRole("listitem")).toHaveCount(30);
  await expect(sheet.getByText("End of list", { exact: true })).toBeVisible();

  await sheet.getByLabel("Run state").selectOption("failed");
  await expect(runs.getByRole("listitem")).toHaveCount(15);
  await expect(runs.getByRole("listitem").first()).toContainText("Failed");
  await expect(sheet.getByText("End of list", { exact: true })).toHaveCount(0);
  await sheet.getByLabel("Run state").selectOption("");
  await expect(runs.getByRole("listitem")).toHaveCount(20);
});

test("runs panel stops at New updates available when a page has no new rows, and Refresh starts at the top", async ({
  page,
}) => {
  const all = seededRuns(30);
  await installRulesApi(page, {
    edition: "office",
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Flag high tax",
        enabled: true,
      }),
    ],
    initialRunsByRule: { [ruleIds.rule1]: all },
  });
  await page.route(
    (url) =>
      /^\/api\/automations\/[^/]+\/runs$/.test(url.pathname) &&
      url.searchParams.get("offset") !== "0",
    (route) =>
      route.fulfill({
        json: {
          items: all.slice(0, 20),
          pagination: {
            limit: 20,
            offset: 0,
            count: 20,
            total: 30,
            has_more: true,
            total_is_capped: false,
          },
        },
      }),
  );
  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  const sheet = page.getByRole("dialog", { name: "Flag high tax runs" });
  const runs = sheet.getByRole("list", { name: "Flag high tax runs" });
  await expect(runs.getByRole("listitem")).toHaveCount(20);
  await sheet
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  const stalled = sheet
    .getByRole("status")
    .filter({ hasText: "New updates available" });
  await expect(stalled).toBeVisible();
  await expect(runs.getByRole("listitem")).toHaveCount(20);
  await stalled.getByRole("button", { name: "Refresh" }).click();
  await expect(
    sheet.getByRole("status").filter({ hasText: "New updates available" }),
  ).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { name: "Load more", exact: true }),
  ).toBeVisible();
});

test("a refused runs read clears the panel and Try again loads the runs", async ({
  page,
}) => {
  await installRulesApi(page, {
    edition: "office",
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Flag high tax",
        enabled: true,
      }),
    ],
    initialRunsByRule: { [ruleIds.rule1]: seededRuns(25) },
  });
  let refuse = true;
  let refuseAll = false;
  let holdReopen = false;
  let releaseReopen: () => void = () => {};
  const reopenHeld = new Promise<void>((resolve) => {
    releaseReopen = resolve;
  });
  let reopenStarted = false;
  await page.route(
    (url) => /^\/api\/automations\/[^/]+\/runs$/.test(url.pathname),
    async (route) => {
      const offset = new URL(route.request().url()).searchParams.get("offset");
      if (holdReopen && offset === "0") {
        reopenStarted = true;
        await reopenHeld;
      }
      if (refuse && (offset !== "0" || refuseAll)) {
        refuseAll = true;
        return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      }
      return route.fallback();
    },
  );
  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  const sheet = page.getByRole("dialog", { name: "Flag high tax runs" });
  const runs = sheet.getByRole("list", { name: "Flag high tax runs" });
  await expect(runs.getByRole("listitem")).toHaveCount(20);
  await sheet
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(sheet.getByText("Runs could not load.")).toBeVisible();
  await expect(runs).toHaveCount(0);
  // Closing and reopening while the page-1 read is held must show no cached rows.
  holdReopen = true;
  await sheet
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  await expect.poll(() => reopenStarted).toBe(true);
  await expect(sheet.getByText("Loading runs…")).toBeVisible();
  await expect(runs).toHaveCount(0);
  holdReopen = false;
  releaseReopen();
  await expect(sheet.getByText("Runs could not load.")).toBeVisible();
  await expect(runs).toHaveCount(0);
  refuse = false;
  refuseAll = false;
  await sheet.getByRole("button", { name: "Try again" }).click();
  await expect(runs.getByRole("listitem")).toHaveCount(20);
});

test("a refused runs read of one rule clears the loaded runs of the other rules", async ({
  page,
}) => {
  await installRulesApi(page, {
    edition: "office",
    initialRules: [
      makeSeededRule({
        id: ruleIds.rule1,
        name: "Flag high tax",
        enabled: true,
      }),
      makeSeededRule({
        id: ruleIds.rule2,
        name: "Flag low tax",
        enabled: true,
      }),
    ],
    initialRunsByRule: { [ruleIds.rule1]: seededRuns(5) },
  });
  let refuse = false;
  let hold = false;
  let held = 0;
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => /^\/api\/automations\/[^/]+\/runs$/.test(url.pathname),
    async (route) => {
      if (hold) {
        held += 1;
        await released;
      }
      if (refuse)
        return route.fulfill({ status: 403, json: { detail: "Forbidden" } });
      return route.fallback();
    },
  );
  await page.goto(paylistAutomationsUrl);
  const first = page.getByRole("dialog", { name: "Flag high tax runs" });
  const runs = first.getByRole("list", { name: "Flag high tax runs" });
  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  await expect(runs.getByRole("listitem")).toHaveCount(5);
  await first
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await expect(first).toHaveCount(0);

  refuse = true;
  await page.getByRole("button", { name: "Runs for Flag low tax" }).click();
  const second = page.getByRole("dialog", { name: "Flag low tax runs" });
  await expect(second.getByText("Runs could not load.")).toBeVisible();
  await second
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await expect(second).toHaveCount(0);

  // While the new read is held, the runs read before the refusal must not show.
  hold = true;
  await page.getByRole("button", { name: "Runs for Flag high tax" }).click();
  await expect.poll(() => held).toBeGreaterThan(0);
  await expect(first.getByText("Loading runs…")).toBeVisible();
  await expect(runs).toHaveCount(0);
  release();
  await expect(first.getByText("Runs could not load.")).toBeVisible();
  await expect(runs).toHaveCount(0);
});

test("department Automations loads 55 workflows on scroll and holds rows on a live update", async ({
  page,
}) => {
  const rules = Array.from({ length: 55 }, (_, index) =>
    makeSeededRule({
      id: `00000000-0000-4000-8000-${String(2000 + index).padStart(12, "0")}`,
      name: `Workflow ${index + 1}`,
      position: index,
    }),
  );
  const { ruleState } = await installRulesApi(page, {
    edition: "office",
    includeReceivable: true,
    initialRules: rules,
  });
  await page.goto(paylistAutomationsUrl);
  await page
    .getByRole("list", { name: "Payroll pages" })
    .getByRole("link", { name: "Automations" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Payroll automations" }),
  ).toBeVisible();
  const list = page.getByRole("list", { name: "Paylist automations" });
  await expect(list.getByRole("listitem")).toHaveCount(50);
  await page
    .getByRole("button", { name: "Load more", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(list.getByRole("listitem")).toHaveCount(55);
  await expect(page.getByText("End of list", { exact: true })).toBeVisible();

  ruleState.rules.unshift(
    makeSeededRule({
      id: "00000000-0000-4000-8000-000000002999",
      name: "Late workflow",
      position: 0,
    }),
  );
  await sendOpenViewEvent(page, "invalidate", { entity: "automations" });
  await expect(page.getByText("New updates available")).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(55);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(list.getByRole("listitem")).toHaveCount(50);
  await expect(list.getByText("Late workflow")).toBeVisible();
  await expect(page.getByText("New updates available")).toHaveCount(0);
});
