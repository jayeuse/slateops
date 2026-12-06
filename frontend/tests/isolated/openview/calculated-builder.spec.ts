import { expect, test } from "@playwright/test";
import type { DepartmentLinkField } from "../../../src/components/systems/openview/adapters/calculated-links-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  applyCalculatedBuilderPreset,
  buildBuilderCatalog,
  builderExpressionSentenceParts,
  builderSentenceParts,
  createEmptyBuilderDraft,
  createPostLinkTotalDraft,
  emitBuilderEditorExpression,
  getCalculatedBuilderPresets,
  parseStoredFormula,
  type BuilderFormula,
} from "../../../src/components/systems/openview/domain/calculated-builder";

const deptId = "00000000-0000-4000-8000-000000000d01";
const receivableId = "00000000-0000-4000-8000-000000000a01";
const paylistId = "00000000-0000-4000-8000-000000000a02";
const tagId = "00000000-0000-4000-8000-000000000a03";
const budgetId = "00000000-0000-4000-8000-000000000f01";
const salaryId = "00000000-0000-4000-8000-000000000f02";
const taxId = "00000000-0000-4000-8000-000000000f03";
const unitsId = "00000000-0000-4000-8000-000000000f04";
const totalId = "00000000-0000-4000-8000-000000000f05";
const employeeId = "00000000-0000-4000-8000-000000000f06";
const repairedCalcId = "00000000-0000-4000-8000-000000000f07";
const remainingId = "00000000-0000-4000-8000-000000000f08";
const projectNameId = "00000000-0000-4000-8000-000000000f09";

const paylistToReceivableLinkId = "00000000-0000-4000-8000-000000000e01";
const receivableToTagsMultiLinkId = "00000000-0000-4000-8000-000000000e02";
const tagScoreId = "00000000-0000-4000-8000-000000000f10";

function makeField(
  overrides: Partial<OpenViewDataSourceField>,
): OpenViewDataSourceField {
  return {
    id: salaryId,
    moduleId: paylistId,
    name: "Salary",
    type: "number",
    required: false,
    position: 0,
    config: {},
    ...overrides,
  };
}

function makeLink(
  overrides: Partial<DepartmentLinkField>,
): DepartmentLinkField {
  return {
    id: paylistToReceivableLinkId,
    moduleId: paylistId,
    name: "Receivable",
    position: 0,
    isDeleted: false,
    targetModuleId: receivableId,
    multipleTargets: false,
    multipleSources: true,
    addedByDepartmentId: deptId,
    ...overrides,
  };
}

const modules = [
  { id: receivableId, name: "Receivable", departmentId: deptId },
  { id: paylistId, name: "Paylist", departmentId: deptId },
  { id: tagId, name: "Tag", departmentId: deptId },
];

const fieldsByModule: Record<string, OpenViewDataSourceField[]> = {
  [paylistId]: [
    makeField({
      id: employeeId,
      moduleId: paylistId,
      name: "Employee",
      type: "text",
      position: 0,
    }),
    makeField({
      id: totalId,
      moduleId: paylistId,
      name: "Total",
      type: "number",
      position: 1,
    }),
    makeField({
      id: unitsId,
      moduleId: paylistId,
      name: "Units ordered",
      type: "int",
      position: 2,
    }),
    makeField({
      id: salaryId,
      moduleId: paylistId,
      name: "Salary",
      type: "number",
      position: 3,
    }),
    makeField({
      id: taxId,
      moduleId: paylistId,
      name: "Tax",
      type: "decimal",
      position: 4,
    }),
    makeField({
      id: repairedCalcId,
      moduleId: paylistId,
      name: "Broken calc",
      type: "calculated",
      position: 5,
      config: {
        expression: `{f:${salaryId}} * 0.1`,
        kind: "formula",
        result_type: "decimal",
        repair: { reason: "field_closed", field_id: taxId },
      },
    }),
  ],
  [receivableId]: [
    makeField({
      id: projectNameId,
      moduleId: receivableId,
      name: "Project",
      type: "text",
      position: 0,
    }),
    makeField({
      id: budgetId,
      moduleId: receivableId,
      name: "Budget",
      type: "number",
      position: 1,
    }),
    makeField({
      id: remainingId,
      moduleId: receivableId,
      name: "Remaining",
      type: "calculated",
      position: 2,
      config: {
        expression: `{f:${budgetId}} - SUM({l:${paylistToReceivableLinkId}:in:${salaryId}})`,
        kind: "rollup",
        result_type: "decimal",
        repair: null,
      },
    }),
  ],
  [tagId]: [
    makeField({
      id: tagScoreId,
      moduleId: tagId,
      name: "Score",
      type: "number",
      position: 0,
    }),
  ],
};

const links: DepartmentLinkField[] = [
  makeLink({
    id: paylistToReceivableLinkId,
    moduleId: paylistId,
    name: "Receivable",
    targetModuleId: receivableId,
    multipleTargets: false,
  }),
  makeLink({
    id: receivableToTagsMultiLinkId,
    moduleId: receivableId,
    name: "Tags",
    targetModuleId: tagId,
    multipleTargets: true,
  }),
];

test("AC-B7 parseStoredFormula accepts single operands, left-nested chains, lookups, and aggregates, and rejects mixed precedence", () => {
  // Single operand bare
  expect(parseStoredFormula(`{f:${salaryId}}`)).toEqual({
    ok: true,
    formula: {
      kind: "chain",
      first: { kind: "field", fieldId: salaryId },
      steps: [],
    },
  });

  expect(parseStoredFormula("12.5")).toEqual({
    ok: true,
    formula: {
      kind: "chain",
      first: { kind: "number", value: "12.5" },
      steps: [],
    },
  });

  // Left-nested ((a * b) - c) and server canonical (a * b - c) both fit
  const expectedChain: BuilderFormula = {
    kind: "chain",
    first: { kind: "field", fieldId: totalId },
    steps: [
      { operator: "*", operand: { kind: "field", fieldId: unitsId } },
      { operator: "-", operand: { kind: "field", fieldId: taxId } },
    ],
  };
  expect(
    parseStoredFormula(`(({f:${totalId}} * {f:${unitsId}}) - {f:${taxId}})`),
  ).toEqual({ ok: true, formula: expectedChain });
  expect(
    parseStoredFormula(`{f:${totalId}} * {f:${unitsId}} - {f:${taxId}}`),
  ).toEqual({ ok: true, formula: expectedChain });

  // ({a} + {b}) * {c} fits because left is nested and right is an atom
  expect(
    parseStoredFormula(`({f:${totalId}} + {f:${unitsId}}) * {f:${taxId}}`),
  ).toEqual({
    ok: true,
    formula: {
      kind: "chain",
      first: { kind: "field", fieldId: totalId },
      steps: [
        { operator: "+", operand: { kind: "field", fieldId: unitsId } },
        { operator: "*", operand: { kind: "field", fieldId: taxId } },
      ],
    },
  });

  // a + b * c is right-nested due to precedence and MUST be rejected
  expect(
    parseStoredFormula(`{f:${totalId}} + {f:${unitsId}} * {f:${taxId}}`),
  ).toEqual({
    ok: false,
    reason: "It mixes operators in a way the builder cannot show.",
  });

  // a - (b + c) is right-nested and MUST be rejected
  expect(
    parseStoredFormula(`{f:${totalId}} - ({f:${unitsId}} + {f:${taxId}})`),
  ).toEqual({
    ok: false,
    reason: "It mixes operators in a way the builder cannot show.",
  });

  // Lookup shape
  expect(
    parseStoredFormula(`{l:${paylistToReceivableLinkId}:out:${projectNameId}}`),
  ).toEqual({
    ok: true,
    formula: {
      kind: "lookup",
      linkId: paylistToReceivableLinkId,
      fieldId: projectNameId,
    },
  });

  // Lookup inside arithmetic is rejected
  expect(
    parseStoredFormula(`{l:${paylistToReceivableLinkId}:out:${budgetId}} + 10`),
  ).toMatchObject({ ok: false });

  // Aggregate operands (SUM/MIN/MAX/COUNT)
  expect(
    parseStoredFormula(
      `{f:${budgetId}} - SUM({l:${paylistToReceivableLinkId}:in:${salaryId}})`,
    ),
  ).toEqual({
    ok: true,
    formula: {
      kind: "chain",
      first: { kind: "field", fieldId: budgetId },
      steps: [
        {
          operator: "-",
          operand: {
            kind: "aggregate",
            fn: "SUM",
            linkId: paylistToReceivableLinkId,
            direction: "in",
            fieldId: salaryId,
          },
        },
      ],
    },
  });

  expect(
    parseStoredFormula(`COUNT({l:${paylistToReceivableLinkId}:in})`),
  ).toEqual({
    ok: true,
    formula: {
      kind: "chain",
      first: {
        kind: "aggregate",
        fn: "COUNT",
        linkId: paylistToReceivableLinkId,
        direction: "in",
        fieldId: null,
      },
      steps: [],
    },
  });

  // COUNT only allowed on incoming link without a field
  expect(
    parseStoredFormula(`COUNT({l:${receivableToTagsMultiLinkId}:out})`),
  ).toMatchObject({ ok: false });
  expect(
    parseStoredFormula(
      `COUNT({l:${paylistToReceivableLinkId}:in:${salaryId}})`,
    ),
  ).toMatchObject({ ok: false });

  // Unsupported functions and unary negation
  expect(parseStoredFormula(`AVERAGE({f:${salaryId}}, {f:${taxId}})`)).toEqual({
    ok: false,
    reason: "It uses a function the builder cannot show.",
  });
  expect(parseStoredFormula(`ROUND({f:${salaryId}}, 2)`)).toEqual({
    ok: false,
    reason: "It uses a function the builder cannot show.",
  });
  expect(parseStoredFormula(`-{f:${salaryId}}`)).toEqual({
    ok: false,
    reason: "It uses a negative sign in a way the builder cannot show.",
  });
});

test("AC-B7 buildBuilderCatalog filters options and parseStoredFormula enforces them", () => {
  const paylistCatalog = buildBuilderCatalog({
    moduleId: paylistId,
    departmentId: deptId,
    fields: fieldsByModule[paylistId]!,
    selfId: salaryId,
    links,
    modules,
    fieldsByModule,
  });

  // Excludes selfId, non-numeric Employee, and repaired Broken calc
  expect(paylistCatalog.localOperands.map((field) => field.id)).toEqual([
    totalId,
    unitsId,
    taxId,
  ]);
  // Lookup offers only single-valued outgoing links
  expect(paylistCatalog.lookupLinks.map((link) => link.linkId)).toEqual([
    paylistToReceivableLinkId,
  ]);
  expect(
    paylistCatalog.lookupLinks[0]!.fields.map((field) => field.id),
  ).toEqual([projectNameId, budgetId]);
  // Paylist has no incoming or multi-target outgoing links
  expect(paylistCatalog.aggregateLinks).toEqual([]);

  const receivableCatalog = buildBuilderCatalog({
    moduleId: receivableId,
    departmentId: deptId,
    fields: fieldsByModule[receivableId]!,
    links,
    modules,
    fieldsByModule,
  });
  // Receivable has no single-valued outgoing links (Tags has multipleTargets: true)
  expect(receivableCatalog.lookupLinks).toEqual([]);
  // Aggregate links include incoming Paylist (allows COUNT) and outgoing multi-target Tags (no COUNT)
  expect(
    receivableCatalog.aggregateLinks.map((link) => ({
      linkId: link.linkId,
      direction: link.direction,
      allowsCount: link.allowsCount,
    })),
  ).toEqual([
    {
      linkId: paylistToReceivableLinkId,
      direction: "in",
      allowsCount: true,
    },
    {
      linkId: receivableToTagsMultiLinkId,
      direction: "out",
      allowsCount: false,
    },
  ]);

  // Catalog check rejects repaired/missing fields and self references
  expect(
    parseStoredFormula(`{f:${repairedCalcId}} + 1`, paylistCatalog),
  ).toMatchObject({ ok: false });
  expect(
    parseStoredFormula(`{f:${salaryId}} + 1`, paylistCatalog),
  ).toMatchObject({ ok: false });
  expect(
    parseStoredFormula(
      `SUM({l:${paylistToReceivableLinkId}:out:${budgetId}})`,
      paylistCatalog,
    ),
  ).toMatchObject({ ok: false });
});

test("AC-B7 emitBuilderEditorExpression prints bare single operands, explicit parentheses for chains, and round-trips through stored parse", () => {
  const paylistCatalog = buildBuilderCatalog({
    moduleId: paylistId,
    departmentId: deptId,
    fields: fieldsByModule[paylistId]!,
    links,
    modules,
    fieldsByModule,
  });
  const receivableCatalog = buildBuilderCatalog({
    moduleId: receivableId,
    departmentId: deptId,
    fields: fieldsByModule[receivableId]!,
    links,
    modules,
    fieldsByModule,
  });

  // Single operand prints bare
  expect(
    emitBuilderEditorExpression(
      {
        kind: "chain",
        first: { kind: "field", fieldId: totalId },
        steps: [],
      },
      paylistCatalog,
    ),
  ).toBe("{Total}");

  // Chain a op b op c prints (({a} op {b}) op {c})
  const chainFormula: BuilderFormula = {
    kind: "chain",
    first: { kind: "field", fieldId: totalId },
    steps: [
      { operator: "*", operand: { kind: "field", fieldId: unitsId } },
      { operator: "-", operand: { kind: "field", fieldId: taxId } },
    ],
  };
  expect(emitBuilderEditorExpression(chainFormula, paylistCatalog)).toBe(
    "(({Total} * {Units ordered}) - {Tax})",
  );

  // Lookup prints bare
  const lookupFormula: BuilderFormula = {
    kind: "lookup",
    linkId: paylistToReceivableLinkId,
    fieldId: budgetId,
  };
  expect(emitBuilderEditorExpression(lookupFormula, paylistCatalog)).toBe(
    "{Receivable → Budget}",
  );

  // Rollup chain
  const rollupFormula: BuilderFormula = {
    kind: "chain",
    first: { kind: "field", fieldId: budgetId },
    steps: [
      {
        operator: "-",
        operand: {
          kind: "aggregate",
          fn: "SUM",
          linkId: paylistToReceivableLinkId,
          direction: "in",
          fieldId: salaryId,
        },
      },
    ],
  };
  expect(emitBuilderEditorExpression(rollupFormula, receivableCatalog)).toBe(
    "({Budget} - SUM({Paylist → Salary}))",
  );

  // Round-trip: rows -> emitted editor text -> stored id form -> parseStoredFormula === original
  const toStoredMock = (
    editorText: string,
    catalog: ReturnType<typeof buildBuilderCatalog>,
  ) => {
    let out = editorText;
    for (const f of catalog.localOperands) {
      out = out.replaceAll(`{${f.name}}`, `{f:${f.id}}`);
    }
    for (const l of catalog.aggregateLinks) {
      if (l.allowsCount) {
        out = out.replaceAll(`{${l.linkLabel}}`, `{l:${l.linkId}:in}`);
      }
      for (const f of l.fields) {
        out = out.replaceAll(
          `{${l.linkLabel} → ${f.name}}`,
          `{l:${l.linkId}:${l.direction}:${f.id}}`,
        );
      }
    }
    for (const l of catalog.lookupLinks) {
      for (const f of l.fields) {
        out = out.replaceAll(
          `{${l.linkLabel} → ${f.name}}`,
          `{l:${l.linkId}:out:${f.id}}`,
        );
      }
    }
    return out;
  };

  const cases: {
    formula: BuilderFormula;
    catalog: ReturnType<typeof buildBuilderCatalog>;
  }[] = [
    {
      formula: {
        kind: "chain",
        first: { kind: "field", fieldId: totalId },
        steps: [],
      },
      catalog: paylistCatalog,
    },
    { formula: chainFormula, catalog: paylistCatalog },
    {
      formula: {
        kind: "chain",
        first: { kind: "field", fieldId: totalId },
        steps: [
          { operator: "+", operand: { kind: "number", value: "2.5" } },
          { operator: "/", operand: { kind: "field", fieldId: unitsId } },
        ],
      },
      catalog: paylistCatalog,
    },
    { formula: lookupFormula, catalog: paylistCatalog },
    { formula: rollupFormula, catalog: receivableCatalog },
    {
      formula: {
        kind: "chain",
        first: {
          kind: "aggregate",
          fn: "COUNT",
          linkId: paylistToReceivableLinkId,
          direction: "in",
          fieldId: null,
        },
        steps: [{ operator: "*", operand: { kind: "number", value: "100" } }],
      },
      catalog: receivableCatalog,
    },
  ];

  for (const item of cases) {
    const editor = emitBuilderEditorExpression(item.formula, item.catalog);
    const stored = toStoredMock(editor, item.catalog);
    expect(parseStoredFormula(stored, item.catalog)).toEqual({
      ok: true,
      formula: item.formula,
    });
  }
});

test("builderSentenceParts formats readable equation sentences with left-to-right then-wording", () => {
  const receivableCatalog = buildBuilderCatalog({
    moduleId: receivableId,
    departmentId: deptId,
    fields: fieldsByModule[receivableId]!,
    links,
    modules,
    fieldsByModule,
  });
  const paylistCatalog = buildBuilderCatalog({
    moduleId: paylistId,
    departmentId: deptId,
    fields: fieldsByModule[paylistId]!,
    links,
    modules,
    fieldsByModule,
  });

  const parts = builderSentenceParts(
    "Remaining",
    {
      kind: "chain",
      first: { kind: "field", fieldId: budgetId },
      steps: [
        {
          operator: "-",
          operand: {
            kind: "aggregate",
            fn: "SUM",
            linkId: paylistToReceivableLinkId,
            direction: "in",
            fieldId: salaryId,
          },
        },
      ],
    },
    receivableCatalog,
  );
  expect(parts.map((part) => part.text).join("")).toBe(
    "Remaining = Budget minus Total of Paylist → Salary",
  );

  const multiStepFormula: BuilderFormula = {
    kind: "chain",
    first: { kind: "field", fieldId: totalId },
    steps: [
      { operator: "+", operand: { kind: "field", fieldId: unitsId } },
      { operator: "*", operand: { kind: "number", value: "2" } },
    ],
  };
  expect(
    builderSentenceParts("Line total", multiStepFormula, paylistCatalog)
      .map((part) => part.text)
      .join(""),
  ).toBe("Line total = Total plus Units ordered, then times 2");
  expect(
    builderExpressionSentenceParts(multiStepFormula, paylistCatalog)
      .map((part) => part.text)
      .join(""),
  ).toBe("= Total plus Units ordered, then times 2");
});

test("AC-N2 / AC-N3 getCalculatedBuilderPresets, applyCalculatedBuilderPreset, and createPostLinkTotalDraft produce valid drafts and never overwrite non-empty formulas", () => {
  const paylistCatalog = buildBuilderCatalog({
    moduleId: paylistId,
    departmentId: deptId,
    fields: fieldsByModule[paylistId]!,
    links,
    modules,
    fieldsByModule,
  });
  const receivableCatalog = buildBuilderCatalog({
    moduleId: receivableId,
    departmentId: deptId,
    fields: fieldsByModule[receivableId]!,
    links,
    modules,
    fieldsByModule,
  });

  // Paylist has local fields and a single-valued lookup link, but no aggregate links.
  const paylistPresets = getCalculatedBuilderPresets(paylistCatalog);
  expect(paylistPresets.map((item) => item.label)).toEqual([
    "A minus B",
    "Show a field from a linked record",
  ]);
  expect(paylistPresets[0]?.draft).toEqual({
    kind: "chain",
    first: { kind: "field", fieldId: totalId },
    steps: [
      {
        key: "preset-step-1",
        operator: "-",
        operand: { kind: "field", fieldId: unitsId },
      },
    ],
  });
  expect(paylistPresets[1]?.draft).toEqual({
    kind: "lookup",
    linkId: paylistToReceivableLinkId,
    fieldId: projectNameId,
  });

  // Receivable has an incoming link with numeric fields, so "Remaining after linked totals" and "Total of linked records" appear.
  const receivablePresets = getCalculatedBuilderPresets(receivableCatalog);
  expect(receivablePresets.map((item) => item.label)).toEqual([
    "A minus B",
    "Remaining after linked totals",
    "Total of linked records",
  ]);
  expect(receivablePresets[1]?.draft).toEqual({
    kind: "chain",
    first: { kind: "field", fieldId: budgetId },
    steps: [
      {
        key: "preset-step-1",
        operator: "-",
        operand: {
          kind: "aggregate",
          fn: "SUM",
          linkId: paylistToReceivableLinkId,
          direction: "in",
          fieldId: totalId,
        },
      },
    ],
  });
  expect(receivablePresets[2]?.draft).toEqual({
    kind: "chain",
    first: {
      kind: "aggregate",
      fn: "SUM",
      linkId: paylistToReceivableLinkId,
      direction: "in",
      fieldId: totalId,
    },
    steps: [],
  });

  // Never overwrites a non-empty formula or modified draft.
  const emptyDraft = createEmptyBuilderDraft();
  expect(
    applyCalculatedBuilderPreset(emptyDraft, "", paylistPresets[0]!.draft),
  ).toEqual(paylistPresets[0]!.draft);
  expect(
    applyCalculatedBuilderPreset(
      emptyDraft,
      "{Total}",
      paylistPresets[0]!.draft,
    ),
  ).toBeNull();
  expect(
    applyCalculatedBuilderPreset(
      {
        kind: "chain",
        first: { kind: "field", fieldId: totalId },
        steps: [],
      },
      "",
      paylistPresets[0]!.draft,
    ),
  ).toBeNull();

  // AC-N2 post-link total draft picks the first number/decimal/int source field, or empty when none exist.
  expect(
    createPostLinkTotalDraft(
      paylistToReceivableLinkId,
      fieldsByModule[paylistId]!,
    ),
  ).toEqual({
    kind: "chain",
    first: {
      kind: "aggregate",
      fn: "SUM",
      linkId: paylistToReceivableLinkId,
      direction: "in",
      fieldId: totalId,
    },
    steps: [],
  });
  expect(
    createPostLinkTotalDraft(paylistToReceivableLinkId, [
      fieldsByModule[paylistId]![0]!,
    ]),
  ).toEqual({
    kind: "chain",
    first: {
      kind: "aggregate",
      fn: "SUM",
      linkId: paylistToReceivableLinkId,
      direction: "in",
      fieldId: "",
    },
    steps: [],
  });
});
