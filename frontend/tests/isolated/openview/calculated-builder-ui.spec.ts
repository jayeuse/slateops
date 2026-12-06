import { expect, test } from "@playwright/test";
import { createElement } from "react";
import type { DepartmentLinkField } from "../../../src/components/systems/openview/adapters/calculated-links-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import { CalculatedBuilder } from "../../../src/components/systems/openview/components/calculated-builder";
import { CalculatedFieldEditorBody } from "../../../src/components/systems/openview/components/calculated-field-editor";
import {
  buildBuilderCatalog,
  createEmptyBuilderDraft,
  type BuilderDraft,
} from "../../../src/components/systems/openview/domain/calculated-builder";
import { staticMarkup } from "../sandbox/static-markup";

const deptId = "00000000-0000-4000-8000-000000000d01";
const receivableId = "00000000-0000-4000-8000-000000000a01";
const paylistId = "00000000-0000-4000-8000-000000000a02";
const tagId = "00000000-0000-4000-8000-000000000a03";
const budgetId = "00000000-0000-4000-8000-000000000f01";
const salaryId = "00000000-0000-4000-8000-000000000f02";
const taxId = "00000000-0000-4000-8000-000000000f03";
const projectNameId = "00000000-0000-4000-8000-000000000f04";
const tagScoreId = "00000000-0000-4000-8000-000000000f05";
const paylistToReceivableLinkId = "00000000-0000-4000-8000-000000000e01";
const paylistToTagsMultiLinkId = "00000000-0000-4000-8000-000000000e02";

const paylistFields: OpenViewDataSourceField[] = [
  {
    id: salaryId,
    moduleId: paylistId,
    name: "Salary",
    type: "number",
    required: false,
    position: 0,
    config: {},
  },
  {
    id: taxId,
    moduleId: paylistId,
    name: "Tax",
    type: "decimal",
    required: false,
    position: 1,
    config: {},
  },
];

const fieldsByModule: Record<string, OpenViewDataSourceField[]> = {
  [paylistId]: paylistFields,
  [receivableId]: [
    {
      id: projectNameId,
      moduleId: receivableId,
      name: "Project",
      type: "text",
      required: false,
      position: 0,
      config: {},
    },
    {
      id: budgetId,
      moduleId: receivableId,
      name: "Budget",
      type: "number",
      required: false,
      position: 1,
      config: {},
    },
  ],
  [tagId]: [
    {
      id: tagScoreId,
      moduleId: tagId,
      name: "Score",
      type: "number",
      required: false,
      position: 0,
      config: {},
    },
  ],
};

const modules = [
  { id: paylistId, name: "Paylist", departmentId: deptId },
  { id: receivableId, name: "Receivable", departmentId: deptId },
  { id: tagId, name: "Tag", departmentId: deptId },
];

const links: DepartmentLinkField[] = [
  {
    id: paylistToReceivableLinkId,
    moduleId: paylistId,
    name: "Receivable",
    position: 0,
    isDeleted: false,
    targetModuleId: receivableId,
    multipleTargets: false,
    multipleSources: true,
    addedByDepartmentId: deptId,
  },
  {
    id: paylistToTagsMultiLinkId,
    moduleId: paylistId,
    name: "Tags",
    position: 1,
    isDeleted: false,
    targetModuleId: tagId,
    multipleTargets: true,
    multipleSources: true,
    addedByDepartmentId: deptId,
  },
];

test("AC-B1 / AC-B5 CalculatedBuilder renders two-row step layout, Add/Remove step, result type, and 44px touch targets without duplicate sentence or radio aria-label", () => {
  const catalog = buildBuilderCatalog({
    moduleId: paylistId,
    departmentId: deptId,
    fields: paylistFields,
    links,
    modules,
    fieldsByModule,
  });

  const draft: BuilderDraft = {
    kind: "chain",
    first: { kind: "field", fieldId: salaryId },
    steps: [
      {
        key: "step-1",
        operator: "-",
        operand: { kind: "field", fieldId: taxId },
      },
    ],
  };

  const html = staticMarkup(CalculatedBuilder, {
    moduleName: "Paylist",
    draft,
    onChange: () => {},
    catalog,
    fieldsLoading: false,
    fieldsError: false,
    resultType: "decimal",
    result: createElement("span", null, "Example: Lina Ford → 17750"),
    refusal: null,
  });

  expect(html).toContain("Calculate a value");
  expect(html).toContain("Show a value from a linked record");
  expect(html).not.toContain('aria-label="Formula type"');
  expect(html).toContain('aria-label="Step 1"');
  expect(html).toContain('aria-label="Remove step 1"');
  expect(html).toContain("grid-cols-[minmax(0,1fr)_auto] items-end");
  expect(html).toContain("grid-cols-[7rem_minmax(0,1fr)]");
  expect(html).toContain(">Add step</button>");
  expect(html).toContain("Result type:");
  expect(html).toContain("Number");
  expect(html).toContain("Example: Lina Ford → 17750");
  // Touch floor >= 44px below xl
  expect(html).toContain("min-h-11");
});

test("AC-B4 CalculatedBuilder lookup choice offers only single-valued outgoing links", () => {
  const catalog = buildBuilderCatalog({
    moduleId: paylistId,
    departmentId: deptId,
    fields: paylistFields,
    links,
    modules,
    fieldsByModule,
  });

  const html = staticMarkup(CalculatedBuilder, {
    moduleName: "Paylist",
    draft: {
      kind: "lookup",
      linkId: paylistToReceivableLinkId,
      fieldId: budgetId,
    },
    onChange: () => {},
    catalog,
    fieldsLoading: false,
    fieldsError: false,
    resultType: "number",
    result: null,
    refusal: null,
  });

  expect(html).toContain('aria-label="Linked record"');
  expect(html).toContain(">Receivable</option>");
  expect(html).not.toContain(">Tags</option>");
  expect(html).toContain('aria-label="Linked field"');
  expect(html).toContain(">Budget</option>");
});

test("AC-B3 CalculatedFieldEditorBody renders live sentence in Build header, Checking… while pending switch, and short Build can't show message in Write mode", () => {
  const catalog = buildBuilderCatalog({
    moduleId: paylistId,
    departmentId: deptId,
    fields: paylistFields,
    links,
    modules,
    fieldsByModule,
  });

  const buildHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "create",
    moduleName: "Paylist",
    titleText: "New calculated field for everyone on Paylist",
    descriptionText: "Everyone who can open a Paylist record sees this value.",
    name: "Take-home pay",
    onNameChange: () => {},
    nameError: null,
    expression: "({Salary} - {Tax})",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: paylistFields,
    fieldsLoading: false,
    fieldsError: false,
    resultLine: null,
    warnings: [],
    expressionRefusal: null,
    expressionInvalid: false,
    formError: null,
    staleConflict: false,
    onReloadField: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
    editorView: "build",
    onEditorViewChange: () => {},
    builderDraft: {
      kind: "chain",
      first: { kind: "field", fieldId: salaryId },
      steps: [
        {
          key: "step-1",
          operator: "-",
          operand: { kind: "field", fieldId: taxId },
        },
      ],
    },
    onBuilderDraftChange: () => {},
    builderCatalog: catalog,
  });
  const headerPart = buildHtml.slice(0, buildHtml.indexOf("<form"));
  const bodyPart = buildHtml.slice(buildHtml.indexOf("<form"));
  expect(headerPart.replace(/<[^>]+>/g, "")).toContain(
    "Take-home pay = Salary minus Tax",
  );
  expect(bodyPart.replace(/<[^>]+>/g, "")).not.toContain(
    "Take-home pay = Salary minus Tax",
  );

  const writeDisabledHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "create",
    moduleName: "Paylist",
    titleText: "New calculated field for everyone on Paylist",
    descriptionText: "Everyone who can open a Paylist record sees this value.",
    name: "Mixed",
    onNameChange: () => {},
    nameError: null,
    expression: "{Salary} + {Tax} * 2",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: paylistFields,
    fieldsLoading: false,
    fieldsError: false,
    resultLine: null,
    warnings: [],
    expressionRefusal: null,
    expressionInvalid: false,
    formError: null,
    staleConflict: false,
    onReloadField: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
    editorView: "write",
    onEditorViewChange: () => {},
    buildUnavailableReason:
      "Build can't show this formula: It mixes operators in a way the builder cannot show.",
    builderDraft: createEmptyBuilderDraft(),
    onBuilderDraftChange: () => {},
    builderCatalog: catalog,
  });

  expect(writeDisabledHtml).toContain('aria-label="Formula mode"');
  expect(writeDisabledHtml).toContain("Build");
  expect(writeDisabledHtml).toContain("Write");
  expect(writeDisabledHtml).toContain(
    "Build can&#x27;t show this formula: It mixes operators in a way the builder cannot show.",
  );
  expect(writeDisabledHtml).toContain("{Salary} + {Tax} * 2");

  const checkingHtml = staticMarkup(CalculatedFieldEditorBody, {
    mode: "create",
    moduleName: "Paylist",
    titleText: "New calculated field for everyone on Paylist",
    descriptionText: "Everyone who can open a Paylist record sees this value.",
    name: "Pending",
    onNameChange: () => {},
    nameError: null,
    expression: "{Salary} + {Tax}",
    onExpressionChange: () => {},
    onExpressionKeyDown: () => {},
    markedNames: [],
    operandFields: paylistFields,
    fieldsLoading: false,
    fieldsError: false,
    resultLine: null,
    warnings: [],
    expressionRefusal: null,
    expressionInvalid: false,
    formError: null,
    staleConflict: false,
    onReloadField: () => {},
    saving: false,
    onCancel: () => {},
    onSubmit: () => {},
    titleAsPlainHeading: true,
    editorView: "write",
    onEditorViewChange: () => {},
    buildChecking: true,
    builderDraft: createEmptyBuilderDraft(),
    onBuilderDraftChange: () => {},
    builderCatalog: catalog,
  });
  expect(checkingHtml).toContain("Checking…");
});

test("AC-N3 CalculatedBuilder renders Start from an example chips only when empty in create mode, with accessible names and 44px targets", () => {
  const receivableCatalog = buildBuilderCatalog({
    moduleId: receivableId,
    departmentId: deptId,
    fields: fieldsByModule[receivableId]!,
    links: [
      {
        id: paylistToReceivableLinkId,
        moduleId: paylistId,
        name: "Receivable",
        isDeleted: false,
        targetModuleId: receivableId,
        multipleTargets: false,
      },
    ],
    modules,
    fieldsByModule,
  });

  const emptyCreateHtml = staticMarkup(CalculatedBuilder, {
    moduleName: "Receivable",
    draft: createEmptyBuilderDraft(),
    onChange: () => {},
    catalog: receivableCatalog,
    fieldsLoading: false,
    fieldsError: false,
    resultType: null,
    result: null,
    refusal: null,
    showExamples: true,
    onApplyExample: () => {},
  });
  expect(emptyCreateHtml).toContain("Start from an example:");
  expect(emptyCreateHtml).toContain(
    'aria-label="Start from example: A minus B"',
  );
  expect(emptyCreateHtml).toContain(
    'aria-label="Start from example: Remaining after linked totals"',
  );
  expect(emptyCreateHtml).toContain(
    'aria-label="Start from example: Total of linked records"',
  );
  expect(emptyCreateHtml).not.toContain(
    "Start from example: Show a field from a linked record",
  );
  expect(emptyCreateHtml).toContain("min-h-11");

  const hiddenExamplesHtml = staticMarkup(CalculatedBuilder, {
    moduleName: "Receivable",
    draft: createEmptyBuilderDraft(),
    onChange: () => {},
    catalog: receivableCatalog,
    fieldsLoading: false,
    fieldsError: false,
    resultType: null,
    result: null,
    refusal: null,
    showExamples: false,
    onApplyExample: () => {},
  });
  expect(hiddenExamplesHtml).not.toContain("Start from an example:");
});
