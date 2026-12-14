import { createContext, useContext } from "react";
import type { AppInit, HostClient } from "./ipc/client";
import { dpiFromQuery } from "./ipc/host";

export interface CheckItemState {
  code: string;
  cls: string;
}

export interface AppState {
  client: HostClient;
  init: AppInit;
  seed: Record<string, unknown>;
  screen: string;
  go: (screen: string) => void;
  theme: "light" | "dark";
  /** Admin password held in memory only, from S08 Next to the S11 Install click. */
  pendingPassword: string | null;
  setPendingPassword: (value: string | null) => void;
  /** Answers held in memory from S08/S07/S10 to the S11 Install click. */
  pendingOrg: { orgName: string; yourName: string; email: string } | null;
  setPendingOrg: (value: { orgName: string; yourName: string; email: string } | null) => void;
  pendingRoots: { dataRoot: string; backupDrive: string } | null;
  setPendingRoots: (value: { dataRoot: string; backupDrive: string } | null) => void;
  /** Last install-start failure code (shown on s11/s13, never navigates forward). */
  installError: string | null;
  setInstallError: (value: string | null) => void;
  /** Last check result (C26 Virtual Machine Platform/WSL drives S04 routing). */
  lastCheck: CheckItemState[] | null;
  setLastCheck: (value: CheckItemState[] | null) => void;
  /** Kept-data reinstall info from kept-read (shown on S11, skips S08/S10 rows). */
  keptInstall: { name: string; version: string; keptOn: string } | null;
  setKeptInstall: (value: { name: string; version: string; keptOn: string } | null) => void;
}

export const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const state = useContext(AppContext);
  if (state === null) throw new Error("AppProvider is missing.");
  return state;
}

export function seedOf(init: AppInit): Record<string, unknown> {
  const raw: unknown = (init as unknown as Record<string, unknown>)["mockSeed"];
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

export function resolveScreen(init: AppInit): string {
  return init.entry?.screen ?? (init.mode === "setup" ? "s01" : init.mode === "update" ? "m05" : init.mode === "maintenance" ? "m01" : "u01");
}

/** Reads the device scale override for tests (host sends dpiScale in init). */
export function useDpi(): number {
  const { init } = useApp();
  return dpiFromQuery() ?? init.dpiScale;
}
