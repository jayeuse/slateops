"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import { getSandboxVersionMetadata, listSandboxVersions } from "../state/api";
import {
  InfiniteListEnd,
  InfiniteListFooter,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  DEFAULT_OVERLAP,
  FULL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import {
  invalidateSandboxHistoryVersion,
  useSandboxHistoryAccess,
} from "../state/sandbox-history-access";
import {
  sandboxKeys,
  sandboxVersionPageOptions,
} from "../state/sandbox-queries";
import { VersionCompare } from "./version-comparison";
import {
  VersionList,
  type VersionFilter,
  type VersionListBody,
} from "./version-list";
import { VersionDetail, type CheckpointLabelEdit } from "./version-detail";
import type { VersionCapacityActions } from "./version-capacity-banner";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { Alert } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { changesFrom } from "../domain/model";
import { projectSandboxDocument } from "../domain/document-bridge";
import { defaultComparePair, isAutomaticSave } from "../domain/version-history";
import type { SandboxDocument } from "../domain/document";
import type { SandboxCommandResult } from "../state/commands";
import type {
  SandboxDocumentResponse,
  SandboxVersion,
  SandboxVersionDetail,
} from "../state/api";
import { apiErrorReference, type ApiErrorText } from "@/lib/api-errors";

// History (docs/specs/sandbox-relayout.md S8 to S10): the version list and
// one version's detail. The detail holds Restore in its head, the facts as
// label-left rows, Compare (Older, then Newer), and Advanced. This component
// owns the selection, the compare pair, the retained off-page targets, and
// the confirmations; the list and Compare only render them.

type Props = {
  versionCapacity: VersionCapacityActions;
  refreshKey: number;
  getVersion: (
    id: string,
  ) => Promise<SandboxCommandResult<SandboxVersionDetail>>;
  updateVersion: (
    id: string,
    label: string,
  ) => Promise<SandboxCommandResult<SandboxVersion>>;
  restoreVersion: (
    id: string,
  ) => Promise<SandboxCommandResult<SandboxDocumentResponse>>;
  deleteVersion: (id: string) => Promise<SandboxCommandResult<null>>;
  notifyError: (message: string) => void;
  notifyDone: (message: string) => void;
  pending: boolean;
  /** Opens the page's Save checkpoint dialog. */
  onSaveCheckpoint: () => void;
  /** A checkpoint of an empty design would save nothing. */
  canCheckpoint: boolean;
};

const deniedVersionErrors = new WeakSet<ApiError>();

/** Each viewer's choice to list automatic saves (S9), per account. */
function automaticSavesKey(viewerId: string): string {
  return `slateops:sandbox.history.automatic-saves:${viewerId}`;
}

function readShowAutomatic(viewerId: string): boolean {
  try {
    return window.localStorage.getItem(automaticSavesKey(viewerId)) === "shown";
  } catch {
    return false;
  }
}

function writeShowAutomatic(viewerId: string, show: boolean): void {
  try {
    const key = automaticSavesKey(viewerId);
    if (show) window.localStorage.setItem(key, "shown");
    else window.localStorage.removeItem(key);
  } catch {
    // Private windows and blocked storage keep the default (folded).
  }
}

/**
 * Compares canonical documents through the projected design.
 */
export function canonicalVersionChanges(
  before: SandboxDocument,
  after: SandboxDocument,
): string[] {
  return changesFrom(
    projectSandboxDocument(before),
    projectSandboxDocument(after),
  );
}

export function versionCompareHint(
  versions: SandboxVersion[],
  first: string,
  second: string,
): string {
  if (versions.length < 2) return "Save at least two versions to compare them.";
  const a = versions.find((version) => version.id === first);
  const b = versions.find((version) => version.id === second);
  if (!a || !b || a.id === b.id)
    return "Choose two different versions to compare.";
  return `Ready to compare ${a.label} (v${a.sequence}) with ${b.label} (v${b.sequence}).`;
}

const phoneQuery = "(max-width: 639px)";
function subscribePhone(notify: () => void) {
  const query = window.matchMedia(phoneQuery);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

export function VersionsWorkspace({
  versionCapacity,
  refreshKey,
  getVersion,
  updateVersion,
  restoreVersion,
  deleteVersion,
  notifyError,
  notifyDone,
  pending,
  onSaveCheckpoint,
  canCheckpoint,
}: Props) {
  const viewerId = useVerifiedWorkspaceUserId();
  const rootRef = useRef<HTMLDivElement>(null);
  // Phones show the list or one version's detail, with Back.
  const phone = useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(phoneQuery).matches,
    () => false,
  );
  const [phoneView, setPhoneView] = useState<"list" | "detail">("list");
  const [wasPhone, setWasPhone] = useState(phone);
  if (phone !== wasPhone) {
    setWasPhone(phone);
    // A window that narrows to a phone starts on the list, with the open
    // version marked; nothing is being edited that it would hide.
    if (phone) setPhoneView("list");
  }
  const [showAutomatic, setShowAutomatic] = useState(() =>
    readShowAutomatic(viewerId),
  );
  // An empty choice means the default pair of the inspected version.
  const [compareA, setCompareA] = useState("");
  const [compareB, setCompareB] = useState("");
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [retainedVersions, setRetainedVersions] = useState<SandboxVersion[]>(
    [],
  );
  const [filter, setFilter] = useState<VersionFilter>("all");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [listGeneration, setListGeneration] = useState(0);
  const suppressRefreshResetRef = useRef(false);
  // A search lists every automatic save it finds, so the open version
  // always has a visible row.
  const listsAutomatic = showAutomatic || appliedSearch !== "";
  const access = useSandboxHistoryAccess();
  const denied = access.denied;
  const suspended = useWorkspaceInteractionSuspended();
  const client = useQueryClient();
  const pageRequest = useMemo(
    () => ({
      limit: FULL_PAGE_SIZE,
      offset: 0,
      search: appliedSearch.trim() || undefined,
      kind: filter === "all" ? undefined : filter,
    }),
    [appliedSearch, filter],
  );
  const resetKey = JSON.stringify({
    ...pageRequest,
    generation: listGeneration,
  });
  const history = useQuery({
    ...sandboxVersionPageOptions(pageRequest, refreshKey),
    enabled: !denied && !suspended,
  });
  const previousRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (previousRefreshKeyRef.current === refreshKey) return;
    previousRefreshKeyRef.current = refreshKey;
    if (suppressRefreshResetRef.current) {
      suppressRefreshResetRef.current = false;
      return;
    }
    setListGeneration((value) => value + 1);
  }, [refreshKey]);
  const firstPage = useMemo<InfinitePage<SandboxVersion> | null>(() => {
    if (!history.data) return null;
    const page = history.data;
    return {
      items: page.items,
      hasMore: page.hasMore,
      nextOffset: page.offset + page.count,
      total: page.total,
    };
  }, [history.data]);
  const readAt = readStamp(history);
  const loadNextPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<SandboxVersion>> => {
      const page = await listSandboxVersions({
        limit: FULL_PAGE_SIZE,
        offset,
        search: pageRequest.search,
        kind: pageRequest.kind,
        signal,
      });
      return {
        items: page.items,
        hasMore: page.hasMore,
        nextOffset: page.offset + page.count,
        total: page.total,
      };
    },
    [pageRequest],
  );
  const refreshFirstPage = useCallback(async () => {
    const result = await history.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [history]);
  const handleAccessLost = useCallback(
    (error: ApiError) => {
      if (deniedVersionErrors.has(error)) return;
      deniedVersionErrors.add(error);
      recordListDenial(
        client,
        [
          ["sandbox", "versions"],
          ["sandbox", "version"],
        ],
        error,
      );
    },
    [client],
  );
  // This bounded first-page read shares the initial History request. Its total
  // preserves the last-version deletion guard after search or paging.
  const historyTotal = useQuery({
    ...sandboxVersionPageOptions(
      {
        limit: FULL_PAGE_SIZE,
        offset: 0,
        search: undefined,
        kind: undefined,
      },
      refreshKey,
    ),
    enabled: !denied && !suspended,
    select: (page) => page.total,
  });
  const [listScrollElement, setListScrollElement] =
    useState<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const setListRef = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    setListScrollElement(node);
  }, []);
  const handleFocusItem = useCallback((id: string, index: number) => {
    scrollToIndexRef.current?.(index);
    setPendingFocusId(id);
  }, []);
  const versionsHeading = useRef<HTMLHeadingElement | null>(null);
  const resetKeyRef = useRef(resetKey);
  useLayoutEffect(() => {
    resetKeyRef.current = resetKey;
  });
  useEffect(() => {
    if (denied) setRetainedVersions([]);
  }, [denied]);
  const list = useInfiniteList<SandboxVersion>({
    resetKey,
    firstPage: denied ? null : firstPage,
    firstPageError: history.error,
    readAt,
    getId: (version) => version.id,
    loadPage: loadNextPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More versions could not be loaded.",
    onRefresh: refreshFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement: phone ? null : listScrollElement,
    enabled: !denied && !suspended && !(phone && phoneView === "detail"),
    onFocusItem: handleFocusItem,
    focusTopRef: versionsHeading,
  });
  const items = denied ? [] : list.items;
  const targetIds = [
    ...new Set(
      [selectedVersionId, compareA, compareB].filter(
        (id) => id && !items.some((version) => version.id === id),
      ),
    ),
  ];
  const targetReads = useQueries({
    queries: targetIds.map((id) => ({
      queryKey: sandboxKeys.version(id, refreshKey),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        getSandboxVersionMetadata(id, { signal }),
      enabled: history.isSuccess && !denied && !suspended,
      retry: false,
    })),
  });
  const invalidTargets = new Set([
    ...access.missingVersionIds,
    ...targetIds.filter((_, index) => {
      const read = targetReads[index];
      const transient =
        read.error instanceof TypeError ||
        (read.error instanceof ApiError &&
          (read.error.status >= 500 ||
            read.error.status === 408 ||
            read.error.status === 429));
      return read.isError && !transient;
    }),
  ]);
  const versions = items.filter((version) => !invalidTargets.has(version.id));
  useEffect(() => {
    if (!pendingFocusId) return;
    const target = listRef.current?.querySelector<HTMLElement>(
      `[data-version-id="${CSS.escape(pendingFocusId)}"]`,
    );
    if (!target) return;
    target.focus();
    setPendingFocusId(null);
  }, [pendingFocusId, versions]);
  const knownVersions = denied
    ? []
    : [
        ...new Map(
          [
            ...retainedVersions.filter(
              (version) => !invalidTargets.has(version.id),
            ),
            ...targetReads.flatMap((read) =>
              read.isError ||
              !read.data ||
              read.data.isDeleted ||
              invalidTargets.has(read.data.id)
                ? []
                : [read.data],
            ),
            ...versions,
          ].map((version) => [version.id, version]),
        ).values(),
      ];
  // With automatic saves folded, the page opens on the newest listed row.
  const selectedVersion =
    knownVersions.find((version) => version.id === selectedVersionId) ??
    (listsAutomatic
      ? undefined
      : versions.find((version) => !isAutomaticSave(version))) ??
    versions[0] ??
    knownVersions[0];
  const defaultPair = defaultComparePair(
    knownVersions,
    selectedVersion?.id ?? "",
  );
  const known = (id: string) =>
    knownVersions.some((version) => version.id === id);
  const selectedCompareA = known(compareA) ? compareA : defaultPair.older;
  const selectedCompareB = known(compareB) ? compareB : defaultPair.newer;
  function retainTargets() {
    if (denied) return;
    setSelectedVersionId(selectedVersion?.id ?? "");
    setCompareA(selectedCompareA);
    setCompareB(selectedCompareB);
    setRetainedVersions(
      knownVersions.filter((version) =>
        [selectedVersion?.id, selectedCompareA, selectedCompareB].includes(
          version.id,
        ),
      ),
    );
  }
  const [comparing, setComparing] = useState(false);
  // Each message keeps its failed request's reference (D1.6).
  const [actionFailure, setActionFailure] = useState<ApiErrorText | null>(null);
  const actionError = actionFailure?.message ?? "";
  const setActionError = (message: string, reference?: string) =>
    setActionFailure(message ? { message, reference } : null);
  const [checkpointLabelEdit, setCheckpointLabelEdit] =
    useState<CheckpointLabelEdit | null>(null);
  const [confirm, setConfirm] = useState<{
    kind: "restore" | "delete";
    id: string;
  } | null>(null);
  const [comparison, setComparison] = useState<{
    first: SandboxVersionDetail;
    second: SandboxVersionDetail;
  } | null>(null);
  const comparisonUnavailable =
    comparison !== null &&
    (denied ||
      invalidTargets.has(comparison.first.id) ||
      invalidTargets.has(comparison.second.id));
  useEffect(() => {
    if (!comparisonUnavailable) return;
    setComparison(null);
    setComparing(false);
  }, [comparisonUnavailable]);
  /** A changed compare selection hides the result of the earlier pair. */
  function clearComparison() {
    setComparison(null);
    setComparing(false);
    setCompareError("");
  }
  const [comparePending, setComparePending] = useState(false);
  const [compareFailure, setCompareFailure] = useState<ApiErrorText | null>(
    null,
  );
  const compareError = compareFailure?.message ?? "";
  const setCompareError = (message: string, reference?: string) =>
    setCompareFailure(message ? { message, reference } : null);
  const comparisonHeading = useRef<HTMLHeadingElement | null>(null);
  const comparisonShown =
    comparing &&
    comparison !== null &&
    !comparisonUnavailable &&
    comparison.first.id === selectedCompareA &&
    comparison.second.id === selectedCompareB;
  async function compare(firstId: string, secondId: string) {
    // The compared pair stays chosen while another version is inspected.
    setCompareA(firstId);
    setCompareB(secondId);
    setComparePending(true);
    setCompareError("");
    const [first, second] = await Promise.all([
      getVersion(firstId),
      getVersion(secondId),
    ]);
    setComparePending(false);
    if (!first.ok) setCompareError(first.error, first.reference);
    else if (!second.ok) setCompareError(second.error, second.reference);
    else {
      setComparison({ first: first.value, second: second.value });
      setComparing(true);
    }
    // Below xl the detail scrolls with the page: bring the result or the
    // error into view.
    requestAnimationFrame(() => {
      const heading = comparisonHeading.current;
      if (!heading || window.matchMedia("(min-width: 80rem)").matches) return;
      heading.scrollIntoView({ block: "start" });
      heading.focus({ preventScroll: true });
    });
  }
  const versionActionReturnFocus = useRef<HTMLElement | null>(null);
  const deletedNextIdRef = useRef<string | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const confirmVersion = confirm
    ? knownVersions.find((version) => version.id === confirm.id)
    : undefined;

  function openVersion(id: string) {
    setSelectedVersionId(id);
    // Another version preselects its own pair, unless a result shows: the
    // result stays tied to the versions it compared.
    if (!comparisonShown) {
      setCompareA("");
      setCompareB("");
      setCompareError("");
    }
    if (!phone) return;
    setPhoneView("detail");
    // From the page top: a short detail cannot scroll far enough to sit
    // under the app bar, which left the title cut in half (S25).
    requestAnimationFrame(() => {
      rootRef.current
        ?.closest("[data-sandbox-page]")
        ?.scrollIntoView({ block: "start" });
      detailHeading.current?.focus({ preventScroll: true });
    });
  }

  function backToList() {
    setPhoneView("list");
    requestAnimationFrame(() =>
      (
        listRef.current?.querySelector<HTMLElement>("[aria-current=true]") ??
        versionsHeading.current
      )?.focus(),
    );
  }

  async function apply() {
    if (!confirm || pending) return;
    setActionError("");
    const action = confirm;
    const version = knownVersions.find(
      (candidate) => candidate.id === action.id,
    );
    if (!version) {
      notifyError("This version is no longer available.");
      return;
    }
    const keyAtStart = resetKeyRef.current;
    if (action.kind === "delete") {
      suppressRefreshResetRef.current = true;
      const result = await deleteVersion(action.id);
      if (!result.ok) {
        suppressRefreshResetRef.current = false;
        setActionError(result.error, result.reference);
        return;
      }
      const index = versions.findIndex((item) => item.id === action.id);
      deletedNextIdRef.current =
        versions[index + 1]?.id ?? versions[index - 1]?.id ?? null;
      setRetainedVersions((items) =>
        items.filter((item) => item.id !== action.id),
      );
      invalidateSandboxHistoryVersion(action.id);
      list.removeItem(action.id, keyAtStart);
      setPendingFocusId(deletedNextIdRef.current);
      if (selectedVersionId === action.id) setSelectedVersionId("");
      // The version that opens next gets its own default pair (S26).
      setCompareA("");
      setCompareB("");
      setComparison(null);
      setPhoneView("list");
      versionActionReturnFocus.current = null;
      notifyDone(`${version.label} deleted from shared history.`);
    } else {
      const result = await restoreVersion(action.id);
      if (!result.ok) {
        setActionError(result.error, result.reference);
        return;
      }
      notifyDone("Draft restored · checkpoint saved");
    }
    const deleted = action.kind === "delete";
    setConfirm(null);
    setActionError("");
    requestAnimationFrame(() => {
      const returnTarget = versionActionReturnFocus.current;
      if (!deleted && returnTarget?.isConnected) returnTarget.focus();
      else if (deleted) {
        const nextId = deletedNextIdRef.current;
        deletedNextIdRef.current = null;
        const nextRow = nextId
          ? listRef.current?.querySelector<HTMLElement>(
              `[data-version-id="${CSS.escape(nextId)}"]`,
            )
          : null;
        (nextRow ?? versionsHeading.current)?.focus();
      } else versionsHeading.current?.focus();
    });
  }

  function closeVersionConfirm() {
    if (pending) return;
    setConfirm(null);
    setActionError("");
    // The dialog's finalFocus returns focus as it closes. A second move a
    // frame later would pull focus from wherever the person went next.
  }

  const listBody: VersionListBody =
    denied ||
    ((history.isPending || history.isError) && list.items.length === 0)
      ? "none"
      : versions.length === 0 &&
          list.total === 0 &&
          !appliedSearch &&
          filter === "all"
        ? "empty"
        : versions.length
          ? "rows"
          : list.total !== null && list.total > 0
            ? "no-rows-on-page"
            : "no-match";
  const listEnd = (
    <InfiniteListEnd
      hasMore={list.hasMore}
      loadingMore={list.loadingMore}
      error={list.error}
      loadedPages={list.loadedPages}
      itemCount={versions.length}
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
  );
  const listFooter: ReactNode = (
    <InfiniteListFooter
      total={list.total}
      totalIsCapped={false}
      one="saved version"
      many="saved versions"
      showBackToTop={list.showBackToTop}
      onBackToTop={list.backToTop}
    />
  );

  return (
    <div
      ref={rootRef}
      className="@container/history flex h-full min-w-0 flex-col"
    >
      <div className="grid min-w-0 gap-4 xl:min-h-0 xl:flex-1 @min-[900px]/history:grid-cols-[minmax(20rem,28rem)_minmax(0,1fr)]">
        <VersionList
          listRef={setListRef}
          headingRef={versionsHeading}
          hidden={phone && phoneView === "detail"}
          phone={phone}
          versions={versions}
          body={listBody}
          selectedId={selectedVersion?.id}
          rowsDisabled={pending || checkpointLabelEdit !== null}
          loading={history.isFetching || list.loadingMore}
          failure={
            denied
              ? "denied"
              : history.isError || targetReads.some((read) => read.isError)
                ? "unavailable"
                : null
          }
          failureReference={apiErrorReference(
            history.error ?? targetReads.find((read) => read.isError)?.error,
          )}
          onRetry={() => {
            void history.refetch();
            void historyTotal.refetch();
            for (const read of targetReads) void read.refetch();
          }}
          canCheckpoint={canCheckpoint}
          pending={pending}
          onSaveCheckpoint={onSaveCheckpoint}
          versionCapacity={versionCapacity}
          search={search}
          onSearch={(value) => {
            retainTargets();
            const next = value.slice(0, 100);
            setSearch(next);
            setAppliedSearch(next.trim());
          }}
          filter={filter}
          onFilter={(next) => {
            retainTargets();
            setFilter(next);
          }}
          showAutomatic={showAutomatic}
          searching={appliedSearch !== ""}
          onShowAutomatic={(show) => {
            setShowAutomatic(show);
            writeShowAutomatic(viewerId, show);
          }}
          end={listEnd}
          footer={listFooter}
          onOpen={openVersion}
        />

        <VersionDetail
          version={selectedVersion}
          hidden={phone && phoneView === "list"}
          phone={phone}
          headingRef={detailHeading}
          viewerId={viewerId}
          pending={pending}
          loading={
            !denied &&
            !selectedVersion &&
            (history.isPending || history.isFetching)
          }
          onBack={backToList}
          onRestore={(button) => {
            if (!selectedVersion) return;
            versionActionReturnFocus.current = button;
            setActionError("");
            setConfirm({ kind: "restore", id: selectedVersion.id });
          }}
          onDelete={(button) => {
            if (!selectedVersion) return;
            versionActionReturnFocus.current = button;
            setActionError("");
            setConfirm({ kind: "delete", id: selectedVersion.id });
          }}
          deleteReason={
            selectedVersion?.kind === "published"
              ? "Published versions are kept."
              : historyTotal.data !== undefined && historyTotal.data <= 1
                ? "The only version is kept."
                : null
          }
          deleteBlocked={
            selectedVersion?.kind === "published" ||
            historyTotal.data === undefined ||
            historyTotal.data <= 1
          }
          labelEdit={checkpointLabelEdit}
          onLabelEdit={setCheckpointLabelEdit}
          updateVersion={async (id, label) => {
            suppressRefreshResetRef.current = true;
            const result = await updateVersion(id, label);
            if (!result.ok) suppressRefreshResetRef.current = false;
            return result;
          }}
          onLabelSaved={(saved) => {
            setRetainedVersions((items) =>
              items.map((item) => (item.id === saved.id ? saved : item)),
            );
            list.patchItem(saved.id, () => saved);
          }}
        >
          <VersionCompare
            headingRef={comparisonHeading}
            versions={knownVersions}
            older={selectedCompareA}
            newer={selectedCompareB}
            onOlderChange={(value) => {
              setCompareA(value);
              setCompareB(selectedCompareB);
              clearComparison();
            }}
            onNewerChange={(value) => {
              setCompareA(selectedCompareA);
              setCompareB(value);
              clearComparison();
            }}
            onCompare={() => void compare(selectedCompareA, selectedCompareB)}
            disabled={pending}
            comparing={comparePending}
            error={compareError}
            errorReference={compareFailure?.reference}
            result={
              comparisonShown && comparison
                ? {
                    older: comparison.first,
                    newer: comparison.second,
                    changes: canonicalVersionChanges(
                      comparison.first.document,
                      comparison.second.document,
                    ),
                  }
                : null
            }
            hint={versionCompareHint(
              knownVersions,
              selectedCompareA,
              selectedCompareB,
            )}
          />
        </VersionDetail>
      </div>

      <AlertDialog
        open={Boolean(confirm && confirmVersion)}
        onOpenChange={(open) => !open && !pending && closeVersionConfirm()}
      >
        {confirm && confirmVersion ? (
          <AlertDialogContent
            closeButton={false}
            finalFocus={() => {
              const returnTarget = versionActionReturnFocus.current;
              return returnTarget?.isConnected
                ? returnTarget
                : versionsHeading.current;
            }}
            className={`${dialogFrameContentClass} max-xl:[&_button]:min-h-11 max-xl:[&_button]:min-w-11 max-xl:[&_input:not([type=checkbox]):not([type=radio])]:min-h-11 max-xl:[&_select]:min-h-11`}
          >
            <DialogFrameHeader
              title={
                <AlertDialogTitle className="pr-0">
                  {confirm.kind === "delete"
                    ? "Delete version?"
                    : "Restore version?"}
                </AlertDialogTitle>
              }
              closeLabel={
                confirm.kind === "delete"
                  ? "Close without deleting"
                  : "Close without restoring"
              }
              closeDisabled={pending}
              onClose={closeVersionConfirm}
            />
            <AlertDialogDescription>
              {confirm.kind === "delete"
                ? `“${confirmVersion.label}” is deleted forever. Your draft and live data stay as they are.`
                : `“${confirmVersion.label}” replaces your current draft, which is saved as a checkpoint first. Live data stays as it is.`}
            </AlertDialogDescription>
            {actionError ? (
              <Alert variant="destructive" reference={actionFailure?.reference}>
                {actionError}
              </Alert>
            ) : null}
            <DialogFrameFooter>
              <AlertDialogFooter className="mt-0">
                <Button
                  variant="ghost"
                  disabled={pending}
                  onClick={closeVersionConfirm}
                >
                  Cancel
                </Button>
                <Button
                  variant={
                    confirm.kind === "delete" ? "destructive" : "default"
                  }
                  pending={pending}
                  pendingLabel={
                    confirm.kind === "delete" ? "Deleting…" : "Restoring…"
                  }
                  onClick={() => void apply()}
                >
                  {confirm.kind === "delete"
                    ? "Delete version"
                    : "Restore version"}
                </Button>
              </AlertDialogFooter>
            </DialogFrameFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </div>
  );
}
