import {
  expect,
  expectNoHorizontalScroll,
  test,
  type Page,
} from "./helpers/test";
import {
  calculatedFieldIds,
  installCalculatedFieldsApi,
  type SeededCalculatedField,
} from "./helpers/openview-calculated-fields-api";

// docs/specs/automations-calculated-fields-ui.md section 6 (AC-3, AC-4,
// AC-24, AC-26, delete with dependents, refusal marking): the manager's
// calculated-field screens on Paylist. The editor's pure mapping and the
// department predicate are owned by the isolated specs; this one proves the
// journeys, one example per refusal class.

const listUrl = `/openview?section=views&module=${calculatedFieldIds.module}&view=${calculatedFieldIds.view}`;
const automationsUrl = `${listUrl}&tab=automations`;

/** Take-home pay as the server stores it: Salary less Tax. */
const takeHome: SeededCalculatedField = {
  id: calculatedFieldIds.takeHome,
  name: "Take-home pay",
  position: 3,
};

const recordRow = (page: Page) =>
  page.getByRole("row").filter({ hasText: "Lina Ford" });

/** The column index of a header name, so a moved column keeps its cell. */
async function columnOf(page: Page, name: string): Promise<number> {
  const headers = await page.getByRole("columnheader").allInnerTexts();
  const index = headers.findIndex((text) => text.includes(name));
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

async function expectNoCalculatedControls(page: Page): Promise<void> {
  const views = page.getByRole("navigation", { name: "Paylist page" });
  await expect(views.getByRole("link", { name: /^Automations/ })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Add calculated field" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Take-home pay options" }),
  ).toHaveCount(0);
}

test("AC-3 a department manager adds a calculated field from the Paylist table header", async ({
  page,
}) => {
  const api = await installCalculatedFieldsApi(page);
  await page.goto(listUrl);
  await expect(recordRow(page)).toBeVisible();

  await page.getByRole("button", { name: "Add calculated field" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New calculated field for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Take-home pay");
  await dialog.getByRole("button", { name: "Write" }).click();

  const expression = dialog.getByRole("textbox", { name: "Expression" });
  const chips = dialog.getByRole("group", { name: "Insert a field" });
  // Text fields are not operands; only Salary and Tax are offered.
  await expect(chips.getByRole("button")).toHaveText(["{Salary}", "{Tax}"]);
  await chips.getByRole("button", { name: "{Salary}" }).click();
  await expression.press("End");
  await expression.pressSequentially(" - ");
  await chips.getByRole("button", { name: "{Tax}" }).click();

  // The live check previews the module's first record by name.
  await expect(dialog.getByText("Example: Lina Ford → 17750")).toBeVisible();
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog).toBeHidden();

  await expect(
    page.getByRole("columnheader", { name: /Take-home pay/ }),
  ).toBeVisible();
  const column = await columnOf(page, "Take-home pay");
  await expect(recordRow(page).getByRole("cell").nth(column)).toHaveText(
    "17750",
  );
  // A calculated cell is read-only: no in-place control names it.
  await expect(
    page.getByRole("button", { name: "Edit Take-home pay" }),
  ).toHaveCount(0);
  expect(api.state.creates).toEqual([
    { name: "Take-home pay", expression: "{Salary} - {Tax}" },
  ]);
});

test("AC-4 a department writer gets no calculated-field controls and the Automations address falls back to Records", async ({
  page,
}) => {
  await installCalculatedFieldsApi(page, {
    viewer: "writer",
    calculated: [takeHome],
  });
  await page.goto(listUrl);
  await expect(recordRow(page)).toBeVisible();
  // The column itself still shows, read-only and without a menu button.
  await expect(
    page.getByRole("columnheader", { name: /Take-home pay/ }),
  ).toBeVisible();
  await expectNoCalculatedControls(page);

  await page.goto(automationsUrl);
  await expect(recordRow(page)).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]tab=automations(&|$)/);
  await expectNoCalculatedControls(page);
  await expect(
    page.getByRole("heading", { name: "Calculated fields" }),
  ).toHaveCount(0);
});

test("AC-4 module-level manage alone gets no calculated-field controls and the Automations address falls back to Records", async ({
  page,
}) => {
  await installCalculatedFieldsApi(page, {
    viewer: "moduleManager",
    calculated: [takeHome],
  });
  await page.goto(listUrl);
  await expect(recordRow(page)).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: /Take-home pay/ }),
  ).toBeVisible();
  await expectNoCalculatedControls(page);

  await page.goto(automationsUrl);
  await expect(recordRow(page)).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]tab=automations(&|$)/);
  await expectNoCalculatedControls(page);
  await expect(
    page.getByRole("heading", { name: "Calculated fields" }),
  ).toHaveCount(0);
});

test("AC-24 at 390 the Automations tab opens the full-screen editor panel across the phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installCalculatedFieldsApi(page);
  await page.goto(listUrl);

  // Below 768px Records is the two-line list, not a table.
  await expect(page.getByRole("list", { name: "Records" })).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  const views = page.getByRole("navigation", { name: "Paylist page" });
  await views.getByRole("link", { name: /^Automations/ }).click();
  await expect(page).toHaveURL(/[?&]tab=automations(&|$)/);
  await expect(
    page.getByRole("heading", { name: "Calculated fields" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      / · (nothing set up yet|\d+ calculated fields?(?: · \d+ links?)?(?: · \d+ guards?)?|\d+ links?(?: · \d+ guards?)?|\d+ guards?)$/,
    ),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "Add calculated field" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New calculated field for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(390);
  expect(Math.round(box?.height ?? 0)).toBe(844);
  expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(844);
});

test("AC-26 a field in repair shows Needs repair and blank cells, and Edit opens the editor at Expression", async ({
  page,
}) => {
  await installCalculatedFieldsApi(page, {
    calculated: [
      {
        ...takeHome,
        expression: `{f:${calculatedFieldIds.salary}} - {f:00000000-0000-4000-8000-000000000c99}`,
        repair: { reason: "field_closed", field_id: calculatedFieldIds.tax },
      },
    ],
  });
  await page.goto(listUrl);
  await expect(recordRow(page)).toBeVisible();

  const header = page.getByRole("columnheader", { name: /Take-home pay/ });
  await expect(header.getByText("Needs repair")).toBeVisible();
  const column = await columnOf(page, "Take-home pay");
  await expect(recordRow(page).getByRole("cell").nth(column)).toHaveText("—");

  await page.goto(automationsUrl);
  const list = page.getByRole("list", { name: "Paylist calculated fields" });
  const item = list.getByRole("listitem").filter({ hasText: "Take-home pay" });
  await expect(item.getByText("Needs repair")).toBeVisible();

  await item.getByRole("button", { name: "Edit Take-home pay" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Edit Take-home pay for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "Expression" }),
  ).toBeFocused();
});

test("delete-dependents a field in use lists its reader and offers Edit Net pay", async ({
  page,
}) => {
  const api = await installCalculatedFieldsApi(page, {
    calculated: [takeHome],
    dependentForDelete: { id: calculatedFieldIds.netPay, name: "Net pay" },
  });
  await page.goto(automationsUrl);

  const list = page.getByRole("list", { name: "Paylist calculated fields" });
  const item = list.getByRole("listitem").filter({ hasText: "Take-home pay" });
  await item.getByRole("button", { name: "Delete Take-home pay" }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Delete Take-home pay?",
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "Take-home pay leaves every view and record on Paylist for everyone.",
  );

  await dialog.getByRole("button", { name: "Delete field" }).click();
  await expect(dialog.getByText("Take-home pay is used by:")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Edit Net pay" }),
  ).toBeVisible();
  // The refusal keeps the dialog open and takes the delete button away.
  await expect(
    dialog.getByRole("button", { name: "Delete field" }),
  ).toHaveCount(0);
  expect(api.state.deletes).toEqual([calculatedFieldIds.takeHome]);
});

test("refusal-marking a not_numeric 422 marks the typed field and shows the alert", async ({
  page,
}) => {
  await installCalculatedFieldsApi(page);
  await page.goto(listUrl);
  await expect(recordRow(page)).toBeVisible();

  await page.getByRole("button", { name: "Add calculated field" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New calculated field for everyone on Paylist",
  });
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Bad total");
  await dialog.getByRole("button", { name: "Write" }).click();
  const expression = dialog.getByRole("textbox", { name: "Expression" });
  await expression.fill("{Employee} - {Tax}");
  await dialog.getByRole("button", { name: "Add field" }).click();

  // The server names the text field; the editor marks the typed token.
  await expect(dialog.getByRole("alert")).toHaveText(
    "{Employee} is not a number",
  );
  await expect(dialog.locator("mark")).toHaveText(["{Employee}"]);
  await expect(expression).toHaveAttribute("aria-invalid", "true");
  // The typed text stays after the refusal.
  await expect(expression).toHaveValue("{Employee} - {Tax}");
  await expect(dialog).toBeVisible();
});

test("AC-B1 / AC-B2 / AC-B3 / AC-B5 manager builds a formula from pickers, switches views losslessly, refuses mixed precedence in Write, and fits 390px", async ({
  page,
}) => {
  const api = await installCalculatedFieldsApi(page);
  await page.goto(listUrl);
  await expect(recordRow(page)).toBeVisible();

  await page.getByRole("button", { name: "Add calculated field" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New calculated field for everyone on Paylist",
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Build" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Take-home pay");
  await dialog
    .getByRole("combobox", { name: "First field" })
    .selectOption(calculatedFieldIds.salary);
  await dialog.getByRole("button", { name: "Add step" }).click();
  await dialog
    .getByRole("combobox", { name: "Step 1 operator" })
    .selectOption("-");
  await dialog
    .getByRole("combobox", { name: "Step 1 field" })
    .selectOption(calculatedFieldIds.tax);

  await expect(
    dialog.getByText("Take-home pay = Salary minus Tax"),
  ).toBeVisible();
  await expect(dialog.getByText("Example: Lina Ford → 17750")).toBeVisible();

  // Build -> Write -> Build preserves rows and prints explicit parentheses.
  await dialog.getByRole("button", { name: "Write" }).click();
  const expression = dialog.getByRole("textbox", { name: "Expression" });
  await expect(expression).toHaveValue("({Salary} - {Tax})");
  await dialog.getByRole("button", { name: "Build" }).click();
  await expect(
    dialog.getByRole("combobox", { name: "First field" }),
  ).toHaveValue(calculatedFieldIds.salary);
  await expect(
    dialog.getByRole("combobox", { name: "Step 1 field" }),
  ).toHaveValue(calculatedFieldIds.tax);

  // Mixed precedence typed in Write disables Build and keeps text untouched.
  await dialog.getByRole("button", { name: "Write" }).click();
  await expression.fill("{Salary} + {Tax} * 2");
  await expect(
    dialog.getByText(
      "Build can't show this formula: It mixes operators in a way the builder cannot show.",
    ),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Build" })).toBeDisabled();
  await expect(expression).toHaveValue("{Salary} + {Tax} * 2");

  // Restoring a buildable formula re-enables Build and saves from Build.
  await expression.fill("({Salary} - {Tax})");
  await expect(dialog.getByRole("button", { name: "Build" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Build" }).click();
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog).toBeHidden();

  expect(api.state.creates).toEqual([
    { name: "Take-home pay", expression: "({Salary} - {Tax})" },
  ]);

  // AC-B5: at 390px, the builder fits inside the bottom panel with >=44px controls.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(automationsUrl);
  await page.getByRole("button", { name: "Add calculated field" }).click();
  await expect(dialog).toBeVisible();
  const firstField = dialog.getByRole("combobox", { name: "First field" });
  const addStep = dialog.getByRole("button", { name: "Add step" });
  await addStep.click();
  const stepOp = dialog.getByRole("combobox", { name: "Step 1 operator" });
  const stepField = dialog.getByRole("combobox", { name: "Step 1 field" });

  for (const control of [firstField, addStep, stepOp, stepField]) {
    const box = await control.boundingBox();
    expect(Math.round(box?.height ?? 0)).toBeGreaterThanOrEqual(44);
  }
  await expectNoHorizontalScroll(page);
  const dialogFits = await dialog.evaluate(
    (node) => node.scrollWidth <= node.clientWidth,
  );
  expect(dialogFits).toBe(true);
});

test("AC-N3 Start from an example chips prefill the calculated builder, hide after selection, and never overwrite", async ({
  page,
}) => {
  const api = await installCalculatedFieldsApi(page, {
    includeReceivable: true,
    links: [
      {
        id: calculatedFieldIds.paylistLink,
        moduleId: calculatedFieldIds.module,
        name: "Receivable",
        targetModuleId: calculatedFieldIds.receivableModule,
        multipleTargets: false,
        multipleSources: true,
      },
    ],
  });

  await page.goto(
    `/openview?section=views&module=${calculatedFieldIds.receivableModule}&view=${calculatedFieldIds.receivableView}&tab=automations`,
  );
  await page.getByRole("button", { name: "Add calculated field" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New calculated field for everyone on Receivable",
  });
  await expect(dialog).toBeVisible();

  const exampleButton = dialog.getByRole("button", {
    name: "Start from example: Remaining after linked totals",
  });
  await expect(exampleButton).toBeVisible();
  await exampleButton.click();

  await expect(dialog.getByText("Start from an example:")).toHaveCount(0);
  await expect(
    dialog.getByRole("combobox", { name: "First field" }),
  ).toHaveValue(calculatedFieldIds.budget);
  await expect(
    dialog.getByRole("combobox", { name: "Step 1 operator" }),
  ).toHaveValue("-");
  await expect(
    dialog.getByRole("combobox", { name: "Step 1 value type" }),
  ).toHaveValue("aggregate");
  await expect(
    dialog.getByRole("combobox", { name: "Step 1 linked field" }),
  ).toHaveValue(calculatedFieldIds.salary);
  await expect(dialog.getByText("Example: Q4 Ops → 955000")).toBeVisible();
  expect(api.state.creates).toEqual([]);

  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Remaining");
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog).toBeHidden();
  expect(api.state.creates).toEqual([
    {
      name: "Remaining",
      expression: "({Budget} - SUM({Paylist → Salary}))",
    },
  ]);
});
