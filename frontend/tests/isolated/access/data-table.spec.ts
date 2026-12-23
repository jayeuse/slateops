import { expect, test } from "@playwright/test";

import {
  DataTable,
  DataTableCard,
  DataTableHeader,
  dataTableHeadClassName,
  type DataTableColumn,
} from "../../../src/components/ui/data-table";
import { Table } from "../../../src/components/ui/table";
import { staticMarkup } from "../sandbox/static-markup";

type SampleRow = { id: string; name: string; role: string };

const columns: readonly DataTableColumn<SampleRow>[] = [
  { id: "name", header: "Name", cell: (row) => row.name },
  { id: "role", header: "Role", width: "w-36", cell: (row) => row.role },
];

const rows: readonly SampleRow[] = [
  { id: "r1", name: "Ana", role: "Member" },
  { id: "r2", name: "Ben", role: "Administrator" },
];

test("DataTableCard forwards div attributes and replaces overflow-hidden with overflow-clip", () => {
  const html = staticMarkup(DataTableCard, {
    id: "jobs-card",
    className: "manage-fill overflow-clip",
    children: "Body",
  });
  expect(html).toContain('id="jobs-card"');
  expect(html).toContain("manage-fill");
  expect(html).toContain("overflow-clip");
  expect(html).not.toContain("overflow-hidden");
  expect(html).toContain("rounded-container");
});

test("DataTable renders accessible name, colgroup widths, theme head hooks, and selected row state", () => {
  const html = staticMarkup(DataTable<SampleRow>, {
    label: "Sample people",
    columns,
    rows,
    rowKey: (row) => row.id,
    rowProps: (row) => ({
      "data-state": row.id === "r2" ? "selected" : undefined,
      className: "custom-row",
    }),
  });
  expect(html).toContain('aria-label="Sample people"');
  expect(html).toContain('data-slot="table-container"');
  expect(html).toContain('<colgroup><col/><col class="w-36"/></colgroup>');
  expect(html.match(/data-slot="table-head"/g)).toHaveLength(2);
  expect(html).toContain(dataTableHeadClassName);
  expect(html.match(/data-state="selected"/g)).toHaveLength(1);
  expect(html).toContain("custom-row");
  expect(html).toContain("Ana");
  expect(html).toContain("Administrator");
});

test("DataTableHeader renders colgroup and header cells without a table body for skeletons", () => {
  const html = staticMarkup(
    () =>
      Table({
        "aria-label": "Loading people",
        className: "hidden table-fixed md:table",
        children: DataTableHeader({ columns }),
      }),
    {},
  );
  expect(html).toContain('aria-label="Loading people"');
  expect(html).toContain('<colgroup><col/><col class="w-36"/></colgroup>');
  expect(html).toContain('data-slot="table-header"');
  expect(html).toContain('data-slot="table-head"');
  expect(html).not.toContain("<tbody");
});
