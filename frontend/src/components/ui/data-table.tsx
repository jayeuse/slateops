import type { ComponentProps, ReactNode } from "react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

/** Header cell classes shared by DataTable and custom-row tables. */
export const dataTableHeadClassName = "text-muted-foreground h-9 px-3 text-xs";

export type DataTableHeaderColumn = {
  id: string;
  header: string;
  /** Fixed width class from the Tailwind scale; omitting lets one column fill the rest. */
  width?: string;
};

export type DataTableColumn<Row> = DataTableHeaderColumn & {
  cell: (row: Row) => ReactNode;
};

export type DataTableRowProps = {
  className?: string;
  "data-state"?: "selected";
};

/** Card frame shared by the Access and Manage list tables and their skeletons. */
export function DataTableCard({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "bg-card border-card-edge shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border",
        className,
      )}
      {...props}
    />
  );
}

/** Colgroup and header row shared by DataTable and desktop table skeletons. */
export function DataTableHeader({
  columns,
}: {
  columns: readonly DataTableHeaderColumn[];
}) {
  return (
    <>
      <colgroup>
        {columns.map((column) => (
          <col key={column.id} className={column.width} />
        ))}
      </colgroup>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {columns.map((column) => (
            <TableHead key={column.id} className={dataTableHeadClassName}>
              {column.header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
    </>
  );
}

/** Fixed-layout desktop table with shared column widths, header row, and 40px rows. */
export function DataTable<Row>({
  label,
  columns,
  rows,
  rowKey,
  rowProps,
}: {
  /** Accessible name of the table. */
  label: string;
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  rowProps?: (row: Row) => DataTableRowProps;
}) {
  return (
    <Table aria-label={label} className="table-fixed">
      <DataTableHeader columns={columns} />
      <TableBody>
        {rows.map((row) => {
          const extra = rowProps?.(row);
          return (
            <TableRow
              key={rowKey(row)}
              data-state={extra?.["data-state"]}
              className={cn(extra?.className, "h-10")}
            >
              {columns.map((column) => (
                <TableCell
                  key={column.id}
                  className="h-10 overflow-hidden px-3 py-0 align-middle whitespace-nowrap"
                >
                  {column.cell(row)}
                </TableCell>
              ))}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
