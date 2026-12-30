"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { apiErrorReference } from "@/lib/api-errors";

import {
  pauseOrganization,
  resumeOrganization,
  serverOrganizationKeys,
  type ServerOrganization,
} from "./adapters/server-organizations-api";
import { ServerChangeDialog } from "./server-change-dialog";
import {
  isDialogErrorHandledByOrganizationRules,
  isOrganizationStateConflict,
  organizationChangeError,
} from "./server-organization-rules";

export type OrganizationDialogKind = "pause" | "resume";

const DIALOG_WORDS: Readonly<
  Record<
    OrganizationDialogKind,
    {
      description: string;
      submit: string;
      pending: string;
      failed: string;
      destructive: boolean;
    }
  >
> = {
  pause: {
    description:
      "People in this organization cannot open it until you resume it. Its background work stops. Nothing is deleted.",
    submit: "Pause organization",
    pending: "Pausing…",
    failed: "The organization could not be paused. Try again.",
    destructive: true,
  },
  resume: {
    description: "People can open it again at once.",
    submit: "Resume organization",
    pending: "Resuming…",
    failed: "The organization could not be resumed. Try again.",
    destructive: false,
  },
};

export function ServerOrganizationDialog({
  kind,
  organization,
  open,
  opener,
  onClose,
  onClosed,
}: {
  kind: OrganizationDialogKind;
  organization: ServerOrganization;
  open: boolean;
  opener: HTMLElement | null;
  onClose: () => void;
  onClosed: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const words = DIALOG_WORDS[kind];
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: serverOrganizationKeys.all() });

  const action = useMutation({
    gcTime: 0,
    mutationFn: async (password: string): Promise<void> => {
      if (kind === "pause") {
        await pauseOrganization(organization.id, {
          reason: reason.trim(),
          password,
        });
      } else {
        await resumeOrganization(organization.id, { password });
      }
    },
    onSuccess: async () => {
      await refresh();
      toast.add({
        title:
          kind === "pause"
            ? `${organization.name} is paused`
            : `${organization.name} is active again`,
        type: "success",
      });
      onClose();
    },
    onError: (error) => {
      if (isOrganizationStateConflict(error)) void refresh();
    },
  });

  const handleOwnError = isDialogErrorHandledByOrganizationRules(action.error);
  const errorText = action.error
    ? organizationChangeError(action.error, kind, words.failed)
    : words.failed;

  return (
    <ServerChangeDialog
      open={open}
      title={
        kind === "pause"
          ? `Pause ${organization.name}?`
          : `Resume ${organization.name}?`
      }
      description={words.description}
      rows={
        kind === "pause"
          ? [
              {
                label: "Reason",
                htmlFor: `${id}-reason`,
                value: (
                  <>
                    <Textarea
                      id={`${id}-reason`}
                      maxLength={500}
                      value={reason}
                      disabled={action.isPending}
                      aria-describedby={`${id}-reason-help`}
                      onChange={(event) => setReason(event.target.value)}
                    />
                    <p
                      id={`${id}-reason-help`}
                      className="text-muted-foreground text-xs"
                    >
                      Only the server admin sees it.
                    </p>
                  </>
                ),
              },
            ]
          : []
      }
      submitLabel={words.submit}
      pendingLabel={words.pending}
      destructive={words.destructive}
      blockedReason={
        kind === "pause" && !reason.trim() ? "Write a reason first." : null
      }
      pending={action.isPending}
      failure={handleOwnError ? null : action.error}
      staleMessage={words.failed}
      fallbackMessage={errorText}
      opener={opener}
      onSubmit={(password) => action.mutate(password)}
      onClose={onClose}
      onClosed={onClosed}
    >
      {handleOwnError ? (
        <Alert
          role="alert"
          variant="destructive"
          reference={apiErrorReference(action.error)}
        >
          {errorText}
        </Alert>
      ) : null}
    </ServerChangeDialog>
  );
}
