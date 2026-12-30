"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { OneTimeSecret } from "@/components/systems/access/components/one-time-secret";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DialogFrameFooter,
  DialogFrameHeader,
  dialogFrameContentClass,
} from "@/components/ui/dialog-frame";
import {
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { apiErrorReference, isStaleRevision } from "@/lib/api-errors";

import {
  createRegistrationCode,
  endRegistrationCode,
  serverRegistrationKeys,
  updateServerRegistration,
  type CreatedRegistrationCode,
  type RegistrationCodeItem,
} from "./adapters/server-registration-api";
import { ServerChangeDialog } from "./server-change-dialog";
import {
  CODE_MAX_DAYS_AHEAD,
  CODE_MAX_USES_MAX,
  CODE_MAX_USES_MIN,
  CODE_NOTE_MAX,
  REGISTRATION_MODE_CHOICES,
  STALE_REGISTRATION_MESSAGE,
  isRegistrationSettingsAlertError,
  registrationCodeError,
  registrationSettingsError,
  registrationSettingsPayload,
  utcDateOffset,
  validateNewCodeDraft,
  type NewCodeDraft,
  type NewCodeErrors,
  type RegistrationSettingsDraft,
} from "./server-registration-rules";

export function SaveRegistrationDialog({
  open,
  draft,
  revision,
  opener,
  onSaved,
  onClose,
  onClosed,
}: {
  open: boolean;
  draft: RegistrationSettingsDraft;
  revision: number;
  opener: HTMLElement | null;
  onSaved: () => void;
  onClose: () => void;
  onClosed: () => void;
}) {
  const queryClient = useQueryClient();
  const save = useMutation({
    gcTime: 0,
    mutationFn: (password: string) =>
      updateServerRegistration(
        registrationSettingsPayload(draft, revision, password),
      ),
    onSuccess: (updated) => {
      queryClient.setQueryData(serverRegistrationKeys.all(), updated);
      toast.add({ title: "Registration settings saved", type: "success" });
      onSaved();
      onClose();
    },
    onError: (error) => {
      if (isStaleRevision(error)) {
        void queryClient.invalidateQueries({
          queryKey: serverRegistrationKeys.all(),
        });
      }
    },
  });

  const modeLabel =
    REGISTRATION_MODE_CHOICES.find((choice) => choice.value === draft.mode)
      ?.label ?? draft.mode;
  const alertError = isRegistrationSettingsAlertError(save.error);

  return (
    <ServerChangeDialog
      open={open}
      title="Save registration settings"
      description="Enter your password to apply these changes."
      rows={[
        { label: "Mode", value: modeLabel },
        {
          label: "Support address",
          value: draft.supportEmail.trim() || "None",
        },
        {
          label: "Terms",
          value: draft.termsUrl.trim()
            ? `${draft.termsVersion.trim()} (${draft.termsUrl.trim()})`
            : "None",
        },
      ]}
      submitLabel="Save settings"
      pendingLabel="Saving…"
      blockedReason={null}
      pending={save.isPending}
      failure={alertError ? null : save.error}
      staleMessage={STALE_REGISTRATION_MESSAGE}
      fallbackMessage="Registration settings could not be saved. Try again."
      opener={opener}
      onSubmit={(password) => save.mutate(password)}
      onClose={onClose}
      onClosed={onClosed}
    >
      {alertError ? (
        <Alert
          role="alert"
          variant="destructive"
          reference={apiErrorReference(save.error)}
        >
          {registrationSettingsError(save.error)}
        </Alert>
      ) : null}
    </ServerChangeDialog>
  );
}

export function MakeCodeDialog({
  open,
  opener,
  onClose,
  onClosed,
}: {
  open: boolean;
  opener: HTMLElement | null;
  onClose: () => void;
  onClosed: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const resultRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<NewCodeDraft>(() => ({
    note: "",
    endsOn: utcDateOffset(30),
    maxUses: "10",
  }));
  const [errors, setErrors] = useState<NewCodeErrors>({});
  const [created, setCreated] = useState<CreatedRegistrationCode | null>(null);

  const create = useMutation({
    gcTime: 0,
    mutationFn: createRegistrationCode,
    onSuccess: async (result) => {
      setCreated(result);
      await queryClient.invalidateQueries({
        queryKey: serverRegistrationKeys.all(),
      });
    },
  });

  useEffect(() => {
    if (created) {
      resultRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    }
  }, [created]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) return;
    const validated = validateNewCodeDraft(draft);
    setErrors(validated.errors);
    if (!validated.payload) {
      const first = (["note", "endsOn", "maxUses"] as const).find((key) =>
        Boolean(validated.errors[key]),
      );
      if (first) document.getElementById(`${id}-${first}`)?.focus();
      return;
    }
    create.mutate(validated.payload);
  }

  const minDate = utcDateOffset(0);
  const maxDate = utcDateOffset(CODE_MAX_DAYS_AHEAD - 1);

  return (
    <Dialog
      open={open}
      dismissible={!create.isPending}
      onOpenChange={(next) => {
        if (!next && !create.isPending) onClose();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed();
      }}
    >
      <DialogContent
        className={`${dialogFrameContentClass} max-w-lg`}
        finalFocus={() => (opener?.isConnected ? opener : true)}
      >
        <DialogFrameHeader
          title={
            <DialogTitle>
              {created ? "Copy this registration code" : "Make a code"}
            </DialogTitle>
          }
          description={
            <DialogDescription>
              {created
                ? "Give it to the people who can register."
                : "Make a code for registration in code mode."}
            </DialogDescription>
          }
          closeLabel="Close make a code"
          closeDisabled={create.isPending}
          onClose={onClose}
        />
        {created ? (
          <>
            <div ref={resultRef} className="flex min-w-0 flex-col gap-4">
              <OneTimeSecret
                label="Registration code"
                value={created.code}
                copyLabel="Copy code"
              >
                <p>
                  This code shows only now. If you lose it, end this code and
                  make a new one.
                </p>
              </OneTimeSecret>
            </div>
            <DialogFrameFooter>
              <DialogFooter className="mt-0">
                <Button type="button" variant="secondary" onClick={onClose}>
                  Close
                </Button>
              </DialogFooter>
            </DialogFrameFooter>
          </>
        ) : (
          <>
            <form
              id={`${id}-form`}
              noValidate
              className="flex min-w-0 flex-col gap-4"
              onSubmit={submit}
            >
              <Field invalid={Boolean(errors.note)}>
                <FieldLabel htmlFor={`${id}-note`}>Note</FieldLabel>
                <FieldControl
                  render={
                    <Input
                      id={`${id}-note`}
                      maxLength={CODE_NOTE_MAX}
                      autoComplete="off"
                      disabled={create.isPending}
                      aria-invalid={Boolean(errors.note)}
                      aria-describedby={
                        errors.note ? `${id}-note-error` : undefined
                      }
                      value={draft.note}
                      onChange={(event) => {
                        const note = event.target.value;
                        setDraft((current) => ({ ...current, note }));
                        setErrors((current) => ({
                          ...current,
                          note: undefined,
                        }));
                      }}
                    />
                  }
                />
                {errors.note ? (
                  <FieldError match id={`${id}-note-error`}>
                    {errors.note}
                  </FieldError>
                ) : null}
              </Field>
              <Field invalid={Boolean(errors.endsOn)}>
                <FieldLabel htmlFor={`${id}-endsOn`}>Ends on</FieldLabel>
                <FieldControl
                  render={
                    <Input
                      id={`${id}-endsOn`}
                      type="date"
                      min={minDate}
                      max={maxDate}
                      disabled={create.isPending}
                      aria-invalid={Boolean(errors.endsOn)}
                      aria-describedby={
                        errors.endsOn
                          ? `${id}-endsOn-help ${id}-endsOn-error`
                          : `${id}-endsOn-help`
                      }
                      value={draft.endsOn}
                      onChange={(event) => {
                        const endsOn = event.target.value;
                        setDraft((current) => ({ ...current, endsOn }));
                        setErrors((current) => ({
                          ...current,
                          endsOn: undefined,
                        }));
                      }}
                    />
                  }
                />
                <FieldDescription id={`${id}-endsOn-help`}>
                  UTC date, at most {CODE_MAX_DAYS_AHEAD} days ahead.
                </FieldDescription>
                {errors.endsOn ? (
                  <FieldError match id={`${id}-endsOn-error`}>
                    {errors.endsOn}
                  </FieldError>
                ) : null}
              </Field>
              <Field invalid={Boolean(errors.maxUses)}>
                <FieldLabel htmlFor={`${id}-maxUses`}>Maximum uses</FieldLabel>
                <FieldControl
                  render={
                    <Input
                      id={`${id}-maxUses`}
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={6}
                      className="tabular-nums"
                      disabled={create.isPending}
                      aria-invalid={Boolean(errors.maxUses)}
                      aria-describedby={
                        errors.maxUses
                          ? `${id}-maxUses-help ${id}-maxUses-error`
                          : `${id}-maxUses-help`
                      }
                      value={draft.maxUses}
                      onChange={(event) => {
                        const maxUses = event.target.value;
                        setDraft((current) => ({ ...current, maxUses }));
                        setErrors((current) => ({
                          ...current,
                          maxUses: undefined,
                        }));
                      }}
                    />
                  }
                />
                <FieldDescription id={`${id}-maxUses-help`}>
                  From {CODE_MAX_USES_MIN} to{" "}
                  {CODE_MAX_USES_MAX.toLocaleString("en-US")}.
                </FieldDescription>
                {errors.maxUses ? (
                  <FieldError match id={`${id}-maxUses-error`}>
                    {errors.maxUses}
                  </FieldError>
                ) : null}
              </Field>
              {create.error ? (
                <Alert
                  role="alert"
                  variant="destructive"
                  reference={apiErrorReference(create.error)}
                >
                  {registrationCodeError(
                    create.error,
                    "The code could not be created. Try again.",
                  )}
                </Alert>
              ) : null}
            </form>
            <DialogFrameFooter>
              <DialogFooter className="mt-0">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={create.isPending}
                  onClick={onClose}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  form={`${id}-form`}
                  pending={create.isPending}
                  pendingLabel="Creating…"
                >
                  Make code
                </Button>
              </DialogFooter>
            </DialogFrameFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function EndCodeDialog({
  open,
  code,
  opener,
  onClose,
  onClosed,
}: {
  open: boolean;
  code: RegistrationCodeItem;
  opener: HTMLElement | null;
  onClose: () => void;
  onClosed: () => void;
}) {
  const queryClient = useQueryClient();
  const end = useMutation({
    gcTime: 0,
    mutationFn: () => endRegistrationCode(code.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: serverRegistrationKeys.all(),
      });
      toast.add({ title: "Code ended", type: "success" });
      onClose();
    },
  });

  const name = code.note.trim() ? `"${code.note.trim()}"` : "this code";

  return (
    <ConfirmDialog
      open={open}
      title="End code?"
      description={`New requests with ${name} will stop working. Requests already accepted still finish.`}
      confirmLabel="End code"
      pendingLabel="Ending…"
      tone="destructive"
      pending={end.isPending}
      error={
        end.error
          ? registrationCodeError(
              end.error,
              "The code could not be ended. Try again.",
            )
          : undefined
      }
      errorReference={apiErrorReference(end.error)}
      finalFocus={() => (opener?.isConnected ? opener : true)}
      onConfirm={() => end.mutate()}
      onCancel={onClose}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed();
      }}
    />
  );
}
