"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";

import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import { TableCell, TableRow } from "@/components/ui/table";
import { useWorkspaceDisplayRegion } from "@/components/use-display-region";
import { apiErrorReference } from "@/lib/api-errors";
import { cn } from "@/lib/utils";

import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
} from "../../shared/components/filter-bar";
import {
  restoreWorksheet,
  type WorksheetSummary,
} from "../adapters/worksheets-api";
import {
  myWorksheetsOptions,
  worksheetKeys,
} from "../adapters/worksheet-queries";
import {
  cappedListWords,
  SheetAccess,
  SheetName,
  SheetTableRow,
  SheetsTable,
  sheetAnchorWords,
  sheetRowsWords,
  sheetShortDate,
} from "./sheet-display";
import { SheetTableSkeleton } from "./openview-sheet-skeletons";

// docs/specs/sheets.md P4 and Screens 7: the sheets a person owns and the
// sheets shared with them. Users read "sheet" only (P7).

type Show = "all" | "owned" | "shared" | "deleted";

const showOptions: { value: Show; label: string }[] = [
  { value: "all", label: "All" },
  { value: "owned", label: "Owned by me" },
  { value: "shared", label: "Shared with me" },
  { value: "deleted", label: "Deleted" },
];

/** When a deleted sheet was deleted; its last change is the fallback. */
function deletedOn(sheet: WorksheetSummary) {
  return sheet.deletedAt ?? sheet.updatedAt;
}

function RestoreButton({
  sheet,
  pending,
  onRestore,
}: {
  sheet: WorksheetSummary;
  pending: boolean;
  onRestore: (sheet: WorksheetSummary) => void;
}) {
  if (sheet.myLevel !== "owner") return null;
  return (
    <Button
      variant="outline"
      aria-label={`Restore ${sheet.title}`}
      aria-disabled={pending || undefined}
      onClick={() => {
        if (!pending) onRestore(sheet);
      }}
    >
      <RotateCcw aria-hidden="true" />
      Restore
    </Button>
  );
}

const liveColumns = [
  ["Sheet", "w-[24%]"],
  ["On record", "w-[22%]"],
  ["Owner", "w-[18%]"],
  ["Your access", "w-[14%]"],
  ["Rows", "w-[8%]"],
  ["Last change", "w-[14%]"],
] as const;

const deletedColumns = [
  ["Sheet", "w-[34%]"],
  ["On record", "w-[32%]"],
  ["Deleted", "w-[16%]"],
  ["Actions", "w-[18%]"],
] as const;

function TableSkeleton({ deleted }: { deleted: boolean }) {
  return deleted ? (
    <SheetTableSkeleton
      label="Sheets"
      columns={deletedColumns}
      cells={["name", "text", "text", "empty"]}
      grid="34fr 32fr 16fr 18fr"
    />
  ) : (
    <SheetTableSkeleton
      label="Sheets"
      columns={liveColumns}
      cells={["name", "text", "text", "text", "number", "text"]}
      grid="24fr 22fr 18fr 14fr 8fr 14fr"
    />
  );
}

export function MySheets() {
  const client = useQueryClient();
  const region = useWorkspaceDisplayRegion();
  const [show, setShow] = useState<Show>("all");
  const [showOpen, setShowOpen] = useState(false);
  const [search, setSearch] = useState("");
  const isDeleted = show === "deleted";
  const live = useQuery(myWorksheetsOptions("exclude"));
  const deleted = useQuery({
    ...myWorksheetsOptions("only"),
    enabled: isDeleted || showOpen,
  });
  const restore = useMutation({
    mutationFn: (sheet: WorksheetSummary) => restoreWorksheet(sheet.id),
    onSuccess: () => client.invalidateQueries({ queryKey: worksheetKeys.all }),
  });

  const needle = search.trim().toLocaleLowerCase();
  const lists = useMemo(() => {
    const matches = (sheet: WorksheetSummary) =>
      !needle || sheet.title.toLocaleLowerCase().includes(needle);
    const all = (live.data?.items ?? []).filter(matches);
    return {
      all,
      owned: all.filter((sheet) => sheet.myLevel === "owner"),
      shared: all.filter((sheet) => sheet.myLevel !== "owner"),
      deleted: (deleted.data?.items ?? []).filter(matches),
    };
  }, [live.data, deleted.data, needle]);

  const read = isDeleted ? deleted : live;
  const liveOk = live.data !== undefined && !live.isError;
  const deletedOk = deleted.data !== undefined && !deleted.isError;
  const liveComplete = liveOk && live.data.items.length >= live.data.total;
  const deletedComplete =
    deletedOk && deleted.data.items.length >= deleted.data.total;
  const counts: Record<Show, number | undefined> = {
    all: liveOk
      ? needle || liveComplete
        ? lists.all.length
        : live.data.total
      : undefined,
    owned: liveOk
      ? needle || liveComplete
        ? lists.owned.length
        : undefined
      : undefined,
    shared: liveOk
      ? needle || liveComplete
        ? lists.shared.length
        : undefined
      : undefined,
    deleted: deletedOk
      ? needle || deletedComplete
        ? lists.deleted.length
        : deleted.data.total
      : undefined,
  };
  const showActive = show !== "all";
  const showSummary =
    showOptions.find((option) => option.value === show)?.label ?? "All";
  const total = isDeleted
    ? deletedOk
      ? deleted.data.total
      : undefined
    : !liveOk
      ? undefined
      : show === "all"
        ? live.data.total
        : !liveComplete
          ? undefined
          : live.data.items.filter((sheet) =>
              show === "owned"
                ? sheet.myLevel === "owner"
                : sheet.myLevel !== "owner",
            ).length;
  const rows = lists[show];
  const empty = !read.data
    ? null
    : rows.length > 0
      ? null
      : needle
        ? "No sheets match this search."
        : isDeleted
          ? "No deleted sheets."
          : "No sheets yet. Open a record and use New sheet in its Sheets tab.";

  return (
    <div className="flex min-w-0 flex-col gap-3 xl:min-h-0 xl:flex-1">
      <header className="min-w-0">
        <h1
          data-slot="page-title"
          className="text-2xl font-semibold tracking-tight sm:text-3xl"
        >
          My sheets
        </h1>
        <p className="text-muted-foreground mt-2 text-sm tabular-nums">
          {total === 0
            ? "Sheets you own and sheets shared with you show here."
            : total === undefined
              ? "Sheets you own and sheets shared with you"
              : `Sheets you own and sheets shared with you · ${total} ${total === 1 ? "sheet" : "sheets"}`}
        </p>
        {/* A list past one read's bound shows its newest sheets (N5). */}
        {read.data &&
        cappedListWords(read.data.items.length, read.data.total) ? (
          <p className="text-muted-foreground mt-1 text-sm tabular-nums">
            {cappedListWords(read.data.items.length, read.data.total)}
          </p>
        ) : null}
      </header>

      <FilterBar
        label="My sheets controls"
        search={{
          label: "Search sheets",
          placeholder: "Search sheets",
          maxLength: 100,
          value: search,
          onChange: setSearch,
        }}
        addFilter={null}
        onClearAll={
          showActive && search.trim() !== ""
            ? () => {
                setShowOpen(false);
                setShow("all");
                setSearch("");
              }
            : null
        }
      >
        <FilterChip
          label="Show"
          summary={showSummary}
          active={showActive}
          open={showOpen}
          onOpenChange={setShowOpen}
          onRemove={
            showActive
              ? () => {
                  setShowOpen(false);
                  setShow("all");
                }
              : undefined
          }
        >
          <ChoiceFilterList
            idPrefix="my-sheets-show"
            mode="single"
            availableHeight
            ariaLabel="Show"
            selectedIds={[show]}
            options={showOptions.map((option) => ({
              id: option.value,
              label: option.label,
              count: counts[option.value],
            }))}
            onSelect={(optionId) => {
              const next = showOptions.find(
                (option) => option.value === optionId,
              );
              if (next) setShow(next.value);
            }}
          />
        </FilterChip>
      </FilterBar>

      {restore.isError ? (
        <Alert
          variant="destructive"
          reference={apiErrorReference(restore.error)}
          className="flex flex-wrap items-center gap-x-4 gap-y-2"
        >
          <p className="min-w-0 flex-1">The sheet could not be restored.</p>
        </Alert>
      ) : null}

      {read.isError ? (
        <ReadError
          message="Your sheets could not be loaded."
          reference={apiErrorReference(read.error)}
          retrying={read.isFetching}
          onRetry={() => void read.refetch()}
        />
      ) : (
        <section
          aria-label="Sheets"
          className="bg-card shadow-card rounded-container flex min-w-0 flex-col overflow-hidden border xl:min-h-0 xl:flex-1"
        >
          <LoadingRegion
            loading={read.isPending}
            label="Loading your sheets…"
            skeleton={<TableSkeleton deleted={isDeleted} />}
            className="min-h-0 flex-1 overflow-auto"
          >
            <div className="hidden md:block">
              <SheetsTable
                label="My sheets"
                columns={isDeleted ? deletedColumns : liveColumns}
                empty={empty}
              >
                {rows.map((sheet) =>
                  isDeleted ? (
                    <TableRow key={sheet.id} className="h-11">
                      <TableCell className="truncate px-4">
                        <SheetName sheet={sheet} link={false} />
                      </TableCell>
                      <TableCell className="truncate px-4">
                        {sheetAnchorWords(sheet)}
                      </TableCell>
                      <TableCell className="px-4 tabular-nums">
                        <time dateTime={deletedOn(sheet)}>
                          {sheetShortDate(deletedOn(sheet), region)}
                        </time>
                      </TableCell>
                      <TableCell className="px-4 text-right">
                        <RestoreButton
                          sheet={sheet}
                          pending={restore.isPending}
                          onRestore={restore.mutate}
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    <SheetTableRow
                      key={sheet.id}
                      sheet={sheet}
                      region={region}
                      anchor
                    />
                  ),
                )}
              </SheetsTable>
            </div>
            <ul
              aria-label="My sheets"
              className="divide-border divide-y md:hidden"
            >
              {empty ? (
                <li className="text-muted-foreground px-4 py-4 text-sm">
                  {empty}
                </li>
              ) : (
                rows.map((sheet) => (
                  <li
                    key={sheet.id}
                    className={cn(
                      "relative grid min-h-15 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2",
                      !isDeleted && "hover:bg-tint-hover",
                    )}
                  >
                    <SheetName sheet={sheet} link={!isDeleted} />
                    <span className="row-span-2 justify-self-end text-sm">
                      {isDeleted ? (
                        <RestoreButton
                          sheet={sheet}
                          pending={restore.isPending}
                          onRestore={restore.mutate}
                        />
                      ) : (
                        <SheetAccess sheet={sheet} />
                      )}
                    </span>
                    <span className="text-muted-foreground truncate text-xs tabular-nums">
                      {isDeleted
                        ? `Deleted ${sheetShortDate(deletedOn(sheet), region)} · ${sheetAnchorWords(sheet)}`
                        : `${sheetAnchorWords(sheet)} · ${sheetRowsWords(sheet.liveRowCount)} · ${sheetShortDate(sheet.updatedAt, region)}`}
                    </span>
                  </li>
                ))
              )}
            </ul>
          </LoadingRegion>
        </section>
      )}
    </div>
  );
}
