"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import Link from "next/link";
import type { Route } from "next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, GripVertical, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorReference } from "@/components/ui/error-reference";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { serializeCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";
import { saveFile } from "@/lib/save-file";
import { ApiError, ApiContractError } from "@/lib/api";
import { apiErrorMessage, apiErrorReference } from "@/lib/api-errors";
import { moduleHref } from "@/components/department-navigation-model";
import { workspaceCalendarQueryOptions } from "../../manage/adapters/workspace-api";
import type { OpenViewAggregateSnapshotResult } from "../adapters/analytics-api";
import type {
  OpenViewDashboard,
  OpenViewDashboardChartConfig,
  OpenViewDashboardChartQuery,
  OpenViewDashboardGroupQuery,
  OpenViewDashboardWidgetConfig,
} from "../adapters/dashboards-api";
import {
  dashboardKeys,
  dashboardSnapshotSignature,
  dashboardWidgetRecordsKey,
  dashboardWidgetRecordsOptions,
  queryDashboardWidgetRecordsPage,
} from "../adapters/dashboard-queries";
import {
  isOpenViewAccessDenied,
  useOpenViewAccessDenied,
} from "../adapters/openview-access";
import {
  fieldsFirstPageOptions,
  invalidatesRecords,
  readStamp,
  recordListDenial,
} from "../adapters/openview-queries";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import type {
  OpenViewDataSource,
  OpenViewDataSourceField,
  OpenViewQueryDefinition,
  OpenViewRecord,
} from "../adapters/views-api";
import {
  useOpenViewSelectedFields,
  useOpenViewSource,
} from "../hooks/use-openview-catalog";
import {
  savedWidgetUnchanged,
  useDashboardVisibility,
  type WidgetRead,
} from "../hooks/use-dashboard-snapshot";
import {
  DEFAULT_OVERLAP,
  PANEL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { listCountText } from "@/lib/list-pagination";
import type { DraftWidget } from "../domain/dashboard-draft";
import type {
  Direction,
  GridChange,
  SizeOption,
  WidgetKind,
} from "../domain/dashboard-grid";
import {
  numberValue,
  pageRange,
  rowsForSpan,
  widgetTitle,
} from "../domain/dashboard-widget-text";
import { serializeOpenViewUrl } from "../domain/model";
import {
  openViewRecordFieldValue,
  openViewRecordTitle,
} from "../domain/record-display";
import { encodeTemporaryDefinition } from "../domain/temporary-view";
import {
  widgetLinkChanges,
  type WidgetLinkGroup,
  type WidgetLinkInput,
} from "../domain/widget-records-link";
import { OpenViewChartPreview } from "./chart-preview";
import { WidgetBodySkeleton } from "./openview-skeletons";
import { RecordPersonCard } from "./live-record-cards";

/** What the card's menu offers in edit mode (BD8): sizes, moves, edit, remove. */
export type EditMenu = {
  sizes: SizeOption[];
  moves: { direction: Direction; change: GridChange }[];
  onSize: (columns: number, rows: number) => void;
  onMove: (direction: Direction) => void;
  onEdit: () => void;
  onRemove: () => void;
};

/** The drag handle and corner handle a card gets in edit mode (BD7). */
export type EditHandles = {
  handleProps: HTMLAttributes<HTMLButtonElement> & {
    ref?: (element: HTMLElement | null) => void;
  };
  onHandleKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onResizeStart: (event: PointerEvent<HTMLSpanElement>) => void;
  /** A press anywhere on the card (but its controls) starts a drag too. */
  onCardPointerDown?: (event: PointerEvent<HTMLElement>) => void;
  dragging: boolean;
  /** The size or move just applied, shown on the card while it is selected. */
  sizeTag: string | null;
};

export type WidgetCardMode =
  | {
      mode: "view";
      /** Edit chart and Remove for managers (BD5); they open edit mode. */
      onEdit?: () => void;
      onRemove?: () => void;
    }
  | { mode: "edit"; menu: EditMenu; handles: EditHandles };

type CardProps = {
  widget: DraftWidget;
  kind: WidgetKind;
  dashboard: OpenViewDashboard | null;
  sources: readonly OpenViewDataSource[];
  departmentNames: ReadonlyMap<string, string>;
  /** The aggregate read; a records widget reads its own pages. */
  read: WidgetRead | null;
  issues: readonly string[];
  /** Phones stack cards at their kind's height (BD12). */
  stacked: boolean;
  style?: CSSProperties;
  modeProps: WidgetCardMode;
  /** Bumped by the header's Refresh, so a records widget reads again. */
  refreshSignal: number;
  /** The builder's preview: it shows the given read and offers no menu. */
  preview?: boolean;
  /** The saved records widget's own list state. */
  recordsList?: RecordsListProps;
};

export function DashboardWidgetCard(props: CardProps) {
  if (props.widget.widgetType === "records" && !props.preview)
    return <RecordsWidgetCard {...props} />;
  return (
    <WidgetCardFrame
      {...props}
      read={
        props.read ?? {
          snapshot: null,
          loading: false,
          error: "",
          locked: false,
        }
      }
    />
  );
}

type WidgetRecordsList = ReturnType<typeof useInfiniteList<OpenViewRecord>>;

function RecordsWidgetCard(props: CardProps) {
  const client = useQueryClient();
  const accessDenied = useOpenViewAccessDenied();
  const visible = useDashboardVisibility();
  const persisted = savedWidgetUnchanged(props.dashboard, props.widget);
  const dashboardId = props.dashboard?.id ?? "";
  const recordsKeyString = JSON.stringify(
    dashboardWidgetRecordsKey(dashboardId, props.widget, PANEL_PAGE_SIZE),
  );
  const recordsKey = useMemo(
    () => JSON.parse(recordsKeyString) as unknown[],
    [recordsKeyString],
  );
  const query = useQuery({
    ...dashboardWidgetRecordsOptions(
      dashboardId,
      props.widget,
      PANEL_PAGE_SIZE,
    ),
    queryKey: recordsKey,
    // A refused read waits for Refresh.
    enabled: (candidate) =>
      persisted &&
      Boolean(props.dashboard) &&
      visible &&
      !accessDenied &&
      !(
        candidate.state.error instanceof ApiError &&
        [401, 403, 404].includes(candidate.state.error.status)
      ),
  });
  const read = useMemo<WidgetRead>(() => {
    const error = query.error;
    const refused =
      error instanceof ApiContractError ||
      (error instanceof ApiError && [401, 403, 404].includes(error.status));
    const locked =
      error instanceof ApiError &&
      (error.status === 403 ||
        error.status === 404 ||
        error.code === "chart_source_unavailable");
    const data = refused ? undefined : query.data;
    return {
      snapshot:
        persisted && data
          ? {
              widgetKey: props.widget.key,
              configSignature: dashboardSnapshotSignature(
                props.widget,
                0,
                PANEL_PAGE_SIZE,
              ),
              data,
            }
          : null,
      loading: query.isFetching,
      error:
        error && !query.isFetching && !locked
          ? apiErrorMessage(error, "These results could not be refreshed.")
          : "",
      reference:
        error && !query.isFetching && !locked
          ? apiErrorReference(error)
          : undefined,
      locked,
      refresh: () => {
        if (!query.isFetching) void query.refetch();
      },
    };
  }, [persisted, props.widget, query]);
  const data = read.snapshot?.data;
  const config = data?.config ?? null;
  const result = data?.kind === "records" ? data.result : null;
  const firstPage = useMemo<InfinitePage<OpenViewRecord> | null>(() => {
    if (!result) return null;
    const page = result.pagination;
    return {
      items: result.items,
      hasMore: page.hasMore,
      nextOffset: page.offset + page.count,
      total: page.total,
      totalIsCapped: page.totalIsCapped,
    };
  }, [result]);
  const resetKey = useMemo(
    () =>
      JSON.stringify({
        dashboardId,
        widgetKey: props.widget.key,
        config: dashboardSnapshotSignature(props.widget, 0, PANEL_PAGE_SIZE),
        source: data?.sourceStamp ?? "",
      }),
    [dashboardId, data?.sourceStamp, props.widget],
  );
  const loadPage = useCallback(
    async ({
      offset,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewRecord>> => {
      if (!config || "mode" in config.query) throw new ApiContractError();
      const page = await queryDashboardWidgetRecordsPage({
        moduleId: config.query.moduleId,
        definition: config.query.definition,
        limit: PANEL_PAGE_SIZE,
        offset,
      });
      const pagination = page.pagination;
      return {
        items: page.items,
        hasMore: pagination.hasMore,
        nextOffset: pagination.offset + pagination.count,
        total: pagination.total,
        totalIsCapped: pagination.totalIsCapped,
      };
    },
    [config],
  );
  const refreshFirstPage = useCallback(async () => {
    const result = await query.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [query]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      if (error.status === 404) recordListDenial(client, [recordsKey], error);
      else
        recordListDenial(
          client,
          [dashboardKeys.snapshots, dashboardKeys.widgetRecords],
          error,
        );
    },
    [client, recordsKey],
  );
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(
    null,
  );
  const titleRef = useRef<HTMLHeadingElement>(null);
  const list = useInfiniteList<OpenViewRecord>({
    resetKey,
    firstPage: accessDenied ? null : firstPage,
    firstPageError: query.error,
    readAt: readStamp(query),
    getId: (record) => record.id,
    loadPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More records could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: persisted && Boolean(props.dashboard) && visible && !accessDenied,
    onFocusItem: (_id, index) => {
      const row =
        scrollElement?.querySelectorAll<HTMLElement>("tbody tr")[index];
      (row?.querySelector<HTMLElement>("a") ?? row)?.focus();
    },
    focusTopRef: titleRef,
  });
  const listRef = useRef<WidgetRecordsList>(list);
  useLayoutEffect(() => {
    listRef.current = list;
  });
  const widgetModule =
    config?.query.moduleId ?? props.widget.config?.query.moduleId ?? "";
  // A change that arrives while the page is hidden.
  const missedChange = useRef(false);
  useEffect(() => {
    if (!visible || !missedChange.current) return;
    missedChange.current = false;
    if (listRef.current.loadedPages > 0)
      void listRef.current.notifyUpdate({ ownable: false });
  }, [visible]);
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (!persisted || accessDenied) return;
        if (event.type === "invalidate") {
          if (event.entity === "dashboards") return;
          if (!invalidatesRecords(event.entity)) return;
          if (event.moduleId && widgetModule && event.moduleId !== widgetModule)
            return;
        }
        if (!visible) missedChange.current = true;
        void listRef.current.notifyUpdate({
          ownable: event.type === "invalidate",
        });
      },
      () => {
        if (subscribing || !persisted || accessDenied) return;
        if (!visible) missedChange.current = true;
        void listRef.current.notifyUpdate({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, [accessDenied, persisted, visible, widgetModule]);
  const previousRefresh = useRef(props.refreshSignal);
  useEffect(() => {
    if (previousRefresh.current === props.refreshSignal) return;
    previousRefresh.current = props.refreshSignal;
    if (listRef.current.accessLost) void query.refetch();
    else void listRef.current.refresh();
  }, [props.refreshSignal, query]);
  useEffect(() => {
    const dashboard = props.dashboard;
    if (
      !visible ||
      !dashboard ||
      dashboard.isDeleted ||
      dashboard.refreshCadence === "manual" ||
      props.modeProps.mode === "edit"
    )
      return;
    const interval =
      dashboard.refreshCadence === "one-minute" ? 60_000 : 300_000;
    const timer = window.setInterval(() => {
      void listRef.current.notifyUpdate({ ownable: false });
    }, interval);
    return () => window.clearInterval(timer);
  }, [props.dashboard, props.modeProps.mode, visible]);
  useEffect(() => {
    const queryKey = JSON.parse(recordsKeyString) as unknown[];
    return () => {
      if (isOpenViewAccessDenied())
        client.removeQueries({ queryKey, exact: true });
    };
  }, [client, recordsKeyString]);

  return (
    <WidgetCardFrame
      {...props}
      read={read}
      recordsList={{ list, setScrollElement, titleRef }}
    />
  );
}

type RecordsListProps = {
  list: WidgetRecordsList;
  setScrollElement: (element: HTMLDivElement | null) => void;
  /** The card's title, which takes the focus after Refresh. */
  titleRef: RefObject<HTMLHeadingElement | null>;
};

/**
 * Where a view-mode card links its figure, group rows and record rows
 * (candidate 6 of docs/specs/subtle-interactions.md). Null in edit mode, in
 * the builder's preview, and on a locked card.
 */
type CardLinks = {
  moduleId: string;
  moduleName: string | null;
  titleFieldId: string | null;
  /** The widget's query, for the links that add a group condition. */
  input: WidgetLinkInput | null;
  /** The exact records of a figure; null when they cannot be carried. */
  figureHref: string | null;
  /** The card's title, which names a figure that is not a count. */
  widgetTitle: string;
};

function useWidgetMeta(
  config: OpenViewDashboardWidgetConfig | null,
  sources: readonly OpenViewDataSource[],
  locked: boolean,
) {
  const moduleId = locked ? "" : (config?.query.moduleId ?? "");
  const source = useOpenViewSource(sources, moduleId || null);
  const first = useQuery({
    ...fieldsFirstPageOptions(moduleId),
    enabled: Boolean(moduleId),
  });
  const query = config?.query;
  const ids = query
    ? [
        ...query.definition.columns,
        ...query.definition.filters,
        ...query.definition.sort,
        ...("mode" in query
          ? [
              query.measure,
              query.dateField,
              query.mode === "groups" ? query.dimension : undefined,
            ].filter((reference) => reference !== undefined)
          : []),
      ].map((reference) => reference.fieldId)
    : [];
  const fields = useOpenViewSelectedFields(moduleId, first.data?.items, ids);
  return { source, fields: fields.items };
}

function WidgetCardFrame(
  props: Omit<CardProps, "read"> & { read: WidgetRead },
) {
  const { widget, kind, read, modeProps } = props;
  const config = read.snapshot?.data.config ?? widget.config ?? null;
  const { source, fields } = useWidgetMeta(config, props.sources, read.locked);
  const title = read.locked
    ? widgetTitle({
        kind,
        config: null,
        savedName: null,
        moduleName: null,
        fields,
      })
    : widgetTitle({
        kind,
        config,
        savedName: read.snapshot?.data.sourceName ?? null,
        moduleName: source?.name ?? null,
        fields,
      });
  // A source in another department names it in the head (BD4).
  const linked =
    source &&
    props.dashboard &&
    source.departmentId !== props.dashboard.departmentId
      ? (props.departmentNames.get(source.departmentId) ?? null)
      : null;
  const edit = modeProps.mode === "edit" ? modeProps : null;
  const query = aggregateQuery(config);
  const dateWindow =
    query?.dateField && query.fromDate && query.toDate
      ? {
          dateField: query.dateField,
          fromDate: query.fromDate,
          toDate: query.toDate,
        }
      : null;
  // A Date and time window starts at the workspace's local midnight, so only
  // such a card reads the workspace timezone (DR-SI-6.6).
  const calendar = useQuery({
    ...workspaceCalendarQueryOptions(),
    staleTime: 30_000,
    enabled: dateWindow?.dateField.expectedType === "datetime" && !read.locked,
  });
  const linkInput: WidgetLinkInput | null = query
    ? {
        definition: query.definition,
        window: dateWindow,
        fields,
        timezone: calendar.data?.timezone ?? null,
      }
    : null;
  const exactChanges = linkInput ? widgetLinkChanges(linkInput) : null;
  const exactHref =
    config && exactChanges
      ? `${moduleHref(config.query.moduleId)}&changes=${exactChanges}`
      : null;
  // The menu item stays (SI-6.5): the counted records when they can be
  // carried exactly. Otherwise it opens the widget's conditions as far as
  // they carry, and its words promise no match with the figure (DR-SI-6.5).
  const openHref = config ? (exactHref ?? recordsHref(config)) : null;
  const openLabel =
    !query || exactHref
      ? "Open the records"
      : `Open ${source?.name ?? "the module"}`;
  const links: CardLinks | null =
    config && modeProps.mode === "view" && !props.preview && !read.locked
      ? {
          moduleId: config.query.moduleId,
          moduleName: source?.name ?? null,
          titleFieldId: source?.titleFieldId ?? null,
          input: linkInput,
          figureHref: exactHref,
          widgetTitle: title,
        }
      : null;
  const aggregate =
    read.snapshot?.data.kind === "aggregate" ? read.snapshot.data.result : null;
  return (
    <article
      aria-label={title}
      data-slot="card"
      data-widget-kind={kind}
      style={props.style}
      onPointerDown={
        edit?.handles.onCardPointerDown
          ? (event) => {
              if ((event.target as Element).closest("button, a, [data-resize]"))
                return;
              edit.handles.onCardPointerDown?.(event);
            }
          : undefined
      }
      className={cn(
        "bg-card border-card-edge shadow-card relative flex min-h-0 min-w-0 flex-col overflow-hidden border",
        edit
          ? "rounded-concentric [--r-inset:12px] [--r-parent:var(--radius-container)]"
          : "rounded-container",
        props.stacked && stackedHeight(kind),
        edit && "ring-1 ring-(--rule-strong)",
        edit?.handles.dragging && "z-20 opacity-90 shadow-lg",
        props.issues.length > 0 && "ring-destructive ring-2",
      )}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-4 xl:h-9">
        {edit ? (
          <button
            type="button"
            {...edit.handles.handleProps}
            onKeyDown={edit.handles.onHandleKeyDown}
            aria-label={`Move or resize ${title}`}
            aria-describedby="dashboard-handle-hint"
            className="text-muted-foreground hover:bg-tint-hover focus-visible:ring-ring -ml-2 grid size-11 shrink-0 cursor-grab touch-none place-items-center rounded-sm focus-visible:ring-2 focus-visible:outline-none"
          >
            <GripVertical aria-hidden="true" className="size-4" />
          </button>
        ) : null}
        <h2
          ref={props.recordsList?.titleRef}
          tabIndex={props.recordsList ? -1 : undefined}
          data-slot="card-title"
          className="min-w-0 truncate text-sm font-semibold outline-none"
        >
          {title}
        </h2>
        {linked ? (
          <span className="text-muted-foreground shrink-0 text-xs">
            {linked}
          </span>
        ) : null}
        {props.preview ? null : (
          <WidgetMenu
            title={title}
            current={widget.placement}
            edit={edit?.menu ?? null}
            view={
              modeProps.mode === "view"
                ? {
                    openHref: read.locked ? null : openHref,
                    openLabel,
                    onDownload:
                      aggregate && !read.locked
                        ? () => downloadCsv(aggregate, title, config)
                        : null,
                    onEdit: modeProps.onEdit ?? null,
                    onRemove: modeProps.onRemove ?? null,
                  }
                : null
            }
          />
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-3">
        {props.issues.length ? (
          <p role="alert" className="text-danger-text mb-1 text-xs">
            {props.issues.join(" ")}
          </p>
        ) : null}
        <WidgetBody
          widget={widget}
          kind={kind}
          read={read}
          unsaved={
            !props.preview && !savedWidgetUnchanged(props.dashboard, widget)
          }
          config={config}
          moduleName={source?.name ?? null}
          fields={fields}
          stacked={props.stacked}
          recordsList={props.recordsList}
          openHref={openHref}
          links={links}
        />
      </div>
      {edit?.handles.sizeTag ? (
        <span className="text-action-text bg-action-tint pointer-events-none absolute right-6 bottom-2 rounded-sm px-2 py-0 text-xs font-medium">
          {edit.handles.sizeTag}
        </span>
      ) : null}
      {edit ? (
        <span
          aria-hidden="true"
          data-resize=""
          onPointerDown={edit.handles.onResizeStart}
          className="absolute right-0 bottom-0 size-5 cursor-nwse-resize touch-none after:absolute after:right-1 after:bottom-1 after:size-2 after:border-r-2 after:border-b-2 after:border-(--ink-muted)"
        />
      ) : null}
    </article>
  );
}

/** Phones: a number and a chart keep their height; a list grows with its rows. */
function stackedHeight(kind: WidgetKind): string {
  if (kind === "number") return "h-32";
  if (kind === "table" || kind === "records") return "";
  return "h-72";
}

function WidgetBody({
  widget,
  kind,
  read,
  unsaved,
  config,
  moduleName,
  fields,
  stacked,
  recordsList,
  openHref,
  links,
}: {
  widget: DraftWidget;
  kind: WidgetKind;
  read: WidgetRead;
  unsaved: boolean;
  config: OpenViewDashboardWidgetConfig | null;
  moduleName: string | null;
  fields: readonly OpenViewDataSourceField[];
  stacked: boolean;
  recordsList?: RecordsListProps;
  openHref: string | null;
  links: CardLinks | null;
}) {
  if (read.locked)
    return (
      <div className="text-muted-foreground flex flex-1 flex-col justify-center gap-1 text-sm">
        <LockMark />
        <p className="text-foreground font-medium">
          No access to these records
        </p>
        <p>Ask an administrator for access.</p>
      </div>
    );
  if (read.error && !read.snapshot)
    return (
      <div role="alert" className="mt-auto flex flex-col items-start gap-1">
        <p className="text-danger-text text-sm">
          {read.error}
          <ErrorReference id={read.reference} />
        </p>
        {read.refresh ? (
          <Button type="button" variant="outline" onClick={read.refresh}>
            Try again
          </Button>
        ) : null}
      </div>
    );
  if (!read.snapshot && unsaved)
    return (
      <p className="text-muted-foreground mt-auto text-sm">
        Shows its records once the layout is saved.
      </p>
    );
  if (!read.snapshot)
    return (
      <LoadingRegion
        loading
        label="Loading this widget…"
        className="mt-1 flex min-h-0 flex-1 flex-col [&>div]:flex-1"
        skeleton={
          <WidgetBodySkeleton
            kind={kind}
            headers={skeletonHeaders(kind, config, fields)}
            caption={
              kind === "number"
                ? numberCaption(moduleName, aggregateQuery(config)) || null
                : undefined
            }
            openHref={kind === "records" ? openHref : undefined}
            openLabel={
              kind === "records"
                ? `Open ${moduleName ?? "the records"}`
                : undefined
            }
            rows={rowsForSpan(widget.placement?.rowSpan ?? null)}
          />
        }
      />
    );
  const data = read.snapshot.data;
  if (data.kind === "records")
    return (
      <RecordsBody
        result={data.result}
        config={config}
        fields={fields}
        stacked={stacked}
        recordsList={recordsList}
        moduleName={moduleName}
        openHref={openHref}
        recordHref={
          links
            ? (id) =>
                serializeOpenViewUrl({
                  section: "views",
                  module: links.moduleId,
                  record: id,
                })
            : null
        }
        titleFieldId={links?.titleFieldId ?? null}
      />
    );
  const query = config && "mode" in config.query ? config.query : null;
  if (kind === "number") {
    const value = query ? numberValue(data.result, query.aggregation) : null;
    return (
      <div className="mt-auto">
        {/* DR-9.5: no single value reads in words, in the muted style. */}
        {value === null ? (
          <p className="text-muted-foreground text-sm">No values yet</p>
        ) : (
          <p className="font-display text-3xl leading-none font-semibold tracking-tight tabular-nums">
            {links?.figureHref ? (
              // SI-6.1: the figure opens the records it counts. The 44 px
              // target overlaps its margins, so the card keeps its layout.
              <Link
                href={links.figureHref as Route}
                aria-label={figureName(
                  value.toLocaleString(),
                  query?.aggregation === "count",
                  links,
                )}
                className="-my-2 inline-flex min-h-11 items-center rounded-sm underline-offset-4 hover:underline focus-visible:underline xl:my-0 xl:min-h-0"
              >
                {value.toLocaleString()}
              </Link>
            ) : (
              value.toLocaleString()
            )}
          </p>
        )}
        {numberCaption(moduleName, query) ? (
          <p className="text-muted-foreground mt-1 truncate text-xs">
            {numberCaption(moduleName, query)}
          </p>
        ) : null}
      </div>
    );
  }
  if (kind === "table")
    return (
      <TableBody
        result={data.result}
        valueLabel={
          query?.aggregation === "count"
            ? "Records"
            : (fields.find((field) => field.id === query?.measure?.fieldId)
                ?.name ?? "Value")
        }
        groupLabel={
          fields.find(
            (field) =>
              query?.mode === "groups" && field.id === query.dimension.fieldId,
          )?.name ?? "Group"
        }
        stacked={stacked}
        groupHref={
          links?.input && query?.mode === "groups"
            ? groupHref(links.moduleId, links.input, query.dimension)
            : null
        }
      />
    );
  const chartType =
    config && "chartType" in config
      ? (config as OpenViewDashboardChartConfig).chartType
      : "bar";
  const points = data.result.items.map((item, index) => ({
    key: item.key ?? `none-${index}`,
    label: item.label,
    value:
      item.value === null || !Number.isFinite(Number(item.value))
        ? null
        : Number(item.value),
  }));
  const shown = chartType === "line" ? points : points.slice(0, 12);
  return (
    <div
      role="img"
      aria-label={`${kindLabelFor(chartType)}: ${shown
        .slice(0, 12)
        .map((point) => `${point.label} ${point.value ?? "no value"}`)
        .join(", ")}`}
      className="min-h-0 flex-1"
    >
      <OpenViewChartPreview
        data={shown}
        type={chartType}
        valueLabel={query?.aggregation === "count" ? "Records" : "Value"}
        showLabels={chartType === "bar"}
        showPoints={false}
        showLegend={chartType === "pie"}
        oneColor
        showValueAxis={chartType === "line"}
        pieInnerRadius={36}
        pieOuterRadius={64}
        allowDecimals={query?.aggregation !== "count"}
        className="[&_.recharts-cartesian-axis-tick-value]:fill-muted-foreground h-full min-h-0 w-full"
      />
    </div>
  );
}

/**
 * The widget's real column names while its snapshot reads, from the config
 * the card already holds. Without one the table keeps its bars.
 */
function skeletonHeaders(
  kind: WidgetKind,
  config: OpenViewDashboardWidgetConfig | null,
  fields: readonly OpenViewDataSourceField[],
): string[] | undefined {
  if (kind === "table") {
    const query = aggregateQuery(config);
    if (!query || !("mode" in query) || query.mode !== "groups")
      return undefined;
    const groupLabel =
      fields.find((field) => field.id === query.dimension.fieldId)?.name ??
      "Group";
    const valueLabel =
      query.aggregation === "count"
        ? "Records"
        : (fields.find((field) => field.id === query.measure?.fieldId)?.name ??
          "Value");
    return [groupLabel, valueLabel];
  }
  if (kind === "records") {
    const columns = config?.query.definition.columns ?? [];
    if (columns.length === 0) return undefined;
    return columns
      .slice(0, 3)
      .map(
        (column, index) =>
          fields.find((candidate) => candidate.id === column.fieldId)?.name ??
          `Field ${index + 1}`,
      );
  }
  return undefined;
}

function kindLabelFor(chartType: "bar" | "line" | "pie") {
  return chartType === "line"
    ? "Line chart"
    : chartType === "pie"
      ? "Pie chart"
      : "Bar chart";
}

function numberCaption(
  moduleName: string | null,
  query: {
    definition: OpenViewQueryDefinition;
    fromDate?: string;
    toDate?: string;
  } | null,
): string {
  // The title already names the records; the caption adds what narrows them.
  const parts: string[] = [];
  const filters = query?.definition.filters.length ?? 0;
  if (filters) parts.push(filters === 1 ? "1 filter" : `${filters} filters`);
  if (query?.fromDate && query.toDate)
    parts.push(`${query.fromDate} to ${query.toDate}`);
  return parts.length ? [moduleName ?? "Records", ...parts].join(" · ") : "";
}

function TableBody({
  result,
  valueLabel,
  groupLabel,
  stacked,
  groupHref,
}: {
  result: OpenViewAggregateSnapshotResult;
  valueLabel: string;
  groupLabel: string;
  stacked: boolean;
  /** A group's records, or null when it cannot be stated exactly (SI-6.2). */
  groupHref: ((key: string | null) => string | null) | null;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        data-slot="widget-scroll"
        className={cn("min-h-0 flex-1 overflow-y-auto", stacked && "max-h-72")}
      >
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="text-muted-foreground h-7 border-b text-xs">
              <th
                data-slot="table-head"
                scope="col"
                className="truncate text-left font-normal"
              >
                {groupLabel}
              </th>
              <th
                data-slot="table-head"
                scope="col"
                className="w-28 text-right font-normal"
              >
                {valueLabel}
              </th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((item, index) => {
              const href = groupHref?.(item.key) ?? null;
              return (
                <tr
                  key={`${item.key ?? "none"}-${index}`}
                  className="h-8 border-b"
                >
                  {/* A linked cell does not clip: its link truncates itself, and
                    the focus ring draws outside the link. */}
                  <td className={href ? undefined : "truncate"}>
                    {href ? (
                      <Link
                        href={href as Route}
                        aria-label={`Open the ${item.label} ${groupLabel} records`}
                        className={LINK_CELL}
                      >
                        {item.label}
                      </Link>
                    ) : (
                      item.label
                    )}
                  </td>
                  <td className="text-right tabular-nums">
                    {item.value === null ? "—" : String(item.value)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <WidgetFooter
        label={pageRange(0, result.items.length, result.items.length)}
      />
    </div>
  );
}

function RecordsBody({
  result,
  config,
  fields,
  stacked,
  recordsList,
  moduleName,
  openHref,
  recordHref,
  titleFieldId,
}: {
  result: Extract<
    NonNullable<WidgetRead["snapshot"]>["data"],
    { kind: "records" }
  >["result"];
  config: OpenViewDashboardWidgetConfig | null;
  fields: readonly OpenViewDataSourceField[];
  stacked: boolean;
  recordsList?: RecordsListProps;
  moduleName: string | null;
  openHref: string | null;
  /** The record's own page (SI-6.3); null where rows do not link. */
  recordHref: ((recordId: string) => string) | null;
  titleFieldId: string | null;
}) {
  const columns = (config?.query.definition.columns ?? [])
    .slice(0, 3)
    .map((column, index) => {
      const field = fields.find((candidate) => candidate.id === column.fieldId);
      return {
        id: column.fieldId,
        name: field?.name ?? `Field ${index + 1}`,
        type: field?.type ?? column.expectedType,
        // A calculated column's read needs its config (D6).
        config: field?.config ?? {},
      };
    });
  const list = recordsList?.list;
  const items = list ? list.items : result.items;
  const total = list
    ? (list.total ?? result.pagination.total)
    : result.pagination.total;
  const totalIsCapped = list
    ? list.totalIsCapped
    : result.pagination.totalIsCapped;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {list?.hasUpdates ? (
        <InfiniteListUpdates
          onRefresh={() => void list.refresh()}
          className="rounded-md border-b"
        />
      ) : null}
      <div
        ref={recordsList?.setScrollElement}
        data-slot="widget-scroll"
        className={cn("min-h-0 flex-1 overflow-y-auto", stacked && "max-h-72")}
      >
        {items.length === 0 ? (
          <p className="text-muted-foreground px-3 py-6 text-center text-sm">
            No records match this view.
          </p>
        ) : (
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="text-muted-foreground h-7 border-b text-xs">
                {columns.map((column) => (
                  <th
                    data-slot="table-head"
                    key={column.id}
                    scope="col"
                    className="truncate text-left font-normal"
                  >
                    {column.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((record) => (
                <tr
                  key={record.id}
                  tabIndex={-1}
                  className="h-8 border-b outline-none"
                >
                  {columns.map((column, index) =>
                    index === 0 && recordHref ? (
                      // SI-6.3: the first cell opens the record. A person in it
                      // shows as text, since a link cannot hold the card's button.
                      // The cell does not clip, so the link's focus ring shows.
                      <td key={column.id}>
                        <Link
                          href={recordHref(record.id) as Route}
                          aria-label={recordRowName(
                            displayValue(
                              openViewRecordFieldValue(record, column),
                            ),
                            openViewRecordTitle(record, titleFieldId),
                            column.id === titleFieldId,
                          )}
                          className={LINK_CELL}
                        >
                          {displayValue(
                            openViewRecordFieldValue(record, column),
                          )}
                        </Link>
                      </td>
                    ) : (
                      <td key={column.id} className="truncate">
                        <RecordPersonCard row={record} field={column}>
                          {displayValue(
                            openViewRecordFieldValue(record, column),
                          )}
                        </RecordPersonCard>
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {list ? (
          <InfiniteListEnd
            hasMore={list.hasMore}
            loadingMore={list.loadingMore}
            error={list.error}
            loadedPages={list.loadedPages}
            itemCount={list.items.length}
            stalled={list.stalled}
            hasUpdates={list.hasUpdates}
            sentinelRef={list.sentinelRef}
            loadMoreButtonRef={list.loadMoreButtonRef}
            containerRef={list.endContainerRef}
            statusRef={list.statusRef}
            endRef={list.endRef}
            retryTargetRef={list.retryTargetRef}
            onLoadMore={() => void list.loadMore()}
            onRetry={() => void list.retry()}
            onRefresh={() => void list.refresh()}
          />
        ) : null}
      </div>
      <WidgetFooter
        label={listCountText(total, totalIsCapped, "record", "records")}
        end={
          openHref ? (
            <Link
              href={openHref as Route}
              className="text-action-text inline-flex min-h-11 items-center font-medium xl:min-h-6"
            >
              Open {moduleName ?? "the records"}
            </Link>
          ) : null
        }
      />
    </div>
  );
}

function displayValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map(displayValue).join(", ");
  return "—";
}

function WidgetFooter({ label, end }: { label: string; end?: ReactNode }) {
  return (
    <div className="text-muted-foreground mt-auto flex items-center gap-1 pt-2 text-xs">
      <span className="tabular-nums" aria-live="polite">
        {label}
      </span>
      {end ? <span className="ml-auto">{end}</span> : null}
    </div>
  );
}

/**
 * A table cell that links (SI-6.2, SI-6.3): the row is its 44 px target below
 * 768 px and 32 px from 768 px, where the fixed grid rows cannot hold 44 px
 * rows and the pager (DR-SI-6.2). The underline shows on hover and focus only.
 */
// `max-md:` keeps these rows out of the global 44 px floor for `min-h-11`
// (globals.css), which would hold them at 44 px up to 1280 px.
const LINK_CELL =
  "block truncate rounded-sm leading-8 underline-offset-4 hover:underline focus-visible:underline max-md:min-h-11 max-md:leading-11";

/**
 * A figure's name holds its visible text (WCAG 2.5.3). A count names its
 * records; another figure names the widget it sums up (DR-SI-6.1).
 */
function figureName(figure: string, count: boolean, links: CardLinks) {
  const records = links.moduleName ?? "records";
  return count
    ? `Open the ${figure} ${records}`
    : `Open the ${records} behind ${links.widgetTitle}: ${figure}`;
}

/** A record row's name starts with its visible cell text (DR-SI-6.4). */
function recordRowName(cell: string, title: string, cellIsTitle: boolean) {
  return cellIsTitle
    ? `${title}, open record`
    : `${cell}, open record ${title}`;
}
/**
 * A row that cannot be chosen dims only its label: the reason beside it stays
 * in full muted ink, so it keeps its contrast (the menu dims a whole
 * disabled row by default).
 */
const REASON_ROW = "data-disabled:opacity-100";
const DIRECTIONS: Record<Direction, string> = {
  left: "Move left",
  right: "Move right",
  up: "Move up",
  down: "Move down",
};

function WidgetMenu({
  title,
  current,
  edit,
  view,
}: {
  title: string;
  current: { columnSpan: number; rowSpan: number } | null;
  edit: EditMenu | null;
  view: {
    openHref: string | null;
    openLabel: string;
    onDownload: (() => void) | null;
    onEdit: (() => void) | null;
    onRemove: (() => void) | null;
  } | null;
}) {
  if (
    view &&
    !view.openHref &&
    !view.onDownload &&
    !view.onEdit &&
    !view.onRemove
  )
    return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="ml-auto shrink-0"
            aria-label={`${title}, actions`}
          />
        }
      >
        <MoreHorizontal aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="slim-ui min-w-56">
        {edit ? (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-muted-foreground px-2 pt-2 pb-1 text-xs font-medium">
                Size
              </DropdownMenuLabel>
              {/* Plain items marked as radios: the menu's radio parts would
                  join the shared menu code every page loads. */}
              {edit.sizes.map((size) => {
                const checked =
                  size.columns === current?.columnSpan &&
                  size.rows === current.rowSpan;
                return (
                  <DropdownMenuItem
                    key={`${size.columns}x${size.rows}`}
                    role="menuitemradio"
                    aria-checked={checked}
                    disabled={!size.allowed}
                    className={REASON_ROW}
                    onClick={() => edit.onSize(size.columns, size.rows)}
                  >
                    <span
                      className={cn(
                        "tabular-nums",
                        !size.allowed && "opacity-50",
                      )}
                    >
                      {size.columns} × {size.rows}
                    </span>
                    {size.allowed ? null : (
                      <span className="text-muted-foreground ml-auto text-xs">
                        {size.reason}
                      </span>
                    )}
                    {checked ? (
                      <Check aria-hidden="true" className="ml-auto" />
                    ) : null}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {edit.moves.map(({ direction, change }) => (
              <DropdownMenuItem
                key={direction}
                disabled={!change.ok}
                className={REASON_ROW}
                onClick={() => edit.onMove(direction)}
              >
                <span className={cn(!change.ok && "opacity-50")}>
                  {DIRECTIONS[direction]}
                </span>
                {change.ok ? null : (
                  <span className="text-muted-foreground ml-auto text-xs">
                    {change.reason}
                  </span>
                )}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={edit.onEdit}>
              Edit chart…
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={edit.onRemove}>
              Remove from dashboard
            </DropdownMenuItem>
          </>
        ) : view ? (
          <>
            {view.openHref ? (
              <DropdownMenuItem render={<Link href={view.openHref as Route} />}>
                {view.openLabel}
              </DropdownMenuItem>
            ) : null}
            {view.onDownload ? (
              <DropdownMenuItem onClick={view.onDownload}>
                Download data (CSV)
              </DropdownMenuItem>
            ) : null}
            {view.onEdit || view.onRemove ? <DropdownMenuSeparator /> : null}
            {view.onEdit ? (
              <DropdownMenuItem onClick={view.onEdit}>
                Edit chart…
              </DropdownMenuItem>
            ) : null}
            {view.onRemove ? (
              <DropdownMenuItem variant="destructive" onClick={view.onRemove}>
                Remove from dashboard
              </DropdownMenuItem>
            ) : null}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The query of a Number, table or chart widget; a records widget has none. */
function aggregateQuery(
  config: OpenViewDashboardWidgetConfig | null,
): OpenViewDashboardChartQuery | OpenViewDashboardGroupQuery | null {
  return config && "mode" in config.query
    ? (config.query as
        OpenViewDashboardChartQuery | OpenViewDashboardGroupQuery)
    : null;
}

/** A table group's records: the widget's query plus the group (SI-6.2). */
function groupHref(
  moduleId: string,
  input: WidgetLinkInput,
  dimension: WidgetLinkGroup["dimension"],
) {
  return (key: string | null) => {
    const changes = widgetLinkChanges(input, { dimension, key });
    return changes ? `${moduleHref(moduleId)}&changes=${changes}` : null;
  };
}

/** The module page with the widget's filters (BD5), as temporary changes. */
function recordsHref(config: OpenViewDashboardWidgetConfig): string {
  const definition = config.query.definition;
  const changes = encodeTemporaryDefinition({
    logic: definition.logic,
    filters: definition.filters,
    ...("mode" in config.query
      ? {}
      : {
          sort: definition.sort,
          search: definition.search,
          searchFields: definition.searchFields,
        }),
  });
  const href = moduleHref(config.query.moduleId);
  return changes ? `${href}&changes=${changes}` : href;
}

function downloadCsv(
  result: OpenViewAggregateSnapshotResult,
  title: string,
  config: OpenViewDashboardWidgetConfig | null,
) {
  const dateSeries =
    config !== null &&
    "mode" in config.query &&
    config.query.mode === "date_series";
  const csv = serializeCsv([
    [dateSeries ? "Date" : "Group", "Value", "Record count"],
    ...result.items.map((item) => [item.label, item.value, item.recordCount]),
  ]);
  saveFile(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
    `${title.replace(/[^\w -]+/g, "").trim() || "dashboard-data"}.csv`,
  );
}

/**
 * The locked card's lock, drawn here: the shared lucide icon would move into
 * the chunk every cold page loads (tests/http/comms-js-budget.spec.ts).
 */
function LockMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
    >
      <rect width="18" height="11" x="3" y="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}
