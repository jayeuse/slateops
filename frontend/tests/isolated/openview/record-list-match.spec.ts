import { expect, test } from "@playwright/test";
import type { OpenViewQueryDefinition } from "../../../src/components/systems/openview/adapters/views-api";
import {
  recordStaysInGroup,
  recordStaysInList,
} from "../../../src/components/systems/openview/domain/record-list-match";
import { emptyQuery } from "../../helpers/query-definitions";

const fieldId = "00000000-0000-4000-8000-000000000301";
const otherId = "00000000-0000-4000-8000-000000000302";

type Filter = OpenViewQueryDefinition["filters"][number];

const stays = (
  value: unknown,
  filter: Pick<Filter, "expectedType" | "operator" | "value">,
) =>
  recordStaysInList(
    { data: { [fieldId]: value }, isDeleted: false },
    emptyQuery({ filters: [{ fieldId, ...filter }] }),
  );

// The server's answer decides a list. A row leaves early only when the
// browser is certain; these are the pairs where the two can disagree.
for (const current of [
  { type: "text", operator: "contains", stored: "Pump", value: "pump" },
  { type: "text", operator: "prefix", stored: "Pump", value: "pu" },
  { type: "email", operator: "suffix", stored: "a@Site.co", value: "site.co" },
  { type: "email", operator: "eq", stored: "a@site.co", value: "A@site.co" },
  { type: "select", operator: "contains", stored: "opt_1", value: "Active" },
  { type: "user", operator: "eq", stored: otherId, value: "me" },
  { type: "decimal", operator: "eq", stored: "1.0", value: "1.00" },
  {
    type: "date",
    operator: "relative_date",
    stored: "2026-01-01",
    value: "today",
  },
  { type: "text", operator: "blank", stored: " ", value: null },
] as const) {
  test(`a row stays for ${current.type} ${current.operator} ${JSON.stringify(current.value)} on ${JSON.stringify(current.stored)}`, () => {
    expect(
      stays(current.stored, {
        expectedType: current.type,
        operator: current.operator,
        value: current.value,
      }),
    ).toBe(true);
  });
}

for (const current of [
  { type: "select", operator: "eq", stored: "former", value: "active" },
  { type: "select", operator: "neq", stored: "former", value: "former" },
  { type: "select", operator: "in", stored: "former", value: ["a", "b"] },
  { type: "boolean", operator: "eq", stored: false, value: true },
  { type: "text", operator: "contains", stored: "Pump", value: "valve" },
  { type: "text", operator: "not_blank", stored: null, value: null },
  { type: "user", operator: "eq", stored: null, value: "me" },
] as const) {
  test(`a row leaves for ${current.type} ${current.operator} ${JSON.stringify(current.value)} on ${JSON.stringify(current.stored)}`, () => {
    expect(
      stays(current.stored, {
        expectedType: current.type,
        operator: current.operator,
        value: current.value as Filter["value"],
      }),
    ).toBe(false);
  });
}

test("a condition on a field the row does not hold keeps the row", () => {
  const filter: Filter = {
    fieldId,
    expectedType: "select",
    operator: "eq",
    value: "active",
  };
  const row = { data: {}, isDeleted: false };
  expect(recordStaysInList(row, emptyQuery({ filters: [filter] }))).toBe(true);
  expect(
    recordStaysInList(
      row,
      emptyQuery({
        filters: [filter],
        columns: [{ fieldId, expectedType: "select" }],
      }),
    ),
  ).toBe(false);
});

test("any filter keeps a row while one condition holds or is not certain", () => {
  const filters: Filter[] = [
    { fieldId, expectedType: "select", operator: "eq", value: "active" },
    { fieldId: otherId, expectedType: "user", operator: "eq", value: "me" },
  ];
  const definition = emptyQuery({ logic: "or", filters });
  const row = (owner: string | null) => ({
    data: { [fieldId]: "former", [otherId]: owner },
    isDeleted: false,
  });
  expect(recordStaysInList(row(fieldId), definition)).toBe(true);
  expect(recordStaysInList(row(null), definition)).toBe(false);
});

test("a deleted record leaves a list of active records, and a restored one a list of deleted records", () => {
  const row = (isDeleted: boolean) => ({ data: {}, isDeleted });
  expect(recordStaysInList(row(true), emptyQuery({ deleted: "exclude" }))).toBe(
    false,
  );
  expect(recordStaysInList(row(false), emptyQuery({ deleted: "only" }))).toBe(
    false,
  );
  expect(recordStaysInList(row(true), emptyQuery({ deleted: "include" }))).toBe(
    true,
  );
});

test("a record leaves its group only when its group value certainly changed", () => {
  const choice = { fieldId, expectedType: "select" };
  const amount = { fieldId, expectedType: "decimal" };
  const row = (value: unknown) => ({ data: { [fieldId]: value } });
  const former = { kind: "value", value: "former" } as const;
  expect(recordStaysInGroup(row("former"), undefined, choice, former)).toBe(
    true,
  );
  expect(recordStaysInGroup(row("active"), undefined, choice, former)).toBe(
    false,
  );
  expect(recordStaysInGroup(row(null), undefined, choice, former)).toBe(false);
  expect(
    recordStaysInGroup(row(null), undefined, choice, { kind: "unspecified" }),
  ).toBe(true);
  const one = { kind: "value", value: "1.00" } as const;
  expect(recordStaysInGroup(row("1.0"), row("1.0"), amount, one)).toBe(true);
  expect(recordStaysInGroup(row("2.0"), row("1.0"), amount, one)).toBe(false);
});
