import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppContext, resolveScreen, seedOf, type CheckItemState } from "./app-context";
import { themeFromQuery } from "./ipc/host";
import type { AppInit, HostClient } from "./ipc/client";

/**
 * Root state: host client, boot init, screen and theme. Screens navigate
 * through go(); the host owns the mode.
 */
export function AppProvider({ client, init, children }: { client: HostClient; init: AppInit; children: ReactNode }): ReactNode {
  const [screen, setScreen] = useState(() => resolveScreen(init));
  const [theme, setTheme] = useState<"light" | "dark">(() => themeFromQuery() ?? init.theme);
  const [pendingPassword, setPendingPassword] = useState<string | null>(null);
  const [pendingOrg, setPendingOrg] = useState<{ orgName: string; yourName: string; email: string } | null>(null);
  const [pendingRoots, setPendingRoots] = useState<{ dataRoot: string; backupDrive: string } | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [lastCheck, setLastCheck] = useState<CheckItemState[] | null>(null);
  const [keptInstall, setKeptInstall] = useState<{ name: string; version: string; keptOn: string } | null>(null);
  const seed = useMemo(() => seedOf(init), [init]);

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
    () => ({ client, init, seed, screen, go, theme, pendingPassword, setPendingPassword, pendingOrg, setPendingOrg, pendingRoots, setPendingRoots, installError, setInstallError, lastCheck, setLastCheck, keptInstall, setKeptInstall }),
    [client, init, seed, screen, go, theme, pendingPassword, pendingOrg, pendingRoots, installError, lastCheck, keptInstall],
  );
  return <AppContext.Provider value={state}>{children}</AppContext.Provider>;
}
