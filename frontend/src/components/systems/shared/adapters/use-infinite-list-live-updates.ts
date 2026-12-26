"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import {
  subscribeWorkspaceUpdates,
  type WorkspaceInvalidation,
} from "./invalidation-events";

type Change = Extract<WorkspaceInvalidation, { type: "invalidate" }>;
type ListUpdate = { ownable: boolean };
/**
 * Whether a change concerns the list. `true` means that the event may be the
 * echo of the list's own save, which the list then skips. `{ ownable: false }`
 * always counts as a change by someone else.
 */
type Accepts = (event: Change) => boolean | ListUpdate;

/** The update that an event gives a list, or null. A resync is never its own. */
export function listUpdate(
  event: WorkspaceInvalidation,
  accepts: Accepts,
): ListUpdate | null {
  if (event.type === "resync") return { ownable: false };
  const accepted = accepts(event);
  if (typeof accepted === "object") return accepted;
  return accepted ? { ownable: true } : null;
}

/** Tells an infinite list about each live change that it accepts. */
export function useInfiniteListLiveUpdates(
  notifyUpdate: (options: ListUpdate) => Promise<void>,
  accepts: Accepts,
  { enabled = true }: { enabled?: boolean } = {},
): void {
  const latest = useRef({ notifyUpdate, accepts });
  useLayoutEffect(() => {
    latest.current = { notifyUpdate, accepts };
  });
  useEffect(() => {
    if (!enabled) return;
    return subscribeWorkspaceUpdates(
      (event) => {
        const update = listUpdate(event, latest.current.accepts);
        if (update) void latest.current.notifyUpdate(update);
      },
      () => void latest.current.notifyUpdate({ ownable: false }),
    );
  }, [enabled]);
}
