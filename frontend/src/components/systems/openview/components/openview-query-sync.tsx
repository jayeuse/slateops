"use client";

import { useEffect } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { refreshQueriesAfterEvent } from "@/lib/query-refresh";
import { subscribeWorkspaceInvalidations } from "../../shared/adapters/invalidation-events";
import {
  openViewKeys,
  openViewKeysForEntity,
} from "../adapters/openview-queries";

/**
 * Keeps cached OpenView reads current while a section that uses them is open.
 * It holds the shared invalidation stream across changes between those
 * sections and maps each event to the cached reads that depend on it. When
 * it stops (another section, or leaving OpenView), events stop arriving, so
 * every cached read is marked stale: the next visit shows it at once and
 * refreshes it in the background.
 */
export function OpenViewQuerySync({ active }: { active: boolean }) {
  const client = useQueryClient();
  useEffect(() => {
    if (!active) return;
    const refresh = (queryKey: QueryKey) =>
      void refreshQueriesAfterEvent(client, queryKey);
    const unsubscribe = subscribeWorkspaceInvalidations(
      (event) => {
        if (event.type === "resync") {
          refresh(openViewKeys.all);
          return;
        }
        for (const queryKey of openViewKeysForEntity(event.entity))
          refresh(queryKey);
      },
      // Every read that exists now started before the stream connected (a
      // hover prefetch, an earlier visit, or a read that overlapped the
      // handshake), so it may have missed a change: read it again. Reads
      // that start after this moment are covered by the stream.
      () => refresh(openViewKeys.all),
    );
    return () => {
      unsubscribe();
      void client.invalidateQueries({
        queryKey: openViewKeys.all,
        refetchType: "none",
      });
    };
  }, [active, client]);
  return null;
}
