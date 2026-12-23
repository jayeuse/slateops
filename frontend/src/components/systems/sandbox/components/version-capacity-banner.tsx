"use client";

import { useRef, useState } from "react";
import { ReadError } from "@/components/ui/read-error";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SkeletonText } from "@/components/ui/skeleton-parts";
import type { SandboxCommandResult } from "../state/commands";
import type { ApiErrorText } from "@/lib/api-errors";

export type VersionCapacityActions = {
  state:
    | { status: "loading" }
    | { status: "unavailable"; reference?: string }
    | { status: "ready"; mutableCount: number; versionCap: number };
  pending: boolean;
  onRetry: () => Promise<void>;
  onPrune: () => Promise<SandboxCommandResult<number>>;
};

export function VersionCapacityBanner({
  state,
  pending,
  onRetry,
  onPrune,
}: VersionCapacityActions) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiErrorText | null>(null);
  const error = failure?.message ?? "";
  const setError = (message: string, reference?: string) =>
    setFailure(message ? { message, reference } : null);
  const submitting = useRef(false);
  async function prune() {
    if (submitting.current || pending || state.status !== "ready") return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await onPrune();
      if (result.ok) setOpen(false);
      else setError(result.error, result.reference);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const capacity = state.status === "ready" && state.mutableCount >= 45;
  return (
    <>
      {state.status === "loading" ? (
        <div role="status">
          <span className="sr-only">Checking version capacity…</span>
          <SkeletonText size="label" width={220} />
        </div>
      ) : state.status === "unavailable" ? (
        <ReadError
          message="Version capacity is unavailable. Try again before deleting old checkpoints."
          reference={state.reference}
          disabled={pending || busy}
          onRetry={() => void onRetry()}
        />
      ) : capacity ? (
        <Alert variant="warning" className="space-y-3">
          <p>
            {state.mutableCount} of {state.versionCap} versions used. Delete the
            oldest unpublished checkpoints to free space.
          </p>
          <Button
            variant="outline"
            className="min-h-11"
            disabled={pending || busy}
            onClick={() => {
              setError("");
              setOpen(true);
            }}
          >
            Delete old checkpoints
          </Button>
        </Alert>
      ) : null}
      <ConfirmDialog
        open={open}
        title="Delete old checkpoints?"
        description={
          <>
            Delete the oldest unpublished checkpoints and imported versions
            until 40 remain. Published versions and the newest version are kept.
          </>
        }
        confirmLabel="Delete old checkpoints"
        tone="destructive"
        pending={busy}
        pendingLabel="Deleting…"
        disabledReason={
          pending
            ? "Finish the current change first."
            : state.status !== "ready"
              ? "Version capacity is not loaded yet."
              : null
        }
        error={error}
        errorReference={failure?.reference}
        onCancel={() => setOpen(false)}
        onConfirm={() => void prune()}
      />
    </>
  );
}
