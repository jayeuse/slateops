import { createContext, useContext } from "react";
import type { AppInit, HostClient } from "./ipc/client";
import { dpiFromQuery } from "./ipc/host";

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
