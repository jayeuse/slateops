"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, apiContractError } from "@/lib/api";
import { reportDone, reportError } from "@/lib/feedback";
import { apiErrorReference } from "@/lib/api-errors";
import { formatWorkspaceDateTime, type WorkspaceRegion } from "@/lib/date-time";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { FilePickerButton } from "@/components/ui/file-picker-button";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { LoadingRegion } from "@/components/ui/loading-region";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { FileList } from "../../shared/components/file-list";
import { FilesPanelSkeleton } from "./openview-skeletons";
import {
  fileErrorMessage,
  isFilesBusy,
  MAX_FILE_BYTES,
} from "../../shared/adapters/files-api";
import {
  archiveRecordFile,
  downloadRecordFile,
  getRecordFile,
  listRecordFiles,
  reserveRecordFile,
  uploadRecordFile,
  type RecordFile,
} from "../adapters/record-files-api";
import {
  openViewKeys,
  readStamp,
  recordListDenial,
  recordPageDenial,
} from "../adapters/openview-queries";
import { useOpenViewAccessDenied } from "../adapters/openview-access";
import type { OpenViewRecord } from "../adapters/views-api";
import { useErrorText } from "@/lib/use-error-text";
import {
  DEFAULT_OVERLAP,
  PANEL_PAGE_SIZE,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  checkDroppedFiles,
  DROP_STATE_CLASS_NAME,
  FILE_DROP_WORDS,
  UPLOAD_ACCEPT,
  useFileDropZone,
} from "@/lib/file-drop";
import { saveFile } from "@/lib/save-file";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";

// A known reservation survives tab/record unmounts in this account's client.
// It holds no bytes or history and sits outside SSE-invalidated read keys.
type UploadCheck = {
  id: string;
  filename: string;
  expectedSize: number;
  operationId: string;
};
const uploadKey = (recordId: string) =>
  ["openview-file-upload", recordId] as const;
const recordFilesKey = (recordId: string) =>
  [
    "openview",
    "record-files",
    "record_attachment",
    recordId,
    "exclude",
    { limit: PANEL_PAGE_SIZE, offset: 0 },
  ] as const;
type Operation = {
  kind: "upload" | "check" | "archive" | "download";
  fileId: string | null;
  controller: AbortController;
};
const refused = (error: unknown): error is ApiError =>
  error instanceof ApiError && [401, 403, 404].includes(error.status);

const FILES_CHANGED_ENTITIES = new Set([
  "files",
  "records",
  "departments",
  "fields",
  "modules",
  "workspace_profiles",
  "group_access",
  "group_members",
  "groups",
  "users",
]);

function addedAt(value: string, region: WorkspaceRegion | undefined): string {
  if (!region || Number.isNaN(new Date(value).valueOf()))
    return "Date unavailable";
  return formatWorkspaceDateTime(value, region, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

const getFileId = (file: RecordFile) => file.id;

export function RecordFilesPanel({
  record,
  canWrite,
  region,
}: {
  record: OpenViewRecord;
  canWrite: boolean;
  region: WorkspaceRegion | undefined;
}) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const inputId = useId();
  const [rootNode, setRootNode] = useState<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let node: HTMLElement | null = rootNode?.parentElement ?? null;
    while (node && !/(auto|scroll)/.test(getComputedStyle(node).overflowY))
      node = node.parentElement;
    setScrollElement(node);
  }, [rootNode]);
  const accessDenied = useOpenViewAccessDenied();
  const files = useQuery({
    queryKey: recordFilesKey(record.id),
    queryFn: async ({ signal, client: queryClient }) => {
      try {
        return await listRecordFiles(record.id, {
          limit: PANEL_PAGE_SIZE,
          offset: 0,
          signal,
        });
      } catch (error) {
        if (refused(error))
          recordPageDenial(
            queryClient,
            [
              error.status === 404
                ? recordFilesKey(record.id)
                : openViewKeys.recordFiles,
            ],
            error,
          );
        throw error;
      }
    },
    enabled: !suspended,
  });
  const pending = useQuery<UploadCheck | null>({
    queryKey: uploadKey(record.id),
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
  const [readRefused, setReadRefused] = useState(false);
  const [activeOperation, setActiveOperation] = useState<Operation | null>(
    null,
  );
  // The active upload or download waits for file capacity on the server.
  const [transferWaiting, setTransferWaiting] = useState(false);
  const operation = useRef<Operation | null>(null);
  const mounted = useRef(true);
  const denied = accessDenied || readRefused || refused(files.error);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const owned = operation.current;
      operation.current = null;
      owned?.controller.abort();
      setActiveOperation(null);
      if (client.getQueryData(uploadKey(record.id)) === null)
        client.removeQueries({ queryKey: uploadKey(record.id), exact: true });
    };
  }, [client, record.id]);
  useEffect(() => {
    if (files.dataUpdatedAt) setReadRefused(false);
  }, [files.dataUpdatedAt]);

  const filesFirstPage = useMemo<InfinitePage<RecordFile> | null>(() => {
    if (!files.data) return null;
    const p = files.data.pagination;
    return {
      items: files.data.items,
      hasMore: p.hasMore,
      nextOffset: p.offset + p.count,
      total: p.total,
      totalIsCapped: p.totalIsCapped,
    };
  }, [files.data]);
  const loadFilesPage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<RecordFile>> => {
      const page = await listRecordFiles(record.id, {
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
    [record.id],
  );
  const refreshFilesFirstPage = useCallback(async () => {
    // Let another listener on the same event start its query read first.
    await Promise.resolve();
    const queryKey = recordFilesKey(record.id);
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (query && query.state.fetchStatus !== "idle") {
      await query.fetch();
      return;
    }
    const result = await files.refetch();
    if (result.isError) throw result.error;
  }, [client, files, record.id]);
  const handleAccessLost = useCallback(
    (cause: ApiError) => {
      recordListDenial(
        client,
        [
          cause.status === 404
            ? recordFilesKey(record.id)
            : openViewKeys.recordFiles,
        ],
        cause,
      );
    },
    [client, record.id],
  );
  const itemsRef = useRef<RecordFile[]>([]);
  const focusFile = useCallback(
    (filename: string) => {
      const buttons =
        rootNode?.querySelectorAll<HTMLButtonElement>("button") ?? [];
      for (const button of buttons)
        if (button.textContent?.includes(filename)) {
          button.focus();
          return;
        }
    },
    [rootNode],
  );
  const handleFocusItem = useCallback(
    (id: string) => {
      const item = itemsRef.current.find((file) => file.id === id);
      if (item) focusFile(item.filename);
    },
    [focusFile],
  );
  const list = useInfiniteList<RecordFile>({
    resetKey: JSON.stringify({ recordId: record.id, limit: PANEL_PAGE_SIZE }),
    firstPage: filesFirstPage,
    firstPageError: files.error,
    readAt: readStamp(files),
    getId: getFileId,
    loadPage: loadFilesPage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More files could not be loaded.",
    onRefresh: refreshFilesFirstPage,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: !suspended,
    onFocusItem: handleFocusItem,
  });
  const listRef = useRef(list);
  useLayoutEffect(() => {
    itemsRef.current = list.items;
    listRef.current = list;
  }, [list]);
  const endFocusRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    const ids = list.items.map(getFileId);
    const previous = prevIdsRef.current;
    prevIdsRef.current = new Set(ids);
    if (!endFocusRef.current) return;
    endFocusRef.current = false;
    const newId = ids.find((id) => !previous.has(id));
    const item = list.items.find((file) => file.id === newId);
    if (item) focusFile(item.filename);
  }, [focusFile, list.items]);
  useEffect(() => {
    if (list.stalled || list.error) endFocusRef.current = false;
  }, [list.error, list.stalled]);
  const endFocus = () =>
    Boolean(
      document.activeElement &&
      list.endContainerRef.current?.contains(document.activeElement),
    );
  const notifyUpdateRef = useRef(list.notifyUpdate);
  useLayoutEffect(() => {
    notifyUpdateRef.current = list.notifyUpdate;
  });
  useEffect(() => {
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" &&
            FILES_CHANGED_ENTITIES.has(event.entity))
        )
          void notifyUpdateRef.current({
            ownable: event.type === "invalidate",
          });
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
  const refreshList = useCallback(async (own = false) => {
    await listRef.current.refresh(own ? { own: true } : undefined);
  }, []);

  const getCheck = useCallback(
    () => client.getQueryData<UploadCheck | null>(uploadKey(record.id)) ?? null,
    [client, record.id],
  );
  const live = useCallback(
    (owned: Operation) =>
      mounted.current &&
      operation.current === owned &&
      !owned.controller.signal.aborted,
    [],
  );
  const begin = useCallback(
    (kind: Operation["kind"], fileId: string | null = null) => {
      if (!mounted.current || operation.current) return null;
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
    [],
  );
  const finish = useCallback(
    (owned: Operation) => {
      if (!live(owned)) return;
      operation.current = null;
      setActiveOperation(null);
    },
    [live],
  );
  const removeFileFromCache = useCallback(
    (fileId: string) => {
      client.setQueryData(
        recordFilesKey(record.id),
        (previous: Awaited<ReturnType<typeof listRecordFiles>> | undefined) => {
          if (!previous?.items.some((file) => file.id === fileId))
            return previous;
          return {
            ...previous,
            items: previous.items.filter((file) => file.id !== fileId),
            pagination: {
              ...previous.pagination,
              count: Math.max(0, previous.pagination.count - 1),
              total: Math.max(0, previous.pagination.total - 1),
            },
          };
        },
      );
    },
    [client, record.id],
  );

  const applyUploadStatus = useCallback(
    async (
      check: UploadCheck,
      file: RecordFile,
      owned: Operation,
      own: boolean,
    ) => {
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
        client.setQueryData(uploadKey(record.id), null);
        setError(
          file.state === "rejected"
            ? "This upload was rejected. Check the file and try again."
            : "This upload is no longer available. Choose the file again.",
        );
        await refreshList(own);
      } else if (file.state === "ready") {
        client.setQueryData(uploadKey(record.id), null);
        setError("");
        await refreshList(own);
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
    [client, getCheck, live, record.id, refreshList],
  );

  const readUploadStatus = useCallback(
    async (check: UploadCheck, owned: Operation, own: boolean) => {
      try {
        const file = await getRecordFile(
          record.id,
          check.id,
          owned.controller.signal,
        );
        await applyUploadStatus(check, file, owned, own);
      } catch (caught) {
        if (refused(caught))
          recordPageDenial(client, [recordFilesKey(record.id)], caught);
        if (!live(owned) || getCheck()?.operationId !== check.operationId)
          return;
        if (refused(caught)) setReadRefused(true);
        setCheckedState("unknown");
        setError(fileErrorMessage(caught, "check the upload"), caught);
      }
    },
    [applyUploadStatus, client, getCheck, live, record.id],
  );

  const checkStatus = useCallback(async () => {
    const check = getCheck();
    if (!check) return;
    const owned = begin("check", check.id);
    if (!owned) return;
    setError("");
    try {
      await readUploadStatus(check, owned, false);
    } finally {
      finish(owned);
    }
  }, [begin, finish, getCheck, readUploadStatus]);

  const hasFirstPage = files.data !== undefined;
  useEffect(() => {
    if (pending && hasFirstPage && !denied) void checkStatus();
  }, [pending?.operationId, hasFirstPage, denied, checkStatus]);

  const items = list.items;
  const busy = activeOperation !== null || list.loadingMore;
  const canUpload = canWrite && !record.isDeleted;
  const waitingFor = (owned: Operation) => (waiting: boolean) => {
    if (mounted.current)
      setTransferWaiting(waiting && operation.current === owned);
  };

  async function upload(file: File) {
    if (!canUpload || denied || !hasFirstPage || operation.current) return;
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
    const endOwn = listRef.current.beginOwnChange();
    setError("");
    try {
      if (!check) {
        const reserved = await reserveRecordFile(
          record.id,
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
        client.setQueryData(uploadKey(record.id), check);
      }
      setCheckedState("unknown");
      const uploaded = await uploadRecordFile(
        record.id,
        check.id,
        file,
        owned.controller.signal,
        waitingFor(owned),
      );
      await applyUploadStatus(check, uploaded, owned, true);
    } catch (caught) {
      if (!live(owned)) return;
      // The server refused the bytes before reading them: the same file can retry.
      if (check && isFilesBusy(caught)) {
        setCheckedState("awaiting_upload");
        setError(fileErrorMessage(caught, "upload the file"), caught);
      } else if (check) await readUploadStatus(check, owned, true);
      else setError(fileErrorMessage(caught, "upload the file"), caught);
    } finally {
      endOwn();
      finish(owned);
    }
  }

  async function archive(file: RecordFile) {
    if (!canWrite || denied || file.isDeleted) return;
    const owned = begin("archive", file.id);
    if (!owned) return;
    const endOwn = listRef.current.beginOwnChange();
    try {
      const archived = await archiveRecordFile(
        record.id,
        file.id,
        owned.controller.signal,
      );
      if (!live(owned)) return;
      if (getCheck()?.id === archived.id) {
        client.setQueryData(uploadKey(record.id), null);
        setError("");
      }
      listRef.current.removeItem(archived.id);
      removeFileFromCache(archived.id);
      if (live(owned)) reportDone(`${file.filename} archived.`);
    } catch (caught) {
      if (live(owned))
        reportError(
          fileErrorMessage(caught, "archive the file"),
          apiErrorReference(caught),
        );
    } finally {
      endOwn();
      finish(owned);
    }
  }

  async function download(file: RecordFile) {
    if (denied || file.state !== "ready" || file.isDeleted) return;
    const owned = begin("download", file.id);
    if (!owned) return;
    try {
      const blob = await downloadRecordFile(
        file,
        owned.controller.signal,
        waitingFor(owned),
      );
      if (!live(owned)) return;
      saveFile(blob, file.filename);
      reportDone(`${file.filename} downloaded.`);
    } catch (caught) {
      if (refused(caught))
        recordPageDenial(client, [recordFilesKey(record.id)], caught);
      if (live(owned)) {
        if (refused(caught)) setReadRefused(true);
        reportError(
          fileErrorMessage(caught, "download the file"),
          apiErrorReference(caught),
        );
      }
    } finally {
      finish(owned);
    }
  }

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

  if (denied || list.accessLost)
    return (
      <div className="py-4">
        <ReadError
          message="Files are no longer available to you. Try again after your access is restored."
          reference={null}
          onRetry={() => void files.refetch()}
          className="w-full"
        />
      </div>
    );

  const ready = items.filter(
    (file) => file.state === "ready" && !file.isDeleted,
  );
  const unfinished = items.filter(
    (file) => file.state !== "ready" && !file.isDeleted,
  );
  const secondaryAction = canWrite
    ? {
        label: "Archive",
        disabled: busy,
        run: (file: RecordFile) => void archive(file),
      }
    : undefined;
  // The record file list names no uploader, so only the date is shown.
  const metadata = (file: RecordFile) => (
    <span className="block">
      Added{" "}
      <time dateTime={file.createdAt}>{addedAt(file.createdAt, region)}</time>
    </span>
  );
  return (
    <div
      ref={setRootNode}
      className="relative flex min-w-0 flex-col gap-4 py-4"
      {...drop.zone}
    >
      {drop.over ? (
        <div className={DROP_STATE_CLASS_NAME}>Drop to attach</div>
      ) : null}
      {canUpload ? (
        <Field>
          <FieldLabel htmlFor={inputId}>Upload file</FieldLabel>
          <FilePickerButton
            id={inputId}
            accept={UPLOAD_ACCEPT}
            disabled={
              busy ||
              !hasFirstPage ||
              Boolean(pending && checkedState !== "awaiting_upload")
            }
            aria-describedby={`${inputId}-hint`}
            onFiles={(chosen, event) => {
              const file = chosen[0];
              event.currentTarget.value = "";
              if (file) void upload(file);
            }}
          >
            Choose file
          </FilePickerButton>
          <p id={`${inputId}-hint`} className="text-muted-foreground text-sm">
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
                  : "Downloading file…"}
        </p>
      ) : null}
      {error ? (
        <Alert variant="destructive" reference={errorFailure?.reference}>
          {error}
        </Alert>
      ) : null}
      {pending ? (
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
          onRetry={() => {
            if (list.accessLost) void files.refetch();
            else void listRef.current.refresh();
          }}
          className="w-full"
        />
      ) : null}
      <LoadingRegion
        loading={files.isPending}
        label="Loading files…"
        skeleton={<FilesPanelSkeleton showArchive={canWrite} />}
      >
        {list.hasUpdates && !files.error ? (
          <InfiniteListUpdates onRefresh={() => void list.refresh()} />
        ) : null}
        {items.length === 0 && hasFirstPage ? (
          <p className="text-muted-foreground text-sm">No files attached.</p>
        ) : null}
        {ready.length ? (
          <FileList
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
          />
        ) : null}
        {unfinished.length ? (
          <ul aria-label="Unfinished files" className="flex flex-col gap-2">
            {unfinished.map((file) => (
              <li
                key={file.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b py-3"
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
                {canWrite ? (
                  <Button
                    variant="outline"
                    disabled={
                      busy || ["purged", "deleting"].includes(file.state)
                    }
                    onClick={() => void archive(file)}
                  >
                    Archive<span className="sr-only"> {file.filename}</span>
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
      </LoadingRegion>
    </div>
  );
}
