import { expect, expectNoHorizontalScroll, test } from "./helpers/test";
import {
  guardIds,
  installGuardsApi,
  makeSeededGuard,
} from "./helpers/openview-guards-api";

// S3 http journeys (docs/plans/automations.md GD-1, GD-2, AC-10, AC-11, Q4):
// Guards section CRUD on Automations tab, single record 409 guard_refused
// (refusal + warn messages without mutating stored values), guard_warnings
// on save and reopen (for non-managers too), Desk "Available in Office" gate,
// and 390px phone panel without horizontal overflow.

const paylistAutomationsUrl = `/openview?section=views&module=${guardIds.module}&view=${guardIds.view}&tab=automations`;
const paylistListUrl = `/openview?section=views&module=${guardIds.module}&view=${guardIds.view}`;

test("AC-U12-1 AC-U12-2 manager lists, creates, edits, and deletes a guard on Office", async ({
  page,
}) => {
  const api = await installGuardsApi(page, {
    edition: "office",
    initialGuards: [],
  });

  await page.goto(paylistAutomationsUrl);

  await expect(page.getByRole("heading", { name: "Checks" })).toBeVisible();
  await expect(page.getByText("No checks yet")).toBeVisible();

  await page.getByRole("button", { name: "Add calculation" }).click();
  const calcPanel = page.getByRole("dialog", {
    name: "New calculation for everyone on Paylist",
  });
  await expect(calcPanel).toBeVisible();
  const calcBox = await calcPanel.boundingBox();
  await calcPanel.getByRole("button", { name: "Cancel" }).click();
  await expect(calcPanel).toBeHidden();

  await page.getByRole("button", { name: "Add connection" }).click();
  const linkPanel = page.getByRole("dialog", {
    name: "New connection on Paylist",
  });
  await expect(linkPanel).toBeVisible();
  const linkBox = await linkPanel.boundingBox();
  await linkPanel.getByRole("button", { name: "Cancel" }).click();
  await expect(linkPanel).toBeHidden();

  await page.getByRole("button", { name: "Add check" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New check for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  const guardBox = await dialog.boundingBox();
  expect(Math.round(calcBox?.width ?? 0)).toBe(
    Math.round(linkBox?.width ?? -1),
  );
  expect(Math.round(calcBox?.width ?? 0)).toBe(
    Math.round(guardBox?.width ?? -1),
  );
  expect(Math.round(calcBox?.height ?? 0)).toBe(
    Math.round(linkBox?.height ?? -1),
  );
  expect(Math.round(calcBox?.height ?? 0)).toBe(
    Math.round(guardBox?.height ?? -1),
  );

  await dialog.getByLabel("Name").fill("High tax cap");
  await dialog.getByLabel("Message").fill("Tax cannot exceed 6,000");

  const firstCondition = dialog.getByRole("group", { name: "Condition 1" });
  await firstCondition.getByLabel("Field").selectOption(guardIds.tax);
  await firstCondition.getByLabel("Operator").selectOption(">");
  await firstCondition.getByLabel("Value", { exact: true }).fill("6000");

  await expect(
    dialog.getByText("Refuse the save when Tax is greater than 6000"),
  ).toBeVisible();
  await expect(dialog.getByText("What people will see")).toBeVisible();
  await expect(dialog.getByText("Tax cannot exceed 6,000")).toBeVisible();

  await dialog.getByRole("button", { name: "Add check" }).click();
  await expect(dialog).toBeHidden();
  expect(api.state.guardCreates).toHaveLength(1);

  const list = page.getByRole("list", { name: "Paylist checks" });
  await expect(list.getByText("High tax cap")).toBeVisible();
  await expect(list.getByText("When Tax is greater than 6000")).toBeVisible();
  await expect(
    list.getByText('Shows: "Tax cannot exceed 6,000"'),
  ).toBeVisible();
  await expect(list.getByText("Refuse", { exact: true })).toBeVisible();

  await list.getByRole("button", { name: "Edit High tax cap" }).click();
  const editDialog = page.getByRole("dialog", {
    name: "Edit High tax cap for everyone on Paylist",
  });
  await expect(editDialog).toBeVisible();

  await editDialog.getByRole("radio", { name: "Warn only" }).click();
  await editDialog.getByLabel("Message").fill("Tax is above target");
  await expect(
    editDialog.getByText("Warn when Tax is greater than 6000"),
  ).toBeVisible();
  await expect(
    editDialog.getByText("Warning: Tax is above target"),
  ).toBeVisible();
  await editDialog.getByRole("button", { name: "Save changes" }).click();
  await expect(editDialog).toBeHidden();
  expect(api.state.guardPatches).toHaveLength(1);

  await expect(list.getByText("Warn", { exact: true })).toBeVisible();
  await expect(
    list.getByText("Warn when Tax is greater than 6000"),
  ).toBeVisible();
  await expect(list.getByText('Shows: "Tax is above target"')).toBeVisible();

  await list.getByRole("button", { name: "Delete High tax cap" }).click();
  const deleteDialog = page.getByRole("alertdialog");
  await expect(deleteDialog).toBeVisible();
  await deleteDialog.getByRole("button", { name: "Delete check" }).click();
  await expect(deleteDialog).toBeHidden();
  expect(api.state.guardDeletes).toEqual([guardIds.createdGuard]);
  await expect(page.getByText("No checks yet")).toBeVisible();
});

test("AC-10 AC-11 guard refusal keeps stored values and warning shows after save and reopen", async ({
  page,
}) => {
  await installGuardsApi(page, {
    edition: "office",
    initialGuards: [
      makeSeededGuard({
        id: guardIds.guard1,
        name: "Tax limit",
        severity: "refuse",
        position: 0,
        conditions: [
          {
            left: `{f:${guardIds.tax}}`,
            operator: ">",
            right: { literal: 6000 },
          },
        ],
        message: "Tax cannot exceed 6,000",
      }),
      makeSeededGuard({
        id: guardIds.guard2,
        name: "High salary notice",
        severity: "warn",
        position: 1,
        conditions: [
          {
            left: `{f:${guardIds.salary}}`,
            operator: ">",
            right: { literal: 20000 },
          },
        ],
        message: "Salary above normal band",
      }),
    ],
  });

  await page.goto(paylistListUrl);

  await page.getByRole("row", { name: /Lina Ford/ }).click();
  const sheet = page.getByRole("dialog", { name: "Record details" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Lina Ford" })).toBeVisible();

  await sheet.getByRole("button", { name: "Edit record" }).click();
  // Edit mode moves focus to the first field once it renders; wait for that
  // before typing so the value goes into Tax, not the title field.
  await expect(sheet.getByLabel("Employee")).toBeFocused();
  const tax = sheet.getByLabel("Tax", { exact: true });
  await tax.fill("7000");
  await expect(tax).toHaveValue("7000");
  await sheet.getByRole("button", { name: "Save changes" }).click();

  const refusal = sheet.getByRole("alert");
  await expect(refusal).toContainText("Tax cannot exceed 6,000");
  await expect(refusal).toContainText("Salary above normal band");

  // Stored value remained 5250 after the refused save.
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(sheet.getByText("5250")).toBeVisible();

  // Lower Tax within limit while Salary remains > 20,000: save succeeds with warning.
  await sheet.getByRole("button", { name: "Edit record" }).click();
  // Edit mode moves focus to the first field once it renders; wait for that
  // before typing so the value goes into Tax, not the title field.
  await expect(sheet.getByLabel("Employee")).toBeFocused();
  const lowerTax = sheet.getByLabel("Tax", { exact: true });
  await lowerTax.fill("4000");
  await expect(lowerTax).toHaveValue("4000");
  await sheet.getByRole("button", { name: "Save changes" }).click();

  await expect(
    sheet
      .getByRole("status")
      .filter({ hasText: "Warning: Salary above normal band" }),
  ).toBeVisible();

  // Reopen the record from the list to confirm persisted guard_warnings render.
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
  await page.getByRole("row", { name: /Lina Ford/ }).click();

  const reopenedSheet = page.getByRole("dialog", { name: "Record details" });
  await expect(
    reopenedSheet
      .getByRole("status")
      .filter({ hasText: "Warning: Salary above normal band" }),
  ).toBeVisible();
});

test("Desk edition shows Available in Office on Guards with no controls or guard fetches", async ({
  page,
}) => {
  const api = await installGuardsApi(page, {
    edition: "desk",
  });

  await page.goto(paylistAutomationsUrl);

  await expect(page.getByRole("heading", { name: "Checks" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Checks" })
      .getByText("Available in Office"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Add check" })).toHaveCount(0);
  expect(api.state.guardListRequests).toBe(0);
});

test("AC-U12-2 390px phone panel creates a required_when guard without horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await installGuardsApi(page, {
    edition: "office",
    initialGuards: [],
  });

  await page.goto(paylistAutomationsUrl);

  await page.getByRole("button", { name: "Add check" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New check for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  await expectNoHorizontalScroll(page);

  await dialog.getByLabel("Name").fill("Require tax above 20k");
  await dialog
    .getByLabel("Message")
    .fill("Tax is required for salaries above 20,000");
  await dialog.getByRole("radio", { name: "Require a field" }).click();
  await dialog.getByLabel("Required field").selectOption(guardIds.tax);

  const firstCondition = dialog.getByRole("group", { name: "Condition 1" });
  await firstCondition.getByLabel("Field").selectOption(guardIds.salary);
  await firstCondition.getByLabel("Operator").selectOption(">");
  await firstCondition.getByLabel("Value", { exact: true }).fill("20000");

  await dialog.getByRole("button", { name: "Add check" }).click();
  await expect(dialog).toBeHidden();
  expect(api.state.guardCreates).toHaveLength(1);
  await expect(
    page
      .getByRole("list", { name: "Paylist checks" })
      .getByText("Require tax above 20k"),
  ).toBeVisible();
});

test("AC-U12-4 non-manager sees record guard warnings without Automations management", async ({
  page,
}) => {
  await installGuardsApi(page, {
    edition: "office",
    viewer: "writer",
    initialWarnings: [
      {
        guard_id: guardIds.guard2,
        record_id: guardIds.record,
        message: "Salary above normal band",
      },
    ],
  });

  await page.goto(paylistListUrl);

  await expect(
    page
      .getByRole("navigation", { name: "Paylist page" })
      .getByRole("link", { name: /^Automations/ }),
  ).toHaveCount(0);
  await page.getByRole("row", { name: /Lina Ford/ }).click();

  const sheet = page.getByRole("dialog", { name: "Record details" });
  await expect(
    sheet
      .getByRole("status")
      .filter({ hasText: "Warning: Salary above normal band" }),
  ).toBeVisible();
});

test("automation panels slide in and out like the record panel, preserve discard and reduced motion, and return focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installGuardsApi(page, {
    edition: "office",
    initialGuards: [],
  });

  const samplePanelEntrance = async (
    openAction: () => Promise<void>,
    dialogName: string,
  ) => {
    await page.evaluate(() => {
      const samples: number[] = [];
      (window as unknown as { __sheetXSamples?: number[] }).__sheetXSamples =
        samples;
      const observer = new MutationObserver(() => {
        const popup = document.querySelector<HTMLElement>(
          '[data-slot="sheet-content"]',
        );
        if (!popup) return;
        observer.disconnect();
        const capture = () => {
          if (!popup.isConnected) return;
          samples.push(Math.round(popup.getBoundingClientRect().x));
          if (samples.length < 30) requestAnimationFrame(capture);
        };
        samples.push(Math.round(popup.getBoundingClientRect().x));
        requestAnimationFrame(capture);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });

    await openAction();
    const dialog = page.getByRole("dialog", { name: dialogName });
    await expect(dialog).toBeVisible();
    await expect
      .poll(async () => Math.round((await dialog.boundingBox())?.x ?? -1))
      .toBe(800);

    const enterSamples = await page.evaluate(
      () =>
        (window as unknown as { __sheetXSamples?: number[] }).__sheetXSamples ??
        [],
    );
    return { dialog, enterSamples };
  };

  const samplePanelExit = async (closeAction: () => Promise<void>) => {
    await page.evaluate(() => {
      const samples: number[] = [];
      (
        window as unknown as { __sheetExitSamples?: number[] }
      ).__sheetExitSamples = samples;
      const popup = document.querySelector<HTMLElement>(
        '[data-slot="sheet-content"]',
      );
      if (!popup) return;
      const capture = () => {
        if (!popup.isConnected) return;
        samples.push(Math.round(popup.getBoundingClientRect().x));
        if (samples.length < 30) requestAnimationFrame(capture);
      };
      requestAnimationFrame(capture);
    });
    await closeAction();
  };

  // Baseline: Record details sheet slides in from x > 800 to 800 and slides out to x > 800.
  await page.goto(paylistListUrl);
  const record = await samplePanelEntrance(
    () => page.getByRole("row", { name: /Lina Ford/ }).click(),
    "Record details",
  );
  expect(Math.max(...record.enterSamples)).toBeGreaterThan(800);
  await samplePanelExit(() =>
    record.dialog.getByRole("button", { name: "Close" }).click(),
  );
  await expect(record.dialog).toBeHidden();
  const recordExitSamples = await page.evaluate(
    () =>
      (window as unknown as { __sheetExitSamples?: number[] })
        .__sheetExitSamples ?? [],
  );
  expect(Math.max(...recordExitSamples)).toBeGreaterThan(800);

  // Automation panels: calculated field, link, and guard all slide in and out.
  await page.goto(paylistAutomationsUrl);

  const addCalcButton = page.getByRole("button", {
    name: "Add calculation",
  });
  const calc = await samplePanelEntrance(
    () => addCalcButton.click(),
    "New calculation for everyone on Paylist",
  );
  expect(Math.max(...calc.enterSamples)).toBeGreaterThan(800);
  await samplePanelExit(() =>
    calc.dialog.getByRole("button", { name: "Cancel" }).click(),
  );
  await expect(calc.dialog).toBeHidden();
  const calcExitSamples = await page.evaluate(
    () =>
      (window as unknown as { __sheetExitSamples?: number[] })
        .__sheetExitSamples ?? [],
  );
  expect(Math.max(...calcExitSamples)).toBeGreaterThan(800);
  await expect(addCalcButton).toBeFocused();
  await expect(page.locator('[data-slot="sheet-content"]')).toHaveCount(0);
  await expect(
    page.locator('div[role="presentation"].fixed.inset-0'),
  ).toHaveCount(0);

  // Dirty calculated field asks "Discard changes?" on Escape, slides out on Discard, and returns focus.
  await addCalcButton.click();
  await expect(calc.dialog).toBeVisible();
  await calc.dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Unsaved field");
  await page.keyboard.press("Escape");
  const discardDialog = page.getByRole("alertdialog", {
    name: "Discard changes?",
  });
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "Discard" }).click();
  await expect(discardDialog).toBeHidden();
  await expect(calc.dialog).toBeHidden();
  await expect(addCalcButton).toBeFocused();

  // Link editor slides in, closes via backdrop click, and returns focus.
  const addLinkButton = page.getByRole("button", { name: "Add connection" });
  const link = await samplePanelEntrance(
    () => addLinkButton.click(),
    "New connection on Paylist",
  );
  expect(Math.max(...link.enterSamples)).toBeGreaterThan(800);
  await page.mouse.click(200, 450);
  await expect(link.dialog).toBeHidden();
  await expect(addLinkButton).toBeFocused();

  // Guard editor slides in, closes via Close button, and returns focus.
  const addGuardButton = page.getByRole("button", { name: "Add check" });
  const guard = await samplePanelEntrance(
    () => addGuardButton.click(),
    "New check for everyone on Paylist",
  );
  expect(Math.max(...guard.enterSamples)).toBeGreaterThan(800);
  await guard.dialog.getByRole("button", { name: "Close" }).click();
  await expect(guard.dialog).toBeHidden();
  await expect(addGuardButton).toBeFocused();

  // Reduced motion: panel still unmounts cleanly on Cancel without hanging.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await addGuardButton.click();
  await expect(guard.dialog).toBeVisible();
  await expect
    .poll(async () => Math.round((await guard.dialog.boundingBox())?.x ?? -1))
    .toBe(800);
  await guard.dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(guard.dialog).toBeHidden();
  await expect(addGuardButton).toBeFocused();
});

test("AC-N3 Start from an example chips prefill the guard editor without saving and disappear on edit", async ({
  page,
}) => {
  const api = await installGuardsApi(page, {
    edition: "office",
    initialGuards: [],
  });

  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Add check" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New check for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();

  const limitChip = dialog.getByRole("button", {
    name: "Start from example: Limit a number",
  });
  await expect(limitChip).toBeVisible();
  await expect(
    dialog.getByRole("button", {
      name: "Start from example: Require a field when…",
    }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", {
      name: "Start from example: Warn when a value is low",
    }),
  ).toBeVisible();

  await limitChip.click();
  await expect(dialog.getByText("Start from an example:")).toHaveCount(0);

  const firstCondition = dialog.getByRole("group", { name: "Condition 1" });
  await expect(firstCondition.getByLabel("Field")).toHaveValue(guardIds.salary);
  await expect(firstCondition.getByLabel("Operator")).toHaveValue(">");
  await expect(firstCondition.getByLabel("Value", { exact: true })).toHaveValue(
    "",
  );
  await expect(dialog.getByLabel("Message")).toHaveValue("Salary is too high");
  await expect(
    dialog.getByRole("radio", { name: "Refuse the save" }),
  ).toBeChecked();
  expect(api.state.guardCreates).toHaveLength(0);

  await dialog.getByLabel("Name").fill("Max salary");
  await firstCondition.getByLabel("Value", { exact: true }).fill("25000");
  await expect(
    dialog.getByText("Refuse the save when Salary is greater than 25000"),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Add check" }).click();
  await expect(dialog).toBeHidden();
  expect(api.state.guardCreates).toHaveLength(1);
});

test("AC-23 AC-SP12 390px phone creates a status path guard, disables kind change on edit, and disables taken status fields", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await installGuardsApi(page, {
    edition: "office",
    includeStatusPathFields: true,
    initialGuards: [],
  });

  await page.goto(paylistAutomationsUrl);

  await page.getByRole("button", { name: "Add check" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New check for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  await expectNoHorizontalScroll(page);

  await dialog.getByLabel("Name").fill("Approval path");
  await dialog.getByRole("radio", { name: "Allow status moves" }).click();
  await expect(dialog.getByText("What happens")).toHaveCount(0);
  await expect(dialog.getByLabel("Message")).toHaveCount(0);
  await expect(
    dialog.getByText(
      "Applies to everyone, including admins and department managers. Automations can make only moves open to anyone.",
    ),
  ).toBeVisible();

  await dialog.getByLabel("Status field").selectOption(guardIds.status);

  const move1 = dialog.getByRole("group", { name: "Move 1" });
  await move1.getByLabel("To").selectOption(guardIds.draftOpt);
  // Moves from (empty) allow groups, never User fields (SP-D6).
  await move1.getByRole("radio", { name: "Only" }).click();
  await expect(move1.getByRole("button", { name: "Leads" })).toBeVisible();
  await expect(
    move1.getByRole("button", { name: "the person in Approver", exact: true }),
  ).toHaveCount(0);
  await move1
    .getByRole("radio", { name: "Anyone who can edit records" })
    .click();

  await dialog.getByRole("button", { name: "Add move" }).click();
  const move2 = dialog.getByRole("group", { name: "Move 2" });
  await move2.getByLabel("From").selectOption(guardIds.draftOpt);
  await move2.getByLabel("To").selectOption(guardIds.submittedOpt);

  await dialog.getByRole("button", { name: "Add move" }).click();
  const move3 = dialog.getByRole("group", { name: "Move 3" });
  await move3.getByLabel("From").selectOption(guardIds.submittedOpt);
  await move3.getByLabel("To").selectOption(guardIds.approvedOpt);
  await move3.getByRole("radio", { name: "Only" }).click();
  await move3
    .getByRole("button", { name: "the person in Approver", exact: true })
    .click();
  await move3
    .getByRole("button", { name: "Never the person in Requested by" })
    .click();

  await expect(
    dialog.getByText(
      "Status: (empty) → Draft by anyone; Draft → Submitted by anyone; Submitted → Approved only by the person in Approver, never the person in Requested by",
    ),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  await dialog.getByRole("button", { name: "Add check" }).click();
  await expect(dialog).toBeHidden();
  expect(api.state.guardCreates).toHaveLength(1);
  expect(api.state.guardCreates[0]).toMatchObject({
    name: "Approval path",
    kind: "status_path",
    severity: "refuse",
    status_field_id: guardIds.status,
  });

  const list = page.getByRole("list", { name: "Paylist checks" });
  await expect(list.getByText("Approval path")).toBeVisible();
  await expect(
    list.getByText(
      "Status: (empty) → Draft by anyone; Draft → Submitted by anyone; Submitted → Approved only by the person in Approver, never the person in Requested by",
    ),
  ).toBeVisible();
  await expect(list.getByText('Shows: "Approval path"')).toHaveCount(0);

  // Edit mode keeps the Rule radio disabled (kind cannot change for status_path).
  await list.getByRole("button", { name: "Edit Approval path" }).click();
  const editDialog = page.getByRole("dialog", {
    name: "Edit Approval path for everyone on Paylist",
  });
  await expect(editDialog).toBeVisible();
  await expect(
    editDialog.getByRole("radio", { name: "Allow status moves" }),
  ).toBeDisabled();
  await expect(
    editDialog.getByRole("radio", { name: "Check a condition" }),
  ).toBeDisabled();
  await editDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(editDialog).toBeHidden();

  // Adding another status path marks Status as already having one.
  await page.getByRole("button", { name: "Add check" }).click();
  const secondDialog = page.getByRole("dialog", {
    name: "New check for everyone on Paylist",
  });
  await secondDialog.getByRole("radio", { name: "Allow status moves" }).click();
  await expect(
    secondDialog
      .getByLabel("Status field")
      .getByRole("option", { name: "Status (has a status path)" }),
  ).toBeDisabled();
});
