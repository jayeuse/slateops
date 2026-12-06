import { expect, test } from "@playwright/test";

import { ApiError } from "../../../src/lib/api";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import { runListChange } from "../../../src/components/systems/openview/domain/record-batch-change";
import {
  deleteUndoFailure,
  inPlaceFailure,
} from "../../../src/components/systems/openview/domain/record-inplace-change";
import { referenceableSaveError } from "../../../src/components/systems/openview/adapters/guards-api";
import { formatImportRowIssue } from "../../../src/components/systems/platform/adapters/record-import-api";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const statusId = "00000000-0000-4000-8000-000000000f01";
const guard1Id = "00000000-0000-4000-8000-000000000b01";
const guard2Id = "00000000-0000-4000-8000-000000000b02";
const recordId = "00000000-0000-4000-8000-000000000c01";

const statusField: OpenViewDataSourceField = {
  id: statusId,
  moduleId,
  name: "Status",
  type: "select",
  required: false,
  position: 0,
  config: {
    options: [
      { id: "draft", label: "Draft" },
      { id: "approved", label: "Approved" },
    ],
  },
};

function makeGuardRefusedError(
  errors: Array<{ guard_id: string; record_id: string; message: string }>,
  warnings: Array<{
    guard_id: string;
    record_id: string;
    message: string;
  }> = [],
) {
  return new ApiError(
    409,
    "Refused by a guard",
    {
      code: "guard_refused",
      message: "Refused by a guard",
      errors: errors.map((item) => ({ code: "guard_refused", ...item })),
      warnings,
      truncated: false,
    },
    "guard_refused",
  );
}

test("AC-U12-3 inPlaceFailure and deleteUndoFailure surface guard_refused messages instead of generic 409 conflict", () => {
  const single = makeGuardRefusedError([
    { guard_id: guard1Id, record_id: recordId, message: "Budget exceeded" },
  ]);
  expect(inPlaceFailure(single, statusId)).toEqual({
    kind: "field",
    message: "Budget exceeded",
  });
  expect(deleteUndoFailure(single, [statusField])).toEqual({
    kind: "refused",
    message: "Budget exceeded",
  });

  const combined = makeGuardRefusedError(
    [{ guard_id: guard1Id, record_id: recordId, message: "Salary too high" }],
    [{ guard_id: guard2Id, record_id: recordId, message: "High salary" }],
  );
  expect(inPlaceFailure(combined, statusId)).toEqual({
    kind: "field",
    message: "Salary too high; Warning: High salary",
  });
});

test("AC-U12-5 runListChange surfaces single and multiple guard_refused errors on cell and selection batch updates", async () => {
  const cellOutcome = await runListChange({
    field: statusField,
    fields: [statusField],
    sent: [{ recordId, title: "Lina Ford", previous: "draft" }],
    items: [
      {
        recordId,
        revision: "2026-12-06T08:00:00Z",
        fieldId: statusId,
        value: "approved",
      },
    ],
    scope: "cell",
    undo: false,
    send: async () => [
      {
        status: "invalid",
        recordId,
        errors: [
          {
            code: "guard_refused",
            fieldId: null,
            message: "Budget exceeded",
          },
        ],
        truncated: false,
      },
    ],
  });
  expect(cellOutcome.notice.message).toBe(
    "Status not changed. Budget exceeded",
  );

  const selectionOutcome = await runListChange({
    field: statusField,
    fields: [statusField],
    sent: [{ recordId, title: "Lina Ford", previous: "draft" }],
    items: [
      {
        recordId,
        revision: "2026-12-06T08:00:00Z",
        fieldId: statusId,
        value: "approved",
      },
    ],
    scope: "selection",
    undo: false,
    send: async () => [
      {
        status: "invalid",
        recordId,
        errors: [
          {
            code: "guard_refused",
            fieldId: null,
            message: "Salary too high",
          },
          {
            code: "guard_refused",
            fieldId: null,
            message: "Budget exceeded",
          },
        ],
        truncated: false,
      },
    ],
  });
  expect(selectionOutcome.notice.notChanged).toEqual([
    {
      recordId,
      title: "Lina Ford",
      reason: "Refused: Salary too high; Budget exceeded",
    },
  ]);
});

test("AC-U12-5 formatImportRowIssue highlights guard_refused issues while preserving standard validation lines", () => {
  expect(
    formatImportRowIssue(3, {
      code: "guard_refused",
      message: "Budget exceeded",
    }),
  ).toBe("Row 3: Refused by guard — Budget exceeded");
  expect(
    formatImportRowIssue(4, {
      code: "required",
      message: "Employee is required.",
    }),
  ).toBe("Row 4: Employee is required.");
});

test("a guard refusal carries no error reference line, other failures keep theirs", () => {
  const refused = makeGuardRefusedError([
    { guard_id: guard1Id, record_id: recordId, message: "Too many units" },
  ]);
  expect(referenceableSaveError(refused)).toBeUndefined();

  const server = new ApiError(
    500,
    "Server error",
    null,
    undefined,
    undefined,
    "req-1",
  );
  expect(referenceableSaveError(server)).toBe(server);
});
