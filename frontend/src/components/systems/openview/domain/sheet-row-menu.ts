import type { WorksheetRow } from "../adapters/worksheets-api";
import { cellView, type GridColumn, type GridFormat } from "./sheet-grid";

// A sheet row's menu (N17 menu 6): what each person may do with one row,
// where a new row goes, and the row as tab-separated text.

export type SheetRowMenuId =
  "insert-above" | "insert-below" | "copy-row" | "delete-row";

export type SheetRowMenuItem = {
  id: SheetRowMenuId;
  label: string;
  /** Why the action cannot run now, or null when it can. */
  reason: string | null;
  /** The item starts a new group after a line. */
  separated: boolean;
};

export type SheetRowInsertPlace = { afterRowId: string | null };

export type SheetRowMenuContext = {
  row: WorksheetRow;
  index: number;
  /** Owner or Edit. */
  canEdit: boolean;
  /** No search and no sort: the rows are in the sheet's own order. */
  inSheetOrder: boolean;
  /** The row just before this one, when its page is loaded. */
  priorRow: WorksheetRow | undefined;
};

export const INSERT_ORDER_REASON = "Switch to Sheet order to insert rows.";
export const INSERT_PRIOR_REASON = "The row above is not loaded yet.";

/**
 * A new row's place: after this row for "below", and after the row before it
 * for "above"; the top row inserts at the top with a null id.
 */
export function insertRowPlace(
  context: SheetRowMenuContext,
  where: "above" | "below",
): SheetRowInsertPlace | { reason: string } {
  if (!context.inSheetOrder) return { reason: INSERT_ORDER_REASON };
  if (where === "below") return { afterRowId: context.row.id };
  if (context.index === 0) return { afterRowId: null };
  if (!context.priorRow) return { reason: INSERT_PRIOR_REASON };
  return { afterRowId: context.priorRow.id };
}

/** A row's menu in order; edit actions are left out for a viewer. */
export function sheetRowMenu(context: SheetRowMenuContext): SheetRowMenuItem[] {
  const items: SheetRowMenuItem[] = [];
  if (context.canEdit) {
    for (const [id, label, where] of [
      ["insert-above", "Insert row above", "above"],
      ["insert-below", "Insert row below", "below"],
    ] as const) {
      const place = insertRowPlace(context, where);
      items.push({
        id,
        label,
        reason: "reason" in place ? place.reason : null,
        separated: false,
      });
    }
  }
  items.push({
    id: "copy-row",
    label: "Copy row",
    reason: null,
    separated: false,
  });
  if (context.canEdit)
    items.push({
      id: "delete-row",
      label: "Delete row",
      reason: null,
      separated: true,
    });
  return items;
}

/**
 * The row as one line of the cells the grid shows; no access is blank. Tabs
 * and line breaks inside a cell become a space, so a paste keeps one row.
 */
export function rowCopyText(
  row: WorksheetRow,
  columns: readonly GridColumn[],
  format: GridFormat,
  personName: (id: string) => string = (id) => id,
): string {
  return columns
    .map((column) => {
      const view = cellView(column, row.cells[column.key], format);
      switch (view.kind) {
        case "blank":
          return "";
        case "link":
          return view.label;
        case "value":
          return column.type === "user" ? personName(view.text) : view.text;
        case "unlinked":
          return view.text;
        case "state":
          return view.state === "no_access" ? "" : view.words;
        case "error":
          return view.words;
      }
    })
    .map((text) => text.replace(/[\t\r\n]+/g, " "))
    .join("\t");
}
