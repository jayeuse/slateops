"use client";

import { SANDBOX_SHORTCUTS } from "@/lib/shortcuts";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  subscribeWorkspaceLifecycleSettings,
  workspaceLifecycleQueryOptions,
} from "../manage/adapters/workspace-api";
import { ApiContractError, ApiError } from "@/lib/api";
import { apiErrorMessage, apiErrorReference } from "@/lib/api-errors";
import { reportDone, reportError, reportUndoable } from "@/lib/feedback";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaceNavigationGuard } from "@/components/workspace-navigation-guard";
import {
  accessNavigationFor,
  getWorkspaceNavigation,
} from "@/components/workspace-navigation";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import type { SandboxCanvasLayout } from "@/lib/sandbox/model";
import {
  counts,
  initialDesign,
  type Design,
  type DesignUpdate,
} from "./domain/model";
import { redoSandboxCommand, undoSandboxCommand } from "./state/controller";
import {
  validateSandboxDesign,
  type SandboxValidationIssue,
} from "./domain/validation";
import {
  SANDBOX_DOCUMENT_SCHEMA_VERSION,
  type SandboxDocument,
} from "./domain/document";
import type { SandboxOrganizationTemplate } from "./domain/templates";
import { sandboxIssueDestination } from "./domain/issue-destination";
import {
  SANDBOX_WORKBENCH_DEFAULT_WIDTH,
  clearSandboxViewPreferences,
} from "./helpers/view-preferences";
import { sandboxWorkInProgress } from "./helpers/work-in-progress";
import { Designer } from "./components/designer";
import {
  type SandboxCommandFailure,
  type SandboxCommandResult,
} from "./state/commands";
import {
  createSandboxVersion,
  pruneSandboxVersions,
  deleteSandboxVersion,
  getSandboxVersion,
  importSandboxBundle,
  loadSandboxDocument,
  replaceSandboxDocument,
  restoreSandboxVersion,
  updateSandboxVersion,
  createSandboxPublicationPreview,
  publishSandbox,
  type SandboxVersion,
} from "./state/api";
import {
  openSandboxDocumentSession,
  proposedSandboxDocument,
  reapplySandboxDocument,
  syncSandboxDocumentMetadata,
  updateSandboxDocumentSession,
  type SandboxDocumentSession,
} from "./state/document-session";
import {
  addedElementIds,
  refusalClosesReview,
  classifyDesignChange,
  confirmQueuedSave,
  designAddHoldReason,
  idleSaveQueue,
  reduceSaveQueue,
  refusedDesignUpdate,
  saveQueueActive,
  saveQueueConflictDocument,
  saveQueueHasQueued,
  saveQueueNeedsSend,
  saveQueueRequest,
  savingElementIds,
  type SandboxSaveQueue,
  type SandboxSaveQueueEvent,
} from "./state/save-queue";
import { VersionsWorkspace } from "./components/versions-workspace";
import { DISCARD_CHECKPOINT } from "./domain/version-history";
import { DisabledReason } from "@/components/ui/disabled-reason";
import { ReviewPublishDialog } from "./components/review-publish-dialog";
import { withSetupItem } from "./domain/department-setup";
import { SandboxHeaderActions } from "./components/sandbox-header-actions";
import {
  SandboxHistoryButtons,
  SandboxPageHeader,
} from "./components/sandbox-page-header";
import {
  SandboxLifecycleDialog,
  lifecycleDoneNotice,
} from "./components/lifecycle-dialog";
import {
  sandboxBindingsOptions,
  sandboxKeys,
  sandboxVersionPageOptions,
} from "./state/sandbox-queries";
import { addStarterAutomations } from "./state/starter-automations";
import { useSandboxHistoryAccess } from "./state/sandbox-history-access";
import type { VersionCapacityActions } from "./components/version-capacity-banner";
import {
  confirmSandboxLifecycle,
  getSandboxBindings,
  type SandboxLifecycleBinding,
  type SandboxLifecycleOperation,
  type SandboxLifecycleRequest,
} from "./state/lifecycle-api";
import type { LifecyclePurgeInput } from "@/lib/lifecycle";
import { useErrorText } from "@/lib/use-error-text";

const SANDBOX_SECTIONS = {
  build: "Build",
  history: "History",
} as const;
const LEGACY_SECTION_ALIASES: Readonly<Record<string, SandboxSection>> = {
  designer: "Build",
  trigger: "Build",
  triggers: "Build",
  simulation: "Build",
  preview: "Build",
  test: "Build",
  versions: "History",
};
type SandboxSection = (typeof SANDBOX_SECTIONS)[keyof typeof SANDBOX_SECTIONS];
type Conflict = {
  proposedDocument: SandboxDocument;
  reason: "conflict" | "save-failed";
};
/**
 * The page's latest actions, for a request that waited for the save queue
 * to empty and must then run with the state of that moment.
 */
type LatestSandboxActions = {
  navigate: (
    target: string,
    replace?: boolean,
    bypassPending?: boolean,
    adjust?: (params: URLSearchParams) => void,
  ) => void;
  change: (update: DesignUpdate) => Promise<SandboxCommandResult<Design>>;
  requestLifecycle: (
    binding: SandboxLifecycleBinding,
    operation: SandboxLifecycleOperation,
  ) => Promise<SandboxCommandResult<Design>>;
  reloadLiveState: () => Promise<void>;
};
const SANDBOX_ACTION_HOLD = "Wait for the current Sandbox action to finish.";

export function sectionFromSearch(
  requestedSection: string | null,
): SandboxSection {
  if (requestedSection === null) return "Build";
  const normalized = requestedSection.toLowerCase();
  return Object.hasOwn(SANDBOX_SECTIONS, normalized)
    ? SANDBOX_SECTIONS[normalized as keyof typeof SANDBOX_SECTIONS]
    : (LEGACY_SECTION_ALIASES[normalized] ?? "Build");
}

function sectionHref(
  section: SandboxSection,
  current: URLSearchParams,
): string {
  const slug = Object.entries(SANDBOX_SECTIONS).find(
    ([, label]) => label === section,
  )?.[0];
  const params = new URLSearchParams(current);
  params.set("section", slug ?? "build");
  return `/sandbox?${params.toString()}`;
}

/** Makes `params` hold exactly `next`. */
function replaceParams(params: URLSearchParams, next: URLSearchParams) {
  for (const key of [...params.keys()]) params.delete(key);
  next.forEach((value, key) => params.append(key, value));
}

function commandFailure(error: unknown): SandboxCommandFailure {
  return {
    ok: false,
    error: apiErrorMessage(
      error,
      "This Sandbox change could not be saved. Try again.",
    ),
    reference: apiErrorReference(error),
  };
}

function sandboxStillLoading(): SandboxCommandFailure {
  return { ok: false, error: "Sandbox is still loading." };
}

/** `short` is the phone chip's word (S27); `label` stays its full text. */
type PublishStatus = { label: string; short: string; publishable: boolean };

// The header status names the draft's real state, and Review & Publish is
// available only when publishing would change something.
function publishStatus(
  session: SandboxDocumentSession | null,
  design: Design,
  conflict: boolean,
): PublishStatus {
  if (conflict)
    return { label: "Unsaved changes", short: "Unsaved", publishable: false };
  const published = session?.publishedHash !== undefined;
  if (
    !published &&
    design.departments.length === 0 &&
    design.modules.length === 0
  )
    return {
      label: "Nothing to publish yet",
      short: "Nothing to publish",
      publishable: false,
    };
  if (
    session?.hasUnpublishedChanges === true ||
    (published && session.contentHash !== session.publishedHash)
  )
    return {
      label: "Unpublished changes",
      short: "Unpublished",
      publishable: true,
    };
  if (published)
    return { label: "Published", short: "Published", publishable: false };
  return {
    label: "Not published yet",
    short: "Not published",
    publishable: true,
  };
}

function emptyDocument(): SandboxDocument {
  return {
    kind: "slateops-sandbox",
    schemaVersion: SANDBOX_DOCUMENT_SCHEMA_VERSION,
    design: { departments: [], modules: [], relationships: [], layout: {} },
  };
}

// On desktop the page fills the viewport and never scrolls; its panels do.
// Phones and tablets scroll the page. LoadingRegion wraps its content in one
// unstyled element, so the column carries through `*:`.
const sandboxRegionClass =
  "flex flex-col *:flex *:flex-col *:gap-5 xl:min-h-0 xl:flex-1 xl:*:min-h-0 xl:*:flex-1";
// On desktop, one scroll panel for a section whose own layout does not fill
// the height. `relative` keeps screen-reader text inside it.
const sandboxPanelClass =
  "slim-ui relative xl:min-h-0 xl:flex-1 xl:overflow-y-auto";

/**
 * The Build canvas and its properties panel (phones and tablets: the pane
 * tabs over the canvas), or one panel for the other sections, then the
 * footer line.
 */
function SandboxSkeleton({ build }: { build: boolean }) {
  return (
    <>
      {build ? (
        <div className="flex flex-col gap-3 xl:min-h-0 xl:flex-1">
          <Skeleton className="h-13 w-full xl:hidden" />
          <div className="sandbox-ui border-card-edge bg-card shadow-card rounded-container flex overflow-hidden border xl:min-h-0 xl:flex-1">
            <div className="border-border flex min-w-0 flex-1 flex-col xl:border-r">
              <div className="flex items-center gap-2 border-b px-4 py-1">
                <Skeleton className="hidden h-4 w-24 sm:block" />
                <div className="flex flex-1 items-center gap-1 py-1">
                  <Skeleton className="size-11" />
                  <Skeleton className="h-4 w-12" />
                  <Skeleton className="size-11" />
                  <Skeleton className="h-11 w-16" />
                  <Skeleton className="h-11 w-16" />
                </div>
              </div>
              <div className="flex h-[420px] flex-wrap content-start gap-6 overflow-hidden p-6 xl:h-auto xl:min-h-0 xl:flex-1">
                <Skeleton className="rounded-container h-36 w-56" />
                <Skeleton className="rounded-container h-36 w-56" />
                <Skeleton className="rounded-container h-36 w-56" />
              </div>
            </div>
            <div className="bg-border hidden w-px shrink-0 xl:block" />
            <div
              className="hidden shrink-0 flex-col gap-4 p-4 xl:flex"
              style={{ width: SANDBOX_WORKBENCH_DEFAULT_WIDTH }}
            >
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-10 w-full" />
            </div>
          </div>
        </div>
      ) : (
        <div className="border-card-edge bg-card shadow-card rounded-container flex flex-col gap-4 overflow-hidden border p-4 xl:min-h-0 xl:flex-1">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-3/4" />
        </div>
      )}
      <div className="border-border flex justify-between gap-2 border-t pt-3">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-4 w-12" />
      </div>
    </>
  );
}

/**
 * What an account that is not an administrator sees on a Sandbox link: one
 * calm line and a way to its first workspace. Retry would only send the same
 * refused requests again.
 */
function SandboxUnavailable() {
  const identity = useQuery(authMeOptions());
  const home = getWorkspaceNavigation(
    "/sandbox",
    new URLSearchParams(),
    accessNavigationFor(identity.data),
  ).find((group) => group.id !== "sandbox");
  return (
    <section data-sandbox-page className="flex flex-col gap-5">
      <h1
        data-slot="page-title"
        className="text-xl font-semibold tracking-tight sm:text-2xl"
      >
        Sandbox
      </h1>
      <Alert className="flex flex-wrap items-center justify-between gap-3">
        <p>Sandbox is not available to your account.</p>
        {home ? (
          <Link
            href={home.href as Route}
            className="text-action-text inline-flex min-h-11 items-center font-medium underline underline-offset-4"
          >
            Go to {home.label}
          </Link>
        ) : null}
      </Alert>
    </section>
  );
}

/**
 * An account the identity already shows is not an administrator sees the
 * notice and sends no Sandbox request to be refused (S25). An administrator,
 * or an identity still loading or failed, opens the workspace (its reads
 * wait for a loading identity), where a real 403 still shows the notice.
 */
export default function SandboxPage() {
  const viewer = useQuery(authMeOptions());
  if (viewer.isSuccess && accessNavigationFor(viewer.data) !== "all")
    return <SandboxUnavailable />;
  return <SandboxWorkspace />;
}

function SandboxWorkspace() {
  const search = useSearchParams();
  const router = useRouter();
  const [session, setSession] = useState<SandboxDocumentSession | null>(null);
  // The session as of now, for callbacks that read it after an await. Every
  // session change goes through commitSession, so it never lags the state.
  const sessionRef = useRef<SandboxDocumentSession | null>(null);
  const commitSession = useCallback((next: SandboxDocumentSession) => {
    sessionRef.current = next;
    setSession(next);
  }, []);
  const queryClient = useQueryClient();
  const workspace = useQuery(workspaceLifecycleQueryOptions());
  const purgeEnabled = workspace.isSuccess && workspace.data.purge_enabled;
  useEffect(
    () => subscribeWorkspaceLifecycleSettings(queryClient),
    [queryClient],
  );
  const bindingsQuery = useQuery(
    sandboxBindingsOptions(session?.revision ?? 0),
  );
  const [lifecycleRequest, setLifecycleRequest] =
    useState<SandboxLifecycleRequest | null>(null);
  const [lifecycleRecovery, setLifecycleRecovery] = useState(false);
  const [designerDraftDirty, setDesignerDraftDirty] = useState(false);
  const lifecycleLock = useRef(false);
  const commandPending = useRef(false);
  useEffect(() => {
    if (
      !purgeEnabled &&
      lifecycleRequest?.operation === "purge" &&
      !commandPending.current
    ) {
      setLifecycleRequest(null);
      lifecycleLock.current = false;
      setLifecycleRecovery(false);
    }
  }, [purgeEnabled, lifecycleRequest]);
  const [versionsRefreshKey, setVersionsRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadErrorFailure, setLoadError] = useErrorText();
  const loadError = loadErrorFailure?.message ?? "";
  // Every Sandbox API refuses anyone but an administrator (403).
  const [loadDenied, setLoadDenied] = useState(false);
  const [pending, setPending] = useState(false);
  // Reapply my draft's own request, so only it reads "Reapplying…" while the
  // shared pending flag also holds the other conflict action (TASK-0061).
  const [reapplying, setReapplying] = useState(false);
  const [versionRecovery, setVersionRecovery] = useState(false);
  const historyAccess = useSandboxHistoryAccess();
  const capacityRead = useQuery({
    ...sandboxVersionPageOptions(
      { limit: 25, offset: 0, search: undefined, kind: undefined },
      versionsRefreshKey,
    ),
    enabled: session !== null && !historyAccess.denied,
  });
  const [feedbackErrorFailure, setFeedbackError] = useErrorText();
  const feedbackError = feedbackErrorFailure?.message ?? "";
  // Bumped by each successful Publish; the look's title signature plays once.
  const [publishCount, setPublishCount] = useState(0);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const conflictRef = useRef<Conflict | null>(null);
  const holdConflict = useCallback((next: Conflict | null) => {
    conflictRef.current = next;
    setConflict(next);
  }, []);
  // The Build save queue (N1): one design save in flight, and the adds,
  // Undo, and Redo accepted behind it. A non-empty queue holds every action
  // that reads the saved draft; those wait for it to empty.
  const saveQueueRef = useRef<SandboxSaveQueue>(idleSaveQueue);
  const [saveQueue, setSaveQueue] = useState<SandboxSaveQueue>(idleSaveQueue);
  const savesPending = saveQueueActive(saveQueue);
  const updateSaveQueue = useCallback((event: SandboxSaveQueueEvent) => {
    saveQueueRef.current = reduceSaveQueue(saveQueueRef.current, event);
    setSaveQueue(saveQueueRef.current);
  }, []);
  const saveWaiters = useRef<Array<(drained: boolean) => void>>([]);
  /** Resolves once the queue is empty; false when it ended in a conflict. */
  const waitForSaves = useCallback((): Promise<boolean> => {
    if (!saveQueueActive(saveQueueRef.current)) return Promise.resolve(true);
    return new Promise((resolve) => {
      saveWaiters.current.push(resolve);
    });
  }, []);
  const latest = useRef<LatestSandboxActions | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [checkpointOpen, setCheckpointOpen] = useState(false);
  const [publicationPending, setPublicationPending] = useState(false);
  const [sandboxGeneration, setSandboxGeneration] = useState(0);
  const commandBusy =
    pending ||
    lifecycleRequest !== null ||
    lifecycleRecovery ||
    versionRecovery;
  const bindingMismatch = Boolean(
    session &&
    bindingsQuery.data &&
    bindingsQuery.data.document_revision !== session.revision,
  );
  const bindingsReady = Boolean(
    session &&
    bindingsQuery.data &&
    !bindingsQuery.error &&
    !bindingsQuery.isFetching &&
    !bindingMismatch &&
    !lifecycleRecovery,
  );
  const skipNextLayoutInitialization = useRef(false);
  const section = sectionFromSearch(search.get("section"));
  const design = session?.history.present ?? initialDesign;
  const issues = Array.from(
    new Map(
      [...validateSandboxDesign(design), ...(session?.issues ?? [])].map(
        (issue) => [
          `${issue.code}:${issue.targetId ?? ""}:${issue.message}`,
          issue,
        ],
      ),
    ).values(),
  );
  const requestedFocusTarget = search.get("inspect");
  const linkedSelection =
    requestedFocusTarget ?? search.get("module") ?? search.get("department");
  // With no link, Build opens on the whole design with nothing selected, so
  // Properties shows the summary (F8).
  const requestedSelection = linkedSelection ?? "";
  const status = publishStatus(session, design, Boolean(conflict));

  const refreshVersions = useCallback(async () => {
    setVersionsRefreshKey((value) => value + 1);
  }, []);
  const syncVersionMetadata = useCallback(async () => {
    // Queued adds are not in the stored draft yet; the sync waits for them.
    await waitForSaves();
    const response = await loadSandboxDocument();
    const current = sessionRef.current;
    commitSession(
      current
        ? syncSandboxDocumentMetadata(current, response)
        : openSandboxDocumentSession(response),
    );
    await refreshVersions();
  }, [commitSession, refreshVersions, waitForSaves]);
  const refreshCapacity = useCallback(async () => {
    await waitForSaves();
    const nextKey = versionsRefreshKey + 1;
    const [response] = await Promise.all([
      loadSandboxDocument(),
      queryClient.fetchQuery({
        ...sandboxVersionPageOptions(
          { limit: 25, offset: 0, search: undefined, kind: undefined },
          nextKey,
        ),
        staleTime: 0,
      }),
      queryClient.refetchQueries(
        { queryKey: ["sandbox", "versions"], type: "active" },
        { throwOnError: true },
      ),
    ]);
    const current = sessionRef.current;
    commitSession(
      current
        ? syncSandboxDocumentMetadata(current, response)
        : openSandboxDocumentSession(response),
    );
    setVersionsRefreshKey(nextKey);
  }, [commitSession, queryClient, versionsRefreshKey, waitForSaves]);
  const retryCapacity = useCallback(async () => {
    if (
      commandPending.current ||
      lifecycleLock.current ||
      saveQueueActive(saveQueueRef.current) ||
      publicationPending
    )
      return;
    commandPending.current = true;
    setPending(true);
    try {
      await refreshCapacity();
      setVersionRecovery(false);
      setFeedbackError("");
    } catch (error) {
      setVersionRecovery(true);
      setFeedbackError(commandFailure(error).error, error);
    } finally {
      commandPending.current = false;
      setPending(false);
    }
  }, [refreshCapacity, publicationPending]);
  const pruneVersions = useCallback(async (): Promise<
    SandboxCommandResult<number>
  > => {
    if (!session) return sandboxStillLoading();
    if (
      commandPending.current ||
      lifecycleLock.current ||
      saveQueueActive(saveQueueRef.current) ||
      commandBusy ||
      designerDraftDirty ||
      publicationPending ||
      conflict ||
      historyAccess.denied ||
      !capacityRead.isSuccess ||
      capacityRead.isFetching ||
      capacityRead.error ||
      capacityRead.data.mutableCount < 45
    )
      return {
        ok: false,
        error:
          "Load current version capacity and finish the current Sandbox action before deleting checkpoints.",
      };
    commandPending.current = true;
    setPending(true);
    try {
      const result = await pruneSandboxVersions({
        expectedRevision: session.revision,
      });
      await refreshCapacity();
      setVersionRecovery(false);
      reportDone(
        `${result.deletedCount} old version${result.deletedCount === 1 ? "" : "s"} deleted`,
      );
      return { ok: true, value: result.deletedCount };
    } catch (error) {
      // A response or readback failure can follow a committed mutation. Hold
      // writes until explicit Retry reloads both revision and capacity.
      setVersionRecovery(true);
      return commandFailure(error);
    } finally {
      commandPending.current = false;
      setPending(false);
    }
  }, [
    session,
    commandBusy,
    designerDraftDirty,
    publicationPending,
    conflict,
    historyAccess.denied,
    capacityRead.isSuccess,
    capacityRead.isFetching,
    capacityRead.error,
    capacityRead.data,
    refreshCapacity,
  ]);
  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    setLoadDenied(false);
    void queryClient.invalidateQueries({ queryKey: sandboxKeys.bindings });
    try {
      const document = await loadSandboxDocument();
      commitSession(openSandboxDocumentSession(document));
      setVersionsRefreshKey((value) => value + 1);
    } catch (error) {
      setLoadError(commandFailure(error).error, error);
      setLoadDenied(error instanceof ApiError && error.status === 403);
    } finally {
      setLoading(false);
    }
  }, [commitSession, queryClient]);
  // The first reads wait for the identity, so an account it shows is not
  // an administrator sends none (S25); a failed identity read still loads.
  const viewer = useQuery(authMeOptions());
  const identitySettled = !viewer.isPending;
  useEffect(() => {
    if (identitySettled) void refresh();
  }, [identitySettled, refresh]);
  // An account refused here that becomes an administrator reads the Sandbox
  // again; only the change itself does, so a refusal never loops.
  const administrator = accessNavigationFor(viewer.data) === "all";
  const wasAdministrator = useRef(administrator);
  useEffect(() => {
    const promoted = administrator && !wasAdministrator.current;
    wasAdministrator.current = administrator;
    if (promoted && loadDenied) void refresh();
  }, [administrator, loadDenied, refresh]);

  const navigate = useCallback(
    (
      target: string,
      replace = false,
      bypassPending = false,
      adjust?: (params: URLSearchParams) => void,
    ) => {
      const next = Object.values(SANDBOX_SECTIONS).includes(
        target as SandboxSection,
      )
        ? (target as SandboxSection)
        : "Build";
      if (
        !bypassPending &&
        sandboxWorkInProgress({
          commandBusy,
          publicationPending,
          conflict: conflict !== null,
          designerDraftDirty,
        })
      )
        return;
      // A section move waits for queued saves, then happens (N1 rule 5).
      // `bypassPending` skips only the checks above, never this wait.
      if (saveQueueActive(saveQueueRef.current)) {
        void waitForSaves().then((drained) => {
          if (drained)
            latest.current?.navigate(target, replace, bypassPending, adjust);
        });
        return;
      }
      const params = new URLSearchParams(search.toString());
      adjust?.(params);
      const href = sectionHref(next, params);
      if (replace) router.replace(href as Route, { scroll: false });
      else router.push(href as Route, { scroll: false });
    },
    [
      conflict,
      commandBusy,
      designerDraftDirty,
      publicationPending,
      router,
      search,
      waitForSaves,
    ],
  );
  useWorkspaceNavigationGuard(
    useCallback(
      (href: string, resume: () => void) => {
        const otherWork = sandboxWorkInProgress({
          commandBusy,
          publicationPending,
          conflict: conflict !== null,
          designerDraftDirty,
        });
        if (otherWork) return false;
        const target = new URL(href, window.location.origin);
        const to =
          target.pathname.replace(/\/$/, "") === "/sandbox"
            ? sectionFromSearch(target.searchParams.get("section"))
            : null;
        if (saveQueueActive(saveQueueRef.current)) {
          // Leaving the page with queued saves is held, as any save is
          // (N1 rule 7); a section move waits for them, then happens.
          if (to !== null)
            void waitForSaves().then((drained) => {
              if (drained) resume();
            });
          return false;
        }
        return true;
      },
      [
        conflict,
        commandBusy,
        designerDraftDirty,
        publicationPending,
        waitForSaves,
      ],
    ),
  );
  useEffect(() => {
    if (
      !sandboxWorkInProgress({
        commandBusy: commandBusy || savesPending,
        publicationPending,
        conflict: conflict !== null,
        designerDraftDirty,
      })
    )
      return;
    const guardBrowserExit = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guardBrowserExit);
    return () => window.removeEventListener("beforeunload", guardBrowserExit);
  }, [
    conflict,
    commandBusy,
    designerDraftDirty,
    publicationPending,
    savesPending,
  ]);

  /**
   * Sends the design save the queue holds: the local design merged onto the
   * last confirmed document, at its revision (N1 rule 2), or `document` when
   * a caller gives the whole document. One request at a time; changes
   * accepted meanwhile leave together in the next one. The result is this
   * request's own.
   */
  const sendQueuedSave = useCallback(async function send(
    document?: SandboxDocument,
  ): Promise<SandboxCommandResult<Design>> {
    const local = sessionRef.current;
    if (!local) return sandboxStillLoading();
    const request = document
      ? { expectedRevision: local.revision, document }
      : saveQueueRequest(local);
    updateSaveQueue({ type: "send" });
    try {
      const response = await replaceSandboxDocument(request);
      const confirmed = confirmQueuedSave(
        sessionRef.current ?? local,
        response,
        saveQueueHasQueued(saveQueueRef.current),
      );
      commitSession(confirmed);
      updateSaveQueue({ type: "confirm" });
      holdConflict(null);
      setFeedbackError("");
      return { ok: true, value: confirmed.projected };
    } catch (error) {
      // The conflict keeps the local design of this moment, queued changes
      // included (N1 rule 3); nothing more is sent.
      const proposedDocument = saveQueueConflictDocument(
        sessionRef.current ?? local,
        request.document,
        saveQueueHasQueued(saveQueueRef.current),
      );
      updateSaveQueue({ type: "fail" });
      if (error instanceof ApiError && error.status === 409) {
        holdConflict({ proposedDocument, reason: "conflict" });
        setFeedbackError(
          "Reload the shared draft, then reapply your edits.",
          error,
        );
      } else {
        holdConflict({ proposedDocument, reason: "save-failed" });
        setFeedbackError(
          "Your change was not saved. Reapply it to try again.",
          error,
        );
      }
      return commandFailure(error);
    } finally {
      if (saveQueueNeedsSend(saveQueueRef.current)) void send();
    }
  }, []);
  /** Accepts a local change into the queue, and sends it when nothing is in flight. */
  const acceptQueuedChange = useCallback(
    (next: SandboxDocumentSession, addedIds: readonly string[]) => {
      commitSession(next);
      updateSaveQueue({ type: "accept", ids: addedIds });
      if (saveQueueNeedsSend(saveQueueRef.current)) void sendQueuedSave();
    },
    [commitSession, sendQueuedSave, updateSaveQueue],
  );
  /**
   * Saves a whole session: a Build edit, discard, and reapply. It holds
   * the page like any other command, and runs only with an empty queue.
   */
  const persist = useCallback(
    async (
      next: SandboxDocumentSession,
      document = proposedSandboxDocument(next),
    ): Promise<SandboxCommandResult<Design>> => {
      if (
        commandPending.current ||
        lifecycleLock.current ||
        saveQueueActive(saveQueueRef.current)
      )
        return { ok: false, error: SANDBOX_ACTION_HOLD };
      commandPending.current = true;
      setPending(true);
      try {
        commitSession(next);
        updateSaveQueue({ type: "accept", ids: [] });
        return await sendQueuedSave(document);
      } finally {
        commandPending.current = false;
        setPending(false);
      }
    },
    [commitSession, sendQueuedSave, updateSaveQueue],
  );

  /**
   * A Build add is accepted at once and joins the save queue (N1 rule 1).
   * Any other edit waits for the queue to empty, then saves as before.
   */
  const change = useCallback(
    async (update: DesignUpdate): Promise<SandboxCommandResult<Design>> => {
      const current = sessionRef.current;
      if (!current) return sandboxStillLoading();
      const holdReason = designAddHoldReason({
        command: commandBusy || commandPending.current,
        publication: publicationPending,
        lifecycle: lifecycleLock.current,
        conflict: conflict !== null || conflictRef.current !== null,
      });
      let nextDesign: Design;
      try {
        nextDesign =
          typeof update === "function"
            ? update(current.history.present)
            : update;
      } catch (error) {
        return { ok: false, error: refusedDesignUpdate(error, holdReason) };
      }
      const kind = classifyDesignChange(current.history.present, nextDesign);
      if (holdReason)
        return {
          ok: false,
          error:
            kind.kind === "add"
              ? holdReason
              : "A Sandbox change is already being saved.",
        };
      if (kind.kind === "none")
        return { ok: true, value: current.history.present };
      const next = updateSandboxDocumentSession(current, nextDesign);
      if (kind.kind === "add") {
        acceptQueuedChange(next, kind.ids);
        return { ok: true, value: next.history.present };
      }
      if (saveQueueActive(saveQueueRef.current)) {
        if (!(await waitForSaves()))
          return { ok: false, error: SANDBOX_ACTION_HOLD };
        return latest.current
          ? latest.current.change(update)
          : sandboxStillLoading();
      }
      // An edit saves as before the queue: it holds the page, Build
      // included, until its own save ends.
      return persist(next);
    },
    [
      acceptQueuedChange,
      commandBusy,
      conflict,
      persist,
      publicationPending,
      waitForSaves,
    ],
  );
  /** Undo and Redo join the save queue, so they work while adds save (N1 rule 4). */
  const moveHistory = useCallback(
    (step: typeof undoSandboxCommand) => {
      const current = sessionRef.current;
      if (
        !current ||
        commandBusy ||
        commandPending.current ||
        lifecycleLock.current ||
        conflict ||
        conflictRef.current
      )
        return;
      const history = step(current.history);
      if (history === current.history) return;
      acceptQueuedChange(
        { ...current, history },
        addedElementIds(current.history.present, history.present),
      );
    },
    [acceptQueuedChange, commandBusy, conflict],
  );
  const undo = useCallback(
    () => moveHistory(undoSandboxCommand),
    [moveHistory],
  );
  const redo = useCallback(
    () => moveHistory(redoSandboxCommand),
    [moveHistory],
  );

  async function reloadLiveState() {
    if (
      pending ||
      commandPending.current ||
      lifecycleRequest ||
      conflict ||
      designerDraftDirty
    )
      return;
    // The reload replaces the session, so it waits for queued saves.
    if (saveQueueActive(saveQueueRef.current)) {
      if (await waitForSaves()) await latest.current?.reloadLiveState();
      return;
    }
    commandPending.current = true;
    setPending(true);
    try {
      await queryClient.cancelQueries({ queryKey: sandboxKeys.bindings });
      const document = await loadSandboxDocument();
      const bindings = await getSandboxBindings();
      if (bindings.document_revision !== document.revision)
        throw new ApiContractError();
      queryClient.setQueryData(
        sandboxKeys.bindingsRevision(document.revision),
        bindings,
      );
      commitSession(openSandboxDocumentSession(document));
      setFeedbackError("");
      setLifecycleRecovery(false);
      lifecycleLock.current = false;
    } catch (error) {
      setFeedbackError(
        "Live state could not be refreshed. Retry before changing this item.",
        error,
      );
    } finally {
      commandPending.current = false;
      setPending(false);
    }
  }

  async function requestLifecycle(
    binding: SandboxLifecycleBinding,
    operation: SandboxLifecycleOperation,
  ): Promise<SandboxCommandResult<Design>> {
    if (operation === "purge" && !purgeEnabled)
      return { ok: false, error: "Delete forever is unavailable." };
    // A lifecycle action reads the saved draft, so it waits for queued saves.
    if (saveQueueActive(saveQueueRef.current)) {
      if (!(await waitForSaves()) || !latest.current)
        return { ok: false, error: SANDBOX_ACTION_HOLD };
      return latest.current.requestLifecycle(binding, operation);
    }
    if (
      !session ||
      !bindingsReady ||
      lifecycleLock.current ||
      commandPending.current ||
      commandBusy ||
      publicationPending ||
      conflict ||
      designerDraftDirty
    )
      return {
        ok: false,
        error:
          "Save or cancel your edits and wait for the current action before changing live state.",
      };
    lifecycleLock.current = true;
    setLifecycleRequest({ binding, operation });
    return { ok: true, value: session.history.present };
  }
  function cancelLifecycle() {
    if (commandPending.current) return;
    setLifecycleRequest(null);
    lifecycleLock.current = false;
  }
  async function confirmLifecycle(input?: LifecyclePurgeInput) {
    if (
      !lifecycleRequest ||
      commandPending.current ||
      (lifecycleRequest.operation === "purge" && !purgeEnabled)
    )
      return;
    commandPending.current = true;
    try {
      const result = await confirmSandboxLifecycle(lifecycleRequest, input);
      if (lifecycleRequest.operation === "purge")
        skipNextLayoutInitialization.current = true;
      try {
        await queryClient.cancelQueries({ queryKey: sandboxKeys.bindings });
        const document = await loadSandboxDocument();
        const bindings = await getSandboxBindings();
        if (bindings.document_revision !== document.revision)
          throw new ApiContractError();
        queryClient.setQueryData(
          sandboxKeys.bindingsRevision(document.revision),
          bindings,
        );
        commitSession(openSandboxDocumentSession(document));
        setFeedbackError("");
        reportDone(lifecycleDoneNotice(result));
        lifecycleLock.current = false;
      } catch (error) {
        setLifecycleRecovery(true);
        setFeedbackError(
          "The live change was confirmed. Reload live state before making another change.",
          error,
        );
      }
      setLifecycleRequest(null);
    } finally {
      commandPending.current = false;
    }
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (section !== "Build" || commandBusy || conflict) return;
      if (
        (!event.metaKey && !event.ctrlKey) ||
        !(
          [
            SANDBOX_SHORTCUTS.undo.key,
            SANDBOX_SHORTCUTS.redo.key,
          ] as readonly string[]
        ).includes(event.key.toLowerCase())
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          "input, textarea, select, [contenteditable='true']",
        )
      )
        return;
      if (document.querySelector("[role='dialog'], [role='alertdialog']"))
        return;
      event.preventDefault();
      void (event.key.toLowerCase() === SANDBOX_SHORTCUTS.redo.key ||
      (event.key.toLowerCase() === SANDBOX_SHORTCUTS.redo.alternate.key &&
        event.shiftKey === SANDBOX_SHORTCUTS.redo.alternate.shift)
        ? redo()
        : undo());
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [commandBusy, conflict, redo, section, undo]);

  const initializeLayout = useCallback(
    (layout: SandboxCanvasLayout) => {
      if (skipNextLayoutInitialization.current) {
        skipNextLayoutInitialization.current = false;
        return;
      }
      void change((current) => {
        const persisted = current.layout ?? {};
        const requiredIds = [
          ...current.departments.map((item) => item.id),
          ...current.modules.map((item) => item.id),
        ];
        return Object.keys(persisted).length === requiredIds.length &&
          requiredIds.every((id) => persisted[id] !== undefined)
          ? current
          : { ...current, layout };
      });
    },
    [change],
  );
  /** The session once queued saves end; null when they ended in a conflict. */
  const savedSession = useCallback(
    async () => ((await waitForSaves()) ? sessionRef.current : null),
    [waitForSaves],
  );
  const checkpoint = useCallback(
    async (
      label: string,
      note: string,
    ): Promise<SandboxCommandResult<SandboxVersion>> => {
      if (!session) return sandboxStillLoading();
      setPending(true);
      try {
        const saved = await savedSession();
        if (!saved) return { ok: false, error: SANDBOX_ACTION_HOLD };
        const version = await createSandboxVersion({
          expectedRevision: saved.revision,
          kind: "checkpoint",
          label,
          ...(note ? { note } : {}),
        });
        await syncVersionMetadata();
        reportDone("Checkpoint saved");
        return { ok: true, value: version };
      } catch (error) {
        return commandFailure(error);
      } finally {
        setPending(false);
      }
    },
    [savedSession, session, syncVersionMetadata],
  );
  const importFile = useCallback(
    async (bundle: SandboxDocument): Promise<SandboxCommandResult<unknown>> => {
      if (!session) return sandboxStillLoading();
      setPending(true);
      try {
        const saved = await savedSession();
        if (!saved) return { ok: false, error: SANDBOX_ACTION_HOLD };
        const response = await importSandboxBundle({
          expectedRevision: saved.revision,
          bundle,
        });
        commitSession(openSandboxDocumentSession(response));
        await refreshVersions();
        navigate("Build", false, true);
        reportDone("Draft imported");
        return { ok: true, value: response.document };
      } catch (error) {
        return commandFailure(error);
      } finally {
        setPending(false);
      }
    },
    [commitSession, navigate, refreshVersions, savedSession, session],
  );
  const applyTemplate = useCallback(
    async (
      template: SandboxOrganizationTemplate,
    ): Promise<SandboxCommandResult<unknown>> => {
      if (!session) return sandboxStillLoading();
      setPending(true);
      try {
        const saved = await savedSession();
        if (!saved) return { ok: false, error: SANDBOX_ACTION_HOLD };
        const response = await importSandboxBundle({
          expectedRevision: saved.revision,
          bundle: template.createDocument(),
        });
        commitSession(openSandboxDocumentSession(response));
        await refreshVersions();
        navigate("Build", false, true);
        reportDone(`${template.name} template applied`);
        return { ok: true, value: response.document };
      } catch (error) {
        return commandFailure(error);
      } finally {
        setPending(false);
      }
    },
    [commitSession, navigate, refreshVersions, savedSession, session],
  );
  const discardDraftChanges = useCallback(async () => {
    if (!session) return sandboxStillLoading();
    setPending(true);
    try {
      const saved = await savedSession();
      if (!saved) return { ok: false as const, error: SANDBOX_ACTION_HOLD };
      await createSandboxVersion({
        expectedRevision: saved.revision,
        kind: "checkpoint",
        // History folds this checkpoint as an automatic save (S9).
        ...DISCARD_CHECKPOINT,
      });
      await syncVersionMetadata();
      const refreshed = await loadSandboxDocument();
      const published = refreshed.latestPublishedVersion;
      if (published) {
        await getSandboxVersion(published.id);
        const restored = await restoreSandboxVersion({
          versionId: published.id,
          expectedRevision: refreshed.revision,
        });
        commitSession(openSandboxDocumentSession(restored));
        await refreshVersions();
        reportDone("Draft reset to the last publish");
        return { ok: true as const, value: restored.document };
      }
      const cleared = openSandboxDocumentSession({
        document: emptyDocument(),
        revision: refreshed.revision,
        contentHash: "0".repeat(64),
        byteCount: 0,
        issues: [],
        latestPublishedVersion: null,
        publishedHash: null,
      });
      const result = await persist(cleared);
      if (result.ok) {
        clearSandboxViewPreferences();
        setSandboxGeneration((value) => value + 1);
        reportDone("Draft changes discarded");
      }
      return result;
    } catch (error) {
      return commandFailure(error);
    } finally {
      setPending(false);
    }
  }, [
    commitSession,
    persist,
    refreshVersions,
    savedSession,
    session,
    syncVersionMetadata,
  ]);

  function selectIssue(issue: SandboxValidationIssue) {
    if (commandBusy || publicationPending || conflict !== null) {
      reportError("Finish the current action first.");
      return;
    }
    openIssue(issue);
  }
  /** Names where an issue's button goes: always Build. */
  function issueActionLabel(): string {
    return "Show in Build";
  }
  function openIssue(issue: SandboxValidationIssue) {
    const destination = sandboxIssueDestination(
      issue,
      new URLSearchParams(search.toString()),
    );
    if (destination.kind === "section") return navigate(destination.section);
    // Through navigate, so the move waits for queued saves; the direct
    // move skips the other checks.
    navigate(
      sectionFromSearch(destination.params.get("section")),
      true,
      true,
      (params) => replaceParams(params, destination.params),
    );
  }
  const reloadConflict = useCallback(async () => {
    setPending(true);
    try {
      const response = await loadSandboxDocument();
      commitSession(openSandboxDocumentSession(response));
      holdConflict(null);
      setFeedbackError("");
      reportDone("Shared draft reloaded");
    } catch (error) {
      setFeedbackError(commandFailure(error).error, error);
    } finally {
      setPending(false);
    }
  }, [commitSession, holdConflict]);
  const reapplyConflict = useCallback(async () => {
    if (!conflict) return;
    setPending(true);
    setReapplying(true);
    try {
      const response = await loadSandboxDocument();
      const reapplied = reapplySandboxDocument(
        response,
        conflict.proposedDocument,
      );
      const result = await persist(reapplied);
      if (result.ok) reportDone("Your draft was reapplied");
    } catch (error) {
      setFeedbackError(commandFailure(error).error, error);
    } finally {
      setPending(false);
      setReapplying(false);
    }
  }, [conflict, persist]);
  // A request that waited for the save queue runs the page's latest action.
  useEffect(() => {
    latest.current = { navigate, change, requestLifecycle, reloadLiveState };
  });
  // Runs the requests that waited, once the queue is empty. It follows the
  // effect above, so each one runs with this render's state.
  useEffect(() => {
    if (saveQueueActive(saveQueueRef.current) || !saveWaiters.current.length)
      return;
    const drained = conflictRef.current === null;
    for (const resolve of saveWaiters.current.splice(0)) resolve(drained);
  });

  if (loadDenied && !session) return <SandboxUnavailable />;
  if (loadError && !session)
    return (
      <section data-sandbox-page className="slim-ui">
        <Alert
          role="alert"
          variant="destructive"
          reference={loadErrorFailure?.reference}
        >
          <p>{loadError}</p>
          <Button className="mt-3" onClick={() => void refresh()}>
            Retry
          </Button>
        </Alert>
      </section>
    );
  // Undo and Redo wait without a reason while something else is running.
  const historyBusy =
    loading || commandBusy || Boolean(conflict) || designerDraftDirty;
  const versionCapacity: VersionCapacityActions = {
    state:
      versionRecovery || historyAccess.denied || capacityRead.error
        ? {
            status: "unavailable",
            // A failed capacity read keeps its reference; a refusal or the
            // recovery hold after a prune shows none (D1.4).
            reference:
              versionRecovery || historyAccess.denied
                ? undefined
                : apiErrorReference(capacityRead.error),
          }
        : capacityRead.isPending || capacityRead.isFetching
          ? { status: "loading" }
          : capacityRead.isSuccess
            ? {
                status: "ready",
                mutableCount: capacityRead.data.mutableCount,
                versionCap: capacityRead.data.versionCap,
              }
            : { status: "unavailable" },
    pending:
      loading ||
      pending ||
      savesPending ||
      lifecycleRequest !== null ||
      lifecycleRecovery ||
      publicationPending ||
      Boolean(conflict) ||
      designerDraftDirty,
    onRetry: retryCapacity,
    onPrune: pruneVersions,
  };
  // Why Review & Publish cannot open, when it cannot: the header button
  // and the Build summary's Review row say the same thing.
  const reviewReason = savesPending
    ? "Wait for the save to finish."
    : loading || commandBusy
      ? null
      : designerDraftDirty
        ? "Save or cancel your edits first."
        : !status.publishable
          ? "Nothing to publish yet."
          : null;
  const reviewDisabled =
    loading ||
    commandBusy ||
    savesPending ||
    !status.publishable ||
    designerDraftDirty;
  // What needs attention, as the header list and the Build Summary word it.
  const attentionIssues = issues.map((issue) => ({
    key: `${issue.code}:${issue.targetId ?? ""}:${issue.message}`,
    message: issue.message,
    verb: issueActionLabel(),
    issue,
  }));
  const historyButtons =
    section === "Build" ? (
      <SandboxHistoryButtons
        busy={historyBusy}
        canUndo={Boolean(session?.history.past.length)}
        canRedo={Boolean(session?.history.future.length)}
        onUndo={() => void undo()}
        onRedo={() => void redo()}
      />
    ) : null;
  return (
    <section
      data-sandbox-page
      aria-busy={commandBusy || savesPending || publicationPending || undefined}
      className="flex flex-col gap-5 xl:min-h-0 xl:flex-1"
    >
      {conflict ? (
        <Alert
          role="alert"
          variant="destructive"
          className="slim-ui flex flex-wrap gap-2"
          reference={feedbackErrorFailure?.reference}
        >
          <div className="space-y-1">
            <p>
              {conflict.reason === "conflict"
                ? "Not saved: someone else changed this draft. Your edits are still here."
                : "Not saved. Your edits are still here."}
            </p>
            {feedbackError ? <p>{feedbackError}</p> : null}
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => void reloadConflict()}
          >
            Reload shared draft
          </Button>
          {/* TASK-0061 rules 4 and 6: busy while it reapplies; while
              another change runs, it says why it waits. */}
          <DisabledReason
            stable
            reason={
              pending && !reapplying ? "Finish the current change first." : null
            }
          >
            <Button
              size="sm"
              pending={reapplying}
              pendingLabel="Reapplying…"
              disabled={pending}
              onClick={() => void reapplyConflict()}
            >
              Reapply my draft
            </Button>
          </DisabledReason>
        </Alert>
      ) : null}
      {session &&
      (bindingsQuery.error || bindingMismatch || lifecycleRecovery) ? (
        <Alert
          role="alert"
          variant={
            bindingsQuery.error || lifecycleRecovery ? "destructive" : "warning"
          }
          className="slim-ui flex flex-wrap items-center gap-2"
          reference={
            lifecycleRecovery || bindingMismatch
              ? undefined
              : apiErrorReference(bindingsQuery.error)
          }
        >
          <span>
            {lifecycleRecovery
              ? "Live state needs to be reloaded after the confirmed change."
              : bindingMismatch
                ? "Live state and the shared draft changed. Reload before changing this item."
                : "Live state could not be loaded. Retry before changing this item."}
          </span>
          <DisabledReason
            stable
            reason={
              savesPending
                ? "Wait for the save to finish."
                : conflict || designerDraftDirty
                  ? "Save or discard your changes first."
                  : pending
                    ? "Wait for the current Sandbox action to finish."
                    : null
            }
          >
            <Button
              size="sm"
              variant="outline"
              disabled={
                pending ||
                savesPending ||
                Boolean(conflict) ||
                designerDraftDirty
              }
              onClick={() => {
                if (bindingMismatch || lifecycleRecovery)
                  void reloadLiveState();
                else void bindingsQuery.refetch();
              }}
            >
              {bindingMismatch || lifecycleRecovery
                ? "Reload live state"
                : "Retry live state"}
            </Button>
          </DisabledReason>
        </Alert>
      ) : null}
      <SandboxPageHeader
        section={section}
        publishCount={publishCount}
        chip={
          loading
            ? null
            : {
                variant: conflict ? "destructive" : "outline",
                text: conflict
                  ? "Not saved"
                  : `${status.label} · ${savesPending ? "Saving…" : "Saved"}`,
                short: conflict
                  ? "Not saved"
                  : `${status.short} · ${savesPending ? "Saving…" : "Saved"}`,
              }
        }
        attention={{ issues: attentionIssues, onOpen: selectIssue }}
        history={historyButtons}
        review={{
          reason: reviewReason,
          disabled: reviewDisabled,
          open: () => setReviewOpen(true),
        }}
        menu={
          <SandboxHeaderActions
            versionsRefreshKey={versionsRefreshKey}
            versionCapacity={versionCapacity}
            saving={savesPending}
            pending={
              loading ||
              commandBusy ||
              publicationPending ||
              Boolean(conflict) ||
              designerDraftDirty
            }
            templatesOpen={templatesOpen}
            onTemplatesOpenChange={setTemplatesOpen}
            checkpointOpen={checkpointOpen}
            onCheckpointOpenChange={setCheckpointOpen}
            canCheckpoint={
              design.departments.length > 0 || design.modules.length > 0
            }
            canDiscard={status.publishable}
            hasPublish={session?.publishedHash !== undefined}
            onCreateCheckpoint={checkpoint}
            onImport={importFile}
            onApplyTemplate={applyTemplate}
            onDiscard={discardDraftChanges}
          />
        }
      />
      <LoadingRegion
        // Only the first load shows the skeleton; a refresh (after Publish,
        // Retry, or a restore) keeps the builder on screen.
        loading={loading && session === null}
        label="Opening Sandbox"
        skeleton={<SandboxSkeleton build={section === "Build"} />}
        className={sandboxRegionClass}
      >
        {feedbackError && !conflict ? (
          <Alert
            variant="destructive"
            reference={feedbackErrorFailure?.reference}
          >
            {feedbackError}
          </Alert>
        ) : null}
        {section === "Build" ? (
          <Designer
            key={`${requestedSelection}-${sandboxGeneration}`}
            initialSelected={requestedSelection}
            inspectOnOpen={linkedSelection !== null}
            focusTargetId={requestedFocusTarget}
            design={design}
            change={change}
            initializeLayout={initializeLayout}
            notify={reportDone}
            notifyError={reportError}
            notifyUndoable={(text) => reportUndoable(text, () => void undo())}
            onStartFromTemplate={() => setTemplatesOpen(true)}
            pending={commandBusy || publicationPending || Boolean(conflict)}
            saving={savesPending}
            bindings={bindingsReady ? bindingsQuery.data!.items : null}
            purgeEnabled={purgeEnabled}
            onLifecycle={requestLifecycle}
            phoneHistory={historyButtons}
            onDraftStateChange={setDesignerDraftDirty}
            savingIds={savingElementIds(saveQueue)}
            // `commandBusy` already counts a lifecycle request.
            addHoldReason={designAddHoldReason({
              command: commandBusy,
              publication: publicationPending,
              conflict: conflict !== null,
            })}
            attention={{
              unpublished: status.publishable,
              review: {
                reason: reviewReason,
                disabled: reviewDisabled,
                open: () => setReviewOpen(true),
              },
              issues: attentionIssues,
              onOpenIssue: selectIssue,
            }}
            publishedVersionId={session?.latestPublishedVersion?.id ?? null}
          />
        ) : null}
        {section === "History" ? (
          <div className={sandboxPanelClass}>
            <VersionsWorkspace
              versionCapacity={versionCapacity}
              refreshKey={versionsRefreshKey}
              getVersion={async (id) => {
                try {
                  return {
                    ok: true as const,
                    value: await getSandboxVersion(id),
                  };
                } catch (error) {
                  return commandFailure(error);
                }
              }}
              updateVersion={async (id, label) => {
                if (!session) return sandboxStillLoading();
                setPending(true);
                try {
                  const version = await updateSandboxVersion({
                    versionId: id,
                    expectedRevision: session.revision,
                    label,
                  });
                  await syncVersionMetadata();
                  return { ok: true as const, value: version };
                } catch (error) {
                  return commandFailure(error);
                } finally {
                  setPending(false);
                }
              }}
              restoreVersion={async (id) => {
                if (!session) return sandboxStillLoading();
                setPending(true);
                try {
                  const response = await restoreSandboxVersion({
                    versionId: id,
                    expectedRevision: session.revision,
                  });
                  commitSession(openSandboxDocumentSession(response));
                  await refreshVersions();
                  return { ok: true as const, value: response };
                } catch (error) {
                  return commandFailure(error);
                } finally {
                  setPending(false);
                }
              }}
              deleteVersion={async (id) => {
                if (!session) return sandboxStillLoading();
                setPending(true);
                try {
                  await deleteSandboxVersion({
                    versionId: id,
                    expectedRevision: session.revision,
                  });
                  await syncVersionMetadata();
                  return { ok: true as const, value: null };
                } catch (error) {
                  return commandFailure(error);
                } finally {
                  setPending(false);
                }
              }}
              notifyError={reportError}
              notifyDone={reportDone}
              pending={commandBusy || savesPending}
              onSaveCheckpoint={() => setCheckpointOpen(true)}
              canCheckpoint={
                design.departments.length > 0 || design.modules.length > 0
              }
            />
          </div>
        ) : null}
        <footer className="border-border text-muted-foreground flex flex-wrap justify-between gap-2 border-t pt-3 text-xs">
          <span>{counts(design)}</span>
          {session?.history.past.length ? (
            <span>
              {session.history.past.length}{" "}
              {session.history.past.length === 1 ? "change" : "changes"} you can
              undo
            </span>
          ) : null}
        </footer>
        {session ? (
          <ReviewPublishDialog
            open={reviewOpen}
            expectedRevision={session.revision}
            design={session.document.design}
            disabled={commandBusy || savesPending || Boolean(conflict)}
            localBlockers={[]}
            onOpenBlocker={(blocker) => {
              setReviewOpen(false);
              openIssue({ severity: "error", ...blocker });
            }}
            onOpenChange={setReviewOpen}
            onPendingChange={setPublicationPending}
            onPreview={() =>
              createSandboxPublicationPreview({
                expectedRevision: session.revision,
              })
            }
            onSetupChange={async (departmentId, item, on) => {
              // The same change as Build's Setup popover (DQ4).
              const result = await change((current) =>
                withSetupItem(current, departmentId, item, on),
              );
              // A conflict or a failed save closes the review; the page
              // alert above Build says what happened (N1 rule 3, B5c).
              if (refusalClosesReview(result, conflictRef.current !== null))
                setReviewOpen(false);
              return result;
            }}
            onPublish={({ preview, password, note, idempotencyKey }) =>
              publishSandbox({
                expectedRevision: session.revision,
                previewToken: preview.previewToken,
                impactDigest: preview.impactDigest,
                password,
                ...(note ? { note } : {}),
                idempotencyKey,
              })
            }
            onPublished={async () => {
              // The review says "Published" itself (DR-11.4), so no notice.
              await refresh();
              setPublishCount((count) => count + 1);
              // DR-11.5: the publish wrote the new module bindings, and
              // refresh() marked the cached read stale, so this read joins
              // the refetch it started instead of sending a second one.
              const bindings = await queryClient.fetchQuery(
                sandboxBindingsOptions(sessionRef.current?.revision ?? 0),
              );
              // AP-10: starter automations arrive with the publish, when the
              // template's module and field ids are known in the bindings.
              // They are best-effort: a failure never fails the publish.
              const publishedDesign = sessionRef.current?.projected;
              const starters = publishedDesign
                ? await addStarterAutomations(publishedDesign, bindings.items)
                : { created: 0, failed: 0 };
              return {
                bindings: bindings.items,
                starterFailures: starters.failed,
              };
            }}
          />
        ) : null}
        <SandboxLifecycleDialog
          request={
            lifecycleRequest?.operation === "purge" && !purgeEnabled
              ? null
              : lifecycleRequest
          }
          onCancel={cancelLifecycle}
          onConfirm={confirmLifecycle}
        />
      </LoadingRegion>
    </section>
  );
}
