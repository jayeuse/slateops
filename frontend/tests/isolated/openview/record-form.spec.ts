import { expect, test } from "@playwright/test";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-api";
import {
  encodeRecordForm,
  initialFormValues,
} from "../../../src/components/systems/openview/domain/record-form";

// A calculated field has no input and no value to send (D6, AC-3). A create
// sends only the stored values that were filled; an edit sends every stored
// value of the complete record, so a calculated key in either body would be
// refused by the server (`calculated_field_read_only`).

const moduleId = "00000000-0000-4000-8000-000000000d01";
const nameId = "00000000-0000-4000-8000-000000000d02";
const salaryId = "00000000-0000-4000-8000-000000000d03";
const taxId = "00000000-0000-4000-8000-000000000d04";
const takeHomeId = "00000000-0000-4000-8000-000000000d05";

const field = (
  id: string,
  name: string,
  type: string,
  extra: Record<string, unknown> = {},
): OpenViewDataSourceField =>
  ({
    id,
    moduleId,
    name,
    type,
    required: false,
    position: 0,
    config: {},
    ...extra,
  }) as unknown as OpenViewDataSourceField;

const name = field(nameId, "Employee", "text", { required: true });
const salary = field(salaryId, "Salary", "number");
const tax = field(taxId, "Tax", "number");
const takeHome = field(takeHomeId, "Take-home pay", "calculated", {
  config: {
    expression: "{Salary} - {Tax}",
    kind: "formula",
    result_type: "decimal",
    repair: null,
  },
});
const fields = [name, salary, tax, takeHome];

test("AC-3 a new record's form starts and sends no calculated value", () => {
  const values = initialFormValues(fields, null);
  expect(Object.keys(values)).not.toContain(takeHomeId);
  expect(values).toEqual({ [nameId]: "", [salaryId]: "", [taxId]: "" });

  const encoded = encodeRecordForm(
    fields,
    { ...values, [nameId]: "Lina Ford", [salaryId]: "23000" },
    null,
  );
  expect(encoded.errors).toEqual({});
  expect(encoded.data).toEqual({ [nameId]: "Lina Ford", [salaryId]: 23000 });
  expect(Object.keys(encoded.data)).not.toContain(takeHomeId);
});

test("AC-3 an edit sends the stored values only, with no calculated key", () => {
  const original = {
    [nameId]: "Lina Ford",
    [salaryId]: 23000,
    [taxId]: 5250,
  };
  const encoded = encodeRecordForm(
    fields,
    { [nameId]: "Lina Ford", [salaryId]: "24000", [taxId]: "5250" },
    original,
  );
  expect(encoded.errors).toEqual({});
  expect(encoded.data).toEqual({
    [nameId]: "Lina Ford",
    [salaryId]: 24000,
    [taxId]: 5250,
  });
  expect(Object.keys(encoded.data)).not.toContain(takeHomeId);
  expect(encoded.changed).toBe(true);
});
