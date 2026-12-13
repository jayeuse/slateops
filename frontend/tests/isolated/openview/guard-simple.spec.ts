import { expect, test } from "@playwright/test";

import {
  autoGuardName,
  conditionForField,
  emptyConditionDraft,
  guardFitsSimple,
  simpleGuardComplete,
} from "../../../src/components/systems/openview/domain/guard-simple";
import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";

function field(
  id: string,
  name: string,
  type: string,
  config: Record<string, unknown> = {},
): OpenViewDataSourceField {
  return { id, name, type, config } as unknown as OpenViewDataSourceField;
}

const amount = field(
  "11111111-1111-4111-8111-111111111111",
  "Amount",
  "number",
);
const status = field(
  "22222222-2222-4222-8222-222222222222",
  "Status",
  "select",
  {
    options: [
      { id: "open", label: "Open" },
      { id: "paid", label: "Paid" },
    ],
  },
);
const fields = [amount, status];

test.describe("guard-simple", () => {
  test("UX-3a: a blank condition checks nothing and fits the plain builder", () => {
    const blank = emptyConditionDraft("c0");
    expect(blank.leftFieldId).toBe("");
    expect(guardFitsSimple({ kind: "condition", conditions: [blank] })).toBe(
      true,
    );
    expect(
      simpleGuardComplete(
        {
          kind: "condition",
          severity: "refuse",
          match: "all",
          requiredFieldId: "",
          conditions: [blank],
          message: "Too high",
        },
        fields,
      ),
    ).toBe(false);
  });

  test("UX-3b: status paths, several conditions and field-to-field checks stay in the full form", () => {
    const one = conditionForField(emptyConditionDraft("c0"), amount);
    expect(guardFitsSimple({ kind: "status_path", conditions: [] })).toBe(
      false,
    );
    expect(guardFitsSimple({ kind: "condition", conditions: [one, one] })).toBe(
      false,
    );
    expect(
      guardFitsSimple({
        kind: "condition",
        conditions: [{ ...one, rightMode: "field", rightFieldId: status.id }],
      }),
    ).toBe(false);
    expect(
      guardFitsSimple({
        kind: "condition",
        conditions: [{ ...one, leftFieldId: "", rawLeft: "{f:x}+1" }],
      }),
    ).toBe(false);
  });

  test("UX-3c: pointing at a field picks a sensible operator and clears a stale value", () => {
    const onAmount = conditionForField(emptyConditionDraft("c0"), amount);
    expect(onAmount.leftFieldId).toBe(amount.id);
    expect(onAmount.operator).toBe("=");
    const onStatus = conditionForField(
      { ...onAmount, operator: ">", rightLiteral: "500" },
      status,
    );
    expect(onStatus.operator).toBe("=");
    expect(onStatus.rightLiteral).toBe("open");
    const again = conditionForField(
      { ...onAmount, rightLiteral: "500" },
      amount,
    );
    expect(again.rightLiteral).toBe("500");
  });

  test("UX-3d: save needs a field, a value and a message", () => {
    const draft = {
      kind: "condition" as const,
      severity: "refuse" as const,
      match: "all" as const,
      requiredFieldId: "",
      conditions: [
        {
          ...conditionForField(emptyConditionDraft("c0"), amount),
          operator: ">" as const,
        },
      ],
      message: "",
    };
    expect(simpleGuardComplete(draft, fields)).toBe(false);
    const withValue = {
      ...draft,
      conditions: [{ ...draft.conditions[0]!, rightLiteral: "50000" }],
    };
    expect(simpleGuardComplete(withValue, fields)).toBe(false);
    expect(
      simpleGuardComplete({ ...withValue, message: "Too high" }, fields),
    ).toBe(true);
    expect(
      simpleGuardComplete(
        { ...withValue, message: "Needed", kind: "required_when" },
        fields,
      ),
    ).toBe(false);
    expect(
      simpleGuardComplete(
        {
          ...withValue,
          message: "Needed",
          kind: "required_when",
          requiredFieldId: status.id,
        },
        fields,
      ),
    ).toBe(true);
  });

  test("UX-3e: a check with no name is named by its own sentence", () => {
    const name = autoGuardName(
      {
        kind: "condition",
        severity: "refuse",
        match: "all",
        requiredFieldId: "",
        message: "x",
        conditions: [
          {
            ...conditionForField(emptyConditionDraft("c0"), amount),
            operator: ">",
            rightLiteral: "50000",
          },
        ],
      },
      fields,
    );
    expect(name).toContain("Amount");
    expect(name).toContain("is greater than");
    expect(name.length).toBeLessThanOrEqual(120);
  });
});
