import { expect, test } from "@playwright/test";

import type { OpenViewDataSourceField } from "../../../src/components/systems/openview/adapters/views-schemas";
import {
  linkSentence,
  linkSentenceParts,
  linkUsedByCalculatedFields,
  linkWhereItShows,
  linkWhereItShowsParts,
} from "../../../src/components/systems/openview/domain/link-words";

const moduleId = "00000000-0000-4000-8000-000000000a01";
const linkId = "00000000-0000-4000-8000-000000000e01";
const otherLinkId = "00000000-0000-4000-8000-000000000e02";
const salaryId = "00000000-0000-4000-8000-000000000f01";
const remainingId = "00000000-0000-4000-8000-000000000f02";
const countId = "00000000-0000-4000-8000-000000000f03";
const lookupId = "00000000-0000-4000-8000-000000000f04";
const deletedCalcId = "00000000-0000-4000-8000-000000000f05";

function makeCalcField(
  id: string,
  name: string,
  expression: string,
  isDeleted = false,
): OpenViewDataSourceField & { isDeleted?: boolean } {
  return {
    id,
    moduleId,
    name,
    type: "calculated",
    required: false,
    position: 0,
    isDeleted,
    config: {
      expression,
      kind: "rollup",
      result_type: "decimal",
      repair: null,
    },
  };
}

test("AC-L2 linkSentence formats all four multiplicity combinations, plural module names, and missing targets", () => {
  const cases = [
    {
      multipleTargets: false,
      multipleSources: true,
      expected:
        "Each Paylist record picks one Receivable record. A Receivable record can have many Paylist records.",
    },
    {
      multipleTargets: false,
      multipleSources: false,
      expected:
        "Each Paylist record picks one Receivable record. A Receivable record can have one Paylist record.",
    },
    {
      multipleTargets: true,
      multipleSources: true,
      expected:
        "Each Paylist record picks several Receivable records. A Receivable record can have many Paylist records.",
    },
    {
      multipleTargets: true,
      multipleSources: false,
      expected:
        "Each Paylist record picks several Receivable records. A Receivable record can have one Paylist record.",
    },
  ] as const;

  for (const row of cases) {
    expect(
      linkSentence({
        sourceModuleName: "Paylist",
        targetModuleName: "Receivable",
        multipleTargets: row.multipleTargets,
        multipleSources: row.multipleSources,
      }),
    ).toBe(row.expected);
  }

  expect(
    linkSentence({
      sourceModuleName: "Sales Orders",
      targetModuleName: "Customers",
      multipleTargets: false,
      multipleSources: true,
    }),
  ).toBe(
    "Each Sales Orders record picks one Customers record. A Customers record can have many Sales Orders records.",
  );

  const missingTarget = linkSentenceParts({
    sourceModuleName: "Paylist",
    targetModuleName: null,
    multipleTargets: true,
    multipleSources: true,
  });
  expect(missingTarget.map((part) => part.text).join("")).toBe(
    "Each Paylist record picks several target module records. A target module record can have many Paylist records.",
  );
  expect(missingTarget.filter((part) => part.kind === "missing")).toEqual([
    { text: "target module", kind: "missing" },
    { text: "target module", kind: "missing" },
  ]);
});

test("AC-L2 linkWhereItShows follows the typed link name and shows a missing placeholder when blank", () => {
  expect(linkWhereItShows("Receivable", "Paylist")).toBe(
    "Where it shows: a Receivable picker on every Paylist record",
  );
  const blank = linkWhereItShowsParts("   ", "Paylist");
  expect(blank.map((part) => part.text).join("")).toBe(
    "Where it shows: a link name picker on every Paylist record",
  );
  expect(blank.filter((part) => part.kind === "missing")).toEqual([
    { text: "link name", kind: "missing" },
  ]);
});

test("AC-L2 linkUsedByCalculatedFields derives loaded calculated dependents without guessing", () => {
  const remaining = makeCalcField(
    remainingId,
    "Remaining",
    `SUM({l:${linkId}:in:${salaryId}})`,
  );
  const count = makeCalcField(
    countId,
    "Paylist count",
    `COUNT({l:${linkId}:in})`,
  );
  const lookup = makeCalcField(
    lookupId,
    "Receivable budget",
    `{l:${otherLinkId}:out:${salaryId}}`,
  );
  const deleted = makeCalcField(
    deletedCalcId,
    "Old total",
    `SUM({l:${linkId}:in:${salaryId}})`,
    true,
  );
  const nonCalc: OpenViewDataSourceField = {
    id: salaryId,
    moduleId,
    name: "Salary",
    type: "number",
    required: false,
    position: 0,
    config: {},
  };

  expect(
    linkUsedByCalculatedFields(linkId, [
      remaining,
      remaining,
      count,
      lookup,
      deleted,
      nonCalc,
    ]),
  ).toEqual(["Remaining", "Paylist count"]);

  expect(linkUsedByCalculatedFields(linkId, [lookup, nonCalc])).toEqual([]);
});
