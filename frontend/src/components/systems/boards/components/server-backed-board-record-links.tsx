"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import {
  DEFAULT_OVERLAP,
  PANEL_PAGE_SIZE,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { SearchSelect } from "@/components/ui/search-select";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { subscribeWorkspaceInvalidations } from "@/components/systems/shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import {
  invalidatesRecords,
  readStamp,
  recordListDenial,
} from "@/components/systems/openview/adapters/openview-queries";
import {
  getOpenViewDataSourceField,
  listOpenViewDataSourceFields,
  listOpenViewDataSources,
  queryOpenViewRecords,
  type OpenViewDataSource,
  type OpenViewDataSourceField,
  type OpenViewRecord,
} from "@/components/systems/openview/adapters/views-api";
import type { BoardAttachmentVersions } from "../adapters/board-files-api";
import { boardsKeys } from "../adapters/boards-queries";
import {
  addBoardRecordLink,
  listBoardRecordLinks,
  removeBoardRecordLink,
  type BoardRecordLink,
  type BoardEditableRecordLinkTarget,
  type BoardRecordLinkTarget,
} from "../adapters/board-record-links-api";
import { apiErrorReference } from "@/lib/api-errors";
import { useErrorText } from "@/lib/use-error-text";

type Props =
  | {
      access: "read";
      target: BoardRecordLinkTarget;
      /**
       * The reading pane's form: a "Linked records" section that shows only
       * when the content has links (BR12).
       */
      hideWhenEmpty?: boolean;
    }
  | {
      access: "edit";
      target: BoardEditableRecordLinkTarget;
      versions: BoardAttachmentVersions;
      refreshVersions: () => Promise<BoardAttachmentVersions>;
      onBusyChange?: (busy: boolean) => void;
      locked?: boolean;
    };

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409)
      return "This content changed. Reload the editor and try again.";
    if ([401, 403, 404].includes(error.status))
      return "This board, content or record is no longer available to you.";
  }
  return "Record links could not be updated. Try again.";
}

export function recordTitleForLink(
  record: OpenViewRecord,
  titleField: Pick<OpenViewDataSourceField, "id" | "type"> | null,
): string {
  const fallback = `Record ${record.id.slice(0, 8)}`;
  if (!titleField) return fallback;
  const displayValue = record.displayValues[titleField.id];
  if (typeof displayValue === "string" && displayValue.trim())
    return displayValue.slice(0, 100);
  if (titleField.type === "select" || titleField.type === "user")
    return fallback;
  const value = record.data[titleField.id];
  if (typeof value === "string" && value.trim()) return value.slice(0, 100);
  if (typeof value === "number" && Number.isFinite(value))
    return String(value).slice(0, 100);
  return fallback;
}

const getLinkId = (item: BoardRecordLink) => item.id;
const getSourceId = (source: OpenViewDataSource) => source.id;
const getRecordId = (record: OpenViewRecord) => record.id;

type RecordPickerQueryResult = {
  items: OpenViewRecord[];
  hasMore: boolean;
  nextOffset: number;
  titleField: OpenViewDataSourceField | null;
};

async function fetchLinkableRecords(
  moduleId: string,
  sources: readonly OpenViewDataSource[],
  search: string,
  offset: number,
  signal?: AbortSignal,
): Promise<RecordPickerQueryResult> {
  const selectedSource = sources.find((source) => source.id === moduleId);
  const selectedTitleFieldId = selectedSource?.titleFieldId ?? null;
  const fields = await listOpenViewDataSourceFields(moduleId, {
    limit: 100,
    offset: 0,
    signal,
  });
  const nextTitleField = selectedTitleFieldId
    ? await getOpenViewDataSourceField(moduleId, selectedTitleFieldId, signal)
    : null;
  const queryFields = fields.items;
  const searchable = queryFields
    .filter((field) =>
      ["text", "long_text", "email", "url", "select"].includes(field.type),
    )
    .map((field) => ({ fieldId: field.id, expectedType: field.type }));
  const columns = queryFields
    .slice(
      0,
      nextTitleField &&
        !queryFields.some((field) => field.id === nextTitleField.id)
        ? 99
        : 100,
    )
    .map((field) => ({ fieldId: field.id, expectedType: field.type }));
  if (
    nextTitleField &&
    !columns.some((column) => column.fieldId === nextTitleField.id)
  )
    columns.push({
      fieldId: nextTitleField.id,
      expectedType: nextTitleField.type,
    });
  const page = await queryOpenViewRecords({
    moduleId,
    definition: {
      version: 1,
      logic: "and",
      columns,
      filters: [],
      sort: [],
      deleted: "exclude",
      search: searchable.length > 0 ? search.trim() || null : null,
      searchFields: searchable,
    },
    limit: PANEL_PAGE_SIZE,
    offset,
  });
  return {
    items: page.items,
    hasMore: page.pagination.hasMore,
    nextOffset: page.pagination.offset + page.pagination.count,
    titleField: nextTitleField,
  };
}

export function ServerBoardRecordLinks(props: Props) {
  const fieldId = useId();
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const editable = props.access === "edit" ? props : null;
  const kind = props.target.kind;
  const boardId = props.target.boardId;
  const contentId = props.target.contentId;
  const view = props.target.kind === "post" ? props.target.view : null;
  const target = useMemo<BoardRecordLinkTarget>(
    () =>
      kind === "post"
        ? { kind, boardId, contentId, view: view ?? "published" }
        : { kind, boardId, contentId },
    [kind, boardId, contentId, view],
  );
  const targetKey = `${target.kind}:${target.boardId}:${target.contentId}:${target.kind === "post" ? target.view : ""}`;
  // State, not a ref: a read-only pane mounts only after page 1 loads.
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const topRef = useRef<HTMLSpanElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [linksDenied, setLinksDenied] = useState<ApiError | null>(null);
  const [sourcesDenied, setSourcesDenied] = useState<ApiError | null>(null);
  const [recordsDenied, setRecordsDenied] = useState<ApiError | null>(null);
  const [moduleId, setModuleId] = useState("");
  const [titleField, setTitleField] = useState<OpenViewDataSourceField | null>(
    null,
  );
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [recordId, setRecordId] = useState("");
  const [selectedRecordOption, setSelectedRecordOption] = useState<{
    value: string;
    label: string;
  } | null>(null);
  const [pending, setPending] = useState<"add" | "remove" | null>(null);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? null;
  const [notice, setNotice] = useState<string | null>(null);
  const versionsRef = useRef<BoardAttachmentVersions | null>(
    editable?.versions ?? null,
  );
  const busyChange = editable?.onBusyChange;
  const busyChangeRef = useRef(busyChange);
  const boardRevision = editable?.versions.boardRevision ?? null;
  const contentRevision = editable?.versions.contentRevision ?? null;
  const itemsRef = useRef<BoardRecordLink[] | null>(null);

  useLayoutEffect(() => {
    let scroller = root?.parentElement ?? null;
    while (scroller) {
      if (/(auto|scroll)/.test(window.getComputedStyle(scroller).overflowY))
        break;
      scroller = scroller.parentElement;
    }
    setScrollElement(scroller);
  }, [root]);

  useEffect(() => {
    const trimmed = search.trim();
    const timer = setTimeout(
      () => setAppliedSearch(trimmed),
      trimmed ? 200 : 0,
    );
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setRecordsDenied(null);
  }, [appliedSearch, moduleId]);

  useEffect(() => {
    busyChangeRef.current = busyChange;
  }, [busyChange]);
  useEffect(() => {
    if (boardRevision !== null && contentRevision !== null)
      versionsRef.current = { boardRevision, contentRevision };
  }, [boardRevision, contentRevision]);
  useEffect(() => {
    busyChangeRef.current?.(pending !== null);
    return () => busyChangeRef.current?.(false);
  }, [pending]);

  // 1) Existing linked records (server limit le=20).
  const linksQuery = useQuery({
    queryKey: boardsKeys.recordLinks(target),
    queryFn: ({ signal }) => listBoardRecordLinks(target, 0, signal),
    enabled: !suspended && linksDenied === null,
    staleTime: 0,
  });
  const linksFirstPage = useMemo<InfinitePage<BoardRecordLink> | null>(() => {
    if (!linksQuery.data) return null;
    return {
      items: linksQuery.data.items,
      hasMore: linksQuery.data.hasMore,
      nextOffset: linksQuery.data.items.length,
    };
  }, [linksQuery.data]);
  const loadMoreLinks = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<BoardRecordLink>> => {
      const page = await listBoardRecordLinks(target, offset, signal);
      return {
        items: page.items,
        hasMore: page.hasMore,
        nextOffset: offset + page.items.length,
      };
    },
    [target],
  );
  const refreshLinks = useCallback(async () => {
    const result = await linksQuery.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [linksQuery]);
  const handleLinksAccessLost = useCallback(
    (denial: ApiError) => {
      setLinksDenied(denial);
      recordListDenial(
        client,
        [
          denial.status === 404
            ? boardsKeys.recordLinks(target)
            : boardsKeys.recordLinksAll,
        ],
        denial,
      );
    },
    [client, target],
  );
  const linksList = useInfiniteList<BoardRecordLink>({
    resetKey: targetKey,
    firstPage: linksFirstPage,
    firstPageError: linksQuery.error ?? linksDenied,
    readAt: readStamp(linksQuery),
    getId: getLinkId,
    loadPage: loadMoreLinks,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More record links could not be loaded.",
    onRefresh: refreshLinks,
    onAccessLost: handleLinksAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: (_id, index) =>
      root?.querySelectorAll<HTMLElement>("ul > li")[index]?.focus(),
    focusTopRef: topRef,
  });

  useLayoutEffect(() => {
    itemsRef.current = linksFirstPage ? linksList.items : null;
  }, [linksFirstPage, linksList.items]);

  const notifyLinksRef = useRef(linksList.notifyUpdate);
  useLayoutEffect(() => {
    notifyLinksRef.current = linksList.notifyUpdate;
  });
  useEffect(() => {
    const ownerEntity =
      kind === "card"
        ? "board_cards"
        : kind === "post"
          ? "board_posts"
          : "board_events";
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (event.type === "resync") {
          void notifyLinksRef.current({ ownable: false });
          return;
        }
        if (
          event.boardId === boardId &&
          (event.entity === "boards" || event.entity === ownerEntity)
        ) {
          void notifyLinksRef.current({ ownable: true });
          return;
        }
        if (!invalidatesRecords(event.entity)) return;
        if (
          event.moduleId === undefined ||
          itemsRef.current === null ||
          itemsRef.current.some((item) => item.moduleId === event.moduleId)
        )
          void notifyLinksRef.current({ ownable: false });
      },
      () => {
        if (!subscribing) void notifyLinksRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, [boardId, kind]);

  // 2) Linkable modules picker.
  const sourcesQuery = useQuery({
    queryKey: boardsKeys.recordLinkSources,
    queryFn: () =>
      listOpenViewDataSources({ limit: PANEL_PAGE_SIZE, offset: 0 }),
    enabled: props.access === "edit" && !suspended && sourcesDenied === null,
    staleTime: 0,
  });
  const sourcesFirstPage =
    useMemo<InfinitePage<OpenViewDataSource> | null>(() => {
      if (!sourcesQuery.data) return null;
      const p = sourcesQuery.data.pagination;
      return {
        items: sourcesQuery.data.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    }, [sourcesQuery.data]);
  const loadMoreSources = useCallback(
    async ({
      offset,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewDataSource>> => {
      const page = await listOpenViewDataSources({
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
    [],
  );
  const refreshSources = useCallback(async () => {
    const result = await sourcesQuery.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [sourcesQuery]);
  const handleSourcesAccessLost = useCallback(
    (denial: ApiError) => {
      setSourcesDenied(denial);
      recordListDenial(client, [boardsKeys.recordLinkSources], denial);
    },
    [client],
  );
  const sourcesList = useInfiniteList<OpenViewDataSource>({
    resetKey: `sources:${props.access}`,
    firstPage: sourcesFirstPage,
    firstPageError: sourcesQuery.error ?? sourcesDenied,
    readAt: readStamp(sourcesQuery),
    getId: getSourceId,
    loadPage: loadMoreSources,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "Modules could not be loaded.",
    onRefresh: refreshSources,
    onAccessLost: handleSourcesAccessLost,
    enabled: props.access === "edit" && !suspended,
  });

  // 3) Linkable records picker for the selected module.
  const sources = sourcesList.items;
  const recordsQuery = useQuery({
    queryKey: boardsKeys.recordLinkRecords(moduleId, appliedSearch),
    queryFn: ({ signal }) =>
      fetchLinkableRecords(moduleId, sources, appliedSearch, 0, signal),
    enabled:
      props.access === "edit" &&
      Boolean(moduleId) &&
      !suspended &&
      recordsDenied === null,
    staleTime: 0,
  });
  useEffect(() => {
    setTitleField(recordsQuery.data?.titleField ?? null);
  }, [recordsQuery.data?.titleField]);
  const recordsFirstPage = useMemo<InfinitePage<OpenViewRecord> | null>(() => {
    if (!recordsQuery.data) return null;
    return {
      items: recordsQuery.data.items,
      hasMore: recordsQuery.data.hasMore,
      nextOffset: recordsQuery.data.nextOffset,
    };
  }, [recordsQuery.data]);
  const loadMoreRecords = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewRecord>> => {
      const next = await fetchLinkableRecords(
        moduleId,
        sources,
        appliedSearch,
        offset,
        signal,
      );
      return {
        items: next.items,
        hasMore: next.hasMore,
        nextOffset: next.nextOffset,
      };
    },
    [appliedSearch, moduleId, sources],
  );
  const refreshRecords = useCallback(async () => {
    const result = await recordsQuery.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [recordsQuery]);
  const handleRecordsAccessLost = useCallback(
    (denial: ApiError) => {
      setRecordsDenied(denial);
      setTitleField(null);
      recordListDenial(
        client,
        [
          denial.status === 404
            ? boardsKeys.recordLinkRecordsModule(moduleId)
            : boardsKeys.recordLinkRecordsAll,
        ],
        denial,
      );
    },
    [client, moduleId],
  );
  const recordsList = useInfiniteList<OpenViewRecord>({
    resetKey: JSON.stringify([moduleId, appliedSearch]),
    firstPage: recordsFirstPage,
    firstPageError: recordsQuery.error,
    readAt: readStamp(recordsQuery),
    getId: getRecordId,
    loadPage: loadMoreRecords,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "Records could not be loaded.",
    onRefresh: refreshRecords,
    onAccessLost: handleRecordsAccessLost,
    enabled: props.access === "edit" && Boolean(moduleId) && !suspended,
  });

  const activeLinksError =
    linksDenied ?? linksList.accessLost ?? linksQuery.error;
  const linksRefused =
    linksDenied !== null ||
    linksList.accessLost !== null ||
    (activeLinksError instanceof ApiError &&
      isAccessLossStatus(activeLinksError.status));
  const items = linksRefused ? [] : linksList.items;

  const activeSourcesError =
    sourcesDenied ?? sourcesList.accessLost ?? sourcesQuery.error;
  const sourcesRefused =
    sourcesDenied !== null ||
    sourcesList.accessLost !== null ||
    (activeSourcesError instanceof ApiError &&
      isAccessLossStatus(activeSourcesError.status));

  const activeRecordsError =
    recordsDenied ?? recordsList.accessLost ?? recordsQuery.error;
  const recordsRefused =
    recordsDenied !== null ||
    recordsList.accessLost !== null ||
    (activeRecordsError instanceof ApiError &&
      isAccessLossStatus(activeRecordsError.status));
  const records = recordsRefused ? [] : recordsList.items;

  async function mutate(action: "add" | "remove", linkId?: string) {
    if (!editable || editable.locked || pending !== null) return;
    if (action === "add" && !recordId) return;
    setPending(action);
    setError(null);
    setNotice(null);
    const endOwn = linksList.beginOwnChange();
    try {
      const versions = versionsRef.current ?? editable.versions;
      if (action === "add") {
        await addBoardRecordLink(editable.target, recordId, versions);
        setRecordId("");
        setSelectedRecordOption(null);
        await linksList.refresh({ own: true });
      } else if (linkId) {
        await removeBoardRecordLink(editable.target, linkId, versions);
        linksList.removeItem(linkId, targetKey);
      }
      versionsRef.current = await editable.refreshVersions();
      setNotice(action === "add" ? "Record linked." : "Record link removed.");
    } catch (operationError) {
      setError(errorText(operationError), operationError);
    } finally {
      endOwn();
      setPending(null);
    }
  }

  const selectedRecord = records.find((record) => record.id === recordId);
  const paneSection = props.access === "read" && props.hideWhenEmpty === true;
  const initialLinksLoading =
    !linksRefused && !linksFirstPage && linksQuery.isPending;
  const initialLinksError =
    linksRefused || (!linksFirstPage && linksQuery.isError);
  if (
    paneSection &&
    (initialLinksLoading ||
      (!initialLinksError && linksFirstPage !== null && items.length === 0))
  )
    return null;

  const sourcesErrorMessage =
    sourcesRefused ||
    (!sourcesFirstPage && sourcesQuery.isError) ||
    sourcesList.error
      ? "Modules could not be loaded."
      : undefined;
  const recordsErrorMessage =
    recordsRefused ||
    (!recordsFirstPage && recordsQuery.isError) ||
    recordsList.error
      ? "Records could not be loaded."
      : undefined;

  return (
    <section
      ref={setRoot}
      aria-label={paneSection ? "Linked records" : "Record links"}
      className="space-y-3"
    >
      <span ref={topRef} tabIndex={-1} className="sr-only outline-none">
        {paneSection ? "Linked records" : "Record links"}
      </span>
      {paneSection ? (
        <h3 data-slot="section-title" className="text-sm font-medium">
          Linked records
        </h3>
      ) : (
        <h4 className="text-sm font-semibold">Record links</h4>
      )}
      {initialLinksLoading && <p role="status">Loading linked records…</p>}
      {initialLinksError && (
        <ReadError
          message="Record links could not be loaded."
          reference={apiErrorReference(activeLinksError)}
          onRetry={() => {
            setLinksDenied(null);
            void linksQuery.refetch({ cancelRefetch: false });
          }}
        />
      )}
      {!linksRefused && !initialLinksError && linksList.hasUpdates ? (
        <InfiniteListUpdates onRefresh={() => void linksList.refresh()} />
      ) : null}
      {!initialLinksLoading &&
        !initialLinksError &&
        linksFirstPage !== null &&
        (items.length === 0 ? (
          <p className="text-muted-foreground text-sm">No linked records.</p>
        ) : (
          <>
            <ul className="space-y-2">
              {items.map((item) => (
                <li
                  key={item.id}
                  tabIndex={-1}
                  className="focus-visible:ring-ring flex flex-wrap items-center justify-between gap-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset"
                >
                  {item.available && item.url ? (
                    <a
                      href={item.url}
                      className="text-primary underline underline-offset-2"
                    >
                      {item.label}
                    </a>
                  ) : (
                    <span>{item.label} · Record unavailable</span>
                  )}
                  {editable && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending !== null || editable.locked}
                      onClick={() => void mutate("remove", item.id)}
                      aria-label={`Remove ${item.label} record link`}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <InfiniteListEnd
              hasMore={linksList.hasMore}
              loadingMore={linksList.loadingMore}
              error={linksList.error}
              loadedPages={linksList.loadedPages}
              itemCount={items.length}
              stalled={linksList.stalled}
              hasUpdates={linksList.hasUpdates}
              sentinelRef={linksList.sentinelRef}
              loadMoreButtonRef={linksList.loadMoreButtonRef}
              containerRef={linksList.endContainerRef}
              statusRef={linksList.statusRef}
              endRef={linksList.endRef}
              retryTargetRef={linksList.retryTargetRef}
              onLoadMore={() => void linksList.loadMore()}
              onRetry={() => void linksList.retry()}
              onRefresh={() => void linksList.refresh()}
              className="px-0"
            />
          </>
        ))}
      {editable && !editable.locked && items.length < 20 && (
        <div className="space-y-3 rounded-lg border p-3">
          <p className="text-sm font-medium">Link an existing record</p>
          {/* "Module", the word the rest of the product uses (C5). */}
          <SearchSelect
            id={`${fieldId}-module`}
            label="Module"
            popupClassName="slim-ui"
            value={moduleId}
            placeholder="Choose a module"
            emptyMessage="No modules available."
            options={(sourcesRefused ? [] : sources).map((source) => ({
              value: source.id,
              label: source.name,
            }))}
            loading={
              !sourcesRefused && !sourcesFirstPage && sourcesQuery.isPending
            }
            loadingMore={sourcesList.loadingMore}
            error={sourcesErrorMessage}
            reference={
              sourcesRefused || (!sourcesFirstPage && sourcesQuery.isError)
                ? apiErrorReference(activeSourcesError)
                : (sourcesList.error?.reference ?? undefined)
            }
            onRetry={() => {
              if (
                sourcesRefused ||
                (!sourcesFirstPage && sourcesQuery.isError)
              ) {
                setSourcesDenied(null);
                void sourcesQuery.refetch({ cancelRefetch: false });
              } else {
                void sourcesList.retry();
              }
            }}
            hasMore={sourcesRefused ? false : sourcesList.hasMore}
            onLoadMore={() => void sourcesList.loadMore()}
            onValueChange={(nextId) => {
              setModuleId(nextId);
              setRecordId("");
              setSelectedRecordOption(null);
              setSearch("");
              setAppliedSearch("");
              setRecordsDenied(null);
              setTitleField(null);
            }}
          />
          {moduleId && (
            <SearchSelect
              id={`${fieldId}-record`}
              label="Record"
              popupClassName="slim-ui"
              value={recordId}
              placeholder="Choose a record"
              searchPlaceholder="Search records"
              emptyMessage="No records match."
              options={records.map((record) => ({
                value: record.id,
                label: recordTitleForLink(record, titleField),
              }))}
              selectedOption={selectedRecordOption ?? undefined}
              search={search}
              onSearchChange={(value) => {
                setSearch(value.slice(0, 240));
                setRecordId("");
                setSelectedRecordOption(null);
              }}
              loading={
                !recordsRefused && !recordsFirstPage && recordsQuery.isPending
              }
              loadingMore={recordsList.loadingMore}
              error={recordsErrorMessage}
              reference={
                recordsRefused || (!recordsFirstPage && recordsQuery.isError)
                  ? apiErrorReference(activeRecordsError)
                  : (recordsList.error?.reference ?? undefined)
              }
              onRetry={() => {
                if (
                  recordsRefused ||
                  (!recordsFirstPage && recordsQuery.isError)
                ) {
                  // The refusal stays shown until the new read succeeds.
                  void recordsQuery
                    .refetch({ cancelRefetch: false })
                    .then((result) => {
                      if (!result.isError) setRecordsDenied(null);
                    });
                } else {
                  void recordsList.retry();
                }
              }}
              hasMore={recordsRefused ? false : recordsList.hasMore}
              onLoadMore={() => void recordsList.loadMore()}
              onValueChange={(nextId) => {
                setRecordId(nextId);
                const found = records.find((record) => record.id === nextId);
                setSelectedRecordOption(
                  found
                    ? {
                        value: found.id,
                        label: recordTitleForLink(found, titleField),
                      }
                    : null,
                );
              }}
            />
          )}
          {/* A plain box: in the space-y stack, the reason's text after the
              button must not give the button a bottom margin. */}
          <div>
            <DisabledReason
              stable
              reason={
                pending === "remove"
                  ? "Wait for the record link to be removed."
                  : pending === null && !selectedRecord
                    ? "Choose a record to link first."
                    : null
              }
            >
              <Button
                type="button"
                disabled={!selectedRecord}
                pending={pending === "add"}
                pendingLabel="Linking…"
                onClick={() => void mutate("add")}
              >
                Link record
              </Button>
            </DisabledReason>
          </div>
        </div>
      )}
      {error && (
        <Alert variant="destructive" reference={errorFailure?.reference}>
          {error}
        </Alert>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
