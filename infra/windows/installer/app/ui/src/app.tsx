import type { ReactNode } from "react";
import { useApp } from "./app-context";
import { MaintenanceScreens } from "./screens/maintenance";
import { SetupScreens } from "./screens/setup";
import { UninstallScreens } from "./screens/uninstall";
import { UpdateScreens } from "./screens/update";

/** Mode router: the host owns the mode; the UI owns the screen within it. */
export function Router(): ReactNode {
  const { init, screen, go } = useApp();
  if (init.mode === "setup") return <SetupScreens screen={screen} go={go} />;
  if (init.mode === "update") return <UpdateScreens />;
  if (init.mode === "maintenance") return <MaintenanceScreens screen={screen} go={go} />;
  return <UninstallScreens screen={screen} go={go} />;
}
