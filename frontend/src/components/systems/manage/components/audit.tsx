"use client";
import { useDisplayRegion } from "@/components/use-display-region";

import { Download, FileSearch } from "lucide-react";
import { Temporal } from "@js-temporal/polyfill";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DataTableCard } from "@/components/ui/data-table";
import { DisabledReason } from "@/components/ui/disabled-reason";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
  InfiniteListEnd,
  InfiniteListFooter,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SecurityEventsView } from "../../access/components/security-events-view";
import { AuditActivitySkeleton } from "./manage-loading-skeletons";
import {
  accessKeys,
  isAccessSecurityDenied,
} from "../../access/adapters/access-queries";
import { ApiError } from "@/lib/api";
import { requestSessionRecheck } from "@/lib/auth-api";
import {
  downloadManageAuditCsv,
  type ManageAuditLog,
  type ManageAuditListRequest,
  type ManageAuditFilters,
} from "../adapters/audit-api";
import {
  manageAuditDepartmentsOptions,
  manageAuditExportOptions,
  manageAuditFieldOptions,
  manageAuditListOptions,
  manageAuditOptionsOptions,
  manageWorkspaceOptions,
  manageKeys,
  isManageAuditDenied,
  setManageAuditDenied,
} from "../adapters/manage-queries";
import { listManageAuditLogs } from "../adapters/audit-api";
import { FULL_PAGE_SIZE, type InfinitePage } from "@/lib/infinite-list-state";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import {
  auditArea,
  auditExportBlockedReason,
  auditFieldIds,
  auditListEntries,
  auditRowTime,
  readShowSystemEvents,
  writeShowSystemEvents,
  type AuditKnownNames,
  type AuditListEntry,
} from "../domain/audit-rules";
import { initialActivityFilters } from "./audit-data";
import { AuditEventSheet } from "./audit-event-sheet";
import { AuditExportDialog } from "./audit-export-dialog";
import { AuditRows, type AuditRowText } from "./audit-rows";
import { AuditToolbar, type AuditPersonOption } from "./audit-toolbar";
import {
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "../../shared/runtime/workspace-identity";
import type { ActivityFilters } from "./audit-data";
import { apiErrorReference } from "@/lib/api-errors";
import { saveFile } from "@/lib/save-file";

type ManageAuditProps = {
  renderHeader: (actions?: ReactNode, subpages?: ReactNode) => ReactNode;
  securityEventsAdmitted: boolean;
  securityEventsSelected: boolean;
  onSecurityEventsSelected: (selected: boolean) => void;
  /**
   * The departments a manager reads (MD12), first by default; null for an
   * administrator, who reads the whole organization and exports.
   */
  managedDepartments: readonly string[] | null;
};

const auditLogId = (log: ManageAuditLog) => log.id;
const SYSTEM_FOCUS_ID = "__system";
const DESKTOP_QUERY = "(min-width: 80rem)";

function subscribeDesktop(onChange: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function useDesktop(): boolean {
  return useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true,
  );
}

function displayActor(log: Pick<ManageAuditLog, "actor_name">): string {
  return log.actor_name?.trim() || "Unknown person";
}

function auditRequestFromFilters(
  filters: ActivityFilters,
  limit: number,
  offset: number,
  timezone: string | undefined,
  departmentId: string | undefined,
): ManageAuditListRequest {
  const request: ManageAuditListRequest = {
    sortOrder: filters.order === "newest" ? "desc" : "asc",
    limit,
    offset,
  };
  const search = filters.query.trim();
  if (search) request.search = search;
  if (departmentId) request.departmentId = departmentId;
  if (filters.user) request.performedBy = filters.user;
  if (filters.entity) request.entityType = filters.entity;
  if (filters.kind !== "all") request.action = filters.kind;
  if (timezone && filters.from)
    request.createdAfter = workspaceDayBound(filters.from, timezone, false);
  if (timezone && filters.to)
    request.createdBefore = workspaceDayBound(filters.to, timezone, true);
  // Only a checked, valid reference is applied (D13 item 3).
  if (filters.reference) request.reference = filters.reference;
  return request;
}

function workspaceDayBound(
  value: string,
  timezone: string,
  endOfDay: boolean,
): string {
  const boundaryDate = endOfDay
    ? Temporal.PlainDate.from(value).add({ days: 1 })
    : Temporal.PlainDate.from(value);
  const start = boundaryDate
    .toZonedDateTime({ timeZone: timezone, plainTime: "00:00" })
    .toInstant();
  return (endOfDay ? start.subtract({ milliseconds: 1 }) : start).toString({
    fractionalSecondDigits: 3,
  });
}

function auditFiltersFromRequest(
  request: ManageAuditListRequest,
): ManageAuditFilters {
  return {
    search: request.search,
    departmentId: request.departmentId,
    action: request.action,
    entityType: request.entityType,
    performedBy: request.performedBy,
    createdAfter: request.createdAfter,
    createdBefore: request.createdBefore,
    sortOrder: request.sortOrder,
  };
}

/** A refusal names who reads audit: administrators, or the manager's lost scope. */
function refusalMessage(admin: boolean): string {
  return admin
    ? "Only administrators can view audit history."
    : "You no longer have access to this audit history.";
}

function listErrorMessage(error: unknown, admin: boolean): string {
  if (error instanceof ApiError && error.status === 403)
    return refusalMessage(admin);
  return "Audit history could not be loaded. Try again.";
}

function isAdmissionRefusal(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    (error.code === "mfa_required" || error.code === "ip_not_allowed")
  );
}

export default function ManageAudit({
  renderHeader,
  securityEventsAdmitted,
  securityEventsSelected,
  onSecurityEventsSelected,
  managedDepartments,
}: ManageAuditProps) {
  const queryClient = useQueryClient();
  const viewerId = useVerifiedWorkspaceUserId();
  // The admitted organization; null while the shell has not admitted one.
  const organizationId = useAdmittedWorkspaceScope()?.org_id ?? null;
  const pageReader = { userId: viewerId, organizationId };
  const workspaceSuspended = useWorkspaceInteractionSuspended();
  const exportAdmitted = managedDepartments === null;
  const securityActive =
    securityEventsAdmitted && securityEventsSelected && !workspaceSuspended;
  const historyActive = !securityEventsAdmitted || !securityEventsSelected;
  const [, notifySecurityReads] = useReducer(
    (version: number) => version + 1,
    0,
  );
  const securityAuthority = useRef(false);
  const refusalRechecked = useRef(false);
  // This host owns events Retry. Policy/session refusals remain latched for
  // their Access owners, without suppressing a later events recheck cycle.
  const securityRefused = isAccessSecurityDenied(queryClient, "events");
  useLayoutEffect(() => {
    securityAuthority.current = securityActive;
    if (!securityActive)
      void queryClient.cancelQueries({ queryKey: accessKeys.securityEvents() });
    return () => {
      securityAuthority.current = false;
      void queryClient.cancelQueries({ queryKey: accessKeys.securityEvents() });
    };
  }, [queryClient, securityActive]);
  const onSecurityReadChange = useCallback(() => {
    if (securityAuthority.current) notifySecurityReads();
  }, []);
  useEffect(() => {
    if (!securityActive) return;
    if (!securityRefused) {
      refusalRechecked.current = false;
      return;
    }
    for (const [kind, queryKey] of [
      ["policy", accessKeys.security()],
      ["sessions", accessKeys.adminSessions()],
      ["events", accessKeys.securityEvents()],
    ] as const) {
      if (isAccessSecurityDenied(queryClient, kind))
        void queryClient
          .cancelQueries({ queryKey })
          .then(() => queryClient.removeQueries({ queryKey }));
    }
    let current = true;
    queueMicrotask(() => {
      if (!current || !securityAuthority.current || refusalRechecked.current)
        return;
      refusalRechecked.current = true;
      requestSessionRecheck();
    });
    return () => {
      current = false;
    };
  }, [queryClient, securityActive, securityRefused]);
  const [auditDenied, setAuditDenied] = useState(() =>
    isManageAuditDenied(queryClient),
  );
  const [downloadPending, setDownloadPending] = useState(false);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const downloadController = useRef<AbortController | null>(null);
  const auditPurge = useRef<Promise<void> | null>(null);
  const [filters, setFilters] = useState<ActivityFilters>(
    initialActivityFilters,
  );
  const [chosenDepartment, setChosenDepartment] = useState("");
  // The departments name the Area column and order a manager's picker; the
  // read needs no department scope.
  const departmentsQuery = useQuery({
    ...manageAuditDepartmentsOptions(),
    enabled: historyActive && !auditDenied && !workspaceSuspended,
  });
  const loadedDepartmentNames = new Map(
    (departmentsQuery.data?.items ?? []).map((department) => [
      department.id,
      department.department_name,
    ]),
  );
  const departmentLabel = (id: string) =>
    loadedDepartmentNames.get(id) ?? `Department ${id.slice(0, 8)}`;
  // MD16: the picker is sorted by name, and with two or more departments the
  // default (the first by name) waits for the names.
  const managedByName = managedDepartments
    ? [...managedDepartments].sort((left, right) =>
        departmentLabel(left).localeCompare(departmentLabel(right)),
      )
    : null;
  const namesSettled =
    !departmentsQuery.isPending || (managedDepartments?.length ?? 0) <= 1;
  const departmentId = managedByName
    ? managedByName.includes(chosenDepartment)
      ? chosenDepartment
      : namesSettled
        ? managedByName[0]
        : undefined
    : undefined;
  const [appliedSearch, setAppliedSearch] = useState("");
  const [actorSearch, setActorSearch] = useState("");
  const [appliedActorSearch, setAppliedActorSearch] = useState("");
  const [chosenActor, setChosenActor] = useState<AuditPersonOption | null>(
    null,
  );
  const [selected, setSelected] = useState<ManageAuditLog | null>(null);
  const [showSystem, setShowSystem] = useState(() =>
    readShowSystemEvents(viewerId),
  );
  const [exportOpen, setExportOpen] = useState(false);
  const [exportRequest, setExportRequest] = useState<ManageAuditFilters | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const lastSelectedIdRef = useRef<string | null>(null);
  const exportTrigger = useRef<HTMLButtonElement | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(
    null,
  );
  const focusTopRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const [renderedIds, setRenderedIds] = useState<string[]>([]);
  const entriesRef = useRef<readonly AuditListEntry[]>([]);
  const wide = useDesktop();
  useLayoutEffect(() => {
    focusTopRef.current =
      rootRef.current?.querySelector<HTMLElement>('input[type="search"]') ??
      headingRef.current;
  });
  // A manager's reads wait for a department; an administrator's never do.
  const scopeReady = managedDepartments === null || departmentId !== undefined;
  const reading =
    historyActive && !auditDenied && !workspaceSuspended && scopeReady;
  const workspaceQuery = useQuery({
    ...manageWorkspaceOptions(),
    enabled: historyActive && !workspaceSuspended,
  });
  const firstPageRequest = auditRequestFromFilters(
    { ...filters, query: appliedSearch },
    FULL_PAGE_SIZE,
    0,
    workspaceQuery.data?.timezone,
    departmentId,
  );
  const resetKey = JSON.stringify({
    ...firstPageRequest,
    limit: undefined,
    offset: undefined,
    reader: pageReader,
  });
  const requestRef = useRef<ManageAuditListRequest>(firstPageRequest);
  useLayoutEffect(() => {
    requestRef.current = firstPageRequest;
  });
  const listQuery = useQuery({
    ...manageAuditListOptions(pageReader, firstPageRequest),
    enabled: reading,
  });
  // The unsearched options name the Area filter and the first people; a
  // person search reads its own options.
  const optionsQuery = useQuery({
    ...manageAuditOptionsOptions("", departmentId),
    enabled: reading,
  });
  const actorOptionsQuery = useQuery({
    ...manageAuditOptionsOptions(appliedActorSearch, departmentId),
    enabled: reading && appliedActorSearch !== "",
  });
  const displayRegion = useDisplayRegion(workspaceQuery.data);
  const exportQuery = useQuery({
    ...manageAuditExportOptions(exportRequest ?? { sortOrder: "desc" }),
    enabled:
      exportAdmitted &&
      exportOpen &&
      historyActive &&
      exportRequest !== null &&
      !auditDenied &&
      !workspaceSuspended,
  });
  const peopleQuery = appliedActorSearch ? actorOptionsQuery : optionsQuery;
  const auditErrors = [
    listQuery.error,
    optionsQuery.error,
    actorOptionsQuery.error,
    exportQuery.error,
    downloadError,
  ];
  const admissionRefused = auditErrors.some(isAdmissionRefusal);
  const auditRefused =
    auditDenied ||
    auditErrors.some(
      (error) =>
        error instanceof ApiError &&
        error.status === 403 &&
        !isAdmissionRefusal(error),
    );
  const auditConcealed = auditRefused || admissionRefused || workspaceSuspended;
  const auditFirstPage = useMemo<InfinitePage<ManageAuditLog> | null>(() => {
    if (!listQuery.data) return null;
    const p = listQuery.data.pagination;
    return {
      items: listQuery.data.items,
      hasMore: p.has_more,
      nextOffset: p.offset + p.count,
      cursor: p.next_cursor,
      total: p.total,
      totalIsCapped: p.total_is_capped,
    };
  }, [listQuery.data]);
  const auditReadAt = readStamp(listQuery);
  const loadNextAuditPage = useCallback(
    async ({
      cursor,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<ManageAuditLog>> => {
      const next = await listManageAuditLogs(
        {
          ...requestRef.current,
          offset: 0,
          ...(cursor ? { cursor } : {}),
        },
        signal,
      );
      const p = next.pagination;
      return {
        items: next.items,
        hasMore: p.has_more,
        nextOffset: p.offset + p.count,
        cursor: p.next_cursor,
        total: p.total,
        totalIsCapped: p.total_is_capped,
      };
    },
    [],
  );
  const refreshAuditList = useCallback(async () => {
    const result = await listQuery.refetch();
    if (result.isError) throw result.error;
  }, [listQuery]);
  const handleAuditAccessLost = useCallback(
    (error: ApiError) => {
      recordListDenial(queryClient, [manageKeys.auditLists()], error);
    },
    [queryClient],
  );
  const handleAuditFocus = useCallback((id: string, index: number) => {
    const eventIndex = entriesRef.current.findIndex(
      (entry) => entry.kind === "event" && entry.log.id === id,
    );
    if (eventIndex >= 0) {
      scrollToIndexRef.current?.(eventIndex);
      setPendingFocusId(id);
      return;
    }
    const systemIndex = entriesRef.current.findIndex(
      (entry) => entry.kind === "system",
    );
    if (systemIndex >= 0) {
      scrollToIndexRef.current?.(systemIndex);
      setPendingFocusId(SYSTEM_FOCUS_ID);
      return;
    }
    scrollToIndexRef.current?.(index);
    setPendingFocusId(id);
  }, []);
  const list = useInfiniteList<ManageAuditLog>({
    resetKey,
    firstPage: auditFirstPage,
    firstPageError: listQuery.error,
    readAt: auditReadAt,
    getId: auditLogId,
    loadPage: loadNextAuditPage,
    loadErrorMessage: "More audit entries could not be loaded.",
    onRefresh: refreshAuditList,
    onAccessLost: handleAuditAccessLost,
    scrollElement: wide ? scrollContainer : null,
    enabled: reading,
    onFocusItem: handleAuditFocus,
    focusTopRef,
  });
  const total = auditConcealed ? 0 : (list.total ?? 0);
  const logs = auditConcealed ? [] : list.items;
  useEffect(() => {
    if (!list.accessLost) return;
    setSelected(null);
    setExportOpen(false);
  }, [list.accessLost]);
  const actors = auditConcealed ? [] : (peopleQuery.data?.actors ?? []);
  const actorOptions: AuditPersonOption[] = [
    ...new Map(
      [
        ...(auditConcealed || !chosenActor ? [] : [chosenActor]),
        ...actors.map((actor) => ({
          id: actor.performed_by,
          label:
            actor.actor_name?.trim() ||
            actor.actor_label?.trim() ||
            "Unknown person",
        })),
      ].map((actor) => [actor.id, actor]),
    ).values(),
  ];
  const entityTypes = auditConcealed
    ? []
    : (optionsQuery.data?.entity_types ?? []);
  const departmentNames: ReadonlyMap<string, string> = auditConcealed
    ? new Map()
    : loadedDepartmentNames;
  // One cached read per distinct record field on the rows in the view
  // (MD16); a field the viewer cannot read keeps its short id.
  const renderedSet = new Set(renderedIds);
  const fieldIds = auditFieldIds(logs.filter((log) => renderedSet.has(log.id)));
  const fieldQueries = useQueries({
    queries: fieldIds.map((fieldId) => ({
      ...manageAuditFieldOptions(fieldId),
      enabled: reading,
    })),
  });
  const fieldNames = new Map(
    fieldIds.flatMap((fieldId, index) => {
      const field = fieldQueries[index]?.data;
      return field ? [[fieldId, field.name] as const] : [];
    }),
  );
  // The same reads give select option labels and which fields hold people.
  const fieldKinds = new Map(
    fieldIds.flatMap((fieldId, index) => {
      const field = fieldQueries[index]?.data;
      return field
        ? [[fieldId, { type: field.type, options: field.options }] as const]
        : [];
    }),
  );
  // Names this page already holds (Phase 8): the organization, which the
  // server cannot name, and the people the Person filter lists.
  const knownNames: AuditKnownNames = {
    departments: departmentNames,
    fields: fieldKinds,
    organizations: workspaceQuery.data
      ? new Map([[workspaceQuery.data.id, workspaceQuery.data.display_name]])
      : undefined,
    // The unsearched options, so a Person search does not change the sheet.
    people: new Map(
      (auditConcealed ? [] : (optionsQuery.data?.actors ?? [])).flatMap(
        (actor) => {
          const name = actor.actor_name?.trim();
          return name ? [[actor.performed_by, name] as const] : [];
        },
      ),
    ),
  };
  const exportLogs = auditConcealed ? [] : (exportQuery.data?.items ?? []);
  const exportCount = auditConcealed
    ? 0
    : (exportQuery.data?.pagination.total ?? total);
  const dateRangeError =
    filters.from && filters.to && filters.from > filters.to
      ? "The end date must be on or after the start date."
      : "";
  const dateTimezoneUnavailable =
    Boolean(filters.from || filters.to) && !workspaceQuery.data;
  // MD7: the list total is free, so Export says why before it opens.
  const exportBlocked =
    listQuery.data && !auditConcealed
      ? auditExportBlockedReason(listQuery.data.pagination)
      : null;
  const canDownloadExport =
    Boolean(exportQuery.data) &&
    exportQuery.isSuccess &&
    !exportQuery.isFetching &&
    !downloadPending &&
    !auditConcealed &&
    !dateRangeError &&
    !dateTimezoneUnavailable;
  // Rule 6 (TASK-0061): a blocked Download CSV says why; its own download
  // is busy (rule 4), not a reason.
  const exportDownloadBlockedReason = downloadPending
    ? null
    : auditConcealed
      ? "You cannot export this audit log."
      : dateRangeError
        ? "Fix the date range first."
        : dateTimezoneUnavailable
          ? "Wait for the workspace time zone to load."
          : exportQuery.isError
            ? "Load the preview again first."
            : canDownloadExport
              ? null
              : "Wait for the preview to load.";
  const searching = appliedSearch.trim() !== "";
  const entries = useMemo(
    () =>
      auditListEntries(logs, {
        showSystem,
        searching,
        entity: filters.entity,
      }),
    [filters.entity, logs, searching, showSystem],
  );
  useLayoutEffect(() => {
    entriesRef.current = entries;
  });
  useEffect(() => {
    if (!pendingFocusId) return;
    const selector =
      pendingFocusId === SYSTEM_FOCUS_ID
        ? "[data-audit-system-row] button"
        : `[data-audit-id="${CSS.escape(pendingFocusId)}"] button`;
    const button = rootRef.current?.querySelector<HTMLElement>(selector);
    if (!button) return;
    button.focus();
    setPendingFocusId(null);
  }, [entries, pendingFocusId]);
  // Relative times count from the moment this page was read.
  const listReadTime = new Date(listQuery.dataUpdatedAt);
  const unformatted = workspaceQuery.isPending
    ? "Loading date format…"
    : "Date format unavailable";
  const textFor = (log: ManageAuditLog): AuditRowText => ({
    person: displayActor(log),
    time: displayRegion
      ? auditRowTime(log.created_at, listReadTime, displayRegion)
      : unformatted,
    exactTime: displayRegion
      ? auditRowTime(log.created_at, listReadTime, displayRegion, {
          seconds: true,
        })
      : unformatted,
    area: auditArea(log, departmentNames),
  });

  useEffect(
    () => () => {
      downloadController.current?.abort();
      downloadController.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!workspaceSuspended && historyActive) return;
    downloadController.current?.abort();
    downloadController.current = null;
    setDownloadPending(false);
    if (!historyActive) {
      setSelected(null);
      setExportOpen(false);
    }
  }, [historyActive, workspaceSuspended]);
  useEffect(() => {
    if (!auditRefused && !admissionRefused) return;
    if (auditRefused) {
      setManageAuditDenied(queryClient, true);
      setAuditDenied(true);
    }
    setSelected(null);
    setExportOpen(false);
    downloadController.current?.abort();
    downloadController.current = null;
    setDownloadPending(false);
    setNotice("");
    auditPurge.current = queryClient
      .cancelQueries({ queryKey: manageKeys.audit() })
      .then(() => {
        queryClient.removeQueries({ queryKey: manageKeys.audit() });
      });
    if (admissionRefused) {
      // AppPage conceals synchronously; dispatch after this React effect.
      queueMicrotask(requestSessionRecheck);
      setDownloadError(null);
    }
  }, [auditRefused, admissionRefused, queryClient]);
  useEffect(() => {
    const timer = setTimeout(
      () => setAppliedActorSearch(actorSearch.trim()),
      300,
    );
    return () => clearTimeout(timer);
  }, [actorSearch]);
  useEffect(() => {
    if (filters.query === appliedSearch) return;
    const timer = setTimeout(() => {
      setAppliedSearch(filters.query);
    }, 300);
    return () => clearTimeout(timer);
  }, [filters.query, appliedSearch]);

  function updateFilter<Key extends keyof ActivityFilters>(
    key: Key,
    value: ActivityFilters[Key],
  ) {
    setFilters((current) => ({ ...current, [key]: value }));
    setNotice("");
  }

  /** Clears the search and every filter; the sort and department scope stay. */
  function clearFilters() {
    setFilters((current) => ({
      ...initialActivityFilters,
      order: current.order,
    }));
    setAppliedSearch("");
    setChosenActor(null);
    setActorSearch("");
    setAppliedActorSearch("");
    setNotice("");
  }

  function toggleSystem() {
    const next = !showSystem;
    setShowSystem(next);
    writeShowSystemEvents(viewerId, next);
  }

  function openExport() {
    if (
      !exportAdmitted ||
      exportBlocked ||
      dateRangeError ||
      dateTimezoneUnavailable ||
      auditConcealed
    )
      return;
    setDownloadError(null);
    const request = auditFiltersFromRequest(
      auditRequestFromFilters(
        { ...filters, query: appliedSearch },
        FULL_PAGE_SIZE,
        0,
        workspaceQuery.data?.timezone,
        departmentId,
      ),
    );
    const startedAt = new Date().toISOString();
    setExportRequest({
      ...request,
      createdBefore:
        request.createdBefore && request.createdBefore < startedAt
          ? request.createdBefore
          : startedAt,
    });
    setExportOpen(true);
  }

  function closeExport() {
    downloadController.current?.abort();
    downloadController.current = null;
    setDownloadPending(false);
    setDownloadError(null);
    setExportOpen(false);
  }

  async function retryAudit() {
    if (admissionRefused || workspaceSuspended) {
      requestSessionRecheck();
      return;
    }
    if (!auditRefused) {
      await listQuery.refetch();
      return;
    }
    await auditPurge.current;
    try {
      await queryClient.fetchQuery({
        ...manageAuditListOptions(pageReader, firstPageRequest),
        staleTime: 0,
      });
      setManageAuditDenied(queryClient, false);
      setDownloadError(null);
      setAuditDenied(false);
    } catch {
      /* The refusal remains until a fresh read is accepted. */
    }
  }

  async function downloadFilteredCsv() {
    if (!canDownloadExport || !exportRequest || downloadController.current)
      return;
    const controller = new AbortController();
    downloadController.current = controller;
    setDownloadPending(true);
    setDownloadError(null);
    try {
      const csv = await downloadManageAuditCsv(
        exportRequest,
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        downloadController.current !== controller
      )
        return;
      saveFile(csv.blob, csv.filename);
      setExportOpen(false);
      setNotice(
        `Downloaded ${csv.count} filtered audit ${csv.count === 1 ? "entry" : "entries"}.`,
      );
    } catch (error) {
      if (
        !controller.signal.aborted &&
        downloadController.current === controller
      )
        setDownloadError(error);
    } finally {
      if (downloadController.current === controller) {
        downloadController.current = null;
        setDownloadPending(false);
      }
    }
  }

  const selectedText = selected ? textFor(selected) : null;
  const viewSwitch = securityEventsAdmitted ? (
    <TabsList aria-label="Audit view">
      <TabsTrigger value="history">Activity</TabsTrigger>
      <TabsTrigger value="security">Security events</TabsTrigger>
    </TabsList>
  ) : null;
  const exportButton =
    exportAdmitted && !securityActive ? (
      <DisabledReason reason={exportBlocked}>
        <Button
          ref={exportTrigger}
          variant="ghost"
          aria-label="Export audit preview"
          className="gap-2 px-3"
          onClick={openExport}
          disabled={Boolean(dateRangeError) || auditConcealed}
        >
          <Download data-icon="inline-start" /> Export
        </Button>
      </DisabledReason>
    ) : null;

  return (
    <Tabs
      className="manage-fill"
      value={
        securityEventsAdmitted && securityEventsSelected
          ? "security"
          : "history"
      }
      onValueChange={(value) => onSecurityEventsSelected(value === "security")}
    >
      <section
        ref={rootRef}
        aria-labelledby="audit-region-label"
        className="manage-fill flex min-w-0 flex-col gap-3"
      >
        <h2
          ref={headingRef}
          id="audit-region-label"
          tabIndex={-1}
          className="sr-only"
        >
          {securityActive ? "Audit sections" : "Activity history"}
        </h2>
        {renderHeader(exportButton, viewSwitch)}

        {securityEventsAdmitted && securityEventsSelected ? (
          <TabsContent
            value="security"
            className="manage-fill flex min-w-0 flex-col gap-3"
          >
            <SecurityEventsView
              active={securityActive}
              admitted={securityEventsAdmitted && !workspaceSuspended}
              pending={workspaceSuspended}
              onReadChange={onSecurityReadChange}
            />
          </TabsContent>
        ) : (
          <TabsContent
            value="history"
            className="manage-fill flex min-w-0 flex-col gap-3"
          >
            <AuditToolbar
              filters={filters}
              onChange={updateFilter}
              onClearFilters={clearFilters}
              disabled={auditConcealed}
              region={displayRegion}
              dateRangeError={dateRangeError}
              people={{
                options: actorOptions,
                selectedLabel:
                  actorOptions.find((actor) => actor.id === filters.user)
                    ?.label ?? "Unknown person",
                search: actorSearch,
                onSearchChange: (search) => {
                  setActorSearch(search);
                  if (!search.trim()) setAppliedActorSearch("");
                },
                loading:
                  peopleQuery.isPending ||
                  actorSearch.trim() !== appliedActorSearch,
                error: peopleQuery.isError
                  ? "People filters could not be loaded. Try again."
                  : undefined,
                reference: apiErrorReference(peopleQuery.error),
                onRetry: () => void peopleQuery.refetch(),
                onChoose: setChosenActor,
              }}
              areas={{
                entityTypes,
                loading: optionsQuery.isPending,
                error: optionsQuery.isError
                  ? "Areas could not be loaded. Try again."
                  : undefined,
                reference: apiErrorReference(optionsQuery.error),
                onRetry: () => void optionsQuery.refetch(),
              }}
              departments={
                managedDepartments && managedDepartments.length > 0
                  ? {
                      options: (managedByName ?? []).map((id) => ({
                        id,
                        label: departmentLabel(id),
                      })),
                      value: departmentId ?? "",
                      onChange: (id) => {
                        setChosenDepartment(id);
                        setChosenActor(null);
                        setFilters((current) => ({
                          ...current,
                          user: "",
                          entity: "",
                        }));
                      },
                    }
                  : null
              }
            />

            {optionsQuery.isError && !auditConcealed ? (
              <ReadError
                message="Audit filter options could not be loaded. Try again."
                reference={apiErrorReference(optionsQuery.error)}
                onRetry={() => void optionsQuery.refetch()}
              />
            ) : null}
            {workspaceQuery.isError ? (
              <Alert role="alert" variant="warning">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p>
                    Organization date settings could not be loaded. Try again to
                    format dates in your organization’s locale and timezone.
                  </p>
                  <Button
                    variant="outline"
                    onClick={() => void workspaceQuery.refetch()}
                    aria-label="Try again: date settings"
                  >
                    Try again
                  </Button>
                </div>
              </Alert>
            ) : null}
            {notice ? <Alert variant="success">{notice}</Alert> : null}

            {listQuery.isError || auditConcealed ? (
              <ReadError
                message={
                  auditRefused
                    ? refusalMessage(exportAdmitted)
                    : auditConcealed
                      ? "Verifying session access…"
                      : listErrorMessage(listQuery.error, exportAdmitted)
                }
                reference={
                  auditRefused || auditConcealed
                    ? null
                    : apiErrorReference(listQuery.error)
                }
                onRetry={() => void retryAudit()}
              />
            ) : (
              <LoadingRegion
                loading={listQuery.isPending}
                label="Loading audit entries…"
                skeleton={<AuditActivitySkeleton />}
                className="manage-fill"
              >
                {total === 0 ? (
                  <Empty className="border">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <FileSearch aria-hidden="true" />
                      </EmptyMedia>
                      <EmptyTitle>
                        No audit entries match these filters
                      </EmptyTitle>
                      <EmptyDescription>
                        Clear filters or search for another activity entry.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <DataTableCard className="manage-fill overflow-clip">
                    <AuditRows
                      scrollRef={setScrollContainer}
                      desktop={wide}
                      scrollElement={wide ? scrollContainer : null}
                      pendingFocusId={pendingFocusId}
                      scrollToIndexRef={scrollToIndexRef}
                      onRenderedIdsChange={setRenderedIds}
                      total={total}
                      totalIsCapped={list.totalIsCapped}
                      entries={entries}
                      textFor={textFor}
                      fieldNames={fieldNames}
                      names={knownNames}
                      selectedId={selected?.id ?? null}
                      onOpen={(log, opener) => {
                        detailTrigger.current = opener;
                        lastSelectedIdRef.current = log.id;
                        setSelected(log);
                      }}
                      onToggleSystem={toggleSystem}
                      end={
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
                      }
                    />
                    <InfiniteListFooter
                      total={list.total}
                      totalIsCapped={list.totalIsCapped}
                      one="entry"
                      many="entries"
                      showBackToTop={list.showBackToTop}
                      onBackToTop={list.backToTop}
                    />
                  </DataTableCard>
                )}
              </LoadingRegion>
            )}

            <AuditEventSheet
              log={auditConcealed ? null : selected}
              person={selectedText?.person ?? ""}
              area={selectedText?.area ?? ""}
              fieldNames={fieldNames}
              names={knownNames}
              region={displayRegion}
              admin={exportAdmitted}
              onClose={() => setSelected(null)}
              finalFocus={() => {
                if (detailTrigger.current?.isConnected)
                  return detailTrigger.current;
                const id = lastSelectedIdRef.current;
                if (id) {
                  const connected = rootRef.current?.querySelector<HTMLElement>(
                    `[data-audit-id="${CSS.escape(id)}"] button`,
                  );
                  if (connected?.isConnected) return connected;
                  const index = entriesRef.current.findIndex(
                    (entry) => entry.kind === "event" && entry.log.id === id,
                  );
                  if (index >= 0) {
                    scrollToIndexRef.current?.(index);
                    setPendingFocusId(id);
                  }
                }
                return focusTopRef.current ?? headingRef.current;
              }}
            />

            <AuditExportDialog
              open={exportOpen && !auditConcealed}
              onClose={closeExport}
              finalFocus={() => exportTrigger.current}
              count={exportCount}
              logs={exportLogs}
              preview={exportQuery}
              downloadError={downloadError}
              downloadPending={downloadPending}
              downloadBlockedReason={exportDownloadBlockedReason}
              onDownload={() => void downloadFilteredCsv()}
            />
          </TabsContent>
        )}
      </section>
    </Tabs>
  );
}
