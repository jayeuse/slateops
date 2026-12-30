"use client";

import { BackupEnvironmentProvider } from "../manage/components/backup-environment";
import { UpdatesPanel } from "../manage/components/updates-panel";
import { useManageMaintenance } from "../manage/state/controller";
import { useVerifiedWorkspaceUserId } from "../shared/runtime/workspace-identity";
import { serverBackupEnvironment } from "./server-backups-environment";
import { ServerPage } from "./server-page";

function ServerUpdatesContent() {
  const userId = useVerifiedWorkspaceUserId();
  const maintenance = useManageMaintenance({
    recoveryActive: false,
    historyActive: false,
    versionActive: true,
    exportId: null,
    invalidExportId: false,
    exportAllowed: false,
    exportActorId: userId,
    onExportChange: () => {},
  });

  return (
    <ServerPage title="Updates">
      <UpdatesPanel maintenance={maintenance} />
    </ServerPage>
  );
}

export function ServerUpdates() {
  return (
    <BackupEnvironmentProvider value={serverBackupEnvironment}>
      <ServerUpdatesContent />
    </BackupEnvironmentProvider>
  );
}
