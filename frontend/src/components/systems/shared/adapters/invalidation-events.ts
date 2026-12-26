"use client";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { refreshQueriesAfterEvent } from "@/lib/query-refresh";
import {
  subscribeSharedInvalidations,
  workspaceConnectionAvailable,
} from "./connection-set";

/** Opaque authorized change notices; never row snapshots. */
export type WorkspaceInvalidation =
  | { type: "resync" }
  | {
      type: "invalidate";
      entity: string;
      moduleId?: string;
      boardId?: string;
      /** The sheet of a `worksheets` event (docs/specs/sheets.md D6). */
      worksheetId?: string;
    };

/** Preserve the existing singleton facade and each subscriber's opening resync. */
export function subscribeWorkspaceInvalidations(
  onInvalidation: (event: WorkspaceInvalidation) => void,
  onConnected?: () => void,
): () => void {
  return subscribeSharedInvalidations(onInvalidation, onConnected);
}

/**
 * For a listener whose own reads start when it subscribes. A stream that is
 * already live admits the listener in the microtask it queued while
 * subscribing, before the one below; those reads started after the stream was
 * live, so they are covered and are not repeated (BF-7). A stream that becomes
 * live later may have missed a change since those reads: `onLateConnection`
 * runs. A reconnect reaches every listener as a `resync` event.
 */
export function subscribeWorkspaceUpdates(
  onInvalidation: (event: WorkspaceInvalidation) => void,
  onLateConnection: () => void,
): () => void {
  let subscribing = true;
  const unsubscribe = subscribeWorkspaceInvalidations(onInvalidation, () => {
    if (!subscribing) onLateConnection();
  });
  queueMicrotask(() => {
    subscribing = false;
  });
  return unsubscribe;
}

/**
 * Keeps the cached queries under `queryKeys` current while subscribed: a change
 * to one of `entities`, a resync, and the opening connection read them again.
 * After it stops, no notice arrives, so the queries are marked stale.
 */
export function subscribeQueryRefresh(
  client: QueryClient,
  queryKeys: readonly QueryKey[],
  entities: readonly string[],
): () => void {
  const refresh = () => {
    for (const queryKey of queryKeys)
      void refreshQueriesAfterEvent(client, queryKey);
  };
  const unsubscribe = subscribeWorkspaceInvalidations((event) => {
    if (event.type === "resync" || entities.includes(event.entity)) refresh();
  }, refresh);
  return () => {
    unsubscribe();
    for (const queryKey of queryKeys)
      void client.invalidateQueries({ queryKey, refetchType: "none" });
  };
}

export function isWorkspaceStreamAvailable(): boolean {
  return workspaceConnectionAvailable();
}
