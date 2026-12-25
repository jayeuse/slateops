"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
} from "react";
import { ApiError } from "@/lib/api";
import {
  apiErrorMessage,
  apiErrorReference,
  errorTextFor,
  type ApiErrorText,
} from "@/lib/api-errors";
import {
  recordSaveErrorMessage,
  referenceableSaveError,
} from "../adapters/guards-api";
import type {
  OpenViewDataSource,
  OpenViewDataSourceField,
  OpenViewRecord,
} from "../adapters/views-api";
import {
  assignOpenViewRecordLink,
  getOpenViewRecord,
  linkOpenViewRecords,
  listOpenViewLinks,
  listOpenViewRecordLinks,
  listOpenViewRelationshipFields,
  searchOpenViewLinkTargets,
  unlinkOpenViewRecords,
  type OpenViewRelationship,
  type OpenViewRelationshipField,
} from "../adapters/records-api";
import {
  readStamp,
  recordListDenial,
  fieldsFirstPageOptions,
} from "../adapters/openview-queries";
import {
  openViewRecordFieldValue,
  openViewRecordTitle,
} from "../domain/record-display";
import {
  LINK_BATCH_LIMIT,
  linkCellText,
  linkDoneMessage,
  linkExtraFields,
  linkQueue,
  linkStopMessage,
} from "../domain/link-table";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { ErrorReference } from "@/components/ui/error-reference";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_OVERLAP,
  PANEL_PAGE_SIZE,
  SEARCH_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";

import {
  useOpenViewDepartmentNames,
  useOpenViewSource,
} from "../hooks/use-openview-catalog";
import { LinksPanelSkeleton } from "./openview-skeletons";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";

const SEARCHABLE = new Set(["text", "long_text", "email", "url", "select"]);

const linkKeys = {
  fields: (moduleId: string) =>
    ["openview", "record-controls", "link-fields", moduleId] as const,
  links: (recordId: string) =>
    ["openview", "record-controls", "links", recordId] as const,
  // Keep uncertain writes through tab unmounts in this account's QueryClient.
  writeCheck: (recordId: string) =>
    ["openview", "record-controls", "link-write-check", recordId] as const,
  record: (recordId: string) =>
    ["openview", "record-controls", "record", recordId] as const,
};

type RelationshipWriteCheck = {
  id: string;
  state: "writing" | "unknown" | "retry";
  operation: "link" | "unlink";
  fieldId: string;
  sourceRecordId: string;
  targetRecordId: string;
  relationshipId: string | null;
  search: string;
};

type RelationshipLinkState = {
  writeCheck: RelationshipWriteCheck | null;
  setWriteCheck: (next: RelationshipWriteCheck | null) => void;
  getWriteCheck: () => RelationshipWriteCheck | null;
  readLinks: (check: RelationshipWriteCheck) => Promise<OpenViewRelationship[]>;
  storeLinks: (
    next: OpenViewRelationship[],
    check: RelationshipWriteCheck,
  ) => void;
  invalidateLinks: () => void;
  /** Read the links again now, so a picker that stays open drops linked rows. */
  refreshLinks: () => Promise<void>;
  /** Show a saved link at once and keep the list's own change marked. */
  linkAdded: (message: string) => void;
  /** Take a removed link out in place, keeping loaded pages and scroll. */
  linkRemoved: (relationshipId: string | null, message: string) => void;
  beginOwnChange: () => () => void;
};

type RecordLinksPanelProps = {
  record: OpenViewRecord;
  dataSources: readonly OpenViewDataSource[];
  canWrite: boolean;
  onChanged: (message: string) => void;
};

function isBusyRelationship(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 503 &&
    (error.code === "relationship_busy" ||
      error.details === "Relationship operation is temporarily unavailable")
  );
}

function hasUnresolvedWrite(check: RelationshipWriteCheck | null): boolean {
  return check?.state === "writing" || check?.state === "unknown";
}

function containsRelationship(
  links: readonly OpenViewRelationship[],
  expected: Pick<
    RelationshipWriteCheck,
    "fieldId" | "sourceRecordId" | "targetRecordId"
  >,
): boolean {
  return links.some(
    (link) =>
      link.fieldId === expected.fieldId &&
      link.sourceRecordId === expected.sourceRecordId &&
      link.targetRecordId === expected.targetRecordId,
  );
}

/**
 * The department of a linked data source, named only when it differs from the
 * department of the record being viewed, so a person knows where it lives.
 */
function useOtherDepartmentName(
  dataSources: readonly OpenViewDataSource[],
  homeModuleId: string,
  linkedModuleId: string | undefined,
): string | null {
  const homeSource = useOpenViewSource(dataSources, homeModuleId);
  const linkedSource = useOpenViewSource(dataSources, linkedModuleId);
  const home = homeSource?.departmentId;
  const linked = linkedSource?.departmentId;
  const names = useOpenViewDepartmentNames(
    linked && home !== linked ? [linked] : [],
  );
  return home && linked && home !== linked ? (names.get(linked) ?? null) : null;
}

function LinkedRecordName({
  id,
  recordId,
  homeModuleId,
  dataSources,
}: {
  id?: string;
  recordId: string;
  /** The module of the record whose links are shown. */
  homeModuleId: string;
  dataSources: readonly OpenViewDataSource[];
}) {
  const linked = useQuery({
    queryKey: linkKeys.record(recordId),
    queryFn: () => getOpenViewRecord(recordId),
    retry: false,
  });
  const source = useOpenViewSource(dataSources, linked.data?.moduleId);
  const department = useOtherDepartmentName(
    dataSources,
    homeModuleId,
    linked.data?.moduleId,
  );
  if (linked.isPending)
    return (
      <span id={id} className="text-muted-foreground">
        Loading…
      </span>
    );
  if (!linked.data)
    return (
      <span id={id} className="text-muted-foreground">
        Record unavailable
      </span>
    );
  return (
    <span id={id} className="min-w-0">
      <span className="block wrap-anywhere">
        {openViewRecordTitle(linked.data, source?.titleFieldId)}
      </span>
      {source ? (
        <span className="text-muted-foreground block text-xs">
          {department ? `${source.name} · ${department}` : source.name}
        </span>
      ) : null}
    </span>
  );
}

/** The extra target-field cells of a linked record; it reads the record cache. */
function LinkedRecordCells({
  recordId,
  columns,
}: {
  recordId: string;
  columns: readonly OpenViewDataSourceField[];
}) {
  const linked = useQuery({
    queryKey: linkKeys.record(recordId),
    queryFn: () => getOpenViewRecord(recordId),
    retry: false,
  });
  return columns.map((column) => (
    <TableCell
      key={column.id}
      className="text-muted-foreground hidden min-w-0 wrap-anywhere sm:table-cell"
    >
      {linked.data
        ? linkCellText(openViewRecordFieldValue(linked.data, column))
        : "—"}
    </TableCell>
  ));
}

function LinkPicker({
  field,
  record,
  linkedIds,
  dataSources,
  linkState,
  scrollElement,
  onLinked,
  onCancel,
}: {
  field: OpenViewRelationshipField & { targetModuleId: string };
  record: OpenViewRecord;
  linkedIds: ReadonlySet<string>;
  dataSources: readonly OpenViewDataSource[];
  linkState: RelationshipLinkState;
  scrollElement: HTMLElement | null;
  onLinked: (message: string) => void;
  onCancel: () => void;
}) {
  const initialCheck =
    linkState.writeCheck?.operation === "link" &&
    linkState.writeCheck.fieldId === field.id
      ? linkState.writeCheck
      : null;
  const [search, setSearch] = useState(initialCheck?.search ?? "");
  const [submitted, setSubmitted] = useState<string | null>(
    initialCheck?.search ?? null,
  );
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorText | null>(null);
  // Several records can be picked at once; the order is the order of saving.
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [running, setRunning] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const pickedTitles = useRef(new Map<string, string>());
  const mounted = useRef(true);
  const searchId = `link-search-${field.id}`;
  useEffect(() => {
    mounted.current = true;
    document.getElementById(searchId)?.focus();
    return () => {
      mounted.current = false;
    };
  }, [searchId]);
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const targetFields = useQuery({
    ...fieldsFirstPageOptions(field.targetModuleId),
    enabled: !suspended,
  });
  const target = useOpenViewSource(dataSources, field.targetModuleId);
  const targetDepartment = useOtherDepartmentName(
    dataSources,
    record.moduleId,
    field.targetModuleId,
  );
  const fields = targetFields.data?.items ?? [];
  const titleField =
    fields.find((item) => item.id === target?.titleFieldId) ??
    fields.find((item) => SEARCHABLE.has(item.type)) ??
    fields[0];
  const extraFields = linkExtraFields(fields, titleField?.id);
  const [searchRun, setSearchRun] = useState(0);
  const searchFields = useMemo(
    () =>
      fields
        .filter((item) => SEARCHABLE.has(item.type))
        .map((item) => ({ fieldId: item.id, expectedType: item.type })),
    [fields],
  );
  const definition = useMemo(
    () => ({
      version: 1 as const,
      logic: "and" as const,
      columns: [titleField, ...extraFields].flatMap((item) =>
        item ? [{ fieldId: item.id, expectedType: item.type }] : [],
      ),
      filters: [],
      sort: [],
      deleted: "exclude" as const,
      search: submitted || null,
      searchFields,
    }),
    [submitted, titleField, extraFields, searchFields],
  );
  const resultsKey = useMemo(
    () =>
      [
        "openview",
        "record-controls",
        "link-search",
        field.targetModuleId,
        submitted,
        searchRun,
        titleField?.id,
        fields.map((item) => item.id),
        SEARCH_PAGE_SIZE,
      ] as const,
    [field.targetModuleId, submitted, searchRun, titleField?.id, fields],
  );
  const results = useQuery({
    queryKey: resultsKey,
    enabled: submitted !== null && targetFields.isSuccess && !suspended,
    retry: false,
    queryFn: ({ signal }) =>
      searchOpenViewLinkTargets({
        moduleId: field.targetModuleId,
        offset: 0,
        limit: SEARCH_PAGE_SIZE,
        definition,
        signal,
      }),
  });
  const resultsFirstPage = useMemo<InfinitePage<OpenViewRecord> | null>(() => {
    if (!results.data) return null;
    const p = results.data.pagination;
    return {
      items: results.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [results.data]);
  const loadResultsPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewRecord>> => {
      const page = await searchOpenViewLinkTargets({
        moduleId: field.targetModuleId,
        offset,
        limit: SEARCH_PAGE_SIZE,
        definition,
        signal,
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
    [definition, field.targetModuleId],
  );
  const refreshResults = useCallback(async () => {
    const query = client
      .getQueryCache()
      .find({ queryKey: resultsKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await results.refetch();
    if (result.isError) throw result.error;
  }, [client, results, resultsKey]);
  const resetKey = useMemo(
    () =>
      JSON.stringify({
        fieldId: field.id,
        moduleId: field.targetModuleId,
        submitted,
        searchRun,
        titleFieldId: titleField?.id ?? null,
        fields: fields.map((item) => item.id),
        limit: SEARCH_PAGE_SIZE,
      }),
    [
      field.id,
      field.targetModuleId,
      submitted,
      searchRun,
      titleField?.id,
      fields,
    ],
  );
  const handleResultsAccessLost = useCallback(
    (error: ApiError) => {
      const targetKeys =
        error.status === 401
          ? [["openview", "record-controls", "link-search"]]
          : [
              [
                "openview",
                "record-controls",
                "link-search",
                field.targetModuleId,
              ],
            ];
      recordListDenial(client, targetKeys, error);
    },
    [client, field.targetModuleId],
  );
  const pickerRef = useRef<HTMLDivElement>(null);
  const focusPickerTarget = useCallback((id: string) => {
    const row = [
      ...(pickerRef.current?.querySelectorAll<HTMLElement>(
        "tr[data-target-id]",
      ) ?? []),
    ].find((item) => item.dataset.targetId === id);
    if (!row) return;
    (row.querySelector<HTMLElement>("button, input") ?? row).focus();
  }, []);
  const handleResultsFocus = useCallback(
    (id: string) => focusPickerTarget(id),
    [focusPickerTarget],
  );
  const searchList = useInfiniteList<OpenViewRecord>({
    resetKey,
    firstPage: resultsFirstPage,
    firstPageError: results.error,
    readAt: readStamp(results),
    getId: (row) => row.id,
    loadPage: loadResultsPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More records could not be loaded.",
    onRefresh: refreshResults,
    onAccessLost: handleResultsAccessLost,
    scrollElement,
    enabled: submitted !== null && targetFields.isSuccess && !suspended,
    onFocusItem: handleResultsFocus,
  });
  const candidates = searchList.items;
  const pickerEndFocusRef = useRef(false);
  const pickerPrevIdsRef = useRef<Set<string>>(new Set());
  const pendingPickerFocusRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const ids = searchList.items.map((item) => item.id);
    const previous = pickerPrevIdsRef.current;
    pickerPrevIdsRef.current = new Set(ids);
    if (!pickerEndFocusRef.current) return;
    pickerEndFocusRef.current = false;
    pendingPickerFocusRef.current = ids.find((id) => !previous.has(id)) ?? null;
  }, [searchList.items]);
  useEffect(() => {
    if (searchList.stalled || searchList.error)
      pickerEndFocusRef.current = false;
  }, [searchList.error, searchList.stalled]);
  // Only the current candidate collection needs occupancy checks. Exact target
  // filters cannot miss an edge beyond an unrelated field-link page. Each
  // loaded page is checked once and its occupied ids are kept.
  const [occupancy, setOccupancy] = useState<{
    key: string;
    checked: Set<string>;
    taken: Set<string>;
  } | null>(null);
  const occupancyState = occupancy?.key === resetKey ? occupancy : null;
  const occupiedIds = occupancyState?.taken ?? new Set<string>();
  const unchecked = useMemo(() => {
    if (field.multipleSources) return [];
    const checked = occupancyState?.checked ?? new Set<string>();
    return candidates.filter(
      (candidate) =>
        candidate.id !== record.id &&
        !linkedIds.has(candidate.id) &&
        !checked.has(candidate.id),
    );
  }, [field.multipleSources, candidates, occupancyState, record.id, linkedIds]);
  const uncheckedKey = unchecked.map((candidate) => candidate.id).join(",");
  const taken = useQuery({
    queryKey: [
      "openview",
      "record-controls",
      "candidate-occupancy",
      field.id,
      resetKey,
      uncheckedKey,
    ],
    enabled:
      !suspended &&
      !field.multipleSources &&
      results.isSuccess &&
      searchList.loadedPages > 0 &&
      unchecked.length > 0,
    queryFn: async ({ signal }) => {
      const occupied: string[] = [];
      // Bound concurrency to one: these are at most the user-requested search
      // pages, never a crawl of the field's complete relationship collection.
      for (const candidate of unchecked) {
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        const page = await client.fetchQuery({
          queryKey: [
            "openview",
            "record-controls",
            "target-occupancy",
            field.id,
            candidate.id,
          ],
          queryFn: () =>
            listOpenViewLinks({
              fieldId: field.id,
              targetRecordId: candidate.id,
              limit: 1,
              offset: 0,
              signal,
            }),
          staleTime: 0,
        });
        if (page.pagination.count > 0) occupied.push(candidate.id);
      }
      return occupied;
    },
  });
  useEffect(() => {
    if (!taken.isSuccess || !taken.data) return;
    const ids = unchecked.map((candidate) => candidate.id);
    setOccupancy((previous) => {
      const base =
        previous?.key === resetKey
          ? previous
          : {
              key: resetKey,
              checked: new Set<string>(),
              taken: new Set<string>(),
            };
      const checked = new Set(base.checked);
      for (const id of ids) checked.add(id);
      const occupied = new Set(base.taken);
      for (const id of taken.data) occupied.add(id);
      return { key: resetKey, checked, taken: occupied };
    });
  }, [resetKey, taken.data, taken.isSuccess, unchecked]);

  /** What an authoritative read says about a link whose save was uncertain. */
  const reconcileLink = async (
    check: RelationshipWriteCheck,
  ): Promise<"saved" | "missing" | "unknown" | "stale"> => {
    try {
      const refreshed = await linkState.readLinks(check);
      if (linkState.getWriteCheck()?.id !== check.id) return "stale";
      linkState.storeLinks(refreshed, check);
      if (containsRelationship(refreshed, check)) {
        linkState.setWriteCheck(null);
        if (mounted.current) setError(null);
        return "saved";
      }
      linkState.setWriteCheck({ ...check, state: "retry" });
      return "missing";
    } catch {
      // Keep the unknown result guarded until an authoritative read succeeds.
      return "unknown";
    }
  };

  const checkAgain = async () => {
    const check = linkState.getWriteCheck();
    if (
      !check ||
      check.operation !== "link" ||
      check.fieldId !== field.id ||
      check.state !== "unknown" ||
      pendingId !== null
    )
      return;
    const nextCheck = { ...check, id: crypto.randomUUID() };
    linkState.setWriteCheck(nextCheck);
    setPendingId(nextCheck.targetRecordId);
    setError(null);
    const endOwn = linkState.beginOwnChange();
    try {
      const outcome = await reconcileLink(nextCheck);
      if (outcome === "saved" && mounted.current)
        onLinked(`Linked in ${field.name}.`);
    } finally {
      endOwn();
      setPendingId(null);
    }
  };

  /**
   * Save one link. "unconfirmed" means the save may or may not have happened;
   * the write check then holds the retry or check-again state.
   */
  const linkOne = async (
    targetRecordId: string,
  ): Promise<
    | { status: "saved" }
    | { status: "failed"; message: string; reference: string | undefined }
    | { status: "unconfirmed" }
    | { status: "skipped" }
  > => {
    const unresolved = linkState.getWriteCheck();
    if (pendingId !== null || hasUnresolvedWrite(unresolved))
      return { status: "skipped" };
    const check: RelationshipWriteCheck = {
      id: crypto.randomUUID(),
      state: "writing",
      operation: "link",
      fieldId: field.id,
      sourceRecordId: record.id,
      targetRecordId,
      relationshipId: null,
      search,
    };
    linkState.setWriteCheck(check);
    setPendingId(targetRecordId);
    setError(null);
    try {
      if (field.multipleTargets)
        await linkOpenViewRecords({
          fieldId: field.id,
          sourceRecordId: record.id,
          targetRecordId,
        });
      else
        await assignOpenViewRecordLink({
          fieldId: field.id,
          sourceRecordId: record.id,
          targetRecordId,
        });
      linkState.setWriteCheck(null);
      linkState.invalidateLinks();
      return { status: "saved" };
    } catch (caught) {
      if (isBusyRelationship(caught)) {
        const uncertain = { ...check, state: "unknown" as const };
        linkState.setWriteCheck(uncertain);
        const outcome = await reconcileLink(uncertain);
        if (outcome === "saved") {
          linkState.invalidateLinks();
          return { status: "saved" };
        }
        return { status: "unconfirmed" };
      }
      linkState.setWriteCheck(null);
      const alreadyLinked =
        caught instanceof ApiError &&
        typeof caught.details === "string" &&
        /already has a relationship source/i.test(caught.details);
      const message = alreadyLinked
        ? "That record is already linked from another record in this field. Remove that link first."
        : recordSaveErrorMessage(caught, "The link could not be saved.");
      return {
        status: "failed",
        message,
        reference: alreadyLinked
          ? undefined
          : apiErrorReference(referenceableSaveError(caught)),
      };
    } finally {
      setPendingId(null);
    }
  };

  const choose = async (targetRecordId: string) => {
    const endOwn = linkState.beginOwnChange();
    try {
      const outcome = await linkOne(targetRecordId);
      if (!mounted.current) return;
      if (outcome.status === "saved") onLinked(`Linked in ${field.name}.`);
      else if (outcome.status === "failed")
        setError({ message: outcome.message, reference: outcome.reference });
    } finally {
      endOwn();
    }
  };

  const togglePicked = (row: OpenViewRecord, on: boolean) => {
    const title = openViewRecordTitle(row, titleField?.id);
    pickedTitles.current.set(row.id, title);
    setNote("");
    setPicked((current) =>
      on
        ? current.includes(row.id) || current.length >= LINK_BATCH_LIMIT
          ? current
          : [...current, row.id]
        : current.filter((id) => id !== row.id),
    );
  };

  /** Save the picked records one at a time; stop at the first that fails. */
  const linkPicked = async () => {
    const queue = linkQueue(picked, linkedIds);
    if (queue.length === 0 || running) return;
    setNote("");
    setError(null);
    let saved = 0;
    setRunning({ done: 0, total: queue.length });
    const endOwn = linkState.beginOwnChange();
    try {
      for (const id of queue) {
        const outcome = await linkOne(id);
        if (!mounted.current) return;
        if (outcome.status === "saved") {
          saved += 1;
          setRunning({ done: saved, total: queue.length });
          setPicked((current) => current.filter((item) => item !== id));
          continue;
        }
        if (saved > 0) await linkState.refreshLinks();
        const title = pickedTitles.current.get(id) ?? "That record";
        if (outcome.status === "failed")
          setError({
            message: linkStopMessage({
              saved,
              total: queue.length,
              title,
              reason: outcome.message,
            }),
            reference: outcome.reference,
          });
        else
          setNote(
            linkStopMessage({
              saved,
              total: queue.length,
              title,
              reason: null,
            }),
          );
        return;
      }
      onLinked(linkDoneMessage(saved, field.name));
    } finally {
      endOwn();
      if (mounted.current) setRunning(null);
    }
  };

  const currentCheck = linkState.writeCheck;
  const unresolvedCheck = hasUnresolvedWrite(currentCheck);
  const retryTargetId =
    currentCheck?.state === "retry" &&
    currentCheck.operation === "link" &&
    currentCheck.fieldId === field.id
      ? currentCheck.targetRecordId
      : null;
  const resolutionNotice =
    currentCheck?.state === "unknown" &&
    currentCheck.operation === "link" &&
    currentCheck.fieldId === field.id
      ? pendingId === null
        ? "We couldn’t confirm whether the link was saved. Check again before retrying."
        : ""
      : retryTargetId
        ? "The link was not saved. Try again."
        : "";
  const visibleError: ApiErrorText | null =
    error ?? (resolutionNotice ? errorTextFor(resolutionNotice) : null);

  const pendingOccupancyIds = new Set(
    unchecked.map((candidate) => candidate.id),
  );
  const rows = candidates.filter(
    (row) =>
      row.id !== record.id &&
      !linkedIds.has(row.id) &&
      !pendingOccupancyIds.has(row.id) &&
      (field.multipleSources ||
        (Boolean(occupancyState?.checked.has(row.id)) &&
          !occupiedIds.has(row.id))),
  );
  const searchError =
    searchList.accessLost ??
    results.error ??
    (field.multipleSources ? null : taken.error);
  const occupancyWaiting =
    !field.multipleSources &&
    candidates.length > 0 &&
    pendingOccupancyIds.size > 0;
  const multi = field.multipleTargets;
  const busy = pendingId !== null || unresolvedCheck || running !== null;
  const allPicked =
    rows.length > 0 && rows.every((row) => picked.includes(row.id));
  const toggleAll = (on: boolean) => {
    setNote("");
    for (const row of rows)
      pickedTitles.current.set(
        row.id,
        openViewRecordTitle(row, titleField?.id),
      );
    setPicked((current) =>
      on
        ? [
            ...current,
            ...rows.map((row) => row.id).filter((id) => !current.includes(id)),
          ].slice(0, LINK_BATCH_LIMIT)
        : current.filter((id) => !rows.some((row) => row.id === id)),
    );
  };
  useLayoutEffect(() => {
    const targetId = pendingPickerFocusRef.current;
    if (!targetId) return;
    const row = [
      ...(pickerRef.current?.querySelectorAll<HTMLElement>(
        "tr[data-target-id]",
      ) ?? []),
    ].find((item) => item.dataset.targetId === targetId);
    if (!row) return;
    pendingPickerFocusRef.current = null;
    (row.querySelector<HTMLElement>("button, input") ?? row).focus();
  }, [rows.length]);
  const searchEndFocus = () =>
    Boolean(
      document.activeElement &&
      searchList.endContainerRef.current?.contains(document.activeElement),
    );
  return (
    <div
      ref={pickerRef}
      className="bg-muted shadow-well rounded-concentric flex min-w-0 flex-col gap-3 border p-3 [--r-border:1px] [--r-inset:20px] [--r-parent:var(--radius-overlay)]"
    >
      <form
        className="flex min-w-0 flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted(search.trim());
          setSearchRun((value) => value + 1);
        }}
      >
        <Field className="min-w-0 basis-full sm:flex-1 sm:basis-auto">
          <FieldLabel htmlFor={`link-search-${field.id}`}>
            Find a record in {target?.name ?? "the linked data source"}
            {targetDepartment ? (
              <span className="text-muted-foreground font-normal">
                {` · ${targetDepartment}`}
              </span>
            ) : null}
          </FieldLabel>
          <Input
            id={searchId}
            value={search}
            maxLength={240}
            disabled={unresolvedCheck}
            onChange={(event) => {
              const next = event.target.value;
              setSearch(next);
              const check = linkState.getWriteCheck();
              if (
                check?.state === "retry" &&
                check.operation === "link" &&
                check.fieldId === field.id &&
                check.search !== next
              )
                linkState.setWriteCheck(null);
            }}
          />
        </Field>
        <DisabledReason
          stable
          reason={
            !targetFields.isSuccess
              ? "Wait for the fields to load."
              : unresolvedCheck
                ? "Wait for the link check to finish."
                : null
          }
        >
          <Button
            type="submit"
            variant="outline"
            disabled={!targetFields.isSuccess || unresolvedCheck}
          >
            Search records
          </Button>
        </DisabledReason>
        <Button
          type="button"
          variant="ghost"
          onClick={onCancel}
          disabled={unresolvedCheck || running !== null}
        >
          Cancel
        </Button>
      </form>
      {targetFields.isError ? (
        <p role="alert" className="text-destructive text-sm">
          The linked data source is not available to you.
        </p>
      ) : null}
      {visibleError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive text-sm">
            {visibleError.message}
            <ErrorReference id={visibleError.reference} />
          </p>
          {currentCheck?.state === "unknown" &&
          currentCheck.operation === "link" &&
          currentCheck.fieldId === field.id &&
          pendingId === null ? (
            <Button
              type="button"
              variant="outline"
              disabled={pendingId !== null}
              onClick={() => void checkAgain()}
            >
              Check again
            </Button>
          ) : null}
        </div>
      ) : null}
      {note ? (
        <p role="status" className="text-muted-foreground text-sm">
          {note}
        </p>
      ) : null}
      {currentCheck?.operation === "link" &&
      currentCheck.fieldId === field.id &&
      currentCheck.state === "writing" ? (
        <p role="status" className="text-muted-foreground text-sm">
          Saving this link…
        </p>
      ) : null}
      {currentCheck?.operation === "link" &&
      currentCheck.fieldId === field.id &&
      currentCheck.state === "unknown" &&
      pendingId !== null ? (
        <p role="status" className="text-muted-foreground text-sm">
          Checking whether the link was saved…
        </p>
      ) : null}
      {submitted === null ? null : results.isPending ||
        (occupancyWaiting && rows.length === 0 && !searchError) ? (
        <p role="status" className="text-muted-foreground text-sm">
          Searching…
        </p>
      ) : searchError ? (
        <p role="alert" className="text-destructive text-sm">
          {apiErrorMessage(
            searchError,
            "Records could not be searched. Try the search again.",
          )}
          <ErrorReference id={apiErrorReference(searchError)} />
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {field.multipleSources
            ? "No records to link. Try another search."
            : "No records to link. Records already linked from another record are not listed. Try another search."}
        </p>
      ) : (
        <Table aria-label={`Records to link in ${field.name}`}>
          <TableHeader>
            <TableRow>
              {multi ? (
                <TableHead className="w-11 p-0">
                  <label className="flex min-h-11 min-w-11 items-center justify-center">
                    <Checkbox
                      aria-label="Select all loaded linked records"
                      checked={allPicked}
                      disabled={busy}
                      onCheckedChange={(on) => toggleAll(on)}
                    />
                  </label>
                </TableHead>
              ) : null}
              <TableHead>{titleField?.name ?? "Record"}</TableHead>
              {extraFields.map((extra) => (
                <TableHead key={extra.id} className="hidden sm:table-cell">
                  {extra.name}
                </TableHead>
              ))}
              <TableHead className="w-24">
                <span className="sr-only">Action</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const title = openViewRecordTitle(row, titleField?.id);
              const isPicked = picked.includes(row.id);
              return (
                <TableRow
                  key={row.id}
                  data-target-id={row.id}
                  data-state={isPicked ? "selected" : undefined}
                >
                  {multi ? (
                    <TableCell className="w-11 p-0">
                      <label className="flex min-h-11 min-w-11 items-center justify-center">
                        <Checkbox
                          aria-label={`Select ${title}`}
                          checked={isPicked}
                          disabled={
                            busy ||
                            (!isPicked && picked.length >= LINK_BATCH_LIMIT)
                          }
                          onCheckedChange={(on) => togglePicked(row, on)}
                        />
                      </label>
                    </TableCell>
                  ) : null}
                  <TableCell className="min-w-0 text-sm wrap-anywhere whitespace-normal">
                    {title}
                  </TableCell>
                  {extraFields.map((extra) => (
                    <TableCell
                      key={extra.id}
                      className="text-muted-foreground hidden text-sm wrap-anywhere whitespace-normal sm:table-cell"
                    >
                      {linkCellText(openViewRecordFieldValue(row, extra))}
                    </TableCell>
                  ))}
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="outline"
                      className="shrink-0"
                      aria-label={
                        pendingId === row.id &&
                        currentCheck?.state === "unknown"
                          ? `Checking whether ${title} was saved`
                          : `${retryTargetId === row.id ? "Try again to link" : "Link"} ${title}`
                      }
                      disabled={busy}
                      onClick={() => void choose(row.id)}
                    >
                      {pendingId === row.id && currentCheck?.state === "unknown"
                        ? "Checking…"
                        : pendingId === row.id
                          ? "Linking…"
                          : retryTargetId === row.id
                            ? "Try again"
                            : "Link"}
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <InfiniteListEnd
        hasMore={searchList.hasMore}
        loadingMore={searchList.loadingMore}
        error={searchList.error}
        loadedPages={searchList.loadedPages}
        itemCount={candidates.length}
        stalled={searchList.stalled}
        hasUpdates={searchList.hasUpdates}
        sentinelRef={searchList.sentinelRef}
        loadMoreButtonRef={searchList.loadMoreButtonRef}
        containerRef={searchList.endContainerRef}
        statusRef={searchList.statusRef}
        endRef={searchList.endRef}
        retryTargetRef={searchList.retryTargetRef}
        onLoadMore={() => {
          pickerEndFocusRef.current = searchEndFocus();
          void searchList.loadMore();
        }}
        onRetry={() => {
          pickerEndFocusRef.current = searchEndFocus();
          void searchList.retry();
        }}
        onRefresh={() => void searchList.refresh()}
      />
      {multi && picked.length > 0 ? (
        <div
          role="group"
          aria-label="Selected records"
          className="bg-popover rounded-concentric sticky bottom-0 flex flex-wrap items-center gap-2 border p-2 shadow-md [--r-border:1px] [--r-inset:12px] [--r-parent:var(--radius-min)]"
        >
          <span className="text-sm" aria-live="polite">
            {picked.length} selected
          </span>
          {picked.length >= LINK_BATCH_LIMIT ? (
            <span className="text-muted-foreground text-xs">
              {`You can link up to ${LINK_BATCH_LIMIT} records at a time.`}
            </span>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setPicked([]);
              setNote("");
            }}
          >
            Clear
          </Button>
          <Button
            type="button"
            className="ml-auto"
            disabled={busy}
            onClick={() => void linkPicked()}
          >
            {running
              ? `Linking ${Math.min(running.done + 1, running.total)} of ${running.total}…`
              : picked.length === 1
                ? "Link 1 record"
                : `Link ${picked.length} records`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function FieldLinks({
  field,
  record,
  links,
  dataSources,
  canChange,
  linkState,
  scrollElement,
}: {
  field: OpenViewRelationshipField;
  record: OpenViewRecord;
  links: readonly OpenViewRelationship[];
  dataSources: readonly OpenViewDataSource[];
  canChange: boolean;
  linkState: RelationshipLinkState;
  scrollElement: HTMLElement | null;
}) {
  const fieldCheck =
    linkState.writeCheck?.fieldId === field.id ? linkState.writeCheck : null;
  const [picking, setPicking] = useState(fieldCheck?.operation === "link");
  const addRef = useRef<HTMLButtonElement>(null);
  const focusAddOnClose = useRef(false);
  const namePrefix = useId();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (picking || !focusAddOnClose.current) return;
    focusAddOnClose.current = false;
    // Restore focus before the dialog recovers from the removed Cancel button.
    addRef.current?.focus();
  }, [picking]);
  const closePicker = () => {
    const check = linkState.getWriteCheck();
    if (hasUnresolvedWrite(check)) return;
    if (
      check?.state === "retry" &&
      check.operation === "link" &&
      check.fieldId === field.id
    )
      linkState.setWriteCheck(null);
    focusAddOnClose.current = true;
    setPicking(false);
  };
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorText | null>(null);
  // Linking needs read access to the target; a data source the person cannot
  // read is absent from their catalog, so no Add link is offered for it.
  const targetSource = useOpenViewSource(dataSources, field.targetModuleId);
  const targetModuleId = targetSource?.id ?? null;
  const full = !field.multipleTargets && links.length > 0;
  // The extra columns come from the record read each row already makes.
  const targetFields = useQuery({
    ...fieldsFirstPageOptions(targetModuleId ?? ""),
    enabled: targetModuleId !== null && links.length > 0,
  });
  const extraFields = linkExtraFields(
    targetFields.data?.items ?? [],
    targetSource?.titleFieldId,
  );

  const reconcileUnlink = async (check: RelationshipWriteCheck) => {
    try {
      const refreshed = await linkState.readLinks(check);
      if (linkState.getWriteCheck()?.id !== check.id) return;
      linkState.storeLinks(refreshed, check);
      const stillPresent = refreshed.some(
        (link) => link.id === check.relationshipId,
      );
      if (!stillPresent) {
        linkState.setWriteCheck(null);
        if (mounted.current) {
          setError(null);
          linkState.linkRemoved(
            check.relationshipId,
            `Link removed from ${field.name}.`,
          );
        }
        return;
      }
      linkState.setWriteCheck({ ...check, state: "retry" });
    } catch {
      // Keep the unknown result guarded until an authoritative read succeeds.
    }
  };

  const checkUnlinkAgain = async () => {
    const check = linkState.getWriteCheck();
    if (
      !check ||
      check.operation !== "unlink" ||
      check.fieldId !== field.id ||
      check.state !== "unknown" ||
      check.relationshipId === null ||
      pendingId !== null
    )
      return;
    const nextCheck = { ...check, id: crypto.randomUUID() };
    linkState.setWriteCheck(nextCheck);
    setPendingId(nextCheck.relationshipId);
    setError(null);
    const endOwn = linkState.beginOwnChange();
    try {
      await reconcileUnlink(nextCheck);
    } finally {
      endOwn();
      setPendingId(null);
    }
  };

  const unlink = async (link: OpenViewRelationship) => {
    const unresolved = linkState.getWriteCheck();
    if (pendingId !== null || hasUnresolvedWrite(unresolved)) return;
    const check: RelationshipWriteCheck = {
      id: crypto.randomUUID(),
      state: "writing",
      operation: "unlink",
      fieldId: field.id,
      sourceRecordId: link.sourceRecordId,
      targetRecordId: link.targetRecordId,
      relationshipId: link.id,
      search: "",
    };
    linkState.setWriteCheck(check);
    setPendingId(link.id);
    setError(null);
    const endOwn = linkState.beginOwnChange();
    try {
      await unlinkOpenViewRecords(link.id);
      linkState.setWriteCheck(null);
      if (mounted.current)
        linkState.linkRemoved(link.id, `Link removed from ${field.name}.`);
    } catch (caught) {
      if (isBusyRelationship(caught)) {
        const uncertain = { ...check, state: "unknown" as const };
        linkState.setWriteCheck(uncertain);
        await reconcileUnlink(uncertain);
      } else {
        linkState.setWriteCheck(null);
        if (mounted.current)
          setError(
            errorTextFor(
              recordSaveErrorMessage(caught, "The link could not be removed."),
              referenceableSaveError(caught),
            ),
          );
      }
    } finally {
      endOwn();
      setPendingId(null);
    }
  };

  const allWritesBlocked = hasUnresolvedWrite(linkState.writeCheck);
  const resolutionNotice =
    fieldCheck?.state === "unknown" && fieldCheck.operation === "unlink"
      ? pendingId === null
        ? "We couldn’t confirm whether the link was removed. Check again before retrying."
        : ""
      : fieldCheck?.state === "retry" && fieldCheck.operation === "unlink"
        ? "The link is still present. Try again."
        : "";
  const visibleError: ApiErrorText | null =
    error ?? (resolutionNotice ? errorTextFor(resolutionNotice) : null);

  return (
    <section
      data-field-id={field.id}
      className="flex min-w-0 flex-col gap-2 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 tabIndex={-1} className="text-sm font-medium outline-none">
          {field.name}
        </h3>
        {canChange && targetModuleId && !picking ? (
          <Button
            ref={addRef}
            type="button"
            variant="outline"
            onClick={() => setPicking(true)}
            disabled={allWritesBlocked}
          >
            {full ? "Replace link" : "Add link"}
          </Button>
        ) : null}
      </div>
      {links.length === 0 ? (
        <p className="text-muted-foreground text-sm">No linked records.</p>
      ) : (
        <Table aria-label={`Linked records in ${field.name}`}>
          <TableHeader>
            <TableRow>
              <TableHead>Record</TableHead>
              {extraFields.map((extra) => (
                <TableHead key={extra.id} className="hidden sm:table-cell">
                  {extra.name}
                </TableHead>
              ))}
              {canChange ? (
                <TableHead className="w-28">
                  <span className="sr-only">Action</span>
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {links.map((link) => (
              <TableRow key={link.id} data-link-id={link.id} tabIndex={-1}>
                <TableCell className="min-w-0 text-sm whitespace-normal">
                  <LinkedRecordName
                    id={`${namePrefix}-${link.id}`}
                    recordId={link.targetRecordId}
                    homeModuleId={record.moduleId}
                    dataSources={dataSources}
                  />
                </TableCell>
                <LinkedRecordCells
                  recordId={link.targetRecordId}
                  columns={extraFields}
                />
                {canChange ? (
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      className="shrink-0"
                      aria-describedby={`${namePrefix}-${link.id}`}
                      disabled={pendingId !== null || allWritesBlocked}
                      onClick={() => void unlink(link)}
                    >
                      {pendingId === link.id && fieldCheck?.state === "unknown"
                        ? "Checking…"
                        : pendingId === link.id
                          ? "Removing…"
                          : fieldCheck?.state === "retry" &&
                              fieldCheck.operation === "unlink" &&
                              fieldCheck.relationshipId === link.id
                            ? "Try again"
                            : "Remove link"}
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {visibleError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive text-sm">
            {visibleError.message}
            <ErrorReference id={visibleError.reference} />
          </p>
          {fieldCheck?.state === "unknown" &&
          fieldCheck.operation === "unlink" &&
          pendingId === null ? (
            <Button
              type="button"
              variant="outline"
              disabled={pendingId !== null}
              onClick={() => void checkUnlinkAgain()}
            >
              Check again
            </Button>
          ) : null}
        </div>
      ) : null}
      {fieldCheck?.operation === "unlink" && fieldCheck.state === "writing" ? (
        <p role="status" className="text-muted-foreground text-sm">
          Removing this link…
        </p>
      ) : null}
      {fieldCheck?.operation === "unlink" &&
      fieldCheck.state === "unknown" &&
      pendingId !== null ? (
        <p role="status" className="text-muted-foreground text-sm">
          Checking whether the link was removed…
        </p>
      ) : null}
      {picking && targetModuleId ? (
        <LinkPicker
          field={{ ...field, targetModuleId }}
          record={record}
          linkedIds={new Set(links.map((link) => link.targetRecordId))}
          dataSources={dataSources}
          linkState={linkState}
          scrollElement={scrollElement}
          onCancel={closePicker}
          onLinked={(message) => {
            closePicker();
            linkState.linkAdded(message);
          }}
        />
      ) : null}
    </section>
  );
}

/** The Linked records tab: links this record makes, and links to it. */
export function RecordLinksPanel({
  record,
  dataSources,
  canWrite,
  onChanged,
}: RecordLinksPanelProps) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const [rootNode, setRootNode] = useState<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let node: HTMLElement | null = rootNode?.parentElement ?? null;
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
      node = node.parentElement;
    setScrollElement(node);
  }, [rootNode]);
  const fields = useQuery({
    queryKey: linkKeys.fields(record.moduleId),
    queryFn: ({ signal }) =>
      listOpenViewRelationshipFields(record.moduleId, {
        limit: PANEL_PAGE_SIZE,
        signal,
      }),
    retry: false,
    enabled: !suspended,
  });
  const links = useQuery({
    queryKey: linkKeys.links(record.id),
    queryFn: ({ signal }) =>
      listOpenViewRecordLinks(record.id, { limit: PANEL_PAGE_SIZE, signal }),
    retry: false,
    enabled: !suspended,
  });
  const fieldsQueryKey = useMemo(
    () => linkKeys.fields(record.moduleId),
    [record.moduleId],
  );
  const linksQueryKey = useMemo(() => linkKeys.links(record.id), [record.id]);
  const fieldsFirstPage =
    useMemo<InfinitePage<OpenViewRelationshipField> | null>(() => {
      if (!fields.data) return null;
      const p = fields.data.pagination;
      return {
        items: fields.data.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    }, [fields.data]);
  const linksFirstPage =
    useMemo<InfinitePage<OpenViewRelationship> | null>(() => {
      if (!links.data) return null;
      const p = links.data.pagination;
      return {
        items: links.data.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        cursor: p.nextCursor,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    }, [links.data]);
  const loadFieldsPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewRelationshipField>> => {
      const page = await listOpenViewRelationshipFields(record.moduleId, {
        limit: PANEL_PAGE_SIZE,
        offset,
        signal,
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
    [record.moduleId],
  );
  const loadLinksPage = useCallback(
    async ({
      cursor,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<OpenViewRelationship>> => {
      const page = await listOpenViewRecordLinks(record.id, {
        limit: PANEL_PAGE_SIZE,
        cursor: cursor ?? undefined,
        signal,
      });
      const p = page.pagination;
      return {
        items: page.items,
        hasMore: p.hasMore,
        nextOffset: p.offset + p.count,
        cursor: p.nextCursor,
        total: p.total,
        totalIsCapped: p.totalIsCapped,
      };
    },
    [record.id],
  );
  const refreshFieldsFirstPage = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    const query = client
      .getQueryCache()
      .find({ queryKey: fieldsQueryKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await fields.refetch();
    if (result.isError) throw result.error;
  }, [client, fields, fieldsQueryKey]);
  const refreshLinksFirstPage = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    const query = client
      .getQueryCache()
      .find({ queryKey: linksQueryKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await links.refetch();
    if (result.isError) throw result.error;
  }, [client, links, linksQueryKey]);
  const handleFieldsAccessLost = useCallback(
    (error: ApiError) => {
      const targetKeys =
        error.status === 401
          ? [["openview", "record-controls", "link-fields"]]
          : [linkKeys.fields(record.moduleId)];
      recordListDenial(client, targetKeys, error);
    },
    [client, record.moduleId],
  );
  const handleLinksAccessLost = useCallback(
    (error: ApiError) => {
      const targetKeys =
        error.status === 401
          ? [["openview", "record-controls", "links"]]
          : [linkKeys.links(record.id)];
      recordListDenial(client, targetKeys, error);
    },
    [client, record.id],
  );
  const focusFieldSection = useCallback(
    (id: string) => {
      const section = [
        ...(rootNode?.querySelectorAll<HTMLElement>("section[data-field-id]") ??
          []),
      ].find((item) => item.dataset.fieldId === id);
      section?.querySelector<HTMLElement>("h3")?.focus();
    },
    [rootNode],
  );
  const focusLinkRow = useCallback(
    (id: string) => {
      const row = [
        ...(rootNode?.querySelectorAll<HTMLElement>("tr[data-link-id]") ?? []),
      ].find((item) => item.dataset.linkId === id);
      if (!row) return;
      (row.querySelector<HTMLElement>("button, a, input") ?? row).focus();
    },
    [rootNode],
  );
  const handleFieldsFocus = useCallback(
    (id: string) => focusFieldSection(id),
    [focusFieldSection],
  );
  const handleLinksFocus = useCallback(
    (id: string) => focusLinkRow(id),
    [focusLinkRow],
  );
  const fieldsList = useInfiniteList<OpenViewRelationshipField>({
    resetKey: JSON.stringify({
      moduleId: record.moduleId,
      limit: PANEL_PAGE_SIZE,
    }),
    firstPage: fieldsFirstPage,
    firstPageError: fields.error,
    readAt: readStamp(fields),
    getId: (field) => field.id,
    loadPage: loadFieldsPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More link fields could not be loaded.",
    onRefresh: refreshFieldsFirstPage,
    onAccessLost: handleFieldsAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFieldsFocus,
  });
  const linksList = useInfiniteList<OpenViewRelationship>({
    resetKey: JSON.stringify({
      recordId: record.id,
      limit: PANEL_PAGE_SIZE,
    }),
    firstPage: linksFirstPage,
    firstPageError: links.error,
    readAt: readStamp(links),
    getId: (link) => link.id,
    loadPage: loadLinksPage,
    overlap: 0,
    loadErrorMessage: "More linked records could not be loaded.",
    onRefresh: refreshLinksFirstPage,
    onAccessLost: handleLinksAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleLinksFocus,
  });
  const notifyRef = useRef({
    fields: fieldsList.notifyUpdate,
    links: linksList.notifyUpdate,
  });
  useLayoutEffect(() => {
    notifyRef.current = {
      fields: fieldsList.notifyUpdate,
      links: linksList.notifyUpdate,
    };
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (event.type === "resync") {
          void notifyRef.current.fields({ ownable: false });
          void notifyRef.current.links({ ownable: false });
          return;
        }
        if (event.type !== "invalidate") return;
        if (event.entity === "relationship_edges")
          void notifyRef.current.links({ ownable: true });
        else if (
          event.entity === "fields" ||
          event.entity === "modules" ||
          event.entity === "departments"
        )
          void notifyRef.current.fields({ ownable: true });
      },
      () => {
        if (subscribing) return;
        void notifyRef.current.fields({ ownable: false });
        void notifyRef.current.links({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, []);
  const fieldsEndFocusRef = useRef(false);
  const fieldsPrevIdsRef = useRef<Set<string>>(new Set());
  const linksEndFocusRef = useRef(false);
  const linksPrevIdsRef = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    const ids = fieldsList.items.map((field) => field.id);
    const previous = fieldsPrevIdsRef.current;
    fieldsPrevIdsRef.current = new Set(ids);
    if (!fieldsEndFocusRef.current) return;
    fieldsEndFocusRef.current = false;
    const newId = ids.find((id) => !previous.has(id));
    if (newId) focusFieldSection(newId);
  }, [fieldsList.items, focusFieldSection]);
  useLayoutEffect(() => {
    const ids = linksList.items.map((link) => link.id);
    const previous = linksPrevIdsRef.current;
    linksPrevIdsRef.current = new Set(ids);
    if (!linksEndFocusRef.current) return;
    linksEndFocusRef.current = false;
    const newId = ids.find((id) => !previous.has(id));
    if (newId) focusLinkRow(newId);
  }, [focusLinkRow, linksList.items]);
  useEffect(() => {
    if (fieldsList.stalled || fieldsList.error)
      fieldsEndFocusRef.current = false;
  }, [fieldsList.error, fieldsList.stalled]);
  useEffect(() => {
    if (linksList.stalled || linksList.error) linksEndFocusRef.current = false;
  }, [linksList.error, linksList.stalled]);
  const endFocusIn = (container: HTMLElement | null) =>
    Boolean(
      document.activeElement && container?.contains(document.activeElement),
    );
  const writeCheckKey = linkKeys.writeCheck(record.id);
  const writeCheckQuery = useQuery<RelationshipWriteCheck | null>({
    queryKey: writeCheckKey,
    queryFn: async () => null,
    enabled: false,
    initialData: null,
    gcTime: Infinity,
  });
  useEffect(() => {
    const queryKey = linkKeys.writeCheck(record.id);
    return () => {
      if (client.getQueryData<RelationshipWriteCheck | null>(queryKey) === null)
        client.removeQueries({ queryKey, exact: true });
    };
  }, [client, record.id]);
  const removeFromLinksCache = useCallback(
    (relationshipId: string | null) => {
      if (!relationshipId) return;
      client.setQueryData(
        linksQueryKey,
        (
          previous:
            Awaited<ReturnType<typeof listOpenViewRecordLinks>> | undefined,
        ) =>
          previous
            ? {
                ...previous,
                items: previous.items.filter(
                  (item) => item.id !== relationshipId,
                ),
                pagination: {
                  ...previous.pagination,
                  count: Math.max(0, previous.pagination.count - 1),
                  total: Math.max(0, previous.pagination.total - 1),
                },
              }
            : previous,
      );
    },
    [client, linksQueryKey],
  );
  const linkState: RelationshipLinkState = {
    writeCheck: writeCheckQuery.data,
    setWriteCheck: (next) => client.setQueryData(writeCheckKey, next),
    getWriteCheck: () =>
      client.getQueryData<RelationshipWriteCheck | null>(writeCheckKey) ?? null,
    readLinks: async (check) =>
      (
        await listOpenViewLinks({
          fieldId: check.fieldId,
          sourceRecordId: check.sourceRecordId,
          targetRecordId: check.targetRecordId,
          limit: 1,
          offset: 0,
        })
      ).items,
    storeLinks: (next, check) => {
      client.setQueryData(
        linksQueryKey,
        (
          previous:
            Awaited<ReturnType<typeof listOpenViewRecordLinks>> | undefined,
        ) =>
          previous
            ? {
                ...previous,
                items: [
                  ...previous.items.filter(
                    (item) => !containsRelationship([item], check),
                  ),
                  ...next,
                ],
              }
            : previous,
      );
    },
    invalidateLinks: () => {
      void client.invalidateQueries({
        queryKey: linksQueryKey,
        refetchType: "none",
      });
    },
    refreshLinks: async () => {
      await linksList.refresh({ own: true });
    },
    linkAdded: (message) => {
      void linksList.refresh({ own: true });
      onChanged(message);
    },
    linkRemoved: (relationshipId, message) => {
      if (relationshipId) {
        linksList.removeItem(relationshipId);
        removeFromLinksCache(relationshipId);
      }
      onChanged(message);
    },
    beginOwnChange: () => linksList.beginOwnChange(),
  };

  if (fields.isPending || links.isPending)
    return (
      <div ref={setRootNode} className="min-w-0">
        <LoadingRegion
          loading
          label="Loading linked records…"
          className="min-w-0"
          skeleton={
            <LinksPanelSkeleton
              fieldNames={
                fields.data
                  ? fieldsList.items.map((field) => field.name)
                  : undefined
              }
              showLinkedFrom={
                Boolean(fields.data) && fieldsList.items.length === 0
              }
              showActions={canWrite && !record.isDeleted}
            />
          }
        />
      </div>
    );
  if (
    fields.isError ||
    links.isError ||
    fieldsList.accessLost ||
    linksList.accessLost
  )
    return (
      <div ref={setRootNode}>
        <ReadError
          className="my-4"
          message="Linked records could not be loaded."
          reference={apiErrorReference(
            fieldsList.accessLost ??
              linksList.accessLost ??
              fields.error ??
              links.error,
          )}
          onRetry={() => {
            void fields.refetch();
            void links.refetch();
          }}
        />
      </div>
    );

  const fieldItems = fieldsList.items;
  const linkItems = linksList.items;
  const outgoing = linkItems.filter(
    (link) => link.sourceRecordId === record.id,
  );
  const incoming = linkItems.filter(
    (link) => link.targetRecordId === record.id,
  );
  const canChange = canWrite && !record.isDeleted;
  const fieldsEndActive =
    fieldsList.hasMore ||
    fieldsList.loadingMore ||
    Boolean(fieldsList.error) ||
    fieldsList.loadedPages > 1 ||
    fieldsList.stalled;
  const linksEndActive =
    linksList.hasMore ||
    linksList.loadingMore ||
    Boolean(linksList.error) ||
    linksList.loadedPages > 1 ||
    linksList.stalled;
  return (
    <div ref={setRootNode} className="flex min-w-0 flex-col">
      {record.isDeleted ? (
        <Alert role="note" className="mb-2">
          Links of a deleted record are hidden. Restore the record to see and
          change them.
        </Alert>
      ) : null}
      {linksList.hasUpdates || fieldsList.hasUpdates ? (
        <InfiniteListUpdates
          onRefresh={() => {
            void linksList.refresh();
            void fieldsList.refresh();
          }}
        />
      ) : null}
      {fieldItems.length === 0 && incoming.length === 0 ? (
        <p className="text-muted-foreground py-4 text-sm">
          This data source has no link fields, and no records link to this
          record.
        </p>
      ) : null}
      <div className="divide-y">
        {fieldItems.map((field) => (
          <FieldLinks
            key={field.id}
            field={field}
            record={record}
            links={outgoing.filter((link) => link.fieldId === field.id)}
            dataSources={dataSources}
            canChange={canChange}
            linkState={linkState}
            scrollElement={scrollElement}
          />
        ))}
      </div>
      {fieldsEndActive ? (
        <InfiniteListEnd
          hasMore={fieldsList.hasMore}
          loadingMore={fieldsList.loadingMore}
          error={fieldsList.error}
          loadedPages={fieldsList.loadedPages}
          itemCount={fieldItems.length}
          stalled={fieldsList.stalled}
          hasUpdates={fieldsList.hasUpdates}
          sentinelRef={fieldsList.sentinelRef}
          loadMoreButtonRef={fieldsList.loadMoreButtonRef}
          containerRef={fieldsList.endContainerRef}
          statusRef={fieldsList.statusRef}
          endRef={fieldsList.endRef}
          retryTargetRef={fieldsList.retryTargetRef}
          onLoadMore={() => {
            fieldsEndFocusRef.current = endFocusIn(
              fieldsList.endContainerRef.current,
            );
            void fieldsList.loadMore();
          }}
          onRetry={() => {
            fieldsEndFocusRef.current = endFocusIn(
              fieldsList.endContainerRef.current,
            );
            void fieldsList.retry();
          }}
          onRefresh={() => void fieldsList.refresh()}
        />
      ) : null}
      {incoming.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-2 border-t py-3">
          <h3 className="text-sm font-medium">Linked from</h3>
          <Table aria-label="Records linked from">
            <TableHeader>
              <TableRow>
                <TableHead>Record</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {incoming.map((link) => (
                <TableRow key={link.id} data-link-id={link.id} tabIndex={-1}>
                  <TableCell className="min-w-0 text-sm whitespace-normal">
                    <LinkedRecordName
                      recordId={link.sourceRecordId}
                      homeModuleId={record.moduleId}
                      dataSources={dataSources}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
      {linksEndActive ? (
        <InfiniteListEnd
          hasMore={linksList.hasMore}
          loadingMore={linksList.loadingMore}
          error={linksList.error}
          loadedPages={linksList.loadedPages}
          itemCount={linksList.items.length}
          stalled={linksList.stalled}
          hasUpdates={linksList.hasUpdates}
          sentinelRef={linksList.sentinelRef}
          loadMoreButtonRef={linksList.loadMoreButtonRef}
          containerRef={linksList.endContainerRef}
          statusRef={linksList.statusRef}
          endRef={linksList.endRef}
          retryTargetRef={linksList.retryTargetRef}
          onLoadMore={() => {
            linksEndFocusRef.current = endFocusIn(
              linksList.endContainerRef.current,
            );
            void linksList.loadMore();
          }}
          onRetry={() => {
            linksEndFocusRef.current = endFocusIn(
              linksList.endContainerRef.current,
            );
            void linksList.retry();
          }}
          onRefresh={() => void linksList.refresh()}
        />
      ) : null}
    </div>
  );
}
