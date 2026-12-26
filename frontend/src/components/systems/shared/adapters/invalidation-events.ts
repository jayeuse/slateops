"use client";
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

export function isWorkspaceStreamAvailable(): boolean {
  return workspaceConnectionAvailable();
}
