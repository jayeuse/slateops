"use client";

import { useRef, useState, type RefObject } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { useDisplayRegion } from "@/components/use-display-region";
import { manageWorkspaceOptions } from "@/components/systems/manage/adapters/manage-queries";
import { useWorkspaceInteractionSuspended } from "@/components/systems/shared/runtime/workspace-identity";
import { GuardedWorkspaceLink } from "@/components/workspace-navigation-guard";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ApiError } from "@/lib/api";
import type { WorkspaceRegion } from "@/lib/date-time-display";
import { stopLostDevice } from "@/lib/mfa-api";
import { useErrorText } from "@/lib/use-error-text";
import {
  recoveryBannerMessage,
  stopDeviceErrorMessage,
} from "./recovery-rules";

/**
 * Pure lost-device banner that works both inside the workspace shell and on
 * account-only or organization-chooser surfaces without a QueryClient.
 */
export function DeviceRecoveryBannerView({
  deviceRecoveryAt,
  stopped,
  onStopped,
  displayRegion,
  guardedLink = true,
  container,
}: {
  deviceRecoveryAt: string | null;
  stopped: boolean;
  onStopped: () => void;
  displayRegion?: WorkspaceRegion;
  guardedLink?: boolean;
  container?: RefObject<HTMLElement | null>;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useErrorText();

  async function confirmStop() {
    if (pending) return;
    setPending(true);
    setFailure("");
    try {
      await stopLostDevice();
      setConfirmOpen(false);
      onStopped();
    } catch (error) {
      const limited = error instanceof ApiError && error.status === 429;
      setFailure(stopDeviceErrorMessage(error), limited ? undefined : error);
    } finally {
      setPending(false);
    }
  }

  if (stopped) {
    const linkClass =
      "text-action-text inline-flex min-h-11 shrink-0 items-center font-medium underline underline-offset-4 xl:min-h-8";
    return (
      <Alert
        role="status"
        variant="success"
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-none border-x-0 border-t-0 py-3"
      >
        <p className="min-w-0">Stopped. Change your password now.</p>
        {guardedLink ? (
          <GuardedWorkspaceLink href="/settings#security" className={linkClass}>
            Change password
          </GuardedWorkspaceLink>
        ) : (
          <Link href="/settings#security" className={linkClass}>
            Change password
          </Link>
        )}
      </Alert>
    );
  }

  if (!deviceRecoveryAt) return null;

  return (
    <>
      <Alert
        role="status"
        variant="warning"
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-none border-x-0 border-t-0 py-3"
      >
        <p className="min-w-0">
          {recoveryBannerMessage(deviceRecoveryAt, displayRegion)}
        </p>
        <Button
          ref={opener}
          type="button"
          variant="outline"
          className="shrink-0"
          onClick={() => {
            setFailure("");
            setConfirmOpen(true);
          }}
        >
          This was not me
        </Button>
      </Alert>
      <ConfirmDialog
        open={confirmOpen}
        container={container}
        title="Stop device removal?"
        description="Your current two-step device stays on this account."
        confirmLabel="Stop removal"
        cancelLabel="Cancel"
        tone="neutral"
        pending={pending}
        pendingLabel="Stopping…"
        error={failure?.message}
        errorReference={failure?.reference}
        onConfirm={() => void confirmStop()}
        onCancel={() => {
          setConfirmOpen(false);
          setFailure("");
        }}
        finalFocus={() =>
          opener.current?.isConnected ? opener.current : false
        }
      />
    </>
  );
}

/**
 * Shell banner shown in every open cloud session while a lost-device wait is
 * active, and after the person stops it in this session.
 */
export function DeviceRecoveryBanner({
  deviceRecoveryAt,
  stopped,
  onStopped,
  hasWorkspace = true,
}: {
  deviceRecoveryAt: string | null;
  stopped: boolean;
  onStopped: () => void;
  hasWorkspace?: boolean;
}) {
  const suspended = useWorkspaceInteractionSuspended();
  const workspace = useQuery({
    ...manageWorkspaceOptions(),
    enabled: !suspended && hasWorkspace,
  });
  const displayRegion = useDisplayRegion(
    hasWorkspace ? workspace.data : undefined,
  );
  return (
    <DeviceRecoveryBannerView
      deviceRecoveryAt={deviceRecoveryAt}
      stopped={stopped}
      onStopped={onStopped}
      displayRegion={displayRegion}
      guardedLink
    />
  );
}
