"use client";

import { useCallback, useSyncExternalStore } from "react";

const KEY = "slateops-builder-advanced";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whether this browser shows the builders in their full, technical form. Off
 * by default; stored on the device (the same place as the appearance choices).
 */
export function useBuilderAdvanced(): [boolean, (next: boolean) => void] {
  const advanced = useSyncExternalStore(subscribe, read, () => false);
  const setAdvanced = useCallback((next: boolean) => {
    try {
      if (next) window.localStorage.setItem(KEY, "on");
      else window.localStorage.removeItem(KEY);
    } catch {
      /* storage blocked: the choice lasts until the page closes */
    }
    for (const listener of listeners) listener();
  }, []);
  return [advanced, setAdvanced];
}
