import {
  expect,
  expectNoHorizontalScroll,
  test,
  type Route,
} from "./helpers/test";
import {
  calculatedFieldIds,
  installCalculatedFieldsApi,
  type SeededCalculatedField,
} from "./helpers/openview-calculated-fields-api";
import { liveBinding, openAuthenticatedSandbox } from "./helpers/sandbox-api";
import { configuredSandboxDesign } from "../helpers/sandbox-fixtures";
import { pageOf } from "../helpers/pagination";

// S2 http journeys (docs/specs/automations-calculated-fields.md AC-5..AC-8,
// D4, D5, D9): links section, link editor, rollup/lookup insertion + D9 warning,
// record Calculated explanation block (readable vs D9 hidden titles), 390px
// phone panel, and Sandbox OpenView-added origin label.

const paylistAutomationsUrl = `/openview?section=views&module=${calculatedFieldIds.module}&view=${calculatedFieldIds.view}&tab=automations`;
const receivableListUrl = `/openview?section=views&module=${calculatedFieldIds.receivableModule}&view=${calculatedFieldIds.receivableView}`;

const remainingField: SeededCalculatedField = {
  id: calculatedFieldIds.remaining,
  moduleId: calculatedFieldIds.receivableModule,
  name: "Remaining",
  position: 2,
  kind: "rollup",
  expression: `{f:${calculatedFieldIds.budget}} - SUM({l:${calculatedFieldIds.paylistLink}:in:${calculatedFieldIds.salary}})`,
};

test("AC-5 a department manager adds a link on Paylist and handles 409 link refusal and in-use delete", async ({
  page,
}) => {
  const api = await installCalculatedFieldsApi(page, {
    includeReceivable: true,
    links: [
      {
        id: calculatedFieldIds.paylistLink,
        moduleId: calculatedFieldIds.module,
        name: "Parent receivable",
        targetModuleId: calculatedFieldIds.receivableModule,
        multipleTargets: false,
        multipleSources: true,
      },
    ],
    linkDeleteInUse: [
      {
        kind: "calculated_field",
        id: calculatedFieldIds.remaining,
        name: "Remaining",
      },
    ],
  });

  await page.goto(paylistAutomationsUrl);
  await expect(
    page
      .getByRole("navigation", { name: "Paylist page" })
      .getByRole("link", { name: /^Automations/ }),
  ).toContainText("1");
  await expect(page.getByText(/ · 1 connection$/)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Connections" }),
  ).toBeVisible();
  await expect(page.getByText("Parent receivable")).toBeVisible();
  await expect(
    page.getByText(
      "Each Paylist record picks one Receivable record. A Receivable record can have many Paylist records.",
    ),
  ).toBeVisible();

  await page.getByRole("button", { name: "Add connection" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New connection on Paylist",
  });
  await expect(dialog).toBeVisible();

  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Receivable");
  await expect(
    dialog.getByText(
      "Where it shows: a Receivable picker on every Paylist record",
    ),
  ).toBeVisible();
  await dialog
    .getByRole("combobox", { name: "Target module" })
    .selectOption(calculatedFieldIds.receivableModule);
  await expect(
    dialog.getByRole("radio", { name: "one Receivable record" }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("radio", { name: "many Paylist records" }),
  ).toBeChecked();
  await dialog
    .getByRole("button", { name: "Add connection", exact: true })
    .click();

  const addedDialog = page.getByRole("dialog", {
    name: "Connection added",
    exact: true,
  });
  await expect(addedDialog).toBeVisible();
  await addedDialog.getByRole("button", { name: "Done" }).click();
  await expect(addedDialog).toBeHidden();
  expect(api.state.linkCreates).toEqual([
    {
      moduleId: calculatedFieldIds.module,
      name: "Receivable",
      target_module_id: calculatedFieldIds.receivableModule,
      multiple_targets: false,
      multiple_sources: true,
    },
  ]);

  // Deleting an in-use link opens the dependents refusal dialog instead of closing it.
  await page.getByRole("button", { name: "Delete Parent receivable" }).click();
  const confirm = page.getByRole("alertdialog", {
    name: "Delete Parent receivable?",
  });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Delete connection" }).click();
  await expect(
    confirm.getByText("Parent receivable is used by:"),
  ).toBeVisible();
  await expect(
    confirm.getByRole("button", { name: "Edit Remaining" }),
  ).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
});

test("AC-5 link creation surfaces server 409 link_outside_department refusal inline", async ({
  page,
}) => {
  await installCalculatedFieldsApi(page, {
    includeReceivable: true,
    linkRefusal: {
      status: 409,
      detail: {
        code: "link_outside_department",
        message: "Department links must target a module in the same department",
      },
    },
  });

  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Add connection" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New connection on Paylist",
  });
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Sales");
  await dialog
    .getByRole("combobox", { name: "Target module" })
    .selectOption(calculatedFieldIds.receivableModule);
  await dialog
    .getByRole("button", { name: "Add connection", exact: true })
    .click();

  await expect(
    dialog
      .getByRole("alert")
      .getByText(
        "Department links must target a module in the same department",
      ),
  ).toBeVisible();
  await expect(dialog).toBeVisible();
});

test("AC-6 / D9 manager authors a rollup using Linked records chips and sees D9 warning", async ({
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
    d9Warnings: [
      {
        code: "readers_cannot_read_source",
        module_id: calculatedFieldIds.module,
        module_name: "Paylist",
      },
    ],
  });

  await page.goto(receivableListUrl);
  await expect(
    page.getByRole("row").filter({ hasText: "Q4 Ops" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Add calculation" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New calculation for everyone on Receivable",
  });
  await expect(dialog).toBeVisible();

  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Remaining");
  await dialog.getByRole("button", { name: "Write" }).click();
  const expression = dialog.getByRole("textbox", { name: "Expression" });
  const chips = dialog.getByRole("group", { name: "Insert a field" });
  const linked = dialog.getByRole("group", { name: "Linked records" });
  const funcs = dialog.getByRole("group", { name: "Insert a function" });

  await expect(funcs.getByRole("button", { name: "COUNT" })).toBeVisible();
  await chips.getByRole("button", { name: "{Budget}" }).click();
  await expression.press("End");
  await expression.pressSequentially(" - ");
  await linked.getByRole("button", { name: "SUM({Paylist → Salary})" }).click();

  await expect(dialog.getByText("Example: Q4 Ops → 955000")).toBeVisible();
  await expect(
    dialog
      .getByRole("status")
      .getByText(
        "Some readers of Receivable cannot see Paylist; they still see this value.",
      ),
  ).toBeVisible();

  await dialog.getByRole("button", { name: "Add calculation" }).click();
  await expect(dialog).toBeHidden();
  expect(api.state.creates).toEqual([
    { name: "Remaining", expression: "{Budget} - SUM({Paylist → Salary})" },
  ]);
});

test("AC-7 / D9 record Calculated block shows formula words and hides linked titles for restricted readers", async ({
  page,
}) => {
  // Reader who CAN read linked Paylist sees titles.
  await installCalculatedFieldsApi(page, {
    includeReceivable: true,
    calculated: [remainingField],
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
    recordCalculated: {
      [calculatedFieldIds.receivableRecord]: {
        record_id: calculatedFieldIds.receivableRecord,
        fields: [
          {
            field_id: calculatedFieldIds.remaining,
            name: "Remaining",
            kind: "rollup",
            result_type: "decimal",
            value: "955000",
            state: "ok",
            repair_reason: null,
            explanation: {
              operands: [
                {
                  field_id: calculatedFieldIds.budget,
                  label: "Budget",
                  value: 1000000,
                },
              ],
              links: [
                {
                  link_id: calculatedFieldIds.paylistLink,
                  link_name: "Receivable",
                  linked_module_id: calculatedFieldIds.module,
                  linked_module_name: "Paylist",
                  function: "SUM",
                  aggregate_value: "45000",
                  linked_count: 2,
                  can_read_linked_module: true,
                  linked_records: [
                    { id: calculatedFieldIds.record, title: "Lina Ford" },
                    {
                      id: calculatedFieldIds.paylistRecordTwo,
                      title: "Marco Diaz",
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    },
  });

  await page.goto(receivableListUrl);
  await page.getByRole("row").filter({ hasText: "Q4 Ops" }).click();
  const sheet = page.getByRole("dialog");
  await expect(
    sheet.getByRole("heading", { name: "Calculated" }),
  ).toBeVisible();
  await expect(sheet.getByText("2 linked Paylist")).toBeVisible();
  await expect(sheet.getByText("Lina Ford")).toBeVisible();
  await expect(sheet.getByText("Marco Diaz")).toBeVisible();
});

test("AC-7 / D9 restricted reader sees count without linked Paylist record titles", async ({
  page,
}) => {
  await installCalculatedFieldsApi(page, {
    viewer: "writer",
    includeReceivable: true,
    calculated: [remainingField],
    recordCalculated: {
      [calculatedFieldIds.receivableRecord]: {
        record_id: calculatedFieldIds.receivableRecord,
        fields: [
          {
            field_id: calculatedFieldIds.remaining,
            name: "Remaining",
            kind: "rollup",
            result_type: "decimal",
            value: "955000",
            state: "ok",
            repair_reason: null,
            explanation: {
              operands: [
                {
                  field_id: calculatedFieldIds.budget,
                  label: "Budget",
                  value: 1000000,
                },
              ],
              links: [
                {
                  link_id: calculatedFieldIds.paylistLink,
                  link_name: "Receivable",
                  linked_module_id: calculatedFieldIds.module,
                  linked_module_name: "Paylist",
                  function: "SUM",
                  aggregate_value: "45000",
                  linked_count: 2,
                  can_read_linked_module: false,
                  linked_records: [],
                },
              ],
            },
          },
        ],
      },
    },
  });

  await page.goto(receivableListUrl);
  await page.getByRole("row").filter({ hasText: "Q4 Ops" }).click();
  const sheet = page.getByRole("dialog");
  await expect(
    sheet.getByRole("heading", { name: "Calculated" }),
  ).toBeVisible();
  await expect(sheet.getByText("2 linked Paylist")).toBeVisible();
  await expect(sheet.getByText("Lina Ford")).toHaveCount(0);
});

test("AC-5 link editor opens full screen at 390px without horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installCalculatedFieldsApi(page, { includeReceivable: true });

  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Add connection" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New connection on Paylist",
  });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(390);
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(840);
  await expectNoHorizontalScroll(page);
});

test("AC-8 Sandbox module inspector lists OpenView-added fields and links read-only with department label", async ({
  page,
}) => {
  const dept = configuredSandboxDesign.departments[0];
  const mod = configuredSandboxDesign.modules.find(
    (m) => m.department === dept.id,
  )!;
  const liveDeptId = "00000000-0000-4000-8000-000000000d91";
  const liveModId = "00000000-0000-4000-8000-000000000d92";
  const liveOtherModId = "00000000-0000-4000-8000-000000000d93";
  const otherMod = configuredSandboxDesign.modules.find((m) => m.id !== mod.id);

  await openAuthenticatedSandbox(page, configuredSandboxDesign, {
    bindings: [
      liveBinding("department", dept.id, liveDeptId),
      liveBinding("module", mod.id, liveModId),
      ...(otherMod ? [liveBinding("module", otherMod.id, liveOtherModId)] : []),
    ],
  });

  await page.route("**/api/fields*", async (route: Route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      url.pathname === "/api/fields" &&
      url.searchParams.get("module_id") === liveModId
    ) {
      return route.fulfill({
        json: pageOf(
          [
            {
              id: calculatedFieldIds.remaining,
              module_id: liveModId,
              name: "Remaining",
              type: "calculated",
              required: false,
              position: 10,
              is_deleted: false,
              added_by_department_id: liveDeptId,
            },
            {
              id: calculatedFieldIds.paylistLink,
              module_id: liveModId,
              name: "Receivable link",
              type: "relationship",
              required: false,
              position: 11,
              is_deleted: false,
              added_by_department_id: liveDeptId,
              relationship_target_module_id: liveOtherModId,
              relationship_multiple_targets: false,
              relationship_multiple_sources: true,
            },
          ],
          { limit: 100 },
        ),
      });
    }
    return route.fallback();
  });

  await page
    .getByRole("region", { name: "Organization canvas" })
    .locator(`[data-sandbox-node="${mod.id}"] [data-sandbox-part="header"]`)
    .first()
    .click();
  await expect(page.getByText(`Added in OpenView by ${dept.name}`)).toHaveCount(
    2,
  );
  await expect(page.getByText("Remaining")).toBeVisible();
  await expect(page.getByText("Receivable link")).toBeVisible();
});

test("AC-N1 link editor header sentence updates live from missing target through multiplicity edits", async ({
  page,
}) => {
  await installCalculatedFieldsApi(page, { includeReceivable: true });
  await page.route("**/api/modules?*", async (route: Route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/modules") {
      return route.fulfill({
        json: pageOf(
          [
            {
              id: calculatedFieldIds.module,
              module_name: "Paylist",
              department_id: calculatedFieldIds.department,
              title_field_id: calculatedFieldIds.employee,
              is_deleted: false,
            },
            {
              id: calculatedFieldIds.receivableModule,
              module_name: "Receivable",
              department_id: calculatedFieldIds.department,
              title_field_id: calculatedFieldIds.receivableName,
              is_deleted: false,
            },
            {
              id: "00000000-0000-4000-8000-000000000c29",
              module_name: "Vendors",
              department_id: calculatedFieldIds.department,
              title_field_id: calculatedFieldIds.receivableName,
              is_deleted: false,
            },
          ],
          { limit: 100 },
        ),
      });
    }
    return route.fallback();
  });

  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Add connection" }).click();
  const dialog = page.getByRole("dialog", {
    name: "New connection on Paylist",
  });
  await expect(dialog).toBeVisible();

  await expect(
    dialog.getByText(
      "Each Paylist record picks one target module record. A target module record can have many Paylist records.",
    ),
  ).toBeVisible();
  await expect(
    dialog.getByText(
      "Where it shows: a link name picker on every Paylist record",
    ),
  ).toBeVisible();

  await dialog
    .getByRole("combobox", { name: "Target module" })
    .selectOption(calculatedFieldIds.receivableModule);
  await expect(
    dialog.getByText(
      "Each Paylist record picks one Receivable record. A Receivable record can have many Paylist records.",
    ),
  ).toBeVisible();

  await dialog
    .getByRole("radio", { name: "several Receivable records" })
    .click();
  await dialog.getByRole("radio", { name: "one Paylist record" }).click();
  await expect(
    dialog.getByText(
      "Each Paylist record picks several Receivable records. A Receivable record can have one Paylist record.",
    ),
  ).toBeVisible();
});

test("AC-N2 creating a link offers Add a total on target and opens the target Automations editor prefilled", async ({
  page,
}) => {
  const api = await installCalculatedFieldsApi(page, {
    includeReceivable: true,
  });

  await page.goto(paylistAutomationsUrl);
  await page.getByRole("button", { name: "Add connection" }).click();
  const linkDialog = page.getByRole("dialog", {
    name: "New connection on Paylist",
  });
  await linkDialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Receivable");
  await linkDialog
    .getByRole("combobox", { name: "Target module" })
    .selectOption(calculatedFieldIds.receivableModule);
  await linkDialog
    .getByRole("button", { name: "Add connection", exact: true })
    .click();

  const addedDialog = page.getByRole("dialog", {
    name: "Connection added",
    exact: true,
  });
  await expect(addedDialog).toBeVisible();
  await expect(
    addedDialog.getByText(
      "Each Paylist record picks one Receivable record. A Receivable record can have many Paylist records.",
    ),
  ).toBeVisible();

  await addedDialog
    .getByRole("button", { name: "Add a total on Receivable" })
    .click();
  await expect(addedDialog).toBeHidden();

  await expect(page).toHaveURL(
    new RegExp(
      `[?&]module=${calculatedFieldIds.receivableModule}(?:&|$).*tab=automations`,
    ),
  );

  const calcDialog = page.getByRole("dialog", {
    name: "New calculation for everyone on Receivable",
  });
  await expect(calcDialog).toBeVisible();
  await expect(
    calcDialog.getByRole("textbox", { name: "Name", exact: true }),
  ).toHaveValue("Total of Paylist");
  await expect(
    calcDialog.getByRole("radio", { name: "Calculate a value" }),
  ).toBeChecked();
  await expect(
    calcDialog.getByRole("combobox", { name: "First value type" }),
  ).toHaveValue("aggregate");
  await expect(
    calcDialog.getByRole("combobox", { name: "First linked calculation" }),
  ).toHaveValue("SUM");
  await expect(
    calcDialog.getByRole("combobox", { name: "First linked field" }),
  ).toHaveValue(calculatedFieldIds.salary);
  await expect(calcDialog.getByText("Example: Q4 Ops → 955000")).toBeVisible();

  await calcDialog.getByRole("button", { name: "Add calculation" }).click();
  await expect(calcDialog).toBeHidden();
  expect(api.state.creates).toEqual([
    {
      name: "Total of Paylist",
      expression: "SUM({Paylist → Salary})",
    },
  ]);
});
