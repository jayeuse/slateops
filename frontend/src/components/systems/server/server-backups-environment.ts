import type { BackupEnvironment } from "../manage/components/backup-environment";
import {
  admitServerBackupExportDownload,
  getServerBackupExport,
  getServerBackupStatus,
  getServerVersion,
  listServerBackups,
  queueServerBackup,
  queueServerBackupExport,
  retryServerBackup,
  serverBackupExportContentUrl,
  serverMaintenanceKeys,
  updateServerBackupPolicy,
} from "./adapters/server-maintenance-api";

export const serverBackupEnvironment: BackupEnvironment = {
  mode: "server",
  api: {
    getStatus: getServerBackupStatus,
    updatePolicy: updateServerBackupPolicy,
    list: listServerBackups,
    queue: queueServerBackup,
    retry: retryServerBackup,
    getVersion: getServerVersion,
    queueExport: queueServerBackupExport,
    getExport: getServerBackupExport,
    admitExportDownload: admitServerBackupExportDownload,
    exportContentUrl: serverBackupExportContentUrl,
  },
  keys: serverMaintenanceKeys,
  liveUpdates: false,
  actorLabel: "server admin",
  restoreText: "Restore runs on the server, over SSH.",
  updatesNote: "Updates run on the server, over SSH.",
};
