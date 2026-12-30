"use client";

import { createContext, useContext, type ReactNode } from "react";

import {
  admitManageBackupExportDownload,
  getManageBackupExport,
  getManageBackupStatus,
  getManageVersion,
  listManageBackups,
  manageBackupExportContentUrl,
  queueManageBackup,
  queueManageBackupExport,
  updateManageBackupPolicy,
  type ManageBackupExport,
  type ManageBackupPatch,
  type ManageBackupRun,
  type ManageBackups,
  type ManageBackupsRequest,
  type ManageBackupStatus,
  type ManageVersion,
} from "../adapters/backup-api";
import { manageKeys } from "../adapters/manage-queries";

export type BackupApi = {
  getStatus: (signal?: AbortSignal) => Promise<ManageBackupStatus>;
  updatePolicy: (
    patch: ManageBackupPatch,
    signal?: AbortSignal,
  ) => Promise<ManageBackupStatus>;
  list: (
    request: ManageBackupsRequest,
    signal?: AbortSignal,
  ) => Promise<ManageBackups>;
  queue: (
    name: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) => Promise<ManageBackupRun>;
  retry?: (
    runId: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) => Promise<ManageBackupRun>;
  getVersion: (signal?: AbortSignal) => Promise<ManageVersion>;
  queueExport: (
    payload: { backup_run_id: string; passphrase: string },
    idempotencyKey: string,
    signal?: AbortSignal,
  ) => Promise<ManageBackupExport>;
  getExport: (id: string, signal?: AbortSignal) => Promise<ManageBackupExport>;
  admitExportDownload: (
    id: string,
    password: string,
    signal?: AbortSignal,
  ) => Promise<{ expires_at: string }>;
  exportContentUrl: (id: string) => string;
};

export type BackupQueryKeys = {
  maintenance: () => readonly unknown[];
  backupStatus: () => readonly unknown[];
  backups: () => readonly unknown[];
  backupList: (request: ManageBackupsRequest) => readonly unknown[];
  backupExports: () => readonly unknown[];
  backupExport: (id: string) => readonly unknown[];
  version: () => readonly unknown[];
};

export type BackupEnvironment = {
  mode: "manage" | "server";
  api: BackupApi;
  keys: BackupQueryKeys;
  liveUpdates: boolean;
  actorLabel: "installation owner" | "server admin";
  restoreText: string;
  updatesNote: string | null;
};

export const manageBackupEnvironment: BackupEnvironment = {
  mode: "manage",
  api: {
    getStatus: getManageBackupStatus,
    updatePolicy: updateManageBackupPolicy,
    list: listManageBackups,
    queue: queueManageBackup,
    getVersion: getManageVersion,
    queueExport: queueManageBackupExport,
    getExport: getManageBackupExport,
    admitExportDownload: admitManageBackupExportDownload,
    exportContentUrl: manageBackupExportContentUrl,
  },
  keys: manageKeys,
  liveUpdates: true,
  actorLabel: "installation owner",
  restoreText:
    "Slate Operations settings on the server PC: Restore the latest backup",
  updatesNote: null,
};

const BackupEnvironmentContext = createContext<BackupEnvironment>(
  manageBackupEnvironment,
);

export function BackupEnvironmentProvider({
  value,
  children,
}: {
  value: BackupEnvironment;
  children: ReactNode;
}) {
  return (
    <BackupEnvironmentContext.Provider value={value}>
      {children}
    </BackupEnvironmentContext.Provider>
  );
}

export function useBackupEnvironment(): BackupEnvironment {
  return useContext(BackupEnvironmentContext);
}
