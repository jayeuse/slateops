"use client";

import type { ReactNode, Ref, RefObject } from "react";
import { Fragment, useRef } from "react";
import { ChevronRight, Info } from "lucide-react";

import { Button } from "@/components/ui/button";
import { dataTableHeadClassName } from "@/components/ui/data-table";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import { cn } from "@/lib/utils";

import {
  openRowClassName,
  tintRowClassName,
} from "../../shared/components/row-open-button";
import { PersonAvatar } from "@/components/person-avatar";
import type { ManageAuditLog } from "../adapters/audit-api";
import {
  AUDIT_SENTENCE_SEPARATOR,
  auditSentence,
  auditSentenceName,
  type AuditFieldNames,
  type AuditKnownNames,
  type AuditListEntry,
} from "../domain/audit-rules";
import { StatusDot, type StatusTone } from "@/components/ui/status-word";

/** The words a row shows; the parent formats time and names the area. */
export type AuditRowText = {
  person: string;
  time: string;
  /** The time with seconds, for the row's unique accessible name. */
  exactTime: string;
  area: string;
};

const dotTone: Record<ManageAuditLog["action"], StatusTone> = {
  create: "flow",
  update: "action",
  delete: "danger",
};

const getAuditEntryId = (entry: AuditListEntry) =>
  entry.kind === "system" ? "__system" : entry.log.id;

function Sentence({
  log,
  fieldNames,
  names,
}: {
  log: ManageAuditLog;
  fieldNames: AuditFieldNames;
  names: AuditKnownNames;
}) {
  const { verb, fields, target } = auditSentence(log, fieldNames, names);
  return (
    // Below 1280px the sentence wraps, so the dot sits on its first line.
    <span className="flex min-w-0 items-start gap-2 xl:items-center">
      <span className="flex h-lh shrink-0 items-center xl:h-auto">
        <StatusDot tone={dotTone[log.action]} />
      </span>
      {/* Below 1280px the sentence wraps, as on Security events (MD19). */}
      <span className="min-w-0 break-words xl:truncate">
        <b className="font-medium">{verb}</b>
        {fields ? (
          <>
            {" "}
            <span className="text-muted-foreground">{fields}</span>
          </>
        ) : null}
        <span className="text-muted-foreground">
          {AUDIT_SENTENCE_SEPARATOR}
        </span>
        <b className="font-medium">{target}</b>
      </span>
    </span>
  );
}

/**
 * The open control of one event: the sentence is its visible name, and the
 * person and time make the name unique; its hit area covers the row.
 */
function OpenEvent({
  log,
  text,
  fieldNames,
  names,
  onOpen,
}: {
  log: ManageAuditLog;
  text: AuditRowText;
  fieldNames: AuditFieldNames;
  names: AuditKnownNames;
  onOpen: (log: ManageAuditLog, opener: HTMLButtonElement) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`${auditSentenceName(log, fieldNames, names)}, ${text.person}, ${text.exactTime}`}
      className="focus-visible:outline-ring -mx-1 flex min-h-11 w-full min-w-0 scroll-mb-16 items-center rounded-md px-1 text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 xl:min-h-8 xl:scroll-mb-0"
      onClick={(event) => onOpen(log, event.currentTarget)}
    >
      <Sentence log={log} fieldNames={fieldNames} names={names} />
    </button>
  );
}

function FoldText({ count, shown }: { count: number; shown: boolean }) {
  return (
    <span>
      {count} system {count === 1 ? "event" : "events"}{" "}
      {shown ? "on this page" : "hidden on this page"}, such as read receipts.
    </span>
  );
}

function FoldToggle({
  shown,
  onToggle,
}: {
  shown: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="text-action-text px-2 text-sm"
      onClick={onToggle}
    >
      {shown ? "Hide" : "Show"}
      <span className="sr-only"> system events</span>
    </Button>
  );
}

type AuditRowsSharedProps = {
  entries: readonly AuditListEntry[];
  textFor: (log: ManageAuditLog) => AuditRowText;
  fieldNames: AuditFieldNames;
  names: AuditKnownNames;
  selectedId: string | null;
  onOpen: (log: ManageAuditLog, opener: HTMLButtonElement) => void;
  onToggleSystem: () => void;
  scrollElement: HTMLElement | null;
  pendingFocusId: string | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
  onRenderedIdsChange: (ids: string[]) => void;
  total: number;
  totalIsCapped: boolean;
};

function AuditTable({
  entries,
  textFor,
  fieldNames,
  names,
  selectedId,
  onOpen,
  onToggleSystem,
  scrollElement,
  pendingFocusId,
  scrollToIndexRef,
  onRenderedIdsChange,
  total,
  totalIsCapped,
}: AuditRowsSharedProps) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const windowRows = useInfiniteRows({
    items: entries,
    getId: getAuditEntryId,
    scrollElement,
    containerRef: bodyRef,
    rowSelector: "tr[data-index]",
    initialEstimate: 40,
    retainedIds: [selectedId, pendingFocusId],
    scrollToIndexRef,
    onRenderedIdsChange,
  });
  const hasSystemRow = entries.some((entry) => entry.kind === "system");
  return (
    <table
      data-slot="table"
      aria-label="Activity history table"
      aria-rowcount={
        windowRows.virtualized
          ? totalIsCapped
            ? -1
            : Math.max(total + (hasSystemRow ? 1 : 0), entries.length) + 1
          : undefined
      }
      className="w-full table-fixed caption-bottom text-sm"
      {...windowRows.focusProps}
    >
      <colgroup>
        <col className="w-44" />
        <col className="w-48" />
        <col />
        <col className="w-44" />
      </colgroup>
      <TableHeader className="bg-card sticky top-0 z-10">
        <TableRow className="hover:bg-transparent">
          {["When", "Person", "What happened", "Area"].map((head) => (
            <TableHead key={head} className={dataTableHeadClassName}>
              {head}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody ref={bodyRef}>
        {windowRows.virtualItems.map((item, position) => {
          const entry = entries[item.index]!;
          const gap = windowRows.gapBefore(position);
          return (
            <Fragment key={item.key}>
              {gap > 0 ? (
                <tr
                  aria-hidden="true"
                  role="presentation"
                  data-spacer="true"
                  className="border-0"
                >
                  <td colSpan={4} className="p-0" style={{ height: gap }} />
                </tr>
              ) : null}
              {entry.kind === "system" ? (
                <TableRow
                  ref={windowRows.measureElement}
                  data-index={item.index}
                  data-audit-system-row="true"
                  aria-rowindex={
                    windowRows.virtualized ? item.index + 2 : undefined
                  }
                  className="hover:bg-transparent"
                >
                  <TableCell
                    colSpan={4}
                    className="text-muted-foreground h-10 px-3 py-0 text-sm"
                  >
                    <span className="flex items-center gap-2">
                      <Info aria-hidden="true" className="size-4 shrink-0" />
                      <FoldText count={entry.count} shown={entry.shown} />
                      <FoldToggle
                        shown={entry.shown}
                        onToggle={onToggleSystem}
                      />
                    </span>
                  </TableCell>
                </TableRow>
              ) : (
                (() => {
                  const { log } = entry;
                  const text = textFor(log);
                  return (
                    <TableRow
                      ref={windowRows.measureElement}
                      data-index={item.index}
                      data-audit-id={log.id}
                      aria-rowindex={
                        windowRows.virtualized ? item.index + 2 : undefined
                      }
                      data-state={
                        log.id === selectedId ? "selected" : undefined
                      }
                      className={cn(openRowClassName, tintRowClassName, "h-10")}
                    >
                      <TableCell className="text-muted-foreground h-10 truncate px-3 py-0 tabular-nums">
                        <time dateTime={log.created_at}>{text.time}</time>
                      </TableCell>
                      <TableCell className="h-10 px-3 py-0">
                        <span className="flex min-w-0 items-center gap-2">
                          <PersonAvatar
                            id={log.performed_by}
                            name={log.actor_name?.trim() ?? ""}
                            avatarUrl={null}
                            size={24}
                          />
                          <span className="truncate">{text.person}</span>
                        </span>
                      </TableCell>
                      <TableCell className="h-10 overflow-hidden px-3 py-0">
                        <OpenEvent
                          log={log}
                          text={text}
                          fieldNames={fieldNames}
                          names={names}
                          onOpen={onOpen}
                        />
                      </TableCell>
                      <TableCell className="text-muted-foreground h-10 px-3 py-0">
                        <span className="flex min-w-0 items-center justify-between gap-2">
                          <span className="truncate">{text.area}</span>
                          <ChevronRight
                            aria-hidden="true"
                            className="size-4 shrink-0 opacity-60"
                          />
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })()
              )}
            </Fragment>
          );
        })}
        {windowRows.trailing > 0 ? (
          <tr
            aria-hidden="true"
            role="presentation"
            data-spacer="true"
            className="border-0"
          >
            <td
              colSpan={4}
              className="p-0"
              style={{ height: windowRows.trailing }}
            />
          </tr>
        ) : null}
      </TableBody>
    </table>
  );
}

function AuditList({
  entries,
  textFor,
  fieldNames,
  names,
  selectedId,
  onOpen,
  onToggleSystem,
  scrollElement,
  pendingFocusId,
  scrollToIndexRef,
  onRenderedIdsChange,
}: AuditRowsSharedProps) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLUListElement>(null);
  const windowRows = useInfiniteRows({
    items: entries,
    getId: getAuditEntryId,
    scrollElement,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: 56,
    retainedIds: [selectedId, pendingFocusId],
    scrollToIndexRef,
    onRenderedIdsChange,
  });
  return (
    <ul
      ref={listRef}
      aria-label="Activity history"
      className={cn(
        "min-w-0",
        windowRows.virtualized ? "relative" : "divide-border divide-y",
      )}
      style={
        windowRows.virtualized ? { height: windowRows.totalSize } : undefined
      }
      {...windowRows.focusProps}
    >
      {windowRows.virtualItems.map((item) => {
        const entry = entries[item.index]!;
        const virtualStyle = windowRows.virtualized
          ? {
              transform: `translateY(${item.start - windowRows.margin}px)`,
            }
          : undefined;
        return entry.kind === "system" ? (
          <li
            key={item.key}
            ref={windowRows.measureElement}
            data-index={item.index}
            data-audit-system-row="true"
            style={virtualStyle}
            className={cn(
              "text-muted-foreground flex min-h-14 items-center gap-2 px-3 py-2 text-sm",
              windowRows.virtualized &&
                "border-border absolute top-0 left-0 w-full border-b",
            )}
          >
            <Info aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <FoldText count={entry.count} shown={entry.shown} />
            </span>
            <FoldToggle shown={entry.shown} onToggle={onToggleSystem} />
          </li>
        ) : (
          (() => {
            const { log } = entry;
            const text = textFor(log);
            return (
              <li
                key={item.key}
                ref={windowRows.measureElement}
                data-index={item.index}
                data-audit-id={log.id}
                data-state={log.id === selectedId ? "selected" : undefined}
                style={virtualStyle}
                className={cn(
                  openRowClassName,
                  tintRowClassName,
                  "flex min-h-14 min-w-0 scroll-mb-16 flex-col justify-center gap-1 px-3 py-2",
                  windowRows.virtualized &&
                    "border-border absolute top-0 left-0 w-full border-b",
                )}
              >
                <span className="flex min-w-0 items-center justify-between gap-3">
                  <OpenEvent
                    log={log}
                    text={text}
                    fieldNames={fieldNames}
                    names={names}
                    onOpen={onOpen}
                  />
                  <time
                    dateTime={log.created_at}
                    className="text-muted-foreground shrink-0 text-xs tabular-nums"
                  >
                    {text.time}
                  </time>
                </span>
                <span className="text-muted-foreground truncate pl-4 text-xs">
                  {text.person} · {text.area}
                </span>
              </li>
            );
          })()
        );
      })}
    </ul>
  );
}

/**
 * Activity rows (MD6): from 1280px a virtualized table of 40px one-line rows
 * (when, person, what happened, area) whose whole row opens the event; below
 * 1280px a virtualized list of two-line rows, because the table cut what
 * happened at 1024 (MD19). This page's system events fold into one row.
 */
export function AuditRows({
  entries,
  textFor,
  fieldNames,
  names,
  selectedId,
  onOpen,
  onToggleSystem,
  end,
  scrollRef,
  desktop,
  scrollElement,
  pendingFocusId,
  scrollToIndexRef,
  onRenderedIdsChange,
  total,
  totalIsCapped,
}: {
  entries: readonly AuditListEntry[];
  textFor: (log: ManageAuditLog) => AuditRowText;
  fieldNames: AuditFieldNames;
  names: AuditKnownNames;
  selectedId: string | null;
  onOpen: (log: ManageAuditLog, opener: HTMLButtonElement) => void;
  onToggleSystem: () => void;
  end?: ReactNode;
  scrollRef?: Ref<HTMLDivElement>;
  desktop: boolean;
  scrollElement: HTMLElement | null;
  pendingFocusId: string | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
  onRenderedIdsChange: (ids: string[]) => void;
  total: number;
  totalIsCapped: boolean;
}) {
  const shared: AuditRowsSharedProps = {
    entries,
    textFor,
    fieldNames,
    names,
    selectedId,
    onOpen,
    onToggleSystem,
    scrollElement,
    pendingFocusId,
    scrollToIndexRef,
    onRenderedIdsChange,
    total,
    totalIsCapped,
  };
  return (
    <div ref={scrollRef} className="manage-scroll min-w-0">
      {desktop ? <AuditTable {...shared} /> : <AuditList {...shared} />}
      {end}
    </div>
  );
}
