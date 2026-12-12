import { expect, test } from "@playwright/test";

import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  autoRuleName,
  blankRuleDraft,
  ruleFitsSimple,
  simpleRuleComplete,
} from "../../../src/components/systems/openview/domain/rule-simple";
import type { AutomationRuleDraft } from "../../../src/components/systems/openview/domain/rule-words";

const status = {
  id: "22222222-2222-4222-8222-222222222222",
  moduleId: "33333333-3333-4333-8333-333333333333",
  name: "Note",
  type: "text",
  required: false,
  position: 0,
  config: {},
} as unknown as OpenViewDataSourceField;
const fields = [status];

const notify = {
  kind: "notify" as const,
  userIds: [],
  groupIds: [],
  userFieldIds: [],
  message: "",
};

test.describe("rule-simple", () => {
  test("UX-3f: a blank workflow does nothing until a recipient and message exist", () => {
    const draft = blankRuleDraft(notify);
    expect(draft.whenKind).toBe("record-created");
    expect(simpleRuleComplete(draft, { fields })).toBe(false);
  });

  test("UX-3g: a finished workflow is complete without a typed name", () => {
    const draft: AutomationRuleDraft = {
      ...blankRuleDraft({
        kind: "set_field",
        fieldId: status.id,
        valueMode: "literal",
        literal: "Seen",
        copyFieldId: "",
        expression: "",
      }),
      name: "",
    };
    expect(simpleRuleComplete(draft, { fields })).toBe(true);
  });

  test("UX-3h: a limit compared with another field stays in the full form", () => {
    const base = blankRuleDraft(notify);
    expect(ruleFitsSimple(base)).toBe(true);
    const limit: AutomationRuleDraft = {
      ...base,
      whenKind: "threshold-crossed",
      whenFieldId: status.id,
      whenCondition: {
        id: "w",
        leftFieldId: status.id,
        operator: ">",
        rightMode: "literal",
        rightLiteral: "5",
        rightFieldId: "",
      },
    };
    expect(ruleFitsSimple(limit)).toBe(true);
    expect(
      ruleFitsSimple({
        ...limit,
        whenCondition: { ...limit.whenCondition!, rightMode: "field" },
      }),
    ).toBe(false);
  });

  test("UX-3i: a workflow with no name is named by its own sentence", () => {
    const name = autoRuleName(blankRuleDraft(notify), {
      moduleName: "Receivable",
      fields,
    });
    expect(name).toContain("Receivable");
    expect(name.length).toBeLessThanOrEqual(120);
  });
});
