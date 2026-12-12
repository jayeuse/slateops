import { expect, test } from "@playwright/test";
import { evaluateGuardPreview } from "../../../src/components/systems/openview/domain/guard-preview";
import type { GuardConditionDraft } from "../../../src/components/systems/openview/domain/guard-words";

const amount = (
  operator: GuardConditionDraft["operator"],
  rightLiteral: string,
): GuardConditionDraft => ({
  id: "c1",
  leftFieldId: "amount",
  operator,
  rightMode: "literal",
  rightLiteral,
  rightFieldId: "",
});
const base = { match: "all" as const, requiredFieldId: "" };

test("UX-6a a limit fires on the sample that breaks it and passes on one that does not", () => {
  const input = {
    ...base,
    kind: "condition" as const,
    conditions: [amount(">", "50000")],
  };
  expect(evaluateGuardPreview({ ...input, values: { amount: 62000 } })).toBe(
    "fires",
  );
  expect(evaluateGuardPreview({ ...input, values: { amount: 18500 } })).toBe(
    "passes",
  );
});

test("UX-6b an unfinished or missing value cannot be told", () => {
  const input = { ...base, kind: "condition" as const };
  expect(
    evaluateGuardPreview({
      ...input,
      conditions: [amount(">", "")],
      values: { amount: 1 },
    }),
  ).toBe("unknown");
  expect(
    evaluateGuardPreview({
      ...input,
      conditions: [amount(">", "5")],
      values: {},
    }),
  ).toBe("unknown");
  expect(
    evaluateGuardPreview({
      ...input,
      kind: "status_path",
      conditions: [amount(">", "5")],
      values: { amount: 9 },
    }),
  ).toBe("unknown");
});

test("UX-6c required-when fires only when its condition holds and the field is empty", () => {
  const input = {
    ...base,
    kind: "required_when" as const,
    requiredFieldId: "note",
    conditions: [amount(">", "100")],
  };
  expect(
    evaluateGuardPreview({ ...input, values: { amount: 500, note: "" } }),
  ).toBe("fires");
  expect(
    evaluateGuardPreview({ ...input, values: { amount: 500, note: "ok" } }),
  ).toBe("passes");
  expect(
    evaluateGuardPreview({ ...input, values: { amount: 5, note: "" } }),
  ).toBe("passes");
});

test("UX-6d any and all combine conditions", () => {
  const values = { amount: 10, tax: 0 };
  const two: GuardConditionDraft[] = [
    amount(">", "50"),
    { ...amount("=", "0"), id: "c2", leftFieldId: "tax" },
  ];
  const kind = "condition" as const;
  expect(
    evaluateGuardPreview({
      kind,
      match: "any",
      requiredFieldId: "",
      conditions: two,
      values,
    }),
  ).toBe("fires");
  expect(
    evaluateGuardPreview({
      kind,
      match: "all",
      requiredFieldId: "",
      conditions: two,
      values,
    }),
  ).toBe("passes");
});

test("UX-6e empty and not-empty read the value alone", () => {
  const kind = "condition" as const;
  expect(
    evaluateGuardPreview({
      kind,
      ...base,
      conditions: [{ ...amount("empty", ""), leftFieldId: "note" }],
      values: { note: "" },
    }),
  ).toBe("fires");
});
