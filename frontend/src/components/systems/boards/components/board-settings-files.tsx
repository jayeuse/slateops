"use client";

import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import type { WorkspaceRegion } from "@/lib/date-time";
import { ReadError } from "@/components/ui/read-error";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { AlertDialogFooter } from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  InfiniteListEnd,
  InfiniteListFooter,
  InfiniteListUpdates,
} from "@/components/ui/infinite-list";
import { useInfiniteList } from "@/components/ui/use-infinite-list";
import { LifecyclePurgeReview } from "@/components/systems/shared/lifecycle-purge-review";
import type { BoardPurgePreview } from "../adapters/board-management-api";
import type { BoardUnlinkedFile } from "../adapters/board-files-api";
import { ErrorReference } from "@/components/ui/error-reference";

export type BoardFileStatus = "exclude" | "only";

export type BoardFilesList = ReturnType<
  typeof useInfiniteList<BoardUnlinkedFile>
>;

/**
 * Unattached files of a board, in Details › Advanced (BR27): archive an
 * active file, permanently delete an archived one. Administrators only.
 */
export function BoardUnattachedFiles({
  archived,
  status,
  onStatusChange,
  loading,
  error,
  errorReference,
  onRetry,
  list,
  stale,
  pending,
  locked,
  purgeEnabled,
  onArchive,
  onPurge,
  onScrollElement,
  headingRef,
}: {
  archived: boolean;
  status: BoardFileStatus;
  onStatusChange: (status: BoardFileStatus) => void;
  loading: boolean;
  error: string | null;
  /** The failed request's ID, shown under the error (D1.4). */
  errorReference?: string;
  onRetry: () => void;
  list: BoardFilesList;
  /** The shown rows are from an older read; their actions wait. */
  stale: boolean;
  /** An action runs. */
  pending: boolean;
  /** An action runs, or the details have a draft or a conflict. */
  locked: boolean;
  purgeEnabled: boolean;
  onArchive: (file: BoardUnlinkedFile) => void;
  onPurge: (file: BoardUnlinkedFile) => void;
  onScrollElement: (element: HTMLElement | null) => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const id = useId();
  const rootRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    onScrollElement(
      rootRef.current?.closest<HTMLElement>('[role="tabpanel"]') ?? null,
    );
    return () => onScrollElement(null);
  }, [onScrollElement]);
  const rows = list.items;
  return (
    <section
      ref={rootRef}
      aria-label="Unattached board files"
      className="flex flex-col gap-3"
    >
      <h3
        ref={headingRef}
        tabIndex={-1}
        data-slot="section-title"
        className="text-sm font-medium outline-none"
      >
        Unattached files
      </h3>
      {archived ? (
        <p className="text-muted-foreground text-sm">
          Restore this board to manage its unattached files.
        </p>
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            Files on no post or event. Linked files stay with their content.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor={`${id}-status`}
              className="text-muted-foreground text-sm"
            >
              File status
            </label>
            <NativeSelect
              id={`${id}-status`}
              value={status}
              disabled={pending}
              onChange={(event) =>
                onStatusChange(
                  event.target.value === "only" ? "only" : "exclude",
                )
              }
            >
              <NativeSelectOption value="exclude">Active</NativeSelectOption>
              <NativeSelectOption value="only">Archived</NativeSelectOption>
            </NativeSelect>
          </div>
          {loading ? (
            <p role="status" className="text-muted-foreground text-sm">
              Loading unattached files…
            </p>
          ) : null}
          {error ? (
            <ReadError
              message={error}
              reference={errorReference}
              onRetry={onRetry}
            />
          ) : null}
          {list.hasUpdates ? (
            <InfiniteListUpdates onRefresh={() => void list.refresh()} />
          ) : null}
          {rows.length === 0 && !loading && !error ? (
            <p className="text-muted-foreground text-sm">
              No unattached files.
            </p>
          ) : null}
          {rows.length > 0 ? (
            <>
              <ul className="divide-border flex flex-col divide-y rounded-lg border">
                {rows.map((file) => (
                  <li
                    key={file.id}
                    data-unattached-file={file.id}
                    tabIndex={-1}
                    className="focus-visible:ring-ring flex min-h-10 min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-1 outline-none focus-visible:ring-2 focus-visible:ring-inset"
                  >
                    <span className="min-w-0 text-sm break-words">
                      {file.filename}
                    </span>
                    {file.state === "purged" ? (
                      <span className="text-muted-foreground text-sm">
                        Deleted forever
                      </span>
                    ) : file.state === "deleting" ||
                      file.state === "uploading" ? (
                      <span className="text-muted-foreground text-sm">
                        This file is still changing. Try again later.
                      </span>
                    ) : !file.isDeleted ? (
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Archive ${file.filename}`}
                        disabled={locked || loading || stale}
                        onClick={() => onArchive(file)}
                      >
                        Archive file
                      </Button>
                    ) : purgeEnabled ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="text-danger-text"
                        aria-label={`Delete ${file.filename} forever`}
                        disabled={locked || loading || stale}
                        onClick={() => onPurge(file)}
                      >
                        Delete forever
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <InfiniteListEnd
                hasMore={list.hasMore}
                loadingMore={list.loadingMore}
                error={list.error}
                loadedPages={list.loadedPages}
                itemCount={rows.length}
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
              <InfiniteListFooter
                total={list.total}
                totalIsCapped={list.totalIsCapped}
                one="file"
                many="files"
                showBackToTop={list.showBackToTop}
                onBackToTop={list.backToTop}
                className="sticky bottom-0 z-10 px-0"
              />
            </>
          ) : null}
        </>
      )}
    </section>
  );
}

/**
 * The review before an archived file is deleted forever: its impact, the
 * typed file name and the administrator password.
 */
export function BoardFilePurgeDialog({
  open,
  pending,
  loading,
  error,
  errorReference,
  preview,
  region,
  confirmationName,
  password,
  confirmBlocked,
  canReviewAgain,
  onConfirmationName,
  onPassword,
  onConfirm,
  onReviewAgain,
  onCancel,
}: {
  open: boolean;
  pending: boolean;
  loading: boolean;
  error: string | null;
  /** The failed request's ID, shown under the error (D1.4). */
  errorReference?: string;
  preview: BoardPurgePreview | null;
  region: WorkspaceRegion | undefined;
  confirmationName: string;
  password: string;
  /** Why Delete file forever waits, or null when it can run (TASK-0061). */
  confirmBlocked: string | null;
  canReviewAgain: boolean;
  onConfirmationName: (value: string) => void;
  onPassword: (value: string) => void;
  onConfirm: () => void;
  onReviewAgain: () => void;
  onCancel: () => void;
}) {
  const formId = useId();
  return (
    <Dialog
      open={open}
      dismissible={!pending}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel();
      }}
    >
      <DialogContent className="slim-ui max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="pr-10">Delete file forever?</DialogTitle>
          <DialogDescription>
            This removes the archived file forever. Review its impact before
            confirming.
          </DialogDescription>
        </DialogHeader>
        {loading ? <p role="status">Preparing review…</p> : null}
        {error ? (
          <div>
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
            <ErrorReference id={errorReference} />
          </div>
        ) : null}
        {preview ? (
          <>
            <LifecyclePurgeReview preview={preview} region={region} />
            {preview.impact.blockers.length === 0 ? (
              <form
                id={formId}
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  onConfirm();
                }}
              >
                <p className="text-sm break-words">
                  File name: <code>{preview.confirmation_name}</code>
                </p>
                <label className="flex flex-col gap-2 text-sm">
                  Type the file name
                  <Input
                    autoComplete="off"
                    value={confirmationName}
                    disabled={pending}
                    onChange={(event) => onConfirmationName(event.target.value)}
                  />
                </label>
                <label className="flex flex-col gap-2 text-sm">
                  Administrator password
                  <Input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    disabled={pending}
                    onChange={(event) => onPassword(event.target.value)}
                  />
                </label>
              </form>
            ) : null}
          </>
        ) : null}
        <AlertDialogFooter>
          <Button variant="ghost" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          {!preview && canReviewAgain ? (
            <Button
              variant="outline"
              disabled={pending}
              onClick={onReviewAgain}
            >
              Review again
            </Button>
          ) : null}
          {preview && preview.impact.blockers.length === 0 ? (
            <DisabledReason stable reason={pending ? null : confirmBlocked}>
              <Button
                variant="destructive"
                type="submit"
                form={formId}
                disabled={confirmBlocked !== null}
                pending={pending}
                pendingLabel="Deleting…"
              >
                Delete file forever
              </Button>
            </DisabledReason>
          ) : null}
        </AlertDialogFooter>
        <DialogCloseButton label="Close dialog" disabled={pending} />
      </DialogContent>
    </Dialog>
  );
}
