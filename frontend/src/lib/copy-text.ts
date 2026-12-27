"use client";

import { useEffect, useState } from "react";

/**
 * Copies `text` and says whether it worked. A browser can refuse the copy,
 * and an address without https has no clipboard at all.
 */
export async function copyText(text: string): Promise<boolean> {
  if (!navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// How long "Copied" stays on the button.
const COPIED_MILLISECONDS = 4000;

type CopyState = "idle" | "copied" | "failed";

/**
 * One copy button's state: "copied" for a few seconds after a copy, or
 * "failed" when the browser refused it.
 */
export function useCopyText(): [CopyState, (text: string) => void] {
  const [copy, setCopy] = useState<CopyState>("idle");
  useEffect(() => {
    if (copy !== "copied") return;
    const timer = window.setTimeout(() => setCopy("idle"), COPIED_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [copy]);
  return [
    copy,
    (text) =>
      void copyText(text).then((copied) =>
        setCopy(copied ? "copied" : "failed"),
      ),
  ];
}
