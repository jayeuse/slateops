"use client";

import { Check, ChevronDown, Download, Maximize2, Printer } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  apiErrorMessage,
  apiErrorReference,
  type ApiErrorText,
} from "@/lib/api-errors";
import type { WorkspaceRegion } from "@/lib/date-time";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DialogFrameHeader } from "@/components/ui/dialog-frame";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadingRegion } from "@/components/ui/loading-region";
import { ReportCopySkeleton } from "./openview-sheet-skeletons";
import {
  downloadOpenViewReportRunCsv,
  getOpenViewReportRun,
  listOpenViewReportRuns,
  type OpenViewReport,
  type OpenViewReportRun,
} from "../adapters/reports-api";
import { reportCopiesOptions, reportKeys } from "../adapters/report-queries";
import type { OpenViewPage } from "../adapters/views-api";
import { recordListDenial } from "../adapters/openview-queries";
import { copyFromCsv, type ReportCopyTable } from "../domain/report-copy";
import { copyDate } from "../domain/report-words";
import { useNarrowScreen } from "./live-record-results";
import { listTotalText } from "@/lib/list-pagination";
import { saveFile } from "@/lib/save-file";
import { PANEL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";
import { ApiError } from "@/lib/api";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";

/** Rows a copy shows on the page; Print and CSV keep every row. */
const COPY_ROW_LIMIT = 500;

type CopyRead =
  | { runId: string; status: "loading" }
  | { runId: string; status: "failed"; message: string; reference?: string }
  | {
      runId: string;
      status: "ready";
      csv: string;
      filename: string;
      table: ReportCopyTable;
    };

function rowsWords(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "row" : "rows"}`;
}

/** Print lays the copy out as a table with its headings, every row. */
function printCopy(printWindow: Window, csv: string, title: string): void {
  const page = printWindow.document;
  page.title = title;
  const table = copyFromCsv(csv, Number.MAX_SAFE_INTEGER);
  const cell = (tag: "th" | "td", text: string, span = 1) => {
    const element = page.createElement(tag);
    element.textContent = text;
    if (span > 1) element.colSpan = span;
    return element;
  };
  const heading = page.createElement("h1");
  heading.textContent = title;
  const grid = page.createElement("table");
  const head = page.createElement("thead");
  const headRow = page.createElement("tr");
  headRow.append(...table.headings.map((text) => cell("th", text)));
  head.append(headRow);
  const body = page.createElement("tbody");
  for (const row of table.rows) {
    const line = page.createElement("tr");
    if (row.kind === "summary")
      line.append(cell("td", row.cells[0] ?? "", table.headings.length));
    else line.append(...row.cells.map((text) => cell("td", text)));
    body.append(line);
  }
  grid.append(head, body);
  const style = page.createElement("style");
  style.textContent =
    "body{font:12px system-ui,sans-serif}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top}";
  page.head.append(style);
  page.body.append(heading, grid);
  printWindow.focus();
  printWindow.print();
}

function CopySkeleton() {
  return <ReportCopySkeleton />;
}

function CopyRows({
  label,
  read,
  narrow,
  onRetry,
}: {
  label: string;
  read: CopyRead | null;
  /** Phones: each row as label and value lines, so nothing scrolls sideways. */
  narrow: boolean;
  onRetry: () => void;
}) {
  return (
    <LoadingRegion
      loading={!read || read.status === "loading"}
      label="Loading the copy…"
      skeleton={<CopySkeleton />}
    >
      {read?.status === "failed" ? (
        <div className="p-4">
          <ReadError
            message={read.message}
            reference={read.reference}
            onRetry={onRetry}
          />
        </div>
      ) : read?.status === "ready" ? (
        <CopyTable label={label} table={read.table} narrow={narrow} />
      ) : null}
    </LoadingRegion>
  );
}

function CopyTable({
  label,
  table,
  narrow,
}: {
  label: string;
  table: ReportCopyTable;
  narrow: boolean;
}) {
  // A copy's rows have no ids; their order is the copy itself.
  const rows = narrow ? (
    <ul aria-label={label} className="divide-border divide-y">
      {table.rows.map((row, index) =>
        row.kind === "summary" ? (
          <li
            key={index}
            className="text-muted-foreground px-5 py-3 text-sm font-medium"
          >
            {row.cells[0]}
          </li>
        ) : (
          <li key={index} className="px-5 py-3">
            <dl className="grid gap-x-3 gap-y-1 text-sm">
              {row.cells.map((cell, column) => (
                <div key={column} className="min-w-0">
                  <dt className="text-muted-foreground text-xs">
                    {table.headings[column]}
                  </dt>
                  <dd className="break-words">{cell}</dd>
                </div>
              ))}
            </dl>
          </li>
        ),
      )}
    </ul>
  ) : (
    <table aria-label={label} className="w-full border-collapse text-sm">
      <thead>
        <tr>
          {table.headings.map((heading, index) => (
            <th
              key={`${index}:${heading}`}
              scope="col"
              data-slot="table-head"
              className="bg-card text-muted-foreground sticky top-0 z-[1] h-9 px-4 text-left text-xs font-medium whitespace-nowrap shadow-[inset_0_-1px_0_var(--border)]"
            >
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody data-slot="table-body">
        {table.rows.map((row, index) =>
          row.kind === "summary" ? (
            <tr key={index} data-slot="table-row" className="border-b">
              <td
                data-slot="table-cell"
                colSpan={table.headings.length || 1}
                className="text-muted-foreground h-10 px-4 font-medium"
              >
                {row.cells[0]}
              </td>
            </tr>
          ) : (
            <tr key={index} data-slot="table-row" className="border-b">
              {row.cells.map((cell, column) => (
                <td
                  key={column}
                  data-slot="table-cell"
                  title={cell}
                  className="h-10 max-w-80 px-4 py-2 align-top"
                >
                  {/* Two lines at most; the whole text is in the title. */}
                  <span className="line-clamp-2 whitespace-normal">{cell}</span>
                </td>
              ))}
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
  return (
    <>
      {rows}
      {table.shown < table.total ? (
        <p className="text-muted-foreground px-4 py-3 text-sm">
          {table.shown.toLocaleString("en-US")} of{" "}
          {table.total.toLocaleString("en-US")} rows · CSV has all
        </p>
      ) : null}
    </>
  );
}

type ReportCopyPanelProps = {
  report: OpenViewReport;
  /** The cached latest copies (newest first) and their count. */
  copies: OpenViewPage<OpenViewReportRun> | undefined;
  copiesPending: boolean;
  copiesFailed: boolean;
  /** The error of the copies query so refusals on page 1 clear every row. */
  copiesError?: unknown;
  /** Positive stamp for the current copies read (`readStamp(copies)`). */
  copiesReadAt?: number;
  /** The failed copies read's request ID, shown as its error reference. */
  copiesReference?: string;
  onRetryCopies: () => void;
  /** The copy the address names; without one the latest copy shows. */
  copyId: string | undefined;
  region: WorkspaceRegion | undefined;
  onSelectCopy: (copyId: string) => void;
};

/**
 * The copy itself (DC5): a bar that names it ("Copy of Mon, Oct 20 at 8:00
 * AM · 142 rows · as they were then"), Older copies, Print and CSV, then its
 * rows in the panel that scrolls. On a phone the rows open full screen.
 */
export function ReportCopyPanel({
  report,
  copies,
  copiesPending,
  copiesFailed,
  copiesError = null,
  copiesReadAt,
  copiesReference,
  onRetryCopies,
  copyId,
  region,
  onSelectCopy,
}: ReportCopyPanelProps) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [olderOpen, setOlderOpen] = useState(false);
  const [menuList, setMenuList] = useState<HTMLDivElement | null>(null);
  const [menuScrollElement, setMenuScrollElement] =
    useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!olderOpen || !menuList) {
      setMenuScrollElement(null);
      return;
    }
    let node: HTMLElement | null = menuList.parentElement;
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
      node = node.parentElement;
    setMenuScrollElement(node);
  }, [menuList, olderOpen]);
  // Keep initial focus on a copy, not on Load more, so scrolling the menu
  // starts the next page instead of holding it for a button press.
  useEffect(() => {
    if (!olderOpen || !menuList) return;
    const active = document.activeElement;
    if (
      active &&
      menuList.contains(active) &&
      active.closest('[role="menuitemradio"]')
    )
      return;
    menuList.querySelector<HTMLElement>('[role="menuitemradio"]')?.focus();
  }, [menuList, olderOpen]);
  const [linked, setLinked] = useState<
    | { id: string; status: "loading" }
    | { id: string; status: "missing" }
    | { id: string; status: "ready"; run: OpenViewReportRun }
    | null
  >(null);
  const [read, setRead] = useState<CopyRead | null>(null);
  const [retry, setRetry] = useState(0);
  // A failed action keeps its request ID beside the message (D1.6).
  const [actionError, setActionError] = useState<ApiErrorText | null>(null);
  const [printing, setPrinting] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const narrow = useNarrowScreen();
  const [readAt, setReadAt] = useState(1);
  useEffect(() => {
    if (copies) setReadAt((value) => value + 1);
  }, [copies]);
  const firstPage = useMemo<InfinitePage<OpenViewReportRun> | null>(() => {
    if (!copies) return null;
    const p = copies.pagination;
    return {
      items: copies.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [copies]);
  const loadPage = useCallback(
    async ({
      offset,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewReportRun>> => {
      const page = await listOpenViewReportRuns(report.id, {
        limit: PANEL_PAGE_SIZE,
        offset,
      });
      const p = page.pagination;
      return {
        items: page.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [report.id],
  );
  const refreshCopies = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    await client.fetchQuery({
      ...reportCopiesOptions(report.id),
      staleTime: 0,
    });
  }, [client, report.id]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      const targetKeys =
        error.status === 401
          ? [reportKeys.all]
          : [reportKeys.copies(report.id)];
      recordListDenial(client, targetKeys, error);
    },
    [client, report.id],
  );
  const focusCopyItem = useCallback(
    (id: string) => {
      if (!menuList) return;
      const item = [
        ...menuList.querySelectorAll<HTMLElement>("[data-copy-id]"),
      ].find((element) => element.dataset.copyId === id);
      item?.focus();
    },
    [menuList],
  );
  const handleFocusItem = useCallback(
    (id: string) => focusCopyItem(id),
    [focusCopyItem],
  );
  const list = useInfiniteList<OpenViewReportRun>({
    resetKey: JSON.stringify({ reportId: report.id, limit: PANEL_PAGE_SIZE }),
    firstPage,
    firstPageError: copiesError,
    readAt: copiesReadAt && copiesReadAt > 0 ? copiesReadAt : readAt,
    getId: (run) => run.id,
    loadPage,
    overlap: 0,
    loadErrorMessage: "Older copies could not be loaded.",
    onRefresh: refreshCopies,
    onAccessLost: handleAccessLost,
    scrollElement: menuScrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
  });
  const notifyUpdateRef = useRef(list.notifyUpdate);
  useLayoutEffect(() => {
    notifyUpdateRef.current = list.notifyUpdate;
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (event.type === "resync")
          void notifyUpdateRef.current({ ownable: false });
      },
      () => {
        if (!subscribing) void notifyUpdateRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, []);
  const endFocusRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    const ids = list.items.map((run) => run.id);
    const previous = prevIdsRef.current;
    prevIdsRef.current = new Set(ids);
    if (!endFocusRef.current) return;
    endFocusRef.current = false;
    const newId = ids.find((id) => !previous.has(id));
    if (newId) focusCopyItem(newId);
  }, [focusCopyItem, list.items]);
  useEffect(() => {
    if (list.stalled || list.error) endFocusRef.current = false;
  }, [list.error, list.stalled]);
  const endFocus = () =>
    Boolean(
      document.activeElement &&
      list.endContainerRef.current?.contains(document.activeElement),
    );
  const listed = list.items;
  const total = list.total ?? copies?.pagination.total ?? 0;
  const listedMatch = copyId
    ? listed.find((run) => run.id === copyId)
    : undefined;
  // A link to a copy beyond the latest page reads that copy (DC8).
  useEffect(() => {
    if (!copyId || listedMatch || !copies) return;
    let active = true;
    setLinked({ id: copyId, status: "loading" });
    getOpenViewReportRun(report.id, copyId)
      .then((run) => {
        if (active) setLinked({ id: copyId, status: "ready", run });
      })
      .catch(() => {
        if (active) setLinked({ id: copyId, status: "missing" });
      });
    return () => {
      active = false;
    };
  }, [copyId, listedMatch, copies, report.id]);
  const link = linked && copyId && linked.id === copyId ? linked : null;
  const linkedRun = link?.status === "ready" ? link.run : null;
  const copyMissing = !listedMatch && link?.status === "missing";
  const current: OpenViewReportRun | undefined = copyId
    ? (listedMatch ?? linkedRun ?? undefined)
    : copies?.items[0];

  // The copy's rows come from its CSV; a new copy reads its own.
  const currentId = current?.id;
  useEffect(() => {
    if (!currentId) return;
    let active = true;
    setRead({ runId: currentId, status: "loading" });
    downloadOpenViewReportRunCsv(report.id, currentId)
      .then(async ({ blob, filename }) => {
        const csv = await blob.text();
        if (active)
          setRead({
            runId: currentId,
            status: "ready",
            csv,
            filename,
            table: copyFromCsv(csv, COPY_ROW_LIMIT),
          });
      })
      .catch((reason: unknown) => {
        if (active)
          setRead({
            runId: currentId,
            status: "failed",
            message: apiErrorMessage(
              reason,
              "The copy could not be opened. Try again.",
            ),
            reference: apiErrorReference(reason),
          });
      });
    return () => {
      active = false;
    };
  }, [currentId, report.id, retry]);
  const currentRead = read?.runId === currentId ? read : null;

  async function download(): Promise<void> {
    if (!current) return;
    setActionError(null);
    try {
      const ready =
        currentRead?.status === "ready"
          ? {
              blob: new Blob([currentRead.csv]),
              filename: currentRead.filename,
            }
          : await downloadOpenViewReportRunCsv(report.id, current.id);
      saveFile(ready.blob, ready.filename);
    } catch (reason) {
      setActionError({
        message: apiErrorMessage(
          reason,
          "The CSV could not be downloaded. Try again.",
        ),
        reference: apiErrorReference(reason),
      });
    }
  }

  async function print(): Promise<void> {
    if (!current || printing) return;
    setActionError(null);
    const blocked =
      "Your browser blocked the print window. Allow pop-ups and try again.";
    // Opened before any wait, so the browser treats it as the click's window.
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      setActionError({ message: blocked, reference: undefined });
      return;
    }
    printWindow.opener = null;
    setPrinting(true);
    try {
      const csv =
        currentRead?.status === "ready"
          ? currentRead.csv
          : await (
              await downloadOpenViewReportRunCsv(report.id, current.id)
            ).blob.text();
      printCopy(
        printWindow,
        csv,
        `${report.name} — ${copyDate(current.createdAt, region)}`,
      );
    } catch (reason) {
      printWindow.close();
      setActionError({
        message: apiErrorMessage(
          reason,
          "The copy could not be printed. Try again.",
        ),
        reference: apiErrorReference(reason),
      });
    } finally {
      setPrinting(false);
    }
  }

  if (copiesPending && !copies)
    return (
      <LoadingRegion
        loading
        label="Loading copies…"
        className="border-t"
        skeleton={<CopySkeleton />}
      />
    );
  if (list.accessLost || (copiesFailed && !copies))
    return (
      <div className="border-t p-4">
        <ReadError
          message="Copies could not be loaded. Try again."
          reference={
            list.accessLost
              ? apiErrorReference(list.accessLost)
              : copiesReference
          }
          onRetry={onRetryCopies}
        />
      </div>
    );
  if (copyMissing)
    return (
      <div className="border-t p-4">
        <Alert role="alert" variant="warning">
          This copy is not available.
        </Alert>
      </div>
    );
  if (!current)
    return copyId ? (
      <LoadingRegion
        loading
        label="Loading the copy…"
        className="border-t"
        skeleton={<CopySkeleton />}
      />
    ) : (
      <div className="text-muted-foreground border-t px-4 py-6 text-sm">
        No copies yet.
      </div>
    );

  const title = `Copy of ${copyDate(current.createdAt, region)}`;
  const others = listed.filter((run) => run.id !== current.id);
  // A capped total is a lower bound: no subtraction from it, and more older
  // copies exist exactly when the server says so (U8).
  const totalIsCapped =
    list.totalIsCapped ?? copies?.pagination.totalIsCapped ?? false;
  const olderCount = totalIsCapped ? total : Math.max(total - 1, others.length);
  const actions = (
    <span className="flex flex-wrap items-center gap-1 md:ml-auto">
      {olderCount > 0 ? (
        <DropdownMenu open={olderOpen} onOpenChange={setOlderOpen}>
          <DropdownMenuTrigger
            render={<Button type="button" variant="ghost" />}
          >
            Older copies ({listTotalText(olderCount, totalIsCapped)})
            <ChevronDown aria-hidden="true" className="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="slim-ui max-h-80 min-w-64 overflow-y-auto"
          >
            <div ref={setMenuList}>
              {/* Plain items marked as radios: the menu's radio parts would
                  join the shared menu code every page loads. */}
              {listed.map((run) => (
                <DropdownMenuItem
                  key={run.id}
                  role="menuitemradio"
                  aria-checked={run.id === current.id}
                  data-copy-id={run.id}
                  className="tabular-nums"
                  onClick={() => onSelectCopy(run.id)}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {copyDate(run.createdAt, region)}
                  </span>
                  <span className="text-muted-foreground">
                    {rowsWords(run.rowCount)}
                  </span>
                  {run.id === current.id ? (
                    <Check aria-hidden="true" />
                  ) : (
                    <span aria-hidden="true" className="size-4" />
                  )}
                </DropdownMenuItem>
              ))}
              {list.hasMore ||
              list.loadingMore ||
              Boolean(list.error) ||
              list.loadedPages > 1 ||
              list.stalled ? (
                <InfiniteListEnd
                  hasMore={list.hasMore}
                  loadingMore={list.loadingMore}
                  error={list.error}
                  loadedPages={list.loadedPages}
                  itemCount={listed.length}
                  stalled={list.stalled}
                  hasUpdates={list.hasUpdates}
                  sentinelRef={list.sentinelRef}
                  loadMoreButtonRef={list.loadMoreButtonRef}
                  containerRef={list.endContainerRef}
                  statusRef={list.statusRef}
                  endRef={list.endRef}
                  retryTargetRef={list.retryTargetRef}
                  onLoadMore={() => {
                    endFocusRef.current = endFocus();
                    void list.loadMore();
                  }}
                  onRetry={() => {
                    endFocusRef.current = endFocus();
                    void list.retry();
                  }}
                  onRefresh={() => void list.refresh()}
                />
              ) : null}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        disabled={printing}
        onClick={() => void print()}
      >
        <Printer aria-hidden="true" />
        Print
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-label={`Download CSV of the ${title.toLowerCase()}`}
        onClick={() => void download()}
      >
        <Download aria-hidden="true" />
        CSV
      </Button>
    </span>
  );
  const note = `${rowsWords(current.rowCount)} · as they were then`;
  return (
    <section
      aria-label={title}
      className="access-fill flex min-h-0 min-w-0 flex-col"
    >
      {list.hasUpdates ? (
        <InfiniteListUpdates onRefresh={() => void list.refresh()} />
      ) : null}
      <div className="flex min-w-0 flex-col gap-2 border-y px-4 py-2 md:flex-row md:flex-wrap md:items-center md:gap-x-3">
        <h3 className="text-sm font-semibold tabular-nums">{title}</h3>
        <span className="text-muted-foreground text-xs tabular-nums">
          {note}
        </span>
        {fullScreen ? null : actions}
        <Button
          type="button"
          variant="outline"
          className="md:hidden"
          onClick={() => setFullScreen(true)}
        >
          <Maximize2 aria-hidden="true" />
          Open copy
        </Button>
      </div>
      {actionError ? (
        <Alert
          role="alert"
          variant="destructive"
          className="m-4"
          reference={actionError.reference}
        >
          <p>{actionError.message}</p>
        </Alert>
      ) : null}
      {/* Only this panel scrolls on desktop (EXIT-C4); phones open it full
          screen instead, so one layout renders at a time. */}
      {narrow ? null : (
        <div className="relative min-h-0 overflow-auto overscroll-contain xl:flex-1">
          <CopyRows
            label={title}
            read={currentRead}
            narrow={false}
            onRetry={() => setRetry((value) => value + 1)}
          />
        </div>
      )}
      {/* Phones: the copy opens full screen (DC12). */}
      <Sheet open={fullScreen} onOpenChange={setFullScreen}>
        <SheetContent className="slim-ui w-screen max-w-none">
          <DialogFrameHeader
            title={<SheetTitle>{report.name}</SheetTitle>}
            description={
              <SheetDescription className="tabular-nums">
                {title} · {note}
              </SheetDescription>
            }
            closeLabel="Close copy"
            onClose={() => setFullScreen(false)}
          />
          {fullScreen ? actions : null}
          <div className="relative -mx-5 min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
            {fullScreen ? (
              <CopyRows
                label={title}
                read={currentRead}
                narrow={narrow}
                onRetry={() => setRetry((value) => value + 1)}
              />
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}
