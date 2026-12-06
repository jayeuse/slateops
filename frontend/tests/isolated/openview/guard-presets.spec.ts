import { expect, test } from "@playwright/test";

import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  applyGuardPreset,
  getGuardPresets,
} from "../../../src/components/systems/openview/domain/guard-presets";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const textId = "00000000-0000-4000-8000-000000000f01";
const salaryId = "00000000-0000-4000-8000-000000000f02";
const taxId = "00000000-0000-4000-8000-000000000f03";
const statusId = "00000000-0000-4000-8000-000000000f04";

const sampleFields: OpenViewDataSourceField[] = [
  {
    id: textId,
    moduleId,
    name: "Employee",
    type: "text",
    required: false,
    position: 0,
    config: {},
  },
  {
    id: salaryId,
    moduleId,
    name: "Salary",
    type: "number",
    required: false,
    position: 1,
    config: {},
  },
  {
    id: taxId,
    moduleId,
    name: "Tax",
    type: "decimal",
    required: false,
    position: 2,
    config: {},
  },
  {
    id: statusId,
    moduleId,
    name: "Status",
    type: "select",
    required: false,
    position: 3,
    config: {
      options: [
        { id: "open", label: "Open" },
        { id: "closed", label: "Closed" },
      ],
    },
  },
];

test("AC-N3 getGuardPresets builds Limit a number, Require a field when…, and Warn when a value is low, and applyGuardPreset never overwrites a non-empty form", () => {
  const presets = getGuardPresets(sampleFields);
  expect(presets.map((item) => item.label)).toEqual([
    "Limit a number",
    "Require a field when…",
    "Warn when a value is low",
  ]);

  expect(presets[0]?.draft).toEqual({
    name: "",
    message: "Salary is too high",
    severity: "refuse",
    kind: "condition",
    requiredFieldId: "",
    match: "all",
    conditions: [
      {
        id: "preset-0",
        leftFieldId: salaryId,
        operator: ">",
        rightMode: "literal",
        rightLiteral: "",
        rightFieldId: "",
      },
    ],
  });

  expect(presets[1]?.draft).toEqual({
    name: "",
    message: "",
    severity: "refuse",
    kind: "required_when",
    requiredFieldId: "",
    match: "all",
    conditions: [
      {
        id: "preset-0",
        leftFieldId: textId,
        operator: "=",
        rightMode: "literal",
        rightLiteral: "",
        rightFieldId: "",
      },
    ],
  });

  expect(presets[2]?.draft).toEqual({
    name: "",
    message: "",
    severity: "warn",
    kind: "condition",
    requiredFieldId: "",
    match: "all",
    conditions: [
      {
        id: "preset-0",
        leftFieldId: salaryId,
        operator: "<",
        rightMode: "literal",
        rightLiteral: "",
        rightFieldId: "",
      },
    ],
  });

  expect(
    applyGuardPreset(
      { name: "", message: "", isDirty: false },
      presets[0]!.draft,
    ),
  ).toEqual(presets[0]!.draft);

  expect(
    applyGuardPreset(
      { name: "Existing", message: "", isDirty: true },
      presets[0]!.draft,
    ),
  ).toBeNull();
  expect(
    applyGuardPreset(
      { name: "", message: "Already typed", isDirty: true },
      presets[0]!.draft,
    ),
  ).toBeNull();
});
