"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { refreshQueriesAfterEvent } from "@/lib/query-refresh";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import { useBackupEnvironment } from "../components/backup-environment";
import {
  backupNameError,
  backupExportSourceAvailable,
  exportPassphraseError,
  backupPolicyPatch,
  backupStateLabels,
  defaultManageBackupsRequest,
  isOwnerRefusal,
  OWNER_REFUSAL_MESSAGE,
  type BackupPolicyDraft,
  type ManageBackupStatus,
  type ManageBackupRun,
} from "../adapters/backup-api";
import { isStaleWorkspaceRevision } from "../adapters/workspace-api";
import type { LastGoodBackup } from "../domain/backup-rules";
import { useErrorText } from "@/lib/use-error-text";

/** The newest completed backup of this installation, for the status panel. */
const lastGoodRequest = {
  ...defaultManageBackupsRequest,
  limit: 1,
  state: "succeeded",
  installation: "current",
  sort_by: "finished_at",
  sort_order: "desc",
} as const;
/** Owns live maintenance reads and commands. */
export function useManageMaintenance({
  recoveryActive,
  historyActive,
  versionActive,
  exportId,
  invalidExportId,
  exportAllowed,
  exportActorId,
  onExportChange,
}: {
  recoveryActive: boolean;
  historyActive: boolean;
  versionActive: boolean;
  exportId: string | null;
  invalidExportId: boolean;
  exportAllowed: boolean;
  exportActorId: string;
  onExportChange: (id: string) => void;
}) {
  const env = useBackupEnvironment();
  const client = useQueryClient();
  const [request, setRequest] = useState(defaultManageBackupsRequest);
  const [draft, setDraft] = useState<BackupPolicyDraft>({});
  const [draftPolicy, setDraftPolicy] = useState<
    ManageBackupStatus["policy"] | null
  >(null);
  const [pending, setPending] = useState(false);
  const [errorFailure, setError] = useErrorText();
  const error = errorFailure?.message ?? "";
  const [notice, setNotice] = useState("");
  const [staleRevision, setStaleRevision] = useState(false);
  const [policyDenied, setPolicyDenied] = useState(false);
  const [historyDenied, setHistoryDenied] = useState(false);
  const [versionDenied, setVersionDenied] = useState(false);
  // A command the server refused for the installation owner: Back up now and
  // Edit schedule stay disabled with the reason (M-F15).
  const [commandOwnerRefused, setCommandOwnerRefused] = useState(false);
  const command = useRef<AbortController | null>(null);
  const queueAttempt = useRef<{ name: string; key: string } | null>(null);
  const retryAttempt = useRef<{ runId: string; key: string } | null>(null);
  const hadActiveRun = useRef(false);
  const [exportDenied, setExportDenied] = useState(false);
  const [exportErrorFailure, setExportError] = useErrorText();
  const exportError = exportErrorFailure?.message ?? "";
  const [downloadAdmission, setDownloadAdmission] = useState<{
    actorId: string;
    exportId: string;
    expiresAt: string;
  } | null>(null);
  const exportCommand = useRef<AbortController | null>(null);
  const exportEpoch = useRef(0);
  const exportOwner = useRef({
    actorId: exportActorId,
    allowed: exportAllowed,
    active: recoveryActive,
    id: exportId,
  });
  const exportMounted = useRef(true);
  useLayoutEffect(() => {
    const previous = exportOwner.current;
    exportOwner.current = {
      actorId: exportActorId,
      allowed: exportAllowed,
      active: recoveryActive,
      id: exportId,
    };
    if (previous.actorId !== exportActorId) {
      exportEpoch.current += 1;
      const operation = exportCommand.current;
      operation?.abort();
      if (command.current === operation && operation) {
        command.current = null;
        setPending(false);
      }
      exportCommand.current = null;
      setExportDenied(false);
      setExportError("");
      setDownloadAdmission(null);
    }
  }, [exportActorId, exportAllowed, recoveryActive, exportId]);
  useEffect(() => {
    exportMounted.current = true;
    return () => {
      exportMounted.current = false;
      exportEpoch.current += 1;
      exportCommand.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!downloadAdmission) return;
    const clearAdmission = () => {
      setDownloadAdmission((current) =>
        current === downloadAdmission ? null : current,
      );
    };
    const deadline = window.setTimeout(
      clearAdmission,
      Math.max(0, Date.parse(downloadAdmission.expiresAt) - Date.now()),
    );
    const expireOnVisible = () => {
      if (
        document.visibilityState === "visible" &&
        Date.parse(downloadAdmission.expiresAt) <= Date.now()
      )
        clearAdmission();
    };
    document.addEventListener("visibilitychange", expireOnVisible);
    return () => {
      window.clearTimeout(deadline);
      document.removeEventListener("visibilitychange", expireOnVisible);
    };
  }, [downloadAdmission]);
  const status = useQuery({
    queryKey: env.keys.backupStatus(),
    queryFn: ({ signal }) => env.api.getStatus(signal),
    enabled: recoveryActive && !policyDenied,
    refetchInterval: (query) =>
      !env.liveUpdates &&
      recoveryActive &&
      !policyDenied &&
      !query.state.error &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      (Boolean(query.state.data?.active_run) ||
        (query.state.data?.queued_count ?? 0) > 0)
        ? 5_000
        : false,
    refetchIntervalInBackground: false,
  });
  const statusHasActive =
    Boolean(status.data?.active_run) || (status.data?.queued_count ?? 0) > 0;
  const history = useQuery({
    queryKey: env.keys.backupList(request),
    queryFn: ({ signal }) => env.api.list(request, signal),
    enabled: historyActive && !historyDenied,
    refetchInterval: (query) =>
      !env.liveUpdates &&
      historyActive &&
      !historyDenied &&
      !query.state.error &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      (statusHasActive ||
        Boolean(
          query.state.data?.items.some(
            (run) => run.state === "queued" || run.state === "running",
          ),
        ))
        ? 5_000
        : false,
    refetchIntervalInBackground: false,
  });
  const lastGood = useQuery({
    queryKey: env.keys.backupList(lastGoodRequest),
    queryFn: ({ signal }) => env.api.list(lastGoodRequest, signal),
    enabled: historyActive && !historyDenied && !policyDenied,
  });
  const version = useQuery({
    queryKey: env.keys.version(),
    queryFn: ({ signal }) => env.api.getVersion(signal),
    enabled: versionActive && !versionDenied,
  });
  const exportQuery = useQuery({
    queryKey: env.keys.backupExport(exportId ?? ""),
    queryFn: ({ signal }) => env.api.getExport(exportId ?? "", signal),
    enabled:
      recoveryActive && exportAllowed && Boolean(exportId) && !exportDenied,
    refetchInterval: (query) =>
      recoveryActive &&
      exportAllowed &&
      !exportDenied &&
      !query.state.error &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      (query.state.data?.state === "queued" ||
        query.state.data?.state === "preparing")
        ? 5_000
        : false,
    refetchIntervalInBackground: false,
  });
  const exportRefused =
    exportDenied ||
    (exportQuery.error instanceof ApiError && exportQuery.error.status === 403);
  if (exportRefused && !exportDenied) setExportDenied(true);
  const acceptedExport =
    exportAllowed && !exportQuery.isError && !exportRefused && exportId
      ? exportQuery.data
      : undefined;
  const acceptedDownloadAdmission =
    recoveryActive &&
    exportAllowed &&
    !exportRefused &&
    acceptedExport?.state === "ready" &&
    downloadAdmission?.actorId === exportActorId &&
    downloadAdmission.exportId === exportId
      ? downloadAdmission
      : null;
  const exportSourceRequest = {
    ...defaultManageBackupsRequest,
    limit: 1,
    run_id: acceptedExport?.backup_run_id,
  };
  const exportSource = useQuery({
    queryKey: env.keys.backupList(exportSourceRequest),
    queryFn: ({ signal }) => env.api.list(exportSourceRequest, signal),
    enabled:
      recoveryActive &&
      exportAllowed &&
      Boolean(acceptedExport) &&
      !exportRefused,
  });
  const acceptedExportSource =
    exportAllowed && !exportSource.isError && !exportRefused
      ? exportSource.data?.items.find(
          (run) => run.id === acceptedExport?.backup_run_id,
        )
      : undefined;
  const policyRefused =
    policyDenied ||
    (status.error instanceof ApiError && status.error.status === 403);
  const historyRefused =
    historyDenied ||
    (history.error instanceof ApiError && history.error.status === 403);
  const versionRefused =
    versionDenied ||
    (version.error instanceof ApiError && version.error.status === 403);
  // A refusal that names the installation owner can never pass on Retry; the
  // page shows its notice instead of the section (MD3).
  const ownerRefused = [
    status.error,
    history.error,
    lastGood.error,
    version.error,
  ].some(isOwnerRefusal);
  if (policyRefused && !policyDenied) setPolicyDenied(true);
  if (historyRefused && !historyDenied) setHistoryDenied(true);
  if (versionRefused && !versionDenied) setVersionDenied(true);
  const acceptedStatus =
    status.isError || policyRefused ? undefined : status.data;
  const acceptedLastGood: LastGoodBackup =
    lastGood.isError || historyRefused || policyRefused
      ? "unavailable"
      : lastGood.data
        ? (lastGood.data.items[0] ?? null)
        : "loading";
  // Why Back up now and Edit schedule cannot act, when they cannot (M-F15).
  const actionsReason = commandOwnerRefused
    ? OWNER_REFUSAL_MESSAGE
    : !acceptedStatus && (status.isError || policyRefused)
      ? "Load the backup status again first."
      : null;
  // A schedule from another installation (after a restore) cannot be edited
  // until the server confirms it; requests still queue (MG6, Phase 8).
  const scheduleReason =
    acceptedStatus && !acceptedStatus.policy.adopted
      ? "Needs confirmation after a restore."
      : null;
  const patch = draftPolicy ? backupPolicyPatch(draftPolicy, draft) : null;
  const dirty = patch !== null;
  const stale =
    staleRevision ||
    Boolean(
      draftPolicy &&
      acceptedStatus &&
      draftPolicy.revision !== acceptedStatus.policy.revision,
    );

  useEffect(() => {
    if (env.liveUpdates || !recoveryActive) return;
    if (hadActiveRun.current && !statusHasActive)
      void client.invalidateQueries({ queryKey: env.keys.backups() });
    hadActiveRun.current = statusHasActive;
  }, [client, env.keys, env.liveUpdates, recoveryActive, statusHasActive]);

  useEffect(() => {
    if (!env.liveUpdates || (!recoveryActive && !versionActive)) return;
    const refresh = (queryKey: QueryKey) =>
      void refreshQueriesAfterEvent(client, queryKey);
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (event.type === "resync") {
          refresh(env.keys.maintenance());
          return;
        }
        if (
          event.entity === "backup_policies" ||
          event.entity === "workspace_profiles"
        )
          refresh(env.keys.backupStatus());
        if (event.entity === "backup_runs") {
          refresh(env.keys.backupStatus());
          refresh(env.keys.backups());
        }
        if (event.entity === "update_statuses") refresh(env.keys.version());
        if (event.entity === "backup_export_operations")
          refresh(env.keys.backupExports());
      },
      () => refresh(env.keys.maintenance()),
    );
    return () => {
      unsubscribe();
      void client.invalidateQueries({
        queryKey: env.keys.maintenance(),
        refetchType: "none",
      });
    };
  }, [client, env.keys, env.liveUpdates, recoveryActive, versionActive]);
  useEffect(
    () => () => {
      command.current?.abort();
    },
    [recoveryActive, versionActive],
  );

  async function retryPolicy() {
    const result = await status.refetch();
    if (!result.isError) {
      setPolicyDenied(false);
      // The status read needs the installation owner too, so a fresh
      // success ends an earlier owner refusal of a command (M-F15).
      setCommandOwnerRefused(false);
    }
  }
  async function retryHistory() {
    const result = await history.refetch();
    if (!result.isError) setHistoryDenied(false);
  }
  async function refreshVersion() {
    const result = await version.refetch();
    if (!result.isError) setVersionDenied(false);
  }
  async function retryExport() {
    if (!exportAllowed || !recoveryActive || !exportId) return;
    const result = await exportQuery.refetch();
    if (!result.isError) {
      setExportDenied(false);
      await exportSource.refetch();
    }
  }
  async function savePolicy() {
    if (command.current || !acceptedStatus || !patch || stale) return false;
    const operation = new AbortController();
    command.current = operation;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const saved = await env.api.updatePolicy(patch, operation.signal);
      if (operation.signal.aborted) return false;
      client.setQueryData(env.keys.backupStatus(), saved);
      setDraft({});
      setDraftPolicy(null);
      setStaleRevision(false);
      setNotice("Backup schedule saved.");
      return true;
    } catch (caught) {
      if (operation.signal.aborted) return false;
      if (isStaleWorkspaceRevision(caught)) {
        setStaleRevision(true);
        await status.refetch();
      } else {
        if (isOwnerRefusal(caught)) setCommandOwnerRefused(true);
        setError(
          isOwnerRefusal(caught)
            ? OWNER_REFUSAL_MESSAGE
            : caught instanceof ApiError && caught.status === 403
              ? `Only the ${env.actorLabel} can change the backup schedule.`
              : "The backup schedule could not be saved. Your draft is still here.",
          caught,
        );
      }
      return false;
    } finally {
      if (command.current === operation) {
        command.current = null;
        setPending(false);
      }
    }
  }
  async function reviewLatestPolicy() {
    if (command.current || !draftPolicy) return;
    const operation = new AbortController();
    command.current = operation;
    setPending(true);
    setError("");
    try {
      const latest = await env.api.getStatus(operation.signal);
      if (operation.signal.aborted) return;
      client.setQueryData(env.keys.backupStatus(), latest);
      const next = { ...draft };
      if (next.schedule === latest.policy.schedule) delete next.schedule;
      if (next.retention_days === latest.policy.retention_days)
        delete next.retention_days;
      setDraft(next);
      setDraftPolicy(Object.keys(next).length ? latest.policy : null);
      setStaleRevision(false);
    } catch (caught) {
      if (operation.signal.aborted) return;
      if (caught instanceof ApiError && caught.status === 403)
        setPolicyDenied(true);
      setError(
        "The latest backup schedule could not be loaded. Your draft is still here.",
        caught,
      );
    } finally {
      if (command.current === operation) {
        command.current = null;
        setPending(false);
      }
    }
  }
  async function queueBackup(name: string) {
    if (command.current || !acceptedStatus) return false;
    const invalid = backupNameError(name);
    if (invalid) {
      setError(invalid);
      return false;
    }
    const trimmed = name.trim();
    if (!queueAttempt.current || queueAttempt.current.name !== trimmed)
      queueAttempt.current = { name: trimmed, key: crypto.randomUUID() };
    const operation = new AbortController();
    command.current = operation;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const run = await env.api.queue(
        trimmed,
        queueAttempt.current.key,
        operation.signal,
      );
      if (operation.signal.aborted) return false;
      queueAttempt.current = null;
      setRequest((value) => ({
        ...value,
        offset: 0,
        search: "",
        state: "all",
        provenance: "all",
        installation: "all",
        run_id: undefined,
        sort_by: "requested_at",
        sort_order: "desc",
      }));
      await Promise.all([
        client.invalidateQueries({ queryKey: env.keys.backupStatus() }),
        client.invalidateQueries({ queryKey: env.keys.backups() }),
      ]);
      if (operation.signal.aborted) return false;
      setNotice(
        run.state === "queued"
          ? `${run.name} is queued. The backup service on the server runs it.`
          : `${run.name}: ${backupStateLabels[run.state].toLowerCase()}.`,
      );
      return true;
    } catch (caught) {
      if (operation.signal.aborted) return false;
      if (isOwnerRefusal(caught)) setCommandOwnerRefused(true);
      setError(
        isOwnerRefusal(caught)
          ? OWNER_REFUSAL_MESSAGE
          : caught instanceof ApiError && caught.status === 403
            ? `Only the ${env.actorLabel} can request a backup.`
            : "The backup request could not be confirmed. Try the same name again to check the same request.",
        caught,
      );
      return false;
    } finally {
      if (command.current === operation) {
        command.current = null;
        setPending(false);
      }
    }
  }
  async function retryBackup(source: ManageBackupRun) {
    const retry = env.api.retry;
    if (
      !retry ||
      command.current ||
      source.state !== "failed" ||
      source.installation !== "current"
    )
      return false;
    if (!retryAttempt.current || retryAttempt.current.runId !== source.id)
      retryAttempt.current = { runId: source.id, key: crypto.randomUUID() };
    const operation = new AbortController();
    command.current = operation;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const run = await retry(
        source.id,
        retryAttempt.current.key,
        operation.signal,
      );
      if (operation.signal.aborted) return false;
      retryAttempt.current = null;
      setRequest((value) => ({
        ...value,
        offset: 0,
        search: "",
        state: "all",
        provenance: "all",
        installation: "all",
        run_id: undefined,
        sort_by: "requested_at",
        sort_order: "desc",
      }));
      await Promise.all([
        client.invalidateQueries({ queryKey: env.keys.backupStatus() }),
        client.invalidateQueries({ queryKey: env.keys.backups() }),
      ]);
      if (operation.signal.aborted) return false;
      setNotice(
        run.state === "queued"
          ? `${run.name} is queued. The backup service on the server runs it.`
          : `${run.name}: ${backupStateLabels[run.state].toLowerCase()}.`,
      );
      return true;
    } catch (caught) {
      if (operation.signal.aborted) return false;
      setError(
        caught instanceof ApiError && caught.status === 409
          ? "This backup cannot be retried right now."
          : caught instanceof ApiError && caught.status === 403
            ? `Only the ${env.actorLabel} can retry a backup.`
            : "The retry request could not be confirmed. Try again to check the same request.",
        caught,
      );
      return false;
    } finally {
      if (command.current === operation) {
        command.current = null;
        setPending(false);
      }
    }
  }
  async function queueExport(
    source: ManageBackupRun,
    passphrase: string,
    key: string,
  ): Promise<boolean> {
    if (
      command.current ||
      !exportOwner.current.allowed ||
      !exportOwner.current.active ||
      !backupExportSourceAvailable(source)
    )
      return false;
    const invalid = exportPassphraseError(passphrase);
    if (invalid) {
      setExportError(invalid);
      return false;
    }
    const operation = new AbortController();
    const epoch = exportEpoch.current;
    const actorId = exportOwner.current.actorId;
    const owns = () =>
      exportMounted.current &&
      !operation.signal.aborted &&
      exportEpoch.current === epoch &&
      exportOwner.current.actorId === actorId &&
      exportOwner.current.allowed &&
      exportOwner.current.active &&
      exportCommand.current === operation;
    command.current = operation;
    exportCommand.current = operation;
    setPending(true);
    setExportError("");
    try {
      const queued = await env.api.queueExport(
        { backup_run_id: source.id, passphrase },
        key,
        operation.signal,
      );
      if (!owns()) return false;
      client.setQueryData(env.keys.backupExport(queued.id), queued);
      setExportDenied(false);
      onExportChange(queued.id);
      return true;
    } catch (caught) {
      if (!owns()) return false;
      setExportError(
        isOwnerRefusal(caught)
          ? OWNER_REFUSAL_MESSAGE
          : caught instanceof ApiError && caught.status === 403
            ? `Only the ${env.actorLabel} can request an export.`
            : "The export request could not be confirmed. Try again without changing the passphrase to check the same request.",
        caught,
      );
      return false;
    } finally {
      if (exportCommand.current === operation) exportCommand.current = null;
      if (command.current === operation) {
        command.current = null;
        setPending(false);
      }
    }
  }
  async function confirmExportDownload(password: string): Promise<boolean> {
    if (
      command.current ||
      !exportOwner.current.allowed ||
      !exportOwner.current.active ||
      !acceptedExport ||
      acceptedExport.state !== "ready" ||
      acceptedExport.id !== exportOwner.current.id
    )
      return false;
    const id = acceptedExport.id;
    const operation = new AbortController();
    const epoch = exportEpoch.current;
    const actorId = exportOwner.current.actorId;
    const owns = () =>
      exportMounted.current &&
      !operation.signal.aborted &&
      exportEpoch.current === epoch &&
      exportOwner.current.actorId === actorId &&
      exportOwner.current.allowed &&
      exportOwner.current.active &&
      exportOwner.current.id === id &&
      exportCommand.current === operation;
    command.current = operation;
    exportCommand.current = operation;
    setPending(true);
    setExportError("");
    setDownloadAdmission(null);
    try {
      const admitted = await env.api.admitExportDownload(
        id,
        password,
        operation.signal,
      );
      if (!owns()) return false;
      if (Date.parse(admitted.expires_at) <= Date.now()) {
        setExportError("Password confirmation expired. Confirm again.");
        return false;
      }
      setDownloadAdmission({
        actorId,
        exportId: id,
        expiresAt: admitted.expires_at,
      });
      return true;
    } catch (caught) {
      if (!owns()) return false;
      if (
        caught instanceof ApiError &&
        (caught.status === 401 ||
          (caught.status === 403 && caught.code !== "export_password_invalid"))
      )
        setExportDenied(true);
      setExportError(
        caught instanceof ApiError && caught.code === "export_password_invalid"
          ? "Your current password could not be verified. Try again."
          : caught instanceof ApiError && caught.status === 429
            ? "Too many password checks. Wait before trying again."
            : "Password confirmation is unavailable. Try again.",
        caught,
      );
      return false;
    } finally {
      if (exportCommand.current === operation) exportCommand.current = null;
      if (command.current === operation) {
        command.current = null;
        setPending(false);
      }
    }
  }
  return {
    status,
    history,
    version,
    exportQuery,
    exportSource,
    exportId,
    invalidExportId,
    exportAllowed,
    exportActorId,
    exportRefused,
    acceptedExport,
    acceptedExportSource,
    acceptedDownloadAdmission,
    exportError,
    exportErrorReference: exportErrorFailure?.reference,
    acceptedStatus,
    acceptedLastGood,
    actionsReason,
    acceptedHistory:
      history.isError || historyRefused ? undefined : history.data,
    acceptedVersion:
      version.isError || versionRefused ? undefined : version.data,
    scheduleReason,
    policyRefused,
    historyRefused,
    versionRefused,
    ownerRefused,
    request,
    setRequest,
    draft,
    draftPolicy,
    dirty,
    stale,
    staleRevision,
    pending,
    error,
    errorReference: errorFailure?.reference,
    notice,
    changeDraft: (next: BackupPolicyDraft) => {
      const base = draftPolicy ?? acceptedStatus?.policy;
      if (!command.current && base) {
        const changes = { ...draft, ...next };
        if (changes.schedule === base.schedule) delete changes.schedule;
        if (changes.retention_days === base.retention_days)
          delete changes.retention_days;
        setDraft(changes);
        setDraftPolicy(Object.keys(changes).length ? base : null);
        setError("");
        if (!Object.keys(changes).length) setStaleRevision(false);
      }
    },
    discardDraft: () => {
      if (!command.current) {
        setDraft({});
        setDraftPolicy(null);
        setError("");
        setStaleRevision(false);
      }
    },
    clearCommandMessage: () => {
      if (!command.current) {
        setError("");
        setNotice("");
      }
    },
    retryPolicy,
    retryHistory,
    refreshVersion,
    reviewLatestPolicy,
    savePolicy,
    queueBackup,
    retryBackup: env.api.retry ? retryBackup : null,
    queueExport,
    confirmExportDownload,
    clearExportDownloadAdmission: () => setDownloadAdmission(null),
    retryExport,
    clearExportError: () => {
      if (!command.current) setExportError("");
    },
  };
}
