"use client";

import {
  createContext,
  createElement,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";

import { useDisplayRegion } from "@/components/use-display-region";
import { formatWorkspaceDateTime, type WorkspaceRegion } from "@/lib/date-time";

import { manageWorkspaceOptions } from "../adapters/manage-queries";

const WorkspaceRegionOverrideContext = createContext<{
  region: WorkspaceRegion;
} | null>(null);

/**
 * Provides a display region without requesting GET /workspace (used by
 * ServerShell, which has no organization).
 */
export function WorkspaceRegionOverrideProvider({
  region,
  children,
}: {
  region: WorkspaceRegion;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ region }), [region]);
  return createElement(
    WorkspaceRegionOverrideContext.Provider,
    { value },
    children,
  );
}

/** Backup times use the workspace region; callers without it get the device format. */
export function formatBackupTime(
  value: string | null,
  region?: WorkspaceRegion,
): string {
  return value === null ? "—" : formatWorkspaceDateTime(value, region);
}

export function useWorkspaceRegion(): WorkspaceRegion | undefined {
  const override = useContext(WorkspaceRegionOverrideContext);
  const workspace = useQuery({
    ...manageWorkspaceOptions(),
    enabled: override === null,
  });
  const display = useDisplayRegion(workspace.data);
  return override ? override.region : display;
}
