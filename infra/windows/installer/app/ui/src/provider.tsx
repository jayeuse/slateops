import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AppContext,
  resolveScreen,
  type CheckRowData,
  type InstallFailure,
  type InstallParams,
  type InstallResult,
  type UninstallChoice,
  type UninstallInfo,
  type UninstallResult,
} from "./app-context";
import { themeFromQuery } from "./ipc/host";
import type { AppInit, HostClient } from "./ipc/client";

/**
 * Root state: host client, boot init, screen and theme. Screens navigate
 * through go(); the host owns the mode. The store never holds a secret:
 * the S08 password goes to secret.set at Next and the field is cleared.
 */
export function AppProvider({
  client,
  init,
  initialScreen,
  children,
}: {
  client: HostClient;
  init: AppInit;
  initialScreen?: string;
  children: ReactNode;
}): ReactNode {
  const [screen, setScreen] = useState(() => initialScreen ?? resolveScreen(init));
  const [theme, setTheme] = useState<"light" | "dark">(() => themeFromQuery() ?? init.theme);
  const [pendingOrg, setPendingOrg] = useState<{
    orgName: string;
    yourName: string;
    email: string;
    label: string;
  } | null>(null);
  const [pendingRoots, setPendingRoots] = useState<{ dataRoot: string; backupDrive: string } | null>(null);
  const [keptInstall, setKeptInstall] = useState<{ name: string; version: string; keptOn: string } | null>(null);
  const [installParams, setInstallParams] = useState<InstallParams | null>(null);
  const [installFlowId, setInstallFlowId] = useState<string | null>(null);
  const [installFailure, setInstallFailure] = useState<InstallFailure | null>(null);
  const [installResult, setInstallResult] = useState<InstallResult | null>(null);
  const [lastCheck, setLastCheck] = useState<CheckRowData[] | null>(null);
  const [uninstallInfo, setUninstallInfo] = useState<UninstallInfo | null>(null);
  const [uninstallChoice, setUninstallChoice] = useState<UninstallChoice | null>(null);
  const [uninstallResult, setUninstallResult] = useState<UninstallResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.dataset["theme"] = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  useEffect(() => {
    return client.on("theme.changed", (data) => {
      setTheme(data.theme);
    });
  }, [client]);

  const go = useCallback((next: string) => {
    setScreen(next);
  }, []);

  const state = useMemo(
    () => ({
      client,
      init,
      screen,
      go,
      theme,
      pendingOrg,
      setPendingOrg,
      pendingRoots,
      setPendingRoots,
      keptInstall,
      setKeptInstall,
      installParams,
      setInstallParams,
      installFlowId,
      setInstallFlowId,
      installFailure,
      setInstallFailure,
      installResult,
      setInstallResult,
      lastCheck,
      setLastCheck,
      uninstallInfo,
      setUninstallInfo,
      uninstallChoice,
      setUninstallChoice,
      uninstallResult,
      setUninstallResult,
      notice,
      setNotice,
    }),
    [
      client,
      init,
      screen,
      go,
      theme,
      pendingOrg,
      pendingRoots,
      keptInstall,
      installParams,
      installFlowId,
      installFailure,
      installResult,
      lastCheck,
      uninstallInfo,
      uninstallChoice,
      uninstallResult,
      notice,
    ],
  );
  return <AppContext.Provider value={state}>{children}</AppContext.Provider>;
}
