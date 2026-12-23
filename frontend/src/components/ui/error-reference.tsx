"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  referenceAdvice,
  referenceHint,
  referenceViewer,
  subscribeReferenceViewer,
  type ReferenceViewer,
} from "@/lib/reference-viewer";
import { cn } from "@/lib/utils";

/** The signed-in viewer (D6); member words until the identity is known. */
export function useReferenceViewer(): ReferenceViewer {
  return useSyncExternalStore(
    subscribeReferenceViewer,
    referenceViewer,
    () => "member",
  );
}

export type ErrorReferenceCopy = "idle" | "copied" | "failed";

// How long "Copied" stays before the code shows again.
const COPIED_MILLISECONDS = 4000;

/**
 * The error code of one failed request (R5 and D1, docs/specs/
 * system-health.md): one quiet line under the message with the last eight
 * characters of the request ID. The line is the copy control; it copies the
 * full ID, then says whom to send it to, worded for the viewer (D6). With no
 * ID it renders nothing, not even an empty line.
 */
export function ErrorReference({
  id,
  className,
}: {
  id: string | null | undefined;
  className?: string;
}) {
  // The copy result belongs to one ID; a new error starts idle.
  const [result, setResult] = useState<{
    id: string;
    copy: ErrorReferenceCopy;
  } | null>(null);
  const copy = result && result.id === id ? result.copy : "idle";
  const viewer = useReferenceViewer();
  useEffect(() => {
    if (copy !== "copied") return;
    const timer = window.setTimeout(() => setResult(null), COPIED_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [copy]);
  if (!id) return null;
  return (
    <ErrorReferenceView
      id={id}
      copy={copy}
      viewer={viewer}
      className={className}
      onCopy={() => {
        const copied = navigator.clipboard?.writeText(id);
        if (!copied) {
          setResult({ id, copy: "failed" });
          return;
        }
        copied
          .then(() => setResult({ id, copy: "copied" }))
          .catch(() => setResult({ id, copy: "failed" }));
      }}
    />
  );
}

/** The error code as it shows for one copy state and viewer. */
export function ErrorReferenceView({
  id,
  copy,
  onCopy,
  viewer = "member",
  className,
}: {
  id: string | null | undefined;
  copy: ErrorReferenceCopy;
  onCopy: () => void;
  viewer?: ReferenceViewer;
  className?: string;
}) {
  if (!id) return null;
  const code = id.slice(-8);
  const advice = referenceAdvice(viewer);
  const copied = advice ? `Copied. ${advice}` : "Copied.";
  return (
    // Phrasing markup (spans shown as blocks), so the code is valid inside
    // any error container, a <p> included.
    <span
      data-slot="error-reference"
      className={cn(
        "text-muted-foreground mt-1 block text-xs font-normal",
        className,
      )}
    >
      <Tooltip>
        {/* The same button in every state, so the focus stays on it. Below
            1280px it keeps the 44px floor; the margins take back the space
            that the floor adds around one small line. */}
        <TooltipTrigger
          type="button"
          aria-label={`Copy error code ${code}`}
          className="hover:text-foreground focus-visible:outline-ring -my-2 inline-flex min-h-11 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 xl:my-0 xl:min-h-6"
          onClick={onCopy}
        >
          {copy === "copied" ? (
            <>
              <Check aria-hidden="true" className="size-3.5 shrink-0" />
              {copied}
            </>
          ) : (
            <>
              <span>
                Error code{" "}
                <code className="font-mono whitespace-nowrap">{code}</code>
              </span>
              <Copy aria-hidden="true" className="size-3.5 shrink-0" />
            </>
          )}
        </TooltipTrigger>
        {/* Below the line, so it never covers the message. */}
        <TooltipContent side="bottom">{referenceHint(viewer)}</TooltipContent>
      </Tooltip>
      <span role="status" className={copy === "failed" ? "block" : "sr-only"}>
        {copy === "copied"
          ? copied
          : copy === "failed"
            ? "Copy failed. Select the full code:"
            : ""}
      </span>
      {copy === "failed" ? (
        <code className="block font-mono break-all select-all">{id}</code>
      ) : null}
    </span>
  );
}
