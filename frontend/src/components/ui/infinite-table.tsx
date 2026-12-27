"use client";

import { Fragment, useRef, type ComponentProps, type RefObject } from "react";

import {
  DataTableHeader,
  type DataTableColumn,
} from "@/components/ui/data-table";
import { TableBody, TableCell, TableRow } from "@/components/ui/table";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { cn } from "@/lib/utils";

/** The empty space that stands for the rows that are not drawn. */
export function TableSpacerRow({
  height,
  colSpan,
}: {
  height: number;
  colSpan: number;
}) {
  if (height <= 0) return null;
  return (
    <tr
      aria-hidden="true"
      role="presentation"
      data-spacer="true"
      className="border-0"
    >
      <td colSpan={colSpan} className="p-0" style={{ height }} />
    </tr>
  );
}

/** Desktop table of 40px rows that draws only the rows near the screen. */
export function InfiniteTable<Row>({
  label,
  columns,
  rows,
  getId,
  rowProps,
  total,
  totalIsCapped,
  retainedIds,
  scrollElement,
  scrollToIndexRef,
  onRenderedIdsChange,
}: {
  /** Accessible name of the table. */
  label: string;
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  getId: (row: Row) => string;
  rowProps: (
    row: Row,
  ) => Omit<ComponentProps<"tr">, "ref"> &
    Record<`data-${string}`, string | undefined>;
  total: number | null;
  totalIsCapped: boolean;
  retainedIds: readonly (string | null)[];
  scrollElement: HTMLElement | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
  onRenderedIdsChange?: (ids: string[]) => void;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const windowRows = useInfiniteRows({
    items: rows,
    getId,
    scrollElement,
    containerRef: bodyRef,
    rowSelector: "tr[data-index]",
    initialEstimate: 40,
    retainedIds,
    scrollToIndexRef,
    onRenderedIdsChange,
  });

  return (
    <table
      data-slot="table"
      aria-label={label}
      aria-rowcount={
        windowRows.virtualized
          ? totalIsCapped
            ? -1
            : (total ?? rows.length) + 1
          : undefined
      }
      className="w-full table-fixed caption-bottom text-sm"
      {...windowRows.focusProps}
    >
      <DataTableHeader columns={columns} />
      <TableBody ref={bodyRef}>
        {windowRows.virtualItems.map((item, position) => {
          const row = rows[item.index]!;
          const { className, ...extra } = rowProps(row);
          return (
            <Fragment key={item.key}>
              <TableSpacerRow
                height={windowRows.gapBefore(position)}
                colSpan={columns.length}
              />
              <TableRow
                {...extra}
                ref={windowRows.measureElement}
                data-index={item.index}
                aria-rowindex={
                  windowRows.virtualized ? item.index + 2 : undefined
                }
                className={cn(className, "h-10 scroll-mb-16 xl:scroll-mb-0")}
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
            </Fragment>
          );
        })}
        <TableSpacerRow height={windowRows.trailing} colSpan={columns.length} />
      </TableBody>
    </table>
  );
}
