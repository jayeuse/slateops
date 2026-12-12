"use client";

import { useCallback, useSyncExternalStore } from "react";

import { useAdmittedWorkspaceScope } from "../../shared/runtime/workspace-identity";

const KEY_PREFIX = "slateops-builder-advanced";
const listeners = new Set<() => void>();

/** One key for each signed-in person, so a shared browser keeps each choice. */
export function builderAdvancedKey(userId: string | null | undefined): string {
  return `${KEY_PREFIX}:${userId ?? "anonymous"}`;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whether this person sees the builders in their full, technical form. Off by
 * default; stored in the browser under the person's own key.
 */
export function useBuilderAdvanced(): [boolean, (next: boolean) => void] {
  const key = builderAdvancedKey(useAdmittedWorkspaceScope()?.user_id);
  const advanced = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.localStorage.getItem(key) === "on";
      } catch {
        return false;
      }
    },
    () => false,
  );
  const setAdvanced = useCallback(
    (next: boolean) => {
      try {
        if (next) window.localStorage.setItem(key, "on");
        else window.localStorage.removeItem(key);
      } catch {
        /* storage blocked: the choice lasts until the page closes */
      }
      for (const listener of listeners) listener();
    },
    [key],
  );
  return [advanced, setAdvanced];
}
