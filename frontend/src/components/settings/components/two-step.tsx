"use client";

import { lazy, Suspense, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMfaFlow } from "@/components/mfa-flow";
import { MfaPresentation } from "@/components/mfa-presentation";
import { recoveryCodesLeftCopy } from "@/components/mfa-recovery/recovery-rules";
import { authMeOptions } from "@/components/systems/openview/adapters/openview-queries";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import { StatusDot, StatusWord } from "@/components/ui/status-word";
import { isCloud } from "@/lib/auth-api";
import { TwoStepStatusSkeleton } from "./loading-skeletons";
import { accessOwnMfaOptions } from "@/components/systems/access/adapters/access-queries";
import {
  useVerifiedWorkspaceUserId,
  useWorkspaceInteractionSuspended,
} from "@/components/systems/shared/runtime/workspace-identity";
import { twoStepWord } from "../domain/two-step";
import type { SettingsRegion } from "../hooks/use-settings-region";
import { FactValue } from "./rows";

const MakeRecoveryCodesDialog = lazy(() =>
  import("@/components/mfa-recovery/make-recovery-codes-dialog").then(
    (module) => ({ default: module.MakeRecoveryCodesDialog }),
  ),
);

/**
 * The Two-step row (PD11): a status word from one read on load (the read
 * Access Security uses for its own line), the flow's status once it has read
 * one for this account, and a quiet Manage… that opens the framed dialog.
 */
export function TwoStep({ region }: { region: SettingsRegion }) {
  const flow = useMfaFlow();
  const queryClient = useQueryClient();
  const userId = useVerifiedWorkspaceUserId();
  const suspended = useWorkspaceInteractionSuspended();
  const opener = useRef<HTMLButtonElement | null>(null);
  const codesOpener = useRef<HTMLButtonElement | null>(null);
  const [codesUsed, setCodesUsed] = useState(false);
  const [codesOpen, setCodesOpen] = useState(false);
  const identity = useQuery({ ...authMeOptions(), enabled: !suspended });
  const cloud = isCloud(identity.data);
  const own = useQuery({
    ...accessOwnMfaOptions(userId),
    enabled: !suspended,
  });
  const status =
    flow.status?.user_id === userId ? flow.status : (own.data ?? null);
  const word = twoStepWord(status);
  const codesLeft =
    cloud &&
    status?.recovery_codes_left !== null &&
    status?.recovery_codes_left !== undefined
      ? status.recovery_codes_left
      : null;
  const codesCopy =
    codesLeft !== null ? recoveryCodesLeftCopy(codesLeft) : null;
  const refreshOwnMfa = () => {
    void queryClient.invalidateQueries({
      queryKey: accessOwnMfaOptions(userId).queryKey,
    });
    if (flow.status?.user_id === userId) void flow.refresh();
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <FactValue
        action={
          <Button
            ref={opener}
            type="button"
            variant="outline"
            aria-label="Manage two-step verification"
            disabled={suspended || flow.pending || flow.mode !== "workspace"}
            onClick={flow.openManage}
          >
            Manage…
          </Button>
        }
      >
        <span data-testid="two-step-status" className="flex min-w-0">
          {own.isPending && !status ? (
            <TwoStepStatusSkeleton />
          ) : (
            <StatusWord word={word.word} tone={word.tone} />
          )}
        </span>
        {own.isError && !status ? (
          <Button
            type="button"
            variant="ghost"
            aria-label="Try again: two-step status"
            className="ml-1"
            disabled={own.isFetching}
            onClick={() => void own.refetch()}
          >
            Try again
          </Button>
        ) : null}
      </FactValue>
      {codesCopy ? (
        <FactValue
          action={
            <Button
              ref={codesOpener}
              type="button"
              variant="outline"
              disabled={suspended || flow.pending || flow.mode !== "workspace"}
              onClick={() => {
                setCodesUsed(true);
                setCodesOpen(true);
              }}
            >
              Make new codes
            </Button>
          }
        >
          <span
            className={
              codesCopy.tone === "warning"
                ? "text-warn-text inline-flex min-w-0 items-center gap-2 font-medium"
                : "text-muted-foreground min-w-0"
            }
          >
            {codesCopy.tone === "warning" ? <StatusDot tone="warn" /> : null}
            <span>{codesCopy.text}</span>
          </span>
        </FactValue>
      ) : null}
      <Dialog
        open={flow.open && flow.mode === "workspace"}
        onOpenChange={(open) => {
          if (!open) flow.cancel();
        }}
      >
        <DialogContent
          className={`${dialogFrameContentClass} max-w-lg`}
          finalFocus={() =>
            opener.current?.isConnected ? opener.current : false
          }
        >
          <DialogFrameHeader
            title={<DialogTitle>Two-step verification</DialogTitle>}
            description={
              <DialogDescription>
                {cloud
                  ? "Save your recovery codes in case you lose your device."
                  : "Ask your administrator if you need to recover your account."}
              </DialogDescription>
            }
            closeLabel="Close two-step"
            onClose={flow.cancel}
          />
          {/* The steps and their actions belong to the shared presentation
              (Access and the sign-in gate use it too), so they stay in the
              body (PD40). */}
          <MfaPresentation flow={flow} region={region.display} cloud={cloud} />
        </DialogContent>
      </Dialog>
      {codesUsed ? (
        <Suspense fallback={null}>
          <MakeRecoveryCodesDialog
            open={codesOpen}
            onOpenChange={setCodesOpen}
            onCreated={refreshOwnMfa}
            finalFocus={() =>
              codesOpener.current?.isConnected ? codesOpener.current : false
            }
          />
        </Suspense>
      ) : null}
    </div>
  );
}
