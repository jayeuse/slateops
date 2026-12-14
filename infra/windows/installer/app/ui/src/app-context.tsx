import { createContext, useContext } from "react";
import type { AppInit, FlowDoneEvent, HostClient } from "./ipc/client";
import { dpiFromQuery } from "./ipc/host";

export interface CheckRowData {
  id: string;
  class: string;
  code: string;
  values: Record<string, unknown>;
}

export interface InstallParams {
  answers: { orgName: string; yourName?: string; email?: string; label?: string };
  dataRoot: string;
  backupDrive: string;
  kept: boolean;
}

export interface InstallFailure {
  code: string;
  stage?: number;
  textKey?: string;
  detail?: string;
  rows?: CheckRowData[];
}

export interface InstallResult {
  address: string;
  adminEmail: string;
  securityCode: string;
  keyReady: boolean;
}

export interface UninstallChoice {
  keep: boolean;
  deleteBackups: boolean;
}

export interface UninstallInfo {
  dataRoot: string;
  backupFolder: string;
  diskGb: number;
}

export interface UninstallResult {
  result: string;
  keptFolder: string;
  leftovers: string[];
  accountRestart: boolean;
}

export interface AppState {
  client: HostClient;
  init: AppInit;
  screen: string;
  go: (screen: string) => void;
  theme: "light" | "dark";
  /** Answers typed on S08/S07/S10, held for the S11 Install click. No secrets. */
  pendingOrg: { orgName: string; yourName: string; email: string; label: string } | null;
  setPendingOrg: (value: { orgName: string; yourName: string; email: string; label: string } | null) => void;
  pendingRoots: { dataRoot: string; backupDrive: string } | null;
  setPendingRoots: (value: { dataRoot: string; backupDrive: string } | null) => void;
  /** Kept-data reinstall info from query.keptRead (shown on S11, skips S08/S10). */
  keptInstall: { name: string; version: string; keptOn: string } | null;
  setKeptInstall: (value: { name: string; version: string; keptOn: string } | null) => void;
  /** Typed install params sent with flow.start setup.install (no helper/job/secret fields). */
  installParams: InstallParams | null;
  setInstallParams: (value: InstallParams | null) => void;
  installFlowId: string | null;
  setInstallFlowId: (value: string | null) => void;
  /** Last setup.install failure (shown on S13, never navigates forward). */
  installFailure: InstallFailure | null;
  setInstallFailure: (value: InstallFailure | null) => void;
  /** Last setup.install success values (shown on S14/S15). */
  installResult: InstallResult | null;
  setInstallResult: (value: InstallResult | null) => void;
  /** Last check rows (C26 drives S04 routing; S03 shows them after not_suitable). */
  lastCheck: CheckRowData[] | null;
  setLastCheck: (value: CheckRowData[] | null) => void;
  /** query.uninstallInfo values (U01/U02/U04). */
  uninstallInfo: UninstallInfo | null;
  setUninstallInfo: (value: UninstallInfo | null) => void;
  uninstallChoice: UninstallChoice | null;
  setUninstallChoice: (value: UninstallChoice | null) => void;
  uninstallResult: UninstallResult | null;
  setUninstallResult: (value: UninstallResult | null) => void;
  /** One-shot action notice (repair done, email sent, ...) shown on the home screen. */
  notice: string | null;
  setNotice: (value: string | null) => void;
}

export const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const state = useContext(AppContext);
  if (state === null) throw new Error("AppProvider is missing.");
  return state;
}

export function resolveScreen(init: AppInit): string {
  const entry = init.entry.screen;
  if (typeof entry === "string" && entry !== "") return entry;
  if (init.mode === "setup") return "s01";
  if (init.mode === "update") return "m05";
  if (init.mode === "maintenance") return "m01";
  return "u01";
}

export function installResultFromDone(data: FlowDoneEvent): InstallResult | null {
  const values = data.values ?? {};
  const address = typeof values["address"] === "string" ? values["address"] : null;
  const adminEmail = typeof values["adminEmail"] === "string" ? values["adminEmail"] : null;
  const securityCode = typeof values["securityCode"] === "string" ? values["securityCode"] : null;
  if (address === null || adminEmail === null || securityCode === null) return null;
  return { address, adminEmail, securityCode, keyReady: values["keyReady"] === true };
}

/** Reads the device scale override for tests (host sends dpiScale in init). */
export function useDpi(): number {
  const { init } = useApp();
  return dpiFromQuery() ?? init.dpiScale;
}
