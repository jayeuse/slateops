import { expect, test } from "@playwright/test";
import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../../../src/components/systems/openview/adapters/views-schemas";
import { CalculatedFieldDeleteContent } from "../../../src/components/systems/openview/components/calculated-field-delete-dialog";
import {
  CalculatedFieldEditorBody,
  localCalculatedSyntaxCheck,
} from "../../../src/components/systems/openview/components/calculated-field-editor";
import {
  CalculatedLinkAddedBody,
  CalculatedLinkEditorBody,
} from "../../../src/components/systems/openview/components/calculated-link-editor";
import { ModuleAutomations } from "../../../src/components/systems/openview/components/module-automations";
import { RecordCalculatedSection } from "../../../src/components/systems/openview/components/record-calculated-explanation";
import {
  OpenViewManagedFields,
  OpenViewManagedLinks,
} from "../../../src/components/systems/sandbox/components/designer-properties";
import { staticMarkup } from "../sandbox/static-markup";

const deptId = "00000000-0000-4000-8000-000000000d01";
const receivableId = "00000000-0000-4000-8000-000000000a01";
const paylistId = "00000000-0000-4000-8000-000000000a02";
const budgetId = "00000000-0000-4000-8000-000000000f01";
const salaryId = "00000000-0000-4000-8000-000000000f02";
const remainingId = "00000000-0000-4000-8000-000000000f03";
const nullCalcId = "00000000-0000-4000-8000-000000000f04";
const repairCalcId = "00000000-0000-4000-8000-000000000f05";
const linkId = "00000000-0000-4000-8000-000000000e01";
const recordId = "00000000-0000-4000-8000-000000000c01";
const paylistRec1 = "00000000-0000-4000-8000-000000000c11";
const paylistRec2 = "00000000-0000-4000-8000-000000000c12";

const budgetField: OpenViewDataSourceField = {
  id: budgetId,
  moduleId: receivableId,
  name: "Budget",
  type: "number",
  required: false,
  position: 0,
  config: {},
};

const remainingField: OpenViewDataSourceField = {
  id: remainingId,
  moduleId: receivableId,
  name: "Remaining",
  type: "calculated",
  required: false,
  position: 1,
  config: {
    expression: `{f:${budgetId}} - SUM({l:${linkId}:in:${salaryId}})`,
    kind: "rollup",
    result_type: "decimal",
    repair: null,
  },
};

const nullCalcField: OpenViewDataSourceField = {
  id: nullCalcId,
  moduleId: receivableId,
  name: "Average paylist",
  type: "calculated",
  required: false,
  position: 2,
  config: {
    expression: `MIN({l:${linkId}:in:${salaryId}})`,
    kind: "rollup",
    result_type: "decimal",
    repair: null,
  },
};

const repairCalcField: OpenViewDataSourceField = {
  id: repairCalcId,
  moduleId: receivableId,
  name: "Broken rollup",
  type: "calculated",
  required: false,
  position: 3,
  config: {
    expression: `SUM({l:${linkId}:in:${salaryId}})`,
    kind: "rollup",
    result_type: "decimal",
    repair: { reason: "link_closed", field_id: linkId },
  },
};

const receivableRecord: OpenViewRecord = {
  id: recordId,
  moduleId: receivableId,
  data: { [budgetId]: 1000000 },
  calculated: { [remainingId]: "955000", [nullCalcId]: null },
  displayValues: {},
  guardWarnings: [],
  createdAt: "2026-12-06T08:00:00Z",
  updatedAt: "2026-12-06T08:00:00Z",
  deletedAt: null,
  isDeleted: false,
  performedBy: null,
};

test("AC-U10-1 / AC-U10-3 editor body renders Linked records group, COUNT function, and D9 warning line", () => {
  const html = staticMarkup(CalculatedFieldEditorBody, {
    mode: "create",
    moduleName: "Receivable",
    titleText: "New calculated field for everyone on Receivable",
    descriptionText:
      "Everyone who can open a Receivable record sees this value.",
    name: "Remaining",
    onNameChange: () => {},
    nameError: null,
    expression: "{Budget} - SUM({Paylist → Salary})",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: [budgetField],
    linkedInsertables: [
      {
        id: `${linkId}:in`,
        label: "COUNT({Paylist})",
        snippet: "COUNT({Paylist})",
        kind: "count",
        replace: false,
      },
      {
        id: `${linkId}:in:${salaryId}`,
        label: "SUM({Paylist → Salary})",
        snippet: "SUM({Paylist → Salary})",
        kind: "rollup",
        replace: false,
      },
    ],
    fieldsLoading: false,
    fieldsError: false,
    onRetryFields: () => {},
    resultLine: "Example: Salary for Employees → 955000",
    warnings: [
      {
        code: "readers_cannot_read_source",
        moduleId: paylistId,
        moduleName: "Paylist",
      },
    ],
    expressionRefusal: null,
    expressionInvalid: false,
    formError: null,
    staleConflict: false,
    onReloadField: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });

  expect(html).toContain('role="group" aria-label="Linked records"');
  expect(html).toContain(">COUNT({Paylist})</button>");
  expect(html).toContain(">SUM({Paylist → Salary})</button>");
  expect(html).toContain(">COUNT</button>");
  expect(html).toContain('role="status"');
  expect(html).toContain(
    "Some readers of Receivable cannot see Paylist; they still see this value.",
  );

  expect(localCalculatedSyntaxCheck("COUNT({Paylist})", [budgetField]).ok).toBe(
    true,
  );
  expect(localCalculatedSyntaxCheck("COUNT()", [budgetField])).toMatchObject({
    ok: false,
    reason: "arguments",
  });
  expect(
    localCalculatedSyntaxCheck("LOG({Budget})", [budgetField]),
  ).toMatchObject({ ok: false, reason: "unknown_function" });
});

test("AC-U10-4 RecordCalculatedSection renders formula words, linked titles when readable, count-only when unreadable, — when null, and hides when empty", () => {
  const hiddenHtml = staticMarkup(RecordCalculatedSection, {
    rowPrefix: "r1",
    headingId: "h1",
    calculatedFields: [],
    hasStoredFields: true,
    record: receivableRecord,
    region: { locale: "en-US", timezone: "UTC" },
  });
  expect(hiddenHtml).toBe("");

  const readableHtml = staticMarkup(RecordCalculatedSection, {
    rowPrefix: "r1",
    headingId: "h1",
    calculatedFields: [remainingField, nullCalcField, repairCalcField],
    hasStoredFields: true,
    record: receivableRecord,
    region: { locale: "en-US", timezone: "UTC" },
    details: {
      recordId,
      fields: [
        {
          fieldId: remainingId,
          name: "Remaining",
          kind: "rollup",
          resultType: "decimal",
          value: "955000",
          state: "ok",
          repairReason: null,
          explanation: {
            operands: [{ fieldId: budgetId, label: "Budget", value: 1000000 }],
            links: [
              {
                linkId,
                linkName: "Receivable",
                linkedModuleId: paylistId,
                linkedModuleName: "Paylist",
                function: "SUM",
                aggregateValue: "45000",
                linkedCount: 2,
                canReadLinkedModule: true,
                linkedRecords: [
                  { id: paylistRec1, title: "Lina Ford" },
                  { id: paylistRec2, title: "Marco Diaz" },
                ],
              },
            ],
          },
        },
        {
          fieldId: nullCalcId,
          name: "Average paylist",
          kind: "rollup",
          resultType: "decimal",
          value: null,
          state: "ok",
          repairReason: null,
          explanation: {
            operands: [],
            links: [],
          },
        },
        {
          fieldId: repairCalcId,
          name: "Broken rollup",
          kind: "rollup",
          resultType: "decimal",
          value: null,
          state: "needs_repair",
          repairReason: "link_closed",
          explanation: { operands: [], links: [] },
        },
      ],
    },
  });

  expect(readableHtml).toContain(">Calculated</h3>");
  expect(readableHtml).toContain("955000");
  expect(readableHtml).toContain("Budget");
  expect(readableHtml).toContain("2 linked Paylist");
  expect(readableHtml).toContain(">Lina Ford</li>");
  expect(readableHtml).toContain(">Marco Diaz</li>");
  expect(readableHtml).toContain(">—<");
  expect(readableHtml).toContain(">Needs repair<");

  // Reader R cannot read Paylist: count shows, no titles render.
  const restrictedHtml = staticMarkup(RecordCalculatedSection, {
    rowPrefix: "r1",
    headingId: "h1",
    calculatedFields: [remainingField],
    hasStoredFields: true,
    record: receivableRecord,
    region: { locale: "en-US", timezone: "UTC" },
    details: {
      recordId,
      fields: [
        {
          fieldId: remainingId,
          name: "Remaining",
          kind: "rollup",
          resultType: "decimal",
          value: "955000",
          state: "ok",
          repairReason: null,
          explanation: {
            operands: [{ fieldId: budgetId, label: "Budget", value: 1000000 }],
            links: [
              {
                linkId,
                linkName: "Receivable",
                linkedModuleId: paylistId,
                linkedModuleName: "Paylist",
                function: "SUM",
                aggregateValue: "45000",
                linkedCount: 3,
                canReadLinkedModule: false,
                linkedRecords: [],
              },
            ],
          },
        },
      ],
    },
  });

  expect(restrictedHtml).toContain("3 linked Paylist");
  expect(restrictedHtml).not.toContain("Lina Ford");
  expect(restrictedHtml).not.toContain("<ul");
});

test("AC-U10-5 ModuleAutomations Links section, CalculatedLinkEditorBody, and link delete dialog render all states", () => {
  const automationsHtml = staticMarkup(ModuleAutomations, {
    moduleName: "Paylist",
    calculatedFields: [],
    allFields: [budgetField],
    linkContext: {
      moduleId: paylistId,
      links: [
        {
          id: linkId,
          moduleId: paylistId,
          name: "Receivable",
          targetModuleId: receivableId,
          multipleTargets: false,
          isDeleted: false,
        },
      ],
      fieldsByModule: {
        [receivableId]: [remainingField],
      },
      modules: [
        { id: paylistId, name: "Paylist", departmentId: deptId },
        { id: receivableId, name: "Receivable", departmentId: deptId },
      ],
    },
    loading: false,
    error: null,
    onRetry: () => {},
    onAdd: () => {},
    onEdit: () => {},
    onDelete: () => {},
    links: [
      {
        id: linkId,
        moduleId: paylistId,
        name: "Receivable",
        position: 0,
        isDeleted: false,
        targetModuleId: receivableId,
        multipleTargets: false,
        multipleSources: true,
        addedByDepartmentId: deptId,
      },
    ],
    moduleNamesById: new Map([[receivableId, "Receivable"]]),
    linksLoading: false,
    linksError: null,
    onRetryLinks: () => {},
    onAddLink: () => {},
    onDeleteLink: () => {},
  });

  expect(automationsHtml).toContain(">Links</h2>");
  expect(automationsHtml).toContain(
    "Connect two modules so one can total or show the other",
  );
  expect(automationsHtml).toContain('aria-label="Add link"');
  expect(automationsHtml).toContain(">Receivable<");
  expect(automationsHtml).toContain(
    "Each Paylist record picks one Receivable record. A Receivable record can have many Paylist records.",
  );
  expect(automationsHtml).toContain("Used by Remaining");
  expect(automationsHtml).toContain('aria-label="Delete Receivable"');

  const noDependentsHtml = staticMarkup(ModuleAutomations, {
    moduleName: "Paylist",
    calculatedFields: [],
    allFields: [budgetField],
    loading: false,
    error: null,
    onRetry: () => {},
    onAdd: () => {},
    onEdit: () => {},
    onDelete: () => {},
    links: [
      {
        id: linkId,
        moduleId: paylistId,
        name: "Receivable",
        position: 0,
        isDeleted: false,
        targetModuleId: receivableId,
        multipleTargets: true,
        multipleSources: false,
        addedByDepartmentId: deptId,
      },
    ],
    moduleNamesById: new Map([[receivableId, "Receivable"]]),
    linksLoading: false,
    linksError: null,
    onRetryLinks: () => {},
    onAddLink: () => {},
    onDeleteLink: () => {},
  });
  expect(noDependentsHtml).toContain(
    "Each Paylist record picks several Receivable records. A Receivable record can have one Paylist record.",
  );
  expect(noDependentsHtml).not.toContain("Used by");

  const linkEditorHtml = staticMarkup(CalculatedLinkEditorBody, {
    moduleName: "Paylist",
    departmentName: "Payroll",
    name: "Receivable",
    onNameChange: () => {},
    nameError: "A field named Receivable already exists",
    targetModuleId: receivableId,
    onTargetModuleChange: () => {},
    targetModules: [
      { id: receivableId, departmentId: deptId, name: "Receivable" },
    ],
    modulesLoading: false,
    modulesError: false,
    onRetryModules: () => {},
    multipleTargets: false,
    onMultipleTargetsChange: () => {},
    multipleSources: true,
    onMultipleSourcesChange: () => {},
    formError: "Department links must target a module in the same department",
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });

  expect(linkEditorHtml).toContain("New link on Paylist");
  expect(linkEditorHtml).not.toContain(
    "Connects Paylist to another module in Payroll.",
  );
  expect(linkEditorHtml.replace(/<[^>]+>/g, "")).toContain(
    "Each Paylist record picks one Receivable record. A Receivable record can have many Paylist records.",
  );
  expect(linkEditorHtml).toContain("A field named Receivable already exists");
  expect(linkEditorHtml).toContain(
    "Department links must target a module in the same department",
  );
  expect(linkEditorHtml).toContain(">Add link</span>");
  expect(linkEditorHtml).toContain("Each Paylist record picks");
  expect(linkEditorHtml).toContain("one Receivable record");
  expect(linkEditorHtml).toContain("several Receivable records");
  expect(linkEditorHtml).toContain("A Receivable record can have");
  expect(linkEditorHtml).toContain("one Paylist record");
  expect(linkEditorHtml).toContain("many Paylist records");
  expect(linkEditorHtml).not.toContain(
    'aria-label="Each Paylist record picks"',
  );
  expect(linkEditorHtml).not.toContain(
    'aria-label="A Receivable record can have"',
  );
  expect(linkEditorHtml.replace(/<[^>]+>/g, "")).toContain(
    "Where it shows: a Receivable picker on every Paylist record",
  );
  expect(linkEditorHtml).not.toContain("Targets per Paylist");
  expect(linkEditorHtml).not.toContain("Paylist records per target");

  const missingTargetLinkHtml = staticMarkup(CalculatedLinkEditorBody, {
    moduleName: "Paylist",
    departmentName: "Payroll",
    name: "",
    onNameChange: () => {},
    nameError: null,
    targetModuleId: "",
    onTargetModuleChange: () => {},
    targetModules: [
      { id: receivableId, departmentId: deptId, name: "Receivable" },
    ],
    modulesLoading: false,
    modulesError: false,
    onRetryModules: () => {},
    multipleTargets: false,
    onMultipleTargetsChange: () => {},
    multipleSources: true,
    onMultipleSourcesChange: () => {},
    formError: null,
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
  });
  expect(missingTargetLinkHtml).toContain("decoration-dashed");
  expect(missingTargetLinkHtml.replace(/<[^>]+>/g, "")).toContain(
    "Each Paylist record picks one target module record. A target module record can have many Paylist records.",
  );

  const linkAddedHtml = staticMarkup(CalculatedLinkAddedBody, {
    sourceModuleName: "Paylist",
    targetModuleName: "Receivable",
    linkName: "Receivable",
    multipleTargets: false,
    multipleSources: true,
    canAddTotal: true,
    onAddTotal: () => {},
    onDone: () => {},
    titleAsPlainHeading: true,
  });
  expect(linkAddedHtml).toContain("Link added");
  expect(linkAddedHtml.replace(/<[^>]+>/g, "")).toContain(
    "Each Paylist record picks one Receivable record. A Receivable record can have many Paylist records.",
  );
  expect(linkAddedHtml).toContain(">Add a total on Receivable</button>");
  expect(linkAddedHtml).toContain(">Done</button>");

  const linkAddedNoAccessHtml = staticMarkup(CalculatedLinkAddedBody, {
    sourceModuleName: "Paylist",
    targetModuleName: "Receivable",
    linkName: "Receivable",
    multipleTargets: false,
    multipleSources: true,
    canAddTotal: false,
    onAddTotal: () => {},
    onDone: () => {},
    titleAsPlainHeading: true,
  });
  expect(linkAddedNoAccessHtml).toContain("Link added");
  expect(linkAddedNoAccessHtml).not.toContain("Add a total on Receivable");
  expect(linkAddedNoAccessHtml).toContain(">Done</button>");

  const linkDeleteInUseHtml = staticMarkup(CalculatedFieldDeleteContent, {
    kind: "link",
    fieldName: "Receivable",
    moduleName: "Paylist",
    dependents: [
      { kind: "calculated_field", id: remainingId, name: "Remaining" },
    ],
    error: null,
    deleting: false,
    onCancel: () => {},
    onConfirm: () => {},
    onEditDependent: () => {},
    titleAsPlainHeading: true,
  });
  expect(linkDeleteInUseHtml).toContain("Delete Receivable?");
  expect(linkDeleteInUseHtml).toContain("Receivable is used by:");
  expect(linkDeleteInUseHtml).toContain(">Edit Remaining</button>");
});

test("AC-U10-6 Sandbox OpenViewManagedFields and OpenViewManagedLinks show read-only OpenView origin label", () => {
  const fieldsHtml = staticMarkup(OpenViewManagedFields, {
    fields: [
      {
        id: remainingId,
        name: "Remaining",
        departmentName: "Payroll",
      },
    ],
  });
  expect(fieldsHtml).toContain("Remaining");
  expect(fieldsHtml).toContain("Added in OpenView by Payroll");
  expect(fieldsHtml).not.toContain("<button");
  expect(fieldsHtml).not.toContain("<input");

  const linksHtml = staticMarkup(OpenViewManagedLinks, {
    links: [
      {
        id: linkId,
        name: "Receivable",
        targetModuleName: "Receivable",
        cardinalityLabel: "Many to one",
        departmentName: "Payroll",
      },
    ],
  });
  expect(linksHtml).toContain("Receivable");
  expect(linksHtml).toContain("Added in OpenView by Payroll");
  expect(linksHtml).not.toContain("<button");
  expect(linksHtml).not.toContain("<input");
});
