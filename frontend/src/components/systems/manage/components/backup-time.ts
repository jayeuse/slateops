"use client";

import { useQuery } from "@tanstack/react-query";

import { useDisplayRegion } from "@/components/use-display-region";
import { formatWorkspaceDateTime, type WorkspaceRegion } from "@/lib/date-time";

import { manageWorkspaceOptions } from "../adapters/manage-queries";

/** Backup times use the workspace region; callers without it get the device format. */
export function formatBackupTime(
  value: string | null,
  region?: WorkspaceRegion,
): string {
  return value === null ? "—" : formatWorkspaceDateTime(value, region);
}

export function useWorkspaceRegion(): WorkspaceRegion | undefined {
  return useDisplayRegion(useQuery(manageWorkspaceOptions()).data);
}
