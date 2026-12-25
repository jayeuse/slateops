"use client";
import { useDisplayRegion } from "@/components/use-display-region";

import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { ReadError } from "@/components/ui/read-error";
import { SearchSelect } from "@/components/ui/search-select";
import {
  useAccessCatalog,
  catalogDepartments,
} from "../../access/hooks/use-access-catalog";
import { ApiError, apiContractError } from "@/lib/api";
import { reportDone, reportError } from "@/lib/feedback";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDateTime } from "@/lib/date-time";
import { cn } from "@/lib/utils";
import type { AccessLevel } from "@/lib/auth-api";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { FilePickerButton } from "@/components/ui/file-picker-button";
import { LoadingRegion } from "@/components/ui/loading-region";
import type { AccessDepartment } from "../../access/state/api-contracts";
import {
  manageKeys,
  manageWorkspaceOptions,
} from "../../manage/adapters/manage-queries";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import {
  authMeOptions,
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { openViewLevel } from "../../openview/domain/manage-access";
import {
  fileErrorMessage,
  formatFileSize,
  isFilesBusy,
  MAX_FILE_BYTES,
} from "../../shared/adapters/files-api";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { useInfiniteRows } from "@/components/ui/use-infinite-rows";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  VIRTUALIZE_THRESHOLD,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  ChoiceFilterList,
  FilterBar,
  FilterChip,
} from "../../shared/components/filter-bar";
import { Panel } from "../../shared/components/ui";
import {
  archiveLibraryFile,
  downloadLibraryFile,
  getLibraryFile,
  listLibraryFiles,
  reopenLibraryFile,
  reserveLibraryFile,
  uploadLibraryFile,
  type LibraryFile,
  type LibraryFileCriteria,
} from "../adapters/library-files-api";
import {
  isLibraryRefused,
  libraryFilesOptions,
  libraryRefusalOptions,
  platformKeys,
  trackLibraryRead,
} from "../adapters/platform-queries";
import {
  FilesLibrarySkeleton,
  LibraryFilesSkeleton,
} from "./platform-loading-skeletons";
import { useErrorText } from "@/lib/use-error-text";
import {
  checkDroppedFiles,
  DROP_STATE_CLASS_NAME,
  FILE_DROP_WORDS,
  UPLOAD_ACCEPT,
  useFileDropZone,
  usePageFileDropGuard,
} from "@/lib/file-drop";
import { saveFile } from "@/lib/save-file";
import {
  useAdmittedWorkspaceScope,
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "../../shared/runtime/workspace-identity";
import {
  addressWordsOfAnotherScope,
  addressWordsScope,
  rememberAddressWords,
  replaceAddressWords,
} from "../helpers/search-panel";

const ACCESS_ENTITIES = new Set([
  "departments",
  "group_access",
  "group_members",
  "groups",
  "users",
]);
const SORTS = {
  newest: {
    label: "Added (newest first)",
    sortBy: "created_at",
    sortOrder: "desc",
  },
  "name-asc": { label: "Name (A–Z)", sortBy: "name", sortOrder: "asc" },
  "name-desc": { label: "Name (Z–A)", sortBy: "name", sortOrder: "desc" },
  "size-asc": {
    label: "Size (smallest first)",
    sortBy: "size",
    sortOrder: "asc",
  },
  "size-desc": {
    label: "Size (largest first)",
    sortBy: "size",
    sortOrder: "desc",
  },
} as const;
type SortChoice = keyof typeof SORTS;
const SORT_OPTIONS = Object.entries(SORTS).map(([value, option]) => ({
  value: value as SortChoice,
  label: option.label,
}));
const FILE_STATUS_OPTIONS = [
  { id: "exclude", label: "Active" },
  { id: "only", label: "Archived" },
] as const;
type UploadCheck = {
  id: string;
  filename: string;
  expectedSize: number;
  operationId: string;
};
const uploadKey = (departmentId: string) =>
  ["platform-file-upload", departmentId] as const;
type Operation = {
  kind: "upload" | "check" | "archive" | "reopen" | "download";
  fileId: string | null;
  controller: AbortController;
};
type LibraryList = ReturnType<typeof useInfiniteList<LibraryFile>>;

export default function Files() {
  const client = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const identity = useQuery(authMeOptions());
  const identityRefused =
    identity.error instanceof ApiError &&
    [401, 403, 404].includes(identity.error.status);
  const identityReady = identity.data !== undefined && !identityRefused;
  const requested = searchParams.get("department");
  // A picked file search result opens Files with its name in `search`; the
  // library of that department searches by it once (DR-4.7 N-3).
  const addressSearch = searchParams.get("search");
  const verifiedUserId = useVerifiedWorkspaceUserId();
  const admittedScope = useAdmittedWorkspaceScope();
  const wordsScope = addressWordsScope(
    verifiedUserId,
    admittedScope?.org_id ?? null,
  );
  const [seenAddressSearch, setSeenAddressSearch] = useState<string | null>(
    null,
  );
  const [seed, setSeed] = useState<{
    department: string | null;
    search: string;
  } | null>(null);
  // The last `search` this page wrote itself (FX-SR-7): it is never a seed,
  // so it never fills the box again over later typing (the seed loop guard).
  const [writtenSearch, setWrittenSearch] = useState<string | null>(null);
  if (addressSearch !== seenAddressSearch) {
    setSeenAddressSearch(addressSearch);
    if (addressSearch !== writtenSearch) {
      const text = addressSearch?.trim().slice(0, 100);
      // Words that another account or organization wrote or filled are
      // never a seed; the library's empty search then removes them
      // (FX-SR-8).
      setSeed(
        text && !addressWordsOfAnotherScope("search", wordsScope, text)
          ? { department: requested, search: text }
          : null,
      );
    }
  }
  const clearSeed = useCallback(() => setSeed(null), [setSeed]);
  // The library's settled search goes back to the address with replace, so a
  // reload shows the words on screen; an empty search removes it (DR-4.8).
  // The written value is remembered first, so it never becomes a seed.
  const writeAddressSearch = useCallback(
    (text: string) => {
      // The words on screen belong to this account and organization.
      if (text) rememberAddressWords("search", wordsScope, text);
      if ((searchParams.get("search") ?? "") === text) return;
      setWrittenSearch(text || null);
      replaceAddressWords("files", "search", text);
    },
    [searchParams, wordsScope, setWrittenSearch],
  );
  const defaultId =
    requested === null && identity.data?.role !== "admin"
      ? identity.data?.access.find(
          (entry) =>
            entry.moduleId === null &&
            openViewLevel(identity.data, entry.departmentId) !== null,
        )?.departmentId
      : undefined;
  const catalog = useAccessCatalog({
    kind: "departments",
    deleted: "include",
    selectedIds: requested ? [requested] : defaultId ? [defaultId] : [],
    enabled: identityReady,
  });
  const departments = catalog.query;
  const catalogRefused = catalog.denied;
  const choices = useMemo(
    () =>
      identityReady && !catalogRefused
        ? catalogDepartments(catalog.combined).filter(
            (department) =>
              openViewLevel(identity.data, department.id) !== null,
          )
        : [],
    [catalog.combined, catalogRefused, identity.data, identityReady],
  );
  const department =
    requested === null
      ? defaultId
        ? choices.find((item) => item.id === defaultId)
        : choices[0]
      : choices.find((item) => item.id === requested);
  const level = department ? openViewLevel(identity.data, department.id) : null;
  // A file dropped beside the library opens nothing (DR-SI-7.4).
  usePageFileDropGuard();

  useEffect(() => {
    if (requested !== null || !department) return;
    const parameters = new URLSearchParams(searchParams.toString());
    parameters.set("section", "files");
    parameters.set("department", department.id);
    router.replace(`/platform?${parameters}` as Route, { scroll: false });
  }, [department, requested, router, searchParams]);

  useEffect(() => {
    const refresh = (queryKey: QueryKey) => {
      const cold = client
        .getQueryCache()
        .findAll({ queryKey, fetchStatus: "fetching" })
        .filter((query) => query.state.data === undefined);
      void Promise.all(
        cold.map((query) => query.cancel({ revert: true })),
      ).then(() => client.invalidateQueries({ queryKey }));
    };
    const everyRead = () => {
      refresh(platformKeys.libraryDepartments());
      refresh(authMeOptions().queryKey);
      refresh(manageKeys.workspace());
    };
    const unsubscribe = subscribeWorkspaceInvalidations((event) => {
      if (event.type === "resync") return everyRead();
      if (ACCESS_ENTITIES.has(event.entity)) {
        refresh(platformKeys.libraryDepartments());
        refresh(authMeOptions().queryKey);
      }
      if (event.entity === "workspace_profiles")
        refresh(manageKeys.workspace());
    }, everyRead);
    return () => {
      unsubscribe();
      void client.invalidateQueries({
        queryKey: platformKeys.libraryFiles,
        refetchType: "none",
      });
      void client.invalidateQueries({
        queryKey: platformKeys.libraryDepartments(),
        refetchType: "none",
      });
    };
  }, [client]);

  const loading =
    identity.isPending ||
    (identityReady &&
      !catalogRefused &&
      !department &&
      (catalog.loading || catalog.selectedLoading));
  return (
    <Panel title="Department file library">
      <SearchSelect
        label="Department"
        value={department?.id ?? ""}
        options={choices.map((item) => ({
          value: item.id,
          label: `${item.department_name}${item.is_deleted ? " (Closed)" : ""}`,
        }))}
        selectedOption={
          department
            ? {
                value: department.id,
                label: `${department.department_name}${department.is_deleted ? " (Closed)" : ""}`,
              }
            : undefined
        }
        search={catalog.search}
        onSearchChange={catalog.onSearchChange}
        loading={catalog.loading}
        error={catalog.error}
        onRetry={() => void catalog.retry()}
        hasMore={catalog.hasMore}
        onLoadMore={() => void catalog.loadMore()}
        loadingMore={catalog.loadingMore}
        disabled={
          identity.isPending ||
          !identityReady ||
          (!department &&
            !catalog.search &&
            !catalog.loading &&
            !catalog.error &&
            choices.length === 0)
        }
        placeholder="Choose a department"
        onValueChange={(id) => {
          if (!choices.some((item) => item.id === id)) return;
          const parameters = new URLSearchParams(searchParams.toString());
          parameters.set("section", "files");
          parameters.set("department", id);
          router.push(`/platform?${parameters}` as Route, { scroll: false });
        }}
      />
      {identity.isError ? (
        <ReadError
          message="Your department access could not be checked. Try again before opening files."
          reference={apiErrorReference(identity.error)}
          retrying={identity.isFetching}
          onRetry={() => void identity.refetch()}
        />
      ) : catalog.error ? (
        <ReadError
          message="Departments could not be loaded. Try again to search."
          reference={catalog.reference}
          retrying={departments.isFetching}
          onRetry={() => void catalog.retry()}
        />
      ) : null}
      <LoadingRegion
        loading={loading}
        label="Loading departments…"
        skeleton={<FilesLibrarySkeleton />}
      >
        {identityReady && !catalogRefused ? (
          department && level ? (
            <LibraryContents
              key={department.id}
              department={department}
              level={level}
              initialSearch={
                seed &&
                (seed.department === null || seed.department === department.id)
                  ? seed.search
                  : ""
              }
              onInitialSearchUsed={clearSeed}
              onSearchSettled={writeAddressSearch}
            />
          ) : requested !== null ? (
            <Alert variant="destructive">
              This department is unavailable. Choose another department.
            </Alert>
          ) : (
            <p className="text-muted-foreground text-sm">
              No departments are available to you.
            </p>
          )
        ) : null}
      </LoadingRegion>
    </Panel>
  );
}

function LibraryContents({
  department,
  level,
  initialSearch,
  onInitialSearchUsed,
  onSearchSettled,
}: {
  department: AccessDepartment;
  level: AccessLevel;
  /** A file name from the address; it fills the search once. */
  initialSearch: string;
  onInitialSearchUsed: () => void;
  /** Writes the settled search to the address. */
  onSearchSettled: (search: string) => void;
}) {
  const client = useQueryClient();
  const inputId = useId();
  const [query, setQuery] = useState(initialSearch);
  const search = query.trim();
  const [settled, setSettled] = useState(initialSearch);
  // A later pick while this library is open fills the search again.
  const [seenInitialSearch, setSeenInitialSearch] = useState(initialSearch);
  if (initialSearch !== seenInitialSearch) {
    setSeenInitialSearch(initialSearch);
    if (initialSearch) {
      setQuery(initialSearch);
      setSettled(initialSearch);
    }
  }
  useEffect(() => {
    if (initialSearch) onInitialSearchUsed();
  }, [initialSearch, onInitialSearchUsed]);
  useEffect(() => {
    onSearchSettled(settled);
  }, [settled, onSearchSettled]);
  const [sort, setSort] = useState<SortChoice>("newest");
  const [deleted, setDeleted] = useState<"exclude" | "only">("exclude");
  const [statusOpen, setStatusOpen] = useState(false);
  const sorting = SORTS[sort];
  const criteria = useMemo<LibraryFileCriteria>(
    () => ({
      search: settled,
      sortBy: sorting.sortBy,
      sortOrder: sorting.sortOrder,
      deleted,
    }),
    [deleted, settled, sorting.sortBy, sorting.sortOrder],
  );
  const scope = JSON.stringify(criteria);
  const resetKey = `${department.id}:${scope}`;
  const suspended = useWorkspaceInteractionSuspended();
  const files = useQuery({
    ...libraryFilesOptions(department.id, criteria),
    enabled: !suspended,
  });
  const denied = useQuery(libraryRefusalOptions(department.id)).data;
  const workspace = useQuery(manageWorkspaceOptions());
  const displayRegion = useDisplayRegion(workspace.data);
  const pending = useQuery<UploadCheck | null>({
    queryKey: uploadKey(department.id),
    queryFn: async () => null,
    enabled: false,
    initialData: null,
    gcTime: Infinity,
  }).data;
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  const [checkedState, setCheckedState] = useState<
    "unknown" | "awaiting_upload" | "uploading"
  >("unknown");
  const [activeOperation, setActiveOperation] = useState<Operation | null>(
    null,
  );
  // The active upload or download waits for file capacity on the server.
  const [transferWaiting, setTransferWaiting] = useState(false);
  const operation = useRef<Operation | null>(null);
  const mounted = useRef(true);
  const permissions = useRef({ canUpload: false, canManage: false });
  const canWrite = level === "write" || level === "manage";
  const canManage = level === "manage";
  const canUpload = canWrite && !department.is_deleted && deleted === "exclude";
  const waiting = search !== settled;

  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  useLayoutEffect(() => {
    permissions.current = { canUpload, canManage };
  }, [canManage, canUpload]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const owned = operation.current;
      operation.current = null;
      owned?.controller.abort();
      setActiveOperation(null);
      if (client.getQueryData(uploadKey(department.id)) === null)
        client.removeQueries({
          queryKey: uploadKey(department.id),
          exact: true,
        });
    };
  }, [client, department.id]);

  const getCheck = useCallback(
    () =>
      client.getQueryData<UploadCheck | null>(uploadKey(department.id)) ?? null,
    [client, department.id],
  );
  const owns = useCallback(
    (owned: Operation) =>
      mounted.current &&
      operation.current === owned &&
      !owned.controller.signal.aborted,
    [],
  );
  const live = useCallback(
    (owned: Operation) =>
      owns(owned) && !isLibraryRefused(client, department.id),
    [client, department.id, owns],
  );
  const begin = useCallback(
    (kind: Operation["kind"], fileId: string | null = null) => {
      if (
        !mounted.current ||
        operation.current ||
        isLibraryRefused(client, department.id)
      )
        return null;
      const owned: Operation = {
        kind,
        fileId,
        controller: new AbortController(),
      };
      operation.current = owned;
      setActiveOperation(owned);
      setTransferWaiting(false);
      return owned;
    },
    [client, department.id],
  );
  const finish = useCallback(
    (owned: Operation) => {
      if (!owns(owned)) return;
      operation.current = null;
      setActiveOperation(null);
    },
    [owns],
  );
  const markLibraryStale = useCallback(
    () =>
      client.invalidateQueries({
        queryKey: platformKeys.departmentFiles(department.id),
        refetchType: "none",
      }),
    [client, department.id],
  );
  const firstPage = useMemo<InfinitePage<LibraryFile> | null>(() => {
    if (!files.data) return null;
    const { pagination } = files.data;
    return {
      items: files.data.items,
      hasMore: pagination.hasMore,
      nextOffset: pagination.offset + pagination.count,
      total: pagination.total,
      totalIsCapped: pagination.totalIsCapped,
    };
  }, [files.data]);
  const readAt = readStamp(files);
  const [pageLabels, setPageLabels] = useState<{
    scope: string;
    labels: Record<string, string>;
  } | null>(null);
  const labels = {
    ...files.data?.creatorLabels,
    ...(pageLabels?.scope === scope ? pageLabels.labels : {}),
  };
  const loadNextPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<LibraryFile>> => {
      const page = await trackLibraryRead(client, department.id, () =>
        listLibraryFiles(department.id, {
          ...criteria,
          limit: FULL_PAGE_SIZE,
          offset,
          signal,
        }),
      );
      if (mounted.current) {
        setPageLabels((previous) => ({
          scope,
          labels: {
            ...(previous?.scope === scope ? previous.labels : {}),
            ...page.creatorLabels,
          },
        }));
      }
      return {
        items: page.items,
        hasMore: page.pagination.hasMore,
        nextOffset: page.pagination.offset + page.pagination.count,
        total: page.pagination.total,
        totalIsCapped: page.pagination.totalIsCapped,
      };
    },
    [client, criteria, department.id, scope],
  );
  const refreshFirstPage = useCallback(async () => {
    const result = await files.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [files]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      recordListDenial(
        client,
        [platformKeys.departmentFiles(department.id)],
        error,
      );
    },
    [client, department.id],
  );
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<LibraryList | null>(null);
  useLayoutEffect(() => {
    searchInputRef.current =
      rootRef.current?.querySelector<HTMLElement>(
        'input[type="search"], [role="searchbox"]',
      ) ?? null;
  }, []);
  const handleFocusItem = useCallback((id: string, index: number) => {
    const ready = (listRef.current?.items ?? []).filter(
      (file) => file.state === "ready",
    );
    const readyIndex = ready.findIndex((file) => file.id === id);
    scrollToIndexRef.current?.(readyIndex >= 0 ? readyIndex : index);
    setPendingFocusId(id);
  }, []);
  const list = useInfiniteList<LibraryFile>({
    resetKey,
    firstPage: denied ? null : firstPage,
    firstPageError: files.error,
    readAt,
    getId: (file) => file.id,
    loadPage: loadNextPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More files could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement: null,
    enabled: !suspended && !waiting && !denied,
    onFocusItem: handleFocusItem,
    focusTopRef: searchInputRef,
  });
  const deniedRef = useRef(Boolean(denied));
  useLayoutEffect(() => {
    listRef.current = list;
    deniedRef.current = Boolean(denied);
  });
  useEffect(() => {
    setPageLabels(null);
  }, [scope]);
  const items = list.items;
  useEffect(() => {
    if (!pendingFocusId) return;
    let frame = 0;
    const focusRow = (attempt: number) => {
      const row = rootRef.current?.querySelector<HTMLElement>(
        `[data-file-id="${CSS.escape(pendingFocusId)}"]`,
      );
      const target = row?.querySelector<HTMLElement>("button, a") ?? row;
      if (target) {
        target.focus();
        setPendingFocusId(null);
        return;
      }
      if (attempt < 2) {
        frame = window.requestAnimationFrame(() => focusRow(attempt + 1));
        return;
      }
      setPendingFocusId(null);
      searchInputRef.current?.focus();
    };
    focusRow(0);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [items, pendingFocusId]);
  const refreshLibraryQueries = useCallback(() => {
    const cold = client
      .getQueryCache()
      .findAll({
        queryKey: platformKeys.libraryFiles,
        fetchStatus: "fetching",
      })
      .filter((query) => query.state.data === undefined);
    void Promise.all(cold.map((query) => query.cancel({ revert: true }))).then(
      () =>
        client.invalidateQueries(
          { queryKey: platformKeys.libraryFiles },
          { cancelRefetch: false },
        ),
    );
  }, [client]);
  useEffect(() => {
    const refreshList = (ownable: boolean) => {
      const current = listRef.current;
      if (current && current.loadedPages > 0 && !deniedRef.current) {
        void current.notifyUpdate({ ownable });
        void client.invalidateQueries({
          queryKey: platformKeys.libraryFiles,
          refetchType: "none",
        });
      } else {
        refreshLibraryQueries();
      }
    };
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (event.type === "resync") {
          refreshList(false);
          return;
        }
        if (event.entity === "files" || ACCESS_ENTITIES.has(event.entity))
          refreshList(true);
      },
      () => refreshList(false),
    );
    return unsubscribe;
  }, [client, refreshLibraryQueries]);

  const applyUploadStatus = useCallback(
    async (check: UploadCheck, file: LibraryFile, owned: Operation) => {
      if (!live(owned) || getCheck()?.operationId !== check.operationId) return;
      if (
        file.id !== check.id ||
        file.filename !== check.filename ||
        file.expectedSize !== check.expectedSize
      )
        throw apiContractError(file);
      if (
        file.isDeleted ||
        ["rejected", "purged", "deleting"].includes(file.state)
      ) {
        client.setQueryData(uploadKey(department.id), null);
        setError(
          file.state === "rejected"
            ? "This upload was rejected. Check the file and try again."
            : "This upload is no longer available. Choose the file again.",
        );
        await listRef.current?.refresh({ own: true });
        markLibraryStale();
      } else if (file.state === "ready") {
        client.setQueryData(uploadKey(department.id), null);
        setError("");
        await listRef.current?.refresh({ own: true });
        markLibraryStale();
        if (live(owned)) reportDone(`${file.filename} uploaded.`);
      } else {
        setCheckedState(
          file.state === "awaiting_upload" ? "awaiting_upload" : "uploading",
        );
        setError(
          file.state === "awaiting_upload"
            ? "The upload did not finish."
            : "The upload outcome is not confirmed. Check status before trying again.",
        );
      }
    },
    [client, department.id, getCheck, live, markLibraryStale],
  );
  const readUploadStatus = useCallback(
    async (check: UploadCheck, owned: Operation) => {
      try {
        const file = await trackLibraryRead(client, department.id, () =>
          getLibraryFile(department.id, check.id, owned.controller.signal),
        );
        await applyUploadStatus(check, file, owned);
      } catch (caught) {
        if (!live(owned) || getCheck()?.operationId !== check.operationId)
          return;
        setCheckedState("unknown");
        setError(fileErrorMessage(caught, "check the upload"), caught);
      }
    },
    [applyUploadStatus, client, department.id, getCheck, live],
  );
  const checkStatus = useCallback(async () => {
    const check = getCheck();
    if (!check) return;
    const owned = begin("check", check.id);
    if (!owned) return;
    setError("");
    try {
      await readUploadStatus(check, owned);
    } finally {
      finish(owned);
    }
  }, [begin, finish, getCheck, readUploadStatus]);
  const hasFirstPage = files.data !== undefined;
  useEffect(() => {
    if (pending && hasFirstPage && !denied) void checkStatus();
  }, [pending?.operationId, hasFirstPage, denied, checkStatus]);

  const busy = activeOperation !== null;
  const waitingFor = (owned: Operation) => (waiting: boolean) => {
    if (mounted.current)
      setTransferWaiting(waiting && operation.current === owned);
  };

  async function upload(file: File) {
    if (!canUpload || denied || waiting || !hasFirstPage || operation.current)
      return;
    if (file.size < 1 || file.size > MAX_FILE_BYTES) {
      setError(FILE_DROP_WORDS.size);
      return;
    }
    if (
      file.name.length > 255 ||
      file.name === "." ||
      file.name === ".." ||
      /[\\/\u0000-\u001f\u007f]/.test(file.name)
    ) {
      setError("Choose a plain file name up to 255 characters.");
      return;
    }
    let check = getCheck();
    if (
      check &&
      (checkedState !== "awaiting_upload" ||
        file.name !== check.filename ||
        file.size !== check.expectedSize)
    ) {
      setError(
        "Choose a file with the same file name and size to retry this upload.",
      );
      return;
    }
    const owned = begin("upload", check?.id);
    if (!owned) return;
    const endOwn = list.beginOwnChange();
    setError("");
    try {
      if (!check) {
        const reserved = await reserveLibraryFile(
          department.id,
          { filename: file.name, expectedSize: file.size },
          owned.controller.signal,
        );
        if (!live(owned)) return;
        check = {
          id: reserved.id,
          filename: reserved.filename,
          expectedSize: reserved.expectedSize,
          operationId: crypto.randomUUID(),
        };
        client.setQueryData(uploadKey(department.id), check);
      }
      setCheckedState("unknown");
      if (!permissions.current.canUpload) {
        await readUploadStatus(check, owned);
        return;
      }
      const uploaded = await uploadLibraryFile(
        department.id,
        check.id,
        file,
        owned.controller.signal,
        waitingFor(owned),
      );
      await applyUploadStatus(check, uploaded, owned);
    } catch (caught) {
      if (!live(owned)) return;
      // The server refused the bytes before reading them: the same file can retry.
      if (check && isFilesBusy(caught)) {
        setCheckedState("awaiting_upload");
        setError(fileErrorMessage(caught, "upload the file"), caught);
      } else if (check) await readUploadStatus(check, owned);
      else setError(fileErrorMessage(caught, "upload the file"), caught);
    } finally {
      endOwn();
      finish(owned);
    }
  }

  async function lifecycle(file: LibraryFile, reopen: boolean) {
    if (
      !canManage ||
      denied ||
      (reopen && department.is_deleted) ||
      ["purged", "deleting"].includes(file.state)
    )
      return;
    const keyAtStart = resetKey;
    const owned = begin(reopen ? "reopen" : "archive", file.id);
    if (!owned) return;
    const endOwn = list.beginOwnChange();
    try {
      const confirmed = reopen
        ? await reopenLibraryFile(
            department.id,
            file.id,
            owned.controller.signal,
          )
        : await archiveLibraryFile(
            department.id,
            file.id,
            owned.controller.signal,
          );
      if (!live(owned)) return;
      if (!reopen && getCheck()?.id === confirmed.id) {
        client.setQueryData(uploadKey(department.id), null);
        setError("");
      }
      const visual = [
        ...items.filter((item) => item.state === "ready"),
        ...items.filter((item) => item.state !== "ready"),
      ];
      const index = visual.findIndex((item) => item.id === confirmed.id);
      const nextId = visual[index + 1]?.id ?? visual[index - 1]?.id ?? null;
      list.removeItem(confirmed.id, keyAtStart);
      markLibraryStale();
      if (nextId) {
        if (items.length > VIRTUALIZE_THRESHOLD) {
          const readyIndex = ready.findIndex((item) => item.id === nextId);
          if (readyIndex >= 0) scrollToIndexRef.current?.(readyIndex);
        }
        setPendingFocusId(nextId);
      } else {
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
      }
      if (live(owned))
        reportDone(`${file.filename} ${reopen ? "reopened" : "archived"}.`);
    } catch (caught) {
      if (live(owned))
        reportError(
          fileErrorMessage(
            caught,
            reopen ? "reopen the file" : "archive the file",
          ),
          apiErrorReference(caught),
        );
    } finally {
      endOwn();
      finish(owned);
    }
  }

  async function download(file: LibraryFile) {
    if (denied || file.state !== "ready") return;
    const owned = begin("download", file.id);
    if (!owned) return;
    try {
      const blob = await trackLibraryRead(client, department.id, () =>
        downloadLibraryFile(file, owned.controller.signal, waitingFor(owned)),
      );
      if (!live(owned)) return;
      saveFile(blob, file.filename);
      reportDone(`${file.filename} downloaded.`);
    } catch (caught) {
      if (live(owned))
        reportError(
          fileErrorMessage(caught, "download the file"),
          apiErrorReference(caught),
        );
    } finally {
      finish(owned);
    }
  }

  const metadata = (file: LibraryFile) => {
    const uploader = labels[file.creatorId];
    let added = "Date format unavailable";
    if (displayRegion) {
      try {
        added = formatWorkspaceDateTime(file.createdAt, displayRegion, {
          dateStyle: "medium",
          timeStyle: "short",
        });
      } catch {
        /* The file remains usable while date settings recover. */
      }
    }
    return (
      <>
        <span className="block">
          Added <time dateTime={file.createdAt}>{added}</time>
        </span>
        {uploader ? <span className="block">Added by {uploader}</span> : null}
      </>
    );
  };
  // A dropped or pasted file takes the checks of Choose file, then the same
  // upload (DR-SI-7.1 to 7.3); only where Choose file is offered.
  function receive(dropped: File[]) {
    const running = operation.current?.kind;
    const checked = checkDroppedFiles(
      dropped,
      running ? (running === "upload" ? "upload" : "other") : null,
    );
    if (!checked) return;
    if ("message" in checked) setError(checked.message);
    else void upload(checked.file);
  }
  const drop = useFileDropZone(canUpload && !denied, receive);
  const ready = items.filter((file) => file.state === "ready");
  const unfinished = items.filter((file) => file.state !== "ready");
  const canReopen = canManage && !department.is_deleted;
  const secondaryAction = (deleted === "only" ? canReopen : canManage)
    ? {
        label: deleted === "only" ? "Reopen" : "Archive",
        disabled: busy,
        run: (file: LibraryFile) => void lifecycle(file, deleted === "only"),
      }
    : undefined;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="relative min-w-0 space-y-5 outline-none"
      {...drop.zone}
    >
      {drop.over ? (
        <div className={DROP_STATE_CLASS_NAME}>Drop to upload</div>
      ) : null}
      {department.is_deleted ? (
        <p role="note" className="text-muted-foreground text-sm">
          This department is closed. You can still read files and archive them
          if you manage this department.
        </p>
      ) : null}
      <FilterBar
        label="Search files by name controls"
        search={{
          label: "Search files by name",
          placeholder: "Find a file…",
          maxLength: 100,
          value: query,
          onChange: setQuery,
        }}
        addFilter={null}
        onClearAll={
          deleted === "only" && query.trim() !== ""
            ? () => {
                setStatusOpen(false);
                setQuery("");
                setSettled("");
                setDeleted("exclude");
              }
            : null
        }
        sort={{
          value: sort,
          label: "Sort",
          ariaLabel: "Sort files",
          options: SORT_OPTIONS,
          onChange: setSort,
        }}
      >
        <FilterChip
          label="Status"
          summary={deleted === "only" ? "Archived" : "Active"}
          active={deleted === "only"}
          open={statusOpen}
          onOpenChange={setStatusOpen}
          onRemove={
            deleted === "only"
              ? () => {
                  setStatusOpen(false);
                  setDeleted("exclude");
                }
              : undefined
          }
        >
          <ChoiceFilterList
            idPrefix="library-file-status"
            mode="single"
            availableHeight
            ariaLabel="File status"
            selectedIds={[deleted]}
            options={FILE_STATUS_OPTIONS}
            onSelect={(optionId) => {
              if (optionId === "exclude" || optionId === "only")
                setDeleted(optionId);
            }}
          />
        </FilterChip>
      </FilterBar>
      {denied ? (
        <ReadError
          message="Files are no longer available to you. Try again after your access is restored."
          reference={null}
          retrying={files.isFetching}
          onRetry={() => void files.refetch()}
        />
      ) : (
        <>
          {list.hasUpdates ? (
            <InfiniteListUpdates
              onRefresh={() => void list.refresh()}
              className="rounded-lg border"
            />
          ) : null}
          {files.data ? (
            <div className="space-y-1">
              <p className="text-sm">
                <strong>Storage used:</strong>{" "}
                {formatFileSize(files.data.storageUsedBytes)}
              </p>
              <p className="text-muted-foreground text-xs">
                Includes archived files. Unfinished uploads are not counted.
              </p>
            </div>
          ) : null}
          {canUpload ? (
            <Field>
              <FieldLabel htmlFor={inputId}>Upload file</FieldLabel>
              <FilePickerButton
                id={inputId}
                accept={UPLOAD_ACCEPT}
                disabled={
                  busy ||
                  waiting ||
                  !hasFirstPage ||
                  Boolean(pending && checkedState !== "awaiting_upload")
                }
                aria-invalid={Boolean(error)}
                aria-describedby={
                  error ? `${inputId}-error` : `${inputId}-hint`
                }
                onFiles={(chosen, event) => {
                  const file = chosen[0];
                  event.currentTarget.value = "";
                  if (file) void upload(file);
                }}
              >
                Choose file
              </FilePickerButton>
              <p
                id={`${inputId}-hint`}
                className="text-muted-foreground text-sm"
              >
                PDF, images, and Office files up to 25 MB.
              </p>
            </Field>
          ) : null}
          {activeOperation ? (
            <p role="status" className="text-muted-foreground text-sm">
              {transferWaiting
                ? "Waiting for the server…"
                : activeOperation.kind === "upload"
                  ? "Uploading file…"
                  : activeOperation.kind === "check"
                    ? "Checking upload status…"
                    : activeOperation.kind === "archive"
                      ? "Archiving file…"
                      : activeOperation.kind === "reopen"
                        ? "Reopening file…"
                        : "Downloading file…"}
            </p>
          ) : null}
          {error ? (
            <Alert
              id={`${inputId}-error`}
              variant="destructive"
              reference={errorFailure?.reference}
            >
              {error}
            </Alert>
          ) : null}
          {pending && hasFirstPage && activeOperation?.kind !== "upload" ? (
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 text-sm wrap-anywhere">
                <p>{pending.filename}</p>
                <p>
                  {checkedState === "awaiting_upload" && canUpload
                    ? "Choose the same file to retry this upload."
                    : "The upload is pending. Check its status before trying again."}
                </p>
              </div>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void checkStatus()}
              >
                Check status
              </Button>
            </div>
          ) : null}
          {files.error ? (
            <ReadError
              message={fileErrorMessage(files.error, "load files")}
              reference={apiErrorReference(files.error)}
              retrying={files.isFetching}
              onRetry={() => void files.refetch()}
            />
          ) : null}
          {workspace.error ? (
            <ReadError
              message="File dates could not be formatted. File actions remain available."
              reference={apiErrorReference(workspace.error)}
              retrying={workspace.isFetching}
              onRetry={() => void workspace.refetch()}
            />
          ) : null}
          <LoadingRegion
            loading={files.isPending || waiting}
            label="Loading files…"
            skeleton={<LibraryFilesSkeleton rows={4} />}
          >
            {!items.length && hasFirstPage ? (
              <p className="text-muted-foreground text-sm">
                {deleted === "only"
                  ? "No archived files in this department."
                  : "No files in this department."}
              </p>
            ) : null}
            {ready.length ? (
              <LibraryReadyList
                items={ready}
                metadata={metadata}
                adapter={{ download: (file) => void download(file) }}
                downloadingId={
                  activeOperation?.kind === "download"
                    ? activeOperation.fileId
                    : busy
                      ? ""
                      : null
                }
                secondaryAction={secondaryAction}
                pendingFocusId={pendingFocusId}
                scrollToIndexRef={scrollToIndexRef}
              />
            ) : null}
            {unfinished.length ? (
              <ul
                aria-label="Unfinished library files"
                className="flex min-w-0 flex-col gap-2"
              >
                {unfinished.map((file) => (
                  <li
                    key={file.id}
                    data-file-id={file.id}
                    className="border-border bg-popover rounded-concentric flex min-w-0 flex-wrap items-center justify-between gap-2 border px-3 py-2 shadow-xs [--r-inset:24px] [--r-parent:var(--radius-container)]"
                  >
                    <div className="min-w-0 text-sm wrap-anywhere">
                      <p>{file.filename}</p>
                      <p className="text-muted-foreground">
                        {file.state === "rejected"
                          ? "Upload rejected."
                          : ["purged", "deleting"].includes(file.state)
                            ? "File unavailable."
                            : "Upload pending."}
                      </p>
                      <span className="text-muted-foreground mt-1 block text-xs">
                        {metadata(file)}
                      </span>
                    </div>
                    {(deleted === "only" ? canReopen : canManage) &&
                    !["purged", "deleting"].includes(file.state) ? (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => void lifecycle(file, deleted === "only")}
                      >
                        {deleted === "only" ? "Reopen" : "Archive"}
                        <span className="sr-only"> {file.filename}</span>
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            <InfiniteListEnd
              hasMore={list.hasMore}
              loadingMore={list.loadingMore}
              error={list.error}
              loadedPages={list.loadedPages}
              itemCount={items.length}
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
          </LoadingRegion>
          {items.length ? (
            <InfiniteListFooter
              total={list.total}
              totalIsCapped={list.totalIsCapped}
              one="file"
              many="files"
              showBackToTop={list.showBackToTop}
              onBackToTop={list.backToTop}
              className="xl:sticky xl:bottom-0 xl:z-10"
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function LibraryReadyList({
  items,
  metadata,
  downloadingId,
  secondaryAction,
  adapter,
  pendingFocusId,
  scrollToIndexRef,
}: {
  items: readonly LibraryFile[];
  metadata: (file: LibraryFile) => ReactNode;
  downloadingId: string | null;
  secondaryAction?: {
    label: string;
    disabled: boolean;
    run: (file: LibraryFile) => void;
  };
  adapter: { download: (file: LibraryFile) => void };
  pendingFocusId: string | null;
  scrollToIndexRef: RefObject<((index: number) => void) | null>;
}) {
  "use no memo"; // TanStack's mutable virtualizer must be read on every range update.
  const listRef = useRef<HTMLUListElement>(null);
  const rows = useInfiniteRows({
    items,
    getId: (file) => file.id,
    scrollElement: null,
    containerRef: listRef,
    rowSelector: "li[data-index]",
    initialEstimate: 72,
    retainedIds: [
      pendingFocusId,
      downloadingId && downloadingId !== "" ? downloadingId : null,
    ],
    scrollToIndexRef,
  });
  return (
    <ul
      ref={listRef}
      aria-label="Library files"
      className={cn(
        "min-w-0",
        rows.virtualized ? "relative" : "flex flex-col gap-2",
      )}
      style={rows.virtualized ? { height: rows.totalSize } : undefined}
      {...rows.focusProps}
    >
      {rows.virtualItems.map((item, position) => {
        const file = items[item.index]!;
        const gap = rows.gapBefore(position);
        return (
          <Fragment key={item.key}>
            {gap > 0 ? (
              <li
                aria-hidden="true"
                role="presentation"
                className="list-none"
                style={{ height: gap }}
              />
            ) : null}
            <li
              ref={rows.measureElement}
              data-index={item.index}
              data-file-id={file.id}
              style={
                rows.virtualized
                  ? {
                      transform: `translateY(${item.start - rows.margin}px)`,
                    }
                  : undefined
              }
              className={cn(
                "border-border bg-popover rounded-concentric flex min-w-0 flex-wrap items-center justify-between gap-2 border px-3 py-2 shadow-xs [--r-inset:20px] [--r-parent:var(--radius-container)]",
                rows.virtualized && "absolute top-0 left-0 w-full",
              )}
            >
              <span className="min-w-0 text-sm break-words">
                {file.filename}{" "}
                <span className="text-muted-foreground">
                  ({formatFileSize(file.actualSize ?? file.expectedSize)})
                </span>
                {metadata ? (
                  <span className="text-muted-foreground mt-1 block text-xs">
                    {metadata(file)}
                  </span>
                ) : null}
              </span>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={downloadingId !== null}
                  onClick={() => adapter.download(file)}
                >
                  {downloadingId === file.id ? (
                    "Downloading…"
                  ) : (
                    <>
                      Download
                      <span className="sr-only"> {file.filename}</span>
                    </>
                  )}
                </Button>
                {secondaryAction ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={secondaryAction.disabled}
                    onClick={() => secondaryAction.run(file)}
                  >
                    {secondaryAction.label}
                    <span className="sr-only"> {file.filename}</span>
                  </Button>
                ) : null}
              </div>
            </li>
          </Fragment>
        );
      })}
      {rows.trailing > 0 ? (
        <li
          aria-hidden="true"
          role="presentation"
          className="list-none"
          style={{ height: rows.trailing }}
        />
      ) : null}
    </ul>
  );
}
