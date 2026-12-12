import { expect, test } from "@playwright/test";
import {
  buildSampleRows,
  sampleForVerdict,
  sampleText,
  sampleValues,
} from "../../../src/components/systems/openview/domain/builder-sample";
import { evaluateGuardPreview } from "../../../src/components/systems/openview/domain/guard-preview";
import type { GuardConditionDraft } from "../../../src/components/systems/openview/domain/guard-words";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-api";

const field = (
  id: string,
  name: string,
  type: string,
  config: Record<string, unknown> = {},
) =>
  ({
    id,
    name,
    type,
    required: false,
    position: 0,
    config,
  }) as unknown as OpenViewDataSourceField;

const fields = [
  field("name", "Employee", "text"),
  field("amount", "Amount", "number"),
  field("status", "Status", "select", {
    options: [
      { id: "s1", label: "Pending" },
      { id: "s2", label: "Approved" },
    ],
  }),
  field("link", "Receivable", "relationship"),
];

test("UX-5a an empty module gets made-up values marked as sample, links left out", () => {
  const rows = buildSampleRows(fields, null, "2026-12-12");
  expect(rows.map((row) => row.name)).toEqual(["Employee", "Amount", "Status"]);
  expect(rows.every((row) => row.sample)).toBe(true);
  expect(rows[1]?.text).toBe("25,000");
  expect(rows[2]?.text).toBe("Pending");
  expect(sampleValues(rows).status).toBe("s1");
});

test("UX-5b numbers are grouped and nothing invents a currency", () => {
  expect(sampleText(18500)).toBe("18,500");
  expect(sampleText("")).toBe("—");
  expect(sampleText(true)).toBe("Yes");
});

test("UX-6f moving the sample makes a limit fire or pass", () => {
  const condition: GuardConditionDraft = {
    id: "c",
    leftFieldId: "amount",
    operator: ">",
    rightMode: "literal",
    rightLiteral: "50000",
    rightFieldId: "",
  };
  const values = { amount: 25000 };
  for (const want of ["fires", "passes"] as const) {
    const moved = sampleForVerdict(values, condition, want);
    expect(
      evaluateGuardPreview({
        kind: "condition",
        match: "all",
        requiredFieldId: "",
        conditions: [condition],
        values: moved,
      }),
    ).toBe(want);
  }
});
