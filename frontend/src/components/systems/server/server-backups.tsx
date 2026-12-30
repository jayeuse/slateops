"use client";

import { useRouter, useSearchParams } from "next/navigation";
import type { Route } from "next";

import { Alert } from "@/components/ui/alert";

import { isManageBackupExportId } from "../manage/adapters/backup-api";
import { BackupEnvironmentProvider } from "../manage/components/backup-environment";
import { BackupPanel } from "../manage/components/backup-panel";
import { useManageMaintenance } from "../manage/state/controller";
import { useVerifiedWorkspaceUserId } from "../shared/runtime/workspace-identity";
import { serverBackupEnvironment } from "./server-backups-environment";
import { ServerPage } from "./server-page";

function ServerBackupsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const userId = useVerifiedWorkspaceUserId();
  const rawExport = searchParams.get("export");
  const maintenance = useManageMaintenance({
    recoveryActive: true,
    historyActive: true,
    versionActive: false,
    exportId:
      rawExport !== null && isManageBackupExportId(rawExport)
        ? rawExport.toLowerCase()
        : null,
    invalidExportId: rawExport !== null && !isManageBackupExportId(rawExport),
    exportAllowed: true,
    exportActorId: userId,
    onExportChange: (id) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("view", "backups");
      params.set("export", id);
      router.replace(("/server?" + params.toString()) as Route, {
        scroll: false,
      });
    },
  });

  return (
    <ServerPage title="Backups">
      {maintenance.notice ? (
        <Alert role="status" variant="success">
          {maintenance.notice}
        </Alert>
      ) : null}
      {maintenance.error ? (
        <Alert
          role="alert"
          variant="destructive"
          reference={maintenance.errorReference}
        >
          {maintenance.error}
        </Alert>
      ) : null}
      <BackupPanel maintenance={maintenance} />
    </ServerPage>
  );
}

export function ServerBackups() {
  return (
    <BackupEnvironmentProvider value={serverBackupEnvironment}>
      <ServerBackupsContent />
    </BackupEnvironmentProvider>
  );
}
