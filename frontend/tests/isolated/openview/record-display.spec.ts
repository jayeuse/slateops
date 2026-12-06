import { expect, test } from "@playwright/test";
import type {
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../../../src/components/systems/openview/adapters/views-api";
import { openViewRecordFieldValue } from "../../../src/components/systems/openview/domain/record-display";
import { formatOpenViewFieldValue } from "../../../src/components/systems/openview/components/live-record-cards";

// A calculated column reads its value from the record's `calculated` object
// (D6, AC-3); `data` never holds that key. An empty value, or a field whose
// inputs were closed (D16, AC-26), shows a blank cell. Every other field type
// keeps reading `data` and its display label.

const moduleId = "00000000-0000-4000-8000-000000000c01";
const recordId = "00000000-0000-4000-8000-000000000c02";
const nameId = "00000000-0000-4000-8000-000000000c03";
const ownerId = "00000000-0000-4000-8000-000000000c04";
const takeHomeId = "00000000-0000-4000-8000-000000000c05";

const formula = {
  expression: "{Salary} - {Tax}",
  kind: "formula",
  result_type: "decimal",
  repair: null,
};

const calculatedField = (
  config: Record<string, unknown> = formula,
): OpenViewDataSourceField =>
  ({
    id: takeHomeId,
    moduleId,
    name: "Take-home pay",
    type: "calculated",
    required: false,
    position: 2,
    config,
  }) as unknown as OpenViewDataSourceField;

const record = (calculated: Record<string, unknown>): OpenViewRecord =>
  ({
    id: recordId,
    moduleId,
    data: { [nameId]: "Lina Ford" },
    displayValues: {},
    calculated,
    guardWarnings: [],
    createdAt: "2026-12-06T08:00:00Z",
    updatedAt: "2026-12-06T08:00:00Z",
    deletedAt: null,
    isDeleted: false,
    performedBy: null,
  }) as unknown as OpenViewRecord;

test("D6/AC-3 a calculated field reads the record's calculated value, not data", () => {
  const field = calculatedField();
  const row = record({ [takeHomeId]: "17750" });
  const value = openViewRecordFieldValue(row, field);
  expect(value).toBe("17750");
  expect(formatOpenViewFieldValue(value, "decimal", undefined)).toBe("17750");
  // `data` holds no calculated key, so the old read finds nothing.
  expect(row.data[takeHomeId]).toBeUndefined();
});

test("D6 a calculated field with no value yet shows an empty cell", () => {
  const value = openViewRecordFieldValue(record({}), calculatedField());
  expect(formatOpenViewFieldValue(value, "decimal", undefined)).toBe("—");
});

test("D16/AC-26 a calculated field with inputs that closed shows an empty cell even when a value is stored", () => {
  const repairing = calculatedField({
    ...formula,
    repair: { reason: "field_closed", field_id: nameId },
  });
  const value = openViewRecordFieldValue(
    record({ [takeHomeId]: "17750" }),
    repairing,
  );
  expect(formatOpenViewFieldValue(value, "decimal", undefined)).toBe("—");
});

test("D6 every other field type still reads data and its display label", () => {
  const name = {
    id: nameId,
    moduleId,
    name: "Name",
    type: "text",
    required: true,
    position: 0,
    config: {},
  } as OpenViewDataSourceField;
  const owner = {
    id: ownerId,
    moduleId,
    name: "Owner",
    type: "user",
    required: false,
    position: 1,
    config: {},
  } as OpenViewDataSourceField;
  const row = {
    ...record({}),
    data: { [nameId]: "Lina Ford", [ownerId]: ownerId },
    displayValues: { [nameId]: "Lina Ford" },
  } as unknown as OpenViewRecord;
  expect(openViewRecordFieldValue(row, name)).toBe("Lina Ford");
  expect(openViewRecordFieldValue(row, owner)).toBe("Unavailable user");
});
