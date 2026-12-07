import { expect, test } from "@playwright/test";

import type { AutomationTargets } from "../../../src/components/systems/openview/adapters/rules-api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  applyRulePreset,
  getRulePresets,
} from "../../../src/components/systems/openview/domain/rule-presets";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const targetModuleId = "00000000-0000-4000-8000-000000000a02";
const statusId = "00000000-0000-4000-8000-000000000f01";
const ownerId = "00000000-0000-4000-8000-000000000f02";
const linkId = "00000000-0000-4000-8000-000000000f03";
const userId = "00000000-0000-4000-8000-000000000e01";

const fields: OpenViewDataSourceField[] = [
  {
    id: statusId,
    moduleId,
    name: "Status",
    type: "select",
    required: true,
    position: 0,
    config: {
      options: [
        { id: "opt-pending", label: "Pending" },
        { id: "opt-approved", label: "Approved" },
      ],
    },
  },
  {
    id: ownerId,
    moduleId,
    name: "Owner",
    type: "user",
    required: false,
    position: 1,
    config: {},
  },
];

const targets: AutomationTargets = {
  modules: [
    {
      id: targetModuleId,
      name: "Disbursement",
      fields: [],
      linksToThis: [
        {
          id: linkId,
          name: "Paylist",
          multipleTargets: false,
          multipleSources: true,
        },
      ],
    },
  ],
  channels: [],
  board: null,
  groups: [],
  people: [{ id: userId, name: "Mara" }],
};

test("getRulePresets builds the three starter examples as pure draft constructors and applyRulePreset never overwrites a touched form", () => {
  const presets = getRulePresets({ fields, targets });
  expect(presets.map((preset) => preset.label)).toEqual([
    "Notify a person when a record is created",
    "Set a field when a status changes",
    "Create a linked record when approved",
  ]);

  expect(presets[0]?.draft).toMatchObject({
    name: "",
    whenKind: "record-created",
    whenFieldId: "",
    whenCondition: null,
    match: "all",
    conditions: [],
    actions: [
      {
        kind: "notify",
        // The example never picks a stranger: the manager chooses who is told.
        userIds: [],
        groupIds: [],
        userFieldIds: [],
      },
    ],
  });

  expect(presets[1]?.draft).toMatchObject({
    name: "",
    whenKind: "field-changed",
    whenFieldId: statusId,
    whenCondition: null,
    actions: [{ kind: "set_field", fieldId: statusId }],
  });

  expect(presets[2]?.draft).toMatchObject({
    name: "",
    whenKind: "threshold-crossed",
    whenFieldId: statusId,
    whenCondition: {
      leftFieldId: statusId,
      operator: "=",
      rightMode: "literal",
      rightLiteral: "opt-approved",
    },
    actions: [
      {
        kind: "create_record",
        moduleId: targetModuleId,
        linkFieldId: linkId,
      },
    ],
  });

  expect(
    applyRulePreset({ name: "", isDirty: false }, presets[0]!.draft),
  ).toEqual(presets[0]!.draft);
  expect(
    applyRulePreset({ name: "My rule", isDirty: false }, presets[0]!.draft),
  ).toBeNull();
  expect(
    applyRulePreset({ name: "", isDirty: true }, presets[0]!.draft),
  ).toBeNull();
});

test("getRulePresets includes the date-reached example when the module has a date field", () => {
  const expiryId = "00000000-0000-4000-8000-000000000f09";
  const presets = getRulePresets({
    fields: [
      ...fields,
      {
        id: expiryId,
        moduleId,
        name: "Expiry date",
        type: "date",
        required: false,
        position: 2,
        config: {},
      },
    ],
    targets,
  });

  expect(presets.map((preset) => preset.label)).toEqual([
    "Notify a person when a record is created",
    "Set a field when a status changes",
    "Create a linked record when approved",
    "Set a field 30 days before a date",
  ]);
  expect(presets[3]?.draft).toMatchObject({
    name: "",
    whenKind: "date-reached",
    whenFieldId: expiryId,
    whenCondition: null,
    whenOffsetDays: -30,
    schedule: null,
    actions: [{ kind: "set_field", fieldId: statusId }],
  });
});
