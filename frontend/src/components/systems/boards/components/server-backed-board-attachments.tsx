"use client";

import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiContractError, ApiError, apiContractError } from "@/lib/api";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FilePickerButton } from "@/components/ui/file-picker-button";
import {
  InfiniteListEnd,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import {
  DEFAULT_OVERLAP,
  PANEL_PAGE_SIZE,
  isAccessLossStatus,
  type InfinitePage,
} from "@/lib/infinite-list-state";
import {
  readStamp,
  recordListDenial,
} from "../../openview/adapters/openview-queries";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useWorkspaceInteractionSuspended } from "../../shared/runtime/workspace-identity";
import { fileErrorMessage, isFilesBusy } from "../../shared/adapters/files-api";
import { FileList } from "../../shared/components/file-list";
import {
  attachBoardFile,
  detachBoardFile,
  downloadBoardAttachment,
  listBoardAttachments,
  MAX_BOARD_ATTACHMENT_BYTES,
  reserveBoardFile,
  uploadBoardFile,
  type BoardAttachmentFile,
  type BoardAttachmentTarget,
  type BoardAttachmentVersions,
} from "../adapters/board-files-api";
import { boardsKeys } from "../adapters/boards-queries";
import { apiErrorReference } from "@/lib/api-errors";
import { useErrorText } from "@/lib/use-error-text";
import { saveFile } from "@/lib/save-file";

type EventAttachmentTarget = {
  kind: "event" | "card";
  boardId: string;
  contentId: string;
};
type PostAttachmentTarget = {
  kind: "post";
  boardId: string;
  contentId: string;
  view: "published" | "draft";
};
type ReadOnlyTarget =
  EventAttachmentTarget | (PostAttachmentTarget & { view: "published" });
type EditableTarget =
  EventAttachmentTarget | (PostAttachmentTarget & { view: "draft" });

type ReadOnlyProps = {
  access: "read";
  target: ReadOnlyTarget;
  /**
   * The reading pane's form: a "Files" section, open at once, that shows
   * only when the content has files (BR12).
   */
  hideWhenEmpty?: boolean;
};
type EditableProps = {
  access: "edit";
  target: EditableTarget;
  versions: BoardAttachmentVersions;
  refreshVersions: () => Promise<BoardAttachmentVersions>;
  onBusyChange: (busy: boolean) => void;
  locked?: boolean;
  /**
   * A file picked before this draft existed (Choose file in a new post's
   * editor). It is uploaded once, as soon as the control can act; then
   * `onFirstFileTaken` runs so the owner forgets it. Absent by default.
   */
  firstFile?: File | null;
  onFirstFileTaken?: () => void;
};
type Props = ReadOnlyProps | EditableProps;

// An uploaded, ready file whose attach request failed; it can be retried.
type PendingFile = {
  id: string;
  filename: string;
};

// A stored-file state that the user can act on; its message is shown as is.
class AttachmentFileError extends Error {}

// File validation refuses the bytes (422), or the file is stored as rejected.
const REJECTED_UPLOAD =
  "This file could not be stored. Check the file and try again.";
// The bytes may have been stored even though the response was unusable.
const UNCLEAR_UPLOAD =
  "The upload result is unclear. Use Attach file to finish, or choose the file again.";

const WAITING_FOR_SERVER = "Waiting for the server…";

function ambiguousUpload(error: unknown): boolean {
  // A capacity refusal comes before the server reads the bytes.
  if (isFilesBusy(error)) return false;
  if (error instanceof ApiError) return error.status >= 500;
  return !(error instanceof AttachmentFileError);
}
// Matches the backend extension allowlist in files/validation.py.
export const ATTACHMENT_ACCEPT = ".pdf,.png,.jpg,.jpeg,.docx,.xlsx,.pptx";

/** Why a chosen file cannot be uploaded, or null; checked before any request. */
export function boardFileProblem(file: Pick<File, "name" | "size">) {
  if (file.size < 1 || file.size > MAX_BOARD_ATTACHMENT_BYTES)
    return "Choose a file larger than 0 bytes and no larger than 25 MB.";
  if (
    file.name.length > 255 ||
    file.name === "." ||
    file.name === ".." ||
    /[\\/\u0000-\u001f\u007f]/.test(file.name)
  )
    return "Choose a plain file name up to 255 characters.";
  return null;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function targetKey(target: BoardAttachmentTarget): string {
  return target.kind === "post"
    ? `post:${target.boardId}:${target.contentId}:${target.view}`
    : `${target.kind}:${target.boardId}:${target.contentId}`;
}

function uploadFailure(file: BoardAttachmentFile): Error | null {
  if (file.state === "ready") return null;
  if (file.state === "rejected")
    return new AttachmentFileError(REJECTED_UPLOAD);
  if (file.state === "purged" || file.state === "deleting")
    return new AttachmentFileError(
      "This file is no longer available to attach.",
    );
  return apiContractError(file);
}

const getAttachmentId = (file: BoardAttachmentFile) => file.id;

export function ServerBoardAttachments(props: Props) {
  const client = useQueryClient();
  const suspended = useWorkspaceInteractionSuspended();
  const paneSection = props.access === "read" && props.hideWhenEmpty === true;
  // A card's Files tab is the list itself, never a collapsed toggle.
  const [expanded, setExpanded] = useState(
    props.access === "edit" || paneSection || props.target.kind === "card",
  );
  const [deniedError, setDeniedError] = useState<ApiError | null>(null);
  // State, not a ref: a read-only pane mounts only after page 1 loads.
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const topRef = useRef<HTMLSpanElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [operation, setOperation] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<PendingFile | null>(null);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? null;
  const [notice, setNotice] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  // The active download waits for file capacity on the server.
  const [downloadWaiting, setDownloadWaiting] = useState(false);
  const operationController = useRef<AbortController | null>(null);
  const versionsRef = useRef<BoardAttachmentVersions | null>(
    props.access === "edit" ? props.versions : null,
  );
  const editable = props.access === "edit" ? props : null;
  const kind = props.target.kind;
  const boardId = props.target.boardId;
  const contentId = props.target.contentId;
  const view = props.target.kind === "post" ? props.target.view : null;
  const sourceKey = targetKey(props.target);
  const stableTarget = useMemo<BoardAttachmentTarget>(
    () =>
      kind === "post"
        ? { kind, boardId, contentId, view: view ?? "published" }
        : { kind, boardId, contentId },
    [boardId, contentId, kind, view],
  );
  const busy = operation !== null;
  const busyCallback = editable?.onBusyChange;
  const busyCallbackRef = useRef(busyCallback);
  const boardRevision = editable?.versions.boardRevision ?? null;
  const contentRevision = editable?.versions.contentRevision ?? null;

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
    busyCallbackRef.current = busyCallback;
  }, [busyCallback]);

  useEffect(() => {
    if (boardRevision === null || contentRevision === null) return;
    versionsRef.current = { boardRevision, contentRevision };
  }, [boardRevision, contentRevision]);

  useEffect(() => {
    if (props.access !== "edit") return;
    busyCallbackRef.current?.(busy);
  }, [busy, props.access]);

  useEffect(
    () => () => {
      operationController.current?.abort();
      busyCallbackRef.current?.(false);
    },
    [],
  );

  const queryKey = boardsKeys.attachments(stableTarget);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      listBoardAttachments(stableTarget, {
        limit: PANEL_PAGE_SIZE,
        offset: 0,
        signal,
      }),
    enabled: expanded && !suspended && deniedError === null,
    staleTime: 0,
  });

  const firstPage = useMemo<InfinitePage<BoardAttachmentFile> | null>(() => {
    if (!query.data) return null;
    return {
      items: query.data.items,
      hasMore: query.data.hasMore,
      nextOffset: query.data.offset + query.data.items.length,
    };
  }, [query.data]);

  const loadMorePage = useCallback(
    async ({
      offset,
      signal,
    }: {
      offset: number;
      cursor: string | null;
      signal: AbortSignal;
    }): Promise<InfinitePage<BoardAttachmentFile>> => {
      const page = await listBoardAttachments(stableTarget, {
        limit: PANEL_PAGE_SIZE,
        offset,
        signal,
      });
      return {
        items: page.items,
        hasMore: page.hasMore,
        nextOffset: page.offset + page.items.length,
      };
    },
    [stableTarget],
  );

  const handleRefresh = useCallback(async () => {
    const result = await query.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
  }, [query]);

  const handleAccessLost = useCallback(
    (denial: ApiError) => {
      setDeniedError(denial);
      recordListDenial(
        client,
        [
          denial.status === 404
            ? boardsKeys.attachments(stableTarget)
            : boardsKeys.attachmentsAll,
        ],
        denial,
      );
    },
    [client, stableTarget],
  );

  const list = useInfiniteList<BoardAttachmentFile>({
    resetKey: sourceKey,
    firstPage,
    firstPageError: query.error ?? deniedError,
    readAt: readStamp(query),
    getId: getAttachmentId,
    loadPage: loadMorePage,
    overlap: DEFAULT_OVERLAP,
    loadErrorMessage: "More attachments could not be loaded.",
    onRefresh: handleRefresh,
    onAccessLost: handleAccessLost,
    scrollElement,
    enabled: expanded && !suspended && deniedError === null,
    onFocusItem: (_id, index) =>
      root?.querySelectorAll<HTMLElement>("ul > li")[index]?.focus(),
    focusTopRef: topRef,
  });

  const notifyRef = useRef(list.notifyUpdate);
  useLayoutEffect(() => {
    notifyRef.current = list.notifyUpdate;
  });
  useEffect(() => {
    if (!expanded) return;
    const ownerEntity =
      kind === "card"
        ? "board_cards"
        : kind === "post"
          ? "board_posts"
          : "board_events";
    let subscribing = true;
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (
          event.type === "resync" ||
          (event.type === "invalidate" &&
            (event.entity === "files" ||
              (event.boardId === boardId &&
                (event.entity === "boards" || event.entity === ownerEntity))))
        ) {
          void notifyRef.current({ ownable: event.type === "invalidate" });
        }
      },
      () => {
        if (!subscribing) void notifyRef.current({ ownable: false });
      },
    );
    queueMicrotask(() => {
      subscribing = false;
    });
    return unsubscribe;
  }, [boardId, expanded, kind]);

  const activeError = deniedError ?? query.error;
  const denied =
    deniedError !== null ||
    list.accessLost !== null ||
    (activeError instanceof ApiError && isAccessLossStatus(activeError.status));
  const items = denied ? [] : list.items;
  const initialLoading = expanded && !denied && !firstPage && query.isPending;
  const initialError = expanded && (denied || (!firstPage && query.isError));

  async function refreshVersions(): Promise<BoardAttachmentVersions> {
    if (!editable) throw new ApiContractError();
    const latest = await editable.refreshVersions();
    versionsRef.current = latest;
    return latest;
  }

  async function refreshList() {
    if (!expanded) return;
    setDeniedError(null);
    await list.refresh({ own: true });
  }

  async function attachReadyFile(file: PendingFile) {
    if (!editable || editable.locked) return;
    setOperation(`Attaching ${file.filename}…`);
    setError(null);
    setNotice(null);
    const endOwn = list.beginOwnChange();
    try {
      const versions = versionsRef.current ?? editable.versions;
      await attachBoardFile(stableTarget, file.id, versions);
      setPendingFile(null);
      try {
        await refreshVersions();
        setNotice(`${file.filename} attached.`);
      } catch {
        setError(
          "The file was attached, but the editor could not refresh its versions. Reload the editor before saving more changes.",
        );
      }
      await refreshList();
    } catch (attachError) {
      if (isAbort(attachError)) return;
      if (attachError instanceof ApiError && attachError.status === 409) {
        try {
          await refreshVersions();
        } catch {
          setPendingFile(file);
          setError(
            "The content changed. Reload it before attaching this file.",
            attachError,
          );
          return;
        }
      }
      setPendingFile(file);
      setError(fileErrorMessage(attachError, "attach the file"), attachError);
    } finally {
      endOwn();
      setOperation(null);
    }
  }

  async function uploadSelectedFile(file: File) {
    if (!editable || editable.locked || busy) return;
    const problem = boardFileProblem(file);
    if (problem) {
      setError(problem);
      return;
    }
    const controller = new AbortController();
    operationController.current = controller;
    setError(null);
    setNotice(null);
    setOperation(`Uploading ${file.name}…`);
    let reserved: PendingFile | null = null;
    try {
      reserved = await reserveBoardFile(boardId, {
        filename: file.name,
        expectedSize: file.size,
      });
      const uploaded = await uploadBoardFile(
        boardId,
        reserved.id,
        file,
        controller.signal,
        (waiting) => {
          if (operationController.current === controller)
            setOperation(
              waiting ? WAITING_FOR_SERVER : `Uploading ${file.name}…`,
            );
        },
      );
      const failure = uploadFailure(uploaded);
      if (failure) throw failure;
      await attachReadyFile({ id: uploaded.id, filename: uploaded.filename });
    } catch (uploadError) {
      if (isAbort(uploadError)) return;
      if (reserved && ambiguousUpload(uploadError)) {
        // Keep the reservation so the user can finish; attach refuses a file that
        // never became ready.
        setPendingFile({ id: reserved.id, filename: reserved.filename });
        setError(UNCLEAR_UPLOAD, uploadError);
        return;
      }
      setError(
        uploadError instanceof AttachmentFileError
          ? uploadError.message
          : uploadError instanceof ApiError && uploadError.status === 422
            ? REJECTED_UPLOAD
            : fileErrorMessage(uploadError, "upload the file"),
        uploadError,
      );
    } finally {
      operationController.current = null;
      setOperation(null);
    }
  }

  // The latest upload step, for the one-time start of a first file.
  const uploadRef = useRef(uploadSelectedFile);
  useEffect(() => {
    uploadRef.current = uploadSelectedFile;
  });
  const firstFile = editable?.firstFile ?? null;
  const firstFileTaken = editable?.onFirstFileTaken;
  const firstLocked = editable?.locked === true;
  useEffect(() => {
    if (!firstFile || firstLocked || busy) return;
    // A timer, not a direct call: a development double mount clears the
    // first one, so the file uploads once in every build.
    const timer = setTimeout(() => {
      firstFileTaken?.();
      void uploadRef.current(firstFile);
    }, 0);
    return () => clearTimeout(timer);
  }, [firstFile, firstFileTaken, firstLocked, busy]);

  async function removeAttachment(file: BoardAttachmentFile) {
    if (!editable || editable.locked || busy) return;
    const controller = new AbortController();
    operationController.current = controller;
    setError(null);
    setNotice(null);
    setOperation(`Removing ${file.filename}…`);
    const endOwn = list.beginOwnChange();
    const startedKey = sourceKey;
    try {
      const versions = versionsRef.current ?? editable.versions;
      await detachBoardFile(stableTarget, file.id, versions);
      list.removeItem(file.id, startedKey);
      try {
        await refreshVersions();
        setNotice(`${file.filename} removed.`);
      } catch {
        setError(
          "The file was removed, but the editor could not refresh its versions. Reload the editor before saving more changes.",
        );
      }
    } catch (detachError) {
      if (isAbort(detachError)) return;
      if (detachError instanceof ApiError && detachError.status === 409) {
        try {
          await refreshVersions();
        } catch {
          setError(
            "The content changed. Reload it before changing attachments.",
            detachError,
          );
          return;
        }
      }
      setError(fileErrorMessage(detachError, "remove the file"), detachError);
      await refreshList();
    } finally {
      endOwn();
      operationController.current = null;
      setOperation(null);
    }
  }

  async function download(file: BoardAttachmentFile) {
    if (downloadingId !== null) return;
    setDownloadingId(file.id);
    setError(null);
    try {
      const blob = await downloadBoardAttachment(
        stableTarget,
        file.id,
        file.actualSize ?? file.expectedSize,
        undefined,
        setDownloadWaiting,
      );
      saveFile(blob, file.filename);
    } catch (downloadError) {
      setError(
        fileErrorMessage(downloadError, "download the file"),
        downloadError,
      );
    } finally {
      setDownloadingId(null);
    }
  }

  const title =
    props.target.kind === "event"
      ? "Event attachments"
      : props.target.kind === "card"
        ? "Card files"
        : "Post attachments";
  // Edit mode shows feedback next to the upload control; read mode at the top.
  // The status region stays mounted so screen readers announce text changes.
  const feedback = (
    <>
      {error ? (
        <Alert
          role="alert"
          variant="destructive"
          reference={errorFailure?.reference}
        >
          {error}
        </Alert>
      ) : null}
      <p role="status" className="text-muted-foreground text-sm">
        {operation ?? (downloadWaiting ? WAITING_FOR_SERVER : notice) ?? ""}
      </p>
    </>
  );

  if (
    paneSection &&
    (!expanded ||
      initialLoading ||
      (!denied && !initialError && firstPage !== null && items.length === 0))
  )
    return null;
  return (
    <section
      ref={setRoot}
      aria-label={paneSection ? "Files" : title}
      className={paneSection ? "min-w-0" : "mt-3 min-w-0"}
    >
      <span ref={topRef} tabIndex={-1} className="sr-only outline-none">
        {paneSection ? "Files" : title}
      </span>
      {paneSection ? (
        <h3 data-slot="section-title" className="text-sm font-medium">
          Files
        </h3>
      ) : props.target.kind === "card" ? null : props.access === "read" ? (
        <Button
          type="button"
          variant="ghost"
          className="px-2"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Hide attachments" : "Attachments"}
        </Button>
      ) : (
        <h4 className="text-sm font-semibold">Attachments</h4>
      )}
      {expanded ? (
        <div className="mt-2 flex min-w-0 flex-col gap-3">
          {editable ? null : feedback}
          {initialLoading ? (
            <p role="status" className="text-muted-foreground text-sm">
              Loading attachments…
            </p>
          ) : null}
          {initialError ? (
            <ReadError
              message="Attachments are unavailable for this content."
              reference={apiErrorReference(list.accessLost ?? activeError)}
              onRetry={() => {
                setDeniedError(null);
                void query.refetch({ cancelRefetch: false });
              }}
            />
          ) : null}
          {!denied && !initialError && list.hasUpdates ? (
            <InfiniteListUpdates onRefresh={() => void list.refresh()} />
          ) : null}
          {!denied &&
          !initialError &&
          firstPage !== null &&
          items.length === 0 ? (
            <p className="text-muted-foreground text-sm">No attachments yet.</p>
          ) : null}
          {items.length > 0 ? (
            <>
              <FileList
                items={items}
                adapter={{ download: (file) => void download(file) }}
                downloadingId={downloadingId}
                secondaryAction={
                  editable
                    ? {
                        label: "Remove",
                        disabled: busy || editable.locked === true,
                        run: (file) => void removeAttachment(file),
                      }
                    : undefined
                }
              />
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
                className="px-0"
              />
            </>
          ) : null}
          {editable ? (
            <div className="border-border flex min-w-0 flex-col gap-2 border-t pt-3">
              <label
                htmlFor={`board-file-${sourceKey}`}
                className="text-sm font-medium"
              >
                Add an attachment
              </label>
              <FilePickerButton
                id={`board-file-${sourceKey}`}
                accept={ATTACHMENT_ACCEPT}
                aria-describedby={`board-file-${sourceKey}-help`}
                disabled={busy || editable.locked === true}
                onFiles={(chosen, event) => {
                  const file = chosen[0];
                  event.currentTarget.value = "";
                  if (file) void uploadSelectedFile(file);
                }}
              >
                Choose file
              </FilePickerButton>
              <p
                id={`board-file-${sourceKey}-help`}
                className="text-muted-foreground text-sm"
              >
                Files up to 25 MB. PDF, PNG, JPEG, DOCX, XLSX or PPTX.
              </p>
              {feedback}
              {pendingFile ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="text-sm break-words">
                    {pendingFile.filename} is uploaded but not attached yet.
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || editable.locked === true}
                    onClick={() => void attachReadyFile(pendingFile)}
                  >
                    Attach file
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function HydratedBoardAttachments(props: Props) {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated ? createElement(ServerBoardAttachments, props) : null;
}
