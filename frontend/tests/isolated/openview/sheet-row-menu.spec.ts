import { expect, test } from "@playwright/test";

import type {
  WorksheetRow,
  WorksheetStructure,
} from "../../../src/components/systems/openview/adapters/worksheets-api";
import { gridColumns } from "../../../src/components/systems/openview/domain/sheet-grid";
import {
  INSERT_ORDER_REASON,
  INSERT_PRIOR_REASON,
  insertRowPlace,
  rowCopyText,
  sheetRowMenu,
  type SheetRowMenuContext,
} from "../../../src/components/systems/openview/domain/sheet-row-menu";

// Break: a reader sees an edit action, an insert lands at the wrong place or
// stays on under a sort or search, or Copy row loses a cell.

const rowId = (n: number) =>
  `00000000-0000-4000-8000-${String(700000 + n).padStart(12, "0")}`;

function row(n: number, cells: WorksheetRow["cells"] = {}): WorksheetRow {
  return {
    id: rowId(n),
    revision: 1,
    etag: `"${rowId(n)}:1"`,
    position: n,
    cells,
  };
}

const structure: WorksheetStructure = {
  structureVersion: 1,
  nextColumnSeq: 6,
  columns: [
    {
      key: "c1",
      name: "Student",
      type: "link",
      link: { moduleId: "00000000-0000-4000-8000-000000000a01" },
    },
    {
      key: "c2",
      name: "Student number",
      type: "lookup",
      lookup: {
        linkKey: "c1",
        fieldId: "00000000-0000-4000-8000-000000000a02",
      },
    },
    { key: "c3", name: "Quiz 1", type: "int" },
    {
      key: "c4",
      name: "Remarks",
      type: "select",
      select: {
        options: [
          { id: "o1", label: "Passed" },
          { id: "o2", label: "Failed" },
        ],
      },
    },
    { key: "c5", name: "Notes", type: "text" },
  ],
  groups: [],
  totals: {},
};

const columns = gridColumns(structure);
const format = { locale: "en-US", timezone: "UTC" };

function context(
  overrides: Partial<SheetRowMenuContext> = {},
): SheetRowMenuContext {
  return {
    row: row(2),
    index: 2,
    canEdit: true,
    inSheetOrder: true,
    priorRow: row(1),
    ...overrides,
  };
}

test("an editor's row menu lists the inserts, Copy row, then Delete row after a line", () => {
  expect(sheetRowMenu(context())).toEqual([
    {
      id: "insert-above",
      label: "Insert row above",
      reason: null,
      separated: false,
    },
    {
      id: "insert-below",
      label: "Insert row below",
      reason: null,
      separated: false,
    },
    { id: "copy-row", label: "Copy row", reason: null, separated: false },
    {
      id: "delete-row",
      label: "Delete row",
      reason: null,
      separated: true,
    },
  ]);
});

test("a viewer's row menu has only Copy row", () => {
  expect(
    sheetRowMenu(context({ canEdit: false })).map(({ id, separated }) => [
      id,
      separated,
    ]),
  ).toEqual([["copy-row", false]]);
});

test("row places: the top row inserts at the top, others after their row", () => {
  expect(
    insertRowPlace(
      context({ row: row(0), index: 0, priorRow: undefined }),
      "above",
    ),
  ).toEqual({ afterRowId: null });
  expect(insertRowPlace(context(), "above")).toEqual({
    afterRowId: rowId(1),
  });
  expect(insertRowPlace(context(), "below")).toEqual({
    afterRowId: rowId(2),
  });
});

test("sort or search turns both inserts off with a reason; a missing prior row turns the top insert off", () => {
  const sorted = sheetRowMenu(context({ inSheetOrder: false }));
  expect(sorted.filter(({ id }) => id.startsWith("insert-"))).toEqual([
    {
      id: "insert-above",
      label: "Insert row above",
      reason: INSERT_ORDER_REASON,
      separated: false,
    },
    {
      id: "insert-below",
      label: "Insert row below",
      reason: INSERT_ORDER_REASON,
      separated: false,
    },
  ]);
  expect(sorted.find(({ id }) => id === "copy-row")?.reason).toBeNull();
  expect(sorted.find(({ id }) => id === "delete-row")?.reason).toBeNull();
  const unloaded = sheetRowMenu(context({ priorRow: undefined }));
  expect(unloaded[0]).toMatchObject({
    id: "insert-above",
    reason: INSERT_PRIOR_REASON,
  });
  expect(unloaded[1]).toMatchObject({ id: "insert-below", reason: null });
});

test("Copy row joins the cells the grid shows with tabs, and no access is blank", () => {
  const source = row(2, {
    c1: { link: { record_id: rowId(9), label: "Carlo Reyes" } },
    c2: { state: "no_access" },
    c3: { value: 12 },
    c4: { value: "o2" },
    c5: { value: null },
  });
  expect(rowCopyText(source, columns, format)).toBe(
    "Carlo Reyes\t\t12\tFailed\t",
  );
  const other = row(3, {
    c1: { state: "deleted" },
    c3: { value: null, error: "division_by_zero" },
  });
  expect(rowCopyText(other, columns, format)).toBe(
    "Deleted record\t\tDivision by zero\t\t",
  );
});

test("Copy row gives a person's name, and a tab or line break in a cell stays inside that cell", () => {
  const people = gridColumns({
    ...structure,
    columns: [
      { key: "c6", name: "Adviser", type: "user" },
      { key: "c7", name: "Remarks", type: "long_text" },
    ],
  });
  expect(
    rowCopyText(
      row(4, {
        c6: { value: rowId(8) },
        c7: { value: "First line\r\nSecond\tpart" },
      }),
      people,
      format,
      (id) => (id === rowId(8) ? "Dana Cruz" : "Person"),
    ),
  ).toBe("Dana Cruz\tFirst line Second part");
});
